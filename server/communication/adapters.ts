import crypto from 'crypto';
import type {
  AttachmentMetadata,
  BusinessPolicies,
  ChannelType,
  ConnectionStatus,
  NormalizedMessage,
  ProviderCapabilities,
} from '../../shared/types.js';

export interface OutboundSendRequest {
  recipient: string;
  content: string;
  idempotencyKey: string;
  replyToMessageId?: string | null;
  subject?: string;
  simulateFailure?: boolean;
  simulateUncertain?: boolean;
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

export interface AdapterStatusInfo {
  provider: string;
  channel: ChannelType;
  display_name: string;
  connection_status: ConnectionStatus;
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
  getStatus(): AdapterStatusInfo;
  validateConnection(): Promise<{ ok: boolean; status: ConnectionStatus; detail: string }>;
  verifyWebhookSignature(rawBody: string, headers: Record<string, string | undefined>): boolean;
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
 * 1. GmailAdapter — Official Gmail REST API & OAuth 2.0
 */
export class GmailAdapter implements CommunicationAdapter {
  readonly provider = 'gmail';
  readonly channel: ChannelType = 'GMAIL';
  readonly displayName = 'Gmail (Official OAuth 2.0 API)';
  private readonly requiredEnv = [
    'GMAIL_CLIENT_ID',
    'GMAIL_CLIENT_SECRET',
    'GMAIL_REFRESH_TOKEN',
    'GMAIL_USER_EMAIL',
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

  getStatus(): AdapterStatusInfo {
    const missing = evaluateEnvVars(this.requiredEnv);
    return {
      provider: this.provider,
      channel: this.channel,
      display_name: this.displayName,
      connection_status: missing.length === 0 ? 'CONNECTED' : 'NOT_CONFIGURED',
      capabilities: this.getCapabilities(),
      required_env_vars: this.requiredEnv,
      missing_env_vars: missing,
      setup_notes:
        'Configure Google Cloud OAuth 2.0 credentials with gmail.readonly and gmail.send scopes. Never use unofficial IMAP scraping.',
    };
  }

  async validateConnection(): Promise<{ ok: boolean; status: ConnectionStatus; detail: string }> {
    const missing = evaluateEnvVars(this.requiredEnv);
    if (missing.length > 0) {
      return {
        ok: false,
        status: 'NOT_CONFIGURED',
        detail: `Missing required environment variables: ${missing.join(', ')}`,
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
      });
      if (!tokenRes.ok) {
        return { ok: false, status: 'ERROR', detail: `Gmail OAuth token refresh returned HTTP ${tokenRes.status}` };
      }
      return { ok: true, status: 'CONNECTED', detail: `Verified OAuth 2.0 token for ${process.env.GMAIL_USER_EMAIL}` };
    } catch (err) {
      return { ok: false, status: 'ERROR', detail: `Gmail verification error: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  verifyWebhookSignature(_rawBody: string, headers: Record<string, string | undefined>): boolean {
    const secret = process.env.GENERIC_WEBHOOK_SECRET;
    if (!secret) return false;
    const provided = headers['x-gmail-push-token'] || '';
    return Boolean(provided) && timingSafeCompareHex(secret, provided);
  }

  normalizeInbound(
    businessId: string,
    raw: Record<string, unknown>,
    policies: BusinessPolicies,
    correlationId?: string
  ): NormalizedMessage {
    const sender = String(raw.from || raw.sender || 'unknown@example.com');
    const attachments = normalizeAttachments(raw.attachments, policies);
    return {
      internal_message_id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      business_id: businessId,
      provider: this.provider,
      channel: this.channel,
      external_account_id: process.env.GMAIL_USER_EMAIL || 'gmail_account',
      external_message_id: String(raw.message_id || raw.id || `gm_${crypto.randomUUID().slice(0, 10)}`),
      external_conversation_id: String(raw.thread_id || raw.threadId || `gm_thread_${sender}`),
      sender,
      recipient: String(raw.to || process.env.GMAIL_USER_EMAIL || 'orders@northstarsupplies.example'),
      customer_identity: sender,
      content: String(raw.body || raw.text || raw.content || ''),
      message_type: attachments.length > 0 && !raw.content ? 'ATTACHMENT' : 'TEXT',
      attachments,
      timestamp: String(raw.timestamp || new Date().toISOString()),
      reply_reference: raw.in_reply_to ? String(raw.in_reply_to) : null,
      delivery_status: 'RECEIVED',
      processing_status: 'RECEIVED',
      correlation_id: correlationId || `corr_${crypto.randomUUID().slice(0, 10)}`,
      is_simulated: false,
    };
  }

  async sendOutbound(req: OutboundSendRequest): Promise<OutboundSendResult> {
    const missing = evaluateEnvVars(this.requiredEnv);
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
      });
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
      });
      if (!sendRes.ok) {
        return { status: 'FAILED', provider_message_id: null, error: `Gmail API HTTP ${sendRes.status}` };
      }
      const sent = (await sendRes.json()) as { id?: string };
      return { status: 'SENT', provider_message_id: sent.id || null };
    } catch (err) {
      return { status: 'UNKNOWN', provider_message_id: null, outcome_uncertain: true, error: err instanceof Error ? err.message : String(err) };
    }
  }

  handleDeliveryCallback(): DeliveryCallbackPayload | null {
    return null;
  }

  async disconnect() {
    return { disconnected: true, detail: 'Gmail OAuth credentials must be removed from server environment secrets to fully revoke.' };
  }
}

/**
 * 2. WhatsAppCloudAdapter — Official WhatsApp Business Cloud API
 */
export class WhatsAppCloudAdapter implements CommunicationAdapter {
  readonly provider = 'whatsapp_cloud';
  readonly channel: ChannelType = 'WHATSAPP';
  readonly displayName = 'WhatsApp Business Cloud API';
  private readonly requiredEnv = [
    'WHATSAPP_ACCESS_TOKEN',
    'WHATSAPP_PHONE_NUMBER_ID',
    'WHATSAPP_VERIFY_TOKEN',
    'WHATSAPP_APP_SECRET',
  ];

  getCapabilities(): ProviderCapabilities {
    return {
      inbound_webhooks: true,
      outbound_messages: true,
      threading: true,
      attachments: true,
      delivery_callbacks: true,
      template_window_enforced: true,
      oauth_required: false,
      simulated_only: false,
    };
  }

  getStatus(): AdapterStatusInfo {
    const missing = evaluateEnvVars(this.requiredEnv);
    return {
      provider: this.provider,
      channel: this.channel,
      display_name: this.displayName,
      connection_status: missing.length === 0 ? 'CONNECTED' : 'NOT_CONFIGURED',
      capabilities: this.getCapabilities(),
      required_env_vars: this.requiredEnv,
      missing_env_vars: missing,
      setup_notes:
        'Requires Meta WhatsApp Business Cloud API access token, phone number ID, verify token, and app secret. Enforces 24h customer-care messaging window.',
    };
  }

  async validateConnection() {
    const missing = evaluateEnvVars(this.requiredEnv);
    if (missing.length > 0) {
      return { ok: false, status: 'NOT_CONFIGURED' as ConnectionStatus, detail: `Missing: ${missing.join(', ')}` };
    }
    try {
      const res = await fetch(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(process.env.WHATSAPP_PHONE_NUMBER_ID!)}`,
        { headers: { Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}` } }
      );
      if (!res.ok) return { ok: false, status: 'ERROR' as ConnectionStatus, detail: `Graph API returned ${res.status}` };
      return { ok: true, status: 'CONNECTED' as ConnectionStatus, detail: 'WhatsApp Cloud phone number verified.' };
    } catch (err) {
      return { ok: false, status: 'ERROR' as ConnectionStatus, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  verifyWebhookSignature(rawBody: string, headers: Record<string, string | undefined>): boolean {
    const secret = process.env.WHATSAPP_APP_SECRET;
    const sig = headers['x-hub-signature-256'];
    if (!secret || !sig) return false;
    const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    return timingSafeCompareHex(expected, sig);
  }

  normalizeInbound(
    businessId: string,
    raw: Record<string, unknown>,
    policies: BusinessPolicies,
    correlationId?: string
  ): NormalizedMessage {
    const entry = ((raw.entry as Array<Record<string, unknown>>)?.[0] ?? {}) as Record<string, unknown>;
    const change = ((entry.changes as Array<Record<string, unknown>>)?.[0]?.value ?? raw) as Record<string, unknown>;
    const msg = ((change.messages as Array<Record<string, unknown>>)?.[0] ?? raw) as Record<string, unknown>;
    const sender = String(msg.from || raw.sender || 'unknown_whatsapp');
    const textBody = (msg.text as { body?: string } | undefined)?.body ?? String(raw.content || '');
    const attachments = normalizeAttachments(raw.attachments, policies);

    return {
      internal_message_id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      business_id: businessId,
      provider: this.provider,
      channel: this.channel,
      external_account_id: process.env.WHATSAPP_PHONE_NUMBER_ID || 'whatsapp_business',
      external_message_id: String(msg.id || raw.external_message_id || `wa_${crypto.randomUUID().slice(0, 10)}`),
      external_conversation_id: `wa_conv_${sender}`,
      sender,
      recipient: process.env.WHATSAPP_PHONE_NUMBER_ID || 'business_whatsapp',
      customer_identity: sender,
      content: textBody,
      message_type: attachments.length > 0 && !textBody ? 'ATTACHMENT' : 'TEXT',
      attachments,
      timestamp: new Date().toISOString(),
      reply_reference: (msg.context as { id?: string } | undefined)?.id ?? null,
      delivery_status: 'RECEIVED',
      processing_status: 'RECEIVED',
      correlation_id: correlationId || `corr_${crypto.randomUUID().slice(0, 10)}`,
      is_simulated: false,
    };
  }

  async sendOutbound(req: OutboundSendRequest): Promise<OutboundSendResult> {
    const missing = evaluateEnvVars(this.requiredEnv);
    if (missing.length > 0) {
      return { status: 'FAILED', provider_message_id: null, error: `WhatsApp Cloud not configured (${missing.join(', ')})` };
    }
    try {
      const res = await fetch(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(process.env.WHATSAPP_PHONE_NUMBER_ID!)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: req.recipient,
            type: 'text',
            text: { body: req.content },
          }),
        }
      );
      if (!res.ok) return { status: 'FAILED', provider_message_id: null, error: `WhatsApp API HTTP ${res.status}` };
      const data = (await res.json()) as { messages?: Array<{ id: string }> };
      return { status: 'SENT', provider_message_id: data.messages?.[0]?.id ?? null };
    } catch (err) {
      return { status: 'UNKNOWN', provider_message_id: null, outcome_uncertain: true, error: err instanceof Error ? err.message : String(err) };
    }
  }

  handleDeliveryCallback(raw: Record<string, unknown>): DeliveryCallbackPayload | null {
    const statusObj = raw.status_event as { id?: string; status?: string } | undefined;
    if (!statusObj?.id) return null;
    const mapped =
      statusObj.status === 'delivered' || statusObj.status === 'read'
        ? 'DELIVERED'
        : statusObj.status === 'failed'
        ? 'FAILED'
        : 'SENT';
    return { provider_message_id: statusObj.id, delivery_status: mapped, raw_event: raw };
  }

  async disconnect() {
    return { disconnected: true, detail: 'Remove WHATSAPP_* env vars on server to disconnect.' };
  }
}

/**
 * 3. TelegramAdapter — Official Telegram Bot API
 */
export class TelegramAdapter implements CommunicationAdapter {
  readonly provider = 'telegram';
  readonly channel: ChannelType = 'TELEGRAM';
  readonly displayName = 'Telegram Bot API';
  private readonly requiredEnv = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET'];

  getCapabilities(): ProviderCapabilities {
    return {
      inbound_webhooks: true,
      outbound_messages: true,
      threading: true,
      attachments: true,
      delivery_callbacks: false,
      template_window_enforced: false,
      oauth_required: false,
      simulated_only: false,
    };
  }

  getStatus(): AdapterStatusInfo {
    const missing = evaluateEnvVars(this.requiredEnv);
    return {
      provider: this.provider,
      channel: this.channel,
      display_name: this.displayName,
      connection_status: missing.length === 0 ? 'CONNECTED' : 'NOT_CONFIGURED',
      capabilities: this.getCapabilities(),
      required_env_vars: this.requiredEnv,
      missing_env_vars: missing,
      setup_notes: 'Create a bot via @BotFather, set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET for X-Telegram-Bot-Api-Secret-Token verification.',
    };
  }

  async validateConnection() {
    const missing = evaluateEnvVars(this.requiredEnv);
    if (missing.length > 0) {
      return { ok: false, status: 'NOT_CONFIGURED' as ConnectionStatus, detail: `Missing: ${missing.join(', ')}` };
    }
    try {
      const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getMe`);
      if (!res.ok) return { ok: false, status: 'ERROR' as ConnectionStatus, detail: `Telegram getMe HTTP ${res.status}` };
      return { ok: true, status: 'CONNECTED' as ConnectionStatus, detail: 'Telegram Bot token verified via getMe.' };
    } catch (err) {
      return { ok: false, status: 'ERROR' as ConnectionStatus, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  verifyWebhookSignature(_rawBody: string, headers: Record<string, string | undefined>): boolean {
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
    const token = headers['x-telegram-bot-api-secret-token'];
    if (!secret || !token) return false;
    return timingSafeCompareHex(secret, token);
  }

  normalizeInbound(
    businessId: string,
    raw: Record<string, unknown>,
    policies: BusinessPolicies,
    correlationId?: string
  ): NormalizedMessage {
    const msg = (raw.message ?? raw) as Record<string, unknown>;
    const from = (msg.from ?? {}) as Record<string, unknown>;
    const chat = (msg.chat ?? {}) as Record<string, unknown>;
    const sender = from.username ? `@${from.username}` : String(from.id || raw.sender || 'telegram_user');
    const attachments = normalizeAttachments(raw.attachments, policies);

    return {
      internal_message_id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      business_id: businessId,
      provider: this.provider,
      channel: this.channel,
      external_account_id: 'telegram_bot',
      external_message_id: String(msg.message_id || raw.update_id || `tg_${crypto.randomUUID().slice(0, 10)}`),
      external_conversation_id: `tg_chat_${chat.id || sender}`,
      sender,
      recipient: 'telegram_bot',
      customer_identity: sender,
      content: String(msg.text || raw.content || ''),
      message_type: attachments.length > 0 && !msg.text ? 'ATTACHMENT' : 'TEXT',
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
      return { status: 'FAILED', provider_message_id: null, error: `Telegram not configured (${missing.join(', ')})` };
    }
    try {
      const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: req.recipient, text: req.content }),
      });
      if (!res.ok) return { status: 'FAILED', provider_message_id: null, error: `Telegram API HTTP ${res.status}` };
      const data = (await res.json()) as { result?: { message_id?: number } };
      return { status: 'SENT', provider_message_id: data.result?.message_id ? String(data.result.message_id) : null };
    } catch (err) {
      return { status: 'UNKNOWN', provider_message_id: null, outcome_uncertain: true, error: err instanceof Error ? err.message : String(err) };
    }
  }

