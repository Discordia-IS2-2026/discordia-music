import type { AppConfig } from '../config.js';
import type { MembershipCache } from '../bot/membership.js';
import { resolveTrack } from '../media/ytdlp.js';
import type { MusicManager } from '../music/manager.js';
import type { Track } from '../types.js';
import type { VoiceClient } from '../voice/client.js';

export interface CommandContext {
  serverId: string;
  /** Canal de texto donde se escribió el comando: ahí responde el bot. */
  channelId: string;
  authorId: string;
  authorName: string;
  reply: (content: string) => Promise<unknown>;
  manager: MusicManager;
  membership: MembershipCache;
  voice: VoiceClient;
  config: AppConfig;
}

type Handler = (args: string[], ctx: CommandContext) => Promise<string>;

const formatDuration = (seconds: number | null): string => {
  if (seconds === null || !Number.isFinite(seconds)) return '--:--';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(h > 0 ? 2 : 1, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

/** Busca el canal de voz del servidor donde está conectado el autor. */
const findUserVoiceChannel = async (ctx: CommandContext): Promise<string | null> => {
  for (const channel of ctx.membership.voiceChannels(ctx.serverId)) {
    try {
      const participants = await ctx.voice.participants(channel.id);
      if (participants.some((participant) => participant.userId === ctx.authorId)) {
        return channel.id;
      }
    } catch {
      // Canal vacío o sin acceso: se ignora y se sigue con el próximo.
    }
  }
  return null;
};

const help: Handler = async (_args, ctx) => {
  const p = ctx.config.bot.commandPrefix;
  return [
    'Comandos del bot de música:',
    `${p}play <url o búsqueda> — reproduce o encola (hay que estar en un canal de voz)`,
    `${p}join — entra al canal de voz en el que estás`,
    `${p}leave — sale del canal de voz`,
    `${p}pause / ${p}resume — pausa o reanuda`,
    `${p}skip — salta a la siguiente`,
    `${p}stop — corta y vacía la cola`,
    `${p}queue — muestra la cola`,
    `${p}nowplaying — qué está sonando`,
    `${p}remove <n> — saca la canción n de la cola`,
    `${p}clear — vacía la cola`,
  ].join('\n');
};

const play: Handler = async (args, ctx) => {
  if (!ctx.config.voice.enabled) return 'El audio está deshabilitado en este bot.';
  const query = args.join(' ').trim();
  if (!query) return 'Uso: !play <url o búsqueda> (sin las comillas).';

  const prefix = ctx.config.bot.commandPrefix;
  const session = ctx.manager.getSession(ctx.serverId);
  let voiceChannelId = session.voiceChannelId;
  if (!voiceChannelId || !session.player?.isConnected) {
    voiceChannelId = await findUserVoiceChannel(ctx);
    if (!voiceChannelId) {
      return `Para reproducir, primero entrá a un canal de voz (yo me conecto solo). Uso: ${prefix}play <búsqueda>.`;
    }
  }

  let track: Track;
  let fromYoutube: string | undefined;
  try {
    const meta = await resolveTrack(query, ctx.config.media);
    track = {
      id: meta.id,
      title: meta.title,
      durationSec: meta.durationSec,
      query: meta.webpageUrl || query,
      requestedBy: ctx.authorId,
      requestedByName: ctx.authorName,
    };
    fromYoutube = meta.fromYoutube;
  } catch (error) {
    return `No pude resolver esa canción: ${(error as Error).message}`;
  }

  const result = await ctx.manager.enqueue(ctx.serverId, ctx.channelId, voiceChannelId, track);
  // Si arrancó ya, el reproductor (con ⏯️ ⏭️) lo anuncia: no se repite acá.
  const line = result.started
    ? null
    : `➕ En cola (#${result.position}): ${track.title} (${formatDuration(track.durationSec)})`;
  // YouTube no deja reproducir desde el servidor: se avisa que es la versión de
  // SoundCloud, por si no es exactamente la del video.
  const note = fromYoutube
    ? `De YouTube no puedo reproducir: es la versión de SoundCloud de «${fromYoutube}».`
    : null;
  return [line, note].filter(Boolean).join('\n');
};

const join: Handler = async (_args, ctx) => {
  if (!ctx.config.voice.enabled) return 'El audio está deshabilitado en este bot.';
  const voiceChannelId = await findUserVoiceChannel(ctx);
  if (!voiceChannelId) {
    return 'No te encontré en ningún canal de voz de este servidor. Entrá a uno y volvé a escribir el comando.';
  }
  await ctx.manager.joinVoice(ctx.serverId, voiceChannelId);
  return 'Me uní a tu canal de voz.';
};

const leave: Handler = async (_args, ctx) => {
  const session = ctx.manager.getSession(ctx.serverId);
  if (!session.player?.isConnected) return 'No estoy en ningún canal de voz.';
  await ctx.manager.leave(ctx.serverId);
  return 'Salí del canal de voz.';
};

const skip: Handler = async (_args, ctx) => {
  const session = ctx.manager.getSession(ctx.serverId);
  if (!session.player?.isConnected) return 'No estoy en un canal de voz.';
  if (!session.current) return 'No hay nada sonando.';
  const next = await ctx.manager.skip(ctx.serverId);
  // La siguiente la anuncia el reproductor nuevo.
  return next ? '' : '⏭ No queda nada más en la cola.';
};

const pause: Handler = async (_args, ctx) => {
  return ctx.manager.pause(ctx.serverId) ? '⏸ Pausado.' : 'No hay nada sonando para pausar.';
};

const resume: Handler = async (_args, ctx) => {
  return ctx.manager.resume(ctx.serverId) ? '▶ Reanudado.' : 'No hay nada pausado.';
};

const stop: Handler = async (_args, ctx) => {
  const session = ctx.manager.getSession(ctx.serverId);
  if (!session.player?.isConnected) return 'No estoy en un canal de voz.';
  ctx.manager.stop(ctx.serverId);
  return '⏹ Corté la reproducción y vacié la cola.';
};

const queue: Handler = async (_args, ctx) => {
  const session = ctx.manager.getSession(ctx.serverId);
  const lines: string[] = [];
  if (session.current) {
    lines.push(`▶ Sonando: ${session.current.title} (${formatDuration(session.current.durationSec)})`);
  }
  if (session.queue.length === 0) {
    lines.push(lines.length === 0 ? 'La cola está vacía.' : 'No hay nada más en la cola.');
    return lines.join('\n');
  }
  lines.push('En cola:');
  session.queue.forEach((track, index) => {
    lines.push(`${index + 1}. ${track.title} (${formatDuration(track.durationSec)})`);
  });
  return lines.join('\n');
};

const nowplaying: Handler = async (_args, ctx) => {
  const current = ctx.manager.getSession(ctx.serverId).current;
  if (!current) return 'No hay nada sonando.';
  return `▶ ${current.title} (${formatDuration(current.durationSec)}) — pedida por ${current.requestedByName}`;
};

const remove: Handler = async (args, ctx) => {
  const position = Number.parseInt(args[0] ?? '', 10);
  if (!Number.isInteger(position) || position < 1) return 'Uso: !remove <n> (n es la posición en la cola).';
  const removed = ctx.manager.remove(ctx.serverId, position);
  return removed ? `🗑 Saqué de la cola: ${removed.title}` : 'No hay ninguna canción en esa posición.';
};

const clear: Handler = async (_args, ctx) => {
  const session = ctx.manager.getSession(ctx.serverId);
  const count = session.queue.length;
  session.queue = [];
  return count > 0 ? `🧹 Vacié la cola (${count} canción/es).` : 'La cola ya estaba vacía.';
};

const HANDLERS: Readonly<Record<string, Handler>> = {
  help,
  play,
  join,
  leave,
  skip,
  pause,
  resume,
  stop,
  queue,
  nowplaying,
  remove,
  clear,
};

/** Ejecuta un comando ya resuelto (con alias) y responde en el canal. */
export const handleCommand = async (
  name: string,
  args: string[],
  ctx: CommandContext,
): Promise<void> => {
  const handler = HANDLERS[name];
  if (!handler) {
    await ctx.reply(`No conozco el comando "${name}". Probá con ${ctx.config.bot.commandPrefix}help.`);
    return;
  }
  try {
    const message = await handler(args, ctx);
    if (message) await ctx.reply(message);
  } catch (error) {
    await ctx.reply(`Uy, algo falló: ${(error as Error).message}`);
  }
};

export { formatDuration };
