import type Database from 'better-sqlite3';
import crypto from 'crypto';
import type { RippleEvent } from '../../shared/types.js';
import { getDependentOrdersForProduct, getProductById, listProducts } from '../inventory/inventoryService.js';

function insertRippleEvent(
  db: Database.Database,
  event: Omit<RippleEvent, 'id' | 'created_at' | 'status'>
): RippleEvent {
  const id = `rip_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO ripple_events (
      id, business_id, trigger_event, affected_entity, affected_entity_id,
      impact_type, evidence, explanation, recommended_action, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)
  `).run(
    id,
    event.business_id,
    event.trigger_event,
    event.affected_entity,
    event.affected_entity_id,
    event.impact_type,
    JSON.stringify(event.evidence),
    event.explanation,
    event.recommended_action,
    now
  );

  return {
    ...event,
    id,
    status: 'OPEN',
    created_at: now,
  };
}

/**
 * Scenario A: Stock shortage analysis.
 * Strictly grounded in SQLite product stock, active unfulfilled orders, and customer records.
 */
export function runRippleStockShortage(
  db: Database.Database,
  businessId: string,
  productId: string,
  triggerEvent: string,
  requestedShortfallQty?: number
): RippleEvent | null {
  const product = getProductById(db, businessId, productId);
  if (!product) return null;

  const dependentOrders = getDependentOrdersForProduct(db, businessId, productId);
  const totalCommitted = dependentOrders.reduce((acc, o) => acc + o.quantity, 0);
  const deficitAgainstPhysical = Math.max(0, totalCommitted - product.physical_stock);
  const unfulfilledShortage = requestedShortfallQty
    ? Math.max(0, requestedShortfallQty - Math.max(0, product.available_stock))
    : deficitAgainstPhysical;

  if (product.available_stock > product.reorder_level && unfulfilledShortage === 0 && deficitAgainstPhysical === 0) {
    return null;
  }

  // Find active alternative SKUs in stock (grounded in catalogue)
  const alternatives = listProducts(db, businessId)
    .filter((p) => p.id !== product.id && p.active && p.available_stock > 0)
    .slice(0, 2)
    .map((p) => ({ sku: p.sku, name: p.name, available_stock: p.available_stock, price: p.price }));

  const affectedCustomers = Array.from(new Set(dependentOrders.map((o) => o.customer_name)));

  const evidence = {
    sku: product.sku,
    product_name: product.name,
    physical_stock: product.physical_stock,
    reserved_stock: product.reserved_stock,
    available_stock: product.available_stock,
    reorder_level: product.reorder_level,
    total_committed_units: totalCommitted,
    shortage_units: Math.max(unfulfilledShortage, deficitAgainstPhysical),
    affected_orders: dependentOrders.map((o) => ({
      order_id: o.order_id,
      order_number: o.order_number,
      customer: o.customer_name,
      quantity: o.quantity,
      status: o.status,
    })),
    affected_customers: affectedCustomers,
    available_catalogue_alternatives: alternatives,
  };

  const orderListText =
    dependentOrders.length > 0
      ? dependentOrders.map((o) => `${o.order_number} (${o.customer_name}, ${o.quantity} units)`).join(', ')
      : 'no open unfulfilled orders currently committed';

  const explanation =
    deficitAgainstPhysical > 0
      ? `${product.name} (${product.sku}) has physical stock ${product.physical_stock} vs ${totalCommitted} committed units (deficit: ${deficitAgainstPhysical} units). Affected commitments: ${orderListText}.`
      : `${product.name} (${product.sku}) has only ${product.available_stock} available units (reorder level: ${product.reorder_level})${
          unfulfilledShortage > 0 ? ` — incoming demand short by ${unfulfilledShortage} units` : ''
        }. Dependent active orders: ${orderListText}.`;

  const recommendedAction =
    deficitAgainstPhysical > 0
      ? `Escalate immediately: contact ${affectedCustomers.join(', ') || 'affected customers'} to review fulfillment priority, offer partial shipment where policy allows, and expedite supplier replenishment.`
      : `Offer partial fulfillment up to ${Math.max(0, product.available_stock)} available units if policy permits, place excess demand on hold, and confirm replenishment timeline before making new delivery promises.`;

  return insertRippleEvent(db, {
    business_id: businessId,
    trigger_event: triggerEvent,
    affected_entity: 'PRODUCT',
    affected_entity_id: product.id,
    impact_type: 'STOCK_SHORTAGE',
    evidence,
    explanation,
    recommended_action: recommendedAction,
  });
}

/**
 * Scenario B: Supplier delivery delay analysis.
 * Traces supplier_deliveries -> products -> dependent orders -> affected customers.
 * Never invents a new delivery date.
 */
