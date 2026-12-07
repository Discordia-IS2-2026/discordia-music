import type { Readable } from 'node:stream';

import { AudioFrame, type AudioSource } from '@livekit/rtc-node';
import type { Logger } from 'pino';

import { CHANNELS, SAMPLE_RATE } from './livekit.js';

/** 10 ms por frame: lo estándar para publicar audio en LiveKit. */
const SAMPLES_PER_FRAME = SAMPLE_RATE / 100; // 480
const BYTES_PER_FRAME = SAMPLES_PER_FRAME * CHANNELS * 2; // s16le
/** Cuánto audio dejamos encolado en el SFU antes de frenar la lectura. */
const MAX_BUFFER_MS = 300;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Lee exactamente `size` bytes por iteración desde un stream. */
async function* readExact(stream: Readable, size: number): AsyncGenerator<Buffer> {
  let buffer: Buffer = Buffer.alloc(0);
  for await (const chunk of stream) {
    const data = chunk as Buffer;
    buffer = buffer.length === 0 ? data : Buffer.concat([buffer, data]);
    while (buffer.length >= size) {
      yield buffer.subarray(0, size);
      buffer = buffer.subarray(size);
    }
  }
}

/**
 * Reproduce un proceso de audio (ffmpeg) hacia un AudioSource de LiveKit.
 *
 * Lee PCM s16le 48 kHz estéreo, lo trocea en frames de 10 ms y los captura en
 * el AudioSource. Como `captureFrame` no bloquea, mantiene acotado el buffer
 * del SFU (~300 ms) pausando la lectura cuando se llena.
 */
export class AudioStream {
  private paused = false;
  private stopped = false;
  private readonly done: Promise<void>;

  constructor(
    stdout: Readable,
    private readonly source: AudioSource,
    private readonly stopProcess: () => void,
    private readonly onFinished: () => void,
    private readonly log: Logger,
  ) {
    this.done = this.pump(stdout);
  }

  /** Se resuelve cuando el stream termina (natural o por stop). */
  get finished(): Promise<void> {
    return this.done;
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  /** Corta la reproducción sin disparar onFinished (lo usa skip/stop). */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.stopProcess();
    this.source.clearQueue();
  }

  private async pump(stdout: Readable): Promise<void> {
    try {
      for await (const frame of readExact(stdout, BYTES_PER_FRAME)) {
        while (this.paused && !this.stopped) await sleep(50);
        if (this.stopped) return;

        const samples = new Int16Array(
          frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength),
        );
        await this.source.captureFrame(
          new AudioFrame(samples, SAMPLE_RATE, CHANNELS, SAMPLES_PER_FRAME),
        );

        const buffered = this.source.queuedDuration;
        if (buffered > MAX_BUFFER_MS) await sleep(buffered - MAX_BUFFER_MS);
      }
    } catch (error) {
      if (!this.stopped) this.log.warn({ err: error }, 'error leyendo el stream de audio');
    }
    if (!this.stopped) {
      this.stopped = true;
      this.onFinished();
    }
  }
}
