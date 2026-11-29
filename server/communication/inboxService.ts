import type Database from 'better-sqlite3';
import crypto from 'crypto';
import type {
  AttachmentMetadata,
  ChannelType,
  Conversation,
  ConversationStatus,
  GeminiInterpretation,
  HandlingMode,
  MessageRecord,
} from '../../shared/types.js';
import { getCustomerById } from '../customers/customerService.js';
import { listProducts } from '../inventory/inventoryService.js';
import { getOrderById, sendOutboundViaGateway } from '../orders/orderEngine.js';

export function listConversations(
  db: Database.Database,
  businessId: string,
  filter = 'ALL'
): Conversation[] {
  const clauses = ['c.business_id = ?'];
  const params: unknown[] = [businessId];

  const channels = new Set(['GMAIL', 'WHATSAPP', 'SMS', 'TELEGRAM', 'INSTAGRAM', 'MESSENGER', 'WEBHOOK']);
  const upper = filter.toUpperCase();

  if (channels.has(upper)) {
    clauses.push('c.channel = ?');
    params.push(upper);
  } else if (upper === 'UNREAD') {
    clauses.push('c.unread_count > 0');
  } else if (upper === 'NEEDS_ATTENTION') {
    clauses.push(`c.status IN ('NEEDS_ATTENTION', 'ESCALATED')`);
  } else if (upper === 'ORDER_RELATED') {
    clauses.push('c.associated_order_id IS NOT NULL');
  } else if (upper === 'HUMAN_HANDLED') {
    clauses.push(`c.handling_mode = 'HUMAN_TAKEOVER'`);
  } else if (upper === 'RESOLVED') {
    clauses.push(`c.status = 'RESOLVED'`);
  }

  const rows = db
    .prepare(
      `SELECT c.id, c.business_id, c.customer_id,
              COALESCE(cust.name, c.external_conversation_id) AS customer_name,
              c.channel, c.external_conversation_id, c.status, c.handling_mode,
              c.unread_count, c.associated_order_id, o.order_number AS associated_order_number,
              c.is_simulated, c.last_message_at,
              (SELECT m.content FROM messages m WHERE m.conversation_id = c.id ORDER BY m.timestamp DESC LIMIT 1) AS last_message_preview,
              (SELECT m.interpretation_json FROM messages m WHERE m.conversation_id = c.id AND m.interpretation_json IS NOT NULL ORDER BY m.timestamp DESC LIMIT 1) AS latest_interp
       FROM conversations c
       LEFT JOIN customers cust ON cust.id = c.customer_id
       LEFT JOIN orders o ON o.id = c.associated_order_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY c.last_message_at DESC
       LIMIT 100`
    )
    .all(...params) as Array<{
    id: string;
    business_id: string;
    customer_id: string | null;
    customer_name: string;
    channel: ChannelType;
    external_conversation_id: string;
    status: ConversationStatus;
    handling_mode: HandlingMode;
    unread_count: number;
    associated_order_id: string | null;
    associated_order_number: string | null;
    is_simulated: number;
    last_message_at: string;
    last_message_preview: string | null;
    latest_interp: string | null;
  }>;

  return rows.map((r) => ({
    id: r.id,
    business_id: r.business_id,
    customer_id: r.customer_id,
    customer_name: r.customer_name,
    channel: r.channel,
    external_conversation_id: r.external_conversation_id,
    status: r.status,
    handling_mode: r.handling_mode,
    unread_count: r.unread_count,
    associated_order_id: r.associated_order_id,
    associated_order_number: r.associated_order_number,
    is_simulated: r.is_simulated === 1,
    last_message_preview: r.last_message_preview ?? '',
    last_message_at: r.last_message_at,
    latest_interpretation: r.latest_interp ? (JSON.parse(r.latest_interp) as GeminiInterpretation) : null,
  }));
}

