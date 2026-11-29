import type Database from 'better-sqlite3';
import type { Request } from 'express';
import type { ParsedGmailPubSubNotification } from './gmailInbound.js';

export interface IntegrationConnectionRow {
  id: string;
  business_id: string;
  provider: string;
  channel: string;
  display_name: string;
  connection_status: string;
  external_account_id: string | null;
  signing_secret_ref: string | null;
  configuration_metadata: string;
  capabilities: string;
  last_verified_at: string | null;
}

export interface WebhookTenantResolution {
  ok: boolean;
  statusCode?: number;
  error?: string;
  businessId?: string;
  connection?: IntegrationConnectionRow;
  externalAccountId?: string;
  signingSecret?: string;
}

/**
 * Reconstructs the exact externally visible webhook URL (needed for official Twilio validation).
 * Supports explicit TWILIO_WEBHOOK_URL override for tunnels/proxies, otherwise uses forwarded headers.
 */
export function resolveExternalWebhookUrl(req: Request, explicitOverrideUrl?: string): string {
  const override = explicitOverrideUrl?.trim();
  if (override) {
    const queryIdx = req.originalUrl.indexOf('?');
    if (queryIdx !== -1 && !override.includes('?')) {
      return `${override}${req.originalUrl.slice(queryIdx)}`;
    }
    return override;
  }

  const forwardedProto = req.headers['x-forwarded-proto'];
  const protoRaw = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  const proto = (protoRaw ? protoRaw.split(',')[0].trim() : req.protocol) || 'http';

  const forwardedHost = req.headers['x-forwarded-host'];
  const hostRaw = Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost;
  const host = (hostRaw ? hostRaw.split(',')[0].trim() : req.get('host')) || 'localhost:3000';

  return `${proto}://${host}${req.originalUrl}`;
}

/**
 * Extracts the provider-authenticated external account identity from an inbound webhook.
 * NEVER reads or trusts client-supplied `business_id` from body, query, or headers.
 */
export function extractProviderAccountIdentity(
  provider: string,
  body: Record<string, unknown>,
  headers: Record<string, string | undefined>,
  parsedGmail?: ParsedGmailPubSubNotification
): { externalAccountId: string | null; secondaryPhoneNumber?: string | null; error?: string } {
  if (provider === 'twilio_sms') {
    const accountSid = typeof body.AccountSid === 'string' ? body.AccountSid.trim() : '';
    const toNumber = typeof body.To === 'string' ? body.To.trim() : '';
    if (!accountSid) {
      return {
        externalAccountId: null,
        error: 'Twilio webhook payload missing required AccountSid for tenant routing.',
      };
    }
    return {
      externalAccountId: accountSid,
      secondaryPhoneNumber: toNumber || null,
    };
  }

  if (provider === 'gmail') {
    if (!parsedGmail?.emailAddress) {
      return {
        externalAccountId: null,
        error: 'Gmail Pub/Sub notification missing emailAddress for tenant routing.',
      };
    }
    return { externalAccountId: parsedGmail.emailAddress.toLowerCase() };
  }

  if (provider === 'generic_webhook') {
    const headerAcct = headers['x-orderdesk-account-id']?.trim() || '';
    const bodyAcct = typeof body.account_id === 'string' ? body.account_id.trim() : '';
    const accountId = headerAcct || bodyAcct;
    if (!accountId) {
      return {
        externalAccountId: null,
        error: 'Generic webhook missing X-OrderDesk-Account-Id header or account_id for tenant routing.',
      };
    }
    return { externalAccountId: accountId };
  }

  return { externalAccountId: null, error: `Unsupported webhook provider: ${provider}` };
}

/**
 * Resolves the target business strictly from the server-side `integration_connections` registry.
 * - Ignores any client-supplied `business_id`.
 * - Rejects unregistered external accounts (403).
 * - Rejects ambiguous duplicate mappings (409).
 * - Verifies secondary Twilio phone number ownership if configured on the connection.
 * - Resolves the tenant's signing secret from server-side `process.env[signing_secret_ref]`.
 */
export function resolveWebhookTenant(
  db: Database.Database,
  provider: string,
  externalAccountId: string,
  options?: { secondaryPhoneNumber?: string | null }
): WebhookTenantResolution {
  if (!externalAccountId || !externalAccountId.trim()) {
    return { ok: false, statusCode: 400, error: 'Missing external provider account identifier.' };
  }

  const rows = db
    .prepare(
      `SELECT id, business_id, provider, channel, display_name, connection_status,
              external_account_id, signing_secret_ref, configuration_metadata, capabilities, last_verified_at
       FROM integration_connections
       WHERE provider = ? AND LOWER(external_account_id) = LOWER(?)`
    )
    .all(provider, externalAccountId.trim()) as IntegrationConnectionRow[];

  if (rows.length === 0) {
    return {
      ok: false,
      statusCode: 403,
      error: `Unregistered ${provider} account identity; webhook rejected.`,
    };
  }

  if (rows.length > 1) {
    return {
      ok: false,
      statusCode: 409,
      error: `Ambiguous ${provider} account mapping across multiple businesses; webhook rejected.`,
    };
  }

  const conn = rows[0];
  let meta: Record<string, unknown> = {};
  try {
    meta = JSON.parse(conn.configuration_metadata || '{}') as Record<string, unknown>;
  } catch {
    meta = {};
  }

  // For Twilio, if the registered connection specifies a phone_number, verify the webhook's To matches it
  if (provider === 'twilio_sms' && typeof meta.phone_number === 'string' && meta.phone_number.trim() !== '') {
    const expectedPhone = meta.phone_number.trim();
    const actualTo = options?.secondaryPhoneNumber?.trim() || '';
    if (!actualTo || actualTo !== expectedPhone) {
      return {
        ok: false,
        statusCode: 403,
        error: 'Twilio destination phone number does not match the registered tenant integration.',
      };
    }
  }

  // Resolve tenant signing secret from server-side environment reference (never stored in API responses)
  const defaultSecretEnvMap: Record<string, string> = {
    twilio_sms: 'TWILIO_AUTH_TOKEN',
    gmail: 'GMAIL_PUBSUB_AUDIENCE',
    generic_webhook: 'GENERIC_WEBHOOK_SECRET',
  };
  const secretEnvVar = conn.signing_secret_ref?.trim() || defaultSecretEnvMap[provider] || '';
  const signingSecret = secretEnvVar ? process.env[secretEnvVar]?.trim() || '' : '';

  return {
    ok: true,
    businessId: conn.business_id,
    connection: conn,
    externalAccountId: conn.external_account_id ?? externalAccountId,
    signingSecret,
  };
}
