import React, { useState } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import type { UserRole } from '../../shared/types';
import { api, setAuthToken, type AuthStatusResponse, type AuthUserContext } from '../services/api';

interface AuthGateProps {
  status: AuthStatusResponse;
  onAuthenticated: (user: AuthUserContext) => void;
}

export function AuthGate({ status, onAuthenticated }: AuthGateProps) {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [role, setRole] = useState<UserRole>('OWNER');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isClaimFlow = status.requiresInitialClaim;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (isClaimFlow) {
      if (passcode.trim().length < 6) {
        setError('Choose a workspace owner passcode of at least 6 characters.');
        return;
      }
      if (passcode !== confirmPasscode) {
        setError('Passcodes do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const res = isClaimFlow
        ? await api.claimOwner(passcode.trim())
        : await api.login(passcode.trim(), role);
      setAuthToken(res.token);
      onAuthenticated(res.auth);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center gap-2.5 text-slate-900 mb-6">
          <ShieldCheck className="w-6 h-6 text-slate-900 shrink-0" />
          <span className="font-display text-lg font-bold tracking-tight">ORDER DESK</span>
        </div>

        <h1 className="font-display text-2xl font-semibold text-slate-900 mb-2">
          {isClaimFlow ? 'Initialize Workspace Owner Access' : 'Sign in to Northstar Supplies'}
        </h1>
        <p className="text-sm text-slate-600 leading-relaxed mb-6">
          {isClaimFlow
            ? 'Set a workspace owner passcode to protect the Action Gateway, Emergency Stop reactivation, and operational records. Stored on the server as a salted scrypt hash.'
            : 'Enter your workspace passcode to open the ORDER DESK operations console with server-verified session authorization.'}
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="passcode" className="block text-sm font-medium text-slate-700 mb-1.5">
              {isClaimFlow ? 'Create Owner Passcode' : 'Workspace Passcode'}
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="passcode"
                type="password"
                autoFocus
                required
                minLength={isClaimFlow ? 6 : 1}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder={isClaimFlow ? 'Minimum 6 characters' : 'Enter passcode'}
                className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:border-slate-900"
              />
            </div>
          </div>

          {isClaimFlow ? (
            <div>
              <label htmlFor="confirm-passcode" className="block text-sm font-medium text-slate-700 mb-1.5">
                Confirm Owner Passcode
              </label>
              <input
                id="confirm-passcode"
                type="password"
                required
                minLength={6}
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="Re-enter passcode"
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:border-slate-900"
              />
            </div>
          ) : (
            <div>
              <label htmlFor="role" className="block text-sm font-medium text-slate-700 mb-1.5">
                Session Role
              </label>
              <select
                id="role"
                value={role}
                onChange={(e) => setRole(e.target.value as UserRole)}
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:border-slate-900"
              >
                <option value="OWNER">Owner — Claire Donovan (Full Authority & Kill Switch Reactivation)</option>
                <option value="OPERATOR">Operator — Samir Patel (Order Ops & Emergency Stop Activation)</option>
                <option value="VIEWER">Viewer — Hannah Brooks (Read-Only Audit Access)</option>
              </select>
            </div>
          )}

          {error && (
            <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 bg-slate-900 text-white text-sm font-medium rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors"
          >
            {submitting
              ? 'Verifying...'
              : isClaimFlow
              ? 'Claim Owner Access & Launch Console'
              : 'Sign In'}
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-slate-100 text-xs text-slate-500 flex items-center justify-between">
          <span>Synthetic Demo · NORTHSTAR SUPPLIES</span>
          <span className="font-mono">RBAC Enforced</span>
        </div>
      </div>
    </div>
  );
}