  handleDeliveryCallback(): DeliveryCallbackPayload | null {
    return null;
  }

  async disconnect() {
    return { disconnected: true, detail: 'Remove TELEGRAM_* env vars to disconnect.' };
  }
}

/**
 * 4. TwilioSMSAdapter — Official Twilio Programmable SMS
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

  getStatus(): AdapterStatusInfo {
    const missing = evaluateEnvVars(this.requiredEnv);
    return {
      provider: this.provider,
      channel: this.channel,
      display_name: this.displayName,
      connection_status: missing.length === 0 ? 'CONNECTED' : 'NOT_CONFIGURED',
      capabilities: this.getCapabilities(),
      required_env_vars: this.requiredEnv,
      missing_env_vars: missing,
      setup_notes: 'Configure Twilio Account SID, Auth Token, and verified SMS number. Validates X-Twilio-Signature.',
    };
  }

  async validateConnection() {
    const missing = evaluateEnvVars(this.requiredEnv);
    if (missing.length > 0) {
      return { ok: false, status: 'NOT_CONFIGURED' as ConnectionStatus, detail: `Missing: ${missing.join(', ')}` };
    }
    return { ok: true, status: 'CONNECTED' as ConnectionStatus, detail: `Twilio credentials present for ${process.env.TWILIO_PHONE_NUMBER}` };
  }

  verifyWebhookSignature(rawBody: string, headers: Record<string, string | undefined>): boolean {
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const sig = headers['x-twilio-signature'];
    if (!authToken || !sig) return false;
    const expected = crypto.createHmac('sha1', authToken).update(rawBody).digest('base64');
    return timingSafeCompareHex(expected, sig);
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
      external_account_id: process.env.TWILIO_PHONE_NUMBER || 'twilio_sms',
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
      });
      if (!res.ok) return { status: 'FAILED', provider_message_id: null, error: `Twilio HTTP ${res.status}` };
      const data = (await res.json()) as { sid?: string };
      return { status: 'SENT', provider_message_id: data.sid ?? null };
    } catch (err) {
      return { status: 'UNKNOWN', provider_message_id: null, outcome_uncertain: true, error: err instanceof Error ? err.message : String(err) };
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
 * 5. InstagramMessagingAdapter — Meta Instagram Messaging API
 */
export class InstagramMessagingAdapter implements CommunicationAdapter {
  readonly provider = 'instagram';
  readonly channel: ChannelType = 'INSTAGRAM';
  readonly displayName = 'Instagram Messaging API';
  private readonly requiredEnv = ['META_PAGE_ACCESS_TOKEN', 'META_APP_SECRET', 'META_VERIFY_TOKEN', 'INSTAGRAM_ACCOUNT_ID'];

