import React, { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import type { ActionLedgerEntry } from '../../shared/types';
import { api } from '../services/api';

const STATUS_OPTIONS = [
  'ALL',
  'EXECUTED',
  'REJECTED',
  'AWAITING_APPROVAL',
  'AUTHORIZED',
  'CANCELLED',
  'FAILED',
  'UNKNOWN',
];

export function LedgerPage() {
  const [status, setStatus] = useState('ALL');
  const [search, setSearch] = useState('');
  const [entries, setEntries] = useState<ActionLedgerEntry[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await api.getLedger({ status, search });
      setEntries(res.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Action Ledger.');
    }
  };

  useEffect(() => {
    void load();
  }, [status, search]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {STATUS_OPTIONS.map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatus(st)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                status === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {st === 'ALL' ? 'All Actions' : st.replace(/_/g, ' ')}
            </button>
          ))}
        </div>

        <div className="relative max-w-xs w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search target, actor, correlation ID..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
          />
        </div>
      </div>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Operational Action Ledger ({entries.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Authoritative SQLite record of every proposed, authorized, held, executed, cancelled, failed, unknown, and rejected consequential action.
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                <th className="py-2.5 px-5 font-medium">Timestamp</th>
                <th className="py-2.5 px-3 font-medium">Action Type</th>
                <th className="py-2.5 px-3 font-medium">Actor</th>
                <th className="py-2.5 px-3 font-medium">Target</th>
                <th className="py-2.5 px-3 font-medium">Authorization</th>
                <th className="py-2.5 px-5 font-medium text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-sm text-slate-500">
                    No ledger records match your search or filter.
                  </td>
                </tr>
              ) : (
                entries.map((entry) => {
                  const isOpen = expandedId === entry.id;
                  return (
                    <React.Fragment key={entry.id}>
                      <tr
                        onClick={() => setExpandedId(isOpen ? null : entry.id)}
                        className="hover:bg-slate-50/70 cursor-pointer"
                      >
                        <td className="py-2.5 px-5 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {new Date(entry.created_at).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                          {entry.action_type}
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                          {entry.requested_by}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                          {entry.target_reference}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                          {entry.authorization_result}
                        </td>
                        <td className="py-2.5 px-5 text-right whitespace-nowrap font-semibold">
                          <span
                            className={
                              entry.action_status === 'EXECUTED'
                                ? 'text-emerald-700'
                                : entry.action_status === 'REJECTED' || entry.action_status === 'FAILED'
                                ? 'text-red-700'
                                : entry.action_status === 'AWAITING_APPROVAL' || entry.action_status === 'UNKNOWN'
                                ? 'text-amber-700'
                                : 'text-slate-600'
                            }
                          >
                            {entry.action_status}
                          </span>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-slate-50/70">
                          <td colSpan={6} className="px-6 py-4 text-xs space-y-1.5 text-slate-700">
                            <div>
                              <span className="font-semibold text-slate-900">Summary:</span> {entry.payload_summary}
                            </div>
                            <div className="font-mono">
                              <span className="font-semibold text-slate-900">Ledger ID:</span> {entry.id} ·{' '}
                              <span className="font-semibold text-slate-900">Correlation ID:</span> {entry.correlation_id}
                              {entry.completed_at ? ` · Completed: ${new Date(entry.completed_at).toLocaleString()}` : ''}
                            </div>
                            {entry.failure_reason && (
                              <div className="text-red-700">
                                <span className="font-semibold">Reason / Failure Detail:</span> {entry.failure_reason}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
