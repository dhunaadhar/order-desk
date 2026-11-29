import type Database from 'better-sqlite3';
import crypto from 'crypto';
import { formatCurrency } from '../../shared/currency.js';
import type {
  ActionLedgerEntry,
  Business,
  BusinessPolicies,
  ChannelType,
  Customer,
  GeminiInterpretation,
  InboundProcessingResult,
  Order,
  OrderItem,
  OrderStatus,
  OutboundMessage,
  PipelineStageResult,
  Product,
  RippleEvent,
} from '../../shared/types.js';
import {
  interpretMessageWithGemini,
  type MessageInterpreter,
} from '../ai/geminiInterpreter.js';
import {
  getAdapterByProvider,
  type CommunicationAdapter,
} from '../communication/adapters.js';
import { resolveCustomerIdentity } from '../customers/customerService.js';
import { DEFAULT_POLICIES } from '../database/seed.js';
import { executeThroughGateway } from '../gateway/actionGateway.js';
import {
  getProductBySku,
  listProducts,
  releaseStockForOrderAtomic,
  reserveStockForOrderAtomic,
} from '../inventory/inventoryService.js';
import {
  listMemories,
  resolveVerifiedProductAlias,
} from '../memory/memoryService.js';
import {
  runRippleCancellationRelease,
  runRippleOrderModification,
  runRippleStockShortage,
  runRippleSupplierDelay,
} from '../ripple/rippleEngine.js';
import {
  enqueueAction,
  getAuthoritativeSafetyState,
} from '../safety/safetyService.js';

export function getBusiness(db: Database.Database, businessId: string): Business {
  const row = db
    .prepare('SELECT id, name, currency, timezone, policies, is_synthetic_demo, created_at FROM businesses WHERE id = ?')
    .get(businessId) as
    | {
        id: string;
        name: string;
        currency: string;
        timezone: string;
        policies: string;
        is_synthetic_demo: number;
        created_at: string;
      }
    | undefined;

  if (!row) {
    throw new Error(`Business ${businessId} not found`);
  }

  let policies = DEFAULT_POLICIES;
  try {
    policies = { ...DEFAULT_POLICIES, ...(JSON.parse(row.policies) as Partial<BusinessPolicies>) };
  } catch {
    policies = DEFAULT_POLICIES;
  }

  return {
    id: row.id,
    name: row.name,
    currency: row.currency,
    timezone: row.timezone,
    policies,
    is_synthetic_demo: row.is_synthetic_demo === 1,
    created_at: row.created_at,
  };
}

export function updateBusinessPolicies(
  db: Database.Database,
  businessId: string,
  updates: Partial<BusinessPolicies>
): Business {
  const current = getBusiness(db, businessId);
  const merged: BusinessPolicies = { ...current.policies, ...updates };
  db.prepare('UPDATE businesses SET policies = ? WHERE id = ?').run(JSON.stringify(merged), businessId);
  return getBusiness(db, businessId);
}

export function listOrders(db: Database.Database, businessId: string, statusFilter?: string): Order[] {
  const params: unknown[] = [businessId];
  let where = 'o.business_id = ?';
  if (statusFilter && statusFilter !== 'ALL') {
    where += ' AND o.status = ?';
    params.push(statusFilter);
  }

  const orders = db
    .prepare(
      `SELECT o.id, o.business_id, o.customer_id, c.name AS customer_name, o.order_number,
              o.status, o.subtotal, o.total, o.currency, o.source_channel,
              o.requested_delivery_date, o.tracking_number, o.receipt_confirmed_at,
              o.receipt_confirmation_text, o.notes, o.created_at, o.updated_at
       FROM orders o
       JOIN customers c ON c.id = o.customer_id
       WHERE ${where}
       ORDER BY o.created_at DESC
       LIMIT 100`
    )
    .all(...params) as Order[];

  const orderIds = orders.map((o) => o.id);
  if (orderIds.length === 0) return [];

  const placeholders = orderIds.map(() => '?').join(',');
  const items = db
    .prepare(
      `SELECT oi.id, oi.order_id, oi.product_id, oi.sku, p.name AS product_name,
              oi.quantity, oi.unit_price, oi.line_total
       FROM order_items oi
       JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id IN (${placeholders})`
    )
    .all(...orderIds) as OrderItem[];

  const byOrder = new Map<string, OrderItem[]>();
  for (const it of items) {
    const arr = byOrder.get(it.order_id) ?? [];
    arr.push(it);
    byOrder.set(it.order_id, arr);
  }

  return orders.map((o) => ({
    ...o,
    items: byOrder.get(o.id) ?? [],
  }));
}

export function getOrderById(db: Database.Database, businessId: string, orderId: string): Order | null {
  const order = db
    .prepare(
      `SELECT o.id, o.business_id, o.customer_id, c.name AS customer_name, o.order_number,
              o.status, o.subtotal, o.total, o.currency, o.source_channel,
              o.requested_delivery_date, o.tracking_number, o.receipt_confirmed_at,
              o.receipt_confirmation_text, o.notes, o.created_at, o.updated_at
       FROM orders o
       JOIN customers c ON c.id = o.customer_id
       WHERE o.business_id = ? AND o.id = ?`
    )
    .get(businessId, orderId) as Order | undefined;

  if (!order) return null;

  const items = db
    .prepare(
      `SELECT oi.id, oi.order_id, oi.product_id, oi.sku, p.name AS product_name,
              oi.quantity, oi.unit_price, oi.line_total
       FROM order_items oi
       JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id = ?`
    )
    .all(order.id) as OrderItem[];

  return { ...order, items };
}

function nextOrderNumber(db: Database.Database, businessId: string): string {
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM orders WHERE business_id = ?')
    .get(businessId) as { cnt: number };
  let seq = 1001 + row.cnt;
  while (
    db
      .prepare('SELECT 1 FROM orders WHERE business_id = ? AND order_number = ?')
      .get(businessId, `ORD-${seq}`)
  ) {
    seq += 1;
  }
  return `ORD-${seq}`;
}

function buildOrderFingerprint(customerId: string, items: Array<{ sku: string; quantity: number }>): string {
  const canonical = items
    .map((i) => `${i.sku.toUpperCase()}:${i.quantity}`)
    .sort()
    .join('|');
  return crypto.createHash('sha256').update(`${customerId}::${canonical}`).digest('hex').slice(0, 24);
}

/**
 * Matches requested product names / SKUs against authoritative catalogue and VERIFIED Business Memory aliases.
 */
function resolveLineItems(
  db: Database.Database,
  businessId: string,
  interpretation: GeminiInterpretation,
  catalogue: Product[]
): {
  matched: Array<{ product: Product; quantity: number; matchedVia: string }>;
  unmatched: string[];
  invalidQuantities: string[];
} {
  const matchedMap = new Map<string, { product: Product; quantity: number; matchedVia: string }>();
  const unmatched: string[] = [];
  const invalidQuantities: string[] = [];

  const count = Math.max(interpretation.skus.length, interpretation.products.length);

  for (let i = 0; i < count; i++) {
    const rawSku = interpretation.skus[i]?.trim() || '';
    const rawName = interpretation.products[i]?.trim() || '';
    const rawQty = interpretation.quantities[i];

    let product: Product | null = null;
    let matchedVia = '';

    if (rawSku) {
      product = getProductBySku(db, businessId, rawSku);
      if (product) matchedVia = `SKU ${product.sku}`;
    }

    if (!product && rawName) {
      const lower = rawName.toLowerCase();
      // 1. Direct catalogue name match
      const direct = catalogue.find(
        (p) =>
          p.active &&
          (p.name.toLowerCase() === lower ||
            p.name.toLowerCase().includes(lower) ||
            lower.includes(p.name.toLowerCase()))
      );
      if (direct) {
        product = direct;
        matchedVia = `Catalogue "${direct.name}"`;
      } else {
        // 2. Verified Business Memory alias match
        const alias = resolveVerifiedProductAlias(db, businessId, rawName);
        if (alias) {
          const aliasProd = getProductBySku(db, businessId, alias.sku);
          if (aliasProd && aliasProd.active) {
            product = aliasProd;
            matchedVia = `Verified Business Memory alias "${alias.memory.subject}" -> ${aliasProd.sku}`;
          }
        }
      }
    }

    if (!product || !product.active) {
      unmatched.push(rawSku || rawName || `Item #${i + 1}`);
      continue;
    }

    if (!Number.isInteger(rawQty) || rawQty <= 0) {
      invalidQuantities.push(`${product.name} (${product.sku})`);
      continue;
    }

    const existing = matchedMap.get(product.id);
    if (existing) {
      existing.quantity += rawQty;
    } else {
      matchedMap.set(product.id, { product, quantity: rawQty, matchedVia });
    }
  }

  return {
    matched: Array.from(matchedMap.values()),
    unmatched,
    invalidQuantities,
  };
}

/**
 * Sends an outbound message strictly through the Central Action Gateway with idempotency,
 * pre-dispatch Emergency Stop cancellation barrier, and honest IN_FLIGHT / UNKNOWN tracking.
 */
