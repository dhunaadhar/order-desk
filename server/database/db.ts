import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

let singletonDb: Database.Database | null = null;

export function createDatabase(dbPath?: string): Database.Database {
  const targetPath = dbPath ?? process.env.ORDER_DESK_DB_PATH ?? './data/order-desk.sqlite';

  if (targetPath !== ':memory:') {
    const dir = path.dirname(path.resolve(targetPath));
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(targetPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  initializeSchema(db);
  return db;
}

export function getDb(): Database.Database {
  if (!singletonDb) {
    singletonDb = createDatabase();
  }
  return singletonDb;
}

export function setSingletonDb(db: Database.Database): void {
  singletonDb = db;
}

export function initializeSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS businesses (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      policies TEXT NOT NULL,
      is_synthetic_demo INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('OWNER', 'ADMIN', 'OPERATOR', 'VIEWER')),
      password_hash TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
      UNIQUE(business_id, email)
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      business_id TEXT NOT NULL,
      role TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'INACTIVE', 'REVIEW_REQUIRED')),
      created_at TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_customers_business ON customers(business_id);

    CREATE TABLE IF NOT EXISTS customer_identities (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      external_identity TEXT NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'VERIFIED' CHECK(verification_status IN ('VERIFIED', 'UNVERIFIED', 'AMBIGUOUS')),
      source TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
      UNIQUE(business_id, channel, external_identity)
    );
    CREATE INDEX IF NOT EXISTS idx_cust_ident_lookup ON customer_identities(business_id, channel, external_identity);

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      sku TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price REAL NOT NULL CHECK(price >= 0),
      currency TEXT NOT NULL DEFAULT 'INR',
      physical_stock INTEGER NOT NULL DEFAULT 0 CHECK(physical_stock >= 0),
      reserved_stock INTEGER NOT NULL DEFAULT 0 CHECK(reserved_stock >= 0),
      reorder_level INTEGER NOT NULL DEFAULT 10 CHECK(reorder_level >= 0),
      active INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
      UNIQUE(business_id, sku)
    );
    CREATE INDEX IF NOT EXISTS idx_products_business_sku ON products(business_id, sku);

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      order_number TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN (
        'DRAFT','AWAITING_CLARIFICATION','AWAITING_APPROVAL','CONFIRMED',
        'PARTIALLY_FULFILLED','PROCESSING','DISPATCHED','DELIVERED',
        'CUSTOMER_RECEIPT_CONFIRMED','CANCELLED','ON_HOLD','FAILED'
      )),
      subtotal REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'INR',
      source_channel TEXT NOT NULL,
      requested_delivery_date TEXT,
      tracking_number TEXT,
      receipt_confirmed_at TEXT,
      receipt_confirmation_text TEXT,
      reservation_active INTEGER NOT NULL DEFAULT 0,
      idempotency_fingerprint TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
      UNIQUE(business_id, order_number)
    );
    CREATE INDEX IF NOT EXISTS idx_orders_business ON orders(business_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_fingerprint ON orders(business_id, idempotency_fingerprint);

    CREATE TABLE IF NOT EXISTS order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      sku TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      unit_price REAL NOT NULL CHECK(unit_price >= 0),
      line_total REAL NOT NULL CHECK(line_total >= 0),
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
    CREATE INDEX IF NOT EXISTS idx_order_items_product ON order_items(product_id);

    CREATE TABLE IF NOT EXISTS inventory_movements (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      order_id TEXT,
      movement_type TEXT NOT NULL CHECK(movement_type IN ('RECEIPT','RESERVATION','RELEASE','DISPATCH','ADJUSTMENT')),
      quantity INTEGER NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_inv_movements_business ON inventory_movements(business_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      customer_id TEXT,
      channel TEXT NOT NULL,
      external_conversation_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','NEEDS_ATTENTION','ESCALATED','RESOLVED')),
      handling_mode TEXT NOT NULL DEFAULT 'AI_AUTONOMOUS' CHECK(handling_mode IN ('AI_AUTONOMOUS','HUMAN_TAKEOVER','PAUSED')),
      unread_count INTEGER NOT NULL DEFAULT 0,
      associated_order_id TEXT,
      is_simulated INTEGER NOT NULL DEFAULT 1,
      last_message_at TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
      FOREIGN KEY (associated_order_id) REFERENCES orders(id) ON DELETE SET NULL,
      UNIQUE(business_id, channel, external_conversation_id)
    );
    CREATE INDEX IF NOT EXISTS idx_conversations_business ON conversations(business_id, last_message_at DESC);

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      external_message_id TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('INBOUND','OUTBOUND')),
      message_type TEXT NOT NULL DEFAULT 'TEXT',
      content TEXT NOT NULL,
      attachments TEXT NOT NULL DEFAULT '[]',
      processing_status TEXT NOT NULL DEFAULT 'RECEIVED',
      correlation_id TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 1,
      interpretation_json TEXT,
      timestamp TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      UNIQUE(business_id, provider, external_message_id)
    );
    CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, timestamp ASC);

    CREATE TABLE IF NOT EXISTS suppliers (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      name TEXT NOT NULL,
      contact_details TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','DELAYED','INACTIVE')),
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS supplier_deliveries (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      supplier_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      expected_quantity INTEGER NOT NULL CHECK(expected_quantity > 0),
      expected_delivery_date TEXT NOT NULL,
      actual_delivery_date TEXT,
      status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK(status IN ('SCHEDULED','DELAYED','RECEIVED','CANCELLED')),
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS business_memories (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      memory_type TEXT NOT NULL CHECK(memory_type IN (
        'CUSTOMER_PREFERENCE','PRODUCT_ALIAS','ORDERING_PATTERN',
        'APPROVED_POLICY','HISTORICAL_EXCEPTION','COMMON_REQUEST','SUPPLIER_RELIABILITY'
      )),
      subject TEXT NOT NULL,
      content TEXT NOT NULL,
      source_reference TEXT NOT NULL,
      confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 1),
      verification_status TEXT NOT NULL CHECK(verification_status IN (
        'VERIFIED_FACT','OBSERVED_PATTERN','MODEL_INFERENCE','UNVERIFIED_SUGGESTION'
      )),
      created_at TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_memories_business ON business_memories(business_id, verification_status);

    CREATE TABLE IF NOT EXISTS ripple_events (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      trigger_event TEXT NOT NULL,
      affected_entity TEXT NOT NULL,
      affected_entity_id TEXT NOT NULL,
      impact_type TEXT NOT NULL CHECK(impact_type IN (
        'STOCK_SHORTAGE','SUPPLIER_DELAY','CANCELLATION_RELEASE','ORDER_MODIFICATION'
      )),
      evidence TEXT NOT NULL,
      explanation TEXT NOT NULL,
      recommended_action TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
      created_at TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ripple_business ON ripple_events(business_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS action_ledger (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      action_status TEXT NOT NULL CHECK(action_status IN (
        'PROPOSED','AUTHORIZED','REJECTED','AWAITING_APPROVAL',
        'EXECUTED','CANCELLED','FAILED','UNKNOWN'
      )),
      requested_by TEXT NOT NULL,
      target_reference TEXT NOT NULL,
      payload_summary TEXT NOT NULL,
      authorization_result TEXT NOT NULL,
      failure_reason TEXT,
      correlation_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ledger_business ON action_ledger(business_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ledger_correlation ON action_ledger(correlation_id);

    CREATE TABLE IF NOT EXISTS system_safety_state (
      business_id TEXT PRIMARY KEY,
      execution_mode TEXT NOT NULL DEFAULT 'NORMAL' CHECK(execution_mode IN ('NORMAL','RESTRICTED','EMERGENCY_STOP')),
      emergency_stop INTEGER NOT NULL DEFAULT 0 CHECK(emergency_stop IN (0, 1)),
      safety_epoch INTEGER NOT NULL DEFAULT 1,
      changed_by TEXT NOT NULL,
      changed_at TEXT NOT NULL,
      reason TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS queued_actions (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('QUEUED_TASK','AUTONOMOUS_RETRY','APPROVAL_PENDING')),
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','EXECUTED','CANCELLED','INVALIDATED','APPROVED','REJECTED')),
      correlation_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_queued_business_status ON queued_actions(business_id, status);

    CREATE TABLE IF NOT EXISTS outbound_messages (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      recipient TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('QUEUED','IN_FLIGHT','SENT','SIMULATED','BLOCKED','FAILED','UNKNOWN')),
      idempotency_key TEXT NOT NULL,
      provider_message_id TEXT,
      is_simulated INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      sent_at TEXT,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      UNIQUE(business_id, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS idx_outbound_business ON outbound_messages(business_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS integration_connections (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      channel TEXT NOT NULL,
      display_name TEXT NOT NULL,
      connection_status TEXT NOT NULL CHECK(connection_status IN ('NOT_CONFIGURED','CONFIGURED','VERIFYING','CONNECTED','ERROR','SIMULATED')),
      external_account_id TEXT,
      signing_secret_ref TEXT,
      configuration_metadata TEXT NOT NULL DEFAULT '{}',
      capabilities TEXT NOT NULL DEFAULT '{}',
      last_verified_at TEXT,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
      UNIQUE(business_id, provider)
    );
  `);

  migrateSchemaUpgrades(db);

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_integration_provider_account
      ON integration_connections(provider, external_account_id)
      WHERE external_account_id IS NOT NULL;
  `);
}

/**
 * Safely upgrades pre-existing SQLite databases on disk without losing data.
 */
function migrateSchemaUpgrades(db: Database.Database): void {
  // 1. Add safety_epoch column to system_safety_state if missing
  const safetyCols = db.prepare(`PRAGMA table_info(system_safety_state)`).all() as Array<{ name: string }>;
  if (!safetyCols.some((c) => c.name === 'safety_epoch')) {
    db.exec(`ALTER TABLE system_safety_state ADD COLUMN safety_epoch INTEGER NOT NULL DEFAULT 1;`);
  }

  // 2. Upgrade outbound_messages CHECK constraint to include IN_FLIGHT
  const outSqlRow = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'outbound_messages'`)
    .get() as { sql: string } | undefined;
  if (outSqlRow && !outSqlRow.sql.includes("'IN_FLIGHT'")) {
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE outbound_messages_new (
            id TEXT PRIMARY KEY,
            business_id TEXT NOT NULL,
            conversation_id TEXT NOT NULL,
            channel TEXT NOT NULL,
            recipient TEXT NOT NULL,
            content TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('QUEUED','IN_FLIGHT','SENT','SIMULATED','BLOCKED','FAILED','UNKNOWN')),
            idempotency_key TEXT NOT NULL,
            provider_message_id TEXT,
            is_simulated INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            sent_at TEXT,
            FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
            FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
            UNIQUE(business_id, idempotency_key)
          );
          INSERT INTO outbound_messages_new
            SELECT id, business_id, conversation_id, channel, recipient, content, status,
                   idempotency_key, provider_message_id, is_simulated, created_at, sent_at
            FROM outbound_messages;
          DROP TABLE outbound_messages;
          ALTER TABLE outbound_messages_new RENAME TO outbound_messages;
          CREATE INDEX IF NOT EXISTS idx_outbound_business ON outbound_messages(business_id, created_at DESC);
        `);
      })();
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }

  // 3. Upgrade integration_connections to 6-state CHECK + external_account_id + signing_secret_ref
  const connSqlRow = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'integration_connections'`)
    .get() as { sql: string } | undefined;
  if (
    connSqlRow &&
    (!connSqlRow.sql.includes("'CONFIGURED'") ||
      !connSqlRow.sql.includes("'VERIFYING'") ||
      !connSqlRow.sql.includes('external_account_id'))
  ) {
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE integration_connections_new (
            id TEXT PRIMARY KEY,
            business_id TEXT NOT NULL,
            provider TEXT NOT NULL,
            channel TEXT NOT NULL,
            display_name TEXT NOT NULL,
            connection_status TEXT NOT NULL CHECK(connection_status IN ('NOT_CONFIGURED','CONFIGURED','VERIFYING','CONNECTED','ERROR','SIMULATED')),
            external_account_id TEXT,
            signing_secret_ref TEXT,
            configuration_metadata TEXT NOT NULL DEFAULT '{}',
            capabilities TEXT NOT NULL DEFAULT '{}',
            last_verified_at TEXT,
            FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
            UNIQUE(business_id, provider)
          );
          INSERT INTO integration_connections_new (
            id, business_id, provider, channel, display_name, connection_status,
            external_account_id, signing_secret_ref, configuration_metadata, capabilities, last_verified_at
          )
          SELECT id, business_id, provider, channel, display_name, connection_status,
                 NULL, NULL, configuration_metadata, capabilities, last_verified_at
          FROM integration_connections;
          DROP TABLE integration_connections;
          ALTER TABLE integration_connections_new RENAME TO integration_connections;
        `);
      })();
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }
}
