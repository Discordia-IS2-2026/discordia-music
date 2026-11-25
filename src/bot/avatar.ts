import { readFile } from 'node:fs/promises';

import type { Logger } from 'pino';

/** Ícono del bot, en `assets/` (igual desde `src/bot` con tsx y desde `dist/bot` en Docker). */
export const BOT_AVATAR_FILE = new URL('../../assets/robot_icon.png', import.meta.url);

interface OwnProfile {
  name: string;
  bio: string | null;
  avatar_url: string | null;
  custom_status?: string | null;
  custom_status_emoji?: string | null;
}

interface PresignResponse {
  upload_url: string;
  public_url: string;
}

export type AvatarResult = 'already-set' | 'uploaded';

/**
 * Pone el ícono del bot como su foto de perfil, si todavía no tiene una. Es el
 * mismo camino que la app: presign de media (`avatar`), PUT al almacenamiento y
 * `PUT /users/me` con la URL pública. Si el bot ya tiene foto no la toca (así
 * se puede cambiar a mano desde la app).
 *
 * `PUT /users/me` reemplaza el perfil entero: se mandan de vuelta nombre, bio
 * y estado actuales.
 */
export const ensureBotAvatar = async (
  gatewayUrl: string,
  token: string,
  file: URL = BOT_AVATAR_FILE,
): Promise<AvatarResult> => {
  const auth = { authorization: `Bearer ${token}` };

  const profile = await expectJson<OwnProfile>(
    await fetch(`${gatewayUrl}/users/me`, { headers: auth }),
    'GET /users/me',
  );
  if (profile.avatar_url) return 'already-set';

  const image = await readFile(file);
  const presign = await expectJson<PresignResponse>(
    await fetch(`${gatewayUrl}/media/presign`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ purpose: 'avatar', content_type: 'image/png', size_bytes: image.byteLength }),
    }),
    'POST /media/presign',
  );

  const upload = await fetch(presign.upload_url, {
    method: 'PUT',
    headers: { 'content-type': 'image/png' },
    body: image,
  });
  if (!upload.ok) throw new Error(`subida del ícono falló: ${upload.status}`);

  await expectJson(
    await fetch(`${gatewayUrl}/users/me`, {
      method: 'PUT',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: profile.name,
        bio: profile.bio,
        avatar_url: presign.public_url,
        custom_status: profile.custom_status ?? null,
        custom_status_emoji: profile.custom_status_emoji ?? null,
      }),
    }),
    'PUT /users/me',
  );
  return 'uploaded';
};

/** Como `ensureBotAvatar`, pero un error solo se loguea: sin ícono el bot anda igual. */
export const tryEnsureBotAvatar = async (gatewayUrl: string, token: string, log: Logger): Promise<void> => {
  try {
    const result = await ensureBotAvatar(gatewayUrl, token);
    if (result === 'uploaded') log.info('ícono del bot subido como foto de perfil');
  } catch (error) {
    log.warn({ err: error }, 'no pude poner el ícono del bot (sigue sin foto)');
  }
};

const expectJson = async <T>(response: Response, what: string): Promise<T> => {
  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 300);
    } catch {
      // sin cuerpo
    }
    throw new Error(`${what} falló: ${response.status} ${detail}`.trim());
  }
  return (await response.json()) as T;
};