export function getConversationDetail(
  db: Database.Database,
  businessId: string,
  conversationId: string
) {
  const conv = listConversations(db, businessId, 'ALL').find((c) => c.id === conversationId);
  if (!conv) return null;

  // Mark read on inspection
  db.prepare('UPDATE conversations SET unread_count = 0 WHERE business_id = ? AND id = ?').run(
    businessId,
    conversationId
  );

  const rawMessages = db
    .prepare(
      `SELECT id, business_id, conversation_id, provider, external_message_id,
              direction, message_type, content, attachments, processing_status,
              correlation_id, is_simulated, interpretation_json, timestamp
       FROM messages
       WHERE business_id = ? AND conversation_id = ?
       ORDER BY timestamp ASC`
    )
    .all(businessId, conversationId) as Array<{
    id: string;
    business_id: string;
    conversation_id: string;
    provider: string;
    external_message_id: string;
    direction: 'INBOUND' | 'OUTBOUND';
    message_type: string;
    content: string;
    attachments: string;
    processing_status: string;
    correlation_id: string;
    is_simulated: number;
    interpretation_json: string | null;
    timestamp: string;
  }>;

  const messages: MessageRecord[] = rawMessages.map((m) => ({
    id: m.id,
    business_id: m.business_id,
    conversation_id: m.conversation_id,
    provider: m.provider,
    external_message_id: m.external_message_id,
    direction: m.direction,
    message_type: m.message_type,
    content: m.content,
    attachments: JSON.parse(m.attachments || '[]') as AttachmentMetadata[],
    processing_status: m.processing_status,
    correlation_id: m.correlation_id,
    is_simulated: m.is_simulated === 1,
    interpretation: m.interpretation_json ? (JSON.parse(m.interpretation_json) as GeminiInterpretation) : null,
    timestamp: m.timestamp,
  }));

  const customer = conv.customer_id ? getCustomerById(db, businessId, conv.customer_id) : null;
  const order = conv.associated_order_id ? getOrderById(db, businessId, conv.associated_order_id) : null;

  // Gather relevant inventory for SKUs referenced in order or latest interpretation
  const relevantSkus = new Set<string>();
  for (const item of order?.items ?? []) relevantSkus.add(item.sku.toUpperCase());
  for (const sku of conv.latest_interpretation?.skus ?? []) relevantSkus.add(sku.toUpperCase());
  const allProducts = listProducts(db, businessId);
  const relevantInventory =
    relevantSkus.size > 0
      ? allProducts.filter((p) => relevantSkus.has(p.sku.toUpperCase()))
      : allProducts.slice(0, 3);

  return {
    conversation: { ...conv, unread_count: 0 },
    messages,
    customer,
    order,
    relevant_inventory: relevantInventory,
  };
}

export function updateConversationControl(
  db: Database.Database,
  businessId: string,
  conversationId: string,
  updates: { status?: ConversationStatus; handling_mode?: HandlingMode }
): Conversation | null {
  const existing = db
    .prepare('SELECT id, status, handling_mode FROM conversations WHERE business_id = ? AND id = ?')
    .get(businessId, conversationId) as
    | { id: string; status: ConversationStatus; handling_mode: HandlingMode }
    | undefined;
  if (!existing) return null;

  const nextStatus = updates.status ?? existing.status;
  const nextMode = updates.handling_mode ?? existing.handling_mode;
  db.prepare('UPDATE conversations SET status = ?, handling_mode = ? WHERE business_id = ? AND id = ?').run(
    nextStatus,
    nextMode,
    businessId,
    conversationId
  );

  return listConversations(db, businessId, 'ALL').find((c) => c.id === conversationId) ?? null;
}

export async function sendHumanConversationReply(
  db: Database.Database,
  params: {
    businessId: string;
    conversationId: string;
    content: string;
    actorId: string;
  }
) {
  const conv = db
    .prepare(
      `SELECT id, channel, external_conversation_id, is_simulated
       FROM conversations WHERE business_id = ? AND id = ?`
    )
    .get(params.businessId, params.conversationId) as
    | { id: string; channel: ChannelType; external_conversation_id: string; is_simulated: number }
    | undefined;

  if (!conv) throw new Error('Conversation not found');

  const correlationId = `corr_human_${crypto.randomUUID().slice(0, 8)}`;
  const provider = conv.is_simulated ? `sandbox_${conv.channel.toLowerCase()}` : conv.channel.toLowerCase();

  return sendOutboundViaGateway(db, {
    businessId: params.businessId,
    conversationId: conv.id,
    channel: conv.channel,
    provider,
    recipient: conv.external_conversation_id,
    content: params.content.trim(),
    idempotencyKey: `human_${conv.id}_${crypto.randomUUID().slice(0, 10)}`,
    correlationId,
    actorKind: 'HUMAN',
    actorId: params.actorId,
    isSimulated: conv.is_simulated === 1,
  });
}
