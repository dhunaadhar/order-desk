import React, { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import type {
  Conversation,
  Customer,
  MessageRecord,
  Order,
  Product,
} from '../../shared/types';
import { api } from '../services/api';

interface InboxPageProps {
  onDataChanged: () => void;
}

const INBOX_FILTERS = [
  { id: 'ALL', label: 'All' },
  { id: 'GMAIL', label: 'Gmail' },
  { id: 'WHATSAPP', label: 'WhatsApp' },
  { id: 'SMS', label: 'SMS' },
  { id: 'TELEGRAM', label: 'Telegram' },
  { id: 'INSTAGRAM', label: 'Instagram' },
  { id: 'MESSENGER', label: 'Messenger' },
  { id: 'UNREAD', label: 'Unread' },
  { id: 'NEEDS_ATTENTION', label: 'Needs Attention' },
  { id: 'ORDER_RELATED', label: 'Order-Related' },
  { id: 'HUMAN_HANDLED', label: 'Human-Handled' },
  { id: 'RESOLVED', label: 'Resolved' },
];

export function InboxPage({ onDataChanged }: InboxPageProps) {
  const [filter, setFilter] = useState('ALL');
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    conversation: Conversation;
    messages: MessageRecord[];
    customer: Customer | null;
    order: Order | null;
    relevant_inventory: Product[];
  } | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadList = async (activeFilter = filter) => {
    try {
      const res = await api.getInbox(activeFilter);
      setConversations(res.conversations);
      if (res.conversations.length > 0 && !res.conversations.some((c) => c.id === selectedId)) {
        setSelectedId(res.conversations[0].id);
      } else if (res.conversations.length === 0) {
        setSelectedId(null);
        setDetail(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load inbox.');
    }
  };

  const loadDetail = async (id: string) => {
    try {
      const res = await api.getConversationDetail(id);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load conversation.');
    }
  };

  useEffect(() => {
    void loadList(filter);
  }, [filter]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId]);

  const handleControl = async (updates: {
    status?: Conversation['status'];
    handling_mode?: Conversation['handling_mode'];
  }) => {
    if (!selectedId) return;
    setError(null);
    try {
      await api.updateConversationControl(selectedId, updates);
      await Promise.all([loadList(filter), loadDetail(selectedId)]);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update conversation.');
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !replyText.trim()) return;
    setSending(true);
    setError(null);
    try {
      await api.sendHumanReply(selectedId, replyText.trim());
      setReplyText('');
      await Promise.all([loadList(filter), loadDetail(selectedId)]);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send reply.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Filter Bar */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
        {INBOX_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              filter === f.id
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Conversation List */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-[720px] overflow-y-auto">
          {conversations.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">No conversations match this filter.</div>
          ) : (
            conversations.map((conv) => (
              <button
                key={conv.id}
                type="button"
                onClick={() => setSelectedId(conv.id)}
                className={`w-full text-left px-4 py-3.5 hover:bg-slate-50 transition-colors ${
                  selectedId === conv.id ? 'bg-slate-50' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900 truncate">
                    {conv.customer_name}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                    {new Date(conv.last_message_at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                  <span>{conv.channel}</span>
                  <span>·</span>
                  <span>{conv.is_simulated ? 'SIMULATED' : 'LIVE'}</span>
                  {conv.associated_order_number && (
                    <>
                      <span>·</span>
                      <span className="font-mono text-slate-700">{conv.associated_order_number}</span>
                    </>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-1.5 line-clamp-2">{conv.last_message_preview}</p>
                <div className="flex items-center justify-between text-xs mt-2">
                  <span
                    className={
                      conv.status === 'ESCALATED' || conv.status === 'NEEDS_ATTENTION'
                        ? 'text-amber-700 font-medium'
                        : conv.status === 'RESOLVED'
                        ? 'text-emerald-700'
                        : 'text-slate-500'
                    }
                  >
                    {conv.status.replace(/_/g, ' ')}
                  </span>
                  <span className="text-slate-500">
                    {conv.handling_mode === 'HUMAN_TAKEOVER'
                      ? 'Human Takeover'
                      : conv.handling_mode === 'PAUSED'
                      ? 'Automation Paused'
                      : 'AI Autonomous'}
                    {conv.unread_count > 0 ? ` · ${conv.unread_count} unread` : ''}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>

        {/* Right: Active Conversation & Operational Context */}
        <div className="lg:col-span-8">
          {!detail ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500">
              Select a conversation to view full history, Gemini interpretation, customer profile, order state, and inventory context.
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
              {/* Message Thread & Composer */}
              <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg flex flex-col">
                <div className="px-5 py-4 border-b border-slate-200 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="font-display text-sm font-semibold text-slate-900">
                        {detail.conversation.customer_name}
                      </h3>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {detail.conversation.channel} · {detail.conversation.is_simulated ? 'SIMULATED' : 'LIVE'} ·{' '}
                        {detail.conversation.handling_mode.replace(/_/g, ' ')}
                      </div>
                    </div>
                  </div>
                  {/* Takeover & Lifecycle Controls */}
                  <div className="flex flex-wrap items-center gap-2">
                    {detail.conversation.handling_mode !== 'HUMAN_TAKEOVER' ? (
                      <button
                        type="button"
                        onClick={() => handleControl({ handling_mode: 'HUMAN_TAKEOVER' })}
                        className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 whitespace-nowrap"
                      >
                        Human Takeover
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleControl({ handling_mode: 'AI_AUTONOMOUS' })}
                        className="px-3 py-1.5 text-xs font-medium bg-emerald-700 text-white rounded-md hover:bg-emerald-800 whitespace-nowrap"
                      >
                        Resume AI Autonomy
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        handleControl({
                          handling_mode:
                            detail.conversation.handling_mode === 'PAUSED' ? 'AI_AUTONOMOUS' : 'PAUSED',
                        })
                      }
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                    >
                      {detail.conversation.handling_mode === 'PAUSED' ? 'Unpause' : 'Pause Automation'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleControl({ status: 'ESCALATED' })}
                      className="px-3 py-1.5 text-xs font-medium text-amber-800 border border-amber-300 rounded-md hover:bg-amber-50 whitespace-nowrap"
                    >
                      Escalate
                    </button>
                    <button
                      type="button"
                      onClick={() => handleControl({ status: 'RESOLVED' })}
                      className="px-3 py-1.5 text-xs font-medium text-emerald-800 border border-emerald-300 rounded-md hover:bg-emerald-50 whitespace-nowrap"
                    >
                      Resolve
                    </button>
                  </div>
                </div>

                {/* Messages */}
                <div className="p-5 space-y-4 max-h-[430px] overflow-y-auto flex-1">
                  {detail.messages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${msg.direction === 'OUTBOUND' ? 'items-end' : 'items-start'}`}
                    >
                      <div className="text-xs text-slate-400 mb-1 font-mono tabular-nums">
                        {msg.direction === 'INBOUND' ? detail.conversation.customer_name : 'ORDER DESK'} ·{' '}
                        {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        {msg.processing_status === 'BLOCKED' ? ' · BLOCKED' : ''}
                      </div>
                      <div
                        className={`max-w-[90%] rounded-lg px-4 py-2.5 text-sm leading-relaxed ${
                          msg.direction === 'OUTBOUND'
                            ? 'bg-slate-900 text-white'
                            : 'bg-slate-100 text-slate-900'
                        }`}
                      >
                        {msg.content}
                        {msg.attachments.length > 0 && (
                          <div className="mt-2 pt-2 border-t border-slate-300/40 text-xs">
                            {msg.attachments.map((att, idx) => (
                              <div key={idx}>
                                Attachment: {att.filename} ({att.mime_type}, {att.size_bytes}B) —{' '}
                                {att.supported ? 'Supported' : att.note || 'Unsupported'}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Human Reply Composer */}
                <form onSubmit={handleSendReply} className="p-4 border-t border-slate-200 flex gap-2">
                  <input
                    type="text"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder={`Reply as human operator via ${detail.conversation.channel} (${
                      detail.conversation.is_simulated ? 'SIMULATED' : 'LIVE'
                    })...`}
                    className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
                  />
                  <button
                    type="submit"
                    disabled={sending || !replyText.trim()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Send
                  </button>
                </form>
              </div>

              {/* Right Context Rail: Customer, Gemini Interpretation, Order, Inventory */}
              <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
                {/* Customer */}
                <div className="p-4">
                  <h4 className="text-xs font-semibold text-slate-700 mb-1.5">Customer Profile</h4>
                  {detail.customer ? (
                    <div className="text-xs space-y-1 text-slate-700">
                      <div className="font-semibold text-slate-900">{detail.customer.name}</div>
                      <div>{detail.customer.email || 'No email on file'}</div>
                      <div className="font-mono">{detail.customer.phone || 'No phone on file'}</div>
                    </div>
                  ) : (
                    <p className="text-xs text-amber-700">
                      Identity unverified or ambiguous — awaiting clarification before linking to a customer profile.
                    </p>
                  )}
                </div>

                {/* Gemini Interpretation */}
                <div className="p-4">
                  <h4 className="text-xs font-semibold text-slate-700 mb-1.5">Latest Gemini Interpretation</h4>
                  {detail.conversation.latest_interpretation ? (
                    <div className="text-xs space-y-1.5 text-slate-700">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-semibold text-slate-900">
                          {detail.conversation.latest_interpretation.intent}
                        </span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {(detail.conversation.latest_interpretation.confidence * 100).toFixed(0)}% conf
                        </span>
                      </div>
                      <p className="text-slate-600 leading-relaxed">
                        {detail.conversation.latest_interpretation.explanation}
                      </p>
                      <div className="text-slate-800">
                        Suggested action:{' '}
                        <span className="font-mono">
                          {detail.conversation.latest_interpretation.recommended_action}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">No structured interpretation recorded yet.</p>
                  )}
                </div>

                {/* Associated Order */}
                <div className="p-4">
                  <h4 className="text-xs font-semibold text-slate-700 mb-1.5">Associated Order</h4>
                  {detail.order ? (
                    <div className="text-xs space-y-1.5 text-slate-700">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-semibold text-slate-900">
                          {detail.order.order_number}
                        </span>
                        <span className="font-medium text-slate-800">
                          {detail.order.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <div className="space-y-0.5 text-slate-600">
                        {detail.order.items?.map((it) => (
                          <div key={it.id} className="flex justify-between font-mono tabular-nums">
                            <span>
                              {it.quantity}× {it.sku}
                            </span>
                            <span>${it.line_total.toFixed(2)}</span>
                          </div>
                        ))}
                      </div>
                      <div className="pt-1 border-t border-slate-100 flex justify-between font-semibold text-slate-900 font-mono tabular-nums">
                        <span>Total</span>
                        <span>${detail.order.total.toFixed(2)}</span>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">No order linked to this thread.</p>
                  )}
                </div>

                {/* Relevant Inventory */}
                <div className="p-4">
                  <h4 className="text-xs font-semibold text-slate-700 mb-1.5">Relevant Stock Levels</h4>
                  <div className="space-y-1.5">
                    {detail.relevant_inventory.map((prod) => (
                      <div key={prod.id} className="flex items-center justify-between text-xs">
                        <span className="text-slate-700 truncate pr-2">
                          <span className="font-mono text-slate-900">{prod.sku}</span> {prod.name}
                        </span>
                        <span
                          className={`font-mono tabular-nums shrink-0 ${
                            prod.low_stock ? 'text-red-700 font-semibold' : 'text-slate-700'
                          }`}
                        >
                          {prod.available_stock} avail
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
