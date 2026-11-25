import { connect } from 'amqplib';
import type { Channel, ChannelModel, ConsumeMessage } from 'amqplib';
import type { Logger } from 'pino';
import { z } from 'zod';

import type { MessageCreatedEvent, MessageInteractionEvent } from '../types.js';

/** Solo los campos que el bot usa de `message.created`. */
const messageCreatedSchema = z.object({
  channelId: z.string().min(1),
  authorId: z.string().min(1),
  content: z.string(),
  serverId: z.string().min(1).optional(),
  messageId: z.string().min(1).optional(),
});

/** `message.interaction`: alguien tocó un botón de un mensaje. */
const messageInteractionSchema = z.object({
  channelId: z.string().min(1),
  messageId: z.string().min(1),
  messageAuthorId: z.string().min(1),
  componentId: z.string().min(1),
  userId: z.string().min(1),
  serverId: z.string().min(1).optional(),
});

const INTERACTION_KEY = 'message.interaction';

export interface CommandConsumerDeps {
  url: string;
  exchange: string;
  queue: string;
  log: Logger;
  /** Procesa un mensaje. Si lanza, el mensaje va a la DLQ (no se reintenta en loop). */
  handle: (event: MessageCreatedEvent) => Promise<void>;
  /** Botones tocados (`message.interaction`). Sin esto la cola no los recibe. */
  handleInteraction?: (event: MessageInteractionEvent) => Promise<void>;
}

const RECONNECT_DELAY_MS = 5_000;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Consumidor de `message.created` de discordia-messaging.
 *
 * Cola propia y durable + DLQ, misma idea que discordia-notifications: ack
 * manual y mensajes inválidos/fallidos a la dead-letter queue. Reconecta solo
 * si se cae el broker.
 */
export class CommandConsumer {
  private model: ChannelModel | undefined;
  private channel: Channel | undefined;
  private stopped = false;
  private ready = false;

  constructor(private readonly deps: CommandConsumerDeps) {}

  get isReady(): boolean {
    return this.ready;
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.connectWithRetry();
  }

  private async connectWithRetry(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.connect();
        return;
      } catch (error) {
        this.deps.log.error({ err: error }, 'falló la conexión a RabbitMQ, reintento en 5 s');
        await sleep(RECONNECT_DELAY_MS);
      }
    }
  }

  private async connect(): Promise<void> {
    const { url, exchange, queue, log } = this.deps;
    const dlx = `${queue}.dlx`;
    const deadQueue = `${queue}.dead`;

    const model = await connect(url);
    model.on('error', (error) => log.error({ err: error }, 'RabbitMQ connection error'));
    model.on('close', () => {
      this.ready = false;
      this.channel = undefined;
      this.model = undefined;
      if (!this.stopped) {
        log.warn('RabbitMQ cerrado, reconectando');
        void this.connectWithRetry();
      }
    });

    const channel = await model.createChannel();
    channel.on('error', (error) => log.error({ err: error }, 'RabbitMQ channel error'));

    await channel.assertExchange(exchange, 'topic', { durable: true });
    await channel.assertExchange(dlx, 'topic', { durable: true });
    await channel.assertQueue(deadQueue, { durable: true });
    await channel.bindQueue(deadQueue, dlx, '#');
    await channel.assertQueue(queue, {
      durable: true,
      arguments: { 'x-dead-letter-exchange': dlx },
    });
    await channel.bindQueue(queue, exchange, 'message.created');
    if (this.deps.handleInteraction) await channel.bindQueue(queue, exchange, INTERACTION_KEY);
    await channel.prefetch(10);

    await channel.consume(
      queue,
      (msg) => {
        if (msg) void this.onMessage(channel, msg);
      },
      { noAck: false },
    );

    this.model = model;
    this.channel = channel;
    this.ready = true;
    log.info({ exchange, queue }, 'consumidor de comandos listo');
  }

  private async onMessage(channel: Channel, msg: ConsumeMessage): Promise<void> {
    if (msg.fields.routingKey === INTERACTION_KEY) {
      await this.onInteraction(channel, msg);
      return;
    }
    const event = this.parse(msg);
    if (!event) {
      this.deps.log.warn('message.created inválido, a DLQ');
      channel.nack(msg, false, false);
      return;
    }
    try {
      await this.deps.handle(event);
      channel.ack(msg);
    } catch (error) {
      this.deps.log.error({ err: error, channelId: event.channelId }, 'falló el manejo del comando, a DLQ');
      channel.nack(msg, false, false);
    }
  }

  private async onInteraction(channel: Channel, msg: ConsumeMessage): Promise<void> {
    const event = this.parseWith(msg, messageInteractionSchema);
    if (!event || !this.deps.handleInteraction) {
      this.deps.log.warn('message.interaction inválido, a DLQ');
      channel.nack(msg, false, false);
      return;
    }
    try {
      await this.deps.handleInteraction(event);
      channel.ack(msg);
    } catch (error) {
      this.deps.log.error({ err: error, channelId: event.channelId }, 'falló el manejo del botón, a DLQ');
      channel.nack(msg, false, false);
    }
  }

  private parseWith<T>(msg: ConsumeMessage, schema: z.ZodType<T>): T | null {
    let raw: unknown;
    try {
      raw = JSON.parse(msg.content.toString('utf8'));
    } catch {
      return null;
    }
    const result = schema.safeParse(raw);
    return result.success ? result.data : null;
  }

  private parse(msg: ConsumeMessage): MessageCreatedEvent | null {
    let raw: unknown;
    try {
      raw = JSON.parse(msg.content.toString('utf8'));
    } catch {
      return null;
    }
    const result = messageCreatedSchema.safeParse(raw);
    return result.success ? result.data : null;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.ready = false;
    try {
      await this.channel?.close();
    } catch {
      /* ya cerrado */
    }
    try {
      await this.model?.close();
    } catch {
      /* ya cerrado */
    }
  }
}
