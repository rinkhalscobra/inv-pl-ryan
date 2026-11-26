import { useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { supabase } from '../lib/supabaseClient';
import { fundingRequestKey, MINIMUM_FIAT_WITHDRAWAL, MAXIMUM_FIAT_WITHDRAWAL, type DepositCurrency, type FundingRequest } from '../lib/funding';
import AppSelect from './AppSelect';

interface Props {
  userId: string;
  request: FundingRequest | null;
  auditReason: string;
  onClose: () => void;
  onSaved: () => void;
}

const fieldClass = 'mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-purple-400 focus:outline-none';

export default function CRMWithdrawalEditor({ userId, request, auditReason, onClose, onSaved }: Props) {
  const details = request?.withdrawal_details;
  const initial = (key: string) => String(details?.[key] || '');
  const [currency, setCurrency] = useState<DepositCurrency>(request?.currency || 'EUR');
  const [amount, setAmount] = useState(request ? String(Math.abs(request.amount)) : '');
  const [bank, setBank] = useState(initial('bank_name'));
  const [account, setAccount] = useState(initial('account_number'));
  const [bankCode, setBankCode] = useState(initial('iban') || initial('routing_number'));
  const [beneficiary, setBeneficiary] = useState(initial('beneficiary_name'));
  const [address, setAddress] = useState(initial('recipient_address'));
  const [network, setNetwork] = useState(initial('network').toUpperCase() || 'BTC');
  const [reason, setReason] = useState(auditReason);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const retry = useRef<{ signature: string; id: string } | null>(null);
  const isBtc = currency === 'BTC';

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting.current) return;
    setError(null);
    const value = Number(amount);
    const pattern = isBtc ? /^\d+(\.\d{1,8})?$/ : /^\d+(\.\d{1,2})?$/;
    if (!pattern.test(amount) || !Number.isFinite(value) || value < (isBtc ? 0.001 : MINIMUM_FIAT_WITHDRAWAL)
      || (!isBtc && value > MAXIMUM_FIAT_WITHDRAWAL)) {
      setError(isBtc ? 'Enter at least 0.001 BTC with up to eight decimal places.' : 'Enter an amount from 10 to 1,000,000 with up to two decimal places.');
      return;
    }
    const payoutDetails = isBtc ? { recipient_address: address.trim(), network }
      : { bank_name: bank.trim(), account_number: account.trim() || bankCode.replace(/\s+/g, ''), routing_number: bankCode.trim(), beneficiary_name: beneficiary.trim() };
    const parameters = {
      p_target_user_id: userId, p_transaction_id: request?.id || null, p_currency: currency, p_amount: value,
      p_details: payoutDetails, p_reason: reason.trim(),
      p_expected: request ? { amount: request.amount, currency: request.currency, withdrawal_details: request.withdrawal_details ?? null } : null,
    };
    retry.current = fundingRequestKey(retry.current, parameters);
    submitting.current = true; setBusy(true);
    try {
      const { error: rpcError } = await supabase.rpc('admin_save_client_withdrawal', { ...parameters, p_request_id: retry.current.id });
      if (rpcError) throw rpcError;
      onSaved();
    } catch (problem) {
      setError(problem && typeof problem === 'object' && 'message' in problem ? String(problem.message) : 'Unable to save the withdrawal.');
    } finally { submitting.current = false; setBusy(false); }
  };

  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
    <section role="dialog" aria-modal="true" aria-labelledby="withdrawal-editor-title" className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
      <div className="flex items-center justify-between gap-3"><h3 id="withdrawal-editor-title" className="text-lg font-semibold text-white">{request ? 'Edit withdrawal' : 'Add withdrawal'}</h3><button type="button" onClick={onClose} disabled={busy} aria-label="Close withdrawal editor" className="text-slate-400 hover:text-white disabled:opacity-40"><X size={20} /></button></div>
      <p className="mt-2 text-sm text-slate-400">{request ? 'Saving adjusts the reserved funds by the change in amount. The request stays pending review.' : 'Creates a pending withdrawal for this client and reserves funds from their wallet.'}</p>
      <p className="mt-2 break-all font-mono text-xs text-slate-500">Client: {userId}</p>
      <form onSubmit={event => void save(event)} className="mt-5 space-y-4">
        <fieldset disabled={busy} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <label className="text-xs text-slate-400">Currency<AppSelect aria-label="Withdrawal currency" value={currency} disabled={busy || Boolean(request)} onChange={event => setCurrency(event.target.value as DepositCurrency)} className={fieldClass}><option value="EUR">EUR</option><option value="USD">USD</option><option value="BTC">BTC</option></AppSelect></label>
            <label className="text-xs text-slate-400">Amount<input autoFocus required inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder={isBtc ? '0.00100000' : '10.00'} className={fieldClass} /></label>
          </div>
          {isBtc ? <>
            <label className="block text-xs text-slate-400">Recipient address or invoice<input required value={address} maxLength={4000} onChange={event => setAddress(event.target.value)} className={fieldClass} /></label>
            <label className="block text-xs text-slate-400">Network<AppSelect aria-label="Withdrawal network" value={network} disabled={busy} onChange={event => setNetwork(event.target.value)} className={fieldClass}><option value="BTC">Bitcoin</option><option value="LIGHTNING">Lightning</option></AppSelect></label>
            <p className="text-xs text-slate-400">Minimum: 0.001 BTC. Network fee: 0.0005 BTC, deducted from the payout.</p>
          </> : <>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-xs text-slate-400">Bank name<input required maxLength={200} value={bank} onChange={event => setBank(event.target.value)} className={fieldClass} /></label>
              <label className="text-xs text-slate-400">Beneficiary name<input required maxLength={200} value={beneficiary} onChange={event => setBeneficiary(event.target.value)} className={fieldClass} /></label>
              <label className="text-xs text-slate-400">Account number{currency === 'EUR' ? ' (optional with IBAN)' : ''}<input required={currency === 'USD'} maxLength={120} value={account} onChange={event => setAccount(event.target.value)} className={fieldClass} /></label>
              <label className="text-xs text-slate-400">{currency === 'EUR' ? 'IBAN' : 'IBAN, routing number or SWIFT/BIC'}<input required maxLength={120} value={bankCode} onChange={event => setBankCode(event.target.value)} className={fieldClass} /></label>
            </div>
            <p className="text-xs text-slate-400">Minimum: {currency} {MINIMUM_FIAT_WITHDRAWAL}. Bank withdrawal fee: 0.</p>
          </>}
          <label className="block text-xs text-slate-400">Audit reason<textarea required minLength={3} maxLength={4000} rows={2} value={reason} onChange={event => setReason(event.target.value)} className={fieldClass} /></label>
        </fieldset>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <div className="flex gap-3"><button type="button" disabled={busy} onClick={onClose} className="flex-1 rounded-xl border border-slate-600 py-2.5 text-sm text-white disabled:opacity-40">Cancel</button><button type="submit" disabled={busy || reason.trim().length < 3} className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-purple-600 py-2.5 text-sm font-semibold text-white hover:bg-purple-500 disabled:opacity-40">{busy && <Loader2 size={16} className="animate-spin" />}{request ? 'Save changes' : 'Create withdrawal'}</button></div>
      </form>
    </section>
  </div>;
}
