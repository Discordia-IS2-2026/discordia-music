/** Tipos compartidos: formas de las respuestas de gateway/servers/messaging. */

export interface ServerSummary {
  id: string;
  name: string;
  iconUrl: string | null;
  ownerId: string;
}

export interface ChannelInfo {
  id: string;
  serverId: string;
  name: string;
  type: 'TEXT' | 'VOICE';
  topic: string | null;
  categoryId: string | null;
  position: number;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  name: string;
  avatar_url: string | null;
}

/** Una canción en la cola. */
export interface Track {
  id: string;
  title: string;
  durationSec: number | null;
  /** Query original del usuario (URL o búsqueda); se usa para resolver el audio. */
  query: string;
  requestedBy: string;
  requestedByName: string;
}

/** Evento message.created de discordia-messaging (routing key del exchange). */
export interface MessageCreatedEvent {
  channelId: string;
  authorId: string;
  content: string;
  serverId?: string;
  messageId?: string;
}

/** Botón de un mensaje (contrato de discordia-messaging, "Botones"). */
export interface MessageComponent {
  type: 'button';
  id: string;
  label: string;
  emoji?: string;
}

/** Evento message.interaction: alguien tocó un botón de un mensaje. */
export interface MessageInteractionEvent {
  channelId: string;
  messageId: string;
  /** El autor del mensaje: el bot solo atiende los suyos. */
  messageAuthorId: string;
  componentId: string;
  userId: string;
  serverId?: string;
}
