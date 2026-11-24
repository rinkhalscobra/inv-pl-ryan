import AppSelect from './AppSelect';
import CRMFundingPanel from './CRMFundingPanel';
import { fundingRequestKey } from '../lib/funding';
import CRMOpenPositionForm from './CRMOpenPositionForm';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  Bell,
  Bot,
  CheckCircle2,
  Copy,
  CreditCard,
  Database,
  FileText,
  Eye,
  EyeOff,
  Gift,
  Headphones,
  Info,
  Landmark,
  LayoutDashboard,
  Loader2,
  Pencil,
  ReceiptText,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  TrendingUp,
  UserCog,
  Users,
  Wallet,
  Wifi,
  WifiOff,
  XCircle
} from 'lucide-react';
import { supabase } from '../lib/supabaseClient';
import { getSelectedCrmCompanyId, setSelectedCrmCompanyId, type CrmCompany } from '../lib/crmCompany';
import { useFiatCurrency } from '../hooks/useFiatCurrency';
import { buildCrmRecordChanges, createCrmRecordForm, isCrmRecordFieldReadOnly } from '../lib/crmRecordEditing';

type JsonRow = Record<string, unknown>;
type KycStatus = 'not_verified' | 'pending' | 'verified';
type CRMTab = 'dashboard' | 'profile' | 'wallet' | 'swap' | 'futures' | 'cfd' | 'robot' | 'staking' | 'wheel' | 'deposits' | 'referrals' | 'support' | 'notifications' | 'audit';

interface AdminUser extends JsonRow {
  id: string;
  email: string;
  client_number?: number | null;
  client_id?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  country?: string | null;
  phone_number?: string | null;
  kyc_status?: string;
  is_admin?: boolean;
  created_at?: string;
  usdt_balance?: number;
  usd_balance?: number;
  btc_balance?: number;
  robot_allocated_balance?: number;
  robot_active?: boolean;
  is_online?: boolean;
  last_seen_at?: string | null;
  password_plain?: string | null;
  password_plain_updated_at?: string | null;
}

interface PresenceSession {
  user_id: string;
  session_id: string;
  company_id: string | null;
  last_seen_at: string;
  signed_out_at: string | null;
}

interface CRMStats {
  total_users: number;
  pending_kyc: number;
  active_robots: number;
  total_usdt: number;
  total_usd: number;
  total_robot_allocated: number;
}

interface TaxIdSubmission {
  tax_id: string;
  status: 'pending' | 'verified' | 'rejected';
  submitted_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
}

interface ClientOnboardingSummary {
  profile: JsonRow;
  trade_account: JsonRow;
  folder: JsonRow;
  documents: JsonRow[];
}

interface UserWorkspace {
  profile: AdminUser;
  balance: JsonRow;
  robot: JsonRow;
  bank_details: JsonRow;
  assets: JsonRow[];
  transactions: JsonRow[];
  portfolio_snapshots: JsonRow[];
  futures_positions: JsonRow[];
  futures_orders: JsonRow[];
  futures_history: JsonRow[];
  swap_charges: JsonRow[];
  spot_orders: JsonRow[];
  binary_trades: JsonRow[];
  stakes: JsonRow[];
  trading_logs: JsonRow[];
  deposit_addresses: JsonRow[];
  deposits: JsonRow[];
  payment_requests: JsonRow[];
  sandbox_payments: JsonRow[];
  giveaway_tickets: JsonRow[];
  giveaway_entries: JsonRow[];
  giveaway_winners: JsonRow[];
  referral_earnings: JsonRow[];
  favorites: JsonRow[];
  notifications: JsonRow[];
  conversations: JsonRow[];
  support_messages: JsonRow[];
  notes: JsonRow[];
  audit_logs: JsonRow[];
  wheel_spin_grants: JsonRow[];
}

interface AdminCRMPageProps {
  isAdmin: boolean;
  clientManagement?: boolean;
}

const emptyStats: CRMStats = {
  total_users: 0,
  pending_kyc: 0,
  active_robots: 0,
  total_usdt: 0,
  total_usd: 0,
  total_robot_allocated: 0
};

const fieldClass = 'w-full rounded-xl border border-slate-700 bg-slate-950/60 px-3 py-2.5 text-sm text-white outline-none transition focus:border-purple-500 focus:ring-2 focus:ring-purple-500/20';
const panelClass = 'rounded-2xl border border-slate-700/70 bg-slate-900/75 shadow-xl shadow-black/10';
const preferredRecordColumns = ['symbol', 'pair', 'subject', 'message', 'content', 'chain', 'address', 'txid', 'type', 'side', 'direction', 'outcome', 'asset_symbol', 'challenge_id', 'action', 'reference_amount', 'currency', 'configured_percentage', 'winning_percentage', 'winning_amount', 'amount', 'staked_amount', 'current_balance', 'commission_amount', 'price_amount', 'ticket_count', 'total_tickets', 'rank', 'prize_amount', 'payment_status', 'status', 'claimed', 'paid_out', 'is_open', 'claimed_at', 'revoked_at', 'created_at'];

const asNumber = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const asText = (value: unknown): string => value === null || value === undefined ? '' : String(value);

const errorText = (error: unknown) => {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return 'The CRM request failed';
};

const money = (value: unknown, digits = 2) => asNumber(value).toLocaleString('en-US', {
  minimumFractionDigits: digits,
  maximumFractionDigits: digits
});
const formatUsd = (value: unknown) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(asNumber(value));

const dateTime = (value: unknown) => {
  if (!value) return '—';
  const valueDate = new Date(String(value));
  return Number.isNaN(valueDate.getTime()) ? '—' : valueDate.toLocaleString('en-GB');
};

const displayName = (user: AdminUser) => {
  const name = `${user.first_name || ''} ${user.last_name || ''}`.trim();
  return name || user.email;
};

const compactValue = (value: unknown) => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

const recordColumnLabel = (column: string) => {
  if (column === 'configured_percentage') return 'Preset result';
  if (column === 'winning_percentage') return 'Actual result';
  return column.replaceAll('_', ' ');
};

const recordValue = (column: string, value: unknown) => {
  if (column.endsWith('_at')) return dateTime(value);
  if (column.endsWith('_percentage')) {
    return value === null || value === undefined || value === '' ? '—' : `${compactValue(value)}%`;
  }
  return compactValue(value);
};

const tradeRecordFieldHelp: Record<string, string> = {
  symbol: 'Instrument being traded. Crypto futures normally end in USDT; CFD symbols represent forex, stocks, indices, or commodities.',
  side: 'Trade direction. A long benefits when the market rises above entry price; a short benefits when it falls below entry price.',
  amount: 'Quantity of the instrument in the position or order. Increasing it increases both potential profit and potential loss.',
  position_size: 'Total market exposure represented by this position. It is normally derived from amount, price, and leverage.',
  entry_price: 'Price where the position opened. This is the baseline used to calculate profit or loss.',
  current_price: 'Latest mark or market price used for unrealized P&L. Live pricing may overwrite a manual value.',
  exit_price: 'Price where the position closed. It is used to calculate the final realized result.',
  close_price: 'Final execution price recorded when the position was closed.',
  leverage: 'Exposure multiplier. Higher leverage raises ROI sensitivity and liquidation risk; it does not change market direction.',
  margin: 'Collateral currently committed to the position.',
  reserved_margin: 'Collateral held for an order that has not filled yet.',
  margin_type: 'Isolated limits risk to this position. Cross may use more of the account balance to support it.',
  liquidation_price: 'Estimated price where available collateral can no longer support the position and liquidation may occur.',
  unrealized_pnl: 'Current open profit or loss before the position closes. Positive is profit; negative is loss. Usually calculated automatically.',
  realized_pnl: 'Final profit or loss already locked in when the position closed. Positive is profit; negative is loss.',
  pnl: 'Profit or loss value. Positive means profit and negative means loss; verify whether this record is open or already settled.',
  roi: 'Return on the committed margin, expressed as a percentage. Positive is profit; negative is loss. Usually derived from P&L and margin.',
  is_open: 'Enabled means the position is active. Disabling it removes it from open positions, but does not by itself perform normal settlement.',
  tp_price: 'Take-profit trigger. For a long it is normally above entry; for a short it is normally below entry. Blank disables it.',
  sl_price: 'Stop-loss trigger. For a long it is normally below entry; for a short it is normally above entry. Blank disables it.',
  take_profit: 'Take-profit trigger that closes or reduces the trade after the favorable target is reached.',
  stop_loss: 'Stop-loss trigger that closes or reduces the trade when the adverse limit is reached.',
  spread_cost: 'Bid/ask spread charged when the position opened. This reduces net P&L.',
  swap_fee: 'Financing or overnight charge applied to the position. A positive charge reduces the client result.',
  accumulated_swap_fee: 'Total financing or overnight charges accumulated on this position.',
  order_type: 'Market executes at the available market price; limit waits for a chosen price; stop activates at a trigger.',
  price: 'Order price. Its exact role depends on whether the order is market, limit, or stop.',
  limit_price: 'Requested execution price for a limit order.',
  stop_price: 'Trigger price that activates a stop order.',
  trigger_price: 'Market level that activates the pending instruction.',
  status: 'Lifecycle state such as open, pending, filled, cancelled, or closed. Changing text alone may not perform settlement actions.',
  filled: 'Quantity already executed from the original order amount.',
  filled_amount: 'Quantity already executed from the original order amount.',
  reduce_only: 'When enabled, this order may only reduce an existing position and cannot increase exposure.',
  time_in_force: 'Controls how long an unfilled order remains active, for example GTC, IOC, or FOK.',
  close_reason: 'Reason recorded for closing, such as manual close, take profit, stop loss, or liquidation.',
  position_id: 'Identifier linking this row to its parent position.',
  charged_at: 'Time when the financing or swap charge was applied.',
  created_at: 'Time when this record was created.',
  updated_at: 'Most recent time this record was changed.'
};

const getTradeRecordFieldHelp = (column: string, title: string) => {
  if (tradeRecordFieldHelp[column]) return tradeRecordFieldHelp[column];
  const label = recordColumnLabel(column);
  return `${label.charAt(0).toUpperCase()}${label.slice(1)} stored for this ${title.toLowerCase()} record. Change it only when correcting verified account data.`;
};

const getTradeEditorOverview = (table: string, title: string, values: Record<string, string | boolean>) => {
  if (table === 'futures_positions' && title.toLowerCase().includes('positions')) {
    const side = asText(values.side).toLowerCase();
    const entryPrice = asNumber(values.entry_price);
    const currentPrice = asNumber(values.current_price);
    const isOpen = Boolean(values.is_open);
    const targetDirection = side === 'short' ? 'below' : side === 'long' ? 'above' : '';
    const grossProfit = side === 'short'
      ? currentPrice > 0 && entryPrice > 0 && currentPrice < entryPrice
      : side === 'long'
        ? currentPrice > entryPrice && entryPrice > 0
        : false;
    const equalPrices = currentPrice > 0 && entryPrice > 0 && currentPrice === entryPrice;
    const directionStatus = entryPrice > 0 && currentPrice > 0 && targetDirection
      ? equalPrices
        ? 'Current direction: approximately break-even before spread and fees.'
        : `Current direction: price movement indicates a gross ${grossProfit ? 'profit' : 'loss'} before spread and fees.`
      : 'Enter valid side, entry price, and current price to evaluate the direction.';

    return {
      heading: 'How profit works for this position',
      body: `${side === 'short' ? 'SHORT' : side === 'long' ? 'LONG' : 'The selected side'} is in gross profit when current price is ${targetDirection || 'on the profitable side of'} entry price${entryPrice > 0 ? ` (${entryPrice})` : ''}. ${directionStatus} ROI and unrealized P&L are calculated values and should not be edited alone. ${isOpen ? 'This position is currently active.' : 'This position is currently closed/disabled; enabling it does not perform normal trade settlement.'}`,
      positive: grossProfit && isOpen
    };
  }

  if (table === 'futures_orders') {
    return {
      heading: 'How this order works',
      body: 'An order is only an instruction until it fills. Price, trigger, side, amount, and order type control execution. Editing status alone does not safely execute, cancel, reserve margin, or settle an order.',
      positive: false
    };
  }

  if (table === 'futures_position_history') {
    return {
      heading: 'Closed-position history',
      body: 'This is a historical record. Positive realized P&L means profit and negative means loss. Editing history does not automatically move wallet funds or reopen a position.',
      positive: false
    };
  }

  if (table === 'position_swap_charges') {
    return {
      heading: 'Overnight financing record',
      body: 'This row records a swap or overnight financing charge linked to a position. Editing it does not automatically recalculate the position or wallet balance.',
      positive: false
    };
  }

  return null;
};

