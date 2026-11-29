import React, { useState } from 'react';
import { ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { ExecutionMode, SystemSafetyState, UserRole } from '../../shared/types';
import { api } from '../services/api';

interface SafetyModalProps {
  safety: SystemSafetyState;
  userRole: UserRole;
  onClose: () => void;
  onUpdated: () => void;
}

export function SafetyModal({ safety, userRole, onClose, onUpdated }: SafetyModalProps) {
  const [targetMode, setTargetMode] = useState<ExecutionMode>(
    safety.emergency_stop ? 'NORMAL' : 'EMERGENCY_STOP'
  );
  const [reason, setReason] = useState(
    safety.emergency_stop
      ? 'Authorized owner verification complete; resuming normal policy-bounded execution.'
      : 'Immediate operator intervention via Emergency Stop control.'
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [aiTestResult, setAiTestResult] = useState<string | null>(null);

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await api.setSafetyMode(targetMode, reason);
      if (res.state.emergency_stop) {
        const inFlightNote =
          res.in_flight_external_actions.length > 0
            ? ` ${res.in_flight_external_actions.length} already-dispatched external action(s) remain in flight (cannot be recalled; tracked to EXECUTED, FAILED, or UNKNOWN).`
            : ' 0 external requests were in flight.';
        setFeedback(
          `EMERGENCY STOP ACTIVE (epoch ${res.state.safety_epoch}). ${res.aborted_pre_dispatch_actions} pre-dispatch action(s) cancelled, ${res.cancelled_queued_actions} queued task(s) cancelled, ${res.invalidated_retries} retry(s) invalidated.${inFlightNote} Ledger: ${res.ledger_entry_id}`
        );
      } else {
        setFeedback(
          `System transitioned to ${res.state.execution_mode} (epoch ${res.state.safety_epoch}). Ledger: ${res.ledger_entry_id}`
        );
      }
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update safety state.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTestAiReactivation = async () => {
    setAiTestResult(null);
    const res = await api.testAiReactivation();
    setAiTestResult(
      `HTTP ${res.status} — ${res.data.error || 'Blocked'} (Recorded in Action Ledger as DENIED_NON_HUMAN_ACTOR)`
    );
    onUpdated();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="safety-dialog-title"
        className="w-full max-w-lg bg-white border border-slate-200 rounded-xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            {safety.emergency_stop ? (
              <ShieldAlert className="w-5 h-5 text-red-600" />
            ) : (
              <ShieldCheck className="w-5 h-5 text-slate-900" />
            )}
            <h2 id="safety-dialog-title" className="font-display text-base font-semibold text-slate-900">
              Action Gateway &amp; Emergency Kill Switch
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close safety dialog"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="text-sm text-slate-700 space-y-1 pb-4 border-b border-slate-200">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Authoritative Database Mode</span>
              <span
                className={`font-semibold ${
                  safety.emergency_stop
                    ? 'text-red-700'
                    : safety.execution_mode === 'RESTRICTED'
                    ? 'text-amber-700'
                    : 'text-emerald-700'
                }`}
              >
                {safety.execution_mode.replace('_', ' ')}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Last changed by {safety.changed_by}</span>
              <span className="font-mono tabular-nums">
                {new Date(safety.changed_at).toLocaleString()}
              </span>
            </div>
            <p className="text-xs text-slate-600 pt-1">Reason: {safety.reason}</p>
          </div>

          <form onSubmit={handleApply} className="space-y-4">
            <div>
              <span className="block text-xs font-medium text-slate-600 mb-2">Target Execution Mode</span>
              <div className="grid grid-cols-3 gap-2">
                {(['NORMAL', 'RESTRICTED', 'EMERGENCY_STOP'] as ExecutionMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setTargetMode(mode);
                      if (mode === 'EMERGENCY_STOP') {
                        setReason('Immediate operator intervention via Emergency Stop control.');
                      } else if (mode === 'RESTRICTED') {
                        setReason('Requiring human approval for all autonomous consequential actions.');
                      } else {
                        setReason('Authorized owner resuming policy-bounded autonomous operations.');
                      }
                    }}
                    className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                      targetMode === mode
                        ? mode === 'EMERGENCY_STOP'
                          ? 'bg-red-600 text-white border-red-600'
                          : 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {mode === 'EMERGENCY_STOP' ? 'Emergency Stop' : mode === 'RESTRICTED' ? 'Restricted' : 'Normal'}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="safety-reason" className="block text-xs font-medium text-slate-600 mb-1.5">
                Audit Reason (Recorded in Action Ledger)
              </label>
              <input
                id="safety-reason"
                type="text"
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
              />
            </div>

            {safety.emergency_stop && targetMode !== 'EMERGENCY_STOP' && userRole !== 'OWNER' && userRole !== 'ADMIN' && (
              <p className="text-xs text-amber-700">
                Your current role ({userRole}) cannot reactivate from Emergency Stop. Only an authenticated OWNER or ADMIN can reactivate.
              </p>
            )}

            {error && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {error}
              </div>
            )}
            {feedback && (
              <div className="text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                {feedback}
              </div>
            )}

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={handleTestAiReactivation}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                Test AI Reactivation Block
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className={`px-4 py-2 text-xs font-medium text-white rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 ${
                    targetMode === 'EMERGENCY_STOP'
                      ? 'bg-red-600 hover:bg-red-700'
                      : 'bg-slate-900 hover:bg-slate-800'
                  }`}
                >
                  {submitting
                    ? 'Applying...'
                    : targetMode === 'EMERGENCY_STOP'
                    ? 'Activate Emergency Stop'
                    : `Set Mode: ${targetMode}`}
                </button>
              </div>
            </div>
          </form>

          {aiTestResult && (
            <div className="text-xs font-mono text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {aiTestResult}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