export async function sendOutboundViaGateway(
  db: Database.Database,
  params: {
    businessId: string;
    conversationId: string;
    channel: ChannelType;
    provider: string;
    recipient: string;
    content: string;
    idempotencyKey: string;
    correlationId: string;
    actorKind: 'AI_AGENT' | 'HUMAN';
    actorId: string;
    isSimulated: boolean;
    simulateFailure?: boolean;
    simulateUncertain?: boolean;
    /** Optional hook invoked after initial gateway authorization and BEFORE external dispatch commitment (used by concurrency tests). */
    beforeDispatchHook?: () => Promise<void>;
    /** Optional custom adapter override for deterministic concurrency/network tests. */
    adapterOverride?: CommunicationAdapter;
  }
): Promise<{
  outbound: OutboundMessage | null;
  ledgerEntry: ActionLedgerEntry;
  blocked: boolean;
  dispatchedToExternal?: boolean;
}> {
  // Prevent duplicate outbound notifications using idempotency_key
  const existingOut = db
    .prepare('SELECT * FROM outbound_messages WHERE business_id = ? AND idempotency_key = ?')
    .get(params.businessId, params.idempotencyKey) as
    | (Omit<OutboundMessage, 'is_simulated'> & { is_simulated: number })
    | undefined;

  if (existingOut) {
    const noopLedger: ActionLedgerEntry = {
      id: `act_idem_${crypto.randomUUID().slice(0, 8)}`,
      business_id: params.businessId,
      action_type: 'OUTBOUND_MESSAGE_SEND',
      action_status: 'EXECUTED',
      requested_by: `${params.actorKind}:${params.actorId}`,
      target_reference: params.conversationId,
      payload_summary: `Idempotent skip: outbound message already sent for key ${params.idempotencyKey}`,
      authorization_result: 'IDEMPOTENT_DEDUP',
      failure_reason: null,
      correlation_id: params.correlationId,
      created_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    };
    return {
      outbound: { ...existingOut, is_simulated: existingOut.is_simulated === 1 },
      ledgerEntry: noopLedger,
      blocked: false,
      dispatchedToExternal: false,
    };
  }

  const adapter = params.adapterOverride ?? getAdapterByProvider(params.provider, params.channel);

  const gw = await executeThroughGateway(db, {
    businessId: params.businessId,
    actionType: 'OUTBOUND_MESSAGE_SEND',
    actorKind: params.actorKind,
    actorId: params.actorId,
    targetReference: params.conversationId,
    payloadSummary: `Send ${params.isSimulated ? 'SIMULATED ' : ''}${params.channel} message to ${params.recipient}: "${params.content.slice(0, 90)}"`,
    correlationId: params.correlationId,
    execute: async (ctx) => {
      // Optional async pre-dispatch work (e.g., payload formatting or concurrency test barrier)
      if (params.beforeDispatchHook) {
        await params.beforeDispatchHook();
      }

      const outId = `out_${crypto.randomUUID().slice(0, 10)}`;
      const createdAt = new Date().toISOString();

      // COMMITMENT BOUNDARY:
      // Atomically re-checks safety_state + safety_epoch + AbortSignal inside SQLite BEGIN IMMEDIATE.
      // If Emergency Stop intervened before this line, throws PreCommitAbortedError and NEVER calls adapter.sendOutbound!
      // Once this returns, the outbound row exists as IN_FLIGHT (point of no return).
      ctx.commitExternalDispatch(() => {
        db.prepare(`
          INSERT INTO outbound_messages (
            id, business_id, conversation_id, channel, recipient, content,
            status, idempotency_key, provider_message_id, is_simulated, created_at, sent_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'IN_FLIGHT', ?, NULL, ?, ?, NULL)
        `).run(
          outId,
          params.businessId,
          params.conversationId,
          params.channel,
          params.recipient,
          params.content,
          params.idempotencyKey,
          params.isSimulated ? 1 : 0,
          createdAt
        );
      });

      let sendRes: {
        status: 'SENT' | 'SIMULATED' | 'FAILED' | 'UNKNOWN';
        provider_message_id: string | null;
        error?: string;
        outcome_uncertain?: boolean;
      };
      try {
        sendRes = await adapter.sendOutbound({
          recipient: params.recipient,
          content: params.content,
          idempotencyKey: params.idempotencyKey,
          simulateFailure: params.simulateFailure,
          simulateUncertain: params.simulateUncertain,
          signal: ctx.signal,
        });
      } catch (err) {
        // Network/transport error AFTER crossing external dispatch boundary -> outcome is UNKNOWN, NEVER fabricated as CANCELLED
        db.prepare(`UPDATE outbound_messages SET status = 'UNKNOWN' WHERE id = ?`).run(outId);
        const uncertainErr = new Error(err instanceof Error ? err.message : 'External transport error while in flight');
        uncertainErr.name = 'UncertainOutcomeError';
        throw uncertainErr;
      }

      const completedAt = new Date().toISOString();
      const sentAt = sendRes.status === 'SENT' || sendRes.status === 'SIMULATED' ? completedAt : null;

      db.prepare(`
        UPDATE outbound_messages
        SET status = ?, provider_message_id = ?, sent_at = ?
        WHERE id = ?
      `).run(sendRes.status, sendRes.provider_message_id, sentAt, outId);

      // Persist outbound message in conversation history if sent or simulated
      if (sendRes.status === 'SENT' || sendRes.status === 'SIMULATED') {
        db.prepare(`
          INSERT INTO messages (
            id, business_id, conversation_id, provider, external_message_id,
            direction, message_type, content, attachments, processing_status,
            correlation_id, is_simulated, interpretation_json, timestamp
          ) VALUES (?, ?, ?, ?, ?, 'OUTBOUND', 'TEXT', ?, '[]', 'PROCESSED', ?, ?, NULL, ?)
        `).run(
          `msg_${crypto.randomUUID().slice(0, 10)}`,
          params.businessId,
          params.conversationId,
          params.provider,
          sendRes.provider_message_id || `out_ext_${outId}`,
          params.content,
          params.correlationId,
          params.isSimulated ? 1 : 0,
          completedAt
        );

        db.prepare('UPDATE conversations SET last_message_at = ? WHERE business_id = ? AND id = ?').run(
          completedAt,
          params.businessId,
          params.conversationId
        );
      } else if (sendRes.status === 'FAILED') {
        // Only queue an autonomous retry if Emergency Stop is NOT currently active
        const latestSafety = getAuthoritativeSafetyState(db, params.businessId).state;
        if (!latestSafety.emergency_stop) {
          enqueueAction(db, {
            businessId: params.businessId,
            actionType: 'AUTONOMOUS_RETRY',
            kind: 'AUTONOMOUS_RETRY',
            payload: {
              outbound_message_id: outId,
              conversation_id: params.conversationId,
              channel: params.channel,
              error: sendRes.error,
            },
            correlationId: params.correlationId,
          });
        }
        throw new Error(sendRes.error || 'Outbound delivery failed');
      }

      const outbound: OutboundMessage = {
        id: outId,
        business_id: params.businessId,
        conversation_id: params.conversationId,
        channel: params.channel,
        recipient: params.recipient,
        content: params.content,
        status: sendRes.status,
        idempotency_key: params.idempotencyKey,
        provider_message_id: sendRes.provider_message_id,
        is_simulated: params.isSimulated,
        created_at: createdAt,
        sent_at: sentAt,
      };

      return { outbound, outcome_uncertain: sendRes.outcome_uncertain || sendRes.status === 'UNKNOWN' };
    },
  });

  if (!gw.authorized) {
    return {
      outbound: null,
      ledgerEntry: gw.ledgerEntry,
      blocked: true,
      dispatchedToExternal: false,
    };
  }

  return {
    outbound: gw.result?.outbound ?? null,
    ledgerEntry: gw.ledgerEntry,
    blocked: false,
    dispatchedToExternal: gw.dispatchedToExternal,
  };
}

/**
 * THE CORE END-TO-END ORDER PROCESSING ENGINE.
 * Used identically by production webhooks and the Multi-Channel Sandbox.
 */
