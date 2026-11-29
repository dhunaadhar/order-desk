import crypto from 'crypto';
import twilio from 'twilio';
import type {
  AttachmentMetadata,
  BusinessPolicies,
  ChannelType,
  ConnectionStatus,
  NormalizedMessage,
  ProviderCapabilities,
} from '../../shared/types.js';
import {
  isGmailWatchRenewalNeeded,
  type ExtractedGmailMessage,
  gmailExtractedToNormalizedMessage,
} from './gmailInbound.js';

export type FetchLike = typeof fetch;

export interface OutboundSendRequest {
  recipient: string;
  content: string;
  idempotencyKey: string;
  replyToMessageId?: string | null;
  subject?: string;
  simulateFailure?: boolean;
  simulateUncertain?: boolean;
  signal?: AbortSignal;
}

export interface OutboundSendResult {
  status: 'SENT' | 'SIMULATED' | 'FAILED' | 'UNKNOWN';
  provider_message_id: string | null;
  error?: string;
  outcome_uncertain?: boolean;
}

export interface DeliveryCallbackPayload {
  provider_message_id: string;
  delivery_status: 'DELIVERED' | 'FAILED' | 'SENT';
  raw_event?: Record<string, unknown>;
}

export interface WebhookVerificationContext {
  rawBody: string;
  headers: Record<string, string | undefined>;
  url?: string;
  bodyParams?: Record<string, unknown>;
  signingSecretOverride?: string;
}

export interface PersistedConnectionSnapshot {
  connection_status?: ConnectionStatus;
  external_account_id?: string | null;
  last_verified_at?: string | null;
  configuration_metadata?: Record<string, unknown>;
}

export interface AdapterValidationResult {
  ok: boolean;
  status: ConnectionStatus;
  detail: string;
  external_account_id?: string | null;
  oauth_status?: ConnectionStatus;
  inbound_status?: 'READY' | 'INCOMPLETE' | 'SIMULATED' | 'NOT_APPLICABLE';
  inbound_status_detail?: string;
  metadata_patch?: Record<string, unknown>;
}

export interface AdapterStatusInfo {
  provider: string;
  channel: ChannelType;
  display_name: string;
  connection_status: ConnectionStatus;
  external_account_id?: string | null;
  oauth_status?: ConnectionStatus;
  inbound_status?: 'READY' | 'INCOMPLETE' | 'SIMULATED' | 'NOT_APPLICABLE';
  inbound_status_detail?: string;
  capabilities: ProviderCapabilities;
  required_env_vars: string[];
  missing_env_vars: string[];
  setup_notes: string;
}

export interface CommunicationAdapter {
  readonly provider: string;
  readonly channel: ChannelType;
  readonly displayName: string;
  getCapabilities(): ProviderCapabilities;
  getStatus(persisted?: PersistedConnectionSnapshot): AdapterStatusInfo;
  validateConnection(options?: {
    fetchImpl?: FetchLike;
    persisted?: PersistedConnectionSnapshot;
  }): Promise<AdapterValidationResult>;
  verifyWebhookSignature(ctx: WebhookVerificationContext): boolean;
  normalizeInbound(
    businessId: string,
    rawPayload: Record<string, unknown>,
    policies: BusinessPolicies,
    correlationId?: string
  ): NormalizedMessage;
  sendOutbound(req: OutboundSendRequest): Promise<OutboundSendResult>;
  handleDeliveryCallback(rawPayload: Record<string, unknown>): DeliveryCallbackPayload | null;
  disconnect(): Promise<{ disconnected: boolean; detail: string }>;
}

function evaluateEnvVars(required: string[]): string[] {
  return required.filter((k) => !process.env[k] || process.env[k]?.trim() === '');
}

export function normalizeAttachments(
  rawAttachments: unknown,
  policies: BusinessPolicies
): AttachmentMetadata[] {
  if (!Array.isArray(rawAttachments)) return [];
  return rawAttachments.map((item) => {
    const rec = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    const filename = String(rec.filename || rec.name || 'unnamed_attachment');
    const mimeType = String(rec.mime_type || rec.mimeType || 'application/octet-stream');
    const sizeBytes = Number(rec.size_bytes || rec.size || 0);
    const mimeAllowed = policies.allowed_attachment_mimes.includes(mimeType);
    const sizeAllowed = sizeBytes >= 0 && sizeBytes <= policies.max_attachment_bytes;
    const supported = mimeAllowed && sizeAllowed;

    let note: string | undefined;
    if (!mimeAllowed) {
      note = `Unsupported attachment MIME type (${mimeType}) preserved as metadata only; never silently discarded.`;
    } else if (!sizeAllowed) {
      note = `Attachment exceeds size policy (${sizeBytes} bytes > ${policies.max_attachment_bytes} bytes); preserved as metadata only.`;
    }

    return {
      filename,
      mime_type: mimeType,
      size_bytes: sizeBytes,
      supported,
      note,
    };
  });
}

