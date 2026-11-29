import type Database from 'better-sqlite3';
import crypto from 'crypto';
import type { InventoryMovement, Product, Supplier, SupplierDelivery } from '../../shared/types.js';

interface RawProductRow {
  id: string;
  business_id: string;
  sku: string;
  name: string;
  description: string;
  price: number;
  currency: string;
  physical_stock: number;
  reserved_stock: number;
  reorder_level: number;
  active: number;
}

function hydrateProduct(row: RawProductRow): Product {
  const available = row.physical_stock - row.reserved_stock;
  return {
    id: row.id,
    business_id: row.business_id,
    sku: row.sku,
    name: row.name,
    description: row.description,
    price: row.price,
    currency: row.currency,
    physical_stock: row.physical_stock,
    reserved_stock: row.reserved_stock,
    available_stock: available,
    reorder_level: row.reorder_level,
    active: row.active === 1,
    low_stock: available <= row.reorder_level,
  };
}

export function listProducts(db: Database.Database, businessId: string, search?: string): Product[] {
  let rows: RawProductRow[];
  if (search && search.trim()) {
    const q = `%${search.trim()}%`;
    rows = db
      .prepare(
        `SELECT * FROM products
         WHERE business_id = ? AND (sku LIKE ? OR name LIKE ? OR description LIKE ?)
         ORDER BY sku ASC`
      )
      .all(businessId, q, q, q) as RawProductRow[];
  } else {
    rows = db
      .prepare('SELECT * FROM products WHERE business_id = ? ORDER BY sku ASC')
      .all(businessId) as RawProductRow[];
  }
  return rows.map(hydrateProduct);
}

export function getProductById(db: Database.Database, businessId: string, productId: string): Product | null {
  const row = db
    .prepare('SELECT * FROM products WHERE business_id = ? AND id = ?')
    .get(businessId, productId) as RawProductRow | undefined;
  return row ? hydrateProduct(row) : null;
}

export function getProductBySku(db: Database.Database, businessId: string, sku: string): Product | null {
  const row = db
    .prepare('SELECT * FROM products WHERE business_id = ? AND UPPER(sku) = UPPER(?)')
    .get(businessId, sku.trim()) as RawProductRow | undefined;
  return row ? hydrateProduct(row) : null;
}

