
import { BotAuth } from './bot/auth.js';
import { tryEnsureBotAvatar } from './bot/avatar.js';
import { GatewayClient } from './bot/gateway.js';
import { MembershipCache } from './bot/membership.js';
import { handleCommand } from './commands/handlers.js';
import { handleInteraction } from './commands/interactions.js';
import { parseCommand, resolveCommandName } from './commands/parser.js';
import { config } from './config.js';
import { CommandConsumer } from './events/consumer.js';
import { createHealthServer } from './health.js';
import { createJoinHandler } from './http/joinHandler.js';
import { loggerFor } from './logger.js';
import { MusicManager } from './music/manager.js';
import { NowPlayingPanel } from './music/nowPlaying.js';
import type { CommandContext } from './commands/handlers.js';
import { VoiceClient } from './voice/client.js';

const main = async (): Promise<void> => {
  const log = loggerFor('bootstrap');

  // 1) Sesión del bot (cuenta normal). Falla rápido si no puede loguearse.
  const auth = new BotAuth(config.gatewayUrl, config.bot.name, config.bot.email, config.bot.password);
  await auth.ensureToken();
  log.info(
    { userId: auth.userId, name: auth.name, serviceAccount: auth.isServiceAccount },
    'bot autenticado',
  );
  if (!auth.isServiceAccount) {
    log.warn(
      'la cuenta no está marcada como bot en discordia-users (agregá su email a BOT_ACCOUNT_EMAILS): ' +
        'voz la trata como un usuario y solo puede estar en un canal a la vez',
    );
  }

  // Foto de perfil del bot (assets/robot_icon.png) si todavía no tiene una. No bloquea el arranque.
  await tryEnsureBotAvatar(config.gatewayUrl, await auth.ensureToken(), log);

  const gateway = new GatewayClient(auth, config.gatewayUrl);

  // 2) Cache de servidores/canales donde está el bot.
  const membership = new MembershipCache(gateway, config.membershipRefreshMs);
  await membership.refresh();
  membership.start();

  // 3) Si hay código de invitación, se une (idempotente: si ya es miembro, ignora el error).
  if (config.bot.inviteCode) {
    try {
      await gateway.joinInvite(config.bot.inviteCode);
      log.info('bot unido al servidor por invitación');
      await membership.refresh();
    } catch (error) {
      log.warn({ err: error }, 'no se pudo unir por invitación (¿ya era miembro?)');
    }
  }

  // 4) Voz + cola.
  if (config.media.proxy) {
    log.info({ proxy: config.media.proxy }, 'yt-dlp usará un proxy');
  }

  const voice = new VoiceClient(config.voiceServiceUrl, () => auth.ensureToken());
  // Reproductor en el chat: un mensaje con ⏯️ ⏭️ por canción (src/music/nowPlaying.ts).
  const panel = new NowPlayingPanel(gateway, loggerFor('now-playing'));
  const manager = new MusicManager({
    voice,
    media: config.media,
    onTrackStarted: (serverId, textChannelId, track) => {
      if (textChannelId) void panel.show(serverId, textChannelId, track);
    },
    onPlaybackEnded: (serverId) => void panel.retire(serverId),
    idleTimeoutMs: config.voice.idleTimeoutSeconds * 1000,
    onIdleLeft: (_serverId, textChannelId) => {
      if (!textChannelId) return;
      void gateway
        .sendMessage(textChannelId, 'Salí del canal de voz porque no estaba sonando nada.')
        .catch((err: unknown) => log.warn({ err }, 'no se pudo avisar la salida por inactividad'));
    },
  });

  // Cache de nombres de autor para no pegarle a /users en cada comando.
  const authorNames = new Map<string, string>();
  const authorName = async (userId: string): Promise<string> => {
    const cached = authorNames.get(userId);
    if (cached) return cached;
    let name = userId.slice(0, 8);
    try {
      const [profile] = await gateway.getUsersByIds([userId]);
      if (profile?.name) name = profile.name;
    } catch {
      // fail-soft: si no se puede resolver, se usa el id corto
    }
    authorNames.set(userId, name);
    return name;
  };

  // 5) Consumidor de comandos in-chat.
  const consumer = new CommandConsumer({
    url: config.rabbitmq.url,
    exchange: config.rabbitmq.messagingExchange,
    queue: config.rabbitmq.queue,
    log: loggerFor('consumer'),
    handle: async (event) => {
      if (event.authorId === auth.userId) return; // no reaccionar a sus propios mensajes

      const channel = membership.getChannel(event.channelId);
      if (!channel) return; // el bot no es miembro de ese servidor

      const parsed = parseCommand(event.content, config.bot.commandPrefix);
      if (!parsed) return;

      const serverId = event.serverId ?? channel.serverId;
      if (!membership.hasServer(serverId)) return;

      const ctx: CommandContext = {
        serverId,
        channelId: event.channelId,
        authorId: event.authorId,
        authorName: await authorName(event.authorId),
        reply: (content) => gateway.sendMessage(event.channelId, content),
        manager,
        membership,
        voice,
        config,
      };

      log.info({ command: parsed.name, serverId, channelId: event.channelId }, 'comando recibido');
      await handleCommand(resolveCommandName(parsed.name), parsed.args, ctx);
    },
    handleInteraction: async (event) => {
      log.info({ componentId: event.componentId, channelId: event.channelId }, 'botón del reproductor');
      await handleInteraction(event, {
        manager,
        panel,
        botUserId: () => auth.userId,
        authorName,
        reply: (channelId, content) => gateway.sendMessage(channelId, content),
      });
    },
  });
  await consumer.start();

  // 6) Salud + invitación desde la web.
  const join = createJoinHandler({
    joinInvite: (code) => gateway.joinInvite(code),
    refreshMembership: () => membership.refresh(),
    internalToken: config.internalServiceToken,
    log: loggerFor('join'),
  });
  const health = createHealthServer(
    [
      { name: 'rabbitmq', run: async () => consumer.isReady },
      { name: 'membership', run: async () => membership.isReady },
      {
        name: 'bot-auth',
        run: async () => {
          await auth.ensureToken();
          return auth.userId !== null;
        },
      },
    ],
    [join],
  );
  health.listen(config.port, () => log.info({ port: config.port }, 'servidor de salud escuchando'));

  // 7) Apagado ordenado.
  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'apagando…');
    void (async () => {
      membership.stop();
      health.close();
      await manager.shutdown().catch(() => undefined);
      await panel.idle();
      await consumer.stop().catch(() => undefined);
    })().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
};

main().catch((error: unknown) => {
  loggerFor('bootstrap').error({ err: error }, 'error fatal durante el arranque');
  process.exit(1);
});
