import type { Logger } from 'pino';

import { loggerFor } from '../logger.js';

interface AuthSession {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: { id: string; name: string; email: string };
}

interface RefreshResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

/**
 * Sesión del bot contra discordia-users (vía gateway).
 *
 * El bot es una cuenta normal: hace login con su email/password y usa el
 * access_token para hablar con el gateway igual que la app. Renueva con
 * /auth/refresh y, si el refresh ya no sirve, vuelve a loguearse.
 */
export class BotAuth {
  private readonly log: Logger = loggerFor('bot-auth');
  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  /** Epoch ms en que vence el access token. */
  private expiresAt = 0;
  private _userId: string | null = null;
  private _name: string | null = null;

  constructor(
    private readonly gatewayUrl: string,
    private readonly botName: string,
    private readonly email: string,
    private readonly password: string,
  ) {}

  get userId(): string | null {
    return this._userId;
  }

  get name(): string | null {
    return this._name;
  }

  /**
   * true si discordia-users marcó la cuenta como bot (claim `bot` del access
   * token). Sin eso, discordia-voice la trata como un usuario y la saca de un
   * canal al entrar a otro: el bot solo podría sonar en un servidor a la vez.
   */
  get isServiceAccount(): boolean {
    return this.accessToken !== null && hasBotClaim(this.accessToken);
  }

  /** Token válido, renovando o logueando si hace falta. */
  async ensureToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.expiresAt - 30_000) {
      return this.accessToken;
    }
    if (this.refreshToken) {
      try {
        return await this.refresh();
      } catch (error) {
        this.log.warn({ err: error }, 'refresh failed, falling back to login');
      }
    }
    return this.login();
  }

  /** Fuerza una renovación (p. ej. tras un 401 del gateway). */
  async forceRefresh(): Promise<string> {
    if (this.refreshToken) {
      try {
        return await this.refresh();
      } catch (error) {
        this.log.warn({ err: error }, 'refresh failed, falling back to login');
      }
    }
    return this.login();
  }

  async login(): Promise<string> {
    const response = await fetch(`${this.gatewayUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: this.email, password: this.password }),
    });
    if (response.ok) {
      return this.useSession((await response.json()) as AuthSession, 'bot logged in');
    }
    // La cuenta del bot todavía no existe: la creamos (primer arranque).
    this.log.info({ status: response.status }, 'login del bot falló, intento registrarlo');
    return this.register();
  }

  private async register(): Promise<string> {
    const response = await fetch(`${this.gatewayUrl}/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: this.botName, email: this.email, password: this.password }),
    });
    if (!response.ok) {
      throw new Error(
        `no pude loguear ni registrar el bot: register ${response.status} ${await safeText(response)}`,
      );
    }
    return this.useSession((await response.json()) as AuthSession, 'cuenta de bot creada');
  }

  private useSession(session: AuthSession, message: string): string {
    this.store(session);
    this._userId = session.user.id;
    this._name = session.user.name;
    this.log.info({ userId: this._userId, name: this._name }, message);
    return this.accessToken!;
  }

  private async refresh(): Promise<string> {
    const response = await fetch(`${this.gatewayUrl}/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: this.refreshToken }),
    });
    if (!response.ok) {
      throw new Error(`bot refresh failed: ${response.status}`);
    }
    const session = (await response.json()) as RefreshResponse;
    this.accessToken = session.access_token;
    this.refreshToken = session.refresh_token;
    this.expiresAt = Date.now() + session.expires_in * 1000;
    this.log.debug('bot access token refreshed');
    return this.accessToken;
  }

  private store(session: AuthSession): void {
    this.accessToken = session.access_token;
    this.refreshToken = session.refresh_token;
    this.expiresAt = Date.now() + session.expires_in * 1000;
  }
}

/**
 * Lee el claim `bot` del JWT sin verificar la firma: es solo para avisar en los
 * logs. Quien decide de verdad es discordia-voice, que sí verifica el token.
 */
export const hasBotClaim = (token: string): boolean => {
  const part = token.split('.')[1];
  if (!part) return false;
  try {
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { bot?: unknown };
    return payload.bot === true;
  } catch {
    return false;
  }
};

const safeText = async (response: Response): Promise<string> => {
  try {
    return (await response.text()).slice(0, 300);
  } catch {
    return '';
  }
};
