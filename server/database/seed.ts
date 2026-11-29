import type Database from 'better-sqlite3';
import type { BusinessPolicies } from '../../shared/types.js';

export const NORTHSTAR_BUSINESS_ID = 'biz_northstar';
export const BEACON_BUSINESS_ID = 'biz_beacon';

export const DEFAULT_POLICIES: BusinessPolicies = {
  max_autonomous_order_total: 50000,
  allow_partial_fulfillment_offer: true,
  require_approval_on_shortage: true,
  require_approval_on_complaints: true,
  auto_send_thank_you: true,
  duplicate_order_window_minutes: 15,
  allowed_attachment_mimes: [
    'application/pdf',
    'image/png',
    'image/jpeg',
    'text/csv',
    'text/plain',
  ],
  max_attachment_bytes: 5 * 1024 * 1024,
};

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 3600 * 1000).toISOString();
}

function daysFromNow(days: number): string {
  const d = new Date(Date.now() + days * 24 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

export function seedDatabaseIfEmpty(db: Database.Database): void {
  const existing = db
    .prepare('SELECT id, currency FROM businesses WHERE id = ?')
    .get(NORTHSTAR_BUSINESS_ID) as { id: string; currency: string } | undefined;

  if (existing) {
    migrateExistingWorkspace(db, existing.currency);
    return;
  }

  seedAllDemoData(db, false);
}

function migrateExistingWorkspace(
  db: Database.Database,
  currentCurrency: string
): void {
  const hasRemovedConn = db
    .prepare(
      `SELECT 1 FROM integration_connections
       WHERE provider IN ('telegram', 'whatsapp_cloud', 'instagram', 'facebook_messenger')
          OR channel IN ('TELEGRAM', 'WHATSAPP', 'INSTAGRAM', 'MESSENGER')
       LIMIT 1`
    )
    .get();
  const hasRemovedIdent = db
    .prepare(`SELECT 1 FROM customer_identities WHERE channel IN ('TELEGRAM', 'WHATSAPP', 'INSTAGRAM', 'MESSENGER') LIMIT 1`)
    .get();
  const hasRemovedConv = db
    .prepare(`SELECT 1 FROM conversations WHERE channel IN ('TELEGRAM', 'WHATSAPP', 'INSTAGRAM', 'MESSENGER') LIMIT 1`)
    .get();
  const hasRemovedOrders = db
    .prepare(`SELECT 1 FROM orders WHERE source_channel IN ('TELEGRAM', 'WHATSAPP', 'INSTAGRAM', 'MESSENGER') LIMIT 1`)
    .get();
  const missingSandbox = !db
    .prepare(`SELECT 1 FROM integration_connections WHERE id = 'ic_sandbox' LIMIT 1`)
    .get();

  if (
    currentCurrency === 'INR' &&
    !hasRemovedConn &&
    !hasRemovedIdent &&
    !hasRemovedConv &&
    !hasRemovedOrders &&
    !missingSandbox
  ) {
    return;
  }

  const tx = db.transaction(() => {
    if (currentCurrency !== 'INR') {
      db.prepare(`UPDATE businesses SET currency = 'INR', timezone = 'Asia/Kolkata' WHERE currency = 'USD'`).run();
      db.prepare(`UPDATE products SET currency = 'INR' WHERE currency = 'USD'`).run();
      db.prepare(`UPDATE orders SET currency = 'INR' WHERE currency = 'USD'`).run();

      // Update default USD policy threshold to INR equivalent if untouched
      const bizRows = db
        .prepare('SELECT id, policies FROM businesses')
        .all() as Array<{ id: string; policies: string }>;
      for (const b of bizRows) {
        try {
          const parsed = JSON.parse(b.policies) as BusinessPolicies;
          if (parsed.max_autonomous_order_total === 1500) {
            parsed.max_autonomous_order_total = 50000;
            db.prepare('UPDATE businesses SET policies = ? WHERE id = ?').run(JSON.stringify(parsed), b.id);
          }
        } catch {
          // Ignore malformed JSON
        }
      }

      // Migrate untouched synthetic catalogue prices & seeded order totals to realistic INR values
      db.prepare(`UPDATE products SET price = 450.0 WHERE id = 'prod_nb101' AND price = 14.5`).run();
      db.prepare(`UPDATE products SET price = 75.0 WHERE id = 'prod_pn205' AND price = 2.25`).run();
      db.prepare(`UPDATE products SET price = 1250.0 WHERE id = 'prod_do310' AND price = 34.0`).run();
      db.prepare(`UPDATE products SET price = 1650.0 WHERE id = 'prod_wm420' AND price = 42.0`).run();
      db.prepare(`UPDATE products SET price = 550.0 WHERE id = 'prod_pp550' AND price = 18.0`).run();
      db.prepare(`UPDATE products SET price = 650.0 WHERE id = 'prod_bc_01' AND price = 19.0`).run();

      db.prepare(`UPDATE order_items SET unit_price = 450.0, line_total = quantity * 450.0 WHERE product_id = 'prod_nb101' AND unit_price = 14.5`).run();
      db.prepare(`UPDATE order_items SET unit_price = 75.0, line_total = quantity * 75.0 WHERE product_id = 'prod_pn205' AND unit_price = 2.25`).run();
      db.prepare(`UPDATE order_items SET unit_price = 1250.0, line_total = quantity * 1250.0 WHERE product_id = 'prod_do310' AND unit_price = 34.0`).run();
      db.prepare(`UPDATE order_items SET unit_price = 1650.0, line_total = quantity * 1650.0 WHERE product_id = 'prod_wm420' AND unit_price = 42.0`).run();
      db.prepare(`UPDATE order_items SET unit_price = 550.0, line_total = quantity * 550.0 WHERE product_id = 'prod_pp550' AND unit_price = 18.0`).run();

      db.exec(`
        UPDATE orders
        SET subtotal = COALESCE((SELECT SUM(line_total) FROM order_items WHERE order_items.order_id = orders.id), subtotal),
            total = COALESCE((SELECT SUM(line_total) FROM order_items WHERE order_items.order_id = orders.id), total)
        WHERE id IN ('ord_1001', 'ord_1002', 'ord_1003', 'ord_1004', 'ord_1005');
      `);

      db.prepare(
        `UPDATE messages SET content = 'Order ORD-1001 confirmed: 10 × Premium Notebook (NB-101) and 20 × Blue Ballpoint Pen (PN-205). Total: ₹6,000.00 INR. Thank you for ordering with NORTHSTAR SUPPLIES!' WHERE id = 'msg_2'`
      ).run();
      db.prepare(
        `UPDATE outbound_messages SET content = 'Order ORD-1001 confirmed: 10 × Premium Notebook (NB-101) and 20 × Blue Ballpoint Pen (PN-205). Total: ₹6,000.00 INR. Thank you for ordering with NORTHSTAR SUPPLIES!' WHERE id = 'out_1'`
      ).run();
      db.prepare(
        `UPDATE business_memories SET content = 'Orders exceeding ₹50,000 INR or triggering stock shortages require human approval before confirmation' WHERE id = 'mem_5'`
      ).run();
      db.prepare(
        `UPDATE action_ledger SET payload_summary = 'Created order ORD-1001 for Elena Vance (₹6,000.00)' WHERE id = 'act_1'`
      ).run();
      db.prepare(
        `UPDATE action_ledger SET payload_summary = 'Created order ORD-1002 for Marcus Sterling (₹12,250.00)' WHERE id = 'act_4'`
      ).run();
      db.prepare(
        `UPDATE action_ledger SET payload_summary = 'Proposed ORD-1003 for Priya Nair (₹21,500.00) flagged for low stock review' WHERE id = 'act_5'`
      ).run();
    }

    // Purge removed channels (WhatsApp, Instagram, Messenger, Telegram) and keep Sandbox, Gmail & Twilio SMS
    db.prepare(
      `UPDATE integration_connections
       SET channel = 'GMAIL', configuration_metadata = ?
       WHERE id = 'ic_sandbox'`
    ).run(JSON.stringify({ channels: ['GMAIL', 'SMS'] }));
    db.prepare(
      `DELETE FROM integration_connections
       WHERE id != 'ic_sandbox'
         AND (provider IN ('telegram', 'whatsapp_cloud', 'instagram', 'facebook_messenger')
          OR channel IN ('TELEGRAM', 'WHATSAPP', 'INSTAGRAM', 'MESSENGER'))`
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO integration_connections
       (id, business_id, provider, channel, display_name, connection_status, configuration_metadata, capabilities, last_verified_at)
       VALUES (?, ?, 'sandbox', 'GMAIL', 'Multi-Channel Sandbox (SIMULATED)', 'SIMULATED', ?, ?, ?)`
    ).run(
      'ic_sandbox',
      NORTHSTAR_BUSINESS_ID,
      JSON.stringify({ channels: ['GMAIL', 'SMS'] }),
      JSON.stringify({
        inbound_webhooks: true,
        outbound_messages: true,
        threading: true,
        attachments: true,
        delivery_callbacks: true,
        template_window_enforced: false,
        oauth_required: false,
        simulated_only: true,
      }),
      hoursAgo(72)
    );

    db.prepare(`DELETE FROM customer_identities WHERE channel IN ('TELEGRAM', 'WHATSAPP', 'INSTAGRAM', 'MESSENGER')`).run();
    const ensureIdent = db.prepare(
      `INSERT OR IGNORE INTO customer_identities (id, business_id, customer_id, channel, external_identity, verification_status, source)
       VALUES (?, ?, ?, ?, ?, 'VERIFIED', ?)`
    );
    ensureIdent.run('cid_2', NORTHSTAR_BUSINESS_ID, 'cust_elena', 'GMAIL', 'elena@vancearch.example', 'Verified purchase order email');
    ensureIdent.run('cid_3', NORTHSTAR_BUSINESS_ID, 'cust_elena', 'SMS', '+14155550142', 'Verified mobile number');
    ensureIdent.run('cid_4', NORTHSTAR_BUSINESS_ID, 'cust_marcus', 'GMAIL', 'marcus@sterlinglog.example', 'Verified account email');
    ensureIdent.run('cid_5', NORTHSTAR_BUSINESS_ID, 'cust_marcus', 'SMS', '+14155550165', 'Verified mobile number');
    ensureIdent.run('cid_6', NORTHSTAR_BUSINESS_ID, 'cust_priya', 'GMAIL', 'priya@brightline.example', 'Verified studio procurement email');
    ensureIdent.run('cid_7', NORTHSTAR_BUSINESS_ID, 'cust_priya', 'SMS', '+14155550188', 'Verified mobile number');
    ensureIdent.run('cid_8', NORTHSTAR_BUSINESS_ID, 'cust_david', 'SMS', '+14155550171', 'Verified mobile number');
    ensureIdent.run('cid_9', NORTHSTAR_BUSINESS_ID, 'cust_david', 'GMAIL', 'dchen@harborlegal.example', 'Verified email');
    ensureIdent.run('cid_10', NORTHSTAR_BUSINESS_ID, 'cust_amara', 'SMS', '+14155550199', 'Verified SMS');
    ensureIdent.run('cid_11', NORTHSTAR_BUSINESS_ID, 'cust_amara', 'GMAIL', 'amara@redwoodclinic.example', 'Verified clinic email');

    // Re-map existing seeded orders, conversations, messages, and outbound messages to Gmail / SMS
    db.prepare(`UPDATE orders SET source_channel = 'GMAIL' WHERE source_channel IN ('WHATSAPP', 'MESSENGER')`).run();
    db.prepare(`UPDATE orders SET source_channel = 'SMS' WHERE source_channel IN ('INSTAGRAM', 'TELEGRAM')`).run();
    db.prepare(`UPDATE conversations SET channel = 'GMAIL' WHERE channel IN ('WHATSAPP', 'MESSENGER')`).run();
    db.prepare(`UPDATE conversations SET channel = 'SMS' WHERE channel IN ('INSTAGRAM', 'TELEGRAM')`).run();
    db.prepare(`UPDATE messages SET provider = 'sandbox_gmail' WHERE provider IN ('sandbox_whatsapp', 'sandbox_messenger')`).run();
    db.prepare(`UPDATE messages SET provider = 'sandbox_sms' WHERE provider IN ('sandbox_instagram', 'sandbox_telegram')`).run();
    db.prepare(`UPDATE outbound_messages SET channel = 'GMAIL' WHERE channel IN ('WHATSAPP', 'MESSENGER')`).run();
    db.prepare(`UPDATE outbound_messages SET channel = 'SMS' WHERE channel IN ('INSTAGRAM', 'TELEGRAM')`).run();
    db.prepare(`UPDATE business_memories SET source_reference = 'Confirmed on Gmail thread conv_elena_gm' WHERE id = 'mem_3'`).run();
    db.prepare(`UPDATE action_ledger SET payload_summary = 'Sent simulated Gmail confirmation & thank-you for ORD-1001' WHERE id = 'act_3'`).run();
  });

  tx();
}

export function resetDemoData(db: Database.Database): void {
  // Preserve claimed owner password hash and active auth sessions during demo data reset
  const existingOwner = db
    .prepare('SELECT password_hash FROM users WHERE id = ?')
    .get('usr_owner_ns') as { password_hash: string | null } | undefined;
  const savedHash = existingOwner?.password_hash ?? null;

  const activeSessions = db
    .prepare('SELECT * FROM auth_sessions WHERE business_id = ?')
    .all(NORTHSTAR_BUSINESS_ID) as Array<{
    token_hash: string;
    user_id: string;
    business_id: string;
    role: string;
    expires_at: string;
    created_at: string;
  }>;

  const tx = db.transaction(() => {
    db.exec(`
      DELETE FROM outbound_messages;
      DELETE FROM queued_actions;
      DELETE FROM action_ledger;
      DELETE FROM ripple_events;
      DELETE FROM business_memories;
      DELETE FROM supplier_deliveries;
      DELETE FROM suppliers;
      DELETE FROM messages;
      DELETE FROM conversations;
      DELETE FROM inventory_movements;
      DELETE FROM order_items;
      DELETE FROM orders;
      DELETE FROM products;
      DELETE FROM customer_identities;
      DELETE FROM customers;
      DELETE FROM integration_connections;
      DELETE FROM system_safety_state;
      DELETE FROM auth_sessions;
      DELETE FROM users;
      DELETE FROM businesses;
    `);
    seedAllDemoData(db, true);

    if (savedHash) {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(savedHash, 'usr_owner_ns');
    }
    const insertSession = db.prepare(`
      INSERT OR IGNORE INTO auth_sessions (token_hash, user_id, business_id, role, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const s of activeSessions) {
      insertSession.run(s.token_hash, s.user_id, s.business_id, s.role, s.expires_at, s.created_at);
    }
  });

  tx();
}

function seedAllDemoData(db: Database.Database, insideTx: boolean): void {
  const run = () => {
    const createdAt = hoursAgo(72);

    // 1. Businesses (Primary Demo: NORTHSTAR SUPPLIES + Secondary Tenant for isolation tests)
    db.prepare(`
      INSERT INTO businesses (id, name, currency, timezone, policies, is_synthetic_demo, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      NORTHSTAR_BUSINESS_ID,
      'NORTHSTAR SUPPLIES',
      'INR',
      'Asia/Kolkata',
      JSON.stringify(DEFAULT_POLICIES),
      1,
      createdAt
    );

    db.prepare(`
      INSERT INTO businesses (id, name, currency, timezone, policies, is_synthetic_demo, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      BEACON_BUSINESS_ID,
      'BEACON OFFICE CO.',
      'INR',
      'Asia/Kolkata',
      JSON.stringify(DEFAULT_POLICIES),
      1,
      createdAt
    );

    // 2. Users
    const insertUser = db.prepare(`
      INSERT INTO users (id, business_id, name, email, role, password_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertUser.run('usr_owner_ns', NORTHSTAR_BUSINESS_ID, 'Claire Donovan', 'owner@northstarsupplies.example', 'OWNER', null, createdAt);
    insertUser.run('usr_operator_ns', NORTHSTAR_BUSINESS_ID, 'Samir Patel', 'ops@northstarsupplies.example', 'OPERATOR', null, createdAt);
    insertUser.run('usr_viewer_ns', NORTHSTAR_BUSINESS_ID, 'Hannah Brooks', 'audit@northstarsupplies.example', 'VIEWER', null, createdAt);
    insertUser.run('usr_owner_bc', BEACON_BUSINESS_ID, 'Jordan Blake', 'owner@beaconoffice.example', 'OWNER', null, createdAt);

    // 3. System Safety State
    db.prepare(`
      INSERT INTO system_safety_state (business_id, execution_mode, emergency_stop, changed_by, changed_at, reason)
      VALUES (?, 'NORMAL', 0, 'usr_owner_ns', ?, 'Initial synthetic workspace policy configuration')
    `).run(NORTHSTAR_BUSINESS_ID, createdAt);

    db.prepare(`
      INSERT INTO system_safety_state (business_id, execution_mode, emergency_stop, changed_by, changed_at, reason)
      VALUES (?, 'NORMAL', 0, 'usr_owner_bc', ?, 'Initial configuration')
    `).run(BEACON_BUSINESS_ID, createdAt);

    // 4. Products (NORTHSTAR SUPPLIES catalogue in INR)
    const insertProduct = db.prepare(`
      INSERT INTO products (id, business_id, sku, name, description, price, currency, physical_stock, reserved_stock, reorder_level, active)
      VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, 1)
    `);
    insertProduct.run('prod_nb101', NORTHSTAR_BUSINESS_ID, 'NB-101', 'Premium Notebook', 'Hardcover A5 archival ruled notebook, 240 pages, fountain-pen grade paper', 450.0, 60, 15, 20);
    insertProduct.run('prod_pn205', NORTHSTAR_BUSINESS_ID, 'PN-205', 'Blue Ballpoint Pen', 'Precision 0.7mm anodized barrel ballpoint pen, archival blue ink', 75.0, 120, 20, 30);
    insertProduct.run('prod_do310', NORTHSTAR_BUSINESS_ID, 'DO-310', 'Desk Organizer', 'Modular matte steel desktop organizer with 6 compartments and cable tray', 1250.0, 18, 12, 10);
    insertProduct.run('prod_wm420', NORTHSTAR_BUSINESS_ID, 'WM-420', 'Wireless Mouse', 'Ergonomic dual-mode Bluetooth & 2.4GHz silent wireless mouse', 1650.0, 25, 10, 10);
    insertProduct.run('prod_pp550', NORTHSTAR_BUSINESS_ID, 'PP-550', 'Office Paper Pack', 'FSC-certified 500-sheet bright white 90gsm laser & inkjet paper ream', 550.0, 80, 10, 25);

    // Isolated tenant product
    insertProduct.run('prod_bc_01', BEACON_BUSINESS_ID, 'BC-900', 'Beacon Executive Folder', 'Confidential tenant product', 650.0, 50, 0, 10);

    // 5. Customers & Multi-Channel Identities
    const insertCustomer = db.prepare(`
      INSERT INTO customers (id, business_id, name, email, phone, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertCustomer.run('cust_elena', NORTHSTAR_BUSINESS_ID, 'Elena Vance', 'elena@vancearch.example', '+14155550142', 'ACTIVE', createdAt);
    insertCustomer.run('cust_marcus', NORTHSTAR_BUSINESS_ID, 'Marcus Sterling', 'marcus@sterlinglog.example', '+14155550165', 'ACTIVE', createdAt);
    insertCustomer.run('cust_priya', NORTHSTAR_BUSINESS_ID, 'Priya Nair', 'priya@brightline.example', '+14155550188', 'ACTIVE', createdAt);
    insertCustomer.run('cust_david', NORTHSTAR_BUSINESS_ID, 'David Chen', 'dchen@harborlegal.example', '+14155550171', 'ACTIVE', createdAt);
    insertCustomer.run('cust_amara', NORTHSTAR_BUSINESS_ID, 'Amara Okafor', 'amara@redwoodclinic.example', '+14155550199', 'ACTIVE', createdAt);
    // Two distinct customers with identical names to verify non-merging ambiguity safety
    insertCustomer.run('cust_alex_1', NORTHSTAR_BUSINESS_ID, 'Alex Rivera', 'alex@westcoastlabs.example', '+14155550211', 'ACTIVE', createdAt);
    insertCustomer.run('cust_alex_2', NORTHSTAR_BUSINESS_ID, 'Alex Rivera', 'arivera@metroevents.example', '+14155550222', 'ACTIVE', createdAt);
    // Beacon isolated customer
    insertCustomer.run('cust_bc_1', BEACON_BUSINESS_ID, 'Private Beacon Client', 'client@beaconprivate.example', '+12125550100', 'ACTIVE', createdAt);

    const insertIdent = db.prepare(`
      INSERT INTO customer_identities (id, business_id, customer_id, channel, external_identity, verification_status, source)
      VALUES (?, ?, ?, ?, ?, 'VERIFIED', ?)
    `);
    insertIdent.run('cid_2', NORTHSTAR_BUSINESS_ID, 'cust_elena', 'GMAIL', 'elena@vancearch.example', 'Verified purchase order email');
    insertIdent.run('cid_3', NORTHSTAR_BUSINESS_ID, 'cust_elena', 'SMS', '+14155550142', 'Verified mobile number');
    insertIdent.run('cid_4', NORTHSTAR_BUSINESS_ID, 'cust_marcus', 'GMAIL', 'marcus@sterlinglog.example', 'Verified account email');
    insertIdent.run('cid_5', NORTHSTAR_BUSINESS_ID, 'cust_marcus', 'SMS', '+14155550165', 'Verified mobile number');
    insertIdent.run('cid_6', NORTHSTAR_BUSINESS_ID, 'cust_priya', 'GMAIL', 'priya@brightline.example', 'Verified studio procurement email');
    insertIdent.run('cid_7', NORTHSTAR_BUSINESS_ID, 'cust_priya', 'SMS', '+14155550188', 'Verified mobile number');
    insertIdent.run('cid_8', NORTHSTAR_BUSINESS_ID, 'cust_david', 'SMS', '+14155550171', 'Verified mobile number');
    insertIdent.run('cid_9', NORTHSTAR_BUSINESS_ID, 'cust_david', 'GMAIL', 'dchen@harborlegal.example', 'Verified email');
    insertIdent.run('cid_10', NORTHSTAR_BUSINESS_ID, 'cust_amara', 'SMS', '+14155550199', 'Verified SMS');
    insertIdent.run('cid_11', NORTHSTAR_BUSINESS_ID, 'cust_amara', 'GMAIL', 'amara@redwoodclinic.example', 'Verified clinic email');

    // 6. Historical & Active Orders (reserved stock sums match product reserved_stock exactly)
    const insertOrder = db.prepare(`
      INSERT INTO orders (
        id, business_id, customer_id, order_number, status, subtotal, total, currency,
        source_channel, requested_delivery_date, tracking_number, receipt_confirmed_at,
        receipt_confirmation_text, reservation_active, idempotency_fingerprint, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // ORD-1001: 10 NB-101 (₹4,500) + 20 PN-205 (₹1,500) = ₹6,000
    insertOrder.run(
      'ord_1001', NORTHSTAR_BUSINESS_ID, 'cust_elena', 'ORD-1001', 'CONFIRMED', 6000.0, 6000.0,
      'GMAIL', daysFromNow(1), null, null, null, 1, 'seed_ord_1001',
      'Morning delivery preferred per verified Business Memory', hoursAgo(18), hoursAgo(18)
    );
    // ORD-1002: 5 NB-101 (₹2,250) + 8 DO-310 (₹10,000) = ₹12,250
    insertOrder.run(
      'ord_1002', NORTHSTAR_BUSINESS_ID, 'cust_marcus', 'ORD-1002', 'PROCESSING', 12250.0, 12250.0,
      'GMAIL', daysFromNow(2), null, null, null, 1, 'seed_ord_1002',
      'Bi-weekly office replenishment', hoursAgo(14), hoursAgo(12)
    );
    // ORD-1003: 4 DO-310 (₹5,000) + 10 WM-420 (₹16,500) = ₹21,500
    insertOrder.run(
      'ord_1003', NORTHSTAR_BUSINESS_ID, 'cust_priya', 'ORD-1003', 'AWAITING_APPROVAL', 21500.0, 21500.0,
      'SMS', daysFromNow(3), null, null, null, 1, 'seed_ord_1003',
      'Flagged due to DO-310 low available stock threshold', hoursAgo(8), hoursAgo(8)
    );
    // ORD-1004: 10 PP-550 (₹5,500)
    insertOrder.run(
      'ord_1004', NORTHSTAR_BUSINESS_ID, 'cust_david', 'ORD-1004', 'DISPATCHED', 5500.0, 5500.0,
      'GMAIL', daysFromNow(0), 'NS-TRK-88412', null, null, 1, 'seed_ord_1004',
      'Dispatched via regional courier', hoursAgo(28), hoursAgo(6)
    );
    // ORD-1005: 15 PP-550 (₹8,250) — Delivered & Customer Receipt Confirmed (reservation_active = 0)
    insertOrder.run(
      'ord_1005', NORTHSTAR_BUSINESS_ID, 'cust_amara', 'ORD-1005', 'CUSTOMER_RECEIPT_CONFIRMED', 8250.0, 8250.0,
      'SMS', daysFromNow(-2), 'NS-TRK-87901', hoursAgo(22), 'Received all 15 packs, thank you!', 0, 'seed_ord_1005',
      'Completed and receipt confirmed via SMS', hoursAgo(50), hoursAgo(22)
    );

    const insertItem = db.prepare(`
      INSERT INTO order_items (id, order_id, product_id, sku, quantity, unit_price, line_total)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertItem.run('oi_1', 'ord_1001', 'prod_nb101', 'NB-101', 10, 450.0, 4500.0);
    insertItem.run('oi_2', 'ord_1001', 'prod_pn205', 'PN-205', 20, 75.0, 1500.0);
    insertItem.run('oi_3', 'ord_1002', 'prod_nb101', 'NB-101', 5, 450.0, 2250.0);
    insertItem.run('oi_4', 'ord_1002', 'prod_do310', 'DO-310', 8, 1250.0, 10000.0);
    insertItem.run('oi_5', 'ord_1003', 'prod_do310', 'DO-310', 4, 1250.0, 5000.0);
    insertItem.run('oi_6', 'ord_1003', 'prod_wm420', 'WM-420', 10, 1650.0, 16500.0);
    insertItem.run('oi_7', 'ord_1004', 'prod_pp550', 'PP-550', 10, 550.0, 5500.0);
    insertItem.run('oi_8', 'ord_1005', 'prod_pp550', 'PP-550', 15, 550.0, 8250.0);

    // 7. Inventory Movements
    const insertMove = db.prepare(`
      INSERT INTO inventory_movements (id, business_id, product_id, order_id, movement_type, quantity, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertMove.run('mv_1', NORTHSTAR_BUSINESS_ID, 'prod_nb101', null, 'RECEIPT', 60, 'Opening warehouse stock count', hoursAgo(70));
    insertMove.run('mv_2', NORTHSTAR_BUSINESS_ID, 'prod_pn205', null, 'RECEIPT', 120, 'Opening warehouse stock count', hoursAgo(70));
    insertMove.run('mv_3', NORTHSTAR_BUSINESS_ID, 'prod_do310', null, 'RECEIPT', 18, 'Opening warehouse stock count', hoursAgo(70));
    insertMove.run('mv_4', NORTHSTAR_BUSINESS_ID, 'prod_wm420', null, 'RECEIPT', 25, 'Opening warehouse stock count', hoursAgo(70));
    insertMove.run('mv_5', NORTHSTAR_BUSINESS_ID, 'prod_pp550', null, 'RECEIPT', 95, 'Opening warehouse stock count', hoursAgo(70));
    insertMove.run('mv_6', NORTHSTAR_BUSINESS_ID, 'prod_pp550', 'ord_1005', 'DISPATCH', -15, 'Dispatched for ORD-1005', hoursAgo(40));
    insertMove.run('mv_7', NORTHSTAR_BUSINESS_ID, 'prod_nb101', 'ord_1001', 'RESERVATION', 10, 'Atomic reservation for ORD-1001', hoursAgo(18));
    insertMove.run('mv_8', NORTHSTAR_BUSINESS_ID, 'prod_pn205', 'ord_1001', 'RESERVATION', 20, 'Atomic reservation for ORD-1001', hoursAgo(18));
    insertMove.run('mv_9', NORTHSTAR_BUSINESS_ID, 'prod_nb101', 'ord_1002', 'RESERVATION', 5, 'Atomic reservation for ORD-1002', hoursAgo(14));
    insertMove.run('mv_10', NORTHSTAR_BUSINESS_ID, 'prod_do310', 'ord_1002', 'RESERVATION', 8, 'Atomic reservation for ORD-1002', hoursAgo(14));
    insertMove.run('mv_11', NORTHSTAR_BUSINESS_ID, 'prod_do310', 'ord_1003', 'RESERVATION', 4, 'Atomic reservation for ORD-1003', hoursAgo(8));
    insertMove.run('mv_12', NORTHSTAR_BUSINESS_ID, 'prod_wm420', 'ord_1003', 'RESERVATION', 10, 'Atomic reservation for ORD-1003', hoursAgo(8));
    insertMove.run('mv_13', NORTHSTAR_BUSINESS_ID, 'prod_pp550', 'ord_1004', 'RESERVATION', 10, 'Atomic reservation for ORD-1004', hoursAgo(28));

    // 8. Supplier & Deliveries
    db.prepare(`
      INSERT INTO suppliers (id, business_id, name, contact_details, status)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      'sup_apex',
      NORTHSTAR_BUSINESS_ID,
      'Apex Paper & Goods Ltd.',
      'dispatch@apexpaper.example · +1-503-555-0194',
      'DELAYED'
    );

    const insertDeliv = db.prepare(`
      INSERT INTO supplier_deliveries (id, business_id, supplier_id, product_id, expected_quantity, expected_delivery_date, actual_delivery_date, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertDeliv.run('sdel_1', NORTHSTAR_BUSINESS_ID, 'sup_apex', 'prod_do310', 40, daysFromNow(-1), null, 'DELAYED');
    insertDeliv.run('sdel_2', NORTHSTAR_BUSINESS_ID, 'sup_apex', 'prod_nb101', 100, daysFromNow(3), null, 'SCHEDULED');

    // 9. Conversations & Messages (Unified Inbox: Gmail & Twilio SMS)
    const insertConv = db.prepare(`
      INSERT INTO conversations (id, business_id, customer_id, channel, external_conversation_id, status, handling_mode, unread_count, associated_order_id, is_simulated, last_message_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    insertConv.run('conv_elena_gm', NORTHSTAR_BUSINESS_ID, 'cust_elena', 'GMAIL', 'gmail_thread_elena', 'OPEN', 'AI_AUTONOMOUS', 0, 'ord_1001', hoursAgo(18));
    insertConv.run('conv_marcus_gm', NORTHSTAR_BUSINESS_ID, 'cust_marcus', 'GMAIL', 'gmail_thread_marcus', 'OPEN', 'AI_AUTONOMOUS', 0, 'ord_1002', hoursAgo(14));
    insertConv.run('conv_priya_sms', NORTHSTAR_BUSINESS_ID, 'cust_priya', 'SMS', 'sms_thread_priya', 'NEEDS_ATTENTION', 'AI_AUTONOMOUS', 1, 'ord_1003', hoursAgo(8));
    insertConv.run('conv_david_gm', NORTHSTAR_BUSINESS_ID, 'cust_david', 'GMAIL', 'gmail_thread_david', 'OPEN', 'AI_AUTONOMOUS', 0, 'ord_1004', hoursAgo(6));
    insertConv.run('conv_amara_sms', NORTHSTAR_BUSINESS_ID, 'cust_amara', 'SMS', 'sms_thread_amara', 'RESOLVED', 'AI_AUTONOMOUS', 0, 'ord_1005', hoursAgo(22));

    const insertMsg = db.prepare(`
      INSERT INTO messages (id, business_id, conversation_id, provider, external_message_id, direction, message_type, content, attachments, processing_status, correlation_id, is_simulated, interpretation_json, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, 'TEXT', ?, '[]', ?, ?, 1, ?, ?)
    `);

    insertMsg.run(
      'msg_1', NORTHSTAR_BUSINESS_ID, 'conv_elena_gm', 'sandbox_gmail', 'sim_gm_1001', 'INBOUND',
      'Hi Northstar! Can we get 10 premium notebooks and 20 blue pens for tomorrow morning?',
      'PROCESSED', 'corr_seed_1001',
      JSON.stringify({
        intent: 'NEW_ORDER',
        customer_candidates: ['Elena Vance'],
        products: ['Premium Notebook', 'Blue Ballpoint Pen'],
        skus: ['NB-101', 'PN-205'],
        quantities: [10, 20],
        order_reference: null,
        requested_delivery_date: daysFromNow(1),
        requested_modifications: null,
        missing_information: [],
        confidence: 0.97,
        recommended_action: 'ORDER_CREATE',
        requires_human_approval: false,
        explanation: 'Clear multi-product order from verified Gmail customer Elena Vance with stock available.',
      }),
      hoursAgo(18)
    );
    insertMsg.run(
      'msg_2', NORTHSTAR_BUSINESS_ID, 'conv_elena_gm', 'sandbox_gmail', 'sim_gm_1001_out', 'OUTBOUND',
      'Order ORD-1001 confirmed: 10 × Premium Notebook (NB-101) and 20 × Blue Ballpoint Pen (PN-205). Total: ₹6,000.00 INR. Thank you for ordering with NORTHSTAR SUPPLIES!',
      'PROCESSED', 'corr_seed_1001', null, hoursAgo(17.99)
    );

    insertMsg.run(
      'msg_3', NORTHSTAR_BUSINESS_ID, 'conv_marcus_gm', 'sandbox_gmail', 'sim_gm_1002', 'INBOUND',
      'Please prepare our bi-weekly order: 5 exec pads and 8 desk organizers (DO-310).',
      'PROCESSED', 'corr_seed_1002',
      JSON.stringify({
        intent: 'NEW_ORDER',
        customer_candidates: ['Marcus Sterling'],
        products: ['Premium Notebook', 'Desk Organizer'],
        skus: ['NB-101', 'DO-310'],
        quantities: [5, 8],
        order_reference: null,
        requested_delivery_date: daysFromNow(2),
        requested_modifications: null,
        missing_information: [],
        confidence: 0.94,
        recommended_action: 'ORDER_CREATE',
        requires_human_approval: false,
        explanation: 'Matched alias "exec pads" to NB-101 via verified Business Memory.',
      }),
      hoursAgo(14)
    );

    insertMsg.run(
      'msg_4', NORTHSTAR_BUSINESS_ID, 'conv_priya_sms', 'sandbox_sms', 'sim_sms_1003', 'INBOUND',
      'Hey! Need 4 Desk Organizers and 10 Wireless Mice for our studio expansion.',
      'NEEDS_ATTENTION', 'corr_seed_1003',
      JSON.stringify({
        intent: 'NEW_ORDER',
        customer_candidates: ['Priya Nair'],
        products: ['Desk Organizer', 'Wireless Mouse'],
        skus: ['DO-310', 'WM-420'],
        quantities: [4, 10],
        order_reference: null,
        requested_delivery_date: daysFromNow(3),
        requested_modifications: null,
        missing_information: [],
        confidence: 0.93,
        recommended_action: 'ORDER_CREATE',
        requires_human_approval: true,
        explanation: 'DO-310 available stock falls below reorder level (6 remaining) with supplier delivery delayed.',
      }),
      hoursAgo(8)
    );

    insertMsg.run(
      'msg_5', NORTHSTAR_BUSINESS_ID, 'conv_david_gm', 'sandbox_gmail', 'sim_gm_1004', 'INBOUND',
      'Order 10 Office Paper Packs (PP-550) please.',
      'PROCESSED', 'corr_seed_1004', null, hoursAgo(28)
    );
    insertMsg.run(
      'msg_6', NORTHSTAR_BUSINESS_ID, 'conv_david_gm', 'sandbox_gmail', 'sim_gm_1004_out', 'OUTBOUND',
      'Your order ORD-1004 (10 × Office Paper Pack) has been dispatched. Verified tracking: NS-TRK-88412.',
      'PROCESSED', 'corr_seed_1004', null, hoursAgo(6)
    );

    insertMsg.run(
      'msg_7', NORTHSTAR_BUSINESS_ID, 'conv_amara_sms', 'sandbox_sms', 'sim_sms_1005', 'INBOUND',
      'Received all 15 packs, thank you!',
      'PROCESSED', 'corr_seed_1005',
      JSON.stringify({
        intent: 'RECEIPT_CONFIRMATION',
        customer_candidates: ['Amara Okafor'],
        products: [],
        skus: [],
        quantities: [],
        order_reference: 'ORD-1005',
        requested_delivery_date: null,
        requested_modifications: null,
        missing_information: [],
        confidence: 0.98,
        recommended_action: 'RECEIPT_CONFIRM',
        requires_human_approval: false,
        explanation: 'Customer explicitly confirmed physical receipt of order ORD-1005.',
      }),
      hoursAgo(22)
    );

    // 10. Business Memory (with explicit provenance & verification statuses)
    const insertMem = db.prepare(`
      INSERT INTO business_memories (id, business_id, memory_type, subject, content, source_reference, confidence, verification_status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertMem.run('mem_1', NORTHSTAR_BUSINESS_ID, 'PRODUCT_ALIAS', 'exec pads', 'Maps alias "exec pads" to SKU NB-101 (Premium Notebook)', 'Verified by Claire Donovan from ORD-1002 & historical Gmail POs', 0.99, 'VERIFIED_FACT', hoursAgo(60));
    insertMem.run('mem_2', NORTHSTAR_BUSINESS_ID, 'PRODUCT_ALIAS', 'clicky blue pens', 'Maps alias "clicky blue pens" to SKU PN-205 (Blue Ballpoint Pen)', 'Verified by operations team from customer catalogue mapping', 0.98, 'VERIFIED_FACT', hoursAgo(55));
    insertMem.run('mem_3', NORTHSTAR_BUSINESS_ID, 'CUSTOMER_PREFERENCE', 'Elena Vance', 'Prefers morning delivery windows (09:00–12:00) and consolidated eco-packaging', 'Confirmed on Gmail thread conv_elena_gm', 0.95, 'VERIFIED_FACT', hoursAgo(48));
    insertMem.run('mem_4', NORTHSTAR_BUSINESS_ID, 'ORDERING_PATTERN', 'Marcus Sterling', 'Reorders NB-101 (5–15 units) and DO-310 (5–10 units) approximately every 14 days', 'Observed across 4 historical orders for Sterling Logistics', 0.88, 'OBSERVED_PATTERN', hoursAgo(30));
    insertMem.run('mem_5', NORTHSTAR_BUSINESS_ID, 'APPROVED_POLICY', 'High-Value Order Approval', 'Orders exceeding ₹50,000 INR or triggering stock shortages require human approval before confirmation', 'Northstar Supplies Policy Handbook v2', 1.0, 'VERIFIED_FACT', hoursAgo(72));
    insertMem.run('mem_6', NORTHSTAR_BUSINESS_ID, 'SUPPLIER_RELIABILITY', 'Apex Paper & Goods Ltd.', 'Two recent replenishment shipments for DO-310 slipped past expected delivery date', 'Inferred from supplier_deliveries sdel_1 and prior receiving log', 0.76, 'MODEL_INFERENCE', hoursAgo(10));
    insertMem.run('mem_7', NORTHSTAR_BUSINESS_ID, 'PRODUCT_ALIAS', 'desk caddy', 'Suggested mapping for phrase "desk caddy" to SKU DO-310 (Desk Organizer)', 'Extracted from unverified customer inquiry; pending human review', 0.68, 'UNVERIFIED_SUGGESTION', hoursAgo(5));

    // 11. RIPPLE Events (grounded in real database relationships)
    const insertRipple = db.prepare(`
      INSERT INTO ripple_events (id, business_id, trigger_event, affected_entity, affected_entity_id, impact_type, evidence, explanation, recommended_action, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertRipple.run(
      'rip_1', NORTHSTAR_BUSINESS_ID,
      'Supplier delivery sdel_1 delayed for DO-310 (40 units from Apex Paper & Goods Ltd.)',
      'PRODUCT', 'prod_do310', 'SUPPLIER_DELAY',
      JSON.stringify({
        supplier_delivery_id: 'sdel_1',
        supplier_name: 'Apex Paper & Goods Ltd.',
        sku: 'DO-310',
        expected_quantity: 40,
        available_stock: 6,
        reorder_level: 10,
        affected_orders: [
          { order_number: 'ORD-1002', customer: 'Marcus Sterling', quantity: 8, status: 'PROCESSING' },
          { order_number: 'ORD-1003', customer: 'Priya Nair', quantity: 4, status: 'AWAITING_APPROVAL' },
        ],
      }),
      'Replenishment of 40 × DO-310 is delayed. Only 6 unreserved units remain (below reorder threshold of 10), exposing ORD-1002 and ORD-1003 commitments to fulfillment risk if additional demand arrives.',
      'Review ORD-1003 before confirming; request confirmed ETA from Apex Paper & Goods Ltd. without inventing a new delivery date for customers.',
      'OPEN', hoursAgo(7)
    );
    insertRipple.run(
      'rip_2', NORTHSTAR_BUSINESS_ID,
      'Low stock threshold reached on DO-310 after ORD-1003 reservation',
      'ORDER', 'ord_1003', 'STOCK_SHORTAGE',
      JSON.stringify({
        sku: 'DO-310',
        physical_stock: 18,
        reserved_stock: 12,
        available_stock: 6,
        reorder_level: 10,
        affected_customers: ['Marcus Sterling', 'Priya Nair'],
      }),
      'Available stock for Desk Organizer (DO-310) dropped to 6 units (threshold: 10). Any new order exceeding 6 units will trigger a shortage.',
      'Hold new autonomous commitments above 6 units for DO-310 and monitor supplier replenishment sdel_1.',
      'OPEN', hoursAgo(8)
    );

    // 12. Action Ledger (authentic records matching seeded operations)
    const insertLedger = db.prepare(`
      INSERT INTO action_ledger (id, business_id, action_type, action_status, requested_by, target_reference, payload_summary, authorization_result, failure_reason, correlation_id, created_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertLedger.run('act_1', NORTHSTAR_BUSINESS_ID, 'ORDER_CREATE', 'EXECUTED', 'AI_AGENT', 'ORD-1001', 'Created order ORD-1001 for Elena Vance (₹6,000.00)', 'AUTHORIZED_NORMAL_POLICY', null, 'corr_seed_1001', hoursAgo(18), hoursAgo(18));
    insertLedger.run('act_2', NORTHSTAR_BUSINESS_ID, 'INVENTORY_RESERVE', 'EXECUTED', 'AI_AGENT', 'ORD-1001', 'Reserved 10×NB-101, 20×PN-205 atomically', 'AUTHORIZED_NORMAL_POLICY', null, 'corr_seed_1001', hoursAgo(18), hoursAgo(18));
    insertLedger.run('act_3', NORTHSTAR_BUSINESS_ID, 'OUTBOUND_MESSAGE_SEND', 'EXECUTED', 'AI_AGENT', 'conv_elena_gm', 'Sent simulated Gmail confirmation & thank-you for ORD-1001', 'AUTHORIZED_NORMAL_POLICY', null, 'corr_seed_1001', hoursAgo(18), hoursAgo(17.99));
    insertLedger.run('act_4', NORTHSTAR_BUSINESS_ID, 'ORDER_CREATE', 'EXECUTED', 'AI_AGENT', 'ORD-1002', 'Created order ORD-1002 for Marcus Sterling (₹12,250.00)', 'AUTHORIZED_NORMAL_POLICY', null, 'corr_seed_1002', hoursAgo(14), hoursAgo(14));
    insertLedger.run('act_5', NORTHSTAR_BUSINESS_ID, 'ORDER_CREATE', 'AWAITING_APPROVAL', 'AI_AGENT', 'ORD-1003', 'Proposed ORD-1003 for Priya Nair (₹21,500.00) flagged for low stock review', 'REQUIRES_HUMAN_APPROVAL', null, 'corr_seed_1003', hoursAgo(8), null);
    insertLedger.run('act_6', NORTHSTAR_BUSINESS_ID, 'DISPATCH_SCHEDULE', 'EXECUTED', 'HUMAN:usr_operator_ns', 'ORD-1004', 'Dispatched ORD-1004 with tracking NS-TRK-88412', 'AUTHORIZED_HUMAN', null, 'corr_seed_1004', hoursAgo(6), hoursAgo(6));
    insertLedger.run('act_7', NORTHSTAR_BUSINESS_ID, 'RECEIPT_CONFIRM', 'EXECUTED', 'AI_AGENT', 'ORD-1005', 'Recorded customer receipt confirmation from SMS reply', 'AUTHORIZED_NORMAL_POLICY', null, 'corr_seed_1005', hoursAgo(22), hoursAgo(22));

    // 13. Outbound Messages (Matching seeded sent messages)
    const insertOut = db.prepare(`
      INSERT INTO outbound_messages (id, business_id, conversation_id, channel, recipient, content, status, idempotency_key, provider_message_id, is_simulated, created_at, sent_at)
      VALUES (?, ?, ?, ?, ?, ?, 'SIMULATED', ?, ?, 1, ?, ?)
    `);
    insertOut.run('out_1', NORTHSTAR_BUSINESS_ID, 'conv_elena_gm', 'GMAIL', 'elena@vancearch.example', 'Order ORD-1001 confirmed: 10 × Premium Notebook (NB-101) and 20 × Blue Ballpoint Pen (PN-205). Total: ₹6,000.00 INR. Thank you for ordering with NORTHSTAR SUPPLIES!', 'idem_seed_1001', 'sim_gm_1001_out', hoursAgo(18), hoursAgo(17.99));
    insertOut.run('out_2', NORTHSTAR_BUSINESS_ID, 'conv_david_gm', 'GMAIL', 'dchen@harborlegal.example', 'Your order ORD-1004 (10 × Office Paper Pack) has been dispatched. Verified tracking: NS-TRK-88412.', 'idem_seed_1004', 'sim_gm_1004_out', hoursAgo(6), hoursAgo(6));

    // 14. Integration Connections (Active: Sandbox, Gmail OAuth 2.0, Twilio SMS, Generic Webhook)
    const insertConn = db.prepare(`
      INSERT INTO integration_connections (
        id, business_id, provider, channel, display_name, connection_status,
        external_account_id, signing_secret_ref, configuration_metadata, capabilities, last_verified_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertConn.run(
      'ic_sandbox',
      NORTHSTAR_BUSINESS_ID,
      'sandbox',
      'GMAIL',
      'Multi-Channel Sandbox (SIMULATED)',
      'SIMULATED',
      'sandbox_northstar',
      null,
      JSON.stringify({ channels: ['GMAIL', 'SMS'] }),
      JSON.stringify({
        inbound_webhooks: true,
        outbound_messages: true,
        threading: true,
        attachments: true,
        delivery_callbacks: true,
        template_window_enforced: false,
        oauth_required: false,
        simulated_only: true,
      }),
      createdAt
    );
    insertConn.run(
      'ic_gmail',
      NORTHSTAR_BUSINESS_ID,
      'gmail',
      'GMAIL',
      'Gmail (Official OAuth 2.0 API)',
      'NOT_CONFIGURED',
      process.env.GMAIL_USER_EMAIL?.trim() || null,
      'GMAIL_PUBSUB_AUDIENCE',
      JSON.stringify({ scope: 'gmail.readonly, gmail.send', webhook_path: '/api/webhooks/gmail' }),
      JSON.stringify({
        inbound_webhooks: true,
        outbound_messages: true,
        threading: true,
        attachments: true,
        delivery_callbacks: false,
        template_window_enforced: false,
        oauth_required: true,
        simulated_only: false,
      }),
      null
    );
    insertConn.run(
      'ic_twilio',
      NORTHSTAR_BUSINESS_ID,
      'twilio_sms',
      'SMS',
      'Twilio Programmable SMS',
      'NOT_CONFIGURED',
      process.env.TWILIO_ACCOUNT_SID?.trim() || null,
      'TWILIO_AUTH_TOKEN',
      JSON.stringify({
        webhook_path: '/api/webhooks/twilio',
        phone_number: process.env.TWILIO_PHONE_NUMBER?.trim() || null,
      }),
      JSON.stringify({
        inbound_webhooks: true,
        outbound_messages: true,
        threading: false,
        attachments: true,
        delivery_callbacks: true,
        template_window_enforced: false,
        oauth_required: false,
        simulated_only: false,
      }),
      null
    );
    insertConn.run(
      'ic_webhook',
      NORTHSTAR_BUSINESS_ID,
      'generic_webhook',
      'WEBHOOK',
      'Generic Authenticated Webhook',
      'NOT_CONFIGURED',
      process.env.GENERIC_WEBHOOK_ACCOUNT_ID?.trim() || null,
      'GENERIC_WEBHOOK_SECRET',
      JSON.stringify({ webhook_path: '/api/webhooks/generic', signature_header: 'X-OrderDesk-Signature' }),
      JSON.stringify({
        inbound_webhooks: true,
        outbound_messages: false,
        threading: true,
        attachments: true,
        delivery_callbacks: false,
        template_window_enforced: false,
        oauth_required: false,
        simulated_only: false,
      }),
      null
    );
  };

  if (insideTx) {
    run();
  } else {
    const tx = db.transaction(run);
    tx();
  }
}
