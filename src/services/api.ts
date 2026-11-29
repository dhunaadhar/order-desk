import type {
  ActionLedgerEntry,
  Business,
  BusinessMemory,
  BusinessPolicies,
  ChannelType,
  ConnectionStatus,
  Conversation,
  Customer,
  ExecutionMode,
  InFlightActionSummary,
  InboundProcessingResult,
  InventoryMovement,
  MessageRecord,
  Order,
  Product,
  RippleEvent,
  Supplier,
  SupplierDelivery,
  SystemSafetyState,
  User,
  UserRole,
} from '../../shared/types';

// Bearer token is stored strictly in JS memory (never localStorage or sessionStorage)
let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export class ApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (inMemoryToken) {
    headers['Authorization'] = `Bearer ${inMemoryToken}`;
  }

  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (HTTP ${res.status})`;
    throw new ApiError(errMsg, res.status);
  }

  return data as T;
}

export interface AuthUserContext {
  userId: string;
  businessId: string;
  role: UserRole;
  name: string;
  email: string;
}

export interface AuthStatusResponse {
  envPasscodeConfigured: boolean;
  ownerClaimed: boolean;
  requiresInitialClaim: boolean;
  authenticated: boolean;
  user: AuthUserContext | null;
  gemini_configured: boolean;
}

export interface OverviewResponse {
  business: Business;
  safety_state: SystemSafetyState;
  gemini_configured: boolean;
  metrics: {
    orders_processed: number;
    pending_orders: number;
    total_orders: number;
    low_stock_products: number;
    conversations_needing_attention: number;
    open_ripple_events: number;
    pending_queued_actions: number;
  };
  low_stock_items: Product[];
  open_ripple_list: RippleEvent[];
  recent_actions: ActionLedgerEntry[];
  recent_orders: Order[];
}

export interface SandboxScenarioItem {
  id: string;
  title: string;
  category: string;
  channel: ChannelType;
  customer_identity: string;
  customer_label: string;
  message: string;
  simulate_outbound_failure?: boolean;
  description: string;
}

export interface EnrichedProduct extends Product {
  dependent_orders: Array<{
    order_id: string;
    order_number: string;
    status: string;
    customer_id: string;
    customer_name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
    reservation_active: number;
    requested_delivery_date: string | null;
    created_at: string;
  }>;
}

export interface IntegrationItem {
  provider: string;
  channel: ChannelType;
  display_name: string;
  connection_status: ConnectionStatus;
  external_account_id?: string | null;
  oauth_status?: ConnectionStatus;
  inbound_status?: 'READY' | 'INCOMPLETE' | 'SIMULATED' | 'NOT_APPLICABLE';
  inbound_status_detail?: string;
  capabilities: {
    inbound_webhooks: boolean;
    outbound_messages: boolean;
    threading: boolean;
    attachments: boolean;
    delivery_callbacks: boolean;
    template_window_enforced: boolean;
    oauth_required: boolean;
    simulated_only: boolean;
  };
  required_env_vars: string[];
  missing_env_vars: string[];
  setup_notes: string;
  last_verified_at: string | null;
  configuration_metadata?: Record<string, unknown>;
}

export const api = {
  getAuthStatus: () => request<AuthStatusResponse>('/api/auth/status'),
  claimOwner: (passcode: string) =>
    request<{ token: string; auth: AuthUserContext }>('/api/auth/claim-owner', {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    }),
  login: (passcode: string, role: UserRole = 'OWNER') =>
    request<{ token: string; auth: AuthUserContext }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ passcode, role }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  switchRole: (role: 'OWNER' | 'OPERATOR' | 'VIEWER') =>
    request<{ token: string; auth: AuthUserContext }>('/api/auth/switch-role', {
      method: 'POST',
      body: JSON.stringify({ role }),
    }),

  getOverview: () => request<OverviewResponse>('/api/overview'),

  getSafety: () =>
    request<{
      safety_state: SystemSafetyState;
      fail_closed: boolean;
      queued_actions: Array<{
        id: string;
        action_type: string;
        kind: string;
        status: string;
        payload_json: string;
        correlation_id: string;
        created_at: string;
        updated_at: string;
      }>;
      in_flight_actions: InFlightActionSummary[];
    }>('/api/safety'),
  setSafetyMode: (mode: ExecutionMode, reason: string) =>
    request<{
      state: SystemSafetyState;
      cancelled_queued_actions: number;
      invalidated_retries: number;
      aborted_pre_dispatch_actions: number;
      in_flight_external_actions: InFlightActionSummary[];
      ledger_entry_id: string;
    }>('/api/safety/mode', {
      method: 'POST',
      body: JSON.stringify({ mode, reason }),
    }),
  testAiReactivation: async () => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (inMemoryToken) headers['Authorization'] = `Bearer ${inMemoryToken}`;
    const res = await fetch('/api/safety/test-ai-reactivation', { method: 'POST', headers });
    const data = await res.json();
    return { status: res.status, data };
  },

  getSandboxScenarios: () => request<{ scenarios: SandboxScenarioItem[] }>('/api/sandbox/scenarios'),
  submitSandboxMessage: (payload: {
    channel: ChannelType;
    customer_identity: string;
    claimed_name?: string;
    content: string;
    external_message_id?: string;
    simulate_outbound_failure?: boolean;
  }) =>
    request<InboundProcessingResult>('/api/sandbox/submit', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  resetDemoData: () => request<{ ok: boolean; message: string }>('/api/sandbox/reset', { method: 'POST' }),

  getInbox: (filter = 'ALL') =>
    request<{ conversations: Conversation[] }>(`/api/inbox?filter=${encodeURIComponent(filter)}`),
  getConversationDetail: (id: string) =>
    request<{
      conversation: Conversation;
      messages: MessageRecord[];
      customer: Customer | null;
      order: Order | null;
      relevant_inventory: Product[];
    }>(`/api/inbox/${encodeURIComponent(id)}`),
  updateConversationControl: (
    id: string,
    body: { status?: Conversation['status']; handling_mode?: Conversation['handling_mode'] }
  ) =>
    request<{ conversation: Conversation }>(`/api/inbox/${encodeURIComponent(id)}/control`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  sendHumanReply: (id: string, content: string) =>
    request<{ blocked: boolean }>(`/api/inbox/${encodeURIComponent(id)}/reply`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  getOrders: (status = 'ALL') =>
    request<{ orders: Order[] }>(`/api/orders?status=${encodeURIComponent(status)}`),
  approveOrder: (id: string) =>
    request<{ order: Order }>(`/api/orders/${encodeURIComponent(id)}/approve`, { method: 'POST' }),
  dispatchOrder: (id: string, tracking_number: string) =>
    request<{ order: Order }>(`/api/orders/${encodeURIComponent(id)}/dispatch`, {
      method: 'POST',
      body: JSON.stringify({ tracking_number }),
    }),
  cancelOrder: (id: string, reason: string) =>
    request<{ order: Order; rippleEvents: RippleEvent[] }>(`/api/orders/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  modifyOrder: (id: string, items: Array<{ productId: string; sku: string; quantity: number }>, reason: string) =>
    request<{ order: Order; rippleEvent: RippleEvent | null }>(`/api/orders/${encodeURIComponent(id)}/modify`, {
      method: 'PATCH',
      body: JSON.stringify({ items, reason }),
    }),

  getInventory: (search = '') =>
    request<{
      products: EnrichedProduct[];
      movements: InventoryMovement[];
      suppliers: Supplier[];
      deliveries: SupplierDelivery[];
    }>(`/api/inventory?search=${encodeURIComponent(search)}`),
  createProduct: (body: {
    sku: string;
    name: string;
    description: string;
    price: number;
    physical_stock: number;
    reorder_level: number;
  }) =>
    request<{ product: Product }>('/api/inventory/products', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adjustStock: (productId: string, delta: number, reason: string) =>
    request<{ product: Product; ripple_event: RippleEvent | null }>(
      `/api/inventory/products/${encodeURIComponent(productId)}/adjust`,
      {
        method: 'POST',
        body: JSON.stringify({ delta, reason }),
      }
    ),
  reportDeliveryDelay: (deliveryId: string, reason: string) =>
    request<{ ripple_event: RippleEvent }>(`/api/inventory/deliveries/${encodeURIComponent(deliveryId)}/delay`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  getCustomers: (search = '') =>
    request<{ customers: Customer[] }>(`/api/customers?search=${encodeURIComponent(search)}`),
  createCustomer: (body: {
    name: string;
    email?: string;
    phone?: string;
    channel?: ChannelType;
    external_identity?: string;
  }) =>
    request<{ customer: Customer }>('/api/customers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getRippleEvents: (status = 'ALL') =>
    request<{ events: RippleEvent[] }>(`/api/ripple?status=${encodeURIComponent(status)}`),
  updateRippleStatus: (id: string, status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED') =>
    request<{ event: RippleEvent }>(`/api/ripple/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  triggerRippleShortage: (product_id: string, delta: number | undefined, reason: string) =>
    request<{ event: RippleEvent | null }>('/api/ripple/trigger-shortage', {
      method: 'POST',
      body: JSON.stringify({ product_id, delta, reason }),
    }),

  getMemories: (verification = 'ALL', type = 'ALL') =>
    request<{ memories: BusinessMemory[] }>(
      `/api/memory?verification=${encodeURIComponent(verification)}&type=${encodeURIComponent(type)}`
    ),
  createMemory: (body: {
    memory_type: BusinessMemory['memory_type'];
    subject: string;
    content: string;
    source_reference: string;
    confidence: number;
    verification_status: BusinessMemory['verification_status'];
  }) =>
    request<{ memory: BusinessMemory }>('/api/memory', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateMemory: (
    id: string,
    body: Partial<{
      subject: string;
      content: string;
      source_reference: string;
      confidence: number;
      verification_status: BusinessMemory['verification_status'];
    }>
  ) =>
    request<{ memory: BusinessMemory }>(`/api/memory/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteMemory: (id: string) =>
    request<{ deleted: boolean }>(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getLedger: (params?: { status?: string; action_type?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.action_type) qs.set('action_type', params.action_type);
    if (params?.search) qs.set('search', params.search);
    return request<{ entries: ActionLedgerEntry[] }>(`/api/ledger?${qs.toString()}`);
  },

  getIntegrations: () => request<{ integrations: IntegrationItem[] }>('/api/integrations'),
  verifyIntegration: (provider: string) =>
    request<{
      verification: {
        ok: boolean;
        status: ConnectionStatus;
        detail: string;
        external_account_id?: string | null;
        oauth_status?: ConnectionStatus;
        inbound_status?: 'READY' | 'INCOMPLETE' | 'SIMULATED' | 'NOT_APPLICABLE';
        inbound_status_detail?: string;
      };
    }>(`/api/integrations/${encodeURIComponent(provider)}/verify`, { method: 'POST' }),
  configureGmailWatch: (topicName?: string) =>
    request<{
      ok: boolean;
      watch: { historyId: string; expiration: string; topicName: string; configuredAt: string };
    }>('/api/integrations/gmail/watch', {
      method: 'POST',
      body: JSON.stringify(topicName ? { topic_name: topicName } : {}),
    }),

  getSettings: () =>
    request<{
      business: Business;
      safety_state: SystemSafetyState;
      users: User[];
      gemini_configured: boolean;
    }>('/api/settings'),
  updatePolicies: (updates: Partial<BusinessPolicies>) =>
    request<{ business: Business }>('/api/settings/policies', {
      method: 'PATCH',
      body: JSON.stringify(updates),
    }),
};
