import type Database from 'better-sqlite3';
import crypto from 'crypto';
import type { ActionLedgerEntry, ActionStatus, ActionType, SystemSafetyState } from '../../shared/types.js';
import {
  enqueueAction,
  getAuthoritativeSafetyState,
  getInFlightAction,
  markInFlightActionDispatched,
  registerInFlightAction,
  unregisterInFlightAction,
} from '../safety/safetyService.js';

export type ActorKind = 'AI_AGENT' | 'HUMAN' | 'SYSTEM' | 'RETRY_WORKER';

export class PreCommitAbortedError extends Error {
  public readonly authorizationResult: string;
  constructor(message: string, authorizationResult = 'CANCELLED_BY_EMERGENCY_STOP_BEFORE_COMMIT') {
    super(message);
    this.name = 'PreCommitAbortedError';
    this.authorizationResult = authorizationResult;
  }
}

export class UncertainOutcomeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UncertainOutcomeError';
  }
}

export interface GatewayExecutionContext {
  actionId: string;
  ledgerId: string;
  epochAtStart: number;
  signal: AbortSignal;
  /**
   * Commits a database-local mutation atomically inside SQLite BEGIN IMMEDIATE.
   * Re-reads system_safety_state + safety_epoch inside the write lock so a concurrent
   * human EMERGENCY_STOP can NEVER interleave between authorization and commit.
   */
  commitDbMutationAtomic: <R>(fn: () => R) => R;
  /**
   * Explicit commitment boundary immediately prior to crossing an external network transport
   * (Twilio SMS, Gmail API, etc.). Runs a synchronous BEGIN IMMEDIATE safety + epoch check.
   * - If EMERGENCY_STOP activated before this point, throws PreCommitAbortedError and NO external
   *   request is sent.
   * - Otherwise atomically marks the action DISPATCHED_IN_FLIGHT (point of no return) and executes
   *   `onCommitRecord` (e.g., inserting the outbound_messages row in IN_FLIGHT state).
   */
  commitExternalDispatch: (onCommitRecord?: () => void) => void;
}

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
   * The actual side-effect executor. Receives GatewayExecutionContext providing
   * atomic pre-commit / pre-dispatch safety barriers and AbortSignal.
   */
  execute: (ctx: GatewayExecutionContext) => Promise<TResult> | TResult;
}

export interface GatewayOutcome<TResult = unknown> {
  authorized: boolean;
  status: ActionStatus;
  result?: TResult;
  reason: string;
  ledgerEntry: ActionLedgerEntry;
  safetyState: SystemSafetyState;
  queuedActionId?: string;
  dispatchedToExternal?: boolean;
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
  completedAt: string | null,
  authorizationResultOverride?: string
): void {
  if (authorizationResultOverride) {
    db.prepare(`
      UPDATE action_ledger
      SET action_status = ?, authorization_result = ?, failure_reason = ?, completed_at = ?
      WHERE id = ?
    `).run(status, authorizationResultOverride, failureReason, completedAt, id);
  } else {
    db.prepare(`
      UPDATE action_ledger
      SET action_status = ?, failure_reason = ?, completed_at = ?
      WHERE id = ?
    `).run(status, failureReason, completedAt, id);
  }
}

/**
 * Central Action Gateway.
 * Every consequential business mutation or outbound communication MUST flow through
 * this gateway.
 *
 * Concurrency & Commitment Model:
 * 1. Initial authorization reads authoritative `system_safety_state` + `safety_epoch` (fail-closed).
 * 2. Database-local mutations commit inside `commitDbMutationAtomic` (SQLite `BEGIN IMMEDIATE`),
 *    re-verifying `emergency_stop === 0` and `safety_epoch === epochAtStart` inside the write lock.
 * 3. External side effects (Twilio/Gmail) register in `inFlightRegistry` in `PRE_DISPATCH` phase,
 *    then cross `commitExternalDispatch` (`BEGIN IMMEDIATE` safety + epoch + AbortSignal barrier)
 *    immediately before the network call.
 *    - If Emergency Stop fires before `commitExternalDispatch`, the action is cleanly CANCELLED
 *      before any external request is sent.
 *    - Once `commitExternalDispatch` succeeds, the action is `DISPATCHED_IN_FLIGHT` (point of no return).
 *      If Emergency Stop fires afterward, ORDER DESK never claims the already-sent external request
 *      was recalled; it tracks the outcome accurately to EXECUTED, FAILED, or UNKNOWN.
 */