export function getDependentOrdersForProduct(db: Database.Database, businessId: string, productId: string) {
  return db
    .prepare(
      `SELECT o.id AS order_id, o.order_number, o.status, o.customer_id, c.name AS customer_name,
              oi.quantity, oi.unit_price, oi.line_total, o.reservation_active, o.requested_delivery_date, o.created_at
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN customers c ON c.id = o.customer_id
       WHERE o.business_id = ?
         AND oi.product_id = ?
         AND o.status NOT IN ('CANCELLED', 'DELIVERED', 'CUSTOMER_RECEIPT_CONFIRMED', 'FAILED')
       ORDER BY o.created_at ASC`
    )
    .all(businessId, productId) as Array<{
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

export function listInventoryMovements(
  db: Database.Database,
  businessId: string,
  productId?: string,
  limit = 80
): InventoryMovement[] {
  const params: unknown[] = [businessId];
  let where = 'm.business_id = ?';
  if (productId) {
    where += ' AND m.product_id = ?';
    params.push(productId);
  }
  params.push(limit);

  return db
    .prepare(
      `SELECT m.id, m.business_id, m.product_id, p.sku, p.name AS product_name,
              m.order_id, o.order_number, m.movement_type, m.quantity, m.reason, m.created_at
       FROM inventory_movements m
       JOIN products p ON p.id = m.product_id
       LEFT JOIN orders o ON o.id = m.order_id
       WHERE ${where}
       ORDER BY m.created_at DESC
       LIMIT ?`
    )
    .all(...params) as InventoryMovement[];
}

export function listSuppliers(db: Database.Database, businessId: string): Supplier[] {
  return db
    .prepare('SELECT id, business_id, name, contact_details, status FROM suppliers WHERE business_id = ? ORDER BY name ASC')
    .all(businessId) as Supplier[];
}

export function listSupplierDeliveries(db: Database.Database, businessId: string): SupplierDelivery[] {
  return db
    .prepare(
      `SELECT sd.id, sd.business_id, sd.supplier_id, s.name AS supplier_name,
              sd.product_id, p.sku, p.name AS product_name,
              sd.expected_quantity, sd.expected_delivery_date, sd.actual_delivery_date, sd.status
       FROM supplier_deliveries sd
       JOIN suppliers s ON s.id = sd.supplier_id
       JOIN products p ON p.id = sd.product_id
       WHERE sd.business_id = ?
       ORDER BY sd.expected_delivery_date ASC`
    )
    .all(businessId) as SupplierDelivery[];
}

export interface ReservationItem {
  productId: string;
  sku: string;
  quantity: number;
}

/**
 * Atomically reserves stock for an order inside a single SQLite transaction.
 * Prevents overselling, duplicate reservations on the same order, and negative available stock.
 */
export function reserveStockForOrderAtomic(
  db: Database.Database,
  businessId: string,
  orderId: string,
  items: ReservationItem[],
  reason: string
): { reserved: boolean; alreadyReserved: boolean; shortages: Array<{ sku: string; requested: number; available: number }> } {
  const tx = db.transaction(() => {
    const orderRow = db
      .prepare('SELECT id, reservation_active FROM orders WHERE business_id = ? AND id = ?')
      .get(businessId, orderId) as { id: string; reservation_active: number } | undefined;

    if (!orderRow) {
      throw new Error(`Order ${orderId} not found for business ${businessId}`);
    }
    if (orderRow.reservation_active === 1) {
      return { reserved: false, alreadyReserved: true, shortages: [] };
    }

    // Validate all items first before mutating any stock
    const shortages: Array<{ sku: string; requested: number; available: number }> = [];
    for (const item of items) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new Error(`Invalid reservation quantity ${item.quantity} for SKU ${item.sku}`);
      }
      const prod = db
        .prepare('SELECT id, sku, physical_stock, reserved_stock, active FROM products WHERE business_id = ? AND id = ?')
        .get(businessId, item.productId) as
        | { id: string; sku: string; physical_stock: number; reserved_stock: number; active: number }
        | undefined;

      if (!prod || prod.active !== 1) {
        throw new Error(`Product ${item.sku} is missing or inactive`);
      }

      const available = prod.physical_stock - prod.reserved_stock;
      if (available < item.quantity) {
        shortages.push({ sku: prod.sku, requested: item.quantity, available: Math.max(0, available) });
      }
    }

    if (shortages.length > 0) {
      return { reserved: false, alreadyReserved: false, shortages };
    }

    const now = new Date().toISOString();
    const updateProd = db.prepare(
      'UPDATE products SET reserved_stock = reserved_stock + ? WHERE business_id = ? AND id = ?'
    );
    const insertMove = db.prepare(`
      INSERT INTO inventory_movements (id, business_id, product_id, order_id, movement_type, quantity, reason, created_at)
      VALUES (?, ?, ?, ?, 'RESERVATION', ?, ?, ?)
    `);

    for (const item of items) {
      updateProd.run(item.quantity, businessId, item.productId);
      insertMove.run(
        `mv_${crypto.randomUUID().slice(0, 10)}`,
        businessId,
        item.productId,
        orderId,
        item.quantity,
        reason,
        now
      );
    }

    db.prepare('UPDATE orders SET reservation_active = 1, updated_at = ? WHERE business_id = ? AND id = ?').run(
      now,
      businessId,
      orderId
    );

    return { reserved: true, alreadyReserved: false, shortages: [] };
  });

  return tx();
}

/**
 * Atomically releases reserved stock for an order exactly once.
 * Duplicate release calls are safely ignored (idempotent).
 */
