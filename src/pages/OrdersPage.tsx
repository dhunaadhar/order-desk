import React, { useEffect, useState } from 'react';
import { formatCurrency } from '../../shared/currency';
import type { Order } from '../../shared/types';
import { api } from '../services/api';

interface OrdersPageProps {
  onDataChanged: () => void;
}

const ORDER_FILTERS = [
  'ALL',
  'CONFIRMED',
  'AWAITING_APPROVAL',
  'ON_HOLD',
  'PROCESSING',
  'DISPATCHED',
  'CUSTOMER_RECEIPT_CONFIRMED',
  'CANCELLED',
];

export function OrdersPage({ onDataChanged }: OrdersPageProps) {
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [orders, setOrders] = useState<Order[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [trackingInput, setTrackingInput] = useState('');
  const [cancelReason, setCancelReason] = useState('Customer requested cancellation');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadOrders = async (st = statusFilter) => {
    try {
      const res = await api.getOrders(st);
      setOrders(res.orders);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load orders.');
    }
  };

  useEffect(() => {
    void loadOrders(statusFilter);
  }, [statusFilter]);

  const handleApprove = async (ord: Order) => {
    setBusyId(ord.id);
    setError(null);
    setMessage(null);
    try {
      await api.approveOrder(ord.id);
      setMessage(`Order ${ord.order_number} approved and stock reserved through Action Gateway.`);
      await loadOrders(statusFilter);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDispatch = async (ord: Order) => {
    if (!trackingInput.trim()) {
      setError('Enter a verified tracking number before dispatching.');
      return;
    }
    setBusyId(ord.id);
    setError(null);
    setMessage(null);
    try {
      await api.dispatchOrder(ord.id, trackingInput.trim());
      setMessage(`Order ${ord.order_number} dispatched with tracking ${trackingInput.trim()}.`);
      setTrackingInput('');
      await loadOrders(statusFilter);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dispatch failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (ord: Order) => {
    setBusyId(ord.id);
    setError(null);
    setMessage(null);
    try {
      const res = await api.cancelOrder(ord.id, cancelReason);
      setMessage(
        `Order ${ord.order_number} cancelled. Reserved stock released once and ${res.rippleEvents.length} RIPPLE impact check(s) recorded.`
      );
      await loadOrders(statusFilter);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancellation failed.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
        {ORDER_FILTERS.map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              statusFilter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {st === 'ALL' ? 'All Orders' : st.replace(/_/g, ' ')}
          </button>
        ))}
      </div>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {error}
        </div>
      )}
      {message && (
        <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2.5">
          {message}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                <th className="py-3 px-5 font-medium">Order</th>
                <th className="py-3 px-3 font-medium">Customer</th>
                <th className="py-3 px-3 font-medium">Items</th>
                <th className="py-3 px-3 font-medium">Channel</th>
                <th className="py-3 px-3 font-medium">Status</th>
                <th className="py-3 px-3 font-medium text-right">Total</th>
                <th className="py-3 px-5 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {orders.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-sm text-slate-500">
                    No orders match this status filter.
                  </td>
                </tr>
              ) : (
                orders.map((ord) => {
                  const expanded = selectedId === ord.id;
                  return (
                    <React.Fragment key={ord.id}>
                      <tr
                        onClick={() => setSelectedId(expanded ? null : ord.id)}
                        className="hover:bg-slate-50/70 cursor-pointer"
                      >
                        <td className="py-3 px-5 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                          {ord.order_number}
                        </td>
                        <td className="py-3 px-3 text-slate-800 whitespace-nowrap">
                          {ord.customer_name}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 font-mono">
                          {ord.items?.map((i) => `${i.quantity}×${i.sku}`).join(', ')}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-500 whitespace-nowrap">
                          {ord.source_channel}
                        </td>
                        <td className="py-3 px-3 text-xs whitespace-nowrap font-medium">
                          <span
                            className={
                              ord.status === 'CONFIRMED' || ord.status === 'CUSTOMER_RECEIPT_CONFIRMED'
                                ? 'text-emerald-700'
                                : ord.status === 'CANCELLED' || ord.status === 'FAILED'
                                ? 'text-red-700'
                                : ord.status === 'AWAITING_APPROVAL' || ord.status === 'ON_HOLD'
                                ? 'text-amber-700'
                                : 'text-slate-700'
                            }
                          >
                            {ord.status.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums text-xs text-slate-900 text-right whitespace-nowrap">
                          {formatCurrency(ord.total, ord.currency)}
                        </td>
                        <td className="py-3 px-5 text-right whitespace-nowrap text-xs">
                          <span className="text-slate-500 hover:text-slate-900">
                            {expanded ? 'Hide' : 'Manage'}
                          </span>
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="bg-slate-50/70">
                          <td colSpan={7} className="px-6 py-4 space-y-4">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
                              <div className="space-y-1.5">
                                <div className="font-semibold text-slate-800">Line Items (Authoritative Pricing)</div>
                                {ord.items?.map((it) => (
                                  <div key={it.id} className="flex justify-between font-mono tabular-nums text-slate-700">
                                    <span>
                                      {it.sku} · {it.product_name} ({it.quantity} × {formatCurrency(it.unit_price, ord.currency)})
                                    </span>
                                    <span>{formatCurrency(it.line_total, ord.currency)}</span>
                                  </div>
                                ))}
                                {ord.notes && <div className="text-slate-500 pt-1">Notes: {ord.notes}</div>}
                                {ord.tracking_number && (
                                  <div className="text-slate-700 font-mono">
                                    Verified Tracking: {ord.tracking_number}
                                  </div>
                                )}
                                {ord.receipt_confirmed_at && (
                                  <div className="text-emerald-800 pt-1">
                                    Customer Receipt Confirmed ({new Date(ord.receipt_confirmed_at).toLocaleString()}): &ldquo;
                                    {ord.receipt_confirmation_text}&rdquo;
                                  </div>
                                )}
                              </div>

                              <div className="space-y-3">
                                <div className="font-semibold text-slate-800">Operator Actions (Via Action Gateway)</div>
                                <div className="flex flex-wrap items-center gap-2">
                                  {(ord.status === 'AWAITING_APPROVAL' || ord.status === 'ON_HOLD') && (
                                    <button
                                      type="button"
                                      disabled={busyId === ord.id}
                                      onClick={() => handleApprove(ord)}
                                      className="px-3 py-1.5 bg-slate-900 text-white rounded-md font-medium hover:bg-slate-800 disabled:opacity-50"
                                    >
                                      Approve &amp; Reserve Stock
                                    </button>
                                  )}

                                  {(ord.status === 'CONFIRMED' || ord.status === 'PROCESSING') && (
                                    <div className="flex items-center gap-1.5">
                                      <input
                                        type="text"
                                        value={trackingInput}
                                        onChange={(e) => setTrackingInput(e.target.value)}
                                        placeholder="Verified tracking #"
                                        className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white text-xs font-mono"
                                      />
                                      <button
                                        type="button"
                                        disabled={busyId === ord.id}
                                        onClick={() => handleDispatch(ord)}
                                        className="px-3 py-1.5 bg-slate-900 text-white rounded-md font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                                      >
                                        Dispatch
                                      </button>
                                    </div>
                                  )}

                                  {ord.status !== 'CANCELLED' && ord.status !== 'CUSTOMER_RECEIPT_CONFIRMED' && (
                                    <div className="flex items-center gap-1.5">
                                      <input
                                        type="text"
                                        value={cancelReason}
                                        onChange={(e) => setCancelReason(e.target.value)}
                                        className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white text-xs"
                                      />
                                      <button
                                        type="button"
                                        disabled={busyId === ord.id}
                                        onClick={() => handleCancel(ord)}
                                        className="px-3 py-1.5 text-red-700 border border-red-300 bg-white rounded-md font-medium hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
                                      >
                                        Cancel &amp; Release
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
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
