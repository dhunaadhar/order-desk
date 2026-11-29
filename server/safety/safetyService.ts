import type Database from 'better-sqlite3';
import crypto from 'crypto';
import type { ExecutionMode, SystemSafetyState, UserRole } from '../../shared/types.js';

export interface SafetyChangeResult {
  state: SystemSafetyState;
  cancelled_queued_actions: number;
  invalidated_retries: number;
  ledger_entry_id: string;
}

export class SafetyAuthorizationError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode = 403) {
    super(message);
    this.name = 'SafetyAuthorizationError';
    this.statusCode = statusCode;
  }
}

/**
 * Reads the authoritative safety state directly from SQLite.
 * Fails closed: if the row is missing or the database cannot be read,
 * returns an EMERGENCY_STOP fail-closed state so no autonomous action can proceed.
 */
export function getAuthoritativeSafetyState(
  db: Database.Database,
  businessId: string
): { state: SystemSafetyState; failClosed: boolean } {
  try {
    const row = db
      .prepare(
        `SELECT business_id, execution_mode, emergency_stop, changed_by, changed_at, reason
         FROM system_safety_state WHERE business_id = ?`
      )
      .get(businessId) as
      | {
          business_id: string;
          execution_mode: ExecutionMode;
          emergency_stop: number;
          changed_by: string;
          changed_at: string;
          reason: string;
        }
      | undefined;

    if (!row) {
      return {
        failClosed: true,
        state: {
          business_id: businessId,
          execution_mode: 'EMERGENCY_STOP',
          emergency_stop: true,
          changed_by: 'FAIL_CLOSED_GUARD',
          changed_at: new Date().toISOString(),
          reason: 'Authoritative safety state record not found; failing closed.',
        },
      };
    }

    const isEmergency = row.emergency_stop === 1 || row.execution_mode === 'EMERGENCY_STOP';
    return {
      failClosed: false,
      state: {
        business_id: row.business_id,
        execution_mode: isEmergency ? 'EMERGENCY_STOP' : row.execution_mode,
        emergency_stop: isEmergency,
        changed_by: row.changed_by,
        changed_at: row.changed_at,
        reason: row.reason,
      },
    };
  } catch (err) {
    return {
      failClosed: true,
      state: {
        business_id: businessId,
        execution_mode: 'EMERGENCY_STOP',
        emergency_stop: true,
        changed_by: 'FAIL_CLOSED_GUARD',
        changed_at: new Date().toISOString(),
        reason: `Unable to read safety state (${err instanceof Error ? err.message : 'unknown error'}); failing closed.`,
      },
    };
  }
}

/**
 * Updates execution mode or activates/deactivates Emergency Stop.
 * Enforces strict backend authorization:
 * - AI/AGENT/SYSTEM actors can NEVER change safety state or reactivate from EMERGENCY_STOP.
 * - Reactivating from EMERGENCY_STOP requires an authenticated human with role OWNER or ADMIN.
 * - Activating EMERGENCY_STOP atomically cancels all pending queued tasks and invalidates pending autonomous retries.
 */
