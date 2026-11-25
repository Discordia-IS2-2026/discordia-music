/**
 * Crea (si hace falta) y verifica la cuenta del bot, le pone el ícono de
 * `assets/robot_icon.png` si no tiene foto, y opcionalmente la une a un
 * servidor por código de invitación.
 *
 *   GATEWAY_URL=http://localhost:3000 \
 *   BOT_EMAIL=musicbot@discordia.app BOT_PASSWORD=Discordia123 \
 *   BOT_NAME=MusicBot BOT_INVITE_CODE=abc123 \
 *   npm run bootstrap
 */
import { ensureBotAvatar } from '../src/bot/avatar.js';
import { loadConfig } from '../src/config.js';

interface AuthSession {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: { id: string; name: string; email: string };
}

const postJson = async (url: string, body: unknown, token?: string): Promise<Response> =>
  fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

const main = async (): Promise<void> => {
  const config = loadConfig(process.env);
  const base = config.gatewayUrl;
  const name = process.env.BOT_NAME ?? 'MusicBot';

  let session: AuthSession | undefined;

  const login = await postJson(`${base}/auth/login`, {
    email: config.bot.email,
    password: config.bot.password,
  });
  if (login.ok) {
    session = (await login.json()) as AuthSession;
    console.log(`El bot ya existía. Login OK: ${session.user.name} (${session.user.id})`);
  } else {
    const register = await postJson(`${base}/auth/register`, {
      name,
      email: config.bot.email,
      password: config.bot.password,
    });
    if (!register.ok) {
      throw new Error(`no se pudo registrar el bot: ${register.status} ${await register.text()}`);
    }
    session = (await register.json()) as AuthSession;
    console.log(`Cuenta de bot creada: ${session.user.name} (${session.user.id})`);
  }

  try {
    const avatar = await ensureBotAvatar(base, session.access_token);
    console.log(
      avatar === 'uploaded'
        ? 'Ícono del bot (assets/robot_icon.png) puesto como foto de perfil.'
        : 'El bot ya tenía foto de perfil: no la toqué.',
    );
  } catch (error) {
    console.warn(`No se pudo poner el ícono del bot: ${String(error)}`);
  }

  if (config.bot.inviteCode) {
    const join = await postJson(
      `${base}/invites/${encodeURIComponent(config.bot.inviteCode)}/join`,
      {},
      session.access_token,
    );
    console.log(
      join.ok
        ? 'Bot unido al servidor por invitación.'
        : `No se pudo unir por invitación (${join.status}): ${await join.text()}`,
    );
  } else {
    console.log('Sin BOT_INVITE_CODE: uní el bot a un servidor a mano (invitación) cuando quieras.');
  }

  console.log('\nListo. Poné BOT_EMAIL y BOT_PASSWORD en el .env del servicio.');
};

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
