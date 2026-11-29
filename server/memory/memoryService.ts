import type Database from 'better-sqlite3';
import crypto from 'crypto';
import type { BusinessMemory, MemoryType, MemoryVerificationStatus } from '../../shared/types.js';

export function listMemories(
  db: Database.Database,
  businessId: string,
  filters?: { verificationStatus?: string; memoryType?: string }
): BusinessMemory[] {
  const clauses = ['business_id = ?'];
  const params: unknown[] = [businessId];

  if (filters?.verificationStatus && filters.verificationStatus !== 'ALL') {
    clauses.push('verification_status = ?');
    params.push(filters.verificationStatus);
  }
  if (filters?.memoryType && filters.memoryType !== 'ALL') {
    clauses.push('memory_type = ?');
    params.push(filters.memoryType);
  }

  return db
    .prepare(
      `SELECT id, business_id, memory_type, subject, content, source_reference,
              confidence, verification_status, created_at
       FROM business_memories
       WHERE ${clauses.join(' AND ')}
       ORDER BY created_at DESC`
    )
    .all(...params) as BusinessMemory[];
}

export function createMemory(
  db: Database.Database,
  businessId: string,
  input: {
    memory_type: MemoryType;
    subject: string;
    content: string;
    source_reference: string;
    confidence: number;
    verification_status: MemoryVerificationStatus;
    created_by_ai?: boolean;
  }
): BusinessMemory {
  // Rule: AI / model inferences may NEVER be created directly as VERIFIED_FACT.
  // Only human actors can verify or promote a memory to VERIFIED_FACT.
  const safeVerification: MemoryVerificationStatus =
    input.created_by_ai && input.verification_status === 'VERIFIED_FACT'
      ? 'MODEL_INFERENCE'
      : input.verification_status;

  const id = `mem_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const clampedConf = Math.max(0, Math.min(1, Number(input.confidence) || 0.5));

  db.prepare(`
    INSERT INTO business_memories (
      id, business_id, memory_type, subject, content, source_reference,
      confidence, verification_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    businessId,
    input.memory_type,
    input.subject.trim(),
    input.content.trim(),
    input.source_reference.trim(),
    clampedConf,
    safeVerification,
    now
  );

  return {
    id,
    business_id: businessId,
    memory_type: input.memory_type,
    subject: input.subject.trim(),
    content: input.content.trim(),
    source_reference: input.source_reference.trim(),
    confidence: clampedConf,
    verification_status: safeVerification,
    created_at: now,
  };
}

export function updateMemory(
  db: Database.Database,
  businessId: string,
  memoryId: string,
  updates: {
    subject?: string;
    content?: string;
    verification_status?: MemoryVerificationStatus;
    source_reference?: string;
    confidence?: number;
  }
): BusinessMemory | null {
  const existing = db
    .prepare('SELECT * FROM business_memories WHERE business_id = ? AND id = ?')
    .get(businessId, memoryId) as BusinessMemory | undefined;

  if (!existing) return null;

  const next = {
    subject: updates.subject?.trim() || existing.subject,
    content: updates.content?.trim() || existing.content,
    verification_status: updates.verification_status ?? existing.verification_status,
    source_reference: updates.source_reference?.trim() || existing.source_reference,
    confidence:
      updates.confidence !== undefined
        ? Math.max(0, Math.min(1, Number(updates.confidence)))
        : existing.confidence,
  };

  db.prepare(`
    UPDATE business_memories
    SET subject = ?, content = ?, verification_status = ?, source_reference = ?, confidence = ?
    WHERE business_id = ? AND id = ?
  `).run(
    next.subject,
    next.content,
    next.verification_status,
    next.source_reference,
    next.confidence,
    businessId,
    memoryId
  );

  return { ...existing, ...next };
}

export function deleteMemory(db: Database.Database, businessId: string, memoryId: string): boolean {
  const res = db
    .prepare('DELETE FROM business_memories WHERE business_id = ? AND id = ?')
    .run(businessId, memoryId);
  return res.changes > 0;
}

/**
 * Resolves a product alias strictly from VERIFIED_FACT Business Memory entries.
 * Unverified suggestions and model inferences do not silently override catalogue matching.
 */
export function resolveVerifiedProductAlias(
  db: Database.Database,
  businessId: string,
  phrase: string
): { sku: string; memory: BusinessMemory } | null {
  const normalized = phrase.trim().toLowerCase();
  if (!normalized) return null;

  const aliases = db
    .prepare(
      `SELECT * FROM business_memories
       WHERE business_id = ?
         AND memory_type = 'PRODUCT_ALIAS'
         AND verification_status = 'VERIFIED_FACT'`
    )
    .all(businessId) as BusinessMemory[];

  for (const mem of aliases) {
    if (normalized.includes(mem.subject.toLowerCase()) || mem.subject.toLowerCase().includes(normalized)) {
      const skuMatch = mem.content.match(/\b([A-Z]{2,4}-\d{2,4})\b/);
      if (skuMatch) {
        return { sku: skuMatch[1], memory: mem };
      }
    }
  }
  return null;
}
