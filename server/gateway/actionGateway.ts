import type Database from 'better-sqlite3';
import crypto from 'crypto';
import type { ActionLedgerEntry, ActionStatus, ActionType, SystemSafetyState } from '../../shared/types.js';
import { enqueueAction, getAuthoritativeSafetyState } from '../safety/safetyService.js';

export type ActorKind = 'AI_AGENT' | 'HUMAN' | 'SYSTEM' | 'RETRY_WORKER';

export interface GatewayRequest<TResult = unknown> {
  businessId: string;
  actionType: ActionType;
  actorKind: ActorKind;
  actorId: string;
  targetReference: string;
  payloadSummary: string;
  correlationId: string;
  requiresApprovalByPolicy?: boolean;
  approvalReason?: string;
  pendingPayload?: Record<string, unknown>;
  /**
   * The actual side-effect executor. It is ONLY called if the Action Gateway
   * authorizes execution after reading the authoritative safety state.
   */
  execute: () => Promise<TResult> | TResult;
}

export interface GatewayOutcome<TResult = unknown> {
  authorized: boolean;
  status: ActionStatus;
  result?: TResult;
  reason: string;
  ledgerEntry: ActionLedgerEntry;
  safetyState: SystemSafetyState;
  queuedActionId?: string;
}

function insertLedgerRow(db: Database.Database, entry: ActionLedgerEntry): void {
  db.prepare(`
    INSERT INTO action_ledger (
      id, business_id, action_type, action_status, requested_by,
      target_reference, payload_summary, authorization_result, failure_reason,
      correlation_id, created_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.id,
    entry.business_id,
    entry.action_type,
    entry.action_status,
    entry.requested_by,
    entry.target_reference,
    entry.payload_summary,
    entry.authorization_result,
    entry.failure_reason,
    entry.correlation_id,
    entry.created_at,
    entry.completed_at
  );
}

function updateLedgerRow(
  db: Database.Database,
  id: string,
  status: ActionStatus,
  failureReason: string | null,
  completedAt: string | null
): void {
  db.prepare(`
    UPDATE action_ledger
    SET action_status = ?, failure_reason = ?, completed_at = ?
    WHERE id = ?
  `).run(status, failureReason, completedAt, id);
}

/**
 * Central Action Gateway.
 * Every consequential business mutation or outbound communication MUST flow through
 * this gateway. It checks the authoritative database safety state immediately before
 * executing, fails closed if unreadable, enforces NORMAL / RESTRICTED / EMERGENCY_STOP
 * modes, records every decision in action_ledger, and handles uncertain in-flight outcomes.
 */
export async function executeThroughGateway<TResult>(
  db: Database.Database,
  req: GatewayRequest<TResult>
): Promise<GatewayOutcome<TResult>> {
  const now = new Date().toISOString();
  const ledgerId = `act_${crypto.randomUUID().slice(0, 10)}`;
  const requestedBy = req.actorKind === 'HUMAN' ? `HUMAN:${req.actorId}` : `${req.actorKind}:${req.actorId}`;

  // 1. Read authoritative safety state immediately before execution (fail closed)
  const { state: safetyState, failClosed } = getAuthoritativeSafetyState(db, req.businessId);

  const isAutonomous = req.actorKind !== 'HUMAN';

  // 2. Fail closed or EMERGENCY_STOP blocks all autonomous consequential actions
  if (failClosed || (safetyState.emergency_stop && isAutonomous)) {
    const reason = failClosed
      ? `FAIL-CLOSED: ${safetyState.reason}`
      : `BLOCKED BY EMERGENCY STOP (${safetyState.reason}). Autonomous ${req.actionType} rejected.`;

    const entry: ActionLedgerEntry = {
      id: ledgerId,
      business_id: req.businessId,
      action_type: req.actionType,
      action_status: 'REJECTED',
      requested_by: requestedBy,
      target_reference: req.targetReference,
      payload_summary: req.payloadSummary,
      authorization_result: failClosed ? 'DENIED_FAIL_CLOSED' : 'DENIED_EMERGENCY_STOP',
      failure_reason: reason,
      correlation_id: req.correlationId,
      created_at: now,
      completed_at: now,
    };

    try {
      insertLedgerRow(db, entry);
    } catch {
      // If DB itself failed during fail-closed check, still return rejected decision
    }

    return {
      authorized: false,
      status: 'REJECTED',
      reason,
      ledgerEntry: entry,
      safetyState,
    };
  }

  // 3. RESTRICTED mode or policy-flagged action requires human approval for autonomous actors
  if (isAutonomous && (safetyState.execution_mode === 'RESTRICTED' || req.requiresApprovalByPolicy)) {
    const approvalReason =
      safetyState.execution_mode === 'RESTRICTED'
        ? `System is in RESTRICTED mode; ${req.actionType} requires human approval.`
        : req.approvalReason || `Business policy requires human approval for ${req.actionType}.`;

    const queuedId = enqueueAction(db, {
      businessId: req.businessId,
      actionType: req.actionType,
      kind: 'APPROVAL_PENDING',
      payload: req.pendingPayload ?? { target: req.targetReference, summary: req.payloadSummary },
      correlationId: req.correlationId,
    });

    const entry: ActionLedgerEntry = {
      id: ledgerId,
      business_id: req.businessId,
      action_type: req.actionType,
      action_status: 'AWAITING_APPROVAL',
      requested_by: requestedBy,
      target_reference: req.targetReference,
      payload_summary: req.payloadSummary,
      authorization_result:
        safetyState.execution_mode === 'RESTRICTED'
          ? 'HELD_RESTRICTED_MODE'
          : 'HELD_POLICY_APPROVAL',
      failure_reason: approvalReason,
      correlation_id: req.correlationId,
      created_at: now,
      completed_at: null,
    };
    insertLedgerRow(db, entry);

    return {
      authorized: false,
      status: 'AWAITING_APPROVAL',
      reason: approvalReason,
      ledgerEntry: entry,
      safetyState,
      queuedActionId: queuedId,
    };
  }

  // 4. Record AUTHORIZED before invoking side-effect (so in-flight crash/timeout is traceable)
  const authResult = isAutonomous ? 'AUTHORIZED_NORMAL_POLICY' : 'AUTHORIZED_HUMAN';
  const entry: ActionLedgerEntry = {
    id: ledgerId,
    business_id: req.businessId,
    action_type: req.actionType,
    action_status: 'AUTHORIZED',
    requested_by: requestedBy,
    target_reference: req.targetReference,
    payload_summary: req.payloadSummary,
    authorization_result: authResult,
    failure_reason: null,
    correlation_id: req.correlationId,
    created_at: now,
    completed_at: null,
  };
  insertLedgerRow(db, entry);

  // 5. Execute the consequential action and record final outcome (EXECUTED / FAILED / UNKNOWN)
  try {
    const result = await req.execute();
    const completedAt = new Date().toISOString();

    // Support explicit uncertain outcome reporting from external providers
    const isUnknown =
      typeof result === 'object' &&
      result !== null &&
      'outcome_uncertain' in result &&
      (result as { outcome_uncertain?: boolean }).outcome_uncertain === true;

    const finalStatus: ActionStatus = isUnknown ? 'UNKNOWN' : 'EXECUTED';
    const failureReason = isUnknown
      ? 'External provider did not confirm delivery status; outcome marked UNKNOWN without fabricating recall.'
      : null;

    updateLedgerRow(db, ledgerId, finalStatus, failureReason, completedAt);
    entry.action_status = finalStatus;
    entry.failure_reason = failureReason;
    entry.completed_at = completedAt;

    return {
      authorized: true,
      status: finalStatus,
      result,
      reason: isUnknown ? failureReason! : 'Authorized and executed via Action Gateway.',
      ledgerEntry: entry,
      safetyState,
    };
  } catch (err) {
    const completedAt = new Date().toISOString();
    const msg = err instanceof Error ? err.message : 'Action execution failed';
    const isUnknownError = err instanceof Error && err.name === 'UncertainOutcomeError';
    const finalStatus: ActionStatus = isUnknownError ? 'UNKNOWN' : 'FAILED';

    updateLedgerRow(db, ledgerId, finalStatus, msg, completedAt);
    entry.action_status = finalStatus;
    entry.failure_reason = msg;
    entry.completed_at = completedAt;

    return {
      authorized: true,
      status: finalStatus,
      reason: msg,
      ledgerEntry: entry,
      safetyState,
    };
  }
}

export class UncertainOutcomeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UncertainOutcomeError';
  }
}

export function listActionLedger(
  db: Database.Database,
  businessId: string,
  filters?: {
    status?: string;
    actionType?: string;
    search?: string;
    limit?: number;
  }
): ActionLedgerEntry[] {
  const clauses = ['business_id = ?'];
  const params: unknown[] = [businessId];

  if (filters?.status && filters.status !== 'ALL') {
    clauses.push('action_status = ?');
    params.push(filters.status);
  }
  if (filters?.actionType && filters.actionType !== 'ALL') {
    clauses.push('action_type = ?');
    params.push(filters.actionType);
  }
  if (filters?.search && filters.search.trim()) {
    const q = `%${filters.search.trim()}%`;
    clauses.push('(target_reference LIKE ? OR payload_summary LIKE ? OR correlation_id LIKE ? OR requested_by LIKE ?)');
    params.push(q, q, q, q);
  }

  const limit = Math.min(filters?.limit ?? 150, 500);
  params.push(limit);

  return db
    .prepare(
      `SELECT id, business_id, action_type, action_status, requested_by, target_reference,
              payload_summary, authorization_result, failure_reason, correlation_id, created_at, completed_at
       FROM action_ledger
       WHERE ${clauses.join(' AND ')}
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(...params) as ActionLedgerEntry[];
}