export async function executeThroughGateway<TResult>(
  db: Database.Database,
  req: GatewayRequest<TResult>
): Promise<GatewayOutcome<TResult>> {
  const now = new Date().toISOString();
  const ledgerId = `act_${crypto.randomUUID().slice(0, 10)}`;
  const actionId = `inf_${crypto.randomUUID().slice(0, 10)}`;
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
      dispatchedToExternal: false,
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
      dispatchedToExternal: false,
    };
  }

  // 4. Register in-flight tracker and record AUTHORIZED before invoking side-effect
  const epochAtStart = safetyState.safety_epoch;
  const inFlightRec = registerInFlightAction({
    action_id: actionId,
    ledger_id: ledgerId,
    business_id: req.businessId,
    action_type: req.actionType,
    target_reference: req.targetReference,
    epoch_at_start: epochAtStart,
    isAutonomous,
  });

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

  const assertSafetyBeforeCommit = (boundaryName: string) => {
    if (isAutonomous && inFlightRec.abortController.signal.aborted) {
      throw new PreCommitAbortedError(
        `Aborted before ${boundaryName}: Emergency Stop intervened concurrently.`,
        'CANCELLED_BY_EMERGENCY_STOP_BEFORE_COMMIT'
      );
    }
    const { state: latest, failClosed: latestFailClosed } = getAuthoritativeSafetyState(db, req.businessId);
    if (latestFailClosed) {
      throw new PreCommitAbortedError(
        `Aborted before ${boundaryName}: FAIL-CLOSED (${latest.reason}).`,
        'DENIED_FAIL_CLOSED_AT_COMMIT'
      );
    }
    if (isAutonomous && (latest.emergency_stop || latest.execution_mode === 'RESTRICTED' || latest.safety_epoch !== epochAtStart)) {
      throw new PreCommitAbortedError(
        `Aborted before ${boundaryName}: safety state changed concurrently (${latest.execution_mode}, epoch ${epochAtStart} -> ${latest.safety_epoch}).`,
        latest.emergency_stop
          ? 'CANCELLED_BY_EMERGENCY_STOP_BEFORE_COMMIT'
          : 'CANCELLED_BY_SAFETY_EPOCH_CHANGE'
      );
    }
  };

  const ctx: GatewayExecutionContext = {
    actionId,
    ledgerId,
    epochAtStart,
    signal: inFlightRec.abortController.signal,
    commitDbMutationAtomic<R>(fn: () => R): R {
      const tx = db.transaction(() => {
        assertSafetyBeforeCommit('database commit');
        return fn();
      });
      return tx.immediate();
    },
    commitExternalDispatch(onCommitRecord?: () => void): void {
      const tx = db.transaction(() => {
        assertSafetyBeforeCommit('external provider dispatch');
        // Point of no return: atomically mark action as DISPATCHED_IN_FLIGHT while holding SQLite write lock
        markInFlightActionDispatched(actionId);
        if (onCommitRecord) {
          onCommitRecord();
        }
      });
      tx.immediate();
    },
  };

  // 5. Execute the consequential action and record final outcome (EXECUTED / CANCELLED / FAILED / UNKNOWN)
  try {
    const result = await req.execute(ctx);
    const completedAt = new Date().toISOString();
    const wasDispatched = getInFlightAction(actionId)?.dispatched_to_external === true;

    // Support explicit uncertain outcome reporting from external providers
    const isUnknown =
      typeof result === 'object' &&
      result !== null &&
      'outcome_uncertain' in result &&
      (result as { outcome_uncertain?: boolean }).outcome_uncertain === true;

    const latestSafety = getAuthoritativeSafetyState(db, req.businessId).state;
    const stoppedWhileInFlight = isAutonomous && wasDispatched && latestSafety.emergency_stop;

    const finalStatus: ActionStatus = isUnknown ? 'UNKNOWN' : 'EXECUTED';
    const failureReason = isUnknown
      ? 'External provider did not confirm delivery status; outcome marked UNKNOWN without fabricating recall.'
      : stoppedWhileInFlight
      ? 'Completed after Emergency Stop was activated while external request was already in flight (already-submitted external messages cannot be recalled).'
      : null;

    updateLedgerRow(db, ledgerId, finalStatus, failureReason, completedAt);
    entry.action_status = finalStatus;
    entry.failure_reason = failureReason;
    entry.completed_at = completedAt;

    return {
      authorized: true,
      status: finalStatus,
      result,
      reason: failureReason ?? 'Authorized and executed via Action Gateway.',
      ledgerEntry: entry,
      safetyState: latestSafety,
      dispatchedToExternal: wasDispatched,
    };
  } catch (err) {
    const completedAt = new Date().toISOString();
    const wasDispatched = getInFlightAction(actionId)?.dispatched_to_external === true;
    const msg = err instanceof Error ? err.message : 'Action execution failed';
    const latestSafety = getAuthoritativeSafetyState(db, req.businessId).state;

    if (err instanceof PreCommitAbortedError && !wasDispatched) {
      updateLedgerRow(db, ledgerId, 'CANCELLED', msg, completedAt, err.authorizationResult);
      entry.action_status = 'CANCELLED';
      entry.authorization_result = err.authorizationResult;
      entry.failure_reason = msg;
      entry.completed_at = completedAt;

      return {
        authorized: false,
        status: 'CANCELLED',
        reason: msg,
        ledgerEntry: entry,
        safetyState: latestSafety,
        dispatchedToExternal: false,
      };
    }

    const isUnknownError =
      err instanceof UncertainOutcomeError ||
      (err instanceof Error && err.name === 'UncertainOutcomeError') ||
      (err instanceof Error && err.name === 'AbortError' && wasDispatched);

    const finalStatus: ActionStatus = isUnknownError ? 'UNKNOWN' : 'FAILED';
    const finalMsg = isUnknownError
      ? `${msg} (External request was already in flight; provider outcome cannot be established and already-sent requests cannot be recalled.)`
      : msg;

    updateLedgerRow(db, ledgerId, finalStatus, finalMsg, completedAt);
    entry.action_status = finalStatus;
    entry.failure_reason = finalMsg;
    entry.completed_at = completedAt;

    return {
      authorized: true,
      status: finalStatus,
      reason: finalMsg,
      ledgerEntry: entry,
      safetyState: latestSafety,
      dispatchedToExternal: wasDispatched,
    };
  } finally {
    unregisterInFlightAction(actionId);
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

