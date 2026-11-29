export type ExecutionMode = 'NORMAL' | 'RESTRICTED' | 'EMERGENCY_STOP';

export type UserRole = 'OWNER' | 'ADMIN' | 'OPERATOR' | 'VIEWER';

export type ChannelType =
  | 'GMAIL'
  | 'SMS'
  | 'WEBHOOK';

export type OrderStatus =
  | 'DRAFT'
  | 'AWAITING_CLARIFICATION'
  | 'AWAITING_APPROVAL'
  | 'CONFIRMED'
  | 'PARTIALLY_FULFILLED'
  | 'PROCESSING'
  | 'DISPATCHED'
  | 'DELIVERED'
  | 'CUSTOMER_RECEIPT_CONFIRMED'
  | 'CANCELLED'
  | 'ON_HOLD'
  | 'FAILED';

export type ActionType =
  | 'ORDER_CREATE'
  | 'ORDER_MODIFY'
  | 'ORDER_CANCEL'
  | 'INVENTORY_RESERVE'
  | 'INVENTORY_RELEASE'
  | 'STOCK_ADJUST'
  | 'INVOICE_CREATE'
  | 'OUTBOUND_MESSAGE_SEND'
  | 'DISPATCH_SCHEDULE'
  | 'SCHEDULED_TASK'
  | 'AUTONOMOUS_RETRY'
  | 'SAFETY_MODE_CHANGE'
  | 'RECEIPT_CONFIRM';

export type ActionStatus =
  | 'PROPOSED'
  | 'AUTHORIZED'
  | 'REJECTED'
  | 'AWAITING_APPROVAL'
  | 'EXECUTED'
  | 'CANCELLED'
  | 'FAILED'
  | 'UNKNOWN';

export type MemoryType =
  | 'CUSTOMER_PREFERENCE'
  | 'PRODUCT_ALIAS'
  | 'ORDERING_PATTERN'
  | 'APPROVED_POLICY'
  | 'HISTORICAL_EXCEPTION'
  | 'COMMON_REQUEST'
  | 'SUPPLIER_RELIABILITY';

export type MemoryVerificationStatus =
  | 'VERIFIED_FACT'
  | 'OBSERVED_PATTERN'
  | 'MODEL_INFERENCE'
  | 'UNVERIFIED_SUGGESTION';

export type ConversationStatus =
  | 'OPEN'
  | 'NEEDS_ATTENTION'
  | 'ESCALATED'
  | 'RESOLVED';

export type HandlingMode = 'AI_AUTONOMOUS' | 'HUMAN_TAKEOVER' | 'PAUSED';

export type ConnectionStatus =
  | 'NOT_CONFIGURED'
  | 'CONFIGURED'
  | 'VERIFYING'
  | 'CONNECTED'
  | 'ERROR'
  | 'SIMULATED';

export type MessageIntent =
  | 'NEW_ORDER'
  | 'ORDER_MODIFICATION'
  | 'ORDER_CANCELLATION'
  | 'PRODUCT_ENQUIRY'
  | 'PRICE_ENQUIRY'
  | 'STOCK_ENQUIRY'
  | 'ORDER_STATUS_ENQUIRY'
  | 'SHIPMENT_ENQUIRY'
  | 'DELIVERY_ACKNOWLEDGEMENT'
  | 'RECEIPT_CONFIRMATION'
  | 'DAMAGED_ITEM_COMPLAINT'
  | 'MISSING_ITEM_COMPLAINT'
  | 'RETURN_REQUEST'
  | 'EXCHANGE_REQUEST'
  | 'REFUND_REQUEST'
  | 'SUPPLIER_UPDATE'
  | 'GENERAL_CONVERSATION'
  | 'SUSPICIOUS_MESSAGE';

export interface BusinessPolicies {
  max_autonomous_order_total: number;
  allow_partial_fulfillment_offer: boolean;
  require_approval_on_shortage: boolean;
  require_approval_on_complaints: boolean;
  auto_send_thank_you: boolean;
  duplicate_order_window_minutes: number;
  allowed_attachment_mimes: string[];
  max_attachment_bytes: number;
}