export function setSafetyMode(
  db: Database.Database,
  params: {
    businessId: string;
    targetMode: ExecutionMode;
    actorType: 'HUMAN' | 'AI_AGENT' | 'SYSTEM';
    actorId: string;
    actorRole?: UserRole;
    reason: string;
    correlationId?: string;
  }
): SafetyChangeResult {
  const correlationId = params.correlationId ?? `corr_safety_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const reason = (params.reason || '').trim() || 'Safety mode update requested';

  // Hard rule: LLM / AI / automated callers can NEVER alter safety state or reactivate
  if (params.actorType !== 'HUMAN') {
    const ledgerId = `act_${crypto.randomUUID().slice(0, 10)}`;
    db.prepare(`
      INSERT INTO action_ledger (
        id, business_id, action_type, action_status, requested_by,
        target_reference, payload_summary, authorization_result, failure_reason,
        correlation_id, created_at, completed_at
      ) VALUES (?, ?, 'SAFETY_MODE_CHANGE', 'REJECTED', ?, ?, ?, 'DENIED_NON_HUMAN_ACTOR', ?, ?, ?, ?)
    `).run(
      ledgerId,
      params.businessId,
      `${params.actorType}:${params.actorId}`,
      `system_safety_state:${params.businessId}`,
      `Attempted to set execution mode to ${params.targetMode}`,
      'Non-human/AI actors are strictly prohibited from modifying safety mode or reactivating the kill switch.',
      correlationId,
      now,
      now
    );

    throw new SafetyAuthorizationError(
      'AI and automated actors are strictly prohibited from changing safety mode or reactivating Emergency Stop.',
      403
    );
  }

  const current = getAuthoritativeSafetyState(db, params.businessId).state;

  // Reactivating from EMERGENCY_STOP requires OWNER or ADMIN role
  if (
    current.emergency_stop &&
    params.targetMode !== 'EMERGENCY_STOP' &&
    params.actorRole !== 'OWNER' &&
    params.actorRole !== 'ADMIN'
  ) {
    const ledgerId = `act_${crypto.randomUUID().slice(0, 10)}`;
    db.prepare(`
      INSERT INTO action_ledger (
        id, business_id, action_type, action_status, requested_by,
        target_reference, payload_summary, authorization_result, failure_reason,
        correlation_id, created_at, completed_at
      ) VALUES (?, ?, 'SAFETY_MODE_CHANGE', 'REJECTED', ?, ?, ?, 'DENIED_INSUFFICIENT_ROLE', ?, ?, ?, ?)
    `).run(
      ledgerId,
      params.businessId,
      `HUMAN:${params.actorId}`,
      `system_safety_state:${params.businessId}`,
      `Attempted reactivation to ${params.targetMode} by role ${params.actorRole ?? 'UNKNOWN'}`,
      'Only an authorized OWNER or ADMIN human user can reactivate from EMERGENCY_STOP.',
      correlationId,
      now,
      now
    );

    throw new SafetyAuthorizationError(
      'Only an authorized OWNER or ADMIN human user may reactivate the system from Emergency Stop.',
      403
    );
  }

  // Operators and above can trigger EMERGENCY_STOP immediately; VIEWER cannot mutate safety state
  if (params.actorRole === 'VIEWER') {
    throw new SafetyAuthorizationError('Viewer role does not have permission to change safety state.', 403);
  }

  const isEmergency = params.targetMode === 'EMERGENCY_STOP';
  let cancelledQueued = 0;
  let invalidatedRetries = 0;
  const ledgerId = `act_${crypto.randomUUID().slice(0, 10)}`;

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO system_safety_state (business_id, execution_mode, emergency_stop, changed_by, changed_at, reason)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(business_id) DO UPDATE SET
        execution_mode = excluded.execution_mode,
        emergency_stop = excluded.emergency_stop,
        changed_by = excluded.changed_by,
        changed_at = excluded.changed_at,
        reason = excluded.reason
    `).run(params.businessId, params.targetMode, isEmergency ? 1 : 0, `HUMAN:${params.actorId}`, now, reason);

    if (isEmergency) {
      // Cancel all unstarted queued tasks & pending approval tasks
      const cancelTaskRes = db
        .prepare(
          `UPDATE queued_actions
           SET status = 'CANCELLED', updated_at = ?
           WHERE business_id = ? AND status = 'PENDING' AND kind IN ('QUEUED_TASK', 'APPROVAL_PENDING')`
        )
        .run(now, params.businessId);
      cancelledQueued = cancelTaskRes.changes;

      // Invalidate all pending autonomous retries
      const invalidateRetryRes = db
        .prepare(
          `UPDATE queued_actions
           SET status = 'INVALIDATED', updated_at = ?
           WHERE business_id = ? AND status = 'PENDING' AND kind = 'AUTONOMOUS_RETRY'`
        )
        .run(now, params.businessId);
      invalidatedRetries = invalidateRetryRes.changes;

      // Also mark any queued (unstarted) outbound messages as BLOCKED
      db.prepare(
        `UPDATE outbound_messages
         SET status = 'BLOCKED'
         WHERE business_id = ? AND status = 'QUEUED'`
      ).run(params.businessId);
    }

    db.prepare(`
      INSERT INTO action_ledger (
        id, business_id, action_type, action_status, requested_by,
        target_reference, payload_summary, authorization_result, failure_reason,
        correlation_id, created_at, completed_at
      ) VALUES (?, ?, 'SAFETY_MODE_CHANGE', 'EXECUTED', ?, ?, ?, ?, NULL, ?, ?, ?)
    `).run(
      ledgerId,
      params.businessId,
      `HUMAN:${params.actorId}`,
      `system_safety_state:${params.businessId}`,
      isEmergency
        ? `EMERGENCY STOP ACTIVATED (${cancelledQueued} queued tasks cancelled, ${invalidatedRetries} retries invalidated). Reason: ${reason}`
        : `Safety mode transitioned ${current.execution_mode} → ${params.targetMode}. Reason: ${reason}`,
      `AUTHORIZED_HUMAN_${params.actorRole ?? 'OWNER'}`,
      correlationId,
      now,
      now
    );
  });

  tx();

  return {
    state: getAuthoritativeSafetyState(db, params.businessId).state,
    cancelled_queued_actions: cancelledQueued,
    invalidated_retries: invalidatedRetries,
    ledger_entry_id: ledgerId,
  };
}

export function enqueueAction(
  db: Database.Database,
  params: {
    businessId: string;
    actionType: string;
    kind: 'QUEUED_TASK' | 'AUTONOMOUS_RETRY' | 'APPROVAL_PENDING';
    payload: Record<string, unknown>;
    correlationId: string;
  }
): string {
  const id = `qact_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO queued_actions (id, business_id, action_type, kind, payload_json, status, correlation_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)
  `).run(id, params.businessId, params.actionType, params.kind, JSON.stringify(params.payload), params.correlationId, now, now);
  return id;
}

export function listQueuedActions(db: Database.Database, businessId: string) {
  return db
    .prepare(
      `SELECT id, business_id, action_type, kind, payload_json, status, correlation_id, created_at, updated_at
       FROM queued_actions WHERE business_id = ? ORDER BY created_at DESC LIMIT 50`
    )
    .all(businessId) as Array<{
    id: string;
    business_id: string;
    action_type: string;
    kind: string;
    payload_json: string;
    status: string;
    correlation_id: string;
    created_at: string;
    updated_at: string;
  }>;
}
