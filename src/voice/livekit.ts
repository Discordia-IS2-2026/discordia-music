import {
  AudioSource,
  LocalAudioTrack,
  Room,
  RoomEvent,
  TrackPublishOptions,
  TrackSource,
} from '@livekit/rtc-node';

/** Formato de audio que publicamos al SFU y que produce ffmpeg. */
export const SAMPLE_RATE = 48_000;
export const CHANNELS = 2;

/**
 * Conexión de audio del bot a una sala de LiveKit.
 *
 * Publica una única pista de audio (src MICROPHONE, para que cuente como audio
 * de voz normal) y mantiene viva la conexión. Las canciones se reproducen
 * capturando frames sobre la misma pista (ver AudioStream).
 */
export class LivekitConnection {
  private room: Room | null = null;
  private track: LocalAudioTrack | null = null;
  private source: AudioSource | null = null;

  constructor(private readonly onDisconnected: (reason: unknown) => void) {}

  get audioSource(): AudioSource | null {
    return this.source;
  }

  get isConnected(): boolean {
    return this.room !== null;
  }

  async connect(url: string, token: string): Promise<void> {
    const room = new Room();
    room.on(RoomEvent.Disconnected, (reason: unknown) => {
      if (this.room !== room) return;
      this.room = null;
      this.onDisconnected(reason);
    });

    await room.connect(url, token);

    const localParticipant = room.localParticipant;
    if (!localParticipant) {
      await room.disconnect().catch(() => undefined);
      throw new Error('LiveKit no expuso localParticipant tras conectar');
    }

    const source = new AudioSource(SAMPLE_RATE, CHANNELS);
    const track = LocalAudioTrack.createAudioTrack('music', source);
    await localParticipant.publishTrack(
      track,
      new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }),
    );

    this.room = room;
    this.source = source;
    this.track = track;
  }

  async close(): Promise<void> {
    const room = this.room;
    this.room = null;
    try {
      await this.track?.close(true);
    } catch {
      /* la pista ya puede estar cerrada */
    }
    try {
      await room?.disconnect();
    } catch {
      /* desconexión idempotente */
    }
    this.track = null;
    this.source = null;
  }
}
