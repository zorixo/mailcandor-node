/**
 * Mailcandor for Node.js and TypeScript. Every call resolves to `{ data, error }` and never
 * throws for an API error, so a failed send cannot crash the request that triggered it.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export type MailcandorError = { type: string; message: string; field?: string | null; status: number };
export type Result<T> = { data: T; error: null } | { data: null; error: MailcandorError };
export type Page<T> = { data: T[]; has_more: boolean };
export type ListParams = { limit?: number; after?: string; before?: string };

export type Attachment = { filename: string; content: string | Buffer; content_type?: string; content_id?: string };
export type SendEmail = {
  /** Required unless the template sets it. */
  from?: string;
  to: string | string[];
  /** Required unless the template sets it. */
  subject?: string;
  html?: string;
  text?: string;
  cc?: string | string[];
  bcc?: string | string[];
  reply_to?: string | string[];
  /** Same as reply_to, Resend-style. */
  replyTo?: string | string[];
  headers?: Record<string, string>;
  tags?: Array<{ name: string; value: string }> | Record<string, string>;
  attachments?: Attachment[];
  /** ISO 8601 or "in 10 minutes" / "in 2 hours" / "in 3 days", up to 30 days ahead. */
  scheduled_at?: string;
  scheduledAt?: string | Date;
  /** Send a stored template instead of html and text. */
  template?: { id: string; variables?: Record<string, string | number> };
};

export type ContactInput = { first_name?: string | null; last_name?: string | null; unsubscribed?: boolean; topics?: Array<{ id: string; subscription: 'opt_in' | 'opt_out' }> };
export type BroadcastInput = { audience_id: string; from: string; subject: string; topic_id?: string | null; name?: string | null; reply_to?: string | string[]; html?: string | null; text?: string | null };
export type TemplateInput = {
  name: string; from?: string | null; subject?: string | null; reply_to?: string | string[]; html?: string | null; text?: string | null;
  variables?: Array<{ key: string; type?: 'string' | 'number'; fallback_value?: string | number | null }>;
};
export type Deleted = { object: string; id: string; deleted: boolean };
export type RequestOptions = { idempotencyKey?: string };

export type Options = {
  /** Defaults to https://api.mailcandor.com/v1 */
  baseUrl?: string;
  /** Request timeout in milliseconds. Default 30 000. */
  timeout?: number;
  fetch?: typeof fetch;
};

type Json = Record<string, unknown>;

export class Mailcandor {
  readonly emails: Emails;
  readonly batch: Batch;
  readonly domains: Domains;
  readonly apiKeys: ApiKeys;
  readonly webhooks: Webhooks;
  readonly receiving: Receiving;
  readonly suppressions: Suppressions;
  readonly reviews: Reviews;
  readonly audiences: Audiences;
  readonly contacts: Contacts;
  readonly topics: Topics;
  readonly broadcasts: Broadcasts;
  readonly templates: Templates;
  readonly auditEvents: AuditEvents;
  private readonly key: string;
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly fetcher: typeof fetch;

  constructor(apiKey?: string, options: Options = {}) {
    const key = apiKey ?? (typeof process !== 'undefined' ? process.env.MAILCANDOR_API_KEY : undefined);
    if (!key) throw new Error('Missing API key. Pass it to new Mailcandor("mc_live_...") or set MAILCANDOR_API_KEY.');
    this.key = key;
    this.baseUrl = (options.baseUrl ?? 'https://api.mailcandor.com/v1').replace(/\/+$/, '');
    this.timeout = options.timeout ?? 30_000;
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.emails = new Emails(this);
    this.batch = new Batch(this);
    this.domains = new Domains(this);
    this.apiKeys = new ApiKeys(this);
    this.webhooks = new Webhooks(this);
    this.receiving = new Receiving(this);
    this.suppressions = new Suppressions(this);
    this.reviews = new Reviews(this);
    this.audiences = new Audiences(this);
    this.contacts = new Contacts(this);
    this.topics = new Topics(this);
    this.broadcasts = new Broadcasts(this);
    this.templates = new Templates(this);
    this.auditEvents = new AuditEvents(this);
  }

  /** Which team and permission this key has. */
  whoami() { return this.request<{ team: string; key: string; permission: string }>('GET', '/whoami'); }

  /** This month's usage. */
  usage() { return this.request<Json>('GET', '/usage'); }

