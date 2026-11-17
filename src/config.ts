import 'dotenv/config';

export type NodeEnv = 'development' | 'test' | 'production';

/** Configuración del pipeline de audio (yt-dlp + ffmpeg). */
export interface MediaConfig {
  ytdlpPath: string;
  ffmpegPath: string;
  /**
   * Archivo de cookies (formato Netscape) para que YouTube no pida
   * verificación. Necesario desde IPs de datacenter, donde el extractor sin
   * sesión recibe "Sign in to confirm you're not a bot".
   */
  cookiesFile: string | undefined;
  /** Proxy para yt-dlp (`http://host:puerto`, `socks5://...`). Alternativa a las cookies. */
  proxy: string | undefined;
  /** Argumentos extra del extractor (ej. `youtube:player_client=default,tv`). */
  extractorArgs: string | undefined;
  /** Tope de canciones en la cola por servidor. */
  maxQueue: number;
}

export interface AppConfig {
  nodeEnv: NodeEnv;
  logLevel: string;
  /** Puerto del servidor de salud (/livez, /readyz). */
  port: number;
  /** Gateway de Discordia: autenticación, servidores, mensajería y voz (vía proxy). */
  gatewayUrl: string;
  /** Secreto compartido con el gateway para aceptar `/music/join` (opcional en local). */
  internalServiceToken: string | undefined;
  /** Base de discordia-voice. El bot le pide el token de voz directo (ver README). */
  voiceServiceUrl: string;
  bot: {
    /** Nombre de la cuenta del bot (se usa si hay que registrarla). */
    name: string;
    email: string;
    password: string;
    /** Si está definido, el bot intenta unirse a ese servidor por código de invitación al arrancar. */
    inviteCode: string | undefined;
    /** Prefijo de los comandos in-chat. */
    commandPrefix: string;
  };
  rabbitmq: {
    url: string;
    /** Exchange topic de discordia-messaging (no está en .env de ese servicio: es constante). */
    messagingExchange: string;
    /** Nombre de la cola propia del bot en el exchange de mensajería. */
    queue: string;
  };
  /** Cada cuánto se refresca el cache de servidores/canales donde está el bot. */
  membershipRefreshMs: number;
  media: MediaConfig;
  voice: {
    /** Si es false, los comandos de voz responden que el audio está deshabilitado. */
    enabled: boolean;
  };
}

type Env = Readonly<Record<string, string | undefined>>;

const intFromEnv = (env: Env, name: string, fallback: number): number => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (Number.isNaN(value)) {
    throw new Error(`Invalid value for ${name}: expected an integer, got "${raw}"`);
  }
  return value;
};

const boolFromEnv = (env: Env, name: string, fallback: boolean): boolean => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw === 'true' || raw === '1';
};

const requiredEnv = (env: Env, name: string): string => {
  const value = env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};

const trimSlash = (url: string): string => url.replace(/\/$/, '');

export const loadConfig = (env: Env): AppConfig => ({
  nodeEnv: (env.NODE_ENV ?? 'development') as NodeEnv,
  logLevel: env.LOG_LEVEL ?? 'info',
  port: intFromEnv(env, 'PORT', 4055),
  gatewayUrl: trimSlash(env.GATEWAY_URL ?? 'http://localhost:3000'),
  internalServiceToken: env.INTERNAL_SERVICE_TOKEN || undefined,
  voiceServiceUrl: trimSlash(env.VOICE_SERVICE_URL ?? 'http://localhost:4040'),

  bot: {
    name: env.BOT_NAME || 'MusicBot',
    email: requiredEnv(env, 'BOT_EMAIL'),
    password: requiredEnv(env, 'BOT_PASSWORD'),
    inviteCode: env.BOT_INVITE_CODE || undefined,
    commandPrefix: env.COMMAND_PREFIX || '!',
  },
  rabbitmq: {
    url: env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672',
    messagingExchange: env.RABBITMQ_MESSAGING_EXCHANGE || 'discordia.messaging',
    queue: env.RABBITMQ_MUSIC_QUEUE || 'discordia-music.commands',
  },
  membershipRefreshMs: intFromEnv(env, 'MEMBERSHIP_REFRESH_MS', 60_000),
  media: {
    ytdlpPath: env.YTDLP_PATH || 'yt-dlp',
    ffmpegPath: env.FFMPEG_PATH || 'ffmpeg',
    cookiesFile: env.YTDLP_COOKIES_FILE || undefined,
    proxy: env.YTDLP_PROXY || undefined,
    extractorArgs: env.YTDLP_EXTRACTOR_ARGS || undefined,
    maxQueue: intFromEnv(env, 'MUSIC_MAX_QUEUE', 50),
  },
  voice: {
    enabled: boolFromEnv(env, 'MUSIC_VOICE_ENABLED', true),
  },
});

export const config: AppConfig = loadConfig(process.env);