export function runRippleSupplierDelay(
  db: Database.Database,
  businessId: string,
  deliveryId: string,
  reasonNote?: string
): RippleEvent | null {
  const delivery = db
    .prepare(
      `SELECT sd.*, s.name AS supplier_name, p.sku, p.name AS product_name,
              p.physical_stock, p.reserved_stock, p.reorder_level
       FROM supplier_deliveries sd
       JOIN suppliers s ON s.id = sd.supplier_id
       JOIN products p ON p.id = sd.product_id
       WHERE sd.business_id = ? AND sd.id = ?`
    )
    .get(businessId, deliveryId) as
    | {
        id: string;
        supplier_id: string;
        supplier_name: string;
        product_id: string;
        sku: string;
        product_name: string;
        expected_quantity: number;
        expected_delivery_date: string;
        status: string;
        physical_stock: number;
        reserved_stock: number;
        reorder_level: number;
      }
    | undefined;

  if (!delivery) return null;

  // Mark supplier delivery and supplier as DELAYED in DB
  db.prepare(`UPDATE supplier_deliveries SET status = 'DELAYED' WHERE business_id = ? AND id = ?`).run(
    businessId,
    deliveryId
  );
  db.prepare(`UPDATE suppliers SET status = 'DELAYED' WHERE business_id = ? AND id = ?`).run(
    businessId,
    delivery.supplier_id
  );

  const dependentOrders = getDependentOrdersForProduct(db, businessId, delivery.product_id);
  const available = delivery.physical_stock - delivery.reserved_stock;
  const affectedCustomers = Array.from(new Set(dependentOrders.map((o) => o.customer_name)));

  const evidence = {
    supplier_delivery_id: delivery.id,
    supplier_name: delivery.supplier_name,
    sku: delivery.sku,
    product_name: delivery.product_name,
    delayed_quantity: delivery.expected_quantity,
    original_expected_date: delivery.expected_delivery_date,
    new_delivery_date: 'UNCONFIRMED (not fabricated)',
    available_stock: available,
    reorder_level: delivery.reorder_level,
    affected_orders: dependentOrders.map((o) => ({
      order_id: o.order_id,
      order_number: o.order_number,
      customer: o.customer_name,
      quantity: o.quantity,
      status: o.status,
    })),
    affected_customers: affectedCustomers,
    note: reasonNote ?? 'Supplier reported shipment delay',
  };

  const explanation = `Supplier delivery ${delivery.id} from ${delivery.supplier_name} (${delivery.expected_quantity} × ${delivery.sku}, originally expected ${delivery.expected_delivery_date}) is DELAYED. Available stock is ${available} units. ${dependentOrders.length} active order(s) depend on ${delivery.sku} (${affectedCustomers.join(', ') || 'no active customers'}).`;

  const recommendedAction = `Flag ${dependentOrders.map((o) => o.order_number).join(', ') || delivery.sku} for operator review. Request a verified revised ETA from ${delivery.supplier_name} before communicating any new delivery date to customers.`;

  return insertRippleEvent(db, {
    business_id: businessId,
    trigger_event: `Supplier delivery delayed: ${delivery.supplier_name} (${delivery.expected_quantity} × ${delivery.sku})`,
    affected_entity: 'SUPPLIER_DELIVERY',
    affected_entity_id: delivery.id,
    impact_type: 'SUPPLIER_DELAY',
    evidence,
    explanation,
    recommended_action: recommendedAction,
  });
}

/**
 * Scenario C: Order cancellation release analysis.
 * Identifies ON_HOLD / AWAITING_APPROVAL / PARTIALLY_FULFILLED orders that can now be fulfilled
 * after stock is released.
 */
export function runRippleCancellationRelease(
  db: Database.Database,
  businessId: string,
  cancelledOrderNumber: string,
  releasedItems: Array<{ product_id: string; sku: string; quantity: number }>
): RippleEvent[] {
  const events: RippleEvent[] = [];

  for (const item of releasedItems) {
    const product = getProductById(db, businessId, item.product_id);
    if (!product) continue;

    // Find waiting orders requiring this SKU that can now be fulfilled
    const waitingOrders = db
      .prepare(
        `SELECT o.id AS order_id, o.order_number, o.status, c.name AS customer_name, oi.quantity
         FROM orders o
         JOIN order_items oi ON oi.order_id = o.id
         JOIN customers c ON c.id = o.customer_id
         WHERE o.business_id = ?
           AND oi.product_id = ?
           AND o.status IN ('ON_HOLD', 'AWAITING_APPROVAL', 'PARTIALLY_FULFILLED')
         ORDER BY o.created_at ASC`
      )
      .all(businessId, item.product_id) as Array<{
      order_id: string;
      order_number: string;
      status: string;
      customer_name: string;
      quantity: number;
    }>;

    const nowFulfillable = waitingOrders.filter((w) => w.quantity <= product.available_stock);

    const evidence = {
      cancelled_order: cancelledOrderNumber,
      sku: product.sku,
      released_quantity: item.quantity,
      new_available_stock: product.available_stock,
      waiting_orders_evaluated: waitingOrders.length,
      now_fulfillable_orders: nowFulfillable,
    };

    const explanation =
      nowFulfillable.length > 0
        ? `Cancelling ${cancelledOrderNumber} released ${item.quantity} × ${product.sku} (available stock now ${product.available_stock}). ${nowFulfillable.length} waiting order(s) can now be fulfilled: ${nowFulfillable.map((o) => `${o.order_number} (${o.customer_name}, ${o.quantity} units)`).join(', ')}.`
        : `Cancelling ${cancelledOrderNumber} released ${item.quantity} × ${product.sku}. Available stock is now ${product.available_stock} units; no blocked orders were waiting on this SKU.`;

    const recommendedAction =
      nowFulfillable.length > 0
        ? `Review and advance ${nowFulfillable.map((o) => o.order_number).join(', ')} to Confirmed and reserve stock.`
        : `No downstream orders unblocked; updated stock is available for incoming demand.`;

    events.push(
      insertRippleEvent(db, {
        business_id: businessId,
        trigger_event: `Order ${cancelledOrderNumber} cancelled — released ${item.quantity} × ${product.sku}`,
        affected_entity: 'PRODUCT',
        affected_entity_id: product.id,
        impact_type: 'CANCELLATION_RELEASE',
        evidence,
        explanation,
        recommended_action: recommendedAction,
      })
    );
  }

  return events;
}