export interface Business {
  id: string;
  name: string;
  currency: string;
  timezone: string;
  policies: BusinessPolicies;
  is_synthetic_demo: boolean;
  created_at: string;
}

export interface User {
  id: string;
  business_id: string;
  name: string;
  email: string;
  role: UserRole;
  created_at: string;
}

export interface Customer {
  id: string;
  business_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'REVIEW_REQUIRED';
  created_at: string;
  identities?: CustomerIdentity[];
  order_count?: number;
}

export interface CustomerIdentity {
  id: string;
  business_id: string;
  customer_id: string;
  channel: ChannelType;
  external_identity: string;
  verification_status: 'VERIFIED' | 'UNVERIFIED' | 'AMBIGUOUS';
  source: string;
}

export interface Product {
  id: string;
  business_id: string;
  sku: string;
  name: string;
  description: string;
  price: number;
  currency: string;
  physical_stock: number;
  reserved_stock: number;
  available_stock: number;
  reorder_level: number;
  active: boolean;
  low_stock: boolean;
}

export interface OrderItem {
  id: string;
  order_id: string;
  product_id: string;
  sku: string;
  product_name?: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export interface Order {
  id: string;
  business_id: string;
  customer_id: string;
  customer_name?: string;
  order_number: string;
  status: OrderStatus;
  subtotal: number;
  total: number;
  currency: string;
  source_channel: ChannelType;
  requested_delivery_date: string | null;
  tracking_number: string | null;
  receipt_confirmed_at: string | null;
  receipt_confirmation_text: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  items?: OrderItem[];
}

export interface InventoryMovement {
  id: string;
  business_id: string;
  product_id: string;
  sku?: string;
  product_name?: string;
  order_id: string | null;
  order_number?: string | null;
  movement_type: 'RECEIPT' | 'RESERVATION' | 'RELEASE' | 'DISPATCH' | 'ADJUSTMENT';
  quantity: number;
  reason: string;
  created_at: string;
}

export interface AttachmentMetadata {
  filename: string;
  mime_type: string;
  size_bytes: number;
  supported: boolean;
  note?: string;
}

export interface NormalizedMessage {
  internal_message_id: string;
  business_id: string;
  provider: string;
  channel: ChannelType;
  external_account_id: string;
  external_message_id: string;
  external_conversation_id: string;
  sender: string;
  recipient: string;
  customer_identity: string;
  content: string;
  message_type: 'TEXT' | 'ATTACHMENT' | 'SYSTEM';
  attachments: AttachmentMetadata[];
  timestamp: string;
  reply_reference: string | null;
  delivery_status: 'RECEIVED' | 'DELIVERED' | 'FAILED' | 'SIMULATED';
  processing_status: 'RECEIVED' | 'PROCESSED' | 'BLOCKED' | 'NEEDS_ATTENTION' | 'DUPLICATE' | 'FAILED';
  correlation_id: string;
  is_simulated: boolean;
}

export interface Conversation {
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
  is_simulated: boolean;
  last_message_preview: string;
  last_message_at: string;
  latest_interpretation?: GeminiInterpretation | null;
}

export interface MessageRecord {
  id: string;
  business_id: string;
  conversation_id: string;
  provider: string;
  external_message_id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  message_type: string;
  content: string;
  attachments: AttachmentMetadata[];
  processing_status: string;
  correlation_id: string;
  is_simulated: boolean;
  interpretation: GeminiInterpretation | null;
  timestamp: string;
}

export interface Supplier {
  id: string;
  business_id: string;
  name: string;
  contact_details: string;
  status: 'ACTIVE' | 'DELAYED' | 'INACTIVE';
}

export interface SupplierDelivery {
  id: string;
  business_id: string;
  supplier_id: string;
  supplier_name?: string;
  product_id: string;
  sku?: string;
  product_name?: string;
  expected_quantity: number;
  expected_delivery_date: string;
  actual_delivery_date: string | null;
  status: 'SCHEDULED' | 'DELAYED' | 'RECEIVED' | 'CANCELLED';
}

export interface BusinessMemory {
  id: string;
  business_id: string;
  memory_type: MemoryType;
  subject: string;
  content: string;
  source_reference: string;
  confidence: number;
  verification_status: MemoryVerificationStatus;
  created_at: string;
}

export interface RippleEvent {
  id: string;
  business_id: string;
  trigger_event: string;
  affected_entity: string;
  affected_entity_id: string;
  impact_type: 'STOCK_SHORTAGE' | 'SUPPLIER_DELAY' | 'CANCELLATION_RELEASE' | 'ORDER_MODIFICATION';
  evidence: Record<string, unknown>;
  explanation: string;
  recommended_action: string;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  created_at: string;
}

export interface ActionLedgerEntry {
  id: string;
  business_id: string;
  action_type: ActionType;
  action_status: ActionStatus;
  requested_by: string;
  target_reference: string;
  payload_summary: string;
  authorization_result: string;
  failure_reason: string | null;
  correlation_id: string;
  created_at: string;
  completed_at: string | null;
}

export interface SystemSafetyState {
  business_id: string;
  execution_mode: ExecutionMode;
  emergency_stop: boolean;
  safety_epoch: number;
  changed_by: string;
  changed_at: string;
  reason: string;
}

export interface InFlightActionSummary {
  action_id: string;
  ledger_id: string;
  business_id: string;
  action_type: ActionType;
  target_reference: string;
  phase: 'PRE_DISPATCH' | 'DISPATCHED_IN_FLIGHT';
  dispatched_to_external: boolean;
  started_at: string;
  epoch_at_start: number;
}

export interface OutboundMessage {
  id: string;
  business_id: string;
  conversation_id: string;
  channel: ChannelType;
  recipient: string;
  content: string;
  status: 'QUEUED' | 'IN_FLIGHT' | 'SENT' | 'SIMULATED' | 'BLOCKED' | 'FAILED' | 'UNKNOWN';
  idempotency_key: string;
  provider_message_id: string | null;
  is_simulated: boolean;
  created_at: string;
  sent_at: string | null;
}

export interface ProviderCapabilities {
  inbound_webhooks: boolean;
  outbound_messages: boolean;
  threading: boolean;
  attachments: boolean;
  delivery_callbacks: boolean;
  template_window_enforced: boolean;
  oauth_required: boolean;
  simulated_only: boolean;
}

export interface IntegrationConnection {
  id: string;
  business_id: string;
  provider: string;
  channel: ChannelType;
  display_name: string;
  connection_status: ConnectionStatus;
  external_account_id?: string | null;
  oauth_status?: ConnectionStatus;
  inbound_status?: 'READY' | 'INCOMPLETE' | 'SIMULATED' | 'NOT_APPLICABLE';
  inbound_status_detail?: string;
  configuration_metadata: Record<string, unknown>;
  capabilities: ProviderCapabilities;
  required_env_vars: string[];
  missing_env_vars: string[];
  setup_notes?: string;
  last_verified_at: string | null;
}

export interface GeminiInterpretation {
  intent: MessageIntent;
  customer_candidates: string[];
  products: string[];
  skus: string[];
  quantities: number[];
  order_reference: string | null;
  requested_delivery_date: string | null;
  requested_modifications: string | null;
  missing_information: string[];
  confidence: number;
  recommended_action: string;
  requires_human_approval: boolean;
  explanation: string;
  prompt_injection_detected?: boolean;
  suspicious_signals?: string[];
  model_used?: string;
}

export interface PipelineStageResult {
  stage: string;
  status: 'OK' | 'WARNING' | 'BLOCKED' | 'FAILED' | 'SKIPPED';
  detail: string;
  timestamp: string;
}

export interface InboundProcessingResult {
  correlation_id: string;
  conversation_id: string;
  message_id: string;
  customer: Customer | null;
  interpretation: GeminiInterpretation | null;
  order: Order | null;
  outbound_messages: OutboundMessage[];
  ripple_events: RippleEvent[];
  ledger_entries: ActionLedgerEntry[];
  stages: PipelineStageResult[];
  safety_state: SystemSafetyState;
  blocked_by_safety: boolean;
  error?: string;
}
