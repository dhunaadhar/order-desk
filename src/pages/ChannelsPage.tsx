import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, type IntegrationItem } from '../services/api';

const FUTURE_SCOPE_CHANNELS = [
  {
    name: 'WhatsApp Business Cloud API',
    detail: 'Official Meta Cloud API integration with 24-hour customer care messaging windows, template approvals, and delivery callbacks.',
  },
  {
    name: 'Instagram Messaging API',
    detail: 'Instagram Professional Account Direct Message order intake and replies via Meta Graph API.',
  },
  {
    name: 'Facebook Messenger Platform',
    detail: 'Page messaging webhooks and thread synchronization via Meta Messenger Platform.',
  },
  {
    name: 'Telegram Bot API',
    detail: 'Bot-driven order operations and notifications via authenticated Telegram webhooks.',
  },
];

export function ChannelsPage() {
  const [integrations, setIntegrations] = useState<IntegrationItem[]>([]);
  const [verifying, setVerifying] = useState<string | null>(null);
  const [watchingGmail, setWatchingGmail] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await api.getIntegrations();
      setIntegrations(res.integrations);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load communication channels.');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleVerify = async (provider: string) => {
    setVerifying(provider);
    setError(null);
    try {
      const res = await api.verifyIntegration(provider);
      setVerifyMsg((prev) => ({ ...prev, [provider]: `${res.verification.status}: ${res.verification.detail}` }));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setVerifying(null);
    }
  };

  const handleConfigureGmailWatch = async () => {
    setWatchingGmail(true);
    setError(null);
    try {
      const res = await api.configureGmailWatch();
      setVerifyMsg((prev) => ({
        ...prev,
        gmail: `Gmail watch active on ${res.watch.topicName} (historyId ${res.watch.historyId}, expires ${new Date(Number(res.watch.expiration)).toLocaleString()})`,
      }));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to initialize Gmail Pub/Sub watch.');
    } finally {
      setWatchingGmail(false);
    }
  };

  const statusTone = (status: IntegrationItem['connection_status']) => {
    switch (status) {
      case 'CONNECTED':
        return 'text-emerald-700';
      case 'CONFIGURED':
        return 'text-sky-700';
      case 'VERIFYING':
        return 'text-indigo-700';
      case 'ERROR':
        return 'text-red-700';
      case 'SIMULATED':
        return 'text-amber-700';
      default:
        return 'text-slate-500';
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h2 className="font-display text-sm font-semibold text-slate-900">
          Active Communication Channels (Mail &amp; Twilio SMS)
        </h2>
        <p className="text-xs text-slate-600 mt-1 leading-relaxed">
          Active communication runs through Gmail (OAuth 2.0 + Google Cloud Pub/Sub) and Twilio Programmable SMS, normalized into the same backend Action Gateway pipeline. Providers with missing keys show{' '}
          <span className="font-mono font-semibold text-slate-800">NOT CONFIGURED</span>; providers with env vars set show{' '}
          <span className="font-mono font-semibold text-sky-700">CONFIGURED</span> until live API verification succeeds (never assumed{' '}
          <span className="font-mono font-semibold text-emerald-700">CONNECTED</span>).
        </p>
      </div>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
        {integrations.map((item) => {
          const caps = item.capabilities;
          const capList = [
            caps.inbound_webhooks && 'Inbound Webhooks',
            caps.outbound_messages && 'Outbound Delivery',
            caps.threading && 'Threading',
            caps.attachments && 'Attachments',
            caps.delivery_callbacks && 'Delivery Callbacks',
            caps.template_window_enforced && '24h Template Window',
            caps.oauth_required && 'OAuth 2.0',
          ].filter(Boolean) as string[];

          const displayStatus = verifying === item.provider ? 'VERIFYING' : item.connection_status;

          return (
            <div key={item.provider} className="p-5 flex flex-col lg:flex-row lg:items-start justify-between gap-4">
              <div className="space-y-1.5 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-display text-sm font-semibold text-slate-900">
                    {item.display_name}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span className={`font-mono font-semibold ${statusTone(displayStatus)}`}>
                    {displayStatus.replace('_', ' ')}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span className="font-mono text-slate-500">{item.channel}</span>
                  {item.external_account_id && (
                    <>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono text-slate-600">Account: {item.external_account_id}</span>
                    </>
                  )}
                </div>

                <p className="text-xs text-slate-600 leading-relaxed">{item.setup_notes}</p>

                {item.provider === 'gmail' && (
                  <div className="text-xs bg-slate-50 border border-slate-200 rounded-md px-3 py-2 space-y-1">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-slate-500">
                        OAuth 2.0 API:{' '}
                        <span className={`font-mono font-semibold ${statusTone(item.oauth_status ?? item.connection_status)}`}>
                          {(item.oauth_status ?? item.connection_status).replace('_', ' ')}
                        </span>
                      </span>
                      <span className="text-slate-300">|</span>
                      <span className="text-slate-500">
                        Inbound Pub/Sub:{' '}
                        <span
                          className={`font-mono font-semibold ${
                            item.inbound_status === 'READY' ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {item.inbound_status ?? 'INCOMPLETE'}
                        </span>
                      </span>
                    </div>
                    {item.inbound_status_detail && (
                      <p className="text-slate-600 leading-relaxed">{item.inbound_status_detail}</p>
                    )}
                  </div>
                )}

                <div className="text-xs text-slate-500">
                  Capabilities: <span className="text-slate-700">{capList.join(' · ')}</span>
                  {item.last_verified_at && (
                    <span className="ml-2 text-slate-400">
                      · Last verified {new Date(item.last_verified_at).toLocaleString()}
                    </span>
                  )}
                </div>

                {item.missing_env_vars.length > 0 && (
                  <div className="text-xs text-slate-600 font-mono pt-1">
                    Missing Server Env Vars: {item.missing_env_vars.join(', ')}
                  </div>
                )}

                {verifyMsg[item.provider] && (
                  <div className="text-xs font-mono text-slate-800 bg-slate-50 border border-slate-200 rounded-md px-3 py-1.5 mt-2">
                    {verifyMsg[item.provider]}
                  </div>
                )}
              </div>

              <div className="shrink-0 flex flex-wrap items-center gap-2">
                {item.provider === 'gmail' && (
                  <button
                    type="button"
                    disabled={watchingGmail}
                    onClick={handleConfigureGmailWatch}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                  >
                    {watchingGmail ? 'Starting Watch...' : 'Init / Renew Pub/Sub Watch'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={verifying === item.provider}
                  onClick={() => handleVerify(item.provider)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${verifying === item.provider ? 'animate-spin' : ''}`} />
                  Verify Connection
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Future Scope Roadmap */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Future Scope — Planned Channel Integrations
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Not active in the current build. Planned for upcoming releases on the same normalized communication contract.
          </p>
        </div>
        <div className="divide-y divide-slate-100">
          {FUTURE_SCOPE_CHANNELS.map((ch) => (
            <div key={ch.name} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="text-sm font-medium text-slate-900">{ch.name}</div>
                <p className="text-xs text-slate-500 mt-0.5">{ch.detail}</p>
              </div>
              <span className="font-mono text-xs font-medium text-slate-400 shrink-0">
                FUTURE SCOPE
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
