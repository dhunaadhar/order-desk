import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Boxes,
  ClipboardList,
  Inbox,
  LayoutDashboard,
  Menu,
  Radio,
  Settings,
  ShieldAlert,
  ShieldCheck,
  ShoppingCart,
  TerminalSquare,
  Users,
  X,
} from 'lucide-react';
import { AuthGate } from './components/AuthGate';
import { SafetyModal } from './components/SafetyModal';
import { ChannelsPage } from './pages/ChannelsPage';
import { CustomersPage } from './pages/CustomersPage';
import { InboxPage } from './pages/InboxPage';
import { InventoryPage } from './pages/InventoryPage';
import { LedgerPage } from './pages/LedgerPage';
import { MemoryPage } from './pages/MemoryPage';
import { OrdersPage } from './pages/OrdersPage';
import { OverviewPage } from './pages/OverviewPage';
import { RipplePage } from './pages/RipplePage';
import { SandboxPage } from './pages/SandboxPage';
import { SettingsPage } from './pages/SettingsPage';
import {
  api,
  type AuthStatusResponse,
  type AuthUserContext,
  type OverviewResponse,
} from './services/api';

interface NavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'sandbox', label: 'Sandbox', icon: TerminalSquare },
  { id: 'inbox', label: 'Unified Inbox', icon: Inbox },
  { id: 'orders', label: 'Orders', icon: ShoppingCart },
  { id: 'inventory', label: 'Inventory', icon: Boxes },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'ripple', label: 'RIPPLE', icon: Activity },
  { id: 'memory', label: 'Business Memory', icon: BookOpen },
  { id: 'channels', label: 'Communication Channels', icon: Radio },
  { id: 'ledger', label: 'Action Ledger', icon: ClipboardList },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [user, setUser] = useState<AuthUserContext | null>(null);
  const [activeTab, setActiveTab] = useState<string>('overview');
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const loadAuthStatus = useCallback(async () => {
    try {
      const status = await api.getAuthStatus();
      setAuthStatus(status);
      if (status.authenticated && status.user) {
        setUser(status.user);
      }
    } catch {
      // Retry will surface cleanly if backend is restarting
    }
  }, []);

  const loadOverview = useCallback(async () => {
    if (!user) return;
    setLoadingOverview(true);
    try {
      const data = await api.getOverview();
      setOverview(data);
    } catch {
      // Individual pages show contextual errors if needed
    } finally {
      setLoadingOverview(false);
    }
  }, [user]);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  useEffect(() => {
    if (user) {
      void loadOverview();
    }
  }, [user, refreshTick, loadOverview]);

  const triggerRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  if (!authStatus) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        Connecting to ORDER DESK...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthGate
        status={authStatus}
        onAuthenticated={(authUser) => {
          setUser(authUser);
          void loadAuthStatus();
        }}
      />
    );
  }

  const safety = overview?.safety_state ?? null;
  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar (256px) */}
      <aside className="hidden lg:flex lg:flex-col w-64 bg-white border-r border-slate-200 shrink-0 sticky top-0 h-screen">
        <div className="px-5 h-16 border-b border-slate-200 flex items-center">
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            ORDER DESK
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-0.5" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-slate-900 text-white font-medium'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Immediately Accessible Emergency Kill Switch Footer */}
        <div className="p-4 border-t border-slate-200 space-y-2.5">
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>NORTHSTAR SUPPLIES</span>
            <span className="font-mono text-slate-700">{user.role}</span>
          </div>
          <button
            type="button"
            onClick={() => setShowSafetyModal(true)}
            className={`w-full flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
              safety?.emergency_stop
                ? 'bg-red-600 text-white hover:bg-red-700'
                : 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100'
            }`}
          >
            {safety?.emergency_stop ? (
              <>
                <ShieldAlert className="w-4 h-4 shrink-0" />
                EMERGENCY STOP ACTIVE
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4 shrink-0" />
                Emergency Stop
              </>
            )}
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="w-64 bg-white border-r border-slate-200 flex flex-col h-full">
            <div className="px-5 h-14 border-b border-slate-200 flex items-center justify-between">
              <span className="font-display text-base font-bold text-slate-900">ORDER DESK</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="p-1.5 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-0.5">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg ${
                      isActive ? 'bg-slate-900 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
          <div className="flex-1 bg-slate-900/40" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Contextual Top Bar (Clean 2-zone SaaS bar: Breadcrumb on left, Safety & Primary CTA on right) */}
        <header className="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-6 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 hidden sm:inline whitespace-nowrap">
                NORTHSTAR SUPPLIES (Synthetic Demo)
              </span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <h1 className="font-display font-semibold text-slate-900 truncate">
                {activeNav.label}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <button
              type="button"
              onClick={() => setShowSafetyModal(true)}
              className={`text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                safety?.emergency_stop
                  ? 'text-red-700 hover:text-red-800'
                  : safety?.execution_mode === 'RESTRICTED'
                  ? 'text-amber-700 hover:text-amber-800'
                  : 'text-emerald-700 hover:text-emerald-800'
              }`}
            >
              Safety: {safety ? safety.execution_mode.replace('_', ' ') : 'Checking...'}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('sandbox')}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              Run Sandbox
            </button>
          </div>
        </header>

        {/* Active Workspace Viewport */}
        <main className="flex-1 p-6 max-w-[1440px] w-full mx-auto">
          {activeTab === 'overview' && (
            <OverviewPage
              data={overview}
              loading={loadingOverview}
              onNavigate={setActiveTab}
              onOpenSafety={() => setShowSafetyModal(true)}
            />
          )}
          {activeTab === 'sandbox' && (
            <SandboxPage
              safety={safety}
              onDataChanged={triggerRefresh}
              onOpenSafety={() => setShowSafetyModal(true)}
            />
          )}
          {activeTab === 'inbox' && <InboxPage onDataChanged={triggerRefresh} />}
          {activeTab === 'orders' && <OrdersPage onDataChanged={triggerRefresh} />}
          {activeTab === 'inventory' && <InventoryPage onDataChanged={triggerRefresh} />}
          {activeTab === 'customers' && <CustomersPage onDataChanged={triggerRefresh} />}
          {activeTab === 'ripple' && <RipplePage onDataChanged={triggerRefresh} />}
          {activeTab === 'memory' && <MemoryPage onDataChanged={triggerRefresh} />}
          {activeTab === 'channels' && <ChannelsPage />}
          {activeTab === 'ledger' && <LedgerPage />}
          {activeTab === 'settings' && (
            <SettingsPage
              currentUser={user}
              onUserChanged={(u) => {
                setUser(u);
                triggerRefresh();
              }}
              onDataChanged={triggerRefresh}
              onOpenSafety={() => setShowSafetyModal(true)}
              onSignedOut={() => {
                setUser(null);
                setOverview(null);
                void loadAuthStatus();
              }}
            />
          )}
        </main>
      </div>

      {/* Safety & Emergency Kill Switch Modal */}
      {showSafetyModal && safety && (
        <SafetyModal
          safety={safety}
          userRole={user.role}
          onClose={() => setShowSafetyModal(false)}
          onUpdated={triggerRefresh}
        />
      )}
    </div>
  );
}

export default App;