  getCapabilities(): ProviderCapabilities {
    return {
      inbound_webhooks: true,
      outbound_messages: true,
      threading: true,
      attachments: true,
      delivery_callbacks: true,
      template_window_enforced: true,
      oauth_required: true,
      simulated_only: false,
    };
  }

  getStatus(): AdapterStatusInfo {
    const missing = evaluateEnvVars(this.requiredEnv);
    return {
      provider: this.provider,
      channel: this.channel,
      display_name: this.displayName,
      connection_status: missing.length === 0 ? 'CONNECTED' : 'NOT_CONFIGURED',
      capabilities: this.getCapabilities(),
      required_env_vars: this.requiredEnv,
      missing_env_vars: missing,
      setup_notes: 'Requires Instagram Professional Account linked to Meta App with instagram_manage_messages permission.',
    };
  }

  async validateConnection() {
    const missing = evaluateEnvVars(this.requiredEnv);
    if (missing.length > 0) {
      return { ok: false, status: 'NOT_CONFIGURED' as ConnectionStatus, detail: `Missing: ${missing.join(', ')}` };
    }
    return { ok: true, status: 'CONNECTED' as ConnectionStatus, detail: 'Instagram Graph credentials present.' };
  }

  verifyWebhookSignature(rawBody: string, headers: Record<string, string | undefined>): boolean {
    const secret = process.env.META_APP_SECRET;
    const sig = headers['x-hub-signature-256'];
    if (!secret || !sig) return false;
    const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    return timingSafeCompareHex(expected, sig);
  }