/**
 * Scenario D: Order modification impact analysis.
 */
export function runRippleOrderModification(
  db: Database.Database,
  businessId: string,
  orderId: string,
  orderNumber: string,
  affectedProductIds: string[],
  modificationSummary: string
): RippleEvent {
  const affectedProducts = affectedProductIds
    .map((pid) => getProductById(db, businessId, pid))
    .filter((p): p is NonNullable<typeof p> => p !== null);

  const lowStockAfter = affectedProducts.filter((p) => p.low_stock);
  const impactedOrders = affectedProducts.flatMap((p) =>
    getDependentOrdersForProduct(db, businessId, p.id).filter((o) => o.order_id !== orderId)
  );

  const evidence = {
    modified_order: orderNumber,
    modification_summary: modificationSummary,
    affected_products: affectedProducts.map((p) => ({
      sku: p.sku,
      available_stock: p.available_stock,
      reorder_level: p.reorder_level,
      low_stock: p.low_stock,
    })),
    other_dependent_orders: impactedOrders.map((o) => ({
      order_number: o.order_number,
      customer: o.customer_name,
      quantity: o.quantity,
      status: o.status,
    })),
  };

  const explanation = `Order ${orderNumber} was modified (${modificationSummary}). ${
    lowStockAfter.length > 0
      ? `Low stock triggered on ${lowStockAfter.map((p) => `${p.sku} (${p.available_stock} avail)`).join(', ')}.`
      : 'All modified SKUs remain above reorder thresholds.'
  } ${impactedOrders.length} other active order commitment(s) share these SKUs.`;

  const recommendedAction =
    lowStockAfter.length > 0
      ? `Verify stock allocation across ${impactedOrders.map((o) => o.order_number).join(', ') || 'active orders'} and review reorder trigger.`
      : `No downstream shortage detected; proceed with updated order ${orderNumber}.`;

  return insertRippleEvent(db, {
    business_id: businessId,
    trigger_event: `Order ${orderNumber} modified: ${modificationSummary}`,
    affected_entity: 'ORDER',
    affected_entity_id: orderId,
    impact_type: 'ORDER_MODIFICATION',
    evidence,
    explanation,
    recommended_action: recommendedAction,
  });
}

export function listRippleEvents(db: Database.Database, businessId: string, status?: string): RippleEvent[] {
  const params: unknown[] = [businessId];
  let where = 'business_id = ?';
  if (status && status !== 'ALL') {
    where += ' AND status = ?';
    params.push(status);
  }

  const rows = db
    .prepare(
      `SELECT id, business_id, trigger_event, affected_entity, affected_entity_id,
              impact_type, evidence, explanation, recommended_action, status, created_at
       FROM ripple_events
       WHERE ${where}
       ORDER BY created_at DESC
       LIMIT 100`
    )
    .all(...params) as Array<Omit<RippleEvent, 'evidence'> & { evidence: string }>;

  return rows.map((r) => ({
    ...r,
    evidence: JSON.parse(r.evidence || '{}') as Record<string, unknown>,
  }));
}

export function updateRippleStatus(
  db: Database.Database,
  businessId: string,
  eventId: string,
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED'
): RippleEvent | null {
  const res = db
    .prepare('UPDATE ripple_events SET status = ? WHERE business_id = ? AND id = ?')
    .run(status, businessId, eventId);
  if (res.changes === 0) return null;

  const row = db
    .prepare('SELECT * FROM ripple_events WHERE business_id = ? AND id = ?')
    .get(businessId, eventId) as (Omit<RippleEvent, 'evidence'> & { evidence: string }) | undefined;
  return row ? { ...row, evidence: JSON.parse(row.evidence || '{}') } : null;
}
