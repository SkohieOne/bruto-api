// Notificador opcional por webhook (Discord, Slack, JSON genérico o Telegram).
// Reintentos con backoff exponencial + jitter solo en fallos transitorios.
// Nunca lanza errores hacia el bot y nunca registra URLs/tokens completos.
// En DRY_RUN se suprime el envío.

import type { AppConfig } from './config.js';
import { errorMessage } from './errors.js';
import type { Logger } from './logger.js';
import { postJson } from './webhook.js';

export type NotificationLevel = 'info' | 'warning' | 'critical';

export type WebhookKind = 'discord' | 'slack' | 'generic' | 'telegram';

type WebhookTarget =
  | { kind: 'discord'; url: string }
  | { kind: 'slack'; url: string }
  | { kind: 'generic'; url: string }
  | { kind: 'telegram'; url: string; chatId: string };

export function detectWebhookKind(url: string): Exclude<WebhookKind, 'telegram'> {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    host = '';
  }
  if (host === 'discord.com' || host.endsWith('.discord.com') || host === 'discordapp.com' || host.endsWith('.discordapp.com')) {
    return 'discord';
  }
  if (host === 'hooks.slack.com' || host.endsWith('.slack.com')) return 'slack';
  return 'generic';
}

export interface NotificationData {
  level: NotificationLevel;
  event: string;
  text: string;
  message: string;
  context: Record<string, unknown>;
}

/** Construye el cuerpo JSON según el destino (función pura, usada también por los tests). */
export function buildNotificationBody(kind: WebhookKind, runId: string, data: NotificationData, chatId?: string): Record<string, unknown> {
  if (kind === 'discord') {
    return { content: data.text.slice(0, 1900) };
  }
  if (kind === 'slack') {
    return { text: data.text.slice(0, 3900) };
  }
  if (kind === 'telegram') {
    return { chat_id: chatId ?? '', text: data.text.slice(0, 4000), disable_web_page_preview: true };
  }
  return {
    source: 'mybrute-bot',
    runId,
    level: data.level,
    event: data.event,
    text: data.text,
    message: data.message,
    context: data.context,
    timestamp: new Date().toISOString(),
  };
}

export class Notifier {
  private readonly targets: WebhookTarget[];

  constructor(
    private readonly config: AppConfig,
    private readonly logger: Logger,
    private readonly runId: string,
  ) {
    this.targets = [];
    const webhookUrl = config.notifier.webhookUrl;
    if (webhookUrl) {
      this.targets.push({ kind: detectWebhookKind(webhookUrl), url: webhookUrl });
    }
    if (config.notifier.telegramBotToken && config.notifier.telegramChatId) {
      this.targets.push({
        kind: 'telegram',
        url: `https://api.telegram.org/bot${config.notifier.telegramBotToken}/sendMessage`,
        chatId: config.notifier.telegramChatId,
      });
    }
  }

  async info(event: string, message: string, context: Record<string, unknown> = {}): Promise<void> {
    await this.notify('info', event, message, context);
  }

  async warning(event: string, message: string, context: Record<string, unknown> = {}): Promise<void> {
    await this.notify('warning', event, message, context);
  }

  async critical(event: string, message: string, context: Record<string, unknown> = {}): Promise<void> {
    await this.notify('critical', event, message, context);
  }

  async notify(level: NotificationLevel, event: string, message: string, context: Record<string, unknown> = {}): Promise<void> {
    if (this.config.dryRun) {
      this.logger.debug('notification_suppressed_dry_run', { event, level });
      return;
    }
    // Filtro por evento configurado desde el panel (NOTIFY_EVENTS). Vacío = todos.
    if (this.config.notifier.notifyEvents && !this.config.notifier.notifyEvents.includes(event)) {
      this.logger.debug('notification_filtered_event', { event, level });
      return;
    }
    if (this.targets.length === 0) {
      if (level !== 'info') this.logger.warn('notification_not_configured', { event });
      return;
    }
    const shortRun = this.runId.slice(0, 8);
    const contextText = this.summarizeContext(context);
    const text =
      `[MyBrute Bot] ${level.toUpperCase()} ${event}: ${message}${contextText ? ` · ${contextText}` : ''} (run ${shortRun})`.slice(0, 3800);
    for (const target of this.targets) {
      await this.send(target, { level, event, text, message, context });
    }
  }

  private summarizeContext(context: Record<string, unknown>): string {
    const keys = Object.keys(context);
    if (keys.length === 0) return '';
    try {
      const json = JSON.stringify(context);
      return json.length > 400 ? `${json.slice(0, 400)}…` : json;
    } catch {
      return '';
    }
  }

  private buildPayload(target: WebhookTarget, data: NotificationData): Record<string, unknown> {
    return buildNotificationBody(target.kind, this.runId, data, target.kind === 'telegram' ? target.chatId : undefined);
  }

  private async send(target: WebhookTarget, data: NotificationData): Promise<void> {
    try {
      const result = await postJson(target.url, this.buildPayload(target, data), {
        timeoutMs: this.config.notifier.timeoutMs,
        maxRetries: this.config.notifier.maxRetries,
        baseDelayMs: this.config.notifier.retryBaseDelayMs,
        maxDelayMs: this.config.notifier.retryMaxDelayMs,
        logger: this.logger,
        label: `notification:${target.kind}`,
      });
      if (result.ok) {
        this.logger.info('notification_sent', {
          channel: target.kind,
          event: data.event,
          level: data.level,
          attempts: result.attempts,
        });
      } else {
        this.logger.error('notification_failed', {
          channel: target.kind,
          event: data.event,
          level: data.level,
          status: result.status,
          attempts: result.attempts,
        });
      }
    } catch (err) {
      // postJson ya maneja sus errores; esto cubre fallos inesperados de construcción.
      this.logger.warn('notification_failed', {
        channel: target.kind,
        event: data.event,
        error: errorMessage(err),
      });
    }
  }
}