  normalizeInbound(businessId: string, raw: Record<string, unknown>, policies: BusinessPolicies, correlationId?: string): NormalizedMessage {
    const sender = String(raw.sender_id || raw.sender || '@unknown_ig');
    const attachments = normalizeAttachments(raw.attachments, policies);
    return {
      internal_message_id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      business_id: businessId,
      provider: this.provider,
      channel: this.channel,
      external_account_id: process.env.INSTAGRAM_ACCOUNT_ID || 'ig_account',
      external_message_id: String(raw.mid || raw.external_message_id || `ig_${crypto.randomUUID().slice(0, 10)}`),
      external_conversation_id: `ig_dm_${sender}`,
      sender,
      recipient: process.env.INSTAGRAM_ACCOUNT_ID || 'business_ig',
      customer_identity: sender,
      content: String(raw.text || raw.content || ''),
      message_type: attachments.length > 0 && !raw.text ? 'ATTACHMENT' : 'TEXT',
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
      return { status: 'FAILED', provider_message_id: null, error: `Instagram API not configured (${missing.join(', ')})` };
    }
    return { status: 'FAILED', provider_message_id: null, error: `Instagram outbound dispatch requires live Meta app review approval for ${req.recipient}` };
  }

  handleDeliveryCallback(): DeliveryCallbackPayload | null {
    return null;
  }

