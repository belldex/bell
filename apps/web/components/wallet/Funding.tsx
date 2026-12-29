'use client';

import dynamic from 'next/dynamic';
import Image from 'next/image';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { canFund, checkFundingRegion, eligibilityLifetime, type FundingConsent, type FundingRegion } from '@/lib/funding-eligibility';
import { ArrowRight, Info, Wallet, X } from 'lucide-react';
import type { Address } from 'viem';
import type { EvmWalletProvider } from '@/lib/wallet-options';
import { useWallet, shortAddress } from '@/lib/wallet';

const FundingForm = dynamic(() => import('./SpiceFunding'), {
  ssr: false, loading: () => <p role="status">Loading Spice Flow…</p>,
});

const FundingContext = createContext<{ open: (amount?: string) => void; revision: number } | null>(null);
export const useFunding = () => useContext(FundingContext);

function useFundingRegion() {
  const [result, setResult] = useState<{ region: FundingRegion | 'checking'; checkedAt: number }>({
    region: 'checking', checkedAt: 0,
  });
  const expire = useCallback(() => setResult({ region: 'unknown', checkedAt: 0 }), []);
  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    void checkFundingRegion().then(result => {
      if (!current) return;
      setResult({ region: result, checkedAt: Date.now() });
      timer = window.setTimeout(expire, eligibilityLifetime);
    });
    return () => { current = false; window.clearTimeout(timer); };
  }, [expire]);
  return { ...result, expire };
}

// Chains the card shows by logo. The rest of the supported list is counted beside them.
const shownChains = ['base', 'arbitrum', 'ethereum', 'bnb', 'polygon'];
const moreChains = 3; // Monad, Citrea and Elysium

// Both surfaces keep a way to check an existing action even if new funding is unavailable.
export function FundingButton({ className, amount = '', disabled, onOpen }: {
  className: string; amount?: string; disabled?: boolean; onOpen?: () => void;
}) {
  const funding = useFunding();
  const { region } = useFundingRegion();
  if (!funding) return null;
  const open = () => { onOpen?.(); funding.open(amount); };
  if (region !== 'available') {
    return <button type="button" disabled={disabled} onClick={open}
      className={`${className} block min-h-9 text-left text-sm font-semibold text-ink underline decoration-ion underline-offset-4 disabled:opacity-50`}>
      USDG funding status
    </button>;
  }
  const chip = 'h-5 w-5 rounded-full border border-bg-1 bg-bg-0';
  return <button type="button" disabled={disabled} onClick={open}
    className={`${className} group block border border-line-strong bg-bg-1 p-3 text-left transition-colors hover:border-ion disabled:cursor-not-allowed disabled:opacity-50`}>
    <span className="flex items-center gap-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line-strong bg-bg-0">
        <Image src="/assets/brands/spicenet-mark.svg" alt="" width={20} height={20} unoptimized />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-ink">Add {amount ? amount + ' ' : ''}USDG with Spice Flow</span>
        <span className="block text-xs text-muted">Pay from another chain</span>
      </span>
      <ArrowRight size={16} className="shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink" aria-hidden />
    </span>
    <span className="mt-2.5 flex items-center justify-between gap-2 border-t border-line pt-2.5 font-mono text-[10px] uppercase text-muted">
      <span className="flex items-center" aria-hidden>
        <span className="flex -space-x-1">
          {shownChains.map(name => <Image key={name} src={`/assets/chains/${name}.png`} alt="" width={20} height={20} className={chip} unoptimized />)}
        </span>
        <span className="ml-2">+{moreChains}</span>
      </span>
      <span className="flex items-center gap-1.5" aria-hidden>
        <ArrowRight size={11} />
        <Image src="/assets/tokens/usdg.png" alt="" width={20} height={20} className="rounded-full" unoptimized />
        <span className="text-ink">USDG</span>
      </span>
    </span>
  </button>;
}

type Request = { wallet: Address; provider: EvmWalletProvider; amount: string };

const spicenetWordmark = <Image src="/assets/brands/powered-by-spicenet.svg" alt="Powered by SpiceNet" width={108} height={22} unoptimized />;

// Where the money goes, in one line: the user pays elsewhere and the USDG lands in the wallet they trade with.
function FundingRoute({ wallet }: { wallet: Address }) {
  const stop = 'flex min-w-0 flex-col items-center gap-1.5 text-center';
  const mark = 'flex h-10 w-10 items-center justify-center rounded-full border border-line-strong bg-bg-1 text-ink';
  const title = 'text-xs font-semibold text-ink';
  const note = 'font-mono text-[10px] uppercase text-muted';
  return <ol aria-label="Funding route" className="grid grid-cols-[1fr_auto_1fr_auto_1fr] items-start gap-1 border border-line bg-bg-0 px-2 py-4">
    <li className={stop}><span className={mark}><Wallet size={17} aria-hidden /></span>
      <span className={title}>You pay</span><span className={note}>Another chain</span></li>
    <ArrowRight size={14} className="mt-3 text-muted" aria-hidden />
    <li className={stop}><span className={mark}><Image src="/assets/brands/spicenet-mark.svg" alt="" width={22} height={22} unoptimized /></span>
      <span className={title}>Spicenet</span><span className={note}>Routes it</span></li>
    <ArrowRight size={14} className="mt-3 text-muted" aria-hidden />
    <li className={stop}><span className={mark}><Image src="/assets/tokens/usdg.png" alt="" width={24} height={24} className="rounded-full" unoptimized /></span>
      <span className={title}>USDG</span><span className={note}>{shortAddress(wallet)}</span></li>
  </ol>;
}

