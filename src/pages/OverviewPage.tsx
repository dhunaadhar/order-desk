import React from 'react';
import { ArrowRight, ShieldAlert } from 'lucide-react';
import { formatCurrency } from '../../shared/currency';
import type { OverviewResponse } from '../services/api';

interface OverviewPageProps {
  data: OverviewResponse | null;
  loading: boolean;
  onNavigate: (tab: string) => void;
  onOpenSafety: () => void;
}

export function OverviewPage({ data, loading, onNavigate, onOpenSafety }: OverviewPageProps) {
  if (loading && !data) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {[1, 2, 3, 4, 5].map((n) => (
            <div key={n} className="h-24 bg-white border border-slate-200 rounded-lg" />
          ))}
        </div>
        <div className="h-64 bg-white border border-slate-200 rounded-lg" />
      </div>
    );
  }

  if (!data) return null;

  const { metrics, safety_state, low_stock_items, open_ripple_list, recent_actions, recent_orders } = data;

  return (
    <div className="space-y-8">
      {/* Safety Banner if Emergency Stop or Restricted */}
      {safety_state.emergency_stop && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-sm font-semibold text-red-900">
                Emergency Stop Active — All Autonomous Consequential Execution Blocked
              </h2>
              <p className="text-xs text-red-800 mt-0.5">
                Inbound messages and audit logs remain preserved. Autonomous orders, inventory mutations, and outbound messages are rejected at the backend Action Gateway. Reason: {safety_state.reason}
              </p>
            </div>
          </div>
          <button
            onClick={onOpenSafety}
            className="px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-lg whitespace-nowrap shrink-0"
          >
            Manage Reactivation
          </button>
        </div>
      )}

      {/* KPI Strip — 100% Real SQLite Metrics, Tabular Numerals, Clean Hairlines */}
      <section aria-label="Operational Summary">
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 bg-white border border-slate-200 rounded-lg divide-y md:divide-y-0 md:divide-x divide-slate-200">
          <button
            type="button"
            onClick={() => onNavigate('orders')}
            className="text-left p-5 hover:bg-slate-50/70 transition-colors"
          >
            <div className="text-xs text-slate-500">Orders Processed</div>
            <div className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">
              {metrics.orders_processed}
            </div>
            <div className="text-xs text-slate-500 mt-1 tabular-nums">
              {metrics.total_orders} total records
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('orders')}
            className="text-left p-5 hover:bg-slate-50/70 transition-colors"
          >
            <div className="text-xs text-slate-500">Pending Orders</div>
            <div className="font-mono tabular-nums text-2xl font-semibold text-amber-700 mt-1.5">
              {metrics.pending_orders}
            </div>
            <div className="text-xs text-slate-500 mt-1">Approval / Hold / Clarify</div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('inventory')}
            className="text-left p-5 hover:bg-slate-50/70 transition-colors"
          >
            <div className="text-xs text-slate-500">Low-Stock Products</div>
            <div
              className={`font-mono tabular-nums text-2xl font-semibold mt-1.5 ${
                metrics.low_stock_products > 0 ? 'text-red-700' : 'text-slate-900'
              }`}
            >
              {metrics.low_stock_products}
            </div>
            <div className="text-xs text-slate-500 mt-1">At or below reorder level</div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('inbox')}
            className="text-left p-5 hover:bg-slate-50/70 transition-colors"
          >
            <div className="text-xs text-slate-500">Inbox Needs Attention</div>
            <div className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">
              {metrics.conversations_needing_attention}
            </div>
            <div className="text-xs text-slate-500 mt-1">Escalated or unread threads</div>
          </button>

          <button
            type="button"
            onClick={onOpenSafety}
            className="text-left p-5 hover:bg-slate-50/70 transition-colors"
          >
            <div className="text-xs text-slate-500">Current Safety Mode</div>
            <div
              className={`font-display text-lg font-semibold mt-2 ${
                safety_state.emergency_stop
                  ? 'text-red-700'
                  : safety_state.execution_mode === 'RESTRICTED'
                  ? 'text-amber-700'
                  : 'text-emerald-700'
              }`}
            >
              {safety_state.execution_mode.replace('_', ' ')}
            </div>
            <div className="text-xs text-slate-500 mt-1">
              {metrics.open_ripple_events} open RIPPLE alert{metrics.open_ripple_events === 1 ? '' : 's'}
            </div>
          </button>
        </div>
      </section>

      {/* Two-Column Operational View: RIPPLE & Low Stock + Recent Orders */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* RIPPLE & Low Stock Watchlist */}
        <section className="bg-white border border-slate-200 rounded-lg flex flex-col">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                RIPPLE Downstream Impact &amp; Low Stock
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Grounded in SQLite order commitments and supplier deliveries
              </p>
            </div>
            <button
              onClick={() => onNavigate('ripple')}
              className="text-xs font-medium text-slate-700 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap"
            >
              Open RIPPLE <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 flex-1">
            {open_ripple_list.length === 0 && low_stock_items.length === 0 ? (
              <div className="p-6 text-sm text-slate-500">
                No active stock shortages or downstream operational alerts.
              </div>
            ) : (
              <>
                {open_ripple_list.map((ev) => (
                  <div key={ev.id} className="px-5 py-3.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-amber-700">
                        {ev.impact_type.replace(/_/g, ' ')}
                      </span>
                      <span className="font-mono tabular-nums text-slate-400">
                        {new Date(ev.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <p className="text-sm font-medium text-slate-900 mt-1">{ev.trigger_event}</p>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">{ev.explanation}</p>
                  </div>
                ))}
                {low_stock_items.map((prod) => (
                  <div key={prod.id} className="px-5 py-3 flex items-center justify-between text-xs bg-slate-50/50">
                    <div>
                      <span className="font-mono font-medium text-slate-900">{prod.sku}</span>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="text-slate-700">{prod.name}</span>
                    </div>
                    <div className="font-mono tabular-nums text-red-700 font-medium">
                      {prod.available_stock} avail / {prod.reorder_level} min
                    </div>
                  </div>
                ))}
              </>
            )}
          </div>
        </section>

        {/* Recent Orders */}
        <section className="bg-white border border-slate-200 rounded-lg flex flex-col">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">Recent Orders</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Validated against authoritative catalogue pricing &amp; stock reservations
              </p>
            </div>
            <button
              onClick={() => onNavigate('orders')}
              className="text-xs font-medium text-slate-700 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap"
            >
              All Orders <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="overflow-x-auto flex-1">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-2.5 px-5 font-medium">Order</th>
                  <th className="py-2.5 px-3 font-medium">Customer</th>
                  <th className="py-2.5 px-3 font-medium">Channel</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-5 font-medium text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {recent_orders.map((ord) => (
                  <tr key={ord.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-5 font-mono text-xs font-medium text-slate-900 whitespace-nowrap">
                      {ord.order_number}
                    </td>
                    <td className="py-2.5 px-3 text-slate-800 truncate max-w-[140px]">
                      {ord.customer_name}
                    </td>
                    <td className="py-2.5 px-3 text-xs text-slate-500 whitespace-nowrap">
                      {ord.source_channel}
                    </td>
                    <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                      <span
                        className={
                          ord.status === 'CONFIRMED' || ord.status === 'CUSTOMER_RECEIPT_CONFIRMED'
                            ? 'text-emerald-700 font-medium'
                            : ord.status === 'CANCELLED' || ord.status === 'FAILED'
                            ? 'text-red-700 font-medium'
                            : ord.status === 'AWAITING_APPROVAL' || ord.status === 'ON_HOLD'
                            ? 'text-amber-700 font-medium'
                            : 'text-slate-700'
                        }
                      >
                        {ord.status.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="py-2.5 px-5 font-mono tabular-nums text-xs text-slate-900 text-right whitespace-nowrap">
                      {formatCurrency(ord.total, ord.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Recent Action Ledger Table */}
      <section className="bg-white border border-slate-200 rounded-lg">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Recent Action Gateway Ledger
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Immutable audit log of every authorized, held, and rejected consequential operation
            </p>
          </div>
          <button
            onClick={() => onNavigate('ledger')}
            className="text-xs font-medium text-slate-700 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap"
          >
            Full Ledger <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                <th className="py-2.5 px-5 font-medium">Time</th>
                <th className="py-2.5 px-3 font-medium">Action</th>
                <th className="py-2.5 px-3 font-medium">Actor</th>
                <th className="py-2.5 px-3 font-medium">Summary</th>
                <th className="py-2.5 px-5 font-medium text-right">Outcome</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {recent_actions.map((act) => (
                <tr key={act.id} className="hover:bg-slate-50/70">
                  <td className="py-2.5 px-5 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                    {new Date(act.created_at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-slate-800 whitespace-nowrap">
                    {act.action_type}
                  </td>
                  <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">{act.requested_by}</td>
                  <td className="py-2.5 px-3 text-slate-800 max-w-md truncate">{act.payload_summary}</td>
                  <td className="py-2.5 px-5 text-right whitespace-nowrap font-medium">
                    <span
                      className={
                        act.action_status === 'EXECUTED'
                          ? 'text-emerald-700'
                          : act.action_status === 'REJECTED' || act.action_status === 'FAILED'
                          ? 'text-red-700'
                          : act.action_status === 'AWAITING_APPROVAL'
                          ? 'text-amber-700'
                          : 'text-slate-600'
                      }
                    >
                      {act.action_status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