  async disconnect() {
    return { disconnected: true, detail: 'Remove META_* and INSTAGRAM_ACCOUNT_ID env vars to disconnect.' };
  }
}

/**
 * 6. FacebookMessengerAdapter — Meta Messenger Platform
 */
export class FacebookMessengerAdapter implements CommunicationAdapter {
  readonly provider = 'facebook_messenger';
  readonly channel: ChannelType = 'MESSENGER';
  readonly displayName = 'Facebook Messenger Platform';
  private readonly requiredEnv = ['META_PAGE_ACCESS_TOKEN', 'META_APP_SECRET', 'META_VERIFY_TOKEN', 'FACEBOOK_PAGE_ID'];

  getCapabilities(): ProviderCapabilities {
    return {
      inbound_webhooks: true,
      outbound_messages: true,
      threading: true,
      attachments: true,
      delivery_callbacks: true,
      template_window_enforced: true,
      oauth_required: true,
      simulated_only: false,
    };
  }

  getStatus(): AdapterStatusInfo {
    const missing = evaluateEnvVars(this.requiredEnv);
    return {
      provider: this.provider,
      channel: this.channel,
      display_name: this.displayName,
      connection_status: missing.length === 0 ? 'CONNECTED' : 'NOT_CONFIGURED',
      capabilities: this.getCapabilities(),
      required_env_vars: this.requiredEnv,
      missing_env_vars: missing,
      setup_notes: 'Requires Facebook Page Access Token with pages_messaging permission and verified Meta webhook.',
    };
  }

