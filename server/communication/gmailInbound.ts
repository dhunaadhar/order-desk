import type Database from 'better-sqlite3';
import crypto from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import type { AttachmentMetadata, BusinessPolicies, NormalizedMessage } from '../../shared/types.js';
import { normalizeAttachments } from './adapters.js';

export type FetchFn = typeof fetch;

export interface ParsedGmailPubSubNotification {
  emailAddress: string;
  historyId: string;
  pubsubMessageId: string;
  subscription: string;
  publishTime: string | null;
}

export interface GmailPubSubAuthOptions {
  headers: Record<string, string | undefined>;
  queryToken?: string;
  expectedAudience?: string;
  expectedServiceAccount?: string;
  expectedVerificationToken?: string;
  /**
   * Injectable OIDC token verifier for deterministic tests.
   * Defaults to google-auth-library OAuth2Client.verifyIdToken().
   */
  oidcVerifier?: (idToken: string, audience: string) => Promise<{
    email?: string;
    email_verified?: boolean;
    aud?: string;
  } | null>;
}

export interface GmailWatchResult {
  historyId: string;
  expiration: string;
  topicName: string;
  configuredAt: string;
}

export interface ExtractedGmailMessage {
  id: string;
  threadId: string;
  sender: string;
  senderName: string | null;
  recipient: string;
  subject: string;
  body: string;
  date: string;
  inReplyTo: string | null;
  messageIdHeader: string | null;
  attachments: Array<{ filename: string; mime_type: string; size_bytes: number }>;
  labelIds: string[];
  isSelfSent: boolean;
}

export interface GmailHistorySyncResult {
  fetchedMessages: ExtractedGmailMessage[];
  skippedDuplicateIds: string[];
  skippedSelfSentIds: string[];
  previousHistoryId: string | null;
  newHistoryId: string;
  historyExpiredRecovered: boolean;
  watchNeedsRenewal: boolean;
  watchRenewed: boolean;
}

const pubSubEnvelopeSchema = z.object({
  message: z.object({
    data: z.string().min(1),
    messageId: z.string().min(1),
    publishTime: z.string().optional(),
  }),
  subscription: z.string().min(1),
});

const gmailNotificationDataSchema = z.object({
  emailAddress: z.string().email(),
  historyId: z.union([z.string().min(1), z.number().int().positive()]).transform((v) => String(v)),
});

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Decodes Google Cloud Pub/Sub Base64 or Base64URL payloads cleanly.
 */
export function decodeBase64UrlToUtf8(input: string): string {
  const normalized = input.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (!/^[A-Za-z0-9_-]+$/.test(normalized)) {
    throw new Error('Malformed Base64URL data in Gmail Pub/Sub notification.');
  }
  return Buffer.from(normalized, 'base64url').toString('utf8');
}

/**
 * Parses and validates a genuine Google Cloud Pub/Sub push notification for Gmail.
 */
export function parseGmailPubSubNotification(body: unknown): ParsedGmailPubSubNotification {
  const envParsed = pubSubEnvelopeSchema.safeParse(body);
  if (!envParsed.success) {
    throw new Error('Invalid Google Cloud Pub/Sub notification envelope (missing message.data, messageId, or subscription).');
  }

  let decodedJson: unknown;
  try {
    const utf8 = decodeBase64UrlToUtf8(envParsed.data.message.data);
    decodedJson = JSON.parse(utf8);
  } catch {
    throw new Error('Failed to decode Base64URL JSON payload in Gmail Pub/Sub notification.');
  }

  const dataParsed = gmailNotificationDataSchema.safeParse(decodedJson);
  if (!dataParsed.success) {
    throw new Error('Decoded Gmail Pub/Sub payload must contain valid emailAddress and historyId.');
  }

  return {
    emailAddress: dataParsed.data.emailAddress.toLowerCase(),
    historyId: dataParsed.data.historyId,
    pubsubMessageId: envParsed.data.message.messageId,
    subscription: envParsed.data.subscription,
    publishTime: envParsed.data.message.publishTime ?? null,
  };
}

const defaultOAuthClient = new OAuth2Client();

async function defaultVerifyGoogleOidcToken(idToken: string, audience: string) {
  const ticket = await defaultOAuthClient.verifyIdToken({
    idToken,
    audience,
  });
  const payload = ticket.getPayload();
  if (!payload) return null;
  return {
    email: payload.email,
    email_verified: payload.email_verified,
    aud: typeof payload.aud === 'string' ? payload.aud : undefined,
  };
}