function FundingAccess({ request, active, onBusy, onDelivery, onClose }: {
  request: Request; active: boolean; onBusy: (busy: boolean) => void; onDelivery: () => void; onClose: () => void;
}) {
  // Recheck on open. A menu result is never a grant to create a transfer.
  const { region, checkedAt, expire } = useFundingRegion();
  const [confirmed, setConfirmed] = useState(false);
  const [access, setAccess] = useState<FundingConsent | 'status' | null>(null);
  const revoke = useCallback(() => setAccess('status'), []);
  useLayoutEffect(() => {
    if (!active || region !== 'available') {
      setConfirmed(false);
      setAccess(previous => previous && 'status');
    }
  }, [active, region]);

  if (!access) return <>
    <p className="text-xs">BELL’s stock-token products are not offered to U.S. persons.</p>
    {region === 'available' ? <>
      <label className="flex cursor-pointer items-start gap-3 border border-line p-3 text-ink has-[:checked]:border-ion">
        <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-ion)]" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
        I confirm I am not a U.S. person and can use these products in my jurisdiction.
      </label>
      <button type="button" className="min-h-11 w-full bg-ion font-mono text-xs font-bold uppercase text-white disabled:cursor-not-allowed disabled:opacity-50"
        disabled={!confirmed || !active} onClick={() => {
          if (!confirmed || !active) return;
          const consent: FundingConsent = { wallet: request.wallet, checkedAt, eligibility_confirmed: true };
          if (canFund(consent, request.wallet)) setAccess(consent);
          else expire();
        }}>Continue to funding</button>
    </> : <p role="status">{region === 'checking' ? 'Checking your region…' : region === 'restricted'
      ? 'New funding is unavailable in the United States.'
      : 'We could not verify your region. Close and reopen to try again.'}</p>}
    <button type="button" className="mx-auto block min-h-10 text-xs underline underline-offset-4 hover:text-ink" onClick={revoke}>Check previous funding</button>
  </>;

  const consent = active && region === 'available' && access !== 'status' ? access : null;
  return <FundingForm account={request.wallet} provider={request.provider} initialAmount={consent ? request.amount : ''}
    consent={consent} onRevoke={revoke} onBusy={onBusy} onDelivery={onDelivery} onClose={onClose} />;
}

export function FundingProvider({ children }: { children: ReactNode }) {
  const { account, provider, status } = useWallet();
  const [request, setRequest] = useState<Request | null>(null);
  const [revision, setRevision] = useState(0);
  const [retain, setRetain] = useState(false);
  const [hidden, setHidden] = useState(false);
  // Keep the SDK controller alive for pending, unknown or unverified submissions.
  // Opening funding again must return to that original action.
  const close = () => {
    if (retain) setHidden(true);
    else setRequest(null);
  };
  const active = request && account?.toLowerCase() === request.wallet.toLowerCase() &&
    request.provider === provider && status === 'connected';
  return <FundingContext.Provider value={{ revision, open: (amount = '') => {
    if (status === 'connected' && account && provider && !request) setRequest({ wallet: account, provider, amount });
    setHidden(false);
  } }}>
    <div className="contents" inert={!!request && !hidden}>{children}</div>
    {request && hidden && <button type="button" className="fixed right-4 bottom-5 z-50 border border-line bg-bg-1 p-3 text-sm text-ink shadow-lg"
      onClick={() => setHidden(false)}>View USDG funding</button>}
    {request && <div className="app-modal-backdrop" style={{ display: hidden ? 'none' : undefined }} onKeyDown={event => { if (event.key === 'Escape') close(); }}>
      <section className="app-create-modal" style={{ width: 'min(460px,100%)', maxHeight: 'calc(100dvh - 32px)' }}
        role="dialog" aria-modal="true" aria-labelledby="fund-title">
        <div className="app-create-modal__header">
          <div><p className="app-create-modal__eyebrow">Spice Flow · Robinhood Chain</p>
            <h2 id="fund-title" className="app-create-modal__title">USDG funding</h2>
            <div className="mt-2">{spicenetWordmark}</div></div>
          <button autoFocus type="button" className="app-create-modal__close" aria-label="Close funding"
            onClick={close}><X size={18}/></button>
        </div>
        <div className="app-create-modal__body space-y-4 text-sm text-muted" data-lenis-prevent>
          <FundingRoute wallet={request.wallet} />
          <p className="flex items-start gap-2 text-xs text-ink"><Info size={14} className="mt-0.5 shrink-0 text-muted" aria-hidden />
            Funding is provided by Spicenet. Funds in transit are held in Spicenet escrow.</p>
          <div hidden={!active} className="space-y-4">
            <FundingAccess request={request} active={!!active}
              onBusy={setRetain} onDelivery={() => setRevision(v => v + 1)} onClose={close} />
          </div>
          {!active && <p role="alert">Reconnect {shortAddress(request.wallet)} to check the original funding status before trying again.</p>}
        </div>
      </section>
    </div>}
  </FundingContext.Provider>;
}
