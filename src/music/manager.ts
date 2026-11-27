import type { Logger } from 'pino';

import type { MediaConfig } from '../config.js';
import { loggerFor } from '../logger.js';
import type { Track } from '../types.js';
import type { VoiceClient } from '../voice/client.js';
import { ServerPlayer } from '../voice/player.js';

export interface MusicManagerDeps {
  voice: VoiceClient;
  media: MediaConfig;
  /** Arrancó a sonar `track` (primera de la cola, la siguiente o tras un skip). */
  onTrackStarted?: (serverId: string, textChannelId: string | null, track: Track) => void;
  /** No suena nada más: se terminó la cola, se cortó o el bot salió del canal. */
  onPlaybackEnded?: (serverId: string) => void;
  /**
   * Cuánto puede quedarse el bot en el canal sin reproducir (cola vacía o en pausa)
   * antes de salir solo. 0 o sin definir = nunca sale por inactividad.
   */
  idleTimeoutMs?: number;
  /** El bot salió solo del canal por inactividad (para avisar en el chat). */
  onIdleLeft?: (serverId: string, textChannelId: string | null) => void;
}

interface Session {
  serverId: string;
  textChannelId: string | null;
  voiceChannelId: string | null;
  current: Track | null;
  queue: Track[];
  player: ServerPlayer | null;
  /** Timer de salida por inactividad: corre mientras está conectado y no suena nada. */
  idleTimer: NodeJS.Timeout | null;
}

export interface EnqueueResult {
  /** true si arrancó a sonar ya; false si quedó en la cola. */
  started: boolean;
  /** Posición en la cola (1-based) cuando no arrancó. */
  position: number;
}

/**
 * Estado musical por servidor: cola, canción actual y reproductor de voz.
 * Vive en memoria (es un bot: si se reinicia, se pierde la cola).
 */
