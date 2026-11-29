import React, { useEffect, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { formatCurrency } from '../../shared/currency';
import type { InventoryMovement, Supplier, SupplierDelivery } from '../../shared/types';
import { api, type EnrichedProduct } from '../services/api';

interface InventoryPageProps {
  onDataChanged: () => void;
}

export function InventoryPage({ onDataChanged }: InventoryPageProps) {
  const [search, setSearch] = useState('');
  const [products, setProducts] = useState<EnrichedProduct[]>([]);
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [deliveries, setDeliveries] = useState<SupplierDelivery[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('-5');
  const [adjustReason, setAdjustReason] = useState('Warehouse cycle-count shrinkage adjustment');
  const [showAddProduct, setShowAddProduct] = useState(false);
  const [newSku, setNewSku] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPrice, setNewPrice] = useState('25.00');
  const [newStock, setNewStock] = useState('40');
  const [newReorder, setNewReorder] = useState('10');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadInventory = async (q = search) => {
    try {
      const res = await api.getInventory(q);
      setProducts(res.products);
      setMovements(res.movements);
      setSuppliers(res.suppliers);
      setDeliveries(res.deliveries);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load inventory.');
    }
  };

  useEffect(() => {
    void loadInventory(search);
  }, [search]);

  const handleAdjust = async (productId: string) => {
    setError(null);
    setFeedback(null);
    const delta = parseInt(adjustDelta, 10);
    if (Number.isNaN(delta) || delta === 0) {
      setError('Enter a non-zero integer adjustment delta.');
      return;
    }
    try {
      const res = await api.adjustStock(productId, delta, adjustReason);
      setFeedback(
        `Updated ${res.product.sku} physical stock to ${res.product.physical_stock} (available: ${res.product.available_stock}).${
          res.ripple_event ? ` RIPPLE triggered: ${res.ripple_event.explanation}` : ''
        }`
      );
      await loadInventory(search);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stock adjustment failed.');
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.createProduct({
        sku: newSku,
        name: newName,
        description: newDesc,
        price: parseFloat(newPrice),
        physical_stock: parseInt(newStock, 10),
        reorder_level: parseInt(newReorder, 10),
      });
      setShowAddProduct(false);
      setNewSku('');
      setNewName('');
      setNewDesc('');
      await loadInventory(search);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add product.');
    }
  };

  const handleFlagDelay = async (delivery: SupplierDelivery) => {
    setError(null);
    setFeedback(null);
    try {
      const res = await api.reportDeliveryDelay(
        delivery.id,
        `Supplier ${delivery.supplier_name} delivery of ${delivery.expected_quantity}×${delivery.sku} delayed`
      );
      setFeedback(`RIPPLE Supplier Delay event created: ${res.ripple_event.explanation}`);
      await loadInventory(search);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to report delay.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Search & Add Product Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative max-w-sm w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search SKU or product name..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowAddProduct((v) => !v)}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Catalogue Product
        </button>
      </div>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {error}
        </div>
      )}
      {feedback && (
        <div className="text-xs text-slate-800 bg-slate-100 border border-slate-200 rounded-lg px-4 py-2.5">
          {feedback}
        </div>
      )}

      {showAddProduct && (
        <form onSubmit={handleCreateProduct} className="bg-white border border-slate-200 rounded-lg p-5 grid grid-cols-1 md:grid-cols-6 gap-3">
          <input required value={newSku} onChange={(e) => setNewSku(e.target.value)} placeholder="SKU (e.g. ST-610)" className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg" />
          <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Product Name" className="md:col-span-2 px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input required type="number" step="0.01" min="0" value={newPrice} onChange={(e) => setNewPrice(e.target.value)} placeholder="Price (INR)" className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg" />
          <input required type="number" min="0" value={newStock} onChange={(e) => setNewStock(e.target.value)} placeholder="Physical Stock" className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg" />
          <input required type="number" min="0" value={newReorder} onChange={(e) => setNewReorder(e.target.value)} placeholder="Reorder Level" className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg" />
          <input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} placeholder="Description" className="md:col-span-5 px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <button type="submit" className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800">
            Save Product
          </button>
        </form>
      )}

      {/* Product Catalogue Table */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Authoritative Product Catalogue &amp; Real-Time Stock
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Available Stock = Physical Stock − Active Reserved Stock. Click a product to inspect dependent orders or adjust stock.
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                <th className="py-2.5 px-5 font-medium">SKU</th>
                <th className="py-2.5 px-3 font-medium">Product</th>
                <th className="py-2.5 px-3 font-medium text-right">Price</th>
                <th className="py-2.5 px-3 font-medium text-right">Physical</th>
                <th className="py-2.5 px-3 font-medium text-right">Reserved</th>
                <th className="py-2.5 px-3 font-medium text-right">Available</th>
                <th className="py-2.5 px-3 font-medium text-right">Reorder</th>
                <th className="py-2.5 px-5 font-medium text-right">Dependent Orders</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {products.map((prod) => {
                const isOpen = selectedProductId === prod.id;
                return (
                  <React.Fragment key={prod.id}>
                    <tr
                      onClick={() => setSelectedProductId(isOpen ? null : prod.id)}
                      className="hover:bg-slate-50/70 cursor-pointer"
                    >
                      <td className="py-3 px-5 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                        {prod.sku}
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-sm font-medium text-slate-900">{prod.name}</div>
                        <div className="text-xs text-slate-500 truncate max-w-xs">{prod.description}</div>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-xs text-right text-slate-800 whitespace-nowrap">
                        {formatCurrency(prod.price, prod.currency)}
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-xs text-right text-slate-800">
                        {prod.physical_stock}
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-xs text-right text-slate-600">
                        {prod.reserved_stock}
                      </td>
                      <td
                        className={`py-3 px-3 font-mono tabular-nums text-xs text-right font-semibold ${
                          prod.low_stock ? 'text-red-700' : 'text-emerald-700'
                        }`}
                      >
                        {prod.available_stock}
                        {prod.low_stock ? ' (Low)' : ''}
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-xs text-right text-slate-500">
                        {prod.reorder_level}
                      </td>
                      <td className="py-3 px-5 font-mono tabular-nums text-xs text-right text-slate-700">
                        {prod.dependent_orders.length} active
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-slate-50/70">
                        <td colSpan={8} className="px-6 py-4">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
                            <div>
                              <div className="font-semibold text-slate-800 mb-2">
                                Orders Depending on {prod.sku} Availability
                              </div>
                              {prod.dependent_orders.length === 0 ? (
                                <p className="text-slate-500">No active unfulfilled orders depend on this SKU.</p>
                              ) : (
                                <div className="space-y-1.5">
                                  {prod.dependent_orders.map((dep) => (
                                    <div key={dep.order_id} className="flex justify-between font-mono tabular-nums text-slate-700">
                                      <span>
                                        {dep.order_number} · {dep.customer_name} ({dep.status.replace(/_/g, ' ')})
                                      </span>
                                      <span>{dep.quantity} units</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>

                            <div className="space-y-2">
                              <div className="font-semibold text-slate-800">
                                Atomic Stock Adjustment (Audited &amp; RIPPLE-Linked)
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <input
                                  type="number"
                                  value={adjustDelta}
                                  onChange={(e) => setAdjustDelta(e.target.value)}
                                  className="w-20 px-2.5 py-1.5 font-mono text-xs bg-white border border-slate-300 rounded-md"
                                />
                                <input
                                  type="text"
                                  value={adjustReason}
                                  onChange={(e) => setAdjustReason(e.target.value)}
                                  className="flex-1 min-w-[180px] px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleAdjust(prod.id)}
                                  className="px-3 py-1.5 bg-slate-900 text-white rounded-md font-medium hover:bg-slate-800 whitespace-nowrap"
                                >
                                  Apply Adjustment
                                </button>
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Two-Column: Suppliers/Replenishment + Inventory Movements Audit */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Suppliers &amp; Incoming Replenishment
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {suppliers.map((s) => `${s.name} (${s.contact_details})`).join(' · ')}
            </p>
          </div>
          <div className="divide-y divide-slate-100">
            {deliveries.map((del) => (
              <div key={del.id} className="px-5 py-3.5 flex items-center justify-between gap-4 text-xs">
                <div>
                  <div className="font-semibold text-slate-900">
                    {del.expected_quantity} × {del.product_name} ({del.sku})
                  </div>
                  <div className="text-slate-500 mt-0.5 font-mono tabular-nums">
                    {del.supplier_name} · Expected {del.expected_delivery_date} ·{' '}
                    <span className={del.status === 'DELAYED' ? 'text-red-700 font-semibold' : 'text-slate-700'}>
                      {del.status}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleFlagDelay(del)}
                  className="px-3 py-1.5 text-xs font-medium text-amber-800 border border-amber-300 rounded-md hover:bg-amber-50 whitespace-nowrap shrink-0"
                >
                  Trigger RIPPLE Delay
                </button>
              </div>
            ))}
          </div>
        </section>

        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Inventory Movement Audit History
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Every reservation, cancellation release, dispatch, and stock adjustment
            </p>
          </div>
          <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-100">
            {movements.map((mv) => (
              <div key={mv.id} className="px-5 py-2.5 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <span className="font-mono font-medium text-slate-900">{mv.sku}</span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span className="text-slate-700">{mv.movement_type}</span>
                  <div className="text-slate-500 truncate">{mv.reason}</div>
                </div>
                <div className="text-right font-mono tabular-nums shrink-0">
                  <div className={mv.quantity < 0 ? 'text-red-700' : 'text-emerald-700'}>
                    {mv.quantity > 0 ? `+${mv.quantity}` : mv.quantity}
                  </div>
                  <div className="text-slate-400">
                    {new Date(mv.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