  async validateConnection() {
    const missing = evaluateEnvVars(this.requiredEnv);
    if (missing.length > 0) {
      return { ok: false, status: 'NOT_CONFIGURED' as ConnectionStatus, detail: `Missing: ${missing.join(', ')}` };
    }
    return { ok: true, status: 'CONNECTED' as ConnectionStatus, detail: 'Facebook Messenger credentials present.' };
  }

  verifyWebhookSignature(rawBody: string, headers: Record<string, string | undefined>): boolean {
    const secret = process.env.META_APP_SECRET;
    const sig = headers['x-hub-signature-256'];
    if (!secret || !sig) return false;
    const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    return timingSafeCompareHex(expected, sig);
  }

  normalizeInbound(businessId: string, raw: Record<string, unknown>, policies: BusinessPolicies, correlationId?: string): NormalizedMessage {
    const sender = String(raw.psid || raw.sender || 'fb_unknown');
    const attachments = normalizeAttachments(raw.attachments, policies);
    return {
      internal_message_id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      business_id: businessId,
      provider: this.provider,
      channel: this.channel,
      external_account_id: process.env.FACEBOOK_PAGE_ID || 'fb_page',
      external_message_id: String(raw.mid || raw.external_message_id || `fb_${crypto.randomUUID().slice(0, 10)}`),
      external_conversation_id: `fb_thread_${sender}`,
      sender,
      recipient: process.env.FACEBOOK_PAGE_ID || 'business_fb',
      customer_identity: sender,
      content: String(raw.text || raw.content || ''),
      message_type: attachments.length > 0 && !raw.text ? 'ATTACHMENT' : 'TEXT',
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
      return { status: 'FAILED', provider_message_id: null, error: `Messenger not configured (${missing.join(', ')})` };
    }
    return { status: 'FAILED', provider_message_id: null, error: `Messenger outbound dispatch requires approved Meta page token for ${req.recipient}` };
  }

