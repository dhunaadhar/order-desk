import React, { useEffect, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import type { ChannelType, Customer } from '../../shared/types';
import { api } from '../services/api';

interface CustomersPageProps {
  onDataChanged: () => void;
}

export function CustomersPage({ onDataChanged }: CustomersPageProps) {
  const [search, setSearch] = useState('');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [channel, setChannel] = useState<ChannelType>('WHATSAPP');
  const [externalId, setExternalId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const loadCustomers = async (q = search) => {
    try {
      const res = await api.getCustomers(q);
      setCustomers(res.customers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load customers.');
    }
  };

  useEffect(() => {
    void loadCustomers(search);
  }, [search]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.createCustomer({
        name,
        email: email || undefined,
        phone: phone || undefined,
        channel: externalId ? channel : undefined,
        external_identity: externalId || undefined,
      });
      setShowForm(false);
      setName('');
      setEmail('');
      setPhone('');
      setExternalId('');
      await loadCustomers(search);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add customer.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative max-w-sm w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search customer name, email, or phone..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Customer
        </button>
      </div>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {error}
        </div>
      )}

      {showForm && (
        <form onSubmit={handleCreate} className="bg-white border border-slate-200 rounded-lg p-5 grid grid-cols-1 md:grid-cols-6 gap-3">
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer Full Name" className="md:col-span-2 px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email Address" className="px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone (+1...)" className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg" />
          <select value={channel} onChange={(e) => setChannel(e.target.value as ChannelType)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white">
            <option value="WHATSAPP">WhatsApp</option>
            <option value="GMAIL">Gmail</option>
            <option value="SMS">SMS</option>
            <option value="TELEGRAM">Telegram</option>
            <option value="INSTAGRAM">Instagram</option>
            <option value="MESSENGER">Messenger</option>
          </select>
          <input value={externalId} onChange={(e) => setExternalId(e.target.value)} placeholder="Channel handle / phone" className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg" />
          <div className="md:col-span-6 flex justify-end">
            <button type="submit" className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800">
              Create Customer Profile
            </button>
          </div>
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="font-display text-sm font-semibold text-slate-900">
            Customer Directory &amp; Cross-Channel Identities
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Customers with identical or similar names (such as the two Alex Rivera profiles) are never auto-merged without verified identity confirmation.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                <th className="py-2.5 px-5 font-medium">Customer</th>
                <th className="py-2.5 px-3 font-medium">Contact</th>
                <th className="py-2.5 px-3 font-medium">Verified Channel Identities</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 px-5 font-medium text-right">Orders</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {customers.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-5 font-medium text-slate-900 whitespace-nowrap">{c.name}</td>
                  <td className="py-3 px-3 text-xs text-slate-600">
                    <div>{c.email || '—'}</div>
                    <div className="font-mono text-slate-500">{c.phone || '—'}</div>
                  </td>
                  <td className="py-3 px-3 text-xs text-slate-700">
                    {(c.identities ?? []).length === 0 ? (
                      <span className="text-slate-400">No linked channel handles yet</span>
                    ) : (
                      <div className="space-y-0.5">
                        {(c.identities ?? []).map((id) => (
                          <div key={id.id} className="font-mono text-xs">
                            <span className="text-slate-500">{id.channel}:</span> {id.external_identity}
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-3 text-xs font-medium text-emerald-700 whitespace-nowrap">
                    {c.status}
                  </td>
                  <td className="py-3 px-5 font-mono tabular-nums text-xs text-right text-slate-900">
                    {c.order_count ?? 0}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
