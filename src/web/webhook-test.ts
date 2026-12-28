// Prueba de webhook desde el panel: lee la configuración actual de .env,
// envía un evento "webhook_test" y devuelve SOLO JSON sin URLs ni tokens.

import { loadConfig } from '../config.js';
import { buildNotificationBody, detectWebhookKind, type WebhookKind } from '../notifier.js';
import { postJson } from '../webhook.js';

interface Target {
  label: string;
  kind: WebhookKind;
  url: string;
  chatId?: string;
}

function emit(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function main(): Promise<number> {
  const config = loadConfig({});
  const targets: Target[] = [];
  if (config.notifier.webhookUrl) {
    targets.push({
      label: 'principal',
      kind: detectWebhookKind(config.notifier.webhookUrl),
      url: config.notifier.webhookUrl,
    });
  }
  if (config.notifier.telegramBotToken && config.notifier.telegramChatId) {
    targets.push({
      label: 'telegram',
      kind: 'telegram',
      url: `https://api.telegram.org/bot${config.notifier.telegramBotToken}/sendMessage`,
      chatId: config.notifier.telegramChatId,
    });
  }
  if (targets.length === 0) {
    emit({ ok: false, error: 'no_webhook_configured' });
    return 0;
  }

  const data = {
    level: 'info' as const,
    event: 'webhook_test',
    text: `[MyBrute Bot] INFO webhook_test: Prueba de webhook desde el panel de La Bruta (${new Date().toISOString()})`,
    message: 'Prueba de webhook desde el panel de La Bruta',
    context: { source: 'web-panel' },
  };
  const results: Array<{
    channel: string;
    kind: WebhookKind;
    ok: boolean;
    status: number | null;
    attempts: number;
    durationMs: number;
    error: string | null;
  }> = [];
  for (const target of targets) {
    const result = await postJson(target.url, buildNotificationBody(target.kind, 'web-panel', data, target.chatId), {
      timeoutMs: config.notifier.timeoutMs,
      maxRetries: config.notifier.maxRetries,
      baseDelayMs: config.notifier.retryBaseDelayMs,
      maxDelayMs: config.notifier.retryMaxDelayMs,
      label: `webhook_test:${target.kind}`,
    });
    results.push({
      channel: target.label,
      kind: target.kind,
      ok: result.ok,
      status: result.status,
      attempts: result.attempts,
      durationMs: result.durationMs,
      error: result.error,
    });
  }
  emit({ ok: results.some((result) => result.ok), testedAt: new Date().toISOString(), results });
  return results.every((result) => result.ok) ? 0 : 1;
}

main().catch(() => {
  emit({ ok: false, error: 'error' });
  process.exitCode = 1;
});
