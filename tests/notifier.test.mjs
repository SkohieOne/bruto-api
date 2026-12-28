// Tests del notificador: detección de destino, cuerpos Discord/Slack/JSON/Telegram,
// reintentos con backoff y supresión en DRY_RUN.
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { buildNotificationBody, detectWebhookKind, Notifier } from '../dist/notifier.js';
import { fakeLogger, makeConfig } from './helpers/config.mjs';

function captureLogger() {
  const entries = [];
  const push = (m, d) => entries.push({ m, d });
  return { entries, logger: { info: push, warn: push, error: push, debug() {} } };
}

function startHookServer(responses) {
  const hits = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = null;
      }
      hits.push({ method: req.method, body });
      const status = responses[Math.min(hits.length - 1, responses.length - 1)] ?? 204;
      res.writeHead(status, status === 204 ? undefined : { 'Content-Type': 'application/json' });
      res.end(status === 204 ? undefined : JSON.stringify({ message: status >= 400 ? 'fallo simulado' : 'ok' }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        hits,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test('detectWebhookKind identifica Discord, Slack y genérico', () => {
  assert.equal(detectWebhookKind('https://discord.com/api/webhooks/123/abc'), 'discord');
  assert.equal(detectWebhookKind('https://ptb.discord.com/api/webhooks/1/x'), 'discord');
  assert.equal(detectWebhookKind('https://hooks.slack.com/services/T/B/X'), 'slack');
  assert.equal(detectWebhookKind('https://example.test/hook'), 'generic');
  assert.equal(detectWebhookKind('no-es-url'), 'generic');
});

test('buildNotificationBody genera cuerpos para cada destino', () => {
  const data = {
    level: 'critical',
    event: 'paused_auth',
    text: '[MyBrute Bot] CRITICAL paused_auth: sesión',
    message: 'sesión',
    context: { code: 'AUTH_REQUIRED' },
  };
  assert.deepEqual(buildNotificationBody('discord', 'run-1', data), { content: data.text });
  assert.deepEqual(buildNotificationBody('slack', 'run-1', data), { text: data.text.slice(0, 3900) });
  const generic = buildNotificationBody('generic', 'run-1', data);
  assert.equal(generic.source, 'mybrute-bot');
  assert.equal(generic.runId, 'run-1');
  assert.equal(generic.event, 'paused_auth');
  assert.equal(generic.level, 'critical');
  assert.deepEqual(generic.context, { code: 'AUTH_REQUIRED' });
  const telegram = buildNotificationBody('telegram', 'run-1', data, '42');
  assert.equal(telegram.chat_id, '42');
  assert.equal(telegram.text, data.text.slice(0, 4000));
});

test('Notifier reintenta 500 y luego entrega el webhook genérico', async () => {
  const server = await startHookServer([500, 204]);
  const { entries, logger } = captureLogger();
  try {
    const config = makeConfig({ WEBHOOK_URL: `${server.url}/hooks`, WEBHOOK_MAX_RETRIES: '2' });
    await new Notifier(config, logger, 'run-12345678').critical('paused_auth', 'Sesión caducada', { code: 'AUTH_REQUIRED' });
    assert.equal(server.hits.length, 2);
    assert.equal(server.hits[1].method, 'POST');
    assert.equal(server.hits[1].body.event, 'paused_auth');
    assert.equal(server.hits[1].body.level, 'critical');
    assert.match(server.hits[1].body.text, /paused_auth/);
    assert.ok(entries.some((entry) => entry.m === 'webhook_attempt_failed'));
    assert.ok(entries.some((entry) => entry.m === 'webhook_retry_scheduled'));
    const sent = entries.find((entry) => entry.m === 'notification_sent');
    assert.equal(sent?.d.attempts, 2);
    assert.equal(sent?.d.channel, 'generic');
  } finally {
    await server.close();
  }
});

test('Notifier no reintenta un 400 y registra notification_failed', async () => {
  const server = await startHookServer([400]);
  const { entries, logger } = captureLogger();
  try {
    const config = makeConfig({ WEBHOOK_URL: `${server.url}/hooks`, WEBHOOK_MAX_RETRIES: '3' });
    await new Notifier(config, logger, 'run-12345678').critical('error', 'Fallo inesperado');
    assert.equal(server.hits.length, 1);
    const failed = entries.find((entry) => entry.m === 'notification_failed');
    assert.equal(failed?.d.status, 400);
    assert.equal(failed?.d.attempts, 1);
  } finally {
    await server.close();
  }
});

test('Notifier no envía nada en DRY_RUN ni sin destinos', async () => {
  const server = await startHookServer([204]);
  try {
    const dry = makeConfig({ WEBHOOK_URL: `${server.url}/hooks`, DRY_RUN: 'true' });
    await new Notifier(dry, fakeLogger(), 'run-1').critical('run_completed', 'dry');
    await new Notifier(makeConfig({}), fakeLogger(), 'run-1').info('run_completed', 'sin destinos');
    assert.equal(server.hits.length, 0);
  } finally {
    await server.close();
  }
});