/**
 * Verifies Google Cloud Pub/Sub Push authentication:
 * 1. Verifies Google OIDC Bearer JWT (Authorization: Bearer <token>) against expectedAudience
 *    and optional expectedServiceAccount via google-auth-library.
 * 2. If GMAIL_PUBSUB_VERIFICATION_TOKEN is also configured, verifies it in constant time.
 * Fails closed whenever Pub/Sub push authentication is unconfigured or invalid.
 */
export async function verifyGmailPubSubPushAuth(
  options: GmailPubSubAuthOptions
): Promise<{ ok: boolean; reason: string; verifiedServiceAccount?: string }> {
  const expectedAudience = options.expectedAudience?.trim() || process.env.GMAIL_PUBSUB_AUDIENCE?.trim() || '';
  const expectedServiceAccount =
    options.expectedServiceAccount?.trim() || process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT?.trim() || '';
  const expectedToken =
    options.expectedVerificationToken?.trim() || process.env.GMAIL_PUBSUB_VERIFICATION_TOKEN?.trim() || '';

  if (!expectedAudience) {
    return {
      ok: false,
      reason: 'Gmail Pub/Sub OIDC push authentication is not configured (GMAIL_PUBSUB_AUDIENCE missing).',
    };
  }

  // Optional secondary push verification token (e.g. ?token= or X-Goog-Channel-Token)
  if (expectedToken) {
    const providedToken = options.queryToken || options.headers['x-goog-channel-token'] || '';
    if (!providedToken || !timingSafeStringEqual(expectedToken, providedToken)) {
      return { ok: false, reason: 'Invalid or missing Pub/Sub push verification token.' };
    }
  }

  const authHeader = options.headers['authorization'] || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { ok: false, reason: 'Missing Google Cloud Pub/Sub OIDC Bearer token in Authorization header.' };
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    return { ok: false, reason: 'Empty Google Cloud Pub/Sub OIDC Bearer token.' };
  }

  const verifier = options.oidcVerifier ?? defaultVerifyGoogleOidcToken;
  try {
    const claims = await verifier(idToken, expectedAudience);
    if (!claims) {
      return { ok: false, reason: 'Google OIDC token verification returned empty claims.' };
    }
    if (claims.aud && claims.aud !== expectedAudience) {
      return { ok: false, reason: 'Google OIDC token audience mismatch.' };
    }
    if (expectedServiceAccount) {
      if (!claims.email || !claims.email_verified || claims.email.toLowerCase() !== expectedServiceAccount.toLowerCase()) {
        return { ok: false, reason: 'Google OIDC token service account mismatch or unverified email.' };
      }
    }
    return {
      ok: true,
      reason: 'Verified Google Cloud Pub/Sub OIDC push JWT.',
      verifiedServiceAccount: claims.email,
    };
  } catch (err) {
    return {
      ok: false,
      reason: `Google OIDC token verification failed: ${err instanceof Error ? err.message : 'invalid token'}`,
    };
  }
}

/**
 * Refreshes a short-lived Gmail OAuth 2.0 access token on the server.
 * Never returns or logs secrets in API responses.
 */
export async function getGmailAccessToken(fetchImpl: FetchFn = fetch): Promise<string> {
  const clientId = process.env.GMAIL_CLIENT_ID?.trim();
  const clientSecret = process.env.GMAIL_CLIENT_SECRET?.trim();
  const refreshToken = process.env.GMAIL_REFRESH_TOKEN?.trim();

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Gmail OAuth 2.0 credentials are incomplete.');
  }

  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  if (!res.ok) {
    throw new Error(`Gmail OAuth token refresh failed with HTTP ${res.status}.`);
  }

  const json = (await res.json()) as { access_token?: string };
  if (!json.access_token) {
    throw new Error('Gmail OAuth token endpoint did not return an access_token.');
  }
  return json.access_token;
}

