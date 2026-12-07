export interface ParsedCommand {
  name: string;
  args: string[];
}

/**
 * Parsea un mensaje como comando in-chat.
 *
 * Devuelve null si el mensaje no empieza con el prefijo o no tiene nombre de
 * comando. `!Play x` y `!play   x` producen el mismo resultado.
 */
export const parseCommand = (content: string, prefix: string): ParsedCommand | null => {
  const trimmed = content.trim();
  if (!prefix || !trimmed.startsWith(prefix)) return null;

  const withoutPrefix = trimmed.slice(prefix.length).trim();
  if (withoutPrefix.length === 0) return null;

  const parts = withoutPrefix.split(/\s+/);
  const name = (parts.shift() ?? '').toLowerCase();
  if (name.length === 0) return null;

  return { name, args: parts };
};

/** Alias cortos de comandos. */
export const COMMAND_ALIASES: Readonly<Record<string, string>> = {
  p: 'play',
  q: 'queue',
  np: 'nowplaying',
  s: 'skip',
};

export const resolveCommandName = (name: string): string => COMMAND_ALIASES[name] ?? name;