export class MusicManager {
  private readonly log: Logger = loggerFor('music');
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly deps: MusicManagerDeps) {}

  getSession(serverId: string): Session {
    let session = this.sessions.get(serverId);
    if (!session) {
      session = {
        serverId,
        textChannelId: null,
        voiceChannelId: null,
        current: null,
        queue: [],
        player: null,
        idleTimer: null,
      };
      this.sessions.set(serverId, session);
    }
    return session;
  }

  isPlaying(serverId: string): boolean {
    return Boolean(this.sessions.get(serverId)?.current);
  }

  /** Hay una canción sonando y está en pausa. */
  isPaused(serverId: string): boolean {
    return Boolean(this.sessions.get(serverId)?.player?.isPaused);
  }

  private started(session: Session, track: Track): void {
    this.deps.onTrackStarted?.(session.serverId, session.textChannelId, track);
  }

  private ended(serverId: string): void {
    this.deps.onPlaybackEnded?.(serverId);
  }

  /** Conectado pero sin reproducir: no hay canción, o la que hay está en pausa. */
  private isIdle(session: Session): boolean {
    if (!session.player?.isConnected) return false;
    return !session.current || session.player.isPaused;
  }

  private clearIdle(session: Session): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = null;
  }

  /**
   * Reevalúa el timer de inactividad después de cualquier cambio de estado: si está
   * inactivo y no había timer, lo arranca; si volvió a sonar, lo cancela. No reinicia
   * un timer que ya corre (pausar dos veces no estira el plazo).
   */
  private refreshIdle(session: Session): void {
    const timeout = this.deps.idleTimeoutMs ?? 0;
    if (timeout <= 0 || !this.isIdle(session)) {
      this.clearIdle(session);
      return;
    }
    if (session.idleTimer) return;
    session.idleTimer = setTimeout(() => {
      session.idleTimer = null;
      void this.leaveForIdle(session.serverId);
    }, timeout);
    // No retiene el proceso vivo en el apagado
    session.idleTimer.unref?.();
  }

  private async leaveForIdle(serverId: string): Promise<void> {
    const session = this.sessions.get(serverId);
    // Pudo volver a sonar justo cuando vencía el timer
    if (!session || !this.isIdle(session)) return;
    const textChannelId = session.textChannelId;
    try {
      await this.leave(serverId);
    } catch (err) {
      this.log.warn({ err, serverId }, 'no se pudo salir del canal por inactividad');
      return;
    }
    this.log.info({ serverId }, 'salí del canal de voz por inactividad');
    this.deps.onIdleLeft?.(serverId, textChannelId);
  }

  /** Conecta (o reconecta) al canal de voz indicado. */
  async joinVoice(serverId: string, voiceChannelId: string): Promise<void> {
    const session = this.getSession(serverId);
    session.voiceChannelId = voiceChannelId;
    const player = session.player ?? this.createPlayer(serverId);
    session.player = player;
    try {
      await player.connect(voiceChannelId);
    } finally {
      this.refreshIdle(session);
    }
  }

  /** Agrega una canción; si no hay nada sonando, arranca ya. */
  async enqueue(
    serverId: string,
    textChannelId: string,
    voiceChannelId: string,
    track: Track,
  ): Promise<EnqueueResult> {
    await this.joinVoice(serverId, voiceChannelId);
    const session = this.getSession(serverId);
    session.textChannelId = textChannelId;

    if (!session.current) {
      session.current = track;
      try {
        await session.player!.play(track.query);
      } finally {
        this.refreshIdle(session);
      }
      this.started(session, track);
      return { started: true, position: 0 };
    }
    session.queue.push(track);
    return { started: false, position: session.queue.length };
  }

  /** Pasa a la siguiente canción. Lo llama el reproductor al terminar. */
  async advance(serverId: string): Promise<void> {
    const session = this.sessions.get(serverId);
    if (!session?.player) return;
    const next = session.queue.shift() ?? null;
    session.current = next;
    try {
      if (next) {
        await session.player.play(next.query);
        this.log.info({ serverId, title: next.title }, 'reproduciendo siguiente canción');
        this.started(session, next);
      } else {
        this.ended(serverId);
      }
    } finally {
      this.refreshIdle(session);
    }
  }

  /** Salta la actual. Devuelve la canción que empieza (o null si no queda nada). */
  async skip(serverId: string): Promise<Track | null> {
    const session = this.sessions.get(serverId);
    if (!session?.player) return null;
    session.player.skip();
    const next = session.queue.shift() ?? null;
    session.current = next;
    try {
      if (next) {
        await session.player.play(next.query);
        this.started(session, next);
      } else {
        this.ended(serverId);
      }
    } finally {
      this.refreshIdle(session);
    }
    return next;
  }

  pause(serverId: string): boolean {
    const session = this.sessions.get(serverId);
    const player = session?.player;
    if (!session || !player?.isPlaying || player.isPaused) return false;
    player.pause();
    this.refreshIdle(session);
    return true;
  }

  resume(serverId: string): boolean {
    const session = this.sessions.get(serverId);
    const player = session?.player;
    if (!session || !player?.isPlaying || !player.isPaused) return false;
    player.resume();
    this.refreshIdle(session);
    return true;
  }

  /** Corta la reproducción y vacía la cola, pero deja al bot en el canal. */
  stop(serverId: string): void {
    const session = this.sessions.get(serverId);
    if (!session) return;
    session.player?.skip();
    session.current = null;
    session.queue = [];
    this.ended(serverId);
    this.refreshIdle(session);
  }

  /** Quita una canción de la cola por su índice (1-based). */
  remove(serverId: string, position: number): Track | null {
    const session = this.sessions.get(serverId);
    if (!session) return null;
    const index = position - 1;
    if (index < 0 || index >= session.queue.length) return null;
    return session.queue.splice(index, 1)[0] ?? null;
  }

  async leave(serverId: string): Promise<void> {
    const session = this.sessions.get(serverId);
    if (!session) return;
    this.clearIdle(session);
    await session.player?.disconnect();
    session.player = null;
    session.voiceChannelId = null;
    session.current = null;
    session.queue = [];
    this.ended(serverId);
  }

  private createPlayer(serverId: string): ServerPlayer {
    return new ServerPlayer({
      serverId,
      voice: this.deps.voice,
      media: this.deps.media,
      onTrackFinished: (id) => {
        void this.advance(id);
      },
      onDisconnected: (id) => this.handleDisconnected(id),
    });
  }

  private handleDisconnected(serverId: string): void {
    const session = this.sessions.get(serverId);
    if (!session) return;
    this.clearIdle(session);
    session.player = null;
    session.voiceChannelId = null;
    session.current = null;
    session.queue = [];
    this.ended(serverId);
    this.log.warn({ serverId }, 'desconectado del canal de voz');
  }

  /** Apaga todo (shutdown). */
  async shutdown(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((serverId) => this.leave(serverId)));
  }
}