function getGmailConnectionMetadata(db: Database.Database, businessId: string): Record<string, unknown> {
  const row = db
    .prepare(`SELECT configuration_metadata FROM integration_connections WHERE business_id = ? AND provider = 'gmail'`)
    .get(businessId) as { configuration_metadata: string } | undefined;
  if (!row) return {};
  try {
    return JSON.parse(row.configuration_metadata || '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
}

function updateGmailConnectionMetadata(
  db: Database.Database,
  businessId: string,
  patch: Record<string, unknown>
): void {
  const current = getGmailConnectionMetadata(db, businessId);
  const merged = { ...current, ...patch };
  db.prepare(
    `UPDATE integration_connections SET configuration_metadata = ? WHERE business_id = ? AND provider = 'gmail'`
  ).run(JSON.stringify(merged), businessId);
}

/**
 * Configures or renews Gmail API users.watch against Google Cloud Pub/Sub.
 */
export async function configureGmailWatch(
  db: Database.Database,
  businessId: string,
  options?: { topicName?: string; accessToken?: string; fetchImpl?: FetchFn }
): Promise<GmailWatchResult> {
  const topicName = options?.topicName?.trim() || process.env.GMAIL_PUBSUB_TOPIC?.trim();
  if (!topicName) {
    throw new Error('GMAIL_PUBSUB_TOPIC is not configured. Cannot initialize Gmail API watch.');
  }
  const fetchImpl = options?.fetchImpl ?? fetch;
  const accessToken = options?.accessToken ?? (await getGmailAccessToken(fetchImpl));

  const res = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/watch', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      topicName,
      labelIds: ['INBOX'],
      labelFilterBehavior: 'INCLUDE',
    }),
  });

  if (!res.ok) {
    throw new Error(`Gmail users.watch failed with HTTP ${res.status}.`);
  }

  const data = (await res.json()) as { historyId?: string | number; expiration?: string | number };
  if (!data.historyId || !data.expiration) {
    throw new Error('Gmail users.watch response missing historyId or expiration.');
  }

  const configuredAt = new Date().toISOString();
  const result: GmailWatchResult = {
    historyId: String(data.historyId),
    expiration: String(data.expiration),
    topicName,
    configuredAt,
  };

  updateGmailConnectionMetadata(db, businessId, {
    watch_topic: result.topicName,
    watch_expiration: result.expiration,
    watch_configured_at: configuredAt,
    last_history_id: result.historyId,
  });

  return result;
}

/**
 * Checks whether the stored Gmail watch is missing or within 24 hours of expiration.
 */
export function isGmailWatchRenewalNeeded(metadata: Record<string, unknown>, nowMs = Date.now()): boolean {
  const expRaw = metadata.watch_expiration;
  if (!expRaw) return true;
  const expMs = Number(expRaw);
  if (!Number.isFinite(expMs)) return true;
  const twentyFourHoursMs = 24 * 60 * 60 * 1000;
  return expMs - nowMs <= twentyFourHoursMs;
}

function parseAddressHeader(headerVal: string): { email: string; name: string | null } {
  const trimmed = headerVal.trim();
  const angleMatch = trimmed.match(/^(.*)<([^>]+)>$/);
  if (angleMatch) {
    const rawName = angleMatch[1].trim().replace(/^["']|["']$/g, '');
    return {
      email: angleMatch[2].trim().toLowerCase(),
      name: rawName || null,
    };
  }
  return { email: trimmed.toLowerCase(), name: null };
}

interface GmailMimePart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name?: string; value?: string }>;
  body?: { size?: number; data?: string; attachmentId?: string };
  parts?: GmailMimePart[];
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function walkMimeParts(
  part: GmailMimePart | undefined,
  acc: {
    plainTexts: string[];
    htmlTexts: string[];
    attachments: Array<{ filename: string; mime_type: string; size_bytes: number }>;
  }
): void {
  if (!part) return;

  if (part.filename && part.filename.trim() !== '') {
    acc.attachments.push({
      filename: part.filename.trim(),
      mime_type: part.mimeType || 'application/octet-stream',
      size_bytes: Number(part.body?.size ?? 0),
    });
  }

  if (part.body?.data) {
    try {
      const decoded = decodeBase64UrlToUtf8(part.body.data);
      if (part.mimeType === 'text/plain') {
        acc.plainTexts.push(decoded);
      } else if (part.mimeType === 'text/html') {
        acc.htmlTexts.push(stripHtmlTags(decoded));
      }
    } catch {
      // Ignore malformed leaf data
    }
  }

  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      walkMimeParts(child, acc);
    }
  }
}

/**
 * Extracts sender, recipient, subject, body, thread ID, message ID, and attachments
 * from a full Gmail API users.messages.get response.
 */