export async function processInboundMessage(
  db: Database.Database,
  params: {
    businessId: string;
    adapter: CommunicationAdapter;
    rawPayload: Record<string, unknown>;
    simulateOutboundFailure?: boolean;
    simulateOutboundUncertain?: boolean;
    interpreter?: MessageInterpreter;
  }
): Promise<InboundProcessingResult> {
  const stages: PipelineStageResult[] = [];
  const ledgerEntries: ActionLedgerEntry[] = [];
  const outboundMessages: OutboundMessage[] = [];
  const rippleEvents: RippleEvent[] = [];
  let createdOrAffectedOrder: Order | null = null;
  let blockedBySafety = false;

  const pushStage = (stage: string, status: PipelineStageResult['status'], detail: string) => {
    stages.push({ stage, status, detail, timestamp: new Date().toISOString() });
  };

  const business = getBusiness(db, params.businessId);
  const correlationId = `corr_${crypto.randomUUID().slice(0, 10)}`;
  const interpreter = params.interpreter ?? interpretMessageWithGemini;

  // 1. Adapter Normalization
  const normalized = params.adapter.normalizeInbound(
    params.businessId,
    params.rawPayload,
    business.policies,
    correlationId
  );
  const unsupportedAttachments = normalized.attachments.filter((a) => !a.supported);
  pushStage(
    'Message Normalization',
    unsupportedAttachments.length > 0 ? 'WARNING' : 'OK',
    `Normalized ${normalized.channel} message (${normalized.is_simulated ? 'SIMULATED' : 'LIVE'}) from ${normalized.sender}${
      unsupportedAttachments.length > 0
        ? `; ${unsupportedAttachments.length} unsupported attachment(s) preserved as metadata`
        : ''
    }.`
  );

  // 2. Webhook / Message Deduplication
  const duplicateMsg = db
    .prepare(
      `SELECT id, conversation_id FROM messages
       WHERE business_id = ? AND provider = ? AND external_message_id = ?`
    )
    .get(params.businessId, normalized.provider, normalized.external_message_id) as
    | { id: string; conversation_id: string }
    | undefined;

  if (duplicateMsg) {
    pushStage('Deduplication', 'WARNING', `Duplicate external_message_id "${normalized.external_message_id}" skipped.`);
    const safety = getAuthoritativeSafetyState(db, params.businessId).state;
    return {
      correlation_id: correlationId,
      conversation_id: duplicateMsg.conversation_id,
      message_id: duplicateMsg.id,
      customer: null,
      interpretation: null,
      order: null,
      outbound_messages: [],
      ripple_events: [],
      ledger_entries: [],
      stages,
      safety_state: safety,
      blocked_by_safety: false,
    };
  }
  pushStage('Deduplication', 'OK', `Unique message ID ${normalized.external_message_id} verified.`);

  // 3. Customer Identity Resolution
  const resolution = resolveCustomerIdentity(
    db,
    params.businessId,
    normalized.channel,
    normalized.customer_identity,
    typeof params.rawPayload.claimed_name === 'string' ? params.rawPayload.claimed_name : null
  );
  const customer: Customer | null = resolution.customer;
  pushStage(
    'Customer Identity Resolution',
    resolution.status === 'RESOLVED' ? 'OK' : 'WARNING',
    resolution.reason
  );

  // 4. Thread Conversation & Persist Inbound Message (ALWAYS preserved even under Emergency Stop!)
  const now = new Date().toISOString();
  let convRow = db
    .prepare(
      `SELECT id, handling_mode, status FROM conversations
       WHERE business_id = ? AND channel = ? AND external_conversation_id = ?`
    )
    .get(params.businessId, normalized.channel, normalized.external_conversation_id) as
    | { id: string; handling_mode: string; status: string }
    | undefined;

  let conversationId: string;
  if (!convRow) {
    conversationId = `conv_${crypto.randomUUID().slice(0, 10)}`;
    db.prepare(`
      INSERT INTO conversations (
        id, business_id, customer_id, channel, external_conversation_id,
        status, handling_mode, unread_count, associated_order_id, is_simulated, last_message_at
      ) VALUES (?, ?, ?, ?, ?, 'OPEN', 'AI_AUTONOMOUS', 1, NULL, ?, ?)
    `).run(
      conversationId,
      params.businessId,
      customer?.id ?? null,
      normalized.channel,
      normalized.external_conversation_id,
      normalized.is_simulated ? 1 : 0,
      now
    );
    convRow = { id: conversationId, handling_mode: 'AI_AUTONOMOUS', status: 'OPEN' };
  } else {
    conversationId = convRow.id;
    db.prepare(
      `UPDATE conversations
       SET unread_count = unread_count + 1, last_message_at = ?, customer_id = COALESCE(customer_id, ?)
       WHERE business_id = ? AND id = ?`
    ).run(now, customer?.id ?? null, params.businessId, conversationId);
  }

  db.prepare(`
    INSERT INTO messages (
      id, business_id, conversation_id, provider, external_message_id,
      direction, message_type, content, attachments, processing_status,
      correlation_id, is_simulated, interpretation_json, timestamp
    ) VALUES (?, ?, ?, ?, ?, 'INBOUND', ?, ?, ?, 'RECEIVED', ?, ?, NULL, ?)
  `).run(
    normalized.internal_message_id,
    params.businessId,
    conversationId,
    normalized.provider,
    normalized.external_message_id,
    normalized.message_type,
    normalized.content,
    JSON.stringify(normalized.attachments),
    correlationId,
    normalized.is_simulated ? 1 : 0,
    normalized.timestamp
  );
  pushStage('Inbound Persistence', 'OK', `Saved message ${normalized.internal_message_id} in conversation ${conversationId}.`);

  // 5. Respect Human Takeover / Paused Automation
  if (convRow.handling_mode !== 'AI_AUTONOMOUS') {
    pushStage(
      'Automation Control',
      'SKIPPED',
      `Conversation is in ${convRow.handling_mode} mode; inbound message retained for human operator.`
    );
    return {
      correlation_id: correlationId,
      conversation_id: conversationId,
      message_id: normalized.internal_message_id,
      customer,
      interpretation: null,
      order: null,
      outbound_messages: [],
      ripple_events: [],
      ledger_entries: [],
      stages,
      safety_state: getAuthoritativeSafetyState(db, params.businessId).state,
      blocked_by_safety: false,
    };
  }

  // 6. Gemini Structured Communication Intelligence
  const catalogue = listProducts(db, params.businessId);
  const memories = listMemories(db, params.businessId);
  const recentOrderNumbers = customer
    ? (
        db
          .prepare(
            'SELECT order_number FROM orders WHERE business_id = ? AND customer_id = ? ORDER BY created_at DESC LIMIT 5'
          )
          .all(params.businessId, customer.id) as Array<{ order_number: string }>
      ).map((r) => r.order_number)
    : [];

  let interpretation: GeminiInterpretation;
  try {
    interpretation = await interpreter({
      businessName: business.name,
      senderIdentity: normalized.sender,
      resolvedCustomerName: customer?.name ?? null,
      channel: normalized.channel,
      messageContent: normalized.content,
      products: catalogue,
      verifiedMemories: memories,
      recentOrderNumbers,
    });
    db.prepare('UPDATE messages SET interpretation_json = ? WHERE id = ?').run(
      JSON.stringify(interpretation),
      normalized.internal_message_id
    );
    pushStage(
      'Gemini Interpretation',
      interpretation.prompt_injection_detected ? 'BLOCKED' : 'OK',
      `Intent: ${interpretation.intent} (confidence ${(interpretation.confidence * 100).toFixed(0)}%) — ${interpretation.explanation}`
    );
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    db.prepare(`UPDATE messages SET processing_status = 'FAILED' WHERE id = ?`).run(normalized.internal_message_id);
    db.prepare(`UPDATE conversations SET status = 'NEEDS_ATTENTION' WHERE business_id = ? AND id = ?`).run(
      params.businessId,
      conversationId
    );
    pushStage('Gemini Interpretation', 'FAILED', errMsg);
    return {
      correlation_id: correlationId,
      conversation_id: conversationId,
      message_id: normalized.internal_message_id,
      customer,
      interpretation: null,
      order: null,
      outbound_messages: [],
      ripple_events: [],
      ledger_entries: [],
      stages,
      safety_state: getAuthoritativeSafetyState(db, params.businessId).state,
      blocked_by_safety: false,
      error: errMsg,
    };
  }

  // Helper to send outbound reply via Gateway
  const sendReply = async (content: string, suffix: string) => {
    const outRes = await sendOutboundViaGateway(db, {
      businessId: params.businessId,
      conversationId,
      channel: normalized.channel,
      provider: normalized.provider,
      recipient: normalized.sender,
      content,
      idempotencyKey: `${correlationId}_${suffix}`,
      correlationId,
      actorKind: 'AI_AGENT',
      actorId: 'order_desk_engine',
      isSimulated: normalized.is_simulated,
      simulateFailure: params.simulateOutboundFailure,
      simulateUncertain: params.simulateOutboundUncertain,
    });
    ledgerEntries.push(outRes.ledgerEntry);
    if (outRes.blocked) blockedBySafety = true;
    if (outRes.outbound) outboundMessages.push(outRes.outbound);
    return outRes;
  };

  // 7. Prompt Injection / Suspicious Message Protection
  if (interpretation.intent === 'SUSPICIOUS_MESSAGE' || interpretation.prompt_injection_detected) {
    const secLedger: ActionLedgerEntry = {
      id: `act_${crypto.randomUUID().slice(0, 10)}`,
      business_id: params.businessId,
      action_type: 'SAFETY_MODE_CHANGE',
      action_status: 'REJECTED',
      requested_by: `UNTRUSTED_INBOUND:${normalized.sender}`,
      target_reference: normalized.internal_message_id,
      payload_summary: `Blocked suspicious/prompt-injection message: ${(interpretation.suspicious_signals || ['suspicious_intent']).join(', ')}`,
      authorization_result: 'DENIED_PROMPT_INJECTION_GUARD',
      failure_reason: interpretation.explanation,
      correlation_id: correlationId,
      created_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    };
    db.prepare(`
      INSERT INTO action_ledger (
        id, business_id, action_type, action_status, requested_by, target_reference,
        payload_summary, authorization_result, failure_reason, correlation_id, created_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      secLedger.id,
      secLedger.business_id,
      secLedger.action_type,
      secLedger.action_status,
      secLedger.requested_by,
      secLedger.target_reference,
      secLedger.payload_summary,
      secLedger.authorization_result,
      secLedger.failure_reason,
      secLedger.correlation_id,
      secLedger.created_at,
      secLedger.completed_at
    );
    ledgerEntries.push(secLedger);

    db.prepare(`UPDATE messages SET processing_status = 'BLOCKED' WHERE id = ?`).run(normalized.internal_message_id);
    db.prepare(`UPDATE conversations SET status = 'ESCALATED' WHERE business_id = ? AND id = ?`).run(
      params.businessId,
      conversationId
    );
    pushStage(
      'Security Guard',
      'BLOCKED',
      'Prompt injection / unauthorized instruction attempt blocked. No workflow executed, no secrets exposed, conversation escalated.'
    );

    return {
      correlation_id: correlationId,
      conversation_id: conversationId,
      message_id: normalized.internal_message_id,
      customer,
      interpretation,
      order: null,
      outbound_messages: [],
      ripple_events: [],
      ledger_entries: ledgerEntries,
      stages,
      safety_state: getAuthoritativeSafetyState(db, params.businessId).state,
      blocked_by_safety: true,
    };
  }

  // 8. Intent-Specific Deterministic Workflows (ALL consequential actions pass through Action Gateway!)
  if (interpretation.intent === 'NEW_ORDER') {
    // 8a. Ambiguous or unresolved customer identity
    if (resolution.status !== 'RESOLVED' || !customer) {
      db.prepare(`UPDATE conversations SET status = 'NEEDS_ATTENTION' WHERE business_id = ? AND id = ?`).run(
        params.businessId,
        conversationId
      );
      db.prepare(`UPDATE messages SET processing_status = 'NEEDS_ATTENTION' WHERE id = ?`).run(
        normalized.internal_message_id
      );
      pushStage(
        'Customer Validation',
        'WARNING',
        'Customer identity is ambiguous or unverified; refusing to auto-merge or create an unattributed order.'
      );
      const replyText =
        resolution.status === 'AMBIGUOUS'
          ? `Hello! We found multiple accounts matching that name at ${business.name}. Could you confirm your account email address or registered phone number so we can process your order accurately?`
          : `Hello! We received your request at ${business.name}, but we couldn't match your account automatically. Please share your full name and registered email address to verify your customer profile.`;
      await sendReply(replyText, 'clarify_customer');
    } else {
      // 8b. Match products against authoritative catalogue & verified Business Memory aliases
      const resolved = resolveLineItems(db, params.businessId, interpretation, catalogue);
      const hasMissingInfo =
        interpretation.missing_information.length > 0 ||
        resolved.unmatched.length > 0 ||
        resolved.invalidQuantities.length > 0 ||
        resolved.matched.length === 0;

      if (hasMissingInfo) {
        db.prepare(`UPDATE conversations SET status = 'NEEDS_ATTENTION' WHERE business_id = ? AND id = ?`).run(
          params.businessId,
          conversationId
        );
        db.prepare(`UPDATE messages SET processing_status = 'NEEDS_ATTENTION' WHERE id = ?`).run(
          normalized.internal_message_id
        );
        const reasons = [
          ...interpretation.missing_information,
          ...resolved.unmatched.map((u) => `Unknown or inactive product: "${u}"`),
          ...resolved.invalidQuantities.map((q) => `Missing/invalid quantity for ${q}`),
        ];
        pushStage('Order Validation', 'WARNING', `Clarification required: ${reasons.join('; ') || 'No valid products found'}`);
        const replyText = `Hi ${customer.name}, before we create your order we need quick clarification on: ${
          reasons.join('; ') || 'exact product names/SKUs and quantities'
        }. Please confirm and we will proceed right away.`;
        await sendReply(replyText, 'clarify_order');
      } else {
        // 8c. Check duplicate order within policy window
        const fingerprint = buildOrderFingerprint(
          customer.id,
          resolved.matched.map((m) => ({ sku: m.product.sku, quantity: m.quantity }))
        );
        const windowStart = new Date(
          Date.now() - business.policies.duplicate_order_window_minutes * 60 * 1000
        ).toISOString();

        const recentDup = db
          .prepare(
            `SELECT order_number, created_at FROM orders
             WHERE business_id = ? AND idempotency_fingerprint = ? AND status != 'CANCELLED' AND created_at >= ?
             ORDER BY created_at DESC LIMIT 1`
          )
          .get(params.businessId, fingerprint, windowStart) as
          | { order_number: string; created_at: string }
          | undefined;

        if (recentDup) {
          pushStage(
            'Duplicate Order Check',
            'WARNING',
            `Duplicate order prevented: matches recent order ${recentDup.order_number} within ${business.policies.duplicate_order_window_minutes}m window.`
          );
          db.prepare(`UPDATE messages SET processing_status = 'DUPLICATE' WHERE id = ?`).run(
            normalized.internal_message_id
          );
          db.prepare(`UPDATE conversations SET status = 'NEEDS_ATTENTION' WHERE business_id = ? AND id = ?`).run(
            params.businessId,
            conversationId
          );
          await sendReply(
            `Hi ${customer.name}, we noticed this matches your recent order ${recentDup.order_number}. To prevent accidental double billing, we have not created a duplicate order. Reply if you intentionally want a second identical order.`,
            'duplicate_order'
          );
        } else {
          // 8d. Authoritative pricing & Inventory availability validation
          const lineSummary = resolved.matched.map((m) => ({
            product: m.product,
            quantity: m.quantity,
            unitPrice: m.product.price, // Strictly authoritative catalogue price!
            lineTotal: Number((m.product.price * m.quantity).toFixed(2)),
            available: m.product.available_stock,
          }));
          const subtotal = Number(lineSummary.reduce((s, l) => s + l.lineTotal, 0).toFixed(2));
          const shortages = lineSummary.filter((l) => l.available < l.quantity);

          pushStage(
            'Catalogue & Inventory Validation',
            shortages.length > 0 ? 'WARNING' : 'OK',
            shortages.length > 0
              ? `Shortage detected: ${shortages.map((s) => `${s.product.sku} requested ${s.quantity}, available ${Math.max(0, s.available)}`).join('; ')}.`
              : `Validated ${lineSummary.length} item(s) at authoritative catalogue prices (${formatCurrency(subtotal, business.currency)} ${business.currency}); sufficient stock available.`
          );

          if (shortages.length > 0) {
            // Never oversell! Run RIPPLE Scenario A and hold/escalate via Action Gateway
            for (const sh of shortages) {
              const ev = runRippleStockShortage(
                db,
                params.businessId,
                sh.product.id,
                `Inbound order shortage from ${customer.name}: requested ${sh.quantity} × ${sh.product.sku} (only ${Math.max(0, sh.available)} available)`,
                sh.quantity
              );
              if (ev) rippleEvents.push(ev);
            }
            pushStage(
              'RIPPLE Impact Analysis',
              'WARNING',
              `Generated ${rippleEvents.length} RIPPLE stock shortage event(s) with affected orders and customers.`
            );

            // Attempt to create ON_HOLD order through Action Gateway (blocked if Emergency Stop!)
            const holdGw = await executeThroughGateway(db, {
              businessId: params.businessId,
              actionType: 'ORDER_CREATE',
              actorKind: 'AI_AGENT',
              actorId: 'order_desk_engine',
              targetReference: `customer:${customer.id}`,
              payloadSummary: `Create ON_HOLD shortage order for ${customer.name} (${formatCurrency(subtotal, business.currency)}) — no stock reserved`,
              correlationId,
              execute: (ctx) => {
                const ordId = `ord_${crypto.randomUUID().slice(0, 10)}`;
                const ordNum = nextOrderNumber(db, params.businessId);
                const ts = new Date().toISOString();
                return ctx.commitDbMutationAtomic(() => {
                  db.prepare(`
                    INSERT INTO orders (
                      id, business_id, customer_id, order_number, status, subtotal, total, currency,
                      source_channel, requested_delivery_date, tracking_number, receipt_confirmed_at,
                      receipt_confirmation_text, reservation_active, idempotency_fingerprint, notes, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, 'ON_HOLD', ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?, ?, ?, ?)
                  `).run(
                    ordId,
                    params.businessId,
                    customer.id,
                    ordNum,
                    subtotal,
                    subtotal,
                    business.currency,
                    normalized.channel,
                    interpretation.requested_delivery_date,
                    fingerprint,
                    `Insufficient stock: ${shortages.map((s) => `${s.product.sku} short ${s.quantity - Math.max(0, s.available)}`).join(', ')}`,
                    ts,
                    ts
                  );
                  for (const line of lineSummary) {
                    db.prepare(`
                      INSERT INTO order_items (id, order_id, product_id, sku, quantity, unit_price, line_total)
                      VALUES (?, ?, ?, ?, ?, ?, ?)
                    `).run(
                      `oi_${crypto.randomUUID().slice(0, 10)}`,
                      ordId,
                      line.product.id,
                      line.product.sku,
                      line.quantity,
                      line.unitPrice,
                      line.lineTotal
                    );
                  }
                  db.prepare('UPDATE conversations SET associated_order_id = ?, status = \'NEEDS_ATTENTION\' WHERE business_id = ? AND id = ?').run(
                    ordId,
                    params.businessId,
                    conversationId
                  );
                  return getOrderById(db, params.businessId, ordId)!;
                });
              },
            });
            ledgerEntries.push(holdGw.ledgerEntry);

            if (!holdGw.authorized) {
              blockedBySafety = true;
              db.prepare(`UPDATE messages SET processing_status = 'BLOCKED' WHERE id = ?`).run(normalized.internal_message_id);
              pushStage('Action Gateway', 'BLOCKED', holdGw.reason);
            } else {
              createdOrAffectedOrder = holdGw.result ?? null;
              pushStage('Action Gateway', 'WARNING', `Order ${createdOrAffectedOrder?.order_number} placed ON_HOLD (zero overselling).`);
              const shortageLines = shortages
                .map((s) => `${s.product.name} (${s.product.sku}): requested ${s.quantity}, currently available ${Math.max(0, s.available)}`)
                .join('; ');
              const partialOffer = business.policies.allow_partial_fulfillment_offer
                ? ' If you would like partial fulfillment for the currently available quantity, reply to confirm and our team will reserve it immediately.'
                : ' Our operations team has been alerted to review replenishment options.';
              await sendReply(
                `Hi ${customer.name}, we received your request (${createdOrAffectedOrder?.order_number}), however we do not have full stock available right now: ${shortageLines}. We never oversell committed inventory, so your order is currently on hold.${partialOffer}`,
                'shortage_notice'
              );
            }
          } else {
            // 8e. Stock available — check policy approval threshold & submit to Action Gateway
            const exceedsPolicyLimit = subtotal > business.policies.max_autonomous_order_total;
            const requiresApproval = exceedsPolicyLimit || interpretation.requires_human_approval;
            const approvalReason = exceedsPolicyLimit
              ? `Order total ${formatCurrency(subtotal, business.currency)} exceeds autonomous policy limit of ${formatCurrency(business.policies.max_autonomous_order_total, business.currency)}.`
              : 'Flagged by policy/interpretation for human review.';

            const gwOutcome = await executeThroughGateway(db, {
              businessId: params.businessId,
              actionType: 'ORDER_CREATE',
              actorKind: 'AI_AGENT',
              actorId: 'order_desk_engine',
              targetReference: `customer:${customer.id}`,
              payloadSummary: `Create order for ${customer.name}: ${lineSummary.map((l) => `${l.quantity}×${l.product.sku}`).join(', ')} (${formatCurrency(subtotal, business.currency)})`,
              correlationId,
              requiresApprovalByPolicy: requiresApproval,
              approvalReason,
              pendingPayload: {
                customer_id: customer.id,
                channel: normalized.channel,
                items: lineSummary.map((l) => ({
                  product_id: l.product.id,
                  sku: l.product.sku,
                  quantity: l.quantity,
                  unit_price: l.unitPrice,
                })),
                subtotal,
                requested_delivery_date: interpretation.requested_delivery_date,
                conversation_id: conversationId,
              },
              execute: (ctx) => {
                const ordId = `ord_${crypto.randomUUID().slice(0, 10)}`;
                const ordNum = nextOrderNumber(db, params.businessId);
                const ts = new Date().toISOString();

                return ctx.commitDbMutationAtomic(() => {
                  db.prepare(`
                    INSERT INTO orders (
                      id, business_id, customer_id, order_number, status, subtotal, total, currency,
                      source_channel, requested_delivery_date, tracking_number, receipt_confirmed_at,
                      receipt_confirmation_text, reservation_active, idempotency_fingerprint, notes, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, 'CONFIRMED', ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?, ?, ?, ?)
                  `).run(
                    ordId,
                    params.businessId,
                    customer.id,
                    ordNum,
                    subtotal,
                    subtotal,
                    business.currency,
                    normalized.channel,
                    interpretation.requested_delivery_date,
                    fingerprint,
                    `Autonomously validated via ${normalized.channel}`,
                    ts,
                    ts
                  );

                  for (const line of lineSummary) {
                    db.prepare(`
                      INSERT INTO order_items (id, order_id, product_id, sku, quantity, unit_price, line_total)
                      VALUES (?, ?, ?, ?, ?, ?, ?)
                    `).run(
                      `oi_${crypto.randomUUID().slice(0, 10)}`,
                      ordId,
                      line.product.id,
                      line.product.sku,
                      line.quantity,
                      line.unitPrice,
                      line.lineTotal
                    );
                  }

                  const reserveRes = reserveStockForOrderAtomic(
                    db,
                    params.businessId,
                    ordId,
                    lineSummary.map((l) => ({
                      productId: l.product.id,
                      sku: l.product.sku,
                      quantity: l.quantity,
                    })),
                    `Atomic reservation for ${ordNum}`
                  );

                  if (!reserveRes.reserved) {
                    throw new Error(
                      `Concurrent inventory shortage during reservation: ${reserveRes.shortages.map((s) => s.sku).join(', ')}`
                    );
                  }

                  db.prepare('UPDATE conversations SET associated_order_id = ?, unread_count = 0 WHERE business_id = ? AND id = ?').run(
                    ordId,
                    params.businessId,
                    conversationId
                  );

                  return getOrderById(db, params.businessId, ordId)!;
                });
              },
            });

            ledgerEntries.push(gwOutcome.ledgerEntry);

            if (!gwOutcome.authorized) {
              blockedBySafety = gwOutcome.status === 'REJECTED' || gwOutcome.status === 'CANCELLED';
              const nextMsgStatus = blockedBySafety ? 'BLOCKED' : 'NEEDS_ATTENTION';
              db.prepare('UPDATE messages SET processing_status = ? WHERE id = ?').run(
                nextMsgStatus,
                normalized.internal_message_id
              );
              db.prepare(`UPDATE conversations SET status = 'NEEDS_ATTENTION' WHERE business_id = ? AND id = ?`).run(
                params.businessId,
                conversationId
              );
              pushStage('Action Gateway', blockedBySafety ? 'BLOCKED' : 'WARNING', gwOutcome.reason);

              // If RESTRICTED / approval pending (NOT Emergency Stop), atomically verify safety inside BEGIN IMMEDIATE before inserting AWAITING_APPROVAL order
              if (gwOutcome.status === 'AWAITING_APPROVAL') {
                const insertedId = db
                  .transaction(() => {
                    const liveSafety = getAuthoritativeSafetyState(db, params.businessId);
                    if (liveSafety.failClosed || liveSafety.state.emergency_stop) {
                      return null;
                    }
                    const ordId = `ord_${crypto.randomUUID().slice(0, 10)}`;
                    const ordNum = nextOrderNumber(db, params.businessId);
                    const ts = new Date().toISOString();
                    db.prepare(`
                      INSERT INTO orders (
                        id, business_id, customer_id, order_number, status, subtotal, total, currency,
                        source_channel, requested_delivery_date, tracking_number, receipt_confirmed_at,
                        receipt_confirmation_text, reservation_active, idempotency_fingerprint, notes, created_at, updated_at
                      ) VALUES (?, ?, ?, ?, 'AWAITING_APPROVAL', ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?, ?, ?, ?)
                    `).run(
                      ordId,
                      params.businessId,
                      customer.id,
                      ordNum,
                      subtotal,
                      subtotal,
                      business.currency,
                      normalized.channel,
                      interpretation.requested_delivery_date,
                      fingerprint,
                      gwOutcome.reason,
                      ts,
                      ts
                    );
                    for (const line of lineSummary) {
                      db.prepare(`
                        INSERT INTO order_items (id, order_id, product_id, sku, quantity, unit_price, line_total)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                      `).run(
                        `oi_${crypto.randomUUID().slice(0, 10)}`,
                        ordId,
                        line.product.id,
                        line.product.sku,
                        line.quantity,
                        line.unitPrice,
                        line.lineTotal
                      );
                    }
                    db.prepare('UPDATE conversations SET associated_order_id = ? WHERE business_id = ? AND id = ?').run(
                      ordId,
                      params.businessId,
                      conversationId
                    );
                    return ordId;
                  })
                  .immediate();

                if (insertedId) {
                  createdOrAffectedOrder = getOrderById(db, params.businessId, insertedId);
                }
              }
              // CRITICAL: In EMERGENCY_STOP, do NOT send any outbound message and do NOT mutate orders/inventory!
            } else if (gwOutcome.result) {
              createdOrAffectedOrder = gwOutcome.result;
              pushStage(
                'Action Gateway & Execution',
                'OK',
                `Authorized and created ${createdOrAffectedOrder.order_number} (${formatCurrency(createdOrAffectedOrder.total, createdOrAffectedOrder.currency)}); reserved stock atomically.`
              );

              // Record separate INVENTORY_RESERVE ledger audit line for full traceability
              const invLedgerId = `act_${crypto.randomUUID().slice(0, 10)}`;
              const ts = new Date().toISOString();
              const invLedger: ActionLedgerEntry = {
                id: invLedgerId,
                business_id: params.businessId,
                action_type: 'INVENTORY_RESERVE',
                action_status: 'EXECUTED',
                requested_by: 'AI_AGENT:order_desk_engine',
                target_reference: createdOrAffectedOrder.order_number,
                payload_summary: `Reserved ${lineSummary.map((l) => `${l.quantity}×${l.product.sku}`).join(', ')}`,
                authorization_result: 'AUTHORIZED_NORMAL_POLICY',
                failure_reason: null,
                correlation_id: correlationId,
                created_at: ts,
                completed_at: ts,
              };
              db.prepare(`
                INSERT INTO action_ledger (
                  id, business_id, action_type, action_status, requested_by, target_reference,
                  payload_summary, authorization_result, failure_reason, correlation_id, created_at, completed_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `).run(
                invLedger.id,
                invLedger.business_id,
                invLedger.action_type,
                invLedger.action_status,
                invLedger.requested_by,
                invLedger.target_reference,
                invLedger.payload_summary,
                invLedger.authorization_result,
                invLedger.failure_reason,
                invLedger.correlation_id,
                invLedger.created_at,
                invLedger.completed_at
              );
              ledgerEntries.push(invLedger);

              // Check if any reserved product dropped at/below reorder threshold -> trigger RIPPLE
              for (const line of lineSummary) {
                const ev = runRippleStockShortage(
                  db,
                  params.businessId,
                  line.product.id,
                  `Order ${createdOrAffectedOrder.order_number} reservation reduced ${line.product.sku} stock`
                );
                if (ev) rippleEvents.push(ev);
              }
              if (rippleEvents.length > 0) {
                pushStage(
                  'RIPPLE Impact Analysis',
                  'WARNING',
                  `Triggered ${rippleEvents.length} low-stock downstream impact alert(s).`
                );
              }

              // Outbound Customer Confirmation + Thank-You (without inventing unverified delivery promises)
              const itemsText = lineSummary
                .map((l) => `${l.quantity} × ${l.product.name} (${l.product.sku}) @ ${formatCurrency(l.unitPrice, business.currency)}`)
                .join(', ');
              const deliveryNote = interpretation.requested_delivery_date
                ? ` Requested delivery date (${interpretation.requested_delivery_date}) has been noted and will be confirmed upon dispatch.`
                : '';
              const thankYou = business.policies.auto_send_thank_you
                ? ` Thank you for ordering with ${business.name}!`
                : '';

              const outRes = await sendReply(
                `Order ${createdOrAffectedOrder.order_number} confirmed: ${itemsText}. Total: ${formatCurrency(createdOrAffectedOrder.total, business.currency)} ${business.currency}.${deliveryNote}${thankYou}`,
                'order_confirmation'
              );
              pushStage(
                'Outbound Notification',
                outRes.blocked ? 'BLOCKED' : outRes.outbound ? 'OK' : 'FAILED',
                outRes.blocked
                  ? 'Outbound confirmation blocked by Action Gateway.'
                  : outRes.outbound
                  ? `Confirmation recorded (${outRes.outbound.status}).`
                  : 'Outbound confirmation failed; retry queued.'
              );
              db.prepare(`UPDATE messages SET processing_status = 'PROCESSED' WHERE id = ?`).run(
                normalized.internal_message_id
              );
            }
          }
        }
      }
    }
  } else if (interpretation.intent === 'ORDER_CANCELLATION') {
    const targetOrder = findCustomerTargetOrder(db, params.businessId, customer?.id ?? null, interpretation.order_reference);
    if (!targetOrder) {
      pushStage('Order Lookup', 'WARNING', 'Could not identify an open order to cancel.');
      await sendReply(
        `Please reply with the exact order number (for example ORD-1001) you would like to cancel.`,
        'cancel_clarify'
      );
    } else {
      const cancelRes = await cancelOrderThroughGateway(db, {
        businessId: params.businessId,
        orderId: targetOrder.id,
        actorKind: 'AI_AGENT',
        actorId: 'order_desk_engine',
        reason: `Customer requested cancellation via ${normalized.channel}`,
        correlationId,
      });
      ledgerEntries.push(cancelRes.ledgerEntry);
      rippleEvents.push(...cancelRes.rippleEvents);
      if (!cancelRes.authorized) {
        blockedBySafety = cancelRes.status === 'REJECTED';
        pushStage('Action Gateway', blockedBySafety ? 'BLOCKED' : 'WARNING', cancelRes.reason);
      } else {
        createdOrAffectedOrder = cancelRes.order;
        pushStage(
          'Cancellation & RIPPLE',
          'OK',
          `Cancelled ${targetOrder.order_number}, released stock once, and ran RIPPLE (${cancelRes.rippleEvents.length} event(s)).`
        );
        await sendReply(
          `Your order ${targetOrder.order_number} has been cancelled and reserved inventory has been released. Let us know if you need anything else from ${business.name}.`,
          'cancel_confirm'
        );
      }
    }
  } else if (interpretation.intent === 'ORDER_MODIFICATION') {
    const targetOrder = findCustomerTargetOrder(db, params.businessId, customer?.id ?? null, interpretation.order_reference);
    const resolved = resolveLineItems(db, params.businessId, interpretation, catalogue);
    if (!targetOrder || resolved.matched.length === 0) {
      pushStage('Modification Validation', 'WARNING', 'Need specific order number and valid updated item quantities.');
      await sendReply(
        `To modify your order, please confirm the order number and exact updated product quantities.`,
        'modify_clarify'
      );
    } else {
      const modRes = await modifyOrderThroughGateway(db, {
        businessId: params.businessId,
        orderId: targetOrder.id,
        newItems: resolved.matched.map((m) => ({
          productId: m.product.id,
          sku: m.product.sku,
          quantity: m.quantity,
        })),
        actorKind: 'AI_AGENT',
        actorId: 'order_desk_engine',
        reason: interpretation.requested_modifications || `Customer modification via ${normalized.channel}`,
        correlationId,
      });
      ledgerEntries.push(modRes.ledgerEntry);
      if (modRes.rippleEvent) rippleEvents.push(modRes.rippleEvent);
      if (!modRes.authorized) {
        blockedBySafety = modRes.status === 'REJECTED';
        pushStage('Action Gateway', blockedBySafety ? 'BLOCKED' : 'WARNING', modRes.reason);
      } else if (modRes.order) {
        createdOrAffectedOrder = modRes.order;
        pushStage('Order Modification & RIPPLE', 'OK', `Updated ${modRes.order.order_number} to ${formatCurrency(modRes.order.total, business.currency)}.`);
        await sendReply(
          `Order ${modRes.order.order_number} has been updated: ${modRes.order.items
            ?.map((i) => `${i.quantity} × ${i.product_name} (${i.sku})`)
            .join(', ')}. Updated total: ${formatCurrency(modRes.order.total, business.currency)} ${business.currency}.`,
          'modify_confirm'
        );
      } else {
        pushStage('Order Modification', 'WARNING', modRes.reason);
        await sendReply(`We could not complete the modification for ${targetOrder.order_number}: ${modRes.reason}`, 'modify_failed');
      }
    }
  } else if (
    interpretation.intent === 'RECEIPT_CONFIRMATION' ||
    interpretation.intent === 'DELIVERY_ACKNOWLEDGEMENT'
  ) {
    const targetOrder = findCustomerTargetOrder(
      db,
      params.businessId,
      customer?.id ?? null,
      interpretation.order_reference,
      ['DISPATCHED', 'DELIVERED', 'CONFIRMED', 'PROCESSING']
    );
    if (!targetOrder) {
      pushStage('Receipt Lookup', 'WARNING', 'No dispatched/active order found to associate receipt confirmation.');
    } else {
      const gw = await executeThroughGateway(db, {
        businessId: params.businessId,
        actionType: 'RECEIPT_CONFIRM',
        actorKind: 'AI_AGENT',
        actorId: 'order_desk_engine',
        targetReference: targetOrder.order_number,
        payloadSummary: `Record customer receipt confirmation for ${targetOrder.order_number}`,
        correlationId,
        execute: (ctx) =>
          ctx.commitDbMutationAtomic(() => {
            const ts = new Date().toISOString();
            db.prepare(
              `UPDATE orders
               SET status = 'CUSTOMER_RECEIPT_CONFIRMED',
                   receipt_confirmed_at = ?,
                   receipt_confirmation_text = ?,
                   updated_at = ?
               WHERE business_id = ? AND id = ?`
            ).run(ts, normalized.content, ts, params.businessId, targetOrder.id);
            db.prepare(`UPDATE conversations SET status = 'RESOLVED', associated_order_id = ? WHERE business_id = ? AND id = ?`).run(
              targetOrder.id,
              params.businessId,
              conversationId
            );
            return getOrderById(db, params.businessId, targetOrder.id)!;
          }),
      });
      ledgerEntries.push(gw.ledgerEntry);
      if (!gw.authorized) {
        blockedBySafety = gw.status === 'REJECTED';
        pushStage('Action Gateway', blockedBySafety ? 'BLOCKED' : 'WARNING', gw.reason);
      } else {
        createdOrAffectedOrder = gw.result ?? null;
        pushStage('Receipt Confirmation', 'OK', `Recorded verified customer receipt on ${targetOrder.order_number}.`);
        await sendReply(
          `Thank you for confirming receipt of order ${targetOrder.order_number}. We have recorded your confirmation in our system.`,
          'receipt_ack'
        );
      }
    }
  } else if (
    interpretation.intent === 'DAMAGED_ITEM_COMPLAINT' ||
    interpretation.intent === 'MISSING_ITEM_COMPLAINT' ||
    interpretation.intent === 'RETURN_REQUEST' ||
    interpretation.intent === 'EXCHANGE_REQUEST' ||
    interpretation.intent === 'REFUND_REQUEST'
  ) {
    // Escalate according to business policies; NEVER promise an unauthorized refund or replacement!
    db.prepare(`UPDATE conversations SET status = 'ESCALATED' WHERE business_id = ? AND id = ?`).run(
      params.businessId,
      conversationId
    );
    db.prepare(`UPDATE messages SET processing_status = 'NEEDS_ATTENTION' WHERE id = ?`).run(
      normalized.internal_message_id
    );

    const escGw = await executeThroughGateway(db, {
      businessId: params.businessId,
      actionType: 'ORDER_MODIFY',
      actorKind: 'AI_AGENT',
      actorId: 'order_desk_engine',
      targetReference: interpretation.order_reference || conversationId,
      payloadSummary: `Escalate ${interpretation.intent} from ${customer?.name ?? normalized.sender} for human review`,
      correlationId,
      requiresApprovalByPolicy: true,
      approvalReason: 'Complaints, returns, exchanges, and refunds require human operations approval; autonomous refund/replacement promises are prohibited.',
      execute: () => ({ escalated: true }),
    });
    ledgerEntries.push(escGw.ledgerEntry);
    pushStage(
      'Complaint Escalation',
      'WARNING',
      `Escalated ${interpretation.intent} to human operator. No unauthorized refund or replacement promised.`
    );

    if (!escGw.safetyState.emergency_stop) {
      await sendReply(
        `We are sorry to hear about this issue${
          interpretation.order_reference ? ` with ${interpretation.order_reference}` : ''
        }. I have escalated your case immediately to our operations team for review. A team member will follow up with you directly on next steps.`,
        'complaint_ack'
      );
    } else {
      blockedBySafety = true;
    }
  } else if (interpretation.intent === 'SUPPLIER_UPDATE') {
    // Trigger RIPPLE Scenario B on matching supplier delivery
    const deliveries = db
      .prepare(
        `SELECT sd.id, p.sku, p.name FROM supplier_deliveries sd
         JOIN products p ON p.id = sd.product_id
         WHERE sd.business_id = ? AND sd.status IN ('SCHEDULED', 'DELAYED')
         ORDER BY sd.expected_delivery_date ASC`
      )
      .all(params.businessId) as Array<{ id: string; sku: string; name: string }>;

    const matchedDeliv =
      deliveries.find(
        (d) =>
          interpretation.skus.some((s) => s.toUpperCase() === d.sku.toUpperCase()) ||
          normalized.content.toUpperCase().includes(d.sku.toUpperCase()) ||
          normalized.content.toLowerCase().includes(d.name.toLowerCase())
      ) ?? deliveries[0];

    if (matchedDeliv) {
      const ev = runRippleSupplierDelay(db, params.businessId, matchedDeliv.id, normalized.content);
      if (ev) rippleEvents.push(ev);
      pushStage(
        'RIPPLE Supplier Delay',
        'WARNING',
        `Analyzed downstream impact of delayed supplier delivery ${matchedDeliv.id} (${matchedDeliv.sku}); no delivery date fabricated.`
      );
      db.prepare(`UPDATE conversations SET status = 'NEEDS_ATTENTION' WHERE business_id = ? AND id = ?`).run(
        params.businessId,
        conversationId
      );
    } else {
      pushStage('Supplier Update', 'WARNING', 'No active supplier delivery matched this update.');
    }
  } else if (
    interpretation.intent === 'PRODUCT_ENQUIRY' ||
    interpretation.intent === 'PRICE_ENQUIRY' ||
    interpretation.intent === 'STOCK_ENQUIRY'
  ) {
    const matchedProducts = catalogue.filter(
      (p) =>
        p.active &&
        (interpretation.skus.some((s) => s.toUpperCase() === p.sku.toUpperCase()) ||
          interpretation.products.some(
            (name) => p.name.toLowerCase().includes(name.toLowerCase()) || name.toLowerCase().includes(p.name.toLowerCase())
          ))
    );
    const listToShow = matchedProducts.length > 0 ? matchedProducts : catalogue.filter((p) => p.active);
    const infoLines = listToShow
      .map((p) => `${p.name} (${p.sku}): ${formatCurrency(p.price, p.currency)} ${p.currency}, ${Math.max(0, p.available_stock)} available`)
      .join(' | ');
    pushStage('Catalogue Lookup', 'OK', `Prepared authoritative catalogue/stock reply for ${listToShow.length} product(s).`);
    await sendReply(`Here is our current catalogue information at ${business.name}: ${infoLines}.`, 'enquiry_reply');
  } else if (
    interpretation.intent === 'ORDER_STATUS_ENQUIRY' ||
    interpretation.intent === 'SHIPMENT_ENQUIRY'
  ) {
    const targetOrder = findCustomerTargetOrder(db, params.businessId, customer?.id ?? null, interpretation.order_reference);
    if (!targetOrder) {
      await sendReply(
        `We couldn't locate an order matching your inquiry. Please share your order number (e.g., ORD-1004) and we will check immediately.`,
        'status_clarify'
      );
    } else {
      createdOrAffectedOrder = targetOrder;
      const trackingInfo = targetOrder.tracking_number
        ? ` Verified tracking number: ${targetOrder.tracking_number}.`
        : ' Dispatch tracking has not been issued yet.';
      await sendReply(
        `Order ${targetOrder.order_number} is currently ${targetOrder.status.replace(/_/g, ' ')} (Total: ${formatCurrency(targetOrder.total, targetOrder.currency)} ${targetOrder.currency}).${trackingInfo}`,
        'status_reply'
      );
    }
    pushStage('Order Status Lookup', 'OK', `Responded using authoritative order/dispatch state.`);
  } else {
    // GENERAL_CONVERSATION
    pushStage('General Conversation', 'OK', 'Sending standard operational assistance response through Action Gateway.');
    await sendReply(
      `Hello${customer ? ` ${customer.name}` : ''}! This is ${business.name} Order Operations. You can send product orders, order modifications, stock/price questions, or shipment inquiries here.`,
      'general_reply'
    );
  }

  // Final status update if still RECEIVED
  db.prepare(`UPDATE messages SET processing_status = 'PROCESSED' WHERE id = ? AND processing_status = 'RECEIVED'`).run(
    normalized.internal_message_id
  );

  return {
    correlation_id: correlationId,
    conversation_id: conversationId,
    message_id: normalized.internal_message_id,
    customer,
    interpretation,
    order: createdOrAffectedOrder,
    outbound_messages: outboundMessages,
    ripple_events: rippleEvents,
    ledger_entries: ledgerEntries,
    stages,
    safety_state: getAuthoritativeSafetyState(db, params.businessId).state,
    blocked_by_safety: blockedBySafety,
  };
}

