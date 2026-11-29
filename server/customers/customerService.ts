import type Database from 'better-sqlite3';
import crypto from 'crypto';
import type { ChannelType, Customer, CustomerIdentity } from '../../shared/types.js';

export function listCustomers(db: Database.Database, businessId: string, search?: string): Customer[] {
  const params: unknown[] = [businessId];
  let where = 'c.business_id = ?';
  if (search && search.trim()) {
    const q = `%${search.trim()}%`;
    where += ' AND (c.name LIKE ? OR c.email LIKE ? OR c.phone LIKE ?)';
    params.push(q, q, q);
  }

  const customers = db
    .prepare(
      `SELECT c.id, c.business_id, c.name, c.email, c.phone, c.status, c.created_at,
              (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id AND o.business_id = c.business_id) AS order_count
       FROM customers c
       WHERE ${where}
       ORDER BY c.name ASC`
    )
    .all(...params) as Customer[];

  const identities = db
    .prepare(
      `SELECT id, business_id, customer_id, channel, external_identity, verification_status, source
       FROM customer_identities WHERE business_id = ?`
    )
    .all(businessId) as CustomerIdentity[];

  const byCustomer = new Map<string, CustomerIdentity[]>();
  for (const ident of identities) {
    const arr = byCustomer.get(ident.customer_id) ?? [];
    arr.push(ident);
    byCustomer.set(ident.customer_id, arr);
  }

  return customers.map((c) => ({
    ...c,
    identities: byCustomer.get(c.id) ?? [],
  }));
}

export function getCustomerById(db: Database.Database, businessId: string, customerId: string): Customer | null {
  const row = db
    .prepare('SELECT id, business_id, name, email, phone, status, created_at FROM customers WHERE business_id = ? AND id = ?')
    .get(businessId, customerId) as Customer | undefined;
  if (!row) return null;

  const identities = db
    .prepare(
      `SELECT id, business_id, customer_id, channel, external_identity, verification_status, source
       FROM customer_identities WHERE business_id = ? AND customer_id = ?`
    )
    .all(businessId, customerId) as CustomerIdentity[];

  return { ...row, identities };
}

export function createCustomer(
  db: Database.Database,
  businessId: string,
  input: {
    name: string;
    email?: string | null;
    phone?: string | null;
    channel?: ChannelType;
    external_identity?: string;
  }
): Customer {
  const id = `cust_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO customers (id, business_id, name, email, phone, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)
    `).run(id, businessId, input.name.trim(), input.email?.trim() || null, input.phone?.trim() || null, now);

    if (input.channel && input.external_identity?.trim()) {
      db.prepare(`
        INSERT INTO customer_identities (id, business_id, customer_id, channel, external_identity, verification_status, source)
        VALUES (?, ?, ?, ?, ?, 'VERIFIED', 'Manual customer creation')
      `).run(
        `cid_${crypto.randomUUID().slice(0, 10)}`,
        businessId,
        id,
        input.channel,
        input.external_identity.trim()
      );
    }
  });

  tx();
  return getCustomerById(db, businessId, id)!;
}

export interface CustomerResolutionResult {
  status: 'RESOLVED' | 'AMBIGUOUS' | 'UNRESOLVED';
  customer: Customer | null;
  candidates: Customer[];
  reason: string;
}

/**
 * Safely resolves a customer identity for an inbound message.
 * Priority:
 * 1. Exact (business_id, channel, external_identity) match in customer_identities.
 * 2. Exact email or phone match across business customers (if unique).
 * 3. NEVER auto-merge customers based solely on similar names — if multiple customers share a name,
 *    return AMBIGUOUS so the pipeline asks for clarification.
 */
export function resolveCustomerIdentity(
  db: Database.Database,
  businessId: string,
  channel: ChannelType,
  externalIdentity: string,
  claimedName?: string | null
): CustomerResolutionResult {
  const trimmed = externalIdentity.trim();

  // 1. Exact verified identity mapping on channel
  const exactIdent = db
    .prepare(
      `SELECT customer_id FROM customer_identities
       WHERE business_id = ? AND channel = ? AND LOWER(external_identity) = LOWER(?)`
    )
    .get(businessId, channel, trimmed) as { customer_id: string } | undefined;

  if (exactIdent) {
    const customer = getCustomerById(db, businessId, exactIdent.customer_id);
    if (customer) {
      return {
        status: 'RESOLVED',
        customer,
        candidates: [customer],
        reason: `Exact verified ${channel} identity match (${trimmed}).`,
      };
    }
  }

  // 2. Exact email or phone match across customers (must be unique!)
  const byContact = db
    .prepare(
      `SELECT id FROM customers
       WHERE business_id = ? AND (LOWER(email) = LOWER(?) OR phone = ?)`
    )
    .all(businessId, trimmed, trimmed) as Array<{ id: string }>;

  if (byContact.length === 1) {
    const customer = getCustomerById(db, businessId, byContact[0].id);
    if (customer) {
      return {
        status: 'RESOLVED',
        customer,
        candidates: [customer],
        reason: `Unique customer contact match on ${trimmed}.`,
      };
    }
  }

  // 3. Name check — strictly detect ambiguity and NEVER auto-merge
  const nameToSearch = (claimedName || trimmed).trim();
  if (nameToSearch.length >= 2) {
    const nameMatches = db
      .prepare(`SELECT id FROM customers WHERE business_id = ? AND LOWER(name) LIKE LOWER(?)`)
      .all(businessId, `%${nameToSearch}%`) as Array<{ id: string }>;

    if (nameMatches.length > 1) {
      const candidates = nameMatches
        .map((m) => getCustomerById(db, businessId, m.id))
        .filter((c): c is Customer => c !== null);
      return {
        status: 'AMBIGUOUS',
        customer: null,
        candidates,
        reason: `Multiple customers match "${nameToSearch}" (${candidates.map((c) => `${c.name} <${c.email}>`).join(', ')}). Refusing to auto-merge; clarification required.`,
      };
    }
    if (nameMatches.length === 1) {
      const candidate = getCustomerById(db, businessId, nameMatches[0].id)!;
      return {
        status: 'AMBIGUOUS',
        customer: null,
        candidates: [candidate],
        reason: `Unverified channel identity "${trimmed}" resembles customer "${candidate.name}" by name only. Clarification required before linking.`,
      };
    }
  }

  return {
    status: 'UNRESOLVED',
    customer: null,
    candidates: [],
    reason: `No verified customer record found for ${channel} identity "${trimmed}".`,
  };
}