export function extractGmailMessageParts(
  rawGmailMessage: Record<string, unknown>,
  mailboxEmail?: string
): ExtractedGmailMessage {
  const id = String(rawGmailMessage.id || '');
  const threadId = String(rawGmailMessage.threadId || '');
  if (!id || !threadId) {
    throw new Error('Gmail message response missing id or threadId.');
  }

  const labelIds = Array.isArray(rawGmailMessage.labelIds)
    ? rawGmailMessage.labelIds.map((l) => String(l))
    : [];

  const payload = (rawGmailMessage.payload ?? {}) as GmailMimePart;
  const headerList = Array.isArray(payload.headers) ? payload.headers : [];
  const headerMap = new Map<string, string>();
  for (const h of headerList) {
    if (h.name && h.value) {
      headerMap.set(h.name.toLowerCase(), h.value);
    }
  }

  const fromParsed = parseAddressHeader(headerMap.get('from') || 'unknown@example.com');
  const toParsed = parseAddressHeader(headerMap.get('to') || mailboxEmail || '');
  const subject = (headerMap.get('subject') || '').trim();
  const dateHeader = headerMap.get('date');
  const internalDateMs = rawGmailMessage.internalDate ? Number(rawGmailMessage.internalDate) : NaN;
  const dateIso = Number.isFinite(internalDateMs)
    ? new Date(internalDateMs).toISOString()
    : dateHeader && !Number.isNaN(Date.parse(dateHeader))
    ? new Date(dateHeader).toISOString()
    : new Date().toISOString();

  const acc = {
    plainTexts: [] as string[],
    htmlTexts: [] as string[],
    attachments: [] as Array<{ filename: string; mime_type: string; size_bytes: number }>,
  };
  walkMimeParts(payload, acc);

  const bodyText =
    acc.plainTexts.join('\n').trim() ||
    acc.htmlTexts.join('\n').trim() ||
    String(rawGmailMessage.snippet || '').trim();

  const normalizedMailbox = mailboxEmail?.trim().toLowerCase() || '';
  const isSelfSent =
    (labelIds.includes('SENT') && !labelIds.includes('INBOX')) ||
    (Boolean(normalizedMailbox) && fromParsed.email === normalizedMailbox);

  return {
    id,
    threadId,
    sender: fromParsed.email,
    senderName: fromParsed.name,
    recipient: toParsed.email || normalizedMailbox || 'unknown@example.com',
    subject,
    body: bodyText,
    date: dateIso,
    inReplyTo: headerMap.get('in-reply-to') || null,
    messageIdHeader: headerMap.get('message-id') || null,
    attachments: acc.attachments,
    labelIds,
    isSelfSent,
  };
}

/**
 * Converts an ExtractedGmailMessage into the unified NormalizedMessage contract.
 */
export function gmailExtractedToNormalizedMessage(
  businessId: string,
  extracted: ExtractedGmailMessage,
  mailboxEmail: string,
  policies: BusinessPolicies,
  correlationId?: string
): NormalizedMessage {
  const attachments: AttachmentMetadata[] = normalizeAttachments(extracted.attachments, policies);
  const contentWithSubject = extracted.subject
    ? `[Subject: ${extracted.subject}]\n${extracted.body}`
    : extracted.body;

  return {
    internal_message_id: `msg_${crypto.randomUUID().slice(0, 10)}`,
    business_id: businessId,
    provider: 'gmail',
    channel: 'GMAIL',
    external_account_id: mailboxEmail,
    external_message_id: extracted.id,
    external_conversation_id: extracted.threadId,
    sender: extracted.sender,
    recipient: extracted.recipient,
    customer_identity: extracted.sender,
    content: contentWithSubject,
    message_type: attachments.length > 0 && !extracted.body ? 'ATTACHMENT' : 'TEXT',
    attachments,
    timestamp: extracted.date,
    reply_reference: extracted.inReplyTo,
    delivery_status: 'RECEIVED',
    processing_status: 'RECEIVED',
    correlation_id: correlationId || `corr_${crypto.randomUUID().slice(0, 10)}`,
    is_simulated: false,
  };
}

/**
 * Executes the genuine Gmail incremental inbound workflow:
 * 1. Reads stored last_history_id cursor for the resolved business.
 * 2. Calls users.history.list (with pagination) for messageAdded events.
 * 3. Handles expired historyId (HTTP 404) via automatic inbox recovery fallback.
 * 4. Deduplicates against messages table for idempotency BEFORE fetching full payloads.
 * 5. Calls users.messages.get?format=full for each new message and extracts MIME parts.
 * 6. Advances last_history_id and renews watch if nearing expiration.
 */
