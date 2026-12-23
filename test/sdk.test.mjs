import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { Mailcandor, verifyWebhook } from '../dist/index.js';

function fakeFetch(status, body, seen) {
  return async (url, init) => { seen.push({ url: String(url), init }); return new Response(JSON.stringify(body), { status }); };
}

test('send posts the API body with auth, idempotency and camelCase aliases', async () => {
  const seen = [];
  const mc = new Mailcandor('mc_live_test', { fetch: fakeFetch(202, { id: 'e1', status: 'queued' }, seen) });
  const { data, error } = await mc.emails.send(
    { from: 'A <a@x.test>', to: 'b@y.test', subject: 'Hi', text: 'Hi', replyTo: 'r@y.test', scheduledAt: 'in 1 hour', attachments: [{ filename: 'a.txt', content: Buffer.from('hey') }] },
    { idempotencyKey: 'k1' },
  );
  assert.equal(error, null);
  assert.equal(data.id, 'e1');
  assert.equal(seen[0].url, 'https://api.mailcandor.com/v1/emails');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer mc_live_test');
  assert.equal(seen[0].init.headers['Idempotency-Key'], 'k1');
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.reply_to, 'r@y.test');
  assert.equal(body.scheduled_at, 'in 1 hour');
  assert.equal(body.attachments[0].content, Buffer.from('hey').toString('base64'));
  assert.equal(body.replyTo, undefined);
});

test('an API error comes back as error, never thrown', async () => {
  const mc = new Mailcandor('k', { fetch: fakeFetch(403, { error: { type: 'domain_not_verified', message: 'nope', field: 'from' } }, []) });
  const { data, error } = await mc.emails.send({ from: 'a@x.test', to: 'b@y.test', subject: 's', text: 't' });
  assert.equal(data, null);
  assert.deepEqual(error, { type: 'domain_not_verified', message: 'nope', field: 'from', status: 403 });
});

test('a network failure comes back as network_error', async () => {
  const mc = new Mailcandor('k', { fetch: async () => { throw new Error('ECONNREFUSED'); } });
  const { error } = await mc.domains.list();
  assert.equal(error.type, 'network_error');
});

test('query params and paths are built for list, receiving and webhooks', async () => {
  const seen = [];
  const mc = new Mailcandor('k', { baseUrl: 'https://example.test/v1/', fetch: fakeFetch(200, { data: [], has_more: false }, seen) });
  await mc.emails.list({ limit: 10, status: 'bounced' });
  await mc.receiving.attachments.get('e 1', 'a1');
  await mc.webhooks.replay('w1', 'm1');
  assert.equal(seen[0].url, 'https://example.test/v1/emails?limit=10&status=bounced');
  assert.equal(seen[1].url, 'https://example.test/v1/emails/receiving/e%201/attachments/a1');
  assert.equal(seen[2].init.method, 'POST');
});

test('verifyWebhook accepts a real signature and refuses a wrong one or an old one', () => {
  const secret = 'mcws_' + Buffer.from('k'.repeat(32)).toString('base64');
  const payload = JSON.stringify({ type: 'email.delivered', data: { email_id: 'e1' } });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', Buffer.from('k'.repeat(32))).update(`m1.${ts}.${payload}`).digest('base64');
  const event = verifyWebhook({ payload, secret, headers: { 'webhook-id': 'm1', 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` } });
  assert.equal(event.type, 'email.delivered');
  assert.throws(() => verifyWebhook({ payload: payload + ' ', secret, headers: { 'svix-id': 'm1', 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` } }), /does not match/);
  assert.throws(() => verifyWebhook({ payload, secret, headers: { 'webhook-id': 'm1', 'webhook-timestamp': String(Number(ts) - 3600), 'webhook-signature': `v1,${sig}` } }), /too old/);
});

test('missing key fails loudly at construction', () => {
  const saved = process.env.MAILCANDOR_API_KEY; delete process.env.MAILCANDOR_API_KEY;
  assert.throws(() => new Mailcandor(), /Missing API key/);
  if (saved) process.env.MAILCANDOR_API_KEY = saved;
});

test('apiKeys.remove revokes with DELETE', async () => {
  const seen = [];
  const mc = new Mailcandor('k', { fetch: async (url, init) => { seen.push({ url: String(url), init }); return new Response(null, { status: 204 }); } });
  const { error } = await mc.apiKeys.remove('k1');
  assert.equal(error, null);
  assert.equal(seen[0].init.method, 'DELETE');
  assert.equal(seen[0].url, 'https://api.mailcandor.com/v1/api-keys/k1');
});

test('contacts and broadcasts build nested paths, and send posts a body', async () => {
  const seen = [];
  const mc = new Mailcandor('k', { fetch: fakeFetch(200, {}, seen) });
  await mc.contacts.update('a1', 'jo+x@b.test', { first_name: 'Jo' });
  await mc.broadcasts.send('b1');
  await mc.auditEvents.list({ action: 'member.' });
  assert.equal(seen[0].url, 'https://api.mailcandor.com/v1/audiences/a1/contacts/jo%2Bx%40b.test');
  assert.equal(seen[0].init.method, 'PATCH');
  assert.equal(seen[1].url, 'https://api.mailcandor.com/v1/broadcasts/b1/send');
  assert.equal(seen[1].init.body, '{}');
  assert.equal(seen[2].url, 'https://api.mailcandor.com/v1/audit-events?action=member.');
});

test('CommonJS code can require the package', () => {
  assert.equal(typeof createRequire(import.meta.url)('mailcandor').Mailcandor, 'function');
});
