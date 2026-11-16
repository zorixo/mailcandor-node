# Mailcandor for Node.js

Official Node.js and TypeScript SDK for the [Mailcandor](https://mailcandor.com) email API. No dependencies; Node 18 or later.

```bash
npm install mailcandor
```

```ts
import { Mailcandor } from 'mailcandor';

const mailcandor = new Mailcandor(process.env.MAILCANDOR_API_KEY);

const { data, error } = await mailcandor.emails.send({
  from: 'Acme <hello@acme.com>',
  to: 'sam@example.com',
  subject: 'Your login code',
  html: '<p>Your code is <b>481 203</b></p>',
  replyTo: 'support@acme.com',
});
```

Every call returns `{ data, error }` and never throws for an API or network error.

## What it covers

| Area | Methods |
|---|---|
| Emails | `emails.send`, `get`, `list`, `update` (reschedule), `cancel`, `check` (spam score, no send) |
| Batch | `batch.send` (up to 100) |
| Scheduling | `scheduledAt: 'in 2 hours'` or an ISO date, up to 30 days |
| Domains | `domains.create` (incl. `custom_return_path`), `list`, `get`, `verify`, `health` |
| API keys | `apiKeys.create` (`sending` keys can be locked to one domain), `list`, `remove` (revoke) |
| Receiving | `receiving.list`, `get`, `attachments.list`, `attachments.get` (signed `download_url`) |
| Webhooks | `webhooks.create`, `list`, `get`, `update`, `remove`, `rotateSecret`, `messages`, `attempts`, `replay` |
| Suppressions, reviews | `suppressions.*`, `reviews.*`, `usage()`, `whoami()` |

## Verifying webhooks

```ts
import { verifyWebhook } from 'mailcandor';

app.post('/webhooks/mailcandor', express.raw({ type: 'application/json' }), (req, res) => {
  const event = verifyWebhook({ payload: req.body.toString(), headers: req.headers, secret: process.env.MAILCANDOR_WEBHOOK_SECRET! });
  // event.type: 'email.delivered', 'email.bounced', 'email.received', ...
  res.sendStatus(200);
});
```

## Development

```bash
npm install
npm test
```