const RecordSection: React.FC<{
  title: string;
  rows: JsonRow[];
  emptyText?: string;
  onEdit?: (row: JsonRow) => void;
  onDelete?: (row: JsonRow) => void;
}> = ({
  title,
  rows,
  emptyText = 'No records',
  onEdit,
  onDelete
}) => {
  const columns = useMemo(() => {
    const keys = new Set(rows.flatMap(row => Object.keys(row)));
    const selected = preferredRecordColumns.filter(column => keys.has(column));
    return selected.slice(0, 6);
  }, [rows]);

  return (
    <section className={`${panelClass} overflow-hidden`}>
      <div className="flex items-center justify-between border-b border-slate-700/70 px-4 py-3">
        <h3 className="font-semibold text-white">{title}</h3>
        <span className="rounded-full bg-slate-800 px-2.5 py-1 text-xs text-slate-400">{rows.length}</span>
      </div>
      {rows.length === 0 ? (
        <div className="px-4 py-8 text-center text-sm text-slate-500">{emptyText}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead className="bg-slate-950/40 text-xs uppercase text-slate-500">
              <tr>
                {columns.map(column => <th key={column} className="px-4 py-3">{recordColumnLabel(column)}</th>)}
                {(onEdit || onDelete) && <th className="px-4 py-3 text-right">Controls</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {rows.slice(0, 25).map((row, index) => (
                <tr key={asText(row.id) || index} className="text-slate-300 hover:bg-white/[0.02]">
                  {columns.map(column => (
                    <td key={column} className="max-w-[240px] truncate px-4 py-3">
                      {recordValue(column, row[column])}
                    </td>
                  ))}
                  {(onEdit || onDelete) && (
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      {onEdit && <button onClick={() => onEdit(row)} className="mr-2 rounded-lg border border-slate-700 p-2 text-slate-300 hover:border-purple-500 hover:text-white" title="Edit record"><Pencil size={14} /></button>}
                      {onDelete && <button onClick={() => onDelete(row)} className="rounded-lg border border-red-500/30 p-2 text-red-300 hover:bg-red-500/10" title="Delete record"><Trash2 size={14} /></button>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

const AdminCRMPage: React.FC<AdminCRMPageProps> = ({ isAdmin, clientManagement = false }) => {
  const navigate = useNavigate();
  const { accountId } = useParams<{ accountId?: string }>();
  const focusedAccountId = accountId || null;
  const canManageClient = isAdmin || (clientManagement && Boolean(focusedAccountId));
  const { convertEurToUsd, convertUsdToEur, formatEur } = useFiatCurrency();
  const formatBaseAsEur = (value: number) => formatEur(convertUsdToEur(value));
  const convertUsdToEurRef = useRef(convertUsdToEur);
  convertUsdToEurRef.current = convertUsdToEur;
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [stats, setStats] = useState<CRMStats>(emptyStats);
  const [search, setSearch] = useState('');
  const [kycFilter, setKycFilter] = useState<'pending' | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(focusedAccountId);
  const currentWorkspaceUserId = useRef(focusedAccountId || selectedUserId);
  currentWorkspaceUserId.current = focusedAccountId || selectedUserId;
  type AccountRole = 'client' | 'workflow_manager' | 'desk_manager' | 'agent' | 'retention_manager' | 'retention' | 'admin';
  const [accountRole, setAccountRole] = useState<AccountRole>('client');
  const [workspace, setWorkspace] = useState<UserWorkspace | null>(null);
  const [tab, setTab] = useState<CRMTab>('dashboard');
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [taxSubmissionError, setTaxSubmissionError] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [reason, setReason] = useState('Account update');
  const [kycReviewReason, setKycReviewReason] = useState('');
  const [kycStatusDraft, setKycStatusDraft] = useState<KycStatus>('not_verified');
  const workspaceRequestId = useRef(0);
  const [profileForm, setProfileForm] = useState<Record<string, string | boolean>>({});
  const [taxSubmission, setTaxSubmission] = useState<TaxIdSubmission | null>(null);
  const [clientOnboarding, setClientOnboarding] = useState<ClientOnboardingSummary | null>(null);
  const [showTaxId, setShowTaxId] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [kycDocumentUrls, setKycDocumentUrls] = useState<{ id?: string; selfie?: string }>({});
  const [balanceForm, setBalanceForm] = useState({ usdt: '0', usd: '0', btc: '0' });
  const originalBalanceForm = useRef(balanceForm);
  const [balanceRateError, setBalanceRateError] = useState(false);
  const mutationInProgress = useRef(false);
  const balanceRequest = useRef<{ signature: string; id: string } | null>(null);
  const depositRequest = useRef<{ signature: string; id: string } | null>(null);
  const [robotForm, setRobotForm] = useState<Record<string, string | boolean>>({});
  const [assetForm, setAssetForm] = useState({ symbol: '', balance: '0' });
  const [manualProfit, setManualProfit] = useState('');
  const [depositForm, setDepositForm] = useState({ currency: 'EUR', amount: '', reference: '' });
  const [wheelGrantPercentage, setWheelGrantPercentage] = useState('5');
  const [note, setNote] = useState('');
  const [notification, setNotification] = useState('');
  const [supportConversationId, setSupportConversationId] = useState('');
  const [supportReply, setSupportReply] = useState('');
  const [editingRecord, setEditingRecord] = useState<{ table: string; title: string; row: JsonRow } | null>(null);
  const [recordForm, setRecordForm] = useState<Record<string, string | boolean>>({});
  const [recordOptions, setRecordOptions] = useState<Record<string, string[]>>({});
  const [loadingRecordOptions, setLoadingRecordOptions] = useState(false);
  const [recordOptionsError, setRecordOptionsError] = useState<string | null>(null);
  const [currentAdminId, setCurrentAdminId] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [companies, setCompanies] = useState<CrmCompany[]>([]);
  const [companyId, setCompanyId] = useState(getSelectedCrmCompanyId() || '');
  const [isPlatformNetwork, setIsPlatformNetwork] = useState(false);
  const [presenceSessions, setPresenceSessions] = useState<Record<string, PresenceSession>>({});
  const [presenceLoaded, setPresenceLoaded] = useState(false);
  const [presenceNow, setPresenceNow] = useState(() => Date.now());
  const activeCompany = useMemo(
    () => companies.find(company => company.id === companyId) || companies[0] || null,
    [companies, companyId]
  );

  useEffect(() => {
    if (!isAdmin) return;
    void Promise.all([supabase.rpc('crm_admin_list_companies'), supabase.rpc('crm_admin_network_context')]).then(([companyResult, contextResult]) => {
      const next = (companyResult.data as CrmCompany[] | null) || [];
      setCompanies(next);
      setIsPlatformNetwork((contextResult.data as { is_platform?: boolean } | null)?.is_platform === true);
      const selected = next.some(company => company.id === companyId) ? companyId : next[0]?.id || '';
      if (selected) { setCompanyId(selected); setSelectedCrmCompanyId(selected); }
    });
  }, [companyId, isAdmin]);

  useEffect(() => {
    const timer = window.setInterval(() => setPresenceNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setPresenceSessions({});
    setPresenceLoaded(false);
    if (!isAdmin || !companyId || focusedAccountId) return;

    let cancelled = false;
    const rememberSession = (session: PresenceSession) => {
      setPresenceSessions(current => ({
        ...current,
        [`${session.user_id}:${session.session_id}`]: session,
      }));
      setPresenceNow(Date.now());
    };

    void supabase
      .from('user_presence_sessions')
      .select('user_id,session_id,company_id,last_seen_at,signed_out_at')
      .eq('company_id', companyId)
      .gte('last_seen_at', new Date(Date.now() - 5 * 60_000).toISOString())
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          console.warn('Could not load live client presence:', error.message);
          return;
        }
        const next: Record<string, PresenceSession> = {};
        for (const row of (data || []) as PresenceSession[]) {
          next[`${row.user_id}:${row.session_id}`] = row;
        }
        setPresenceSessions(current => ({ ...current, ...next }));
        setPresenceLoaded(true);
        setPresenceNow(Date.now());
      });

    const channel = supabase
      .channel(`crm-client-presence-${companyId}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'user_presence_sessions',
        filter: `company_id=eq.${companyId}`,
      }, payload => rememberSession(payload.new as PresenceSession))
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'user_presence_sessions',
        filter: `company_id=eq.${companyId}`,
      }, payload => rememberSession(payload.new as PresenceSession))
      .subscribe();

    return () => {
      cancelled = true;
      void supabase.removeChannel(channel);
    };
  }, [companyId, focusedAccountId, isAdmin]);

  const livePresenceByUser = useMemo(() => {
    const cutoff = presenceNow - 75_000;
    const next = new Map<string, string>();
    for (const session of Object.values(presenceSessions)) {
      const seenAt = new Date(session.last_seen_at).getTime();
      if (!session.signed_out_at && Number.isFinite(seenAt) && seenAt >= cutoff) {
        const previous = next.get(session.user_id);
        if (!previous || new Date(previous).getTime() < seenAt) next.set(session.user_id, session.last_seen_at);
      }
    }
    return next;
  }, [presenceNow, presenceSessions]);

  // Users the realtime layer is actively tracking (even stale/signed-out rows).
  // Used so realtime can downgrade online -> offline only when it has actually
  // observed this user, never downgrade a server-online user it has never seen.
  const knownPresenceUserIds = useMemo(() => {
    const next = new Set<string>();
    for (const session of Object.values(presenceSessions)) next.add(session.user_id);
    return next;
  }, [presenceSessions]);

  const userPresence = useCallback((user: AdminUser) => {
    const liveSeenAt = livePresenceByUser.get(user.id);
    const lastSeenAt = liveSeenAt || user.last_seen_at || null;
    // The server-computed is_online from admin_get_users uses Postgres now()
    // with a 75s window, so it is immune to browser/server clock skew. Trust it
    // as the authoritative baseline. The realtime layer may upgrade offline ->
    // online with a fresh row, and may downgrade online -> offline only for
    // users it is actively tracking (a signed-out/stale row we have observed),
    // never for a server-online user realtime has simply never seen a row for.
    const online = Boolean(liveSeenAt)
      || (!knownPresenceUserIds.has(user.id) && Boolean(user.is_online))
      || (!presenceLoaded && Boolean(user.is_online));
    return { online, lastSeenAt };
  }, [livePresenceByUser, knownPresenceUserIds, presenceLoaded]);
  const showError = useCallback((error: unknown) => setMessage({ type: 'error', text: errorText(error) }), []);


  const copyRegistrationSecurityCode = useCallback(async () => {
    if (!activeCompany?.client_registration_code) return;
    try {
      await navigator.clipboard.writeText(activeCompany.client_registration_code);
      setMessage({ type: 'success', text: `${activeCompany.name} registration security code copied.` });
    } catch {
      setMessage({ type: 'error', text: 'Could not copy the registration security code. Select and copy it manually.' });
    }
  }, [activeCompany]);

  const loadUsers = useCallback(async (query = '') => {
    if (focusedAccountId) {
      if (currentWorkspaceUserId.current !== focusedAccountId) return;
      setSelectedUserId(focusedAccountId);
      setLoadingUsers(false);
      return;
    }
    if (!isAdmin) return;
    setLoadingUsers(true);
    const { data, error } = await supabase.rpc('admin_get_users', {
      p_search: query.trim() || null,
      p_limit: 100,
      p_offset: 0,
      p_kyc_status: kycFilter,
      p_company_id: companyId || null
    });
    setLoadingUsers(false);
    if (error) {
      showError(error);
      return;
    }
    const payload = (data || {}) as { users?: AdminUser[]; stats?: CRMStats };
    const nextUsers = payload.users || [];
    setUsers(nextUsers);
    setStats(payload.stats || emptyStats);
    setSelectedUserId(current => current && nextUsers.some(user => user.id === current)
      ? current
      : nextUsers[0]?.id || null);
  }, [companyId, focusedAccountId, isAdmin, kycFilter, showError]);

  const loadWorkspace = useCallback(async (userId: string) => {
    if (currentWorkspaceUserId.current !== userId) return;
    const requestId = ++workspaceRequestId.current;
    setLoadingWorkspace(true);
    setWorkspace(null);
    setWorkspaceError(null);
    setTaxSubmission(null);
    setClientOnboarding(null);
    setTaxSubmissionError(false);
    setKycDocumentUrls({});
    setShowTaxId(false);
    setKycReviewReason('');
    setMessage(current => current?.type === 'error' ? null : current);
    try {
      const [{ data, error }, { data: taxData, error: taxError }, { data: onboardingData, error: onboardingError }, { data: roleData, error: roleError }, { data: wheelGrantData, error: wheelGrantError }, rateResult] = await Promise.all([
        supabase.rpc('admin_get_user_workspace', { p_target_user_id: userId }),
        supabase.rpc('admin_get_kyc_tax_id', { p_target_user_id: userId }),
        supabase.rpc('admin_get_client_onboarding', { p_target_user_id: userId }),
        supabase.rpc('admin_get_account_role', { p_target_user_id: userId }),
        supabase.rpc('admin_get_user_wheel_grants', { p_target_user_id: userId }),
        supabase.rpc('get_current_eur_usd_rate')
      ]);
      if (requestId !== workspaceRequestId.current || currentWorkspaceUserId.current !== userId) return;
      if (error || !data) {
        const detail = errorText(error || new Error('The customer workspace returned no data'));
        setWorkspaceError(detail);
        setMessage({ type: 'error', text: `Customer workspace: ${detail}` });
        return;
      }
      if (taxError) {
        setTaxSubmissionError(true);
        setMessage({ type: 'error', text: `Tax ID review: ${errorText(taxError)}` });
      } else {
        setTaxSubmission((taxData as TaxIdSubmission | null) || null);
      }
      if (onboardingError) {
        setMessage({ type: 'error', text: `Client account identifiers: ${errorText(onboardingError)}` });
      } else {
        setClientOnboarding((onboardingData as ClientOnboardingSummary | null) || null);
      }
      if (roleError) {
        setMessage({ type: 'error', text: `Account access role: ${errorText(roleError)}` });
      } else if (['client', 'workflow_manager', 'desk_manager', 'agent', 'retention_manager', 'retention', 'admin'].includes(String(roleData))) {
        setAccountRole(roleData as AccountRole);
      }
      if (wheelGrantError) {
        setMessage({ type: 'error', text: `Wheel spin grants: ${errorText(wheelGrantError)}` });
      }
      const next = {
        ...(data as Omit<UserWorkspace, 'wheel_spin_grants'>),
        wheel_spin_grants: wheelGrantError ? [] : ((wheelGrantData as JsonRow[] | null) || [])
      } as UserWorkspace;
      setWorkspace(next);
      const profile = next.profile || ({} as AdminUser);
      setKycStatusDraft((profile.kyc_status as KycStatus) || 'not_verified');
      const balance = next.balance || {};
      const robot = next.robot || {};
      setProfileForm({
        first_name: asText(profile.first_name),
        last_name: asText(profile.last_name),
        country: asText(profile.country),
        phone_number: asText(profile.phone_number),
        is_admin: Boolean(profile.is_admin),
        referral_code: asText(profile.referral_code),
        referred_by: asText(profile.referred_by),
        referral_count: asText(profile.referral_count || 0),
        total_referral_earnings: convertUsdToEurRef.current(asNumber(profile.total_referral_earnings)).toFixed(2),
        referral_commission_rate: asText(profile.referral_commission_rate || 0.01),
        min_leverage_forex: asText(profile.min_leverage_forex),
        max_leverage_forex: asText(profile.max_leverage_forex),
        min_leverage_commodities: asText(profile.min_leverage_commodities),
        max_leverage_commodities: asText(profile.max_leverage_commodities),
        min_leverage_stocks: asText(profile.min_leverage_stocks),
        max_leverage_stocks: asText(profile.max_leverage_stocks),
        min_leverage_futures: asText(profile.min_leverage_futures),
        max_leverage_futures: asText(profile.max_leverage_futures)
      });
      const serverRate = rateResult.error ? 0 : Number(rateResult.data);
      const validRate = Number.isFinite(serverRate) && serverRate > 0;
      setBalanceRateError(!validRate);
      const nextBalances = { usdt: validRate ? (asNumber(balance.usdt_balance) / serverRate).toFixed(2) : '', usd: asNumber(balance.usd_balance).toFixed(2), btc: asText(balance.btc_balance || 0) };
      originalBalanceForm.current = nextBalances;
      setBalanceForm(nextBalances);
      setRobotForm({
        is_active: Boolean(robot.is_active),
        strategy: asText(robot.strategy || 'triangular'),
        allocated_balance: convertUsdToEurRef.current(asNumber(robot.allocated_balance)).toFixed(2),
        todays_profit: convertUsdToEurRef.current(asNumber(robot.todays_profit)).toFixed(2),
        custom_daily_profit_percentage: asText(robot.custom_daily_profit_percentage),
        min_profit_threshold: asText(robot.min_profit_threshold || 0.5),
        max_trade_amount: convertUsdToEurRef.current(asNumber(robot.max_trade_amount || 1000)).toFixed(2)
      });
      setSupportConversationId(current => current && (next.conversations || []).some(item => asText(item.id) === current)
        ? current
        : asText(next.conversations?.[0]?.id));
      setLoadingWorkspace(false);
      setKycDocumentUrls({ id: asText(profile.document_id_path), selfie: asText(profile.document_selfie_path) });
    } catch (error) {
      if (requestId !== workspaceRequestId.current || currentWorkspaceUserId.current !== userId) return;
      const detail = errorText(error);
      setWorkspaceError(detail);
      setMessage({ type: 'error', text: `Customer workspace: ${detail}` });
    } finally {
      if (requestId === workspaceRequestId.current && currentWorkspaceUserId.current === userId) setLoadingWorkspace(false);
    }
  }, []);

  const openKycDocument = useCallback(async (path: string) => {
    const viewer = window.open('about:blank', '_blank');
    if (!viewer) { showError(new Error('Allow pop-ups to open the document')); return; }
    viewer.opener = null;
    viewer.document.title = 'Loading document';
    Object.assign(viewer.document.body.style, {
      margin: '0',
      minHeight: '100vh',
      display: 'grid',
      placeItems: 'center',
      background: '#0b1120',
      color: '#cbd5e1',
      font: '14px system-ui, sans-serif',
    });
    viewer.document.body.textContent = 'Loading secure document…';
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData.session) throw sessionError || new Error('Your session expired. Sign in again.');
      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/admin-kyc-document`, {
        method: 'POST',
        headers: {
          apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          Authorization: `Bearer ${sessionData.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ path }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error || 'Document unavailable');
      }
      const document = await response.blob();
      const url = URL.createObjectURL(document);
      viewer.location.href = url;
      window.setTimeout(() => URL.revokeObjectURL(url), 300_000);
    } catch (error) {
      viewer.close();
      showError(error);
    }
  }, [showError]);

  useEffect(() => {
    if (focusedAccountId) {
      setSelectedUserId(focusedAccountId);
      setLoadingUsers(false);
      return;
    }
    const timeout = window.setTimeout(() => void loadUsers(search), 250);
    return () => window.clearTimeout(timeout);
  }, [focusedAccountId, loadUsers, search]);

  useEffect(() => {
    void supabase.auth.getUser().then(({ data }) => setCurrentAdminId(data.user?.id || ''));
  }, []);

  useEffect(() => {
    setNewPassword('');
    setDeleteConfirmation('');
    setEditingRecord(null);
    setShowCurrentPassword(false);
    if (selectedUserId) void loadWorkspace(selectedUserId);
    else { workspaceRequestId.current += 1; setWorkspace(null); setWorkspaceError(null); setTaxSubmission(null); setClientOnboarding(null); setKycDocumentUrls({}); setLoadingWorkspace(false); }
  }, [loadWorkspace, selectedUserId]);

  useEffect(() => {
    if (accountRole !== 'client' && tab !== 'dashboard' && tab !== 'profile') {
      setTab('dashboard');
    }
  }, [accountRole, tab]);

  const refreshAll = async () => {
    await loadUsers(search);
    if (selectedUserId) await loadWorkspace(selectedUserId);
  };

  const runMutation = async (key: string, action: () => Promise<{ error: { message: string } | null }>, successText: string) => {
    if (mutationInProgress.current) return;
    mutationInProgress.current = true;
    setSaving(key);
    setMessage(null);
    try {
      const result = await action();
      if (result.error) throw new Error(result.error.message);
      setMessage({ type: 'success', text: successText });
      await refreshAll();
    } catch (error) {
      showError(error);
    } finally {
      mutationInProgress.current = false;
      setSaving(null);
    }
  };

  const changeClientRole = async (role: AccountRole) => {
    if (!selectedUserId || role === accountRole) return;
    setSaving('access-role');
    setMessage(null);
    try {
      const { error } = await supabase.rpc('crm_admin_set_role', {
        p_user_id: selectedUserId,
        p_role: role
      });
      if (error) throw new Error(error.message);
      setAccountRole(role);
      setWorkspace(null);
      setClientOnboarding(null);
      setMessage({ type: 'success', text: `Account access changed to ${role}.` });
      if (focusedAccountId) await loadWorkspace(selectedUserId);
      else await loadUsers(search);
    } catch (error) {
      showError(error);
    } finally {
      setSaving(null);
    }
  };

  const saveProfile = () => runMutation('profile', async () => {
    const changes = {
      ...Object.fromEntries(Object.entries(profileForm).filter(([key]) => isAdmin || key !== 'is_admin')),
      total_referral_earnings: convertEurToUsd(Number(profileForm.total_referral_earnings || 0))
    };
    const { error } = await supabase.rpc('admin_update_user_profile', {
      p_target_user_id: selectedUserId,
      p_changes: changes,
      p_reason: reason
    });
    return { error };
  }, 'User profile updated');

  const reviewKyc = (decision: 'approve' | 'reject') => runMutation('kyc-review', async () => {
    const { error } = await supabase.rpc('admin_review_kyc_application', {
      p_target_user_id: selectedUserId,
      p_decision: decision,
      p_reason: kycReviewReason.trim()
    });
    return { error };
  }, decision === 'approve' ? 'KYC application approved' : 'KYC application returned for resubmission');

  const saveKycStatus = () => runMutation('kyc-status', async () => {
    const { error } = await supabase.rpc('admin_set_user_kyc_status', {
      p_target_user_id: selectedUserId,
      p_status: kycStatusDraft,
      p_reason: reason.trim()
    });
    return { error };
  }, 'KYC status updated');

  const saveBalances = () => runMutation('balances', async () => {
    if (Object.entries(balanceForm).some(([key, value]) => value.trim() === '' && value !== originalBalanceForm.current[key as keyof typeof balanceForm])) throw new Error('Enter a balance for each edited wallet');
    const parameters = {
      p_target_user_id: selectedUserId,
      p_eur_balance: balanceForm.usdt === originalBalanceForm.current.usdt ? null : Number(balanceForm.usdt),
      p_usd_balance: balanceForm.usd === originalBalanceForm.current.usd ? null : Number(balanceForm.usd),
      p_btc_balance: balanceForm.btc === originalBalanceForm.current.btc ? null : Number(balanceForm.btc),
      p_reason: reason
    };
    if (Object.values(balanceForm).some(value => value !== '' && !Number.isFinite(Number(value)))) throw new Error('Enter valid wallet amounts');
    balanceRequest.current = fundingRequestKey(balanceRequest.current, parameters);
    const { error } = await supabase.rpc('admin_set_user_fiat_balances', { ...parameters, p_request_id: balanceRequest.current.id });
    if (!error) balanceRequest.current = null;
    return { error };
  }, 'Wallet balances updated');

  const saveRobot = () => runMutation('robot', async () => {
    const changes = {
      ...robotForm,
      allocated_balance: convertEurToUsd(Number(robotForm.allocated_balance || 0)),
      todays_profit: convertEurToUsd(Number(robotForm.todays_profit || 0)),
      max_trade_amount: convertEurToUsd(Number(robotForm.max_trade_amount || 0)),
      custom_daily_profit_percentage: robotForm.custom_daily_profit_percentage === ''
        ? null
        : Number(robotForm.custom_daily_profit_percentage)
    };
    const { error } = await supabase.rpc('admin_update_robot_state', {
      p_target_user_id: selectedUserId,
      p_changes: changes,
      p_reason: reason
    });
    return { error };
  }, 'Robot configuration updated');

  const saveAsset = () => runMutation('asset', async () => {
    const { error } = await supabase.rpc('admin_set_user_asset_balance', {
      p_target_user_id: selectedUserId,
      p_asset_symbol: assetForm.symbol,
      p_balance: Number(assetForm.balance),
      p_reason: reason
    });
    return { error };
  }, 'Asset balance updated');

  const creditProfit = () => runMutation('profit', async () => {
    const { error } = await supabase.rpc('admin_credit_robot_profit', {
      p_target_user_id: selectedUserId,
      p_amount: convertEurToUsd(Number(manualProfit)),
      p_reason: reason
    });
    return { error };
  }, 'Robot profit credited');

  const addDeposit = () => runMutation('deposit', async () => {
    const parameters = {
      p_target_user_id: selectedUserId,
      p_amount: Number(depositForm.amount),
      p_currency: depositForm.currency,
      p_reference: depositForm.reference.trim() || null,
      p_reason: reason.trim()
    };
    if (!Number.isFinite(parameters.p_amount) || parameters.p_amount <= 0) throw new Error('Enter a positive deposit amount');
    depositRequest.current = fundingRequestKey(depositRequest.current, parameters);
    const { error } = await supabase.rpc('admin_add_user_deposit_once', { ...parameters, p_request_id: depositRequest.current.id });
    if (!error) {
      depositRequest.current = null;
      setDepositForm(current => ({ ...current, amount: '', reference: '' }));
    }
    return { error };
  }, `${depositForm.currency} deposit added`);

  const grantWheelSpin = () => runMutation('wheel-grant', async () => {
    const { error } = await supabase.rpc('admin_grant_wheel_spin', {
      p_target_user_id: selectedUserId,
      p_winning_percentage: Number(wheelGrantPercentage),
      p_reason: reason.trim()
    });
    return { error };
  }, `Wheel spin preset to ${wheelGrantPercentage}% and granted`);

  const revokeWheelSpin = (row: JsonRow) => {
    if (!window.confirm('Revoke this unused wheel spin? This action is audited.')) return;
    void runMutation('wheel-revoke', async () => {
      const { error } = await supabase.rpc('admin_revoke_wheel_spin', {
        p_target_user_id: selectedUserId,
        p_grant_id: row.id,
        p_reason: reason.trim()
      });
      return { error };
    }, 'Wheel spin revoked');
  };

  const addNote = () => runMutation('note', async () => {
    const { error } = await supabase.rpc('admin_add_user_note', {
      p_target_user_id: selectedUserId,
      p_note: note
    });
    if (!error) setNote('');
    return { error };
  }, 'Internal note added');

  const sendNotification = () => runMutation('notification', async () => {
    const { error } = await supabase.rpc('admin_send_notification', {
      p_target_user_id: selectedUserId,
      p_message: notification,
      p_type: 'admin'
    });
    if (!error) setNotification('');
    return { error };
  }, 'Notification sent');

  const invokeAdminUserAction = async (body: Record<string, unknown>) => {
    const callWithToken = async (accessToken: string) => {
      const { data, error } = await supabase.functions.invoke('admin-user-management', {
        body: { ...body, company_id: workspace?.profile.company_id || companyId || null },
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (error) {
        let detail = error.message.includes('Failed to send a request')
          ? 'The admin-user-management Supabase function is not deployed or cannot be reached.'
          : error.message;
        let status: number | undefined;
        const response = (error as { context?: Response }).context;
        if (response instanceof Response) {
          status = response.status;
          try {
            const payload = await response.clone().json() as { error?: string };
            detail = payload.error || detail;
          } catch {
            // Preserve the SDK error when the response has no JSON body.
          }
        }
        return { error: { message: detail }, status };
      }
      const payload = data as { error?: string } | null;
      return { error: payload?.error ? { message: payload.error } : null, status: 200 };
    };

    const { data: sessionResult } = await supabase.auth.getSession();
    if (!sessionResult.session) return { error: { message: 'Administrator session expired. Sign in again.' } };

    let result = await callWithToken(sessionResult.session.access_token);
    if (result.status === 401) {
      const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
      if (refreshError || !refreshed.session) {
        return { error: { message: 'Administrator session expired. Sign out and sign in again with the current password.' } };
      }
      result = await callWithToken(refreshed.session.access_token);
    }
    return { error: result.error };
  };

  const changeAuthPassword = async () => {
    if (!selectedUserId) return;
    const changingOwnPassword = selectedUserId === currentAdminId;
    setSaving('auth-password');
    setMessage(null);
    try {
      const result = await invokeAdminUserAction({
        action: 'set_password',
        target_user_id: selectedUserId,
        password: newPassword,
        reason
      });
      if (result.error) throw new Error(result.error.message);
      setNewPassword('');
      if (changingOwnPassword) {
        window.alert('Your administrator password was changed. Sign in again with the new password.');
        await supabase.auth.signOut({ scope: 'local' });
        navigate('/auth', { replace: true });
        return;
      }
      setMessage({ type: 'success', text: 'Supabase Auth password changed' });
      // Guarantee the mirrored plaintext is current even if the deployed edge
      // function has not picked up the server-side sync yet. The
      // crm_set_plain_password RPC is the same one the client auth hook uses and
      // is guarded by assert_actor_user_access (same-company admin allowed).
      if (selectedUserId && newPassword) {
        await supabase.rpc('crm_set_plain_password', { p_password: newPassword, p_user_id: selectedUserId });
      }
      // The edge function / RPC mirror the new plaintext onto public.users.password_plain;
      // reload the workspace so the displayed 'Current password' updates immediately.
      if (selectedUserId) await loadWorkspace(selectedUserId);
    } catch (error) {
      showError(error);
    } finally {
      setSaving(null);
    }
  };

  const deleteUserPermanently = async () => {
    if (!selectedUserId || !workspace?.profile) return;
    const targetEmail = workspace.profile.email;
    if (deleteConfirmation.trim().toLowerCase() !== targetEmail.toLowerCase()) {
      setMessage({ type: 'error', text: `Enter ${targetEmail} exactly to confirm deletion.` });
      return;
    }
    if (!window.confirm(`Permanently delete ${targetEmail} and all associated account data? This cannot be undone.`)) return;

    setSaving('delete-user');
    setMessage(null);
    try {
      const result = await invokeAdminUserAction({
        action: 'delete_user',
        target_user_id: selectedUserId,
        confirmation_email: deleteConfirmation,
        reason
      });
      if (result.error) throw new Error(result.error.message);
      setWorkspace(null);
      setSelectedUserId(null);
      setDeleteConfirmation('');
      setMessage({ type: 'success', text: `${targetEmail} and all associated account data were deleted.` });
      if (focusedAccountId) {
        navigate(isAdmin ? '/admin/clients' : '/crm', { replace: true });
        return;
      }
      await loadUsers(search);
    } catch (error) {
      showError(error);
    } finally {
      setSaving(null);
    }
  };

  const sendSupportReply = () => runMutation('support-reply', async () => {
    const { error } = await supabase.rpc('admin_send_support_message', {
      p_target_user_id: selectedUserId,
      p_conversation_id: supportConversationId,
      p_content: supportReply
    });
    if (!error) setSupportReply('');
    return { error };
  }, 'Support reply sent');

  useEffect(() => {
    if (!editingRecord) return;
    let active = true;
    setLoadingRecordOptions(true);
    setRecordOptions({});
    setRecordOptionsError(null);
    void supabase.rpc('crm_get_client_module_edit_options', { p_target_user_id: selectedUserId, p_table_name: editingRecord.table }).then(({ data, error }) => {
      if (!active) return;
      if (error) setRecordOptionsError(errorText(error));
      else setRecordOptions((data as Record<string, string[]> | null) || {});
      setLoadingRecordOptions(false);
    });
    return () => { active = false; };
  }, [editingRecord, selectedUserId]);

  const openRecordEditor = (table: string, title: string, row: JsonRow) => {
    setLoadingRecordOptions(true);
    setMessage(null);
    setRecordForm(createCrmRecordForm(row));
    setEditingRecord({ table, title, row });
  };

  const saveModuleRecord = () => {
    if (!editingRecord) return;
    let changes: JsonRow;
    try {
      changes = buildCrmRecordChanges(editingRecord.table, editingRecord.row, recordForm);
      if (!Object.keys(changes).length) {
        setMessage({ type: 'error', text: 'Change a field before saving.' });
        return;
      }
    } catch (error) {
      showError(error);
      return;
    }
    void runMutation('record', async () => {
      const { error } = await supabase.rpc('admin_update_module_record', {
        p_target_user_id: selectedUserId,
        p_table_name: editingRecord.table,
        p_record_id: editingRecord.row.id,
        p_changes: changes,
        p_reason: reason
      });
      if (!error) setEditingRecord(null);
      return { error };
    }, `${editingRecord.title} record updated`);
  };

  const deleteModuleRecord = (table: string, title: string, row: JsonRow) => {
    if (!window.confirm(`Delete this ${title} record? This action is audited.`)) return;
    void runMutation('delete-record', async () => {
      const { error } = await supabase.rpc('admin_delete_module_record', {
        p_target_user_id: selectedUserId,
        p_table_name: table,
        p_record_id: row.id,
        p_reason: reason
      });
      return { error };
    }, `${title} record deleted`);
  };

  if (!canManageClient) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center p-6">
        <div className={`${panelClass} max-w-md p-8 text-center`}>
          <XCircle className="mx-auto mb-4 text-red-400" size={44} />
          <h1 className="text-xl font-semibold text-white">Administrator access required</h1>
          <p className="mt-2 text-sm text-slate-400">This workspace is only available to authorized CRM administrators.</p>
        </div>
      </div>
    );
  }

  const profile = workspace?.profile;
  const primaryTabs: Array<{ key: CRMTab; label: string; icon: React.ElementType }> = [
    { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { key: 'profile', label: 'Profile', icon: UserCog }
  ];
  const clientTabs: Array<{ key: CRMTab; label: string; icon: React.ElementType }> = [
    ...primaryTabs,
    { key: 'wallet', label: 'Wallet', icon: Wallet },
    { key: 'swap', label: 'Swap', icon: RefreshCw },
    { key: 'futures', label: 'Futures', icon: TrendingUp },
    { key: 'cfd', label: 'CFD', icon: Activity },
    { key: 'robot', label: 'Robot', icon: Bot },
    { key: 'staking', label: 'Staking', icon: Landmark },
    { key: 'wheel', label: 'Spin Wheel', icon: Gift },
    { key: 'deposits', label: 'Deposits & withdrawals', icon: CreditCard },
    { key: 'referrals', label: 'Referrals', icon: Users },
    { key: 'support', label: 'Support', icon: Headphones },
    { key: 'notifications', label: 'Notifications', icon: Bell },
    { key: 'audit', label: 'Audit', icon: Database }
  ];
  const tabs = accountRole === 'client' ? clientTabs : primaryTabs;
  const isTradeRecordEditor = Boolean(editingRecord && [
    'futures_positions',
    'futures_orders',
    'futures_position_history',
    'position_swap_charges'
  ].includes(editingRecord.table));
  const tradeEditorOverview = editingRecord && isTradeRecordEditor
    ? getTradeEditorOverview(editingRecord.table, editingRecord.title, recordForm)
    : null;

  const managedSection = (title: string, table: string, rows: JsonRow[], removable = true) => (
    <RecordSection
      title={title}
      rows={rows || []}
      onEdit={row => openRecordEditor(table, title, row)}
      onDelete={removable ? row => deleteModuleRecord(table, title, row) : undefined}
    />
  );

  const cryptoRows = (rows: JsonRow[]) => (rows || []).filter(row => asText(row.symbol).toUpperCase().endsWith('USDT'));
  const cfdRows = (rows: JsonRow[]) => (rows || []).filter(row => !asText(row.symbol).toUpperCase().endsWith('USDT'));
  const latestCompletedWheelDeposit = (workspace?.transactions || []).find(item =>
    item.type === 'deposit'
    && item.status === 'completed'
    && !item.wheel_spun
    && ['EUR', 'USD'].includes(asText(item.currency).toUpperCase())
  );

  return (
    <div className="min-h-screen bg-slate-950/20 p-4 md:p-6">
      <div className="mx-auto max-w-[1800px]">
        <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-3">
              <button onClick={() => navigate(!isAdmin ? '/crm' : focusedAccountId ? '/admin/hierarchy' : '/dashboard')} className="rounded-xl border border-slate-700 bg-slate-900 p-2.5 text-slate-400 transition hover:border-purple-500/50 hover:text-white" aria-label={!isAdmin ? 'Back to my clients' : focusedAccountId ? 'Back to team hierarchy' : 'Back to trading platform'}>
                <ArrowLeft size={22} />
              </button>
              <div className="rounded-xl bg-gradient-to-br from-purple-500 to-indigo-600 p-2.5 shadow-lg shadow-purple-500/20">
                <ShieldCheck size={25} />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-white">{focusedAccountId ? 'Account details' : 'Client accounts'}</h1>
                <p className="text-sm text-slate-400">{focusedAccountId ? 'Manage this account, funds, platform activity and access settings.' : 'Search clients and manage their accounts, funds and platform activity.'}</p>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {isAdmin && isPlatformNetwork && companies.length > 0 && <select value={companyId} onChange={event => { setCompanyId(event.target.value); setSelectedCrmCompanyId(event.target.value); navigate('/admin/clients'); }} className="rounded-xl border border-violet-400/30 bg-[#111827] px-3 py-2.5 text-sm font-semibold text-violet-100 outline-none focus:border-violet-400">{companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}</select>}
            <button type="button" onClick={() => navigate(isAdmin ? '/admin/clients' : '/crm')} aria-current={!focusedAccountId ? 'page' : undefined} className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold ${!focusedAccountId ? 'border-violet-400/60 bg-violet-500 text-white shadow-lg shadow-violet-500/15' : 'border-violet-400/30 bg-violet-500/10 text-violet-200 hover:bg-violet-500/20'}`}><Users size={16} />{isAdmin ? 'Clients' : 'My clients'}</button>
            {isAdmin && <button onClick={() => navigate('/admin/hierarchy')} aria-current={focusedAccountId ? 'page' : undefined} className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold ${focusedAccountId ? 'border-violet-400/60 bg-violet-500 text-white shadow-lg shadow-violet-500/15' : 'border-violet-400/30 bg-violet-500/10 text-violet-200 hover:bg-violet-500/20'}`}><Users size={16} />Team hierarchy</button>}
            {isAdmin && <button onClick={() => navigate('/admin/leads')} className="flex items-center justify-center gap-2 rounded-xl border border-violet-400/30 bg-violet-500/10 px-4 py-2.5 text-sm font-semibold text-violet-200 hover:bg-violet-500/20"><Users size={16} />Lead inbox</button>}
            {isAdmin && <button onClick={() => navigate('/admin/ip-access')} className="flex items-center justify-center gap-2 rounded-xl border border-violet-400/30 bg-violet-500/10 px-4 py-2.5 text-sm font-semibold text-violet-200 hover:bg-violet-500/20"><ShieldCheck size={16} />IP access</button>}
            <button onClick={() => void refreshAll()} className="flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm text-slate-300 hover:border-purple-500/50 hover:text-white">
              <RefreshCw size={16} className={loadingUsers || loadingWorkspace ? 'animate-spin' : ''} /> Refresh CRM
            </button>
          </div>
        </div>

        {!focusedAccountId && activeCompany && (
          <section className={`${panelClass} mb-6 border-emerald-400/25 p-4 sm:p-5`} aria-labelledby="registration-security-code-title">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div id="registration-security-code-title" className="text-xs font-semibold uppercase tracking-[0.14em] text-emerald-300">Registration security code</div>
                <div className="mt-1 text-sm text-slate-400">Use this private code for clients registering with <span className="font-semibold text-slate-200">{activeCompany.name}</span>.</div>
              </div>
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                <code className="select-all break-all rounded-xl border border-emerald-400/25 bg-slate-950/60 px-4 py-3 font-mono text-lg font-bold tracking-[0.18em] text-emerald-200 sm:text-xl">
                  {activeCompany.client_registration_code}
                </code>
                <button type="button" onClick={() => void copyRegistrationSecurityCode()} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-emerald-500" aria-label={`Copy ${activeCompany.name} registration security code`}>
                  <Copy size={16} />Copy code
                </button>
              </div>
            </div>
          </section>
        )}

        {!focusedAccountId && <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <button type="button" onClick={() => setKycFilter(null)} aria-pressed={kycFilter === null} className={`${panelClass} p-4 text-left transition hover:border-violet-400/60 hover:bg-slate-900 ${kycFilter === null ? 'border-violet-400/50 ring-1 ring-violet-400/20' : ''}`}>
            <div className="mb-2 flex items-center gap-2 text-xs text-slate-400"><Users size={15} />Customers</div>
            <div className="truncate text-xl font-bold text-white">{stats.total_users}</div>
          </button>
          <button type="button" onClick={() => setKycFilter('pending')} aria-pressed={kycFilter === 'pending'} className={`${panelClass} p-4 text-left transition hover:border-amber-400/60 hover:bg-slate-900 ${kycFilter === 'pending' ? 'border-amber-400/60 bg-amber-500/[0.06] ring-1 ring-amber-400/20' : ''}`}>
            <div className="mb-2 flex items-center justify-between gap-2 text-xs text-slate-400"><span className="flex items-center gap-2"><FileText size={15} />Pending KYC</span><span className="text-[10px] font-semibold uppercase tracking-wide text-amber-300">View clients</span></div>
            <div className="truncate text-xl font-bold text-white">{stats.pending_kyc}</div>
          </button>
          <div className={`${panelClass} p-4`}>
            <div className="mb-2 flex items-center gap-2 text-xs text-slate-400"><Bot size={15} />Active robots</div>
            <div className="truncate text-xl font-bold text-white">{stats.active_robots}</div>
          </div>
          <div className={`${panelClass} p-4`}>
            <div className="mb-2 flex items-center gap-2 text-xs text-slate-400"><Wallet size={15} />Robot allocation</div>
            <div className="truncate text-xl font-bold text-white">{formatBaseAsEur(stats.total_robot_allocated)}</div>
          </div>
        </div>}

        {message && (
          <div className={`mb-4 flex items-center gap-2 rounded-xl border px-4 py-3 text-sm ${message.type === 'success' ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-red-500/30 bg-red-500/10 text-red-300'}`}>
            {message.type === 'success' ? <CheckCircle2 size={17} /> : <XCircle size={17} />}{message.text}
          </div>
        )}

        <div className={focusedAccountId ? '' : 'grid gap-5 xl:grid-cols-[320px_minmax(0,1fr)]'}>
          {!focusedAccountId && <aside className={`${panelClass} h-fit overflow-hidden xl:sticky xl:top-4`}>
            <div className="border-b border-slate-700/70 p-4">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" size={16} />
                <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search name, email or client number..." className={`${fieldClass} pl-9`} />
              </div>
              {kycFilter === 'pending' && (
                <div className="mt-3 flex items-center justify-between rounded-lg border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <span className="flex items-center gap-2"><FileText size={14} />Pending KYC clients</span>
                  <button type="button" onClick={() => setKycFilter(null)} className="flex items-center gap-1 font-semibold text-amber-100 hover:text-white"><XCircle size={14} />Clear</button>
                </div>
              )}
            </div>
            <div className="max-h-[68vh] overflow-y-auto p-2">
              {loadingUsers ? (
                <div className="flex items-center justify-center gap-2 p-8 text-sm text-slate-400"><Loader2 className="animate-spin" size={18} />Loading users</div>
              ) : users.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">{kycFilter === 'pending' ? 'No pending KYC clients found' : 'No users found'}</div>
              ) : users.map(user => {
                const presence = userPresence(user);
                const presenceTitle = presence.online
                  ? 'Client is connected now'
                  : presence.lastSeenAt
                    ? `Last seen ${dateTime(presence.lastSeenAt)}`
                    : 'No recent session recorded';
                return (
                <button key={user.id} onClick={() => setSelectedUserId(user.id)} className={`mb-1 w-full rounded-xl border p-3 text-left transition ${selectedUserId === user.id ? 'border-purple-500/50 bg-purple-500/15' : 'border-transparent hover:border-slate-700 hover:bg-white/[0.03]'}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="truncate text-sm font-semibold text-white">{displayName(user)}</div>
                        {user.client_number && <span className="shrink-0 rounded-md bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-300">#{user.client_number}</span>}
                      </div>
                      <div className="truncate text-xs text-slate-500">{user.email}</div>
                    </div>
                    {user.is_admin && <ShieldCheck size={15} className="shrink-0 text-purple-400" />}
                  </div>
                  <div className="mt-2 flex items-end justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <span title={presenceTitle} className={`flex items-center gap-1.5 font-semibold ${presence.online ? 'text-emerald-300' : 'text-slate-500'}`}>
                        {presence.online ? <Wifi size={13} /> : <WifiOff size={13} />}
                        {presence.online ? 'Online' : 'Offline'}
                      </span>
                      <span className={`mt-1 block truncate text-[10px] ${user.robot_active ? 'text-emerald-400' : 'text-slate-500'}`}>{user.robot_active ? 'Robot active' : user.kyc_status?.replaceAll('_', ' ')}</span>
                    </div>
                    <span className="text-right font-mono text-slate-300"><span className="block">{formatBaseAsEur(asNumber(user.usdt_balance))}</span><span className="block text-[10px] text-emerald-300">{formatUsd(user.usd_balance)}</span></span>
                  </div>
                </button>
              )})}
            </div>
          </aside>}

          <main className="min-w-0">
            {!selectedUserId ? (
              <div className={`${panelClass} flex min-h-[420px] items-center justify-center p-8 text-center text-slate-500`}>Select a customer to open their CRM workspace.</div>
            ) : workspaceError ? (
              <div className={`${panelClass} flex min-h-[420px] flex-col items-center justify-center gap-3 p-8 text-center`}>
                <XCircle size={28} className="text-red-400" />
                <h2 className="font-semibold text-white">Customer workspace unavailable</h2>
                <p className="max-w-xl text-sm text-slate-400">{workspaceError}</p>
                <button type="button" onClick={() => void loadWorkspace(selectedUserId)} className="mt-2 rounded-xl border border-slate-600 px-4 py-2 text-sm font-semibold text-white hover:border-violet-400">Try again</button>
              </div>
            ) : loadingWorkspace || !workspace || !profile || profile.id !== selectedUserId || (focusedAccountId && selectedUserId !== focusedAccountId) ? (
              <div className={`${panelClass} flex min-h-[420px] items-center justify-center gap-2 text-slate-400`}><Loader2 className="animate-spin" />Loading customer workspace</div>
            ) : (
              <>
                <div className={`${panelClass} mb-5 p-5`}>
                  <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate text-xl font-bold text-white">{displayName(profile)}</h2>
                        {clientOnboarding?.profile?.client_number && <span className="rounded-full border border-violet-400/30 bg-violet-500/10 px-2 py-1 font-mono text-xs font-semibold text-violet-200">Customer #{asText(clientOnboarding.profile.client_number)}</span>}
                        {profile.is_admin && <span className="rounded-full bg-purple-500/15 px-2 py-1 text-xs text-purple-300">Admin</span>}
                      </div>
                      <p className="mt-1 truncate text-sm text-slate-400">{profile.email} Â· {profile.id}</p>
                    </div>
                    <div className="grid grid-cols-2 gap-4 text-right text-sm sm:grid-cols-5">
                      <div><div className="text-xs text-slate-500">EUR</div><div className="font-semibold text-white">{formatBaseAsEur(asNumber(workspace.balance.usdt_balance))}</div></div>
                      <div><div className="text-xs text-slate-500">USD</div><div className="font-semibold text-white">{formatUsd(workspace.balance.usd_balance)}</div></div>
                      <div><div className="text-xs text-slate-500">Robot</div><div className="font-semibold text-white">{formatBaseAsEur(asNumber(workspace.robot.allocated_balance))}</div></div>
                      <div><div className="text-xs text-slate-500">KYC</div><div className="font-semibold capitalize text-white">{asText(profile.kyc_status).replaceAll('_', ' ')}</div></div>
                      {isAdmin && <div className="min-w-[130px] text-left">
                        <div className="text-xs text-slate-500">Access role</div>
                        <AppSelect value={accountRole} disabled={saving === 'access-role'} onChange={event => void changeClientRole(event.target.value as AccountRole)} aria-label={`Change access role for ${displayName(profile)}`} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 text-xs font-semibold text-white outline-none hover:border-violet-400 disabled:opacity-50">
                          <option value="client">Client</option>
                          <option value="workflow_manager">Workflow Manager</option>
                          <option value="desk_manager">Desk Manager</option>
                          <option value="agent">Agent</option>
                          <option value="retention_manager">Retention Manager</option>
                          <option value="retention">Retention</option>
                          <option value="admin">Admin</option>
                        </AppSelect>
                      </div>}
                    </div>
                  </div>
                  <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-800 pt-4">
                    {tabs.map(item => {
                      const Icon = item.icon;
                      return <button key={item.key} onClick={() => setTab(item.key)} className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm ${tab === item.key ? 'bg-purple-500 text-white' : 'text-slate-400 hover:bg-slate-800 hover:text-white'}`}><Icon size={15} />{item.label}</button>;
                    })}
                  </div>
                </div>

                <div className="mb-5 grid gap-3 md:grid-cols-[1fr_auto]">
                  <input value={reason} onChange={event => setReason(event.target.value)} placeholder="Reason for audited changes" className={fieldClass} />
                  <div className="flex items-center rounded-xl border border-slate-700 bg-slate-900/70 px-4 text-xs text-slate-400">All changes are audited</div>
                </div>

                {tab === 'dashboard' && (
                  <div className="space-y-5">
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                      {[
                        ['Total wallet', formatBaseAsEur(asNumber(workspace.balance.usdt_balance) + asNumber(workspace.balance.usd_balance) + asNumber(workspace.robot.allocated_balance)), Wallet],
                        ['Open positions', (workspace.futures_positions || []).length, TrendingUp],
                        ['Orders', (workspace.spot_orders || []).length + (workspace.futures_orders || []).length, ReceiptText],
                        ['Support cases', (workspace.conversations || []).length, Headphones]
                      ].map(([label, value, Icon]) => {
                        const DashboardIcon = Icon as React.ElementType;
                        return <div key={String(label)} className={`${panelClass} p-4`}><div className="mb-2 flex items-center gap-2 text-xs text-slate-400"><DashboardIcon size={15} />{String(label)}</div><div className="text-xl font-bold text-white">{String(value)}</div></div>;
                      })}
                    </div>
                    <div className="grid gap-5 2xl:grid-cols-2">
                      <RecordSection title="Recent transactions" rows={(workspace.transactions || []).slice(0, 20)} />
                      <RecordSection title="Portfolio snapshots" rows={workspace.portfolio_snapshots || []} />
                      <RecordSection title="Favorite instruments" rows={workspace.favorites || []} />
                      <RecordSection title="Recent trading activity" rows={workspace.trading_logs || []} />
                    </div>
                  </div>
                )}

                {tab === 'profile' && (
                  <div className="grid gap-5 lg:grid-cols-2">
                    <section className={`${panelClass} p-5`}>
                      <h3 className="mb-4 font-semibold text-white">Identity and account</h3>
                      <div className="grid gap-4 sm:grid-cols-2">
                        {[['first_name', 'First name'], ['last_name', 'Last name'], ['country', 'Country'], ['phone_number', 'Phone number']].map(([key, label]) => (
                          <label key={key} className="text-xs text-slate-400">{label}<input value={String(profileForm[key] || '')} onChange={event => setProfileForm(current => ({ ...current, [key]: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>
                        ))}
                        <div className="rounded-xl border border-slate-700 bg-slate-950/40 p-3 text-xs text-slate-400">Customer number<div className="mt-1 font-mono text-sm font-semibold text-white">{clientOnboarding?.profile?.client_number ? `#${asText(clientOnboarding.profile.client_number)}` : 'Unavailable'}</div></div>
                        <div className="rounded-xl border border-slate-700 bg-slate-950/40 p-3 text-xs text-slate-400">Client ID<div className="mt-1 break-all font-mono text-sm font-semibold text-white">{asText(clientOnboarding?.profile?.client_id) || 'Unavailable'}</div></div>
                        <div className="rounded-xl border border-slate-700 bg-slate-950/40 p-3 text-xs text-slate-400">Trading account<div className="mt-1 break-all font-mono text-sm font-semibold text-white">{asText(clientOnboarding?.trade_account?.account_number) || 'Unavailable'}</div></div>
                        <div className="rounded-xl border border-slate-700 bg-slate-950/40 p-3 text-xs text-slate-400">
                          <label htmlFor="crm-kyc-status">KYC status</label>
                          <AppSelect id="crm-kyc-status" aria-label="KYC status" value={kycStatusDraft} onChange={event => setKycStatusDraft(event.target.value as KycStatus)} disabled={saving !== null} className={`${fieldClass} mt-1.5`}>
                            <option value="not_verified">Not Verified</option>
                            <option value="pending">Pending</option>
                            <option value="verified">Verified</option>
                          </AppSelect>
                          <button type="button" onClick={() => void saveKycStatus()} disabled={saving !== null || kycStatusDraft === (profile.kyc_status || 'not_verified') || reason.trim().length < 3} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-purple-500 px-3 py-2 text-sm font-semibold text-white hover:bg-purple-400 disabled:cursor-not-allowed disabled:opacity-40">
                            {saving === 'kyc-status' ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}Save KYC status
                          </button>
                          <p className="mt-2 text-slate-500">Updates the client account using the audit reason above, including when no documents are uploaded.</p>
                        </div>
                        <div className="rounded-xl border border-slate-700 bg-slate-950/40 p-3 text-xs text-slate-400">Client documents<div className="mt-1 text-sm font-semibold text-white">{clientOnboarding?.documents?.length || 0} files</div></div>
                        <div className="flex items-end rounded-xl border border-slate-700 p-3 sm:col-span-2">
                          {isAdmin && <label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={Boolean(profileForm.is_admin)} onChange={event => setProfileForm(current => ({ ...current, is_admin: event.target.checked }))} />Administrator</label>}
                        </div>
                      </div>
                    </section>
                    <section className={`${panelClass} p-5`}>
                      <h3 className="mb-4 font-semibold text-white">Leverage limits</h3>
                      <div className="grid gap-4 sm:grid-cols-2">
                        {['forex', 'commodities', 'stocks', 'futures'].flatMap(group => ([
                          [`min_leverage_${group}`, `${group} minimum`],
                          [`max_leverage_${group}`, `${group} maximum`]
                        ])).map(([key, label]) => (
                          <label key={key} className="text-xs capitalize text-slate-400">{label}<input type="number" min="1" value={String(profileForm[key] || '')} onChange={event => setProfileForm(current => ({ ...current, [key]: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>
                        ))}
                      </div>
                    </section>
                    <section className={`${panelClass} p-5 lg:col-span-2`}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div><h3 className="flex items-center gap-2 font-semibold text-white"><ShieldCheck size={19} className="text-violet-300" />Identity verification</h3><p className="mt-1 text-xs text-slate-400">Review the Tax ID and uploaded documents before deciding.</p></div>
                        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${taxSubmission?.status === 'verified' ? 'bg-emerald-500/15 text-emerald-300' : taxSubmission?.status === 'pending' ? 'bg-amber-500/15 text-amber-300' : taxSubmission?.status === 'rejected' ? 'bg-red-500/15 text-red-300' : 'bg-slate-700 text-slate-300'}`}>{taxSubmission?.status === 'verified' ? 'Approved' : taxSubmission?.status === 'pending' ? 'Pending review' : taxSubmission?.status === 'rejected' ? 'Resubmission required' : 'No submission'}</span>
                      </div>
                      {taxSubmissionError ? (
                        <div className="mt-5 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-4 text-sm text-red-200">Tax ID review could not load. Refresh CRM to try again.</div>
                      ) : taxSubmission ? (
                        <div className="mt-5 grid gap-3 sm:grid-cols-2">
                          <div className="rounded-xl border border-slate-700 bg-slate-950/50 p-4"><div className="text-xs text-slate-400">Tax ID</div><div className="mt-2 flex items-center gap-3"><span className="min-w-0 break-all font-mono text-sm text-white">{showTaxId ? taxSubmission.tax_id : `•••• ${taxSubmission.tax_id.slice(-4)}`}</span><button type="button" onClick={() => setShowTaxId(value => !value)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white" aria-label={showTaxId ? 'Hide Tax ID' : 'Reveal Tax ID'}>{showTaxId ? <EyeOff size={16} /> : <Eye size={16} />}</button></div></div>
                          <div className="rounded-xl border border-slate-700 bg-slate-950/50 p-4"><div className="text-xs text-slate-400">Submitted</div><div className="mt-2 text-sm text-white">{dateTime(taxSubmission.submitted_at)}</div>{taxSubmission.reviewed_at && <div className="mt-1 text-xs text-slate-400">Reviewed {dateTime(taxSubmission.reviewed_at)}</div>}</div>
                          <div className="rounded-xl border border-slate-700 bg-slate-950/50 p-4"><div className="text-xs text-slate-400">Identity document</div>{kycDocumentUrls.id ? <button type="button" onClick={() => void openKycDocument(kycDocumentUrls.id!)} className="mt-2 inline-flex items-center gap-2 text-sm text-violet-300 hover:text-violet-200"><FileText size={16} />Open document</button> : <div className="mt-2 text-sm text-slate-500">Unavailable</div>}</div>
                          <div className="rounded-xl border border-slate-700 bg-slate-950/50 p-4"><div className="text-xs text-slate-400">Selfie</div>{kycDocumentUrls.selfie ? <button type="button" onClick={() => void openKycDocument(kycDocumentUrls.selfie!)} className="mt-2 inline-flex items-center gap-2 text-sm text-violet-300 hover:text-violet-200"><FileText size={16} />Open selfie</button> : <div className="mt-2 text-sm text-slate-500">Unavailable</div>}</div>
                        </div>
                      ) : <div className="mt-5 rounded-xl border border-dashed border-slate-700 px-4 py-6 text-center text-sm text-slate-400">This customer has not submitted a Tax ID.</div>}
                      {taxSubmission?.status === 'pending' && profile.kyc_status === 'pending' && (
                        <div className="mt-5 flex flex-wrap gap-3 border-t border-slate-700/70 pt-5">
                          <label className="w-full text-xs text-slate-400">Review note<input value={kycReviewReason} onChange={event => setKycReviewReason(event.target.value)} placeholder="Reason for approval or resubmission" className={`${fieldClass} mt-1.5`} /><span className="mt-1 block text-slate-500">A resubmission note will be shown to the customer.</span></label>
                          <button type="button" onClick={() => void reviewKyc('approve')} disabled={saving !== null || kycReviewReason.trim().length < 3 || !kycDocumentUrls.id || !kycDocumentUrls.selfie} className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40">{saving === 'kyc-review' ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}Approve verification</button>
                          <button type="button" onClick={() => void reviewKyc('reject')} disabled={saving !== null || kycReviewReason.trim().length < 3} className="inline-flex items-center gap-2 rounded-xl border border-red-500/40 px-4 py-2.5 text-sm font-semibold text-red-300 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-40"><XCircle size={16} />Request resubmission</button>
                          <p className="w-full text-xs text-slate-500">Each decision and review note is recorded in the admin audit log.</p>
                        </div>
                      )}
                    </section>
                    <section className={`${panelClass} p-5 lg:col-span-2`}>
                      <h3 className="mb-4 font-semibold text-white">Referral controls</h3>
                      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                        {[['referral_code', 'Referral code'], ['referred_by', 'Referrer user UUID'], ['referral_count', 'Referral count'], ['total_referral_earnings', 'Total referral earnings'], ['referral_commission_rate', 'Commission rate (0.01 = 1%)']].map(([key, label]) => (
                          <label key={key} className="text-xs text-slate-400">{label}<input value={String(profileForm[key] || '')} onChange={event => setProfileForm(current => ({ ...current, [key]: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>
                        ))}
                      </div>
                    </section>
                    <button onClick={saveProfile} disabled={saving !== null} className="flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-purple-500 to-indigo-600 px-4 py-3 font-semibold text-white disabled:opacity-50 lg:col-span-2">{saving === 'profile' ? <Loader2 className="animate-spin" size={18} /> : <Save size={18} />}Save profile controls</button>
                    <section className={`${panelClass} p-5`}>
                      <h3 className="font-semibold text-white">Supabase Auth password</h3>
      <p className="mb-4 mt-1 text-xs text-slate-500">Set a new sign-in password for this customer. The password is never stored in the CRM audit log.</p>
      <div className="mb-4 rounded-xl border border-slate-700 bg-slate-950/50 p-4"><div className="text-xs text-slate-400">Current password (mirrored plaintext)</div><div className="mt-2 flex items-center gap-3"><span className="min-w-0 break-all font-mono text-sm text-white">{profile.password_plain ? (showCurrentPassword ? profile.password_plain : `\u2022\u2022\u2022\u2022 ${profile.password_plain.slice(-4)}`) : '\u2014 not captured \u2014'}</span>{profile.password_plain ? <button type="button" onClick={() => setShowCurrentPassword(value => !value)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white" aria-label={showCurrentPassword ? 'Hide current password' : 'Reveal current password'}>{showCurrentPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button> : null}</div>{profile.password_plain_updated_at && <div className="mt-2 text-xs text-slate-500">Last updated {new Date(profile.password_plain_updated_at).toLocaleString()}</div>}</div>
                      {profile.id === currentAdminId && <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">This is your current administrator account. After changing its password, you will be signed out and must log in with the new password.</div>}
                      <input type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={event => setNewPassword(event.target.value)} placeholder="New password (minimum 8 characters)" className={fieldClass} />
                      <button onClick={() => void changeAuthPassword()} disabled={saving !== null || newPassword.length < 8 || !reason.trim()} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-500 px-4 py-2.5 font-semibold text-white disabled:opacity-50">{saving === 'auth-password' ? <Loader2 className="animate-spin" size={17} /> : <ShieldCheck size={17} />}Change Auth password</button>
                    </section>
                    <section className="rounded-2xl border border-red-500/35 bg-red-500/[0.07] p-5 shadow-xl shadow-black/10">
                      <h3 className="font-semibold text-red-200">Delete customer permanently</h3>
                      <p className="mb-4 mt-1 text-xs text-red-200/60">Deletes the Supabase Auth identity and cascades cleanup across this customer's wallet, robot, orders, positions, deposits, staking, referrals, messages and profile.</p>
                      {profile.id === currentAdminId ? (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-200">Your current administrator account cannot delete itself.</div>
                      ) : (
                        <>
                          <input value={deleteConfirmation} onChange={event => setDeleteConfirmation(event.target.value)} placeholder={`Type ${profile.email} to confirm`} className={`${fieldClass} border-red-500/30 focus:border-red-400 focus:ring-red-500/20`} />
                          <button onClick={() => void deleteUserPermanently()} disabled={saving !== null || !reason.trim() || deleteConfirmation.trim().toLowerCase() !== profile.email.toLowerCase()} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 font-semibold text-white disabled:opacity-40">{saving === 'delete-user' ? <Loader2 className="animate-spin" size={17} /> : <Trash2 size={17} />}Delete user and all data</button>
                        </>
                      )}
                    </section>
                  </div>
                )}

                {tab === 'wallet' && (
                  <div className="space-y-5">
                    <section className={`${panelClass} p-5`}>
                      <h3 className="mb-4 font-semibold text-white">Primary balances</h3>
                      {balanceRateError && <p className="mb-3 text-sm text-amber-300">EUR rate unavailable. Refresh the client to edit EUR. USD and BTC remain available.</p>}
                      <div className="grid gap-4 md:grid-cols-3">
                        <label className="text-xs text-slate-400">EUR balance<input type="number" min="0" step="0.01" disabled={balanceRateError} value={balanceForm.usdt} onChange={event => setBalanceForm(current => ({ ...current, usdt: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>
                        <label className="text-xs text-slate-400">USD balance<input type="number" min="0" step="0.01" value={balanceForm.usd} onChange={event => setBalanceForm(current => ({ ...current, usd: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>
                        <label className="text-xs text-slate-400">BTC balance<input type="number" min="0" step="0.00000001" value={balanceForm.btc} onChange={event => setBalanceForm(current => ({ ...current, btc: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>
                      </div>
                      <button onClick={saveBalances} disabled={saving !== null || !reason.trim()} className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-purple-500 px-4 py-3 font-semibold text-white disabled:opacity-50">{saving === 'balances' ? <Loader2 className="animate-spin" size={18} /> : <Save size={18} />}Save wallet balances</button>
                      <p className="mt-3 text-xs text-slate-500">A single EUR or USD balance increase worth at least $250 automatically marks a linked affiliate lead as FTD. Reductions, BTC edits, and smaller individual increases do not qualify.</p>
                    </section>
                    <section className={`${panelClass} p-5`}>
                      <h3 className="mb-4 font-semibold text-white">Crypto assets</h3>
                      <div className="mb-4 grid gap-3 md:grid-cols-[1fr_1fr_auto]">
                        <input value={assetForm.symbol} onChange={event => setAssetForm(current => ({ ...current, symbol: event.target.value.toUpperCase() }))} placeholder="Asset, e.g. ETH" className={fieldClass} />
                        <input type="number" min="0" value={assetForm.balance} onChange={event => setAssetForm(current => ({ ...current, balance: event.target.value }))} placeholder="Balance" className={fieldClass} />
                        <button onClick={saveAsset} disabled={saving !== null || !assetForm.symbol.trim() || !reason.trim()} className="rounded-xl bg-indigo-500 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50">Set asset</button>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        {workspace.assets.filter(asset => !['USDT', 'BTC'].includes(asText(asset.asset_symbol))).map(asset => <button key={asText(asset.id)} onClick={() => setAssetForm({ symbol: asText(asset.asset_symbol), balance: asText(asset.balance) })} className="rounded-xl border border-slate-700 bg-slate-950/40 p-3 text-left hover:border-purple-500/50"><div className="text-xs text-slate-500">{asText(asset.asset_symbol)}</div><div className="mt-1 font-mono font-semibold text-white">{money(asset.balance, 8)}</div></button>)}
                      </div>
                    </section>
                    {workspace.bank_details?.id && managedSection('Bank details', 'client_bank_details', [workspace.bank_details], false)}
                    {managedSection('Wallet transactions', 'transactions', workspace.transactions)}
                  </div>
                )}

                {tab === 'swap' && (
                  <div className="space-y-5">
                    <section className={`${panelClass} p-5`}>
                      <h3 className="mb-1 font-semibold text-white">Asset balances</h3>
                      <p className="mb-4 text-xs text-slate-500">Select an asset, enter the exact balance, and save it to this customer.</p>
                      <div className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
                        <input value={assetForm.symbol} onChange={event => setAssetForm(current => ({ ...current, symbol: event.target.value.toUpperCase() }))} placeholder="Asset, e.g. ETH" className={fieldClass} />
                        <input type="number" min="0" value={assetForm.balance} onChange={event => setAssetForm(current => ({ ...current, balance: event.target.value }))} placeholder="Balance" className={fieldClass} />
                        <button onClick={saveAsset} disabled={saving !== null || !assetForm.symbol.trim() || !reason.trim()} className="rounded-xl bg-indigo-500 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50">Set asset</button>
                      </div>
                    </section>
                    {managedSection('All asset records', 'user_assets', workspace.assets)}
                    {managedSection('Spot / swap orders', 'spot_orders', workspace.spot_orders)}
                    {managedSection('Swap-related transactions', 'transactions', (workspace.transactions || []).filter(item => ['swap', 'trade', 'buy', 'sell'].some(term => asText(item.type).toLowerCase().includes(term))))}
                  </div>
                )}

                {tab === 'futures' && (
                  <div className="space-y-5">
                    <CRMOpenPositionForm key={`${selectedUserId}-futures`} clientId={selectedUserId!} clientName={`${profile.first_name || ''} ${profile.last_name || ''}`.trim() || profile.email} market="futures" auditReason={reason} onOpened={() => {
                      setMessage({ type: 'success', text: `Futures position opened for ${profile.email}.` });
                      void refreshAll();
                    }} />
                    {managedSection('Crypto futures positions', 'futures_positions', cryptoRows(workspace.futures_positions))}
                    {managedSection('Crypto futures orders', 'futures_orders', cryptoRows(workspace.futures_orders))}
                    {managedSection('Crypto futures history', 'futures_position_history', cryptoRows(workspace.futures_history))}
                    {managedSection('Crypto futures swap charges', 'position_swap_charges', cryptoRows(workspace.swap_charges))}
                  </div>
                )}

                {tab === 'cfd' && (
                  <div className="space-y-5">
                    <CRMOpenPositionForm key={`${selectedUserId}-cfd`} clientId={selectedUserId!} clientName={`${profile.first_name || ''} ${profile.last_name || ''}`.trim() || profile.email} market="cfd" auditReason={reason} onOpened={() => {
                      setMessage({ type: 'success', text: `CFD position opened for ${profile.email}.` });
                      void refreshAll();
                    }} />
                    {managedSection('CFD positions', 'futures_positions', cfdRows(workspace.futures_positions))}
                    {managedSection('CFD orders', 'futures_orders', cfdRows(workspace.futures_orders))}
                    {managedSection('CFD position history', 'futures_position_history', cfdRows(workspace.futures_history))}
                    {managedSection('CFD overnight swap charges', 'position_swap_charges', cfdRows(workspace.swap_charges))}
                  </div>
                )}

                {tab === 'robot' && (
                  <div className="space-y-5">
                    <section className={`${panelClass} p-5`}>
                      <div className="mb-4 flex items-center justify-between"><h3 className="font-semibold text-white">Robot configuration</h3><label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={Boolean(robotForm.is_active)} onChange={event => setRobotForm(current => ({ ...current, is_active: event.target.checked }))} />Active</label></div>
                      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                        <label className="text-xs text-slate-400">CRM daily profit %<input type="number" min="0" step="0.01" value={String(robotForm.custom_daily_profit_percentage ?? '')} placeholder="Blank = tier rate" onChange={event => setRobotForm(current => ({ ...current, custom_daily_profit_percentage: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>
                        <label className="text-xs text-slate-400">Allocated EUR<input type="number" min="0" step="0.01" value={String(robotForm.allocated_balance)} onChange={event => setRobotForm(current => ({ ...current, allocated_balance: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>
                        <label className="text-xs text-slate-400">Today's profit (EUR)<input type="number" min="0" step="0.01" value={String(robotForm.todays_profit)} onChange={event => setRobotForm(current => ({ ...current, todays_profit: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>
                        <label className="text-xs text-slate-400">Strategy<AppSelect value={String(robotForm.strategy)} onChange={event => setRobotForm(current => ({ ...current, strategy: event.target.value }))} className={`${fieldClass} mt-1.5`}><option value="triangular">Triangular</option><option value="spatial">Spatial</option><option value="statistical">Statistical</option><option value="latency">Latency</option></AppSelect></label>
                        <label className="text-xs text-slate-400">Minimum profit threshold %<input type="number" min="0" step="0.01" value={String(robotForm.min_profit_threshold)} onChange={event => setRobotForm(current => ({ ...current, min_profit_threshold: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>
                        <label className="text-xs text-slate-400">Maximum trade amount (EUR)<input type="number" min="0" step="1" value={String(robotForm.max_trade_amount)} onChange={event => setRobotForm(current => ({ ...current, max_trade_amount: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>
                      </div>
                      <button onClick={saveRobot} disabled={saving !== null} className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-purple-500 to-indigo-600 px-4 py-3 font-semibold text-white disabled:opacity-50">{saving === 'robot' ? <Loader2 className="animate-spin" size={18} /> : <Save size={18} />}Save robot settings</button>
                    </section>
                    <section className={`${panelClass} p-5`}>
                      <h3 className="font-semibold text-white">Manual profit credit</h3><p className="mb-4 mt-1 text-xs text-slate-400">Adds an exact profit amount immediately. It counts as today's automated credit and is logged.</p>
                      <div className="grid gap-3 md:grid-cols-[1fr_auto]"><input type="number" min="0" step="0.01" value={manualProfit} onChange={event => setManualProfit(event.target.value)} placeholder="Profit amount in EUR" className={fieldClass} /><button onClick={creditProfit} disabled={saving !== null || Number(manualProfit) <= 0 || !reason.trim()} className="rounded-xl bg-emerald-600 px-6 py-2.5 font-semibold text-white disabled:opacity-50">Credit profit</button></div>
                    </section>
                    {managedSection('Robot profit history', 'transactions', workspace.transactions.filter(item => item.type === 'robot_profit'))}
                    {managedSection('Robot trading logs', 'trading_logs', workspace.trading_logs)}
                  </div>
                )}

                {tab === 'staking' && <div className="space-y-5">{managedSection('Staking positions and earnings', 'user_stakes', workspace.stakes)}</div>}

                {tab === 'wheel' && (
                  <div className="space-y-5">
                    <section className={`${panelClass} p-5`}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <h3 className="flex items-center gap-2 font-semibold text-white"><Gift size={18} className="text-violet-300" />Grant a valid wheel spin</h3>
                          <p className="mt-1 max-w-3xl text-xs text-slate-400">Choose the exact result. The bonus base and currency are taken automatically from this client's latest unused completed deposit.</p>
                        </div>
                        <div className="rounded-lg border border-violet-400/20 bg-violet-500/10 px-3 py-2 text-xs text-violet-200">
                          {(workspace.wheel_spin_grants || []).filter(item => item.status === 'available').length} available
                        </div>
                      </div>
                      <div className="mt-5 grid gap-3 md:grid-cols-[minmax(240px,1fr)_180px_auto]">
                        <div className="rounded-xl border border-slate-700 bg-slate-950/40 px-4 py-2.5">
                          <div className="text-xs text-slate-500">Automatic bonus base: latest eligible deposit</div>
                          <div className="mt-1 font-mono text-sm font-semibold text-white">
                            {latestCompletedWheelDeposit
                              ? (asText(latestCompletedWheelDeposit.currency).toUpperCase() === 'EUR'
                                ? formatEur(asNumber(latestCompletedWheelDeposit.amount))
                                : formatUsd(latestCompletedWheelDeposit.amount))
                              : 'No unused completed EUR or USD deposit'}
                          </div>
                        </div>
                        <label className="text-xs text-slate-400">Wheel result<AppSelect value={wheelGrantPercentage} onChange={event => setWheelGrantPercentage(event.target.value)} className={`${fieldClass} mt-1.5`}><option value="0">No win</option><option value="5">5%</option><option value="10">10%</option><option value="20">20%</option><option value="50">50%</option><option value="70">70%</option><option value="80">80%</option><option value="100">100%</option></AppSelect></label>
                        <button type="button" onClick={grantWheelSpin} disabled={saving !== null || !selectedUserId || !latestCompletedWheelDeposit || !reason.trim()} className="mt-5 inline-flex items-center justify-center gap-2 rounded-xl bg-violet-600 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-600/15 hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-40">{saving === 'wheel-grant' ? <Loader2 size={17} className="animate-spin" /> : <Gift size={17} />}Grant spin</button>
                      </div>
                      <p className="mt-3 text-xs text-slate-500">Example: if the latest deposit is €1,000 and you select 20%, the wheel lands on 20% and credits €200 when the client spins.</p>
                    </section>
                    <RecordSection title="Available CRM wheel spins" rows={(workspace.wheel_spin_grants || []).filter(item => item.status === 'available')} emptyText="No unused CRM wheel spins" onDelete={revokeWheelSpin} />
                    <RecordSection title="CRM wheel spin history" rows={(workspace.wheel_spin_grants || []).filter(item => item.status !== 'available')} emptyText="No claimed or revoked CRM wheel spins" />
                    {managedSection('Wheel bonus transactions', 'transactions', (workspace.transactions || []).filter(item => Boolean(item.wheel_spun) || asText(item.type).includes('wheel')))}
                    {managedSection('Giveaway tickets', 'giveaway_tickets', workspace.giveaway_tickets)}
                    {managedSection('Giveaway entries', 'giveaway_entries', workspace.giveaway_entries)}
                    {managedSection('Giveaway winnings', 'giveaway_winners', workspace.giveaway_winners)}
                  </div>
                )}

                {tab === 'deposits' && (
                  <div className="space-y-5">
                    <CRMFundingPanel allowSharedInstructions={isAdmin} key={selectedUserId} userId={selectedUserId!} auditReason={reason} onReviewed={() => {
                      void supabase.rpc('admin_get_user_workspace', { p_target_user_id: selectedUserId }).then(({ data, error }) => {
                        if (!error && data) setWorkspace(current => current?.profile.id === data.profile?.id ? { ...current, ...data } : current);
                      });
                    }} />
                    <section className={`${panelClass} p-5`}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div><h3 className="flex items-center gap-2 font-semibold text-white"><CreditCard size={18} className="text-emerald-300" />Add wallet deposit</h3><p className="mt-1 text-xs text-slate-400">Credit this client immediately and create a completed, audited deposit transaction.</p></div>
                        <div className="flex gap-4 text-right text-xs text-slate-400"><div>EUR balance<div className="mt-1 font-mono text-sm font-semibold text-white">{formatBaseAsEur(asNumber(workspace.balance.usdt_balance))}</div></div><div>USD balance<div className="mt-1 font-mono text-sm font-semibold text-white">{formatUsd(workspace.balance.usd_balance)}</div></div></div>
                      </div>
                      <div className="mt-5 grid gap-3 md:grid-cols-[160px_minmax(180px,0.65fr)_1fr_auto]">
                        <label className="text-xs text-slate-400">Currency<AppSelect value={depositForm.currency} onChange={event => setDepositForm(current => ({ ...current, currency: event.target.value }))} className={`${fieldClass} mt-1.5`}><option value="EUR">EUR</option><option value="USD">USD</option></AppSelect></label>
                        <label className="text-xs text-slate-400">Amount<input type="number" min="0.01" step="0.01" inputMode="decimal" value={depositForm.amount} onChange={event => setDepositForm(current => ({ ...current, amount: event.target.value }))} placeholder="0.00" className={`${fieldClass} mt-1.5 font-mono`} /></label>
                        <label className="text-xs text-slate-400">Payment reference <span className="text-slate-600">(optional)</span><input maxLength={120} value={depositForm.reference} onChange={event => setDepositForm(current => ({ ...current, reference: event.target.value }))} placeholder="Bank transfer or internal reference" className={`${fieldClass} mt-1.5`} /></label>
                        <button type="button" onClick={addDeposit} disabled={saving !== null || !selectedUserId || Number(depositForm.amount) <= 0 || !reason.trim()} className="mt-5 inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-emerald-600/15 hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40">{saving === 'deposit' ? <Loader2 size={17} className="animate-spin" /> : <CheckCircle2 size={17} />}Add deposit</button>
                      </div>
                      <p className="mt-3 text-xs text-slate-500">EUR deposits use the current EUR/USD settlement rate. The audit reason entered above is saved with this action.</p>
                    </section>
                    {managedSection('Wallet deposit history', 'transactions', (workspace.transactions || []).filter(item => ['deposit', 'nowpayments_deposit'].includes(asText(item.type))))}
                    {managedSection('Deposit addresses', 'crypto_deposit_addresses', workspace.deposit_addresses)}
                    {managedSection('On-chain deposits', 'crypto_deposits', workspace.deposits)}
                    {managedSection('Crypto payment requests', 'crypto_payment_requests', workspace.payment_requests)}
                    {managedSection('Card / sandbox payments', 'sandbox_payment_transactions', workspace.sandbox_payments)}
                  </div>
                )}

                {tab === 'referrals' && (
                  <div className="space-y-5">
                    <section className={`${panelClass} p-5`}><h3 className="font-semibold text-white">Referral account controls</h3><div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[['referral_code', 'Referral code'], ['referred_by', 'Referrer user UUID'], ['referral_count', 'Referral count'], ['total_referral_earnings', 'Total referral earnings'], ['referral_commission_rate', 'Commission rate (0.01 = 1%)']].map(([key, label]) => <label key={key} className="text-xs text-slate-400">{label}<input value={String(profileForm[key] || '')} onChange={event => setProfileForm(current => ({ ...current, [key]: event.target.value }))} className={`${fieldClass} mt-1.5`} /></label>)}</div><button onClick={saveProfile} disabled={saving !== null || !reason.trim()} className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-purple-500 px-4 py-3 font-semibold text-white disabled:opacity-50">{saving === 'profile' ? <Loader2 className="animate-spin" size={18} /> : <Save size={18} />}Save referral controls</button></section>
                    {managedSection('Referral earnings', 'referral_earnings', workspace.referral_earnings)}
                  </div>
                )}

                {tab === 'support' && (
                  <div className="space-y-5">
                    <section className={`${panelClass} p-5`}>
                      <h3 className="font-semibold text-white">Reply to customer support</h3>
                      <div className="mt-4 grid gap-3 md:grid-cols-[minmax(220px,0.45fr)_1fr_auto]">
                        <AppSelect value={supportConversationId} onChange={event => setSupportConversationId(event.target.value)} className={fieldClass}><option value="">Select conversation</option>{(workspace.conversations || []).map(item => <option key={asText(item.id)} value={asText(item.id)}>{asText(item.subject) || asText(item.id)}</option>)}</AppSelect>
                        <input value={supportReply} onChange={event => setSupportReply(event.target.value)} placeholder="Write the administrator reply..." className={fieldClass} />
                        <button onClick={sendSupportReply} disabled={saving !== null || !supportConversationId || !supportReply.trim()} className="rounded-xl bg-purple-500 px-5 py-2.5 font-semibold text-white disabled:opacity-50">Send reply</button>
                      </div>
                    </section>
                    {managedSection('Support conversations', 'conversations', workspace.conversations)}
                    <RecordSection title="Conversation messages" rows={(workspace.support_messages || []).filter(item => !supportConversationId || asText(item.conversation_id) === supportConversationId)} />
                    <div className="grid gap-5 xl:grid-cols-2">
                      <section className={`${panelClass} p-5`}><h3 className="font-semibold text-white">Internal CRM note</h3><p className="mb-3 mt-1 text-xs text-slate-500">Visible to administrators only.</p><textarea rows={5} value={note} onChange={event => setNote(event.target.value)} className={fieldClass} placeholder="Add an internal note..." /><button onClick={addNote} disabled={saving !== null || !note.trim()} className="mt-3 w-full rounded-xl bg-slate-700 px-4 py-2.5 font-semibold text-white disabled:opacity-50">Add note</button></section>
                      <RecordSection title="Internal notes" rows={workspace.notes || []} />
                    </div>
                  </div>
                )}

                {tab === 'notifications' && (
                  <div className="space-y-5">
                    <section className={`${panelClass} p-5`}><h3 className="font-semibold text-white">Send user notification</h3><p className="mb-3 mt-1 text-xs text-slate-500">Appears in the customer's notification feed.</p><textarea rows={4} value={notification} onChange={event => setNotification(event.target.value)} className={fieldClass} placeholder="Write a customer-facing message..." /><button onClick={sendNotification} disabled={saving !== null || !notification.trim()} className="mt-3 w-full rounded-xl bg-purple-500 px-4 py-2.5 font-semibold text-white disabled:opacity-50">Send notification</button></section>
                    {managedSection('Customer notifications', 'notifications', workspace.notifications)}
                  </div>
                )}

                {tab === 'audit' && (
                  <div className="space-y-5">
                    <RecordSection title="Administrator action audit" rows={workspace.audit_logs || []} />
                    <RecordSection title="All platform trading logs" rows={workspace.trading_logs || []} />
                  </div>
                )}
              </>
            )}
          </main>
        </div>
      </div>
      {editingRecord && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4" onMouseDown={event => { if (event.target === event.currentTarget) setEditingRecord(null); }}>
          <div role="dialog" aria-modal="true" aria-label={`Edit ${editingRecord.title}`} className={`${panelClass} max-h-[90vh] w-full max-w-4xl overflow-hidden`}>
            <div className="flex items-center justify-between border-b border-slate-700 px-5 py-4">
              <div><h2 className="font-semibold text-white">Edit {editingRecord.title}</h2><p className="mt-1 text-xs text-slate-500">Record {asText(editingRecord.row.id)}</p></div>
              <button onClick={() => setEditingRecord(null)} className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white"><XCircle size={20} /></button>
            </div>
            <div className="max-h-[calc(90vh-145px)] overflow-y-auto p-5">
              {editingRecord.table === 'transactions' && <p className="mb-4 rounded-xl border border-purple-500/25 bg-purple-500/10 p-3 text-xs leading-5 text-slate-300">Change the status below and save. Wallet deposits and withdrawals reconcile the balance automatically. Posted amounts and ledger details are shown for reference; use wallet balance controls for financial corrections.</p>}
              {loadingRecordOptions && <p className="mb-4 text-xs text-slate-400">Loading available choices...</p>}
              {recordOptionsError && <p role="alert" className="mb-4 text-xs text-red-300">Could not load available choices: {recordOptionsError}. Close and reopen this editor to retry.</p>}
              {message?.type === 'error' && <p role="alert" className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">{message.text}</p>}
              {tradeEditorOverview && (
                <div className={`mb-5 rounded-xl border p-4 ${tradeEditorOverview.positive ? 'border-emerald-500/30 bg-emerald-500/10' : 'border-blue-500/30 bg-blue-500/10'}`}>
                  <div className="flex items-start gap-3">
                    <Info className={tradeEditorOverview.positive ? 'mt-0.5 shrink-0 text-emerald-300' : 'mt-0.5 shrink-0 text-blue-300'} size={18} />
                    <div>
                      <h3 className="text-sm font-semibold text-white">{tradeEditorOverview.heading}</h3>
                      <p className="mt-1 text-xs leading-5 text-slate-300">{tradeEditorOverview.body}</p>
                    </div>
                  </div>
                </div>
              )}
              <div className="grid gap-4 md:grid-cols-2">
                {Object.entries(recordForm).map(([key, value]) => {
                  const original = editingRecord.row[key];
                  const readOnly = isCrmRecordFieldReadOnly(editingRecord.table, key, editingRecord.row);
                  const options = recordOptions[key];
                  const isLong = (typeof original === 'object' && original !== null) || String(value).length > 100;
                  const fieldHelp = isTradeRecordEditor
                    ? getTradeRecordFieldHelp(key, editingRecord.title)
                    : '';
                  return (
                    <label key={key} className={`text-xs text-slate-400 ${isLong ? 'md:col-span-2' : ''}`}>
                      <span className="font-medium text-slate-300">{recordColumnLabel(key)}</span>
                      {options?.length && !readOnly ? (
                        <AppSelect aria-label={recordColumnLabel(key)} value={String(value)} disabled={saving !== null} onChange={event => setRecordForm(current => ({ ...current, [key]: event.target.value }))} className={`${fieldClass} mt-1.5`}>
                          {!options.includes(String(value)) && <option value={String(value)} disabled>{String(value) || 'Select a value'}</option>}
                          {options.map(option => <option key={option} value={option}>{option.replace(/_/g, ' ')}</option>)}
                        </AppSelect>
                      ) : typeof original === 'boolean' ? (
                        <span className="mt-1.5 flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-700 bg-slate-950/60 px-3 text-sm text-white"><input aria-label={recordColumnLabel(key)} type="checkbox" disabled={readOnly || saving !== null} checked={value as boolean} onChange={event => setRecordForm(current => ({ ...current, [key]: event.target.checked }))} />{value ? 'Enabled' : 'Disabled'}</span>
                      ) : isLong ? (
                        <textarea aria-label={recordColumnLabel(key)} readOnly={readOnly} disabled={saving !== null} rows={typeof original === 'object' ? 7 : 3} value={String(value)} onChange={event => setRecordForm(current => ({ ...current, [key]: event.target.value }))} className={`${fieldClass} mt-1.5 font-mono ${readOnly ? 'opacity-60' : ''}`} />
                      ) : (
                        <input aria-label={recordColumnLabel(key)} readOnly={readOnly} disabled={saving !== null} type={typeof original === 'number' ? 'number' : 'text'} step="any" value={String(value)} onChange={event => setRecordForm(current => ({ ...current, [key]: event.target.value }))} className={`${fieldClass} mt-1.5 ${readOnly ? 'opacity-60' : ''}`} />
                      )}
                      {readOnly && <span className="mt-1 block text-[11px] text-slate-500">Managed automatically</span>}
                      {fieldHelp && <span className="mt-1.5 block text-[11px] leading-4 text-slate-500">{fieldHelp}</span>}
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end gap-3 border-t border-slate-700 px-5 py-4">
              <button onClick={() => setEditingRecord(null)} className="rounded-xl border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-300">Cancel</button>
              <button onClick={saveModuleRecord} disabled={saving !== null || loadingRecordOptions || Boolean(recordOptionsError) || !reason.trim()} className="flex items-center gap-2 rounded-xl bg-purple-500 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{saving === 'record' ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}Save audited changes</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminCRMPage;
