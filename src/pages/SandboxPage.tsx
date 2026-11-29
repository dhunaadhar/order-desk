import React, { useEffect, useState } from 'react';
import { RotateCcw, Send } from 'lucide-react';
import { formatCurrency } from '../../shared/currency';
import type {
  ChannelType,
  Customer,
  InboundProcessingResult,
  SystemSafetyState,
} from '../../shared/types';
import { api, type SandboxScenarioItem } from '../services/api';

interface SandboxPageProps {
  safety: SystemSafetyState | null;
  onDataChanged: () => void;
  onOpenSafety: () => void;
}

const SIMULATED_CHANNELS: ChannelType[] = [
  'GMAIL',
  'SMS',
];

export function SandboxPage({ safety, onDataChanged, onOpenSafety }: SandboxPageProps) {
  const [scenarios, setScenarios] = useState<SandboxScenarioItem[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [channel, setChannel] = useState<ChannelType>('GMAIL');
  const [customerIdentity, setCustomerIdentity] = useState('elena@vancearch.example');
  const [claimedName, setClaimedName] = useState('');
  const [content, setContent] = useState(
    'Hello, I need 12 premium notebooks and 10 blue pens delivered tomorrow.'
  );
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>('normal_order');
  const [submitting, setSubmitting] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<InboundProcessingResult | null>(null);
  const [history, setHistory] = useState<InboundProcessingResult[]>([]);

  useEffect(() => {
    void (async () => {
      try {
        const [scRes, custRes] = await Promise.all([api.getSandboxScenarios(), api.getCustomers()]);
        setScenarios(scRes.scenarios);
        setCustomers(custRes.customers);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load sandbox configuration.');
      }
    })();
  }, []);

  const applyScenario = (sc: SandboxScenarioItem) => {
    setSelectedScenarioId(sc.id);
    setChannel(sc.channel);
    setCustomerIdentity(sc.customer_identity);
    setClaimedName('');
    setContent(sc.message);
    setSimulateFailure(Boolean(sc.simulate_outbound_failure));
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.submitSandboxMessage({
        channel,
        customer_identity: customerIdentity.trim(),
        claimed_name: claimedName.trim() || undefined,
        content: content.trim(),
        simulate_outbound_failure: simulateFailure,
      });
      setResult(res);
      setHistory((prev) => [res, ...prev].slice(0, 8));
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sandbox submission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    setError(null);
    try {
      await api.resetDemoData();
      setResult(null);
      setHistory([]);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset demo data.');
    } finally {
      setResetting(false);
    }
  };

  const identityOptions: Array<{ label: string; identity: string; channel: ChannelType }> = [];
  for (const c of customers) {
    for (const id of c.identities ?? []) {
      identityOptions.push({
        label: `${c.name} — ${id.channel} (${id.external_identity})`,
        identity: id.external_identity,
        channel: id.channel,
      });
    }
  }

  return (
    <div className="space-y-6">
      {/* Header Strip */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <div className="text-xs text-slate-500">
            SIMULATED Multi-Channel Pipeline · Executes Real Backend Order Engine, Gemini API, Action Gateway &amp; SQLite
          </div>
          <h2 className="font-display text-lg font-semibold text-slate-900 mt-0.5">
            Autonomous Operations Sandbox
          </h2>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onOpenSafety}
            className={`px-3.5 py-2 text-xs font-medium rounded-lg border whitespace-nowrap ${
              safety?.emergency_stop
                ? 'bg-red-600 text-white border-red-600 hover:bg-red-700'
                : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
            }`}
          >
            Safety Mode: {safety?.execution_mode.replace('_', ' ') ?? 'LOADING'}
          </button>
          <button
            type="button"
            onClick={handleReset}
            disabled={resetting}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {resetting ? 'Resetting...' : 'Reset Demo Data'}
          </button>
        </div>
      </div>

      {/* Main Two-Column Sandbox Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Composer & Scenario Selector */}
        <div className="xl:col-span-5 space-y-6">
          {/* Message Composer */}
          <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Inbound Message Composer
              </h3>
              <span className="text-xs font-mono text-amber-700">SIMULATED CHANNEL</span>
            </div>

            {/* Channel Selector */}
            <div>
              <span className="block text-xs font-medium text-slate-600 mb-1.5">
                Channel (SIMULATED)
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {SIMULATED_CHANNELS.map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    onClick={() => setChannel(ch)}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                      channel === ch
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {ch}
                  </button>
                ))}
              </div>
            </div>

            {/* Customer / Sender Identity */}
            <div>
              <label htmlFor="sb-customer-preset" className="block text-xs font-medium text-slate-600 mb-1.5">
                Customer Identity Preset
              </label>
              <select
                id="sb-customer-preset"
                value={customerIdentity}
                onChange={(e) => {
                  const val = e.target.value;
                  setCustomerIdentity(val);
                  const found = identityOptions.find((o) => o.identity === val);
                  if (found) setChannel(found.channel);
                }}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900"
              >
                {identityOptions.map((opt, idx) => (
                  <option key={`${opt.identity}-${idx}`} value={opt.identity}>
                    {opt.label}
                  </option>
                ))}
                <option value="dispatch@apexpaper.example">Apex Paper &amp; Goods Ltd. (Supplier Email)</option>
                <option value="unverified_alex_wa">Ambiguous Sender: Alex Rivera (2 matching accounts)</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="sb-sender" className="block text-xs font-medium text-slate-600 mb-1">
                  Sender Handle / Phone / Email
                </label>
                <input
                  id="sb-sender"
                  type="text"
                  required
                  value={customerIdentity}
                  onChange={(e) => setCustomerIdentity(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="sb-claimed" className="block text-xs font-medium text-slate-600 mb-1">
                  Optional Claimed Name
                </label>
                <input
                  id="sb-claimed"
                  type="text"
                  value={claimedName}
                  onChange={(e) => setClaimedName(e.target.value)}
                  placeholder="e.g. Alex Rivera"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            {/* Message Content */}
            <div>
              <label htmlFor="sb-message" className="block text-xs font-medium text-slate-600 mb-1.5">
                Customer or Supplier Message
              </label>
              <textarea
                id="sb-message"
                rows={4}
                required
                value={content}
                onChange={(e) => setContent(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-600 select-none">
              <input
                type="checkbox"
                checked={simulateFailure}
                onChange={(e) => setSimulateFailure(e.target.checked)}
                className="rounded border-slate-300"
              />
              Simulate outbound provider failure (HTTP 503 + autonomous retry queue)
            </label>

            {error && (
              <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-slate-900 text-white text-sm font-medium rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors"
            >
              <Send className="w-4 h-4" />
              {submitting ? 'Running Backend Pipeline...' : `Submit Simulated ${channel} Message`}
            </button>
          </form>

          {/* 15 Scenario Presets */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Verification Scenarios ({scenarios.length})
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Select any scenario to populate the composer and test end-to-end backend enforcement.
              </p>
            </div>
            <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
              {scenarios.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => applyScenario(sc)}
                  className={`w-full text-left px-5 py-3 hover:bg-slate-50 transition-colors ${
                    selectedScenarioId === sc.id ? 'bg-slate-50' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">{sc.title}</span>
                    <span className="text-xs text-slate-500 font-mono">
                      {sc.channel} · {sc.category}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1 line-clamp-2">{sc.description}</p>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Live Execution Pipeline Trace & Results */}
        <div className="xl:col-span-7 space-y-6">
          {!result ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Live Pipeline Execution Inspector
              </h3>
              <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                Submit a simulated message on the left to watch ORDER DESK execute the real production backend pipeline:
                provider normalization, message deduplication, customer identity resolution, server-side Gemini structured
                interpretation, authoritative catalogue &amp; stock validation, Action Gateway authorization, atomic
                SQLite reservations, RIPPLE downstream impact analysis, and Action Ledger recording.
              </p>
              <div className="mt-6 pt-5 border-t border-slate-100 text-xs text-slate-500 space-y-1.5">
                <div>1. Try &quot;Normal Customer Order&quot; to verify end-to-end order creation and stock reservation.</div>
                <div>2. Click &quot;Safety Mode&quot; to activate Emergency Stop, then submit &quot;Emergency Stop Verification Order&quot;.</div>
                <div>3. Observe the message retained, order rejected, stock unchanged, and zero outbound response sent.</div>
              </div>
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
              {/* Top Result Summary */}
              <div className="p-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs text-slate-500 font-mono">
                    Correlation {result.correlation_id} · Safety Mode: {result.safety_state.execution_mode}
                  </div>
                  <h3 className="font-display text-base font-semibold text-slate-900 mt-0.5">
                    {result.blocked_by_safety
                      ? 'Autonomous Execution Blocked by Safety / Security Control'
                      : result.order
                      ? `Order ${result.order.order_number} — ${result.order.status.replace(/_/g, ' ')}`
                      : result.interpretation
                      ? `Processed Intent: ${result.interpretation.intent.replace(/_/g, ' ')}`
                      : 'Inbound Message Processed'}
                  </h3>
                </div>
                {result.order && (
                  <div className="text-right font-mono tabular-nums">
                    <div className="text-sm font-semibold text-slate-900">
                      {formatCurrency(result.order.total, result.order.currency)} {result.order.currency}
                    </div>
                    <div className="text-xs text-slate-500">
                      {result.order.items?.length ?? 0} line item(s)
                    </div>
                  </div>
                )}
              </div>

              {result.error && (
                <div className="p-5 bg-red-50 text-xs text-red-800">
                  <strong>Pipeline Error:</strong> {result.error}
                </div>
              )}

              {/* Actual Processing Stages */}
              <div className="p-5">
                <h4 className="text-xs font-semibold text-slate-700 mb-3">
                  Backend Pipeline Execution Trace
                </h4>
                <ol className="space-y-2.5">
                  {result.stages.map((st, idx) => (
                    <li key={`${st.stage}-${idx}`} className="flex items-start justify-between gap-4 text-xs">
                      <div className="min-w-0">
                        <span className="font-mono text-slate-400 mr-2">{String(idx + 1).padStart(2, '0')}.</span>
                        <span className="font-semibold text-slate-900">{st.stage}</span>
                        <span className="text-slate-400 mx-1.5">—</span>
                        <span className="text-slate-700">{st.detail}</span>
                      </div>
                      <span
                        className={`font-mono font-medium shrink-0 ${
                          st.status === 'OK'
                            ? 'text-emerald-700'
                            : st.status === 'BLOCKED' || st.status === 'FAILED'
                            ? 'text-red-700'
                            : 'text-amber-700'
                        }`}
                      >
                        {st.status}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>

              {/* Simulated Outbound Reply */}
              <div className="p-5">
                <h4 className="text-xs font-semibold text-slate-700 mb-2">
                  Simulated Customer Reply ({result.outbound_messages.length})
                </h4>
                {result.outbound_messages.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No outbound message sent (either blocked by Emergency Stop / security guard, or held for human review).
                  </p>
                ) : (
                  <div className="space-y-2">
                    {result.outbound_messages.map((out) => (
                      <div key={out.id} className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-sm text-slate-800">
                        <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
                          <span>
                            {out.channel} ({out.is_simulated ? 'SIMULATED' : 'LIVE'}) → {out.recipient}
                          </span>
                          <span className="font-mono font-medium text-slate-700">{out.status}</span>
                        </div>
                        <p className="leading-relaxed">{out.content}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Gemini Structured Output */}
              {result.interpretation && (
                <div className="p-5">
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="text-xs font-semibold text-slate-700">
                      Gemini Structured Interpretation (Zod-Validated)
                    </h4>
                    <span className="text-xs font-mono text-slate-500">
                      {result.interpretation.model_used || 'gemini-4-hydrogen'} · confidence{' '}
                      {(result.interpretation.confidence * 100).toFixed(0)}%
                    </span>
                  </div>
                  <pre className="text-xs font-mono bg-slate-900 text-slate-100 rounded-lg p-3.5 overflow-x-auto leading-relaxed">
                    {JSON.stringify(result.interpretation, null, 2)}
                  </pre>
                </div>
              )}

              {/* RIPPLE & Action Ledger Impact */}
              {(result.ripple_events.length > 0 || result.ledger_entries.length > 0) && (
                <div className="p-5 space-y-4">
                  {result.ripple_events.length > 0 && (
                    <div>
                      <h4 className="text-xs font-semibold text-amber-800 mb-2">
                        RIPPLE Downstream Impact Generated ({result.ripple_events.length})
                      </h4>
                      {result.ripple_events.map((ev) => (
                        <div key={ev.id} className="text-xs text-slate-700 bg-amber-50 border border-amber-200 rounded-lg p-3 mb-2">
                          <div className="font-semibold text-slate-900">{ev.trigger_event}</div>
                          <p className="mt-1">{ev.explanation}</p>
                          <p className="mt-1 text-amber-900">Recommended: {ev.recommended_action}</p>
                        </div>
                      ))}
                    </div>
                  )}

                  <div>
                    <h4 className="text-xs font-semibold text-slate-700 mb-2">
                      Action Ledger Entries Recorded ({result.ledger_entries.length})
                    </h4>
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                      {result.ledger_entries.map((entry) => (
                        <div key={entry.id} className="px-3.5 py-2.5 text-xs flex items-start justify-between gap-4">
                          <div>
                            <span className="font-mono font-medium text-slate-900">{entry.action_type}</span>
                            <span className="text-slate-400 mx-1.5">·</span>
                            <span className="text-slate-700">{entry.payload_summary}</span>
                            {entry.failure_reason && (
                              <div className="text-red-700 mt-0.5">{entry.failure_reason}</div>
                            )}
                          </div>
                          <span
                            className={`font-mono font-medium shrink-0 ${
                              entry.action_status === 'EXECUTED'
                                ? 'text-emerald-700'
                                : entry.action_status === 'REJECTED' || entry.action_status === 'FAILED'
                                ? 'text-red-700'
                                : 'text-amber-700'
                            }`}
                          >
                            {entry.action_status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Recent Sandbox Session History */}
          {history.length > 1 && (
            <div className="bg-white border border-slate-200 rounded-lg p-5">
              <h4 className="text-xs font-semibold text-slate-700 mb-3">
                Recent Sandbox Runs This Session
              </h4>
              <div className="divide-y divide-slate-100">
                {history.map((h) => (
                  <button
                    key={h.correlation_id}
                    type="button"
                    onClick={() => setResult(h)}
                    className="w-full text-left py-2 flex items-center justify-between text-xs hover:bg-slate-50 px-2 rounded"
                  >
                    <span className="font-mono text-slate-600">{h.correlation_id}</span>
                    <span className="text-slate-800 truncate mx-3 flex-1">
                      {h.interpretation?.intent ?? 'Processed'}{' '}
                      {h.order ? `→ ${h.order.order_number}` : ''}
                    </span>
                    <span className={h.blocked_by_safety ? 'text-red-700 font-medium' : 'text-emerald-700 font-medium'}>
                      {h.blocked_by_safety ? 'BLOCKED' : 'COMPLETED'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
