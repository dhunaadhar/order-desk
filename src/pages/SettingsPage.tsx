import React, { useEffect, useState } from 'react';
import type { Business, BusinessPolicies, SystemSafetyState, User } from '../../shared/types';
import { api, setAuthToken, type AuthUserContext } from '../services/api';

interface SettingsPageProps {
  currentUser: AuthUserContext;
  onUserChanged: (user: AuthUserContext) => void;
  onDataChanged: () => void;
  onOpenSafety: () => void;
  onSignedOut: () => void;
}

export function SettingsPage({
  currentUser,
  onUserChanged,
  onDataChanged,
  onOpenSafety,
  onSignedOut,
}: SettingsPageProps) {
  const [business, setBusiness] = useState<Business | null>(null);
  const [safety, setSafety] = useState<SystemSafetyState | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [queued, setQueued] = useState<
    Array<{ id: string; action_type: string; kind: string; status: string; correlation_id: string; updated_at: string }>
  >([]);
  const [policies, setPolicies] = useState<BusinessPolicies | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const [settingsRes, safetyRes] = await Promise.all([api.getSettings(), api.getSafety()]);
      setBusiness(settingsRes.business);
      setPolicies(settingsRes.business.policies);
      setSafety(safetyRes.safety_state);
      setUsers(settingsRes.users);
      setQueued(safetyRes.queued_actions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load settings.');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleSavePolicies = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policies) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.updatePolicies({
        max_autonomous_order_total: Number(policies.max_autonomous_order_total),
        allow_partial_fulfillment_offer: policies.allow_partial_fulfillment_offer,
        require_approval_on_shortage: policies.require_approval_on_shortage,
        require_approval_on_complaints: policies.require_approval_on_complaints,
        auto_send_thank_you: policies.auto_send_thank_you,
        duplicate_order_window_minutes: Number(policies.duplicate_order_window_minutes),
      });
      setBusiness(res.business);
      setPolicies(res.business.policies);
      setFeedback('Business policies saved to SQLite.');
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save policies.');
    } finally {
      setSaving(false);
    }
  };

  const handleRoleSwitch = async (role: 'OWNER' | 'OPERATOR' | 'VIEWER') => {
    setError(null);
    try {
      const res = await api.switchRole(role);
      setAuthToken(res.token);
      onUserChanged(res.auth);
      setFeedback(`Switched active session to ${res.auth.role} (${res.auth.name}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch role.');
    }
  };

  const handleSignOut = async () => {
    try {
      await api.logout();
    } finally {
      setAuthToken(null);
      onSignedOut();
    }
  };

  if (!business || !policies || !safety) {
    return <div className="text-sm text-slate-500">Loading workspace settings...</div>;
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {error}
        </div>
      )}
      {feedback && (
        <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2.5">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Business Policies */}
        <form onSubmit={handleSavePolicies} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Autonomous Execution Policies — {business.name}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Enforced deterministically by the backend Action Gateway. Neither customer messages nor Business Memory may override these rules.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Max Autonomous Order Total ({business.currency})
              </label>
              <input
                type="number"
                min="1"
                step="10"
                value={policies.max_autonomous_order_total}
                onChange={(e) =>
                  setPolicies({ ...policies, max_autonomous_order_total: Number(e.target.value) })
                }
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Duplicate Order Window (Minutes)
              </label>
              <input
                type="number"
                min="1"
                max="1440"
                value={policies.duplicate_order_window_minutes}
                onChange={(e) =>
                  setPolicies({ ...policies, duplicate_order_window_minutes: Number(e.target.value) })
                }
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="space-y-2.5 pt-2 text-xs text-slate-700">
            <label className="flex items-center gap-2.5">
              <input
                type="checkbox"
                checked={policies.allow_partial_fulfillment_offer}
                onChange={(e) =>
                  setPolicies({ ...policies, allow_partial_fulfillment_offer: e.target.checked })
                }
              />
              Offer partial fulfillment when requested stock exceeds available quantity
            </label>
            <label className="flex items-center gap-2.5">
              <input
                type="checkbox"
                checked={policies.require_approval_on_shortage}
                onChange={(e) =>
                  setPolicies({ ...policies, require_approval_on_shortage: e.target.checked })
                }
              />
              Require human approval on orders encountering inventory shortages
            </label>
            <label className="flex items-center gap-2.5">
              <input
                type="checkbox"
                checked={policies.require_approval_on_complaints}
                onChange={(e) =>
                  setPolicies({ ...policies, require_approval_on_complaints: e.target.checked })
                }
              />
              Always escalate damaged/missing/refund complaints without promising refunds
            </label>
            <label className="flex items-center gap-2.5">
              <input
                type="checkbox"
                checked={policies.auto_send_thank_you}
                onChange={(e) => setPolicies({ ...policies, auto_send_thank_you: e.target.checked })}
              />
              Include concise thank-you note after confirmed order notifications
            </label>
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={saving || (currentUser.role !== 'OWNER' && currentUser.role !== 'ADMIN')}
              className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Policy Settings'}
            </button>
          </div>
        </form>

        {/* Session, RBAC & Safety Queues */}
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Access Control &amp; Active Session
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Signed in as {currentUser.name} ({currentUser.email}) · Role: {currentUser.role}
                </p>
              </div>
              <button
                type="button"
                onClick={handleSignOut}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Sign Out
              </button>
            </div>

            <div className="text-xs text-slate-600">
              Test RBAC enforcement by stepping down to Operator or Viewer (re-elevation to Owner requires Owner sign-in):
            </div>

            <div className="flex flex-wrap gap-2">
              {users.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  disabled={currentUser.role === u.role}
                  onClick={() => handleRoleSwitch(u.role as 'OWNER' | 'OPERATOR' | 'VIEWER')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap ${
                    currentUser.role === u.role
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {u.role}: {u.name}
                </button>
              ))}
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Queued Tasks &amp; Autonomous Retries
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Activating Emergency Stop cancels pending queued tasks and invalidates pending retries atomically.
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenSafety}
                className="px-3 py-1.5 text-xs font-medium bg-red-600 text-white rounded-md hover:bg-red-700 whitespace-nowrap"
              >
                Safety Control
              </button>
            </div>

            {queued.length === 0 ? (
              <p className="text-xs text-slate-500">No queued actions or retries recorded yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-56 overflow-y-auto">
                {queued.map((q) => (
                  <div key={q.id} className="px-3.5 py-2 flex items-center justify-between text-xs">
                    <div>
                      <span className="font-mono text-slate-900">{q.kind}</span>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="text-slate-600">{q.action_type}</span>
                    </div>
                    <span
                      className={`font-mono font-medium ${
                        q.status === 'PENDING'
                          ? 'text-amber-700'
                          : q.status === 'CANCELLED' || q.status === 'INVALIDATED'
                          ? 'text-red-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {q.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