  handleDeliveryCallback(): DeliveryCallbackPayload | null {
    return null;
  }

  async disconnect() {
    return { disconnected: true, detail: 'Remove META_* and FACEBOOK_PAGE_ID env vars to disconnect.' };
  }
}

/**
 * 7. GenericWebhookAdapter — Authenticated third-party HMAC webhook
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

  getStatus(): AdapterStatusInfo {
    const missing = evaluateEnvVars(this.requiredEnv);
    return {
      provider: this.provider,
      channel: this.channel,
      display_name: this.displayName,
      connection_status: missing.length === 0 ? 'CONNECTED' : 'NOT_CONFIGURED',
      capabilities: this.getCapabilities(),
      required_env_vars: this.requiredEnv,
      missing_env_vars: missing,
      setup_notes: 'Set GENERIC_WEBHOOK_SECRET and sign POST /api/webhooks/generic requests with HMAC-SHA256 in X-OrderDesk-Signature.',
    };
  }

  async validateConnection() {
    const missing = evaluateEnvVars(this.requiredEnv);
    if (missing.length > 0) {
      return { ok: false, status: 'NOT_CONFIGURED' as ConnectionStatus, detail: `Missing: ${missing.join(', ')}` };
    }
    return { ok: true, status: 'CONNECTED' as ConnectionStatus, detail: 'HMAC webhook secret configured.' };
  }

  verifyWebhookSignature(rawBody: string, headers: Record<string, string | undefined>): boolean {
    const secret = process.env.GENERIC_WEBHOOK_SECRET;
    const sig = headers['x-orderdesk-signature'];
    if (!secret || !sig) return false;
    const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    return timingSafeCompareHex(expected, sig);
  }

  normalizeInbound(businessId: string, raw: Record<string, unknown>, policies: BusinessPolicies, correlationId?: string): NormalizedMessage {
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
 * 8. SandboxAdapter — SIMULATED multi-channel adapter feeding the exact same backend pipeline
 * Never sends real external messages.
 */
export class SandboxAdapter implements CommunicationAdapter {
  readonly provider: string;
  readonly channel: ChannelType;
  readonly displayName: string;

  constructor(channel: ChannelType = 'WHATSAPP') {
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
      capabilities: this.getCapabilities(),
      required_env_vars: [],
      missing_env_vars: [],
      setup_notes: 'Always available for testing and judging demonstrations. Outbound replies are captured locally and never reach real customers.',
    };
  }

  async validateConnection() {
    return {
      ok: true,
      status: 'SIMULATED' as ConnectionStatus,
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
    const channel = (String(raw.channel || this.channel).toUpperCase() as ChannelType) || 'WHATSAPP';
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
    new SandboxAdapter('WHATSAPP'),
    new GmailAdapter(),
    new TelegramAdapter(),
    new WhatsAppCloudAdapter(),
    new TwilioSMSAdapter(),
    new InstagramMessagingAdapter(),
    new FacebookMessengerAdapter(),
    new GenericWebhookAdapter(),
  ];
}

export function getAdapterByProvider(provider: string, channel?: ChannelType): CommunicationAdapter {
  if (provider === 'sandbox' || provider.startsWith('sandbox_')) {
    return new SandboxAdapter(channel || 'WHATSAPP');
  }
  const map: Record<string, CommunicationAdapter> = {
    gmail: new GmailAdapter(),
    telegram: new TelegramAdapter(),
    whatsapp_cloud: new WhatsAppCloudAdapter(),
    twilio_sms: new TwilioSMSAdapter(),
    instagram: new InstagramMessagingAdapter(),
    facebook_messenger: new FacebookMessengerAdapter(),
    generic_webhook: new GenericWebhookAdapter(),
  };
  return map[provider] ?? new SandboxAdapter(channel || 'WHATSAPP');
}