export function releaseStockForOrderAtomic(
  db: Database.Database,
  businessId: string,
  orderId: string,
  reason: string
): { released: boolean; alreadyReleased: boolean; releasedItems: Array<{ product_id: string; sku: string; quantity: number }> } {
  const tx = db.transaction(() => {
    const orderRow = db
      .prepare('SELECT id, reservation_active FROM orders WHERE business_id = ? AND id = ?')
      .get(businessId, orderId) as { id: string; reservation_active: number } | undefined;

    if (!orderRow) {
      throw new Error(`Order ${orderId} not found for business ${businessId}`);
    }
    if (orderRow.reservation_active === 0) {
      return { released: false, alreadyReleased: true, releasedItems: [] };
    }

    const items = db
      .prepare('SELECT product_id, sku, quantity FROM order_items WHERE order_id = ?')
      .all(orderId) as Array<{ product_id: string; sku: string; quantity: number }>;

    const now = new Date().toISOString();
    const updateProd = db.prepare(
      'UPDATE products SET reserved_stock = MAX(0, reserved_stock - ?) WHERE business_id = ? AND id = ?'
    );
    const insertMove = db.prepare(`
      INSERT INTO inventory_movements (id, business_id, product_id, order_id, movement_type, quantity, reason, created_at)
      VALUES (?, ?, ?, ?, 'RELEASE', ?, ?, ?)
    `);

    for (const item of items) {
      updateProd.run(item.quantity, businessId, item.product_id);
      insertMove.run(
        `mv_${crypto.randomUUID().slice(0, 10)}`,
        businessId,
        item.product_id,
        orderId,
        -item.quantity,
        reason,
        now
      );
    }

    db.prepare('UPDATE orders SET reservation_active = 0, updated_at = ? WHERE business_id = ? AND id = ?').run(
      now,
      businessId,
      orderId
    );

    return { released: true, alreadyReleased: false, releasedItems: items };
  });

  return tx();
}

/**
 * Atomically adjusts physical stock for a product (preventing negative physical stock)
 * and records an immutable inventory_movements audit row.
 */
export function adjustPhysicalStockAtomic(
  db: Database.Database,
  businessId: string,
  productId: string,
  delta: number,
  reason: string
): Product {
  if (!Number.isInteger(delta) || delta === 0) {
    throw new Error('Stock adjustment delta must be a non-zero integer.');
  }

  const tx = db.transaction(() => {
    const prod = db
      .prepare('SELECT * FROM products WHERE business_id = ? AND id = ?')
      .get(businessId, productId) as RawProductRow | undefined;

    if (!prod) {
      throw new Error(`Product ${productId} not found.`);
    }

    const nextPhysical = prod.physical_stock + delta;
    if (nextPhysical < 0) {
      throw new Error(
        `Cannot adjust physical stock below 0 (current: ${prod.physical_stock}, requested delta: ${delta}).`
      );
    }

    db.prepare('UPDATE products SET physical_stock = ? WHERE business_id = ? AND id = ?').run(
      nextPhysical,
      businessId,
      productId
    );

    db.prepare(`
      INSERT INTO inventory_movements (id, business_id, product_id, order_id, movement_type, quantity, reason, created_at)
      VALUES (?, ?, ?, NULL, 'ADJUSTMENT', ?, ?, ?)
    `).run(
      `mv_${crypto.randomUUID().slice(0, 10)}`,
      businessId,
      productId,
      delta,
      reason.trim() || 'Manual stock adjustment',
      new Date().toISOString()
    );

    const updated = db
      .prepare('SELECT * FROM products WHERE business_id = ? AND id = ?')
      .get(businessId, productId) as RawProductRow;

    return hydrateProduct(updated);
  });

  return tx();
}

export function createProduct(
  db: Database.Database,
  businessId: string,
  input: {
    sku: string;
    name: string;
    description: string;
    price: number;
    physical_stock: number;
    reorder_level: number;
  }
): Product {
  const id = `prod_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    const biz = db
      .prepare('SELECT currency FROM businesses WHERE id = ?')
      .get(businessId) as { currency: string } | undefined;
    const currency = biz?.currency || 'INR';

    db.prepare(`
      INSERT INTO products (id, business_id, sku, name, description, price, currency, physical_stock, reserved_stock, reorder_level, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1)
    `).run(
      id,
      businessId,
      input.sku.trim().toUpperCase(),
      input.name.trim(),
      input.description.trim(),
      input.price,
      currency,
      input.physical_stock,
      input.reorder_level
    );

    if (input.physical_stock > 0) {
      db.prepare(`
        INSERT INTO inventory_movements (id, business_id, product_id, order_id, movement_type, quantity, reason, created_at)
        VALUES (?, ?, ?, NULL, 'RECEIPT', ?, 'Initial catalogue stock entry', ?)
      `).run(`mv_${crypto.randomUUID().slice(0, 10)}`, businessId, id, input.physical_stock, now);
    }

    const row = db
      .prepare('SELECT * FROM products WHERE business_id = ? AND id = ?')
      .get(businessId, id) as RawProductRow;
    return hydrateProduct(row);
  });

  return tx();
}