export async function syncGmailHistoryAndFetchMessages(
  db: Database.Database,
  businessId: string,
  notification: ParsedGmailPubSubNotification,
  options?: {
    accessToken?: string;
    fetchImpl?: FetchFn;
    autoRenewWatch?: boolean;
  }
): Promise<GmailHistorySyncResult> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const accessToken = options?.accessToken ?? (await getGmailAccessToken(fetchImpl));
  const meta = getGmailConnectionMetadata(db, businessId);
  const previousHistoryId = typeof meta.last_history_id === 'string' && meta.last_history_id ? meta.last_history_id : null;

  let historyExpiredRecovered = false;
  const candidateMessageIds = new Set<string>();
  let latestHistoryId = notification.historyId;

  const authHeaders = { Authorization: `Bearer ${accessToken}` };

  const fetchFallbackRecentInbox = async () => {
    const listRes = await fetchImpl(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages?labelIds=INBOX&maxResults=10',
      { headers: authHeaders }
    );
    if (!listRes.ok) {
      throw new Error(`Gmail fallback messages.list failed with HTTP ${listRes.status}.`);
    }
    const listData = (await listRes.json()) as { messages?: Array<{ id?: string }> };
    for (const m of listData.messages ?? []) {
      if (m.id) candidateMessageIds.add(m.id);
    }
  };

  if (!previousHistoryId) {
    // First notification without a prior cursor: fetch recent inbox messages and establish cursor
    await fetchFallbackRecentInbox();
  } else {
    let pageToken: string | undefined;
    let pages = 0;
    while (pages < 10) {
      pages += 1;
      const qs = new URLSearchParams({
        startHistoryId: previousHistoryId,
        historyTypes: 'messageAdded',
      });
      if (pageToken) qs.set('pageToken', pageToken);

      const histRes = await fetchImpl(
        `https://gmail.googleapis.com/gmail/v1/users/me/history?${qs.toString()}`,
        { headers: authHeaders }
      );

      if (histRes.status === 404) {
        // Gmail historyId expired (>30 days or purged): recover safely without losing incoming mail
        historyExpiredRecovered = true;
        await fetchFallbackRecentInbox();
        break;
      }

      if (!histRes.ok) {
        throw new Error(`Gmail users.history.list failed with HTTP ${histRes.status}.`);
      }

      const histData = (await histRes.json()) as {
        history?: Array<{
          messagesAdded?: Array<{ message?: { id?: string; labelIds?: string[] } }>;
        }>;
        historyId?: string | number;
        nextPageToken?: string;
      };

      if (histData.historyId) {
        latestHistoryId = String(histData.historyId);
      }

      for (const record of histData.history ?? []) {
        for (const added of record.messagesAdded ?? []) {
          const msgId = added.message?.id;
          if (msgId) candidateMessageIds.add(msgId);
        }
      }

      if (!histData.nextPageToken) break;
      pageToken = histData.nextPageToken;
    }
  }

  const fetchedMessages: ExtractedGmailMessage[] = [];
  const skippedDuplicateIds: string[] = [];
  const skippedSelfSentIds: string[] = [];

  for (const msgId of candidateMessageIds) {
    // Idempotency check BEFORE calling users.messages.get
    const alreadyExists = db
      .prepare(`SELECT 1 FROM messages WHERE business_id = ? AND provider = 'gmail' AND external_message_id = ? LIMIT 1`)
      .get(businessId, msgId);
    if (alreadyExists) {
      skippedDuplicateIds.push(msgId);
      continue;
    }

    const msgRes = await fetchImpl(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msgId)}?format=full`,
      { headers: authHeaders }
    );
    if (msgRes.status === 404) {
      // Message deleted between history list and get
      continue;
    }
    if (!msgRes.ok) {
      throw new Error(`Gmail users.messages.get(${msgId}) failed with HTTP ${msgRes.status}.`);
    }

    const rawMsg = (await msgRes.json()) as Record<string, unknown>;
    const extracted = extractGmailMessageParts(rawMsg, notification.emailAddress);
    if (extracted.isSelfSent) {
      skippedSelfSentIds.push(msgId);
      continue;
    }
    fetchedMessages.push(extracted);
  }

  // Advance history cursor atomically
  updateGmailConnectionMetadata(db, businessId, {
    last_history_id: latestHistoryId,
    last_pubsub_sync_at: new Date().toISOString(),
    ...(historyExpiredRecovered ? { last_history_recovery_at: new Date().toISOString() } : {}),
  });

  // Check watch renewal status
  const updatedMeta = getGmailConnectionMetadata(db, businessId);
  const watchNeedsRenewal = isGmailWatchRenewalNeeded(updatedMeta);
  let watchRenewed = false;
  if (watchNeedsRenewal && options?.autoRenewWatch !== false && process.env.GMAIL_PUBSUB_TOPIC?.trim()) {
    try {
      await configureGmailWatch(db, businessId, { accessToken, fetchImpl });
      watchRenewed = true;
    } catch {
      // Non-fatal during inbound processing; surfaced via watch_needs_renewal
    }
  }

  return {
    fetchedMessages,
    skippedDuplicateIds,
    skippedSelfSentIds,
    previousHistoryId,
    newHistoryId: latestHistoryId,
    historyExpiredRecovered,
    watchNeedsRenewal,
    watchRenewed,
  };
}