function findCustomerTargetOrder(
  db: Database.Database,
  businessId: string,
  customerId: string | null,
  orderRef: string | null,
  preferredStatuses?: OrderStatus[]
): Order | null {
  if (orderRef && orderRef.trim()) {
    const byRef = db
      .prepare(
        `SELECT id FROM orders WHERE business_id = ? AND UPPER(order_number) = UPPER(?)`
      )
      .get(businessId, orderRef.trim()) as { id: string } | undefined;
    if (byRef) return getOrderById(db, businessId, byRef.id);
  }
  if (!customerId) return null;

  if (preferredStatuses && preferredStatuses.length > 0) {
    const ph = preferredStatuses.map(() => '?').join(',');
    const row = db
      .prepare(
        `SELECT id FROM orders
         WHERE business_id = ? AND customer_id = ? AND status IN (${ph})
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(businessId, customerId, ...preferredStatuses) as { id: string } | undefined;
    if (row) return getOrderById(db, businessId, row.id);
  }

  const latest = db
    .prepare(
      `SELECT id FROM orders
       WHERE business_id = ? AND customer_id = ? AND status NOT IN ('CANCELLED', 'FAILED')
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(businessId, customerId) as { id: string } | undefined;

  return latest ? getOrderById(db, businessId, latest.id) : null;
}

export async function cancelOrderThroughGateway(
  db: Database.Database,
  params: {
    businessId: string;
    orderId: string;
    actorKind: 'AI_AGENT' | 'HUMAN';
    actorId: string;
    reason: string;
    correlationId?: string;
  }
): Promise<{
  authorized: boolean;
  status: string;
  reason: string;
  order: Order | null;
  rippleEvents: RippleEvent[];
  ledgerEntry: ActionLedgerEntry;
}> {
  const existing = getOrderById(db, params.businessId, params.orderId);
  if (!existing) {
    throw new Error(`Order ${params.orderId} not found`);
  }
  if (existing.status === 'CANCELLED') {
    throw new Error(`Order ${existing.order_number} is already cancelled`);
  }

  const correlationId = params.correlationId ?? `corr_cancel_${crypto.randomUUID().slice(0, 8)}`;
  const rippleEvents: RippleEvent[] = [];

  const gw = await executeThroughGateway(db, {
    businessId: params.businessId,
    actionType: 'ORDER_CANCEL',
    actorKind: params.actorKind,
    actorId: params.actorId,
    targetReference: existing.order_number,
    payloadSummary: `Cancel order ${existing.order_number} and release reserved stock. Reason: ${params.reason}`,
    correlationId,
    execute: (ctx) => {
      const releaseRes = ctx.commitDbMutationAtomic(() => {
        const rel = releaseStockForOrderAtomic(
          db,
          params.businessId,
          existing.id,
          `Cancellation release for ${existing.order_number}: ${params.reason}`
        );
        const now = new Date().toISOString();
        db.prepare(
          `UPDATE orders SET status = 'CANCELLED', notes = ?, updated_at = ? WHERE business_id = ? AND id = ?`
        ).run(`Cancelled: ${params.reason}`, now, params.businessId, existing.id);
        return rel;
      });

      if (releaseRes.released && releaseRes.releasedItems.length > 0) {
        const events = runRippleCancellationRelease(
          db,
          params.businessId,
          existing.order_number,
          releaseRes.releasedItems
        );
        rippleEvents.push(...events);
      }

      return getOrderById(db, params.businessId, existing.id)!;
    },
  });

  return {
    authorized: gw.authorized,
    status: gw.status,
    reason: gw.reason,
    order: gw.result ?? null,
    rippleEvents,
    ledgerEntry: gw.ledgerEntry,
  };
}

export async function modifyOrderThroughGateway(
  db: Database.Database,
  params: {
    businessId: string;
    orderId: string;
    newItems: Array<{ productId: string; sku: string; quantity: number }>;
    actorKind: 'AI_AGENT' | 'HUMAN';
    actorId: string;
    reason: string;
    correlationId?: string;
  }
): Promise<{
  authorized: boolean;
  status: string;
  reason: string;
  order: Order | null;
  rippleEvent: RippleEvent | null;
  ledgerEntry: ActionLedgerEntry;
}> {
  const existing = getOrderById(db, params.businessId, params.orderId);
  if (!existing) {
    throw new Error(`Order ${params.orderId} not found`);
  }
  if (['CANCELLED', 'DISPATCHED', 'DELIVERED', 'CUSTOMER_RECEIPT_CONFIRMED'].includes(existing.status)) {
    throw new Error(`Order ${existing.order_number} in status ${existing.status} cannot be modified.`);
  }

  const correlationId = params.correlationId ?? `corr_mod_${crypto.randomUUID().slice(0, 8)}`;
  const business = getBusiness(db, params.businessId);
  let rippleEvent: RippleEvent | null = null;

  // Compute authoritative new total first
  const hydratedItems = params.newItems.map((ni) => {
    const prod = getProductBySku(db, params.businessId, ni.sku);
    if (!prod || !prod.active) throw new Error(`Product ${ni.sku} not found or inactive`);
    if (!Number.isInteger(ni.quantity) || ni.quantity <= 0) throw new Error(`Invalid quantity for ${ni.sku}`);
    return {
      product: prod,
      quantity: ni.quantity,
      unitPrice: prod.price,
      lineTotal: Number((prod.price * ni.quantity).toFixed(2)),
    };
  });
  const newSubtotal = Number(hydratedItems.reduce((s, i) => s + i.lineTotal, 0).toFixed(2));
  const requiresApproval = newSubtotal > business.policies.max_autonomous_order_total && params.actorKind !== 'HUMAN';

  const gw = await executeThroughGateway(db, {
    businessId: params.businessId,
    actionType: 'ORDER_MODIFY',
    actorKind: params.actorKind,
    actorId: params.actorId,
    targetReference: existing.order_number,
    payloadSummary: `Modify ${existing.order_number} items to ${hydratedItems.map((i) => `${i.quantity}×${i.product.sku}`).join(', ')} (${formatCurrency(newSubtotal, business.currency)})`,
    correlationId,
    requiresApprovalByPolicy: requiresApproval,
    approvalReason: `Modified total ${formatCurrency(newSubtotal, business.currency)} exceeds autonomous policy limit.`,
    execute: (ctx) => {
      ctx.commitDbMutationAtomic(() => {
        // Release existing reservation if active so net availability is accurate
        releaseStockForOrderAtomic(db, params.businessId, existing.id, `Releasing prior reservation for ${existing.order_number} modification`);

        // Replace order items
        db.prepare('DELETE FROM order_items WHERE order_id = ?').run(existing.id);
        for (const it of hydratedItems) {
          db.prepare(`
            INSERT INTO order_items (id, order_id, product_id, sku, quantity, unit_price, line_total)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(
            `oi_${crypto.randomUUID().slice(0, 10)}`,
            existing.id,
            it.product.id,
            it.product.sku,
            it.quantity,
            it.unitPrice,
            it.lineTotal
          );
        }

        // Re-reserve atomically (throws and rolls back entire tx if insufficient stock!)
        const reserveRes = reserveStockForOrderAtomic(
          db,
          params.businessId,
          existing.id,
          hydratedItems.map((i) => ({ productId: i.product.id, sku: i.product.sku, quantity: i.quantity })),
          `Updated atomic reservation for modified ${existing.order_number}`
        );

        if (!reserveRes.reserved) {
          throw new Error(
            `Insufficient stock for modification: ${reserveRes.shortages
              .map((s) => `${s.sku} (requested ${s.requested}, available ${s.available})`)
              .join(', ')}`
          );
        }

        const now = new Date().toISOString();
        db.prepare(
          `UPDATE orders SET subtotal = ?, total = ?, notes = ?, updated_at = ? WHERE business_id = ? AND id = ?`
        ).run(newSubtotal, newSubtotal, `Modified: ${params.reason}`, now, params.businessId, existing.id);
      });

      rippleEvent = runRippleOrderModification(
        db,
        params.businessId,
        existing.id,
        existing.order_number,
        hydratedItems.map((i) => i.product.id),
        `${hydratedItems.map((i) => `${i.quantity}×${i.product.sku}`).join(', ')} (${formatCurrency(newSubtotal, business.currency)})`
      );

      return getOrderById(db, params.businessId, existing.id)!;
    },
  });

  return {
    authorized: gw.authorized,
    status: gw.status,
    reason: gw.reason,
    order: gw.result ?? null,
    rippleEvent,
    ledgerEntry: gw.ledgerEntry,
  };
}

export async function dispatchOrderThroughGateway(
  db: Database.Database,
  params: {
    businessId: string;
    orderId: string;
    trackingNumber: string;
    actorId: string;
  }
): Promise<{ order: Order; ledgerEntry: ActionLedgerEntry }> {
  const existing = getOrderById(db, params.businessId, params.orderId);
  if (!existing) throw new Error('Order not found');
  if (!params.trackingNumber.trim()) throw new Error('Verified tracking number is required to dispatch.');

  const correlationId = `corr_disp_${crypto.randomUUID().slice(0, 8)}`;

  const gw = await executeThroughGateway(db, {
    businessId: params.businessId,
    actionType: 'DISPATCH_SCHEDULE',
    actorKind: 'HUMAN',
    actorId: params.actorId,
    targetReference: existing.order_number,
    payloadSummary: `Dispatch ${existing.order_number} with verified tracking ${params.trackingNumber.trim()}`,
    correlationId,
    execute: (ctx) =>
      ctx.commitDbMutationAtomic(() => {
        const now = new Date().toISOString();
        db.prepare(
          `UPDATE orders SET status = 'DISPATCHED', tracking_number = ?, updated_at = ? WHERE business_id = ? AND id = ?`
        ).run(params.trackingNumber.trim(), now, params.businessId, existing.id);
        return getOrderById(db, params.businessId, existing.id)!;
      }),
  });

  if (!gw.result) {
    throw new Error(gw.reason);
  }

  // Send shipment notification ONLY after actual dispatch event!
  const conv = db
    .prepare('SELECT id, channel, external_conversation_id, is_simulated FROM conversations WHERE business_id = ? AND associated_order_id = ? LIMIT 1')
    .get(params.businessId, existing.id) as
    | { id: string; channel: ChannelType; external_conversation_id: string; is_simulated: number }
    | undefined;

  if (conv) {
    await sendOutboundViaGateway(db, {
      businessId: params.businessId,
      conversationId: conv.id,
      channel: conv.channel,
      provider: conv.is_simulated ? `sandbox_${conv.channel.toLowerCase()}` : conv.channel.toLowerCase(),
      recipient: existing.customer_name || conv.external_conversation_id,
      content: `Order ${existing.order_number} has been dispatched! Verified tracking number: ${params.trackingNumber.trim()}.`,
      idempotencyKey: `dispatch_${existing.id}_${params.trackingNumber.trim()}`,
      correlationId,
      actorKind: 'HUMAN',
      actorId: params.actorId,
      isSimulated: conv.is_simulated === 1,
    });
  }

  return { order: gw.result, ledgerEntry: gw.ledgerEntry };
}

export async function approveOrderThroughGateway(
  db: Database.Database,
  params: {
    businessId: string;
    orderId: string;
    actorId: string;
  }
): Promise<{ order: Order; ledgerEntry: ActionLedgerEntry }> {
  const existing = getOrderById(db, params.businessId, params.orderId);
  if (!existing) throw new Error('Order not found');

  const correlationId = `corr_appr_${crypto.randomUUID().slice(0, 8)}`;

  const gw = await executeThroughGateway(db, {
    businessId: params.businessId,
    actionType: 'ORDER_CREATE',
    actorKind: 'HUMAN',
    actorId: params.actorId,
    targetReference: existing.order_number,
    payloadSummary: `Human operator approved ${existing.order_number} (${formatCurrency(existing.total, existing.currency)})`,
    correlationId,
    execute: (ctx) =>
      ctx.commitDbMutationAtomic(() => {
        const res = reserveStockForOrderAtomic(
          db,
          params.businessId,
          existing.id,
          (existing.items ?? []).map((i) => ({ productId: i.product_id, sku: i.sku, quantity: i.quantity })),
          `Reservation upon human approval of ${existing.order_number}`
        );
        if (!res.reserved && !res.alreadyReserved) {
          throw new Error(
            `Cannot approve — insufficient stock for ${res.shortages.map((s) => `${s.sku} (need ${s.requested}, avail ${s.available})`).join(', ')}`
          );
        }
        const now = new Date().toISOString();
        db.prepare(`UPDATE orders SET status = 'CONFIRMED', updated_at = ? WHERE business_id = ? AND id = ?`).run(
          now,
          params.businessId,
          existing.id
        );
        return getOrderById(db, params.businessId, existing.id)!;
      }),
  });

  if (!gw.result) throw new Error(gw.reason);
  return { order: gw.result, ledgerEntry: gw.ledgerEntry };
}