  /** @internal */
  async request<T>(method: string, path: string, body?: unknown, opts: RequestOptions & { query?: Json } = {}): Promise<Result<T>> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.key}`,
      Accept: 'application/json',
      'User-Agent': 'mailcandor-node/1.0.0',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    try {
      const res = await this.fetcher(url, {
        method, headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeout),
      });
      const text = await res.text();
      const json = text ? JSON.parse(text) : null;
      if (!res.ok) {
        const e = (json && json.error) || {};
        return { data: null, error: { type: e.type ?? 'http_error', message: e.message ?? `HTTP ${res.status}`, field: e.field ?? null, status: res.status } };
      }
      return { data: json as T, error: null };
    } catch (err) {
      return { data: null, error: { type: 'network_error', message: err instanceof Error ? err.message : String(err), status: 0 } };
    }
  }
}

/** Turn SDK-friendly input into the API's body: camelCase aliases, Buffers to base64. */
export function toSendBody(e: SendEmail): Json {
  const { replyTo, scheduledAt, attachments, ...rest } = e;
  const body: Json = { ...rest };
  if (replyTo !== undefined && body.reply_to === undefined) body.reply_to = replyTo;
  if (scheduledAt !== undefined && body.scheduled_at === undefined) body.scheduled_at = scheduledAt instanceof Date ? scheduledAt.toISOString() : scheduledAt;
  if (attachments) body.attachments = attachments.map((a) => ({ ...a, content: typeof a.content === 'string' ? a.content : Buffer.from(a.content).toString('base64') }));
  return body;
}

class Emails {
  constructor(private c: Mailcandor) {}
  send(email: SendEmail, opts: RequestOptions = {}) { return this.c.request<{ id: string; status: string }>('POST', '/emails', toSendBody(email), opts); }
  get(id: string) { return this.c.request<Json>('GET', `/emails/${encodeURIComponent(id)}`); }
  list(params: ListParams & { status?: string } = {}) { return this.c.request<Page<Json>>('GET', '/emails', undefined, { query: params }); }
  /** Move a scheduled email. */
  update(id: string, params: { scheduled_at: string }) { return this.c.request<Json>('PATCH', `/emails/${encodeURIComponent(id)}`, params); }
  /** Stop a scheduled email. */
  cancel(id: string) { return this.c.request<Json>('POST', `/emails/${encodeURIComponent(id)}/cancel`); }
  /** Score an email for spam signs without sending it. */
  check(email: Pick<SendEmail, 'subject' | 'html' | 'text' | 'headers' | 'attachments'>) { return this.c.request<Json>('POST', '/emails/check', toSendBody(email as SendEmail)); }
}

class Batch {
  constructor(private c: Mailcandor) {}
  /** Up to 100 emails, all or none. No attachments or scheduling. */
  send(emails: SendEmail[], opts: RequestOptions = {}) { return this.c.request<{ data: Array<{ id: string }> }>('POST', '/emails/batch', emails.map(toSendBody), opts); }
}

class Domains {
  constructor(private c: Mailcandor) {}
  create(params: { name: string; custom_return_path?: string }) { return this.c.request<Json>('POST', '/domains', params); }
  list(params: ListParams = {}) { return this.c.request<Page<Json>>('GET', '/domains', undefined, { query: params }); }
  get(id: string) { return this.c.request<Json>('GET', `/domains/${encodeURIComponent(id)}`); }
  /** Remove a domain. Sending from it stops at once. */
  remove(id: string) { return this.c.request<null>('DELETE', `/domains/${encodeURIComponent(id)}`); }
  verify(id: string) { return this.c.request<Json>('POST', `/domains/${encodeURIComponent(id)}/verify`); }
  health(id: string) { return this.c.request<Json>('GET', `/domains/${encodeURIComponent(id)}/health`); }
}

class ApiKeys {
  constructor(private c: Mailcandor) {}
  create(params: { name: string; permission?: 'full' | 'sending'; domain_id?: string }) { return this.c.request<{ id: string; name: string; permission: string; token: string }>('POST', '/api-keys', params); }
  list(params: ListParams = {}) { return this.c.request<Page<Json>>('GET', '/api-keys', undefined, { query: params }); }
  /** Revoke a key. It stops working at once. */
  remove(id: string) { return this.c.request<null>('DELETE', `/api-keys/${encodeURIComponent(id)}`); }
}

class Receiving {
  readonly attachments: ReceivingAttachments;
  constructor(private c: Mailcandor) { this.attachments = new ReceivingAttachments(c); }
  list(params: ListParams = {}) { return this.c.request<Page<Json>>('GET', '/emails/receiving', undefined, { query: params }); }
  get(id: string) { return this.c.request<Json>('GET', `/emails/receiving/${encodeURIComponent(id)}`); }
}

class ReceivingAttachments {
  constructor(private c: Mailcandor) {}
  list(emailId: string) { return this.c.request<{ data: Json[] }>('GET', `/emails/receiving/${encodeURIComponent(emailId)}/attachments`); }
  get(emailId: string, attachmentId: string) { return this.c.request<Json>('GET', `/emails/receiving/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(attachmentId)}`); }
}

class Suppressions {
  constructor(private c: Mailcandor) {}
  list(params: ListParams & { email?: string } = {}) { return this.c.request<Page<Json>>('GET', '/suppressions', undefined, { query: params }); }
  create(params: { email?: string; emails?: string[]; reason?: string }) { return this.c.request<{ added: number }>('POST', '/suppressions', params); }
  remove(id: string) { return this.c.request<null>('DELETE', `/suppressions/${encodeURIComponent(id)}`); }
}

class Reviews {
  constructor(private c: Mailcandor) {}
  list(params: ListParams = {}) { return this.c.request<Page<Json>>('GET', '/reviews', undefined, { query: params }); }
  get(id: string) { return this.c.request<Json>('GET', `/reviews/${encodeURIComponent(id)}`); }
  reply(id: string, params: { body: string }) { return this.c.request<Json>('POST', `/reviews/${encodeURIComponent(id)}/reply`, params); }
}

class Audiences {
  constructor(private c: Mailcandor) {}
  create(params: { name: string }) { return this.c.request<Json & { id: string }>('POST', '/audiences', params); }
  list(params: ListParams = {}) { return this.c.request<Page<Json>>('GET', '/audiences', undefined, { query: params }); }
  get(id: string) { return this.c.request<Json>('GET', `/audiences/${encodeURIComponent(id)}`); }
  /** Delete an audience and its contacts. */
  remove(id: string) { return this.c.request<Deleted>('DELETE', `/audiences/${encodeURIComponent(id)}`); }
}

/** People in an audience. `contact` is a contact's id or email address. */
class Contacts {
  constructor(private c: Mailcandor) {}
  private path(audienceId: string, contact?: string) { return `/audiences/${encodeURIComponent(audienceId)}/contacts${contact === undefined ? '' : `/${encodeURIComponent(contact)}`}`; }
  create(audienceId: string, params: ContactInput & { email: string }) { return this.c.request<{ id: string }>('POST', this.path(audienceId), params); }
  list(audienceId: string, params: ListParams = {}) { return this.c.request<Page<Json>>('GET', this.path(audienceId), undefined, { query: params }); }
  get(audienceId: string, contact: string) { return this.c.request<Json>('GET', this.path(audienceId, contact)); }
  update(audienceId: string, contact: string, params: ContactInput) { return this.c.request<{ id: string }>('PATCH', this.path(audienceId, contact), params); }
  remove(audienceId: string, contact: string) { return this.c.request<Deleted>('DELETE', this.path(audienceId, contact)); }
}

class Topics {
  constructor(private c: Mailcandor) {}
  create(params: { name: string; description?: string; default_subscription?: 'opt_in' | 'opt_out' }) { return this.c.request<{ id: string }>('POST', '/topics', params); }
  list(params: ListParams = {}) { return this.c.request<Page<Json>>('GET', '/topics', undefined, { query: params }); }
  get(id: string) { return this.c.request<Json>('GET', `/topics/${encodeURIComponent(id)}`); }
  update(id: string, params: { name?: string; description?: string | null }) { return this.c.request<{ id: string }>('PATCH', `/topics/${encodeURIComponent(id)}`, params); }
  remove(id: string) { return this.c.request<Deleted>('DELETE', `/topics/${encodeURIComponent(id)}`); }
}

class Broadcasts {
  constructor(private c: Mailcandor) {}
  /** Create a draft. Nothing is sent until send(). */
  create(params: BroadcastInput) { return this.c.request<{ id: string }>('POST', '/broadcasts', params); }
  list(params: ListParams = {}) { return this.c.request<Page<Json>>('GET', '/broadcasts', undefined, { query: params }); }
  get(id: string) { return this.c.request<Json>('GET', `/broadcasts/${encodeURIComponent(id)}`); }
  update(id: string, params: Partial<BroadcastInput>) { return this.c.request<{ id: string }>('PATCH', `/broadcasts/${encodeURIComponent(id)}`, params); }
  /** Send to every subscribed contact, now or at scheduled_at. */
  send(id: string, params: { scheduled_at?: string } = {}) { return this.c.request<{ id: string; status: string; scheduled_at: string | null }>('POST', `/broadcasts/${encodeURIComponent(id)}/send`, params); }
  /** Delete a draft, or cancel a scheduled broadcast. */
  remove(id: string) { return this.c.request<Deleted>('DELETE', `/broadcasts/${encodeURIComponent(id)}`); }
}

class Templates {
  constructor(private c: Mailcandor) {}
  create(params: TemplateInput) { return this.c.request<{ id: string }>('POST', '/templates', params); }
  list(params: ListParams = {}) { return this.c.request<Page<Json>>('GET', '/templates', undefined, { query: params }); }
  get(id: string) { return this.c.request<Json>('GET', `/templates/${encodeURIComponent(id)}`); }
  update(id: string, params: Partial<TemplateInput>) { return this.c.request<{ id: string }>('PATCH', `/templates/${encodeURIComponent(id)}`, params); }
  remove(id: string) { return this.c.request<Deleted>('DELETE', `/templates/${encodeURIComponent(id)}`); }
}

class AuditEvents {
  constructor(private c: Mailcandor) {}
  /** action: one action, or a prefix ending in a dot such as "member." */
  list(params: ListParams & { action?: string } = {}) { return this.c.request<Page<Json>>('GET', '/audit-events', undefined, { query: params }); }
}

class Webhooks {
  constructor(private c: Mailcandor) {}
  /** The reply holds signing_secret, shown this once. */
  create(params: { url: string; events: string[] }) { return this.c.request<Json & { signing_secret: string }>('POST', '/webhooks', params); }
  list(params: ListParams = {}) { return this.c.request<Page<Json>>('GET', '/webhooks', undefined, { query: params }); }
  get(id: string) { return this.c.request<Json>('GET', `/webhooks/${encodeURIComponent(id)}`); }
  update(id: string, params: { url?: string; events?: string[]; status?: 'enabled' | 'disabled' }) { return this.c.request<Json>('PATCH', `/webhooks/${encodeURIComponent(id)}`, params); }
  remove(id: string) { return this.c.request<null>('DELETE', `/webhooks/${encodeURIComponent(id)}`); }
  rotateSecret(id: string) { return this.c.request<Json>('POST', `/webhooks/${encodeURIComponent(id)}/rotate-secret`); }
  messages(id: string, params: ListParams = {}) { return this.c.request<Page<Json>>('GET', `/webhooks/${encodeURIComponent(id)}/messages`, undefined, { query: params }); }
  attempts(id: string, messageId: string) { return this.c.request<Json>('GET', `/webhooks/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/attempts`); }
  replay(id: string, messageId: string) { return this.c.request<Json>('POST', `/webhooks/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/replay`); }
  /** Check a delivery's signature. See verifyWebhook. */
  verify(args: VerifyArgs) { return verifyWebhook(args); }
}

export type VerifyArgs = {
  /** The raw request body, exactly as received (not re-serialised JSON). */
  payload: string;
  headers: Record<string, string | string[] | undefined> | Headers;
  /** The webhook's signing secret, mcws_... (whsec_... also accepted). */
  secret: string;
  /** Seconds a delivery may be old or early. Default 300. */
  tolerance?: number;
};

/**
 * Verify a Mailcandor webhook (Standard Webhooks signing, also sent as svix-*). Returns the
 * parsed event, or throws if the signature or timestamp is wrong.
 */
export function verifyWebhook({ payload, headers, secret, tolerance = 300 }: VerifyArgs): Json {
  const get = (name: string) => {
    if (headers instanceof Headers) return headers.get(name) ?? undefined;
    const v = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  };
  const id = get('webhook-id') ?? get('svix-id');
  const ts = get('webhook-timestamp') ?? get('svix-timestamp');
  const sigs = get('webhook-signature') ?? get('svix-signature');
  if (!id || !ts || !sigs) throw new Error('Missing webhook signature headers');
  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(ts));
  if (!Number.isFinite(age) || age > tolerance) throw new Error('Webhook timestamp is too old or too far ahead');
  const key = Buffer.from(secret.replace(/^(mcws_|whsec_)/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${ts}.${payload}`).digest();
  const ok = sigs.split(' ').some((part) => {
    const [version, value] = part.split(',', 2);
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!ok) throw new Error('Webhook signature does not match');
  return JSON.parse(payload);
}

export default Mailcandor;
