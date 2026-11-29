import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { RippleEvent } from '../../shared/types';
import { api, type EnrichedProduct } from '../services/api';

interface RipplePageProps {
  onDataChanged: () => void;
}

export function RipplePage({ onDataChanged }: RipplePageProps) {
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [events, setEvents] = useState<RippleEvent[]>([]);
  const [products, setProducts] = useState<EnrichedProduct[]>([]);
  const [selectedProdId, setSelectedProdId] = useState('prod_do310');
  const [delta, setDelta] = useState('-8');
  const [triggering, setTriggering] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadRipple = async (st = statusFilter) => {
    try {
      const [evRes, invRes] = await Promise.all([api.getRippleEvents(st), api.getInventory()]);
      setEvents(evRes.events);
      setProducts(invRes.products);
      if (invRes.products.length > 0 && !invRes.products.some((p) => p.id === selectedProdId)) {
        setSelectedProdId(invRes.products[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load RIPPLE events.');
    }
  };

  useEffect(() => {
    void loadRipple(statusFilter);
  }, [statusFilter]);

  const handleStatusChange = async (id: string, status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED') => {
    setError(null);
    try {
      await api.updateRippleStatus(id, status);
      await loadRipple(statusFilter);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update RIPPLE status.');
    }
  };

  const handleSimulateShortage = async () => {
    setTriggering(true);
    setError(null);
    try {
      const numDelta = parseInt(delta, 10);
      await api.triggerRippleShortage(
        selectedProdId,
        Number.isNaN(numDelta) ? -6 : -Math.abs(numDelta),
        'Warehouse inspection discovered damaged stock — triggering RIPPLE shortage cascade'
      );
      await loadRipple(statusFilter);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to trigger shortage simulation.');
    } finally {
      setTriggering(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Live Shortage Trigger Bar (for instant Hackathon RIPPLE demonstration) */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-sm font-semibold text-slate-900">
            RIPPLE — Downstream Operational Impact Intelligence
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Deterministic relational engine tracing stock shortages, supplier delays, cancellations, and order edits across real database commitments.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            value={selectedProdId}
            onChange={(e) => setSelectedProdId(e.target.value)}
            className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          >
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.sku} · {p.name} ({p.physical_stock} phys / {p.available_stock} avail)
              </option>
            ))}
          </select>
          <input
            type="number"
            value={delta}
            onChange={(e) => setDelta(e.target.value)}
            aria-label="Stock reduction units"
            className="w-20 px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-lg"
          />
          <button
            type="button"
            disabled={triggering}
            onClick={handleSimulateShortage}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            {triggering ? 'Analyzing...' : 'Trigger Stock Shortage'}
          </button>
        </div>
      </div>

      {/* Status Filter */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
        {['ALL', 'OPEN', 'ACKNOWLEDGED', 'RESOLVED'].map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              statusFilter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {st === 'ALL' ? 'All Events' : st}
          </button>
        ))}
      </div>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {error}
        </div>
      )}

      {/* RIPPLE Events List */}
      <div className="space-y-4">
        {events.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500">
            No RIPPLE downstream impact events found for this filter.
          </div>
        ) : (
          events.map((ev) => {
            const affectedOrders = (ev.evidence.affected_orders ?? ev.evidence.now_fulfillable_orders ?? []) as Array<{
              order_number: string;
              customer?: string;
              customer_name?: string;
              quantity: number;
              status: string;
            }>;
            const affectedCustomers = (ev.evidence.affected_customers ?? []) as string[];

            return (
              <article key={ev.id} className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
                <div className="px-5 py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span
                        className={`font-semibold ${
                          ev.impact_type === 'STOCK_SHORTAGE' || ev.impact_type === 'SUPPLIER_DELAY'
                            ? 'text-red-700'
                            : ev.impact_type === 'CANCELLATION_RELEASE'
                            ? 'text-emerald-700'
                            : 'text-amber-700'
                        }`}
                      >
                        {ev.impact_type.replace(/_/g, ' ')}
                      </span>
                      <span>·</span>
                      <span className="font-mono">{ev.affected_entity}:{ev.affected_entity_id}</span>
                      <span>·</span>
                      <span className="font-mono tabular-nums">
                        {new Date(ev.created_at).toLocaleString()}
                      </span>
                    </div>
                    <h3 className="font-display text-base font-semibold text-slate-900 mt-1">
                      {ev.trigger_event}
                    </h3>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`text-xs font-mono font-medium mr-2 ${
                        ev.status === 'OPEN'
                          ? 'text-amber-700'
                          : ev.status === 'RESOLVED'
                          ? 'text-emerald-700'
                          : 'text-slate-600'
                      }`}
                    >
                      {ev.status}
                    </span>
                    {ev.status === 'OPEN' && (
                      <button
                        type="button"
                        onClick={() => handleStatusChange(ev.id, 'ACKNOWLEDGED')}
                        className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                      >
                        Acknowledge
                      </button>
                    )}
                    {ev.status !== 'RESOLVED' && (
                      <button
                        type="button"
                        onClick={() => handleStatusChange(ev.id, 'RESOLVED')}
                        className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 whitespace-nowrap"
                      >
                        Resolve
                      </button>
                    )}
                  </div>
                </div>

                <div className="px-5 py-4 grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
                  <div className="lg:col-span-7 space-y-3">
                    <div>
                      <div className="font-semibold text-slate-700 mb-1">Operational Impact Analysis</div>
                      <p className="text-sm text-slate-800 leading-relaxed">{ev.explanation}</p>
                    </div>
                    <div>
                      <div className="font-semibold text-slate-700 mb-1">Recommended Next Action</div>
                      <p className="text-slate-700 leading-relaxed">{ev.recommended_action}</p>
                    </div>
                    {affectedCustomers.length > 0 && (
                      <div className="text-slate-600">
                        Affected Customers: <strong className="text-slate-900">{affectedCustomers.join(', ')}</strong>
                      </div>
                    )}
                  </div>

                  <div className="lg:col-span-5 space-y-3">
                    <div className="font-semibold text-slate-700">Traceable Database Evidence</div>
                    {affectedOrders.length > 0 ? (
                      <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                        {affectedOrders.map((ord, idx) => (
                          <div key={idx} className="px-3 py-2 flex items-center justify-between font-mono tabular-nums">
                            <span>
                              {ord.order_number} · {ord.customer || ord.customer_name}
                            </span>
                            <span className="text-slate-600">
                              {ord.quantity} units · {ord.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <pre className="font-mono text-xs bg-slate-50 border border-slate-200 rounded-lg p-3 overflow-x-auto">
                        {JSON.stringify(ev.evidence, null, 2)}
                      </pre>
                    )}
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
