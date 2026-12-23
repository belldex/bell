'use client';

import dynamic from 'next/dynamic';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { Address } from 'viem';
import type { EvmWalletProvider } from '@/lib/wallet-options';
import { useWallet, shortAddress } from '@/lib/wallet';

const FundingForm = dynamic(() => import('./SpiceFunding'), {
  ssr: false, loading: () => <p role="status">Loading Spice Flow…</p>,
});

const FundingContext = createContext<{ open: (amount?: string) => void; revision: number } | null>(null);
export const useFunding = () => useContext(FundingContext);

export function FundingProvider({ children }: { children: ReactNode }) {
  const { account, provider, status } = useWallet();
  const [request, setRequest] = useState<{ wallet: Address; provider: EvmWalletProvider; amount: string } | null>(null);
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
    if (account && provider && !request) setRequest({ wallet: account, provider, amount });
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
            <h2 id="fund-title" className="app-create-modal__title">Add USDG</h2></div>
          <button autoFocus type="button" className="app-create-modal__close" aria-label="Close funding"
            onClick={close}><X size={18}/></button>
        </div>
        <div className="app-create-modal__body space-y-4 text-sm text-muted" data-lenis-prevent>
          <div hidden={!active} className="space-y-4">
            <FundingForm account={request.wallet} provider={request.provider} initialAmount={request.amount}
              onBusy={setRetain} onDelivery={() => setRevision(v => v + 1)} onClose={close} />
          </div>
          {!active && <p role="alert">Reconnect {shortAddress(request.wallet)} to check the original funding status before trying again.</p>}
        </div>
      </section>
    </div>}
  </FundingContext.Provider>;
}
