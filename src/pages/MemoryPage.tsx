import React, { useEffect, useState } from 'react';
import { Check, Plus, Trash2 } from 'lucide-react';
import type { BusinessMemory, MemoryType, MemoryVerificationStatus } from '../../shared/types';
import { api } from '../services/api';

interface MemoryPageProps {
  onDataChanged: () => void;
}

const VERIFICATION_FILTERS: Array<{ id: string; label: string }> = [
  { id: 'ALL', label: 'All Memory' },
  { id: 'VERIFIED_FACT', label: 'Verified Facts' },
  { id: 'OBSERVED_PATTERN', label: 'Observed Patterns' },
  { id: 'MODEL_INFERENCE', label: 'Model Inferences' },
  { id: 'UNVERIFIED_SUGGESTION', label: 'Unverified Suggestions' },
];

export function MemoryPage({ onDataChanged }: MemoryPageProps) {
  const [filter, setFilter] = useState('ALL');
  const [memories, setMemories] = useState<BusinessMemory[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [memType, setMemType] = useState<MemoryType>('PRODUCT_ALIAS');
  const [subject, setSubject] = useState('');
  const [content, setContent] = useState('');
  const [sourceRef, setSourceRef] = useState('Verified manually by Northstar operations team');
  const [verification, setVerification] = useState<MemoryVerificationStatus>('VERIFIED_FACT');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [error, setError] = useState<string | null>(null);

  const loadMemories = async (v = filter) => {
    try {
      const res = await api.getMemories(v);
      setMemories(res.memories);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Business Memory.');
    }
  };

  useEffect(() => {
    void loadMemories(filter);
  }, [filter]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.createMemory({
        memory_type: memType,
        subject,
        content,
        source_reference: sourceRef,
        confidence: verification === 'VERIFIED_FACT' ? 1.0 : 0.8,
        verification_status: verification,
      });
      setShowAdd(false);
      setSubject('');
      setContent('');
      await loadMemories(filter);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create memory.');
    }
  };

  const handlePromote = async (mem: BusinessMemory) => {
    setError(null);
    try {
      await api.updateMemory(mem.id, {
        verification_status: 'VERIFIED_FACT',
        confidence: 1.0,
        source_reference: `${mem.source_reference} (Verified by human operator)`,
      });
      await loadMemories(filter);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify memory.');
    }
  };

  const handleSaveEdit = async (id: string) => {
    setError(null);
    try {
      await api.updateMemory(id, { content: editContent });
      setEditingId(null);
      await loadMemories(filter);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update memory.');
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await api.deleteMemory(id);
      await loadMemories(filter);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete memory.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {VERIFICATION_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                filter === f.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Business Memory
        </button>
      </div>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {error}
        </div>
      )}

      {showAdd && (
        <form onSubmit={handleCreate} className="bg-white border border-slate-200 rounded-lg p-5 grid grid-cols-1 md:grid-cols-6 gap-3">
          <select value={memType} onChange={(e) => setMemType(e.target.value as MemoryType)} className="md:col-span-2 px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white">
            <option value="PRODUCT_ALIAS">Product Alias</option>
            <option value="CUSTOMER_PREFERENCE">Customer Preference</option>
            <option value="ORDERING_PATTERN">Ordering Pattern</option>
            <option value="APPROVED_POLICY">Approved Policy</option>
            <option value="HISTORICAL_EXCEPTION">Historical Exception</option>
            <option value="COMMON_REQUEST">Common Request</option>
            <option value="SUPPLIER_RELIABILITY">Supplier Reliability</option>
          </select>
          <input required value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject (e.g. exec pads)" className="md:col-span-2 px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <select value={verification} onChange={(e) => setVerification(e.target.value as MemoryVerificationStatus)} className="md:col-span-2 px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white">
            <option value="VERIFIED_FACT">Verified Fact</option>
            <option value="OBSERVED_PATTERN">Observed Pattern</option>
            <option value="UNVERIFIED_SUGGESTION">Unverified Suggestion</option>
          </select>
          <input required value={content} onChange={(e) => setContent(e.target.value)} placeholder="Memory content (for aliases include SKU e.g. Maps to NB-101)" className="md:col-span-4 px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <input required value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} placeholder="Evidence / Source Reference" className="md:col-span-2 px-3 py-2 text-xs border border-slate-300 rounded-lg" />
          <div className="md:col-span-6 flex justify-end">
            <button type="submit" className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800">
              Save Memory Entry
            </button>
          </div>
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="font-display text-sm font-semibold text-slate-900">
            Evidence-Based Business Memory
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Inferred observations are never silently promoted to Verified Facts. Only Verified Facts participate in automatic alias resolution, and memory never overrides explicit business policies.
          </p>
        </div>

        <div className="divide-y divide-slate-100">
          {memories.map((mem) => (
            <div key={mem.id} className="px-5 py-4 flex flex-col lg:flex-row lg:items-start justify-between gap-4">
              <div className="space-y-1.5 flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono text-slate-800 font-medium">
                    {mem.memory_type.replace(/_/g, ' ')}
                  </span>
                  <span>·</span>
                  <span
                    className={`font-semibold ${
                      mem.verification_status === 'VERIFIED_FACT'
                        ? 'text-emerald-700'
                        : mem.verification_status === 'OBSERVED_PATTERN'
                        ? 'text-slate-800'
                        : 'text-amber-700'
                    }`}
                  >
                    {mem.verification_status.replace(/_/g, ' ')}
                  </span>
                  <span>·</span>
                  <span className="font-mono tabular-nums">
                    Confidence {(mem.confidence * 100).toFixed(0)}%
                  </span>
                  <span>·</span>
                  <span className="font-mono tabular-nums">
                    {new Date(mem.created_at).toLocaleDateString()}
                  </span>
                </div>

                <div className="text-sm font-semibold text-slate-900">{mem.subject}</div>

                {editingId === mem.id ? (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                    />
                    <button
                      type="button"
                      onClick={() => handleSaveEdit(mem.id)}
                      className="px-3 py-1.5 text-xs bg-slate-900 text-white rounded-md"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="px-2 py-1.5 text-xs text-slate-500"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <p className="text-sm text-slate-700 leading-relaxed">{mem.content}</p>
                )}

                <div className="text-xs text-slate-500">Evidence Source: {mem.source_reference}</div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {mem.verification_status !== 'VERIFIED_FACT' && (
                  <button
                    type="button"
                    onClick={() => handlePromote(mem)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-emerald-700 text-white rounded-md hover:bg-emerald-800 whitespace-nowrap"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Verify Fact
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(mem.id);
                    setEditContent(mem.content);
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(mem.id)}
                  aria-label={`Delete memory ${mem.subject}`}
                  className="p-1.5 text-slate-500 hover:text-red-700 border border-slate-200 rounded-md hover:bg-red-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