function timingSafeCompareHex(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Resolves honest live connection status:
 * - Missing required env vars -> NOT_CONFIGURED
 * - Env vars present, never verified -> CONFIGURED (NEVER auto-CONNECTED!)
 * - Env vars present + persisted VERIFYING / CONNECTED / ERROR -> preserve verified state
 */
function resolveLiveConnectionStatus(
  missingEnv: string[],
  persisted?: PersistedConnectionSnapshot
): ConnectionStatus {
  if (missingEnv.length > 0) {
    return 'NOT_CONFIGURED';
  }
  if (
    persisted?.connection_status === 'CONNECTED' ||
    persisted?.connection_status === 'VERIFYING' ||
    persisted?.connection_status === 'ERROR'
  ) {
    return persisted.connection_status;
  }
  return 'CONFIGURED';
}

/**
 * 1. GmailAdapter — Official Gmail REST API (OAuth 2.0) + Google Cloud Pub/Sub Inbound
 */
export class GmailAdapter implements CommunicationAdapter {
  readonly provider = 'gmail';
  readonly channel: ChannelType = 'GMAIL';
  readonly displayName = 'Gmail (Official OAuth 2.0 API)';
  private readonly requiredOAuthEnv = [
    'GMAIL_CLIENT_ID',
    'GMAIL_CLIENT_SECRET',
    'GMAIL_REFRESH_TOKEN',
    'GMAIL_USER_EMAIL',
  ];
  private readonly requiredPubSubEnv = [
    'GMAIL_PUBSUB_TOPIC',
    'GMAIL_PUBSUB_AUDIENCE',
  ];

  getCapabilities(): ProviderCapabilities {
    return {
      inbound_webhooks: true,
      outbound_messages: true,
      threading: true,
      attachments: true,
      delivery_callbacks: false,
      template_window_enforced: false,
      oauth_required: true,
      simulated_only: false,
    };
  }

  private evaluateInboundReadiness(persisted?: PersistedConnectionSnapshot): {
    inbound_status: 'READY' | 'INCOMPLETE';
    inbound_status_detail: string;
    missing_pubsub_vars: string[];
  } {
    const missingPubSub = evaluateEnvVars(this.requiredPubSubEnv);
    const meta = persisted?.configuration_metadata ?? {};
    const hasWatchExp = typeof meta.watch_expiration === 'string' && meta.watch_expiration.trim() !== '';
    const watchExpiredOrSoon = isGmailWatchRenewalNeeded(meta);

    if (missingPubSub.length > 0) {
      return {
        inbound_status: 'INCOMPLETE',
        inbound_status_detail: `Inbound Gmail Pub/Sub is INCOMPLETE — missing ${missingPubSub.join(', ')} and no active Gmail users.watch subscription.`,
        missing_pubsub_vars: missingPubSub,
      };
    }

    if (!hasWatchExp) {
      return {
        inbound_status: 'INCOMPLETE',
        inbound_status_detail:
          'Pub/Sub environment variables are present, but Gmail API users.watch has not been initialized yet (POST /api/integrations/gmail/watch).',
        missing_pubsub_vars: [],
      };
    }

    if (watchExpiredOrSoon) {
      return {
        inbound_status: 'INCOMPLETE',
        inbound_status_detail:
          'Gmail API users.watch is expired or due for renewal within 24 hours; run watch renewal before relying on live push intake.',
        missing_pubsub_vars: [],
      };
    }

    return {
      inbound_status: 'READY',
      inbound_status_detail: `Gmail Pub/Sub push & users.watch active (cursor historyId: ${String(meta.last_history_id ?? 'initialized')}).`,
      missing_pubsub_vars: [],
    };
  }

  getStatus(persisted?: PersistedConnectionSnapshot): AdapterStatusInfo {
    const missingOAuth = evaluateEnvVars(this.requiredOAuthEnv);
    const inbound = this.evaluateInboundReadiness(persisted);
    const oauthStatus = resolveLiveConnectionStatus(missingOAuth, persisted);

    return {
      provider: this.provider,
      channel: this.channel,
      display_name: this.displayName,
      connection_status: oauthStatus,
      external_account_id: persisted?.external_account_id ?? (process.env.GMAIL_USER_EMAIL?.trim() || null),
      oauth_status: oauthStatus,
      inbound_status: inbound.inbound_status,
      inbound_status_detail: inbound.inbound_status_detail,
      capabilities: this.getCapabilities(),
      required_env_vars: [...this.requiredOAuthEnv, ...this.requiredPubSubEnv],
      missing_env_vars: [...missingOAuth, ...inbound.missing_pubsub_vars],
      setup_notes:
        'OAuth 2.0 credentials (GMAIL_CLIENT_ID/SECRET/REFRESH_TOKEN/USER_EMAIL) power Gmail API access. Live inbound email additionally requires Google Cloud Pub/Sub push auth (GMAIL_PUBSUB_TOPIC, GMAIL_PUBSUB_AUDIENCE) and an active Gmail users.watch registration.',
    };
  }

  async validateConnection(options?: {
    fetchImpl?: FetchLike;
    persisted?: PersistedConnectionSnapshot;
  }): Promise<AdapterValidationResult> {
    const missingOAuth = evaluateEnvVars(this.requiredOAuthEnv);
    const inbound = this.evaluateInboundReadiness(options?.persisted);

    if (missingOAuth.length > 0) {
      return {
        ok: false,
        status: 'NOT_CONFIGURED',
        oauth_status: 'NOT_CONFIGURED',
        inbound_status: 'INCOMPLETE',
        inbound_status_detail: inbound.inbound_status_detail,
        detail: `Missing required Gmail OAuth environment variables: ${missingOAuth.join(', ')}`,
      };
    }

    const fetchImpl = options?.fetchImpl ?? fetch;
    try {
      const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: process.env.GMAIL_CLIENT_ID!,
          client_secret: process.env.GMAIL_CLIENT_SECRET!,
          refresh_token: process.env.GMAIL_REFRESH_TOKEN!,
          grant_type: 'refresh_token',
        }),
      });
      if (!tokenRes.ok) {
        return {
          ok: false,
          status: 'ERROR',
          oauth_status: 'ERROR',
          inbound_status: inbound.inbound_status,
          inbound_status_detail: inbound.inbound_status_detail,
          detail: `Gmail OAuth token refresh failed with HTTP ${tokenRes.status}. Verify OAuth client and refresh token.`,
        };
      }

      const tokenJson = (await tokenRes.json()) as { access_token?: string };
      if (!tokenJson.access_token) {
        return {
          ok: false,
          status: 'ERROR',
          oauth_status: 'ERROR',
          inbound_status: inbound.inbound_status,
          inbound_status_detail: inbound.inbound_status_detail,
          detail: 'Gmail OAuth endpoint did not return an access token.',
        };
      }

      // Verify mailbox profile via real Gmail REST API call
      const profileRes = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
        method: 'GET',
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      });
      if (!profileRes.ok) {
        return {
          ok: false,
          status: 'ERROR',
          oauth_status: 'ERROR',
          inbound_status: inbound.inbound_status,
          inbound_status_detail: inbound.inbound_status_detail,
          detail: `Gmail users.getProfile failed with HTTP ${profileRes.status}. Check gmail.readonly scope.`,
        };
      }

      const profile = (await profileRes.json()) as { emailAddress?: string; historyId?: string | number };
      const expectedEmail = process.env.GMAIL_USER_EMAIL!.trim().toLowerCase();
      const verifiedEmail = (profile.emailAddress || '').trim().toLowerCase();
      if (!verifiedEmail || verifiedEmail !== expectedEmail) {
        return {
          ok: false,
          status: 'ERROR',
          oauth_status: 'ERROR',
          inbound_status: inbound.inbound_status,
          inbound_status_detail: inbound.inbound_status_detail,
          detail: `Gmail OAuth token belongs to a different mailbox than configured GMAIL_USER_EMAIL.`,
        };
      }

      return {
        ok: true,
        status: 'CONNECTED',
        external_account_id: verifiedEmail,
        oauth_status: 'CONNECTED',
        inbound_status: inbound.inbound_status,
        inbound_status_detail: inbound.inbound_status_detail,
        detail:
          inbound.inbound_status === 'READY'
            ? `Gmail OAuth 2.0 verified for ${verifiedEmail} and inbound Pub/Sub watch is active.`
            : `Gmail OAuth 2.0 verified for ${verifiedEmail}, but inbound Pub/Sub is INCOMPLETE (${inbound.inbound_status_detail})`,
        metadata_patch: {
          oauth_verified_email: verifiedEmail,
          profile_history_id: profile.historyId ? String(profile.historyId) : null,
          inbound_pubsub_status: inbound.inbound_status,
        },
      };
    } catch (err) {
      return {
        ok: false,
        status: 'ERROR',
        oauth_status: 'ERROR',
        inbound_status: inbound.inbound_status,
        inbound_status_detail: inbound.inbound_status_detail,
        detail: `Gmail API verification error: ${err instanceof Error ? err.message : 'network error'}`,
      };
    }
  }

  /**
   * Gmail Pub/Sub webhooks require async Google OIDC JWT verification via `verifyGmailPubSubPushAuth`
   * in `gmailInbound.ts`. The synchronous method intentionally fails closed so no simplified
   * header-token bypass can occur.
   */
  verifyWebhookSignature(): boolean {
    return false;
  }

  normalizeInbound(
    businessId: string,
    raw: Record<string, unknown>,
    policies: BusinessPolicies,
    correlationId?: string
  ): NormalizedMessage {
    // Only accepts structured ExtractedGmailMessage objects produced by users.messages.get!
    if (raw.__gmail_extracted === true && raw.extracted) {
      const extracted = raw.extracted as ExtractedGmailMessage;
      const mailbox = String(raw.mailbox_email || process.env.GMAIL_USER_EMAIL || 'gmail_account');
      return gmailExtractedToNormalizedMessage(businessId, extracted, mailbox, policies, correlationId);
    }
    throw new Error(
      'GmailAdapter.normalizeInbound requires a full Gmail API users.messages.get payload processed via the Pub/Sub + History pipeline.'
    );
  }

  async sendOutbound(req: OutboundSendRequest): Promise<OutboundSendResult> {
    const missing = evaluateEnvVars(this.requiredOAuthEnv);
    if (missing.length > 0) {
      return {
        status: 'FAILED',
        provider_message_id: null,
        error: `Gmail integration not configured (missing: ${missing.join(', ')})`,
      };
    }
    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: process.env.GMAIL_CLIENT_ID!,
          client_secret: process.env.GMAIL_CLIENT_SECRET!,
          refresh_token: process.env.GMAIL_REFRESH_TOKEN!,
          grant_type: 'refresh_token',
        }),
        signal: req.signal,
      });
      if (!tokenRes.ok) {
        return { status: 'FAILED', provider_message_id: null, error: `Gmail OAuth refresh HTTP ${tokenRes.status}` };
      }
      const tokenJson = (await tokenRes.json()) as { access_token?: string };
      if (!tokenJson.access_token) {
        return { status: 'FAILED', provider_message_id: null, error: 'Failed to obtain Gmail OAuth access token' };
      }
      const rawMime = [
        `To: ${req.recipient}`,
        `From: ${process.env.GMAIL_USER_EMAIL}`,
        `Subject: ${req.subject || 'ORDER DESK Update'}`,
        'Content-Type: text/plain; charset="UTF-8"',
        '',
        req.content,
      ].join('\r\n');
      const encoded = Buffer.from(rawMime).toString('base64url');
      const sendRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenJson.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: encoded }),
        signal: req.signal,
      });
      if (!sendRes.ok) {
        return { status: 'FAILED', provider_message_id: null, error: `Gmail API HTTP ${sendRes.status}` };
      }
      const sent = (await sendRes.json()) as { id?: string };
      return { status: 'SENT', provider_message_id: sent.id || null };
    } catch (err) {
      return {
        status: 'UNKNOWN',
        provider_message_id: null,
        outcome_uncertain: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  handleDeliveryCallback(): DeliveryCallbackPayload | null {
    return null;
  }

  async disconnect() {
    return {
      disconnected: true,
      detail: 'Gmail OAuth credentials must be removed from server environment secrets to fully revoke.',
    };
  }
}

/**
 * 2. TwilioSMSAdapter — Official Twilio Programmable SMS & Official SDK Request Validation
 */
export class TwilioSMSAdapter implements CommunicationAdapter {
  readonly provider = 'twilio_sms';
  readonly channel: ChannelType = 'SMS';
  readonly displayName = 'Twilio Programmable SMS';
  private readonly requiredEnv = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER'];

  getCapabilities(): ProviderCapabilities {
    return {
      inbound_webhooks: true,
      outbound_messages: true,
      threading: false,
      attachments: true,
      delivery_callbacks: true,
      template_window_enforced: false,
      oauth_required: false,
      simulated_only: false,
    };
  }

  getStatus(persisted?: PersistedConnectionSnapshot): AdapterStatusInfo {
    const missing = evaluateEnvVars(this.requiredEnv);
    const status = resolveLiveConnectionStatus(missing, persisted);
    return {
      provider: this.provider,
      channel: this.channel,
      display_name: this.displayName,
      connection_status: status,
      external_account_id: persisted?.external_account_id ?? (process.env.TWILIO_ACCOUNT_SID?.trim() || null),
      inbound_status: status === 'CONNECTED' ? 'READY' : 'INCOMPLETE',
      inbound_status_detail:
        status === 'CONNECTED'
          ? 'Twilio Account API verified; POST /api/webhooks/twilio validates X-Twilio-Signature via official Twilio SDK.'
          : status === 'CONFIGURED'
          ? 'Environment variables present, awaiting live Twilio Account API verification.'
          : 'Twilio credentials not verified against Twilio API.',
      capabilities: this.getCapabilities(),
      required_env_vars: this.requiredEnv,
      missing_env_vars: missing,
      setup_notes:
        'Configure TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER (plus TWILIO_WEBHOOK_URL if behind a custom proxy). Validates X-Twilio-Signature using the official Twilio Node SDK over exact external URL + all POST form parameters.',
    };
  }

  async validateConnection(options?: {
    fetchImpl?: FetchLike;
    persisted?: PersistedConnectionSnapshot;
  }): Promise<AdapterValidationResult> {
    const missing = evaluateEnvVars(this.requiredEnv);
    if (missing.length > 0) {
      return {
        ok: false,
        status: 'NOT_CONFIGURED',
        inbound_status: 'INCOMPLETE',
        detail: `Missing required Twilio environment variables: ${missing.join(', ')}`,
      };
    }

    const sid = process.env.TWILIO_ACCOUNT_SID!.trim();
    const token = process.env.TWILIO_AUTH_TOKEN!.trim();
    const phone = process.env.TWILIO_PHONE_NUMBER!.trim();
    const fetchImpl = options?.fetchImpl ?? fetch;

    try {
      const auth = Buffer.from(`${sid}:${token}`).toString('base64');
      const accountRes = await fetchImpl(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`,
        {
          method: 'GET',
          headers: { Authorization: `Basic ${auth}` },
        }
      );

      if (!accountRes.ok) {
        return {
          ok: false,
          status: 'ERROR',
          inbound_status: 'INCOMPLETE',
          detail: `Twilio Account API credential verification failed with HTTP ${accountRes.status}.`,
        };
      }

      const accountJson = (await accountRes.json()) as { sid?: string; status?: string; friendly_name?: string };
      if (accountJson.sid !== sid) {
        return {
          ok: false,
          status: 'ERROR',
          inbound_status: 'INCOMPLETE',
          detail: 'Twilio Account API response SID mismatch.',
        };
      }
      if (accountJson.status && accountJson.status.toLowerCase() !== 'active') {
        return {
          ok: false,
          status: 'ERROR',
          inbound_status: 'INCOMPLETE',
          detail: `Twilio account is not active (status: ${accountJson.status}).`,
        };
      }

      // Verify configured TWILIO_PHONE_NUMBER belongs to this Twilio account
      let phoneVerified = false;
      try {
        const phoneRes = await fetchImpl(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(phone)}`,
          {
            method: 'GET',
            headers: { Authorization: `Basic ${auth}` },
          }
        );
        if (phoneRes.ok) {
          const phoneJson = (await phoneRes.json()) as {
            incoming_phone_numbers?: Array<{ phone_number?: string }>;
          };
          phoneVerified = Boolean(
            phoneJson.incoming_phone_numbers?.some((n) => n.phone_number === phone)
          );
        }
      } catch {
        phoneVerified = false;
      }

      return {
        ok: true,
        status: 'CONNECTED',
        external_account_id: sid,
        inbound_status: 'READY',
        inbound_status_detail: phoneVerified
          ? `Verified Twilio Account (${sid}) and phone ownership (${phone}).`
          : `Verified Twilio Account (${sid}); phone ${phone} was not listed in IncomingPhoneNumbers (may be trial/messaging service).`,
        detail: phoneVerified
          ? `Verified Twilio Account API and SMS number ${phone}.`
          : `Verified Twilio Account API (${sid}). Note: ${phone} not found in IncomingPhoneNumbers list.`,
        metadata_patch: {
          phone_number: phone,
          phone_verified: phoneVerified,
          account_status: accountJson.status ?? 'active',
        },
      };
    } catch (err) {
      return {
        ok: false,
        status: 'ERROR',
        inbound_status: 'INCOMPLETE',
        detail: `Twilio API verification error: ${err instanceof Error ? err.message : 'network error'}`,
      };
    }
  }

  /**
   * Official Twilio Webhook Signature Validation using the official Twilio Node SDK (`twilio.validateRequest`).
   * - Validates against exact externally visible URL + ALL POST form parameters.
   * - Rejects missing, empty, invalid, and malformed signatures.
   * - NEVER falls back to raw-body HMAC verification.
   */
  verifyWebhookSignature(ctx: WebhookVerificationContext): boolean {
    const authToken = (ctx.signingSecretOverride ?? process.env.TWILIO_AUTH_TOKEN ?? '').trim();
    const rawSig = ctx.headers['x-twilio-signature'];
    const url = ctx.url?.trim() || '';

    if (!authToken || !rawSig || typeof rawSig !== 'string' || !url) {
      return false;
    }

    const sig = rawSig.trim();
    // Standard Twilio X-Twilio-Signature is a 28-char Base64 HMAC-SHA1 digest (no whitespace)
    if (sig !== rawSig || !/^[A-Za-z0-9+/]{27}=$/.test(sig)) {
      return false;
    }

    // Must validate against parsed POST form parameters — never fall back to raw body
    if (!ctx.bodyParams || typeof ctx.bodyParams !== 'object' || Array.isArray(ctx.bodyParams)) {
      return false;
    }

    const params: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(ctx.bodyParams)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        params[key] = value.map((v) => String(v));
      } else if (typeof value === 'object') {
        // Twilio form-encoded parameters are strings (or arrays of strings)
        return false;
      } else {
        params[key] = String(value);
      }
    }

    try {
      return twilio.validateRequest(authToken, sig, url, params);
    } catch {
      return false;
    }
  }

  normalizeInbound(
    businessId: string,
    raw: Record<string, unknown>,
    policies: BusinessPolicies,
    correlationId?: string
  ): NormalizedMessage {
    const sender = String(raw.From || raw.sender || 'unknown_sms');
    const attachments = normalizeAttachments(raw.attachments, policies);
    return {
      internal_message_id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      business_id: businessId,
      provider: this.provider,
      channel: this.channel,
      external_account_id: String(raw.AccountSid || process.env.TWILIO_ACCOUNT_SID || 'twilio_sms'),
      external_message_id: String(raw.MessageSid || raw.external_message_id || `sms_${crypto.randomUUID().slice(0, 10)}`),
      external_conversation_id: `sms_thread_${sender}`,
      sender,
      recipient: String(raw.To || process.env.TWILIO_PHONE_NUMBER || 'business_sms'),
      customer_identity: sender,
      content: String(raw.Body || raw.content || ''),
      message_type: attachments.length > 0 && !raw.Body ? 'ATTACHMENT' : 'TEXT',
      attachments,
      timestamp: new Date().toISOString(),
      reply_reference: null,
      delivery_status: 'RECEIVED',
      processing_status: 'RECEIVED',
      correlation_id: correlationId || `corr_${crypto.randomUUID().slice(0, 10)}`,
      is_simulated: false,
    };
  }

  async sendOutbound(req: OutboundSendRequest): Promise<OutboundSendResult> {
    const missing = evaluateEnvVars(this.requiredEnv);
    if (missing.length > 0) {
      return { status: 'FAILED', provider_message_id: null, error: `Twilio not configured (${missing.join(', ')})` };
    }
    try {
      const sid = process.env.TWILIO_ACCOUNT_SID!;
      const auth = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN!}`).toString('base64');
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          To: req.recipient,
          From: process.env.TWILIO_PHONE_NUMBER!,
          Body: req.content,
        }),
        signal: req.signal,
      });
      if (!res.ok) return { status: 'FAILED', provider_message_id: null, error: `Twilio HTTP ${res.status}` };
      const data = (await res.json()) as { sid?: string };
      return { status: 'SENT', provider_message_id: data.sid ?? null };
    } catch (err) {
      return {
        status: 'UNKNOWN',
        provider_message_id: null,
        outcome_uncertain: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  handleDeliveryCallback(raw: Record<string, unknown>): DeliveryCallbackPayload | null {
    if (!raw.MessageSid) return null;
    const s = String(raw.MessageStatus || '').toLowerCase();
    return {
      provider_message_id: String(raw.MessageSid),
      delivery_status: s === 'delivered' ? 'DELIVERED' : s === 'failed' || s === 'undelivered' ? 'FAILED' : 'SENT',
      raw_event: raw,
    };
  }

  async disconnect() {
    return { disconnected: true, detail: 'Remove TWILIO_* env vars to disconnect.' };
  }
}

/**
 * 3. GenericWebhookAdapter — Authenticated third-party HMAC-SHA256 webhook
 */
export class GenericWebhookAdapter implements CommunicationAdapter {
  readonly provider = 'generic_webhook';
  readonly channel: ChannelType = 'WEBHOOK';
  readonly displayName = 'Generic Authenticated Webhook';
  private readonly requiredEnv = ['GENERIC_WEBHOOK_SECRET'];

  getCapabilities(): ProviderCapabilities {
    return {
      inbound_webhooks: true,
      outbound_messages: false,
      threading: true,
      attachments: true,
      delivery_callbacks: false,
      template_window_enforced: false,
      oauth_required: false,
      simulated_only: false,
    };
  }

  getStatus(persisted?: PersistedConnectionSnapshot): AdapterStatusInfo {
    const missing = evaluateEnvVars(this.requiredEnv);
    const status = resolveLiveConnectionStatus(missing, persisted);
    return {
      provider: this.provider,
      channel: this.channel,
      display_name: this.displayName,
      connection_status: status,
      external_account_id: persisted?.external_account_id ?? (process.env.GENERIC_WEBHOOK_ACCOUNT_ID?.trim() || null),
      inbound_status: status === 'CONNECTED' || status === 'CONFIGURED' ? 'READY' : 'INCOMPLETE',
      inbound_status_detail:
        missing.length === 0
          ? 'Local HMAC-SHA256 webhook verification ready; requires X-OrderDesk-Account-Id bound to a tenant.'
          : 'Set GENERIC_WEBHOOK_SECRET and GENERIC_WEBHOOK_ACCOUNT_ID to enable.',
      capabilities: this.getCapabilities(),
      required_env_vars: this.requiredEnv,
      missing_env_vars: missing,
      setup_notes:
        'Set GENERIC_WEBHOOK_SECRET (min 16 chars) and GENERIC_WEBHOOK_ACCOUNT_ID. Sign POST /api/webhooks/generic requests with HMAC-SHA256 in X-OrderDesk-Signature and include X-OrderDesk-Account-Id.',
    };
  }

  async validateConnection(): Promise<AdapterValidationResult> {
    const missing = evaluateEnvVars(this.requiredEnv);
    if (missing.length > 0) {
      return {
        ok: false,
        status: 'NOT_CONFIGURED',
        inbound_status: 'INCOMPLETE',
        detail: `Missing: ${missing.join(', ')}`,
      };
    }
    const secret = process.env.GENERIC_WEBHOOK_SECRET!.trim();
    if (secret.length < 16) {
      return {
        ok: false,
        status: 'ERROR',
        inbound_status: 'INCOMPLETE',
        detail: 'GENERIC_WEBHOOK_SECRET must be at least 16 characters for HMAC-SHA256 security.',
      };
    }
    const acctId = process.env.GENERIC_WEBHOOK_ACCOUNT_ID?.trim() || null;
    if (!acctId) {
      return {
        ok: false,
        status: 'CONFIGURED',
        inbound_status: 'INCOMPLETE',
        detail: 'HMAC secret is valid, but GENERIC_WEBHOOK_ACCOUNT_ID must be set to bind this webhook to a business tenant.',
      };
    }
    return {
      ok: true,
      status: 'CONNECTED',
      external_account_id: acctId,
      inbound_status: 'READY',
      detail: `HMAC-SHA256 webhook verified for account "${acctId}" (local cryptographic verifier; no upstream external API).`,
    };
  }

  verifyWebhookSignature(ctx: WebhookVerificationContext): boolean {
    const secret = (ctx.signingSecretOverride ?? process.env.GENERIC_WEBHOOK_SECRET ?? '').trim();
    const sig = ctx.headers['x-orderdesk-signature'];
    if (!secret || !sig || typeof sig !== 'string') return false;
    const expected = `sha256=${crypto.createHmac('sha256', secret).update(ctx.rawBody).digest('hex')}`;
    return timingSafeCompareHex(expected, sig);
  }

  normalizeInbound(
    businessId: string,
    raw: Record<string, unknown>,
    policies: BusinessPolicies,
    correlationId?: string
  ): NormalizedMessage {
    const sender = String(raw.sender || raw.customer_identity || 'webhook_sender');
    const attachments = normalizeAttachments(raw.attachments, policies);
    return {
      internal_message_id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      business_id: businessId,
      provider: this.provider,
      channel: this.channel,
      external_account_id: String(raw.account_id || 'generic_webhook'),
      external_message_id: String(raw.event_id || raw.external_message_id || `wh_${crypto.randomUUID().slice(0, 10)}`),
      external_conversation_id: String(raw.conversation_id || `wh_conv_${sender}`),
      sender,
      recipient: 'order_desk_webhook',
      customer_identity: sender,
      content: String(raw.content || raw.message || ''),
      message_type: attachments.length > 0 && !raw.content ? 'ATTACHMENT' : 'TEXT',
      attachments,
      timestamp: String(raw.timestamp || new Date().toISOString()),
      reply_reference: raw.reply_reference ? String(raw.reply_reference) : null,
      delivery_status: 'RECEIVED',
      processing_status: 'RECEIVED',
      correlation_id: correlationId || `corr_${crypto.randomUUID().slice(0, 10)}`,
      is_simulated: false,
    };
  }

  async sendOutbound(): Promise<OutboundSendResult> {
    return {
      status: 'FAILED',
      provider_message_id: null,
      error: 'GenericWebhookAdapter does not support direct outbound delivery.',
    };
  }

  handleDeliveryCallback(): DeliveryCallbackPayload | null {
    return null;
  }

  async disconnect() {
    return { disconnected: true, detail: 'Remove GENERIC_WEBHOOK_SECRET env var to disable generic webhook.' };
  }
}

/**
 * 4. SandboxAdapter — SIMULATED adapter for Gmail & SMS feeding the exact same backend pipeline
 * Never sends real external messages.
 */
export class SandboxAdapter implements CommunicationAdapter {
  readonly provider: string;
  readonly channel: ChannelType;
  readonly displayName: string;

  constructor(channel: ChannelType = 'GMAIL') {
    this.channel = channel;
    this.provider = `sandbox_${channel.toLowerCase()}`;
    this.displayName = `Sandbox ${channel} (SIMULATED)`;
  }

  getCapabilities(): ProviderCapabilities {
    return {
      inbound_webhooks: true,
      outbound_messages: true,
      threading: true,
      attachments: true,
      delivery_callbacks: true,
      template_window_enforced: false,
      oauth_required: false,
      simulated_only: true,
    };
  }

  getStatus(): AdapterStatusInfo {
    return {
      provider: 'sandbox',
      channel: this.channel,
      display_name: 'Multi-Channel Sandbox (SIMULATED)',
      connection_status: 'SIMULATED',
      external_account_id: 'sandbox_local',
      inbound_status: 'SIMULATED',
      inbound_status_detail: 'Local sandbox simulation active for Gmail & SMS; zero external network side effects.',
      capabilities: this.getCapabilities(),
      required_env_vars: [],
      missing_env_vars: [],
      setup_notes:
        'Always available for testing and judging demonstrations. Outbound replies are captured locally and never reach real customers.',
    };
  }

  async validateConnection(): Promise<AdapterValidationResult> {
    return {
      ok: true,
      status: 'SIMULATED',
      inbound_status: 'SIMULATED',
      detail: 'Sandbox adapter active (SIMULATED — zero external network side effects).',
    };
  }

  verifyWebhookSignature(): boolean {
    return true;
  }

  normalizeInbound(
    businessId: string,
    raw: Record<string, unknown>,
    policies: BusinessPolicies,
    correlationId?: string
  ): NormalizedMessage {
    const channel = (String(raw.channel || this.channel).toUpperCase() as ChannelType) || 'GMAIL';
    const sender = String(raw.sender || raw.customer_identity || 'sandbox_customer');
    const attachments = normalizeAttachments(raw.attachments, policies);

    return {
      internal_message_id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      business_id: businessId,
      provider: `sandbox_${channel.toLowerCase()}`,
      channel,
      external_account_id: `sandbox_${channel.toLowerCase()}_acct`,
      external_message_id: String(raw.external_message_id || `sim_${channel.toLowerCase()}_${crypto.randomUUID().slice(0, 10)}`),
      external_conversation_id: String(raw.external_conversation_id || `sim_${channel.toLowerCase()}_${sender}`),
      sender,
      recipient: `northstar_${channel.toLowerCase()}_sim`,
      customer_identity: sender,
      content: String(raw.content || ''),
      message_type: attachments.length > 0 && !raw.content ? 'ATTACHMENT' : 'TEXT',
      attachments,
      timestamp: String(raw.timestamp || new Date().toISOString()),
      reply_reference: raw.reply_reference ? String(raw.reply_reference) : null,
      delivery_status: 'SIMULATED',
      processing_status: 'RECEIVED',
      correlation_id: correlationId || `corr_${crypto.randomUUID().slice(0, 10)}`,
      is_simulated: true,
    };
  }

  async sendOutbound(req: OutboundSendRequest): Promise<OutboundSendResult> {
    if (req.signal?.aborted) {
      return {
        status: 'UNKNOWN',
        provider_message_id: null,
        outcome_uncertain: true,
        error: 'Outbound request signal was aborted while in flight; delivery status is UNKNOWN.',
      };
    }
    if (req.simulateFailure) {
      return {
        status: 'FAILED',
        provider_message_id: null,
        error: `Simulated ${this.channel} provider delivery failure (HTTP 503 upstream timeout).`,
      };
    }
    if (req.simulateUncertain) {
      return {
        status: 'UNKNOWN',
        provider_message_id: null,
        outcome_uncertain: true,
        error: 'Simulated provider timeout after request dispatch; delivery state is UNKNOWN.',
      };
    }
    return {
      status: 'SIMULATED',
      provider_message_id: `sim_out_${this.channel.toLowerCase()}_${crypto.randomUUID().slice(0, 8)}`,
    };
  }

  handleDeliveryCallback(raw: Record<string, unknown>): DeliveryCallbackPayload | null {
    if (!raw.provider_message_id) return null;
    return {
      provider_message_id: String(raw.provider_message_id),
      delivery_status: (raw.delivery_status as 'DELIVERED' | 'FAILED' | 'SENT') || 'DELIVERED',
      raw_event: raw,
    };
  }

  async disconnect() {
    return { disconnected: false, detail: 'Sandbox adapter remains available for local testing.' };
  }
}

export function getAllProviderAdapters(): CommunicationAdapter[] {
  return [
    new SandboxAdapter('GMAIL'),
    new GmailAdapter(),
    new TwilioSMSAdapter(),
    new GenericWebhookAdapter(),
  ];
}

export function getAdapterByProvider(provider: string, channel?: ChannelType): CommunicationAdapter {
  if (provider === 'sandbox' || provider.startsWith('sandbox_')) {
    return new SandboxAdapter(channel || 'GMAIL');
  }
  const map: Record<string, CommunicationAdapter> = {
    gmail: new GmailAdapter(),
    twilio_sms: new TwilioSMSAdapter(),
    generic_webhook: new GenericWebhookAdapter(),
  };
  return map[provider] ?? new SandboxAdapter(channel || 'GMAIL');
}

