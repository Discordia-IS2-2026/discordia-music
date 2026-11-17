import type { Readable } from 'node:stream';

import { loggerFor } from '../logger.js';
import { spawnAudioStream } from '../media/youtube.js';
import { AudioStream } from './audioStream.js';
import type { VoiceClient } from './client.js';
import { LivekitConnection } from './livekit.js';

export interface ServerPlayerDeps {
  serverId: string;
  voice: VoiceClient;
  media: { ytdlpPath: string; ffmpegPath: string };
  /** Se llama cuando una canción termina sola (para pasar a la siguiente). */
  onTrackFinished: (serverId: string) => void;
  /** Se llama si LiveKit nos desconecta (red, expulsión, canal borrado). */
  onDisconnected: (serverId: string) => void;
}

/**
 * Reproductor de un servidor: mantiene la conexión de voz del bot y la canción
 * que suena en ese momento. No conoce la cola (eso es MusicManager).
 */
export class ServerPlayer {
  private readonly log = loggerFor('player');
  private connection: LivekitConnection | null = null;
  private stream: AudioStream | null = null;
  private _voiceChannelId: string | null = null;
  private _paused = false;
  /**
   * Serializa connect/play/disconnect. Sin esto, dos comandos a la vez abren
   * dos conexiones con la misma identidad y LiveKit expulsa una (reconexión en
   * loop y cola que se vacía).
   */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ServerPlayerDeps) {}

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.chain.then(operation, operation);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  get voiceChannelId(): string | null {
    return this._voiceChannelId;
  }

  get isConnected(): boolean {
    return this.connection?.isConnected ?? false;
  }

  get isPlaying(): boolean {
    return this.stream !== null;
  }

  get isPaused(): boolean {
    return this._paused;
  }

  connect(voiceChannelId: string): Promise<void> {
    return this.run(async () => {
      if (this.isConnected && this._voiceChannelId === voiceChannelId) return;
      await this.dropConnection();
      const join = await this.deps.voice.join(voiceChannelId);
      const connection = new LivekitConnection(() => this.deps.onDisconnected(this.deps.serverId));
      await connection.connect(join.url, join.token);
      this.connection = connection;
      this._voiceChannelId = voiceChannelId;
      this.log.info(
        { serverId: this.deps.serverId, voiceChannelId },
        'bot conectado al canal de voz',
      );
    });
  }

  play(query: string): Promise<void> {
    return this.run(async () => {
      const source = this.connection?.audioSource;
      if (!source) throw new Error('no hay conexión de voz activa');
      this.stopStream();
      const process = spawnAudioStream(
        query,
        this.deps.media.ytdlpPath,
        this.deps.media.ffmpegPath,
      );
      this._paused = false;
      this.stream = new AudioStream(
        process.stdout as Readable,
        source,
        process.stop,
        () => {
          this.stream = null;
          this._paused = false;
          this.deps.onTrackFinished(this.deps.serverId);
        },
        this.log,
      );
    });
  }

  private stopStream(): void {
    const stream = this.stream;
    this.stream = null;
    this._paused = false;
    stream?.stop();
  }

  pause(): void {
    if (!this.stream) return;
    this.stream.pause();
    this._paused = true;
  }

  resume(): void {
    if (!this.stream) return;
    this.stream.resume();
    this._paused = false;
  }

  /** Corta la canción actual. onFinished NO se dispara. */
  skip(): void {
    this.stopStream();
  }

  disconnect(): Promise<void> {
    return this.run(() => this.dropConnection());
  }

  private async dropConnection(): Promise<void> {
    this.stopStream();
    const connection = this.connection;
    this.connection = null;
    this._voiceChannelId = null;
    await connection?.close();
  }
}
