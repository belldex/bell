'use client';

import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { getEmbeddedConnectedWallet, useActiveWallet, useCreateWallet, usePrivy, useWallets } from '@privy-io/react-auth';
import {
  assetPositionId, getChainName, SpiceFlowProvider, SpiceFlowProviderContext, useAction, type Asset,
} from '@spicenet-io/spiceflow-ui';
import { createPublicClient, formatEther, formatUnits, http, isAddressEqual, isHash, type Address } from 'viem';
import { robinhoodMainnet, shortAddress, useWallet } from '@/lib/wallet';
import { authorizeFunding, canFund, type FundingConsent } from '@/lib/funding-eligibility';
import type { EvmWalletProvider } from '@/lib/wallet-options';
import { delivered, deliverUsdg, eligible, fundingAmount, fundingCapMessage, overFundingCap, reviewedFees, rpcOverrides, sourceChains, usdg } from '@/lib/spice-funding';

type Props = {
  account: Address;
  provider: EvmWalletProvider;
  initialAmount: string;
  consent: FundingConsent | null;
  onRevoke: () => void;
  onBusy: (busy: boolean) => void;
  onDelivery: () => void;
  onClose: () => void;
};

const chain = createPublicClient({ chain: robinhoodMainnet, transport: http(rpcOverrides[usdg.chainId]) });
const primary = 'min-h-11 w-full bg-ion px-4 py-2 font-mono text-xs font-bold uppercase text-white disabled:cursor-not-allowed disabled:opacity-50';
const field = 'mt-1 block min-h-11 w-full min-w-0 border border-line bg-bg-1 px-3 text-sm text-ink disabled:opacity-60';
const usd = (value: bigint) => formatUnits(value, usdg.decimals) + ' USDG';

export default function SpiceFunding(props: Props) {
  return <SpiceFlowProvider privy="spicenet" network="mainnet" mode="external" nativeChainId={usdg.chainId}
    supportedChainIds={sourceChains} rpcOverrides={rpcOverrides} apiUrl="https://tx-submission-api.spicenet.io">
    <Session {...props} />
  </SpiceFlowProvider>;
}

function Session(props: Props) {
  const { account } = props;
  const { ready, authenticated, user, login, logout } = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { setActiveWallet } = useActiveWallet();
  const { createWallet } = useCreateWallet();
  const context = useContext(SpiceFlowProviderContext);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [session, setSession] = useState<{ id: string; signer: Address }>();
  const external = wallets.find(w => w.connectorType !== 'embedded' && w.address.toLowerCase() === account.toLowerCase());
  const embedded = getEmbeddedConnectedWallet(wallets);
  const linked = user?.linkedAccounts.some(w => w.type === 'wallet' && w.chainType === 'ethereum' &&
    w.connectorType !== 'embedded' && w.address.toLowerCase() === account.toLowerCase());
  const signer = embedded?.address as Address | undefined;
  const linkedSigner = signer && user?.linkedAccounts.some(w => w.type === 'wallet' && w.chainType === 'ethereum' &&
    w.connectorType === 'embedded' && w.address.toLowerCase() === signer.toLowerCase());
  const available = ready && authenticated && walletsReady && linked && external && linkedSigner &&
    context?.externalWalletAddress?.toLowerCase() === account.toLowerCase() &&
    context?.embeddedWalletAddress?.toLowerCase() === signer?.toLowerCase();
  // Keep one SDK instance through account changes. A different Privy login must
  // never adopt the previous signer's quote or clear its recovery state.
  useLayoutEffect(() => {
    if (!session && available && user && signer) setSession({ id: user.id, signer });
  }, [session, available, user, signer]);

  const same = !!session && !!available && user?.id === session.id && signer?.toLowerCase() === session.signer.toLowerCase();
  const { consent, onRevoke } = props;
  useLayoutEffect(() => {
    if (session && !same) onRevoke();
  }, [session, same, onRevoke]);
  if (session) {
    return <>
      <div hidden={!same} className="space-y-4">
        <FundingForm {...props} signer={session.signer} sessionActive={same} />
      </div>
      {!same && <>
        <p role="alert">Reconnect {shortAddress(account)} and the original Spicenet wallet {shortAddress(session.signer)} to check funding.</p>
        {ready && !authenticated && <button type="button" className={primary} onClick={() => login()}>Reconnect Spicenet</button>}
        {ready && authenticated && walletsReady && user?.id === session.id && external && linked && linkedSigner &&
          signer?.toLowerCase() === session.signer.toLowerCase() &&
          <button type="button" className={primary} onClick={() => setActiveWallet(external)}>Use {shortAddress(account)}</button>}
        {ready && authenticated && walletsReady && (user?.id !== session.id || !external || !linked || !linkedSigner ||
          signer?.toLowerCase() !== session.signer.toLowerCase()) &&
          <button type="button" className="underline" onClick={() => void logout()}>Sign out of Spicenet</button>}
      </>}
    </>;
  }
  if (!ready || !context) return <p role="status">Loading wallet…</p>;
  if (!authenticated) return <>
    {consent ? <>
      <p>Use {shortAddress(account)} to sign in to Spicenet. Participating apps share your Spicenet account and embedded wallet. Privy creates that wallet if needed.</p>
      <p>USDG will go to your connected BELL wallet. You confirm any trade separately.</p>
    </> : <p>Sign in to Spicenet with the original wallet to check a previous transfer.</p>}
    <button type="button" className={primary} onClick={() => login()}>Sign in with wallet</button>
  </>;
  if (!walletsReady || !user) return <p role="status">Restoring your wallets…</p>;
  if (!linked || !external || context.externalWalletAddress?.toLowerCase() !== account.toLowerCase()) return <>
    <p role="alert">Use the BELL wallet {shortAddress(account)} for funding. Check any pending transfer with the original wallet before switching.</p>
    {linked && external && <button className={primary} type="button" onClick={() => setActiveWallet(external)}>Use {shortAddress(account)}</button>}
    <button type="button" className="underline" onClick={() => void logout()}>Sign out of Spicenet</button>
  </>;
  if (!embedded) {
    const exists = user.linkedAccounts.some(w => w.type === 'wallet' && w.connectorType === 'embedded' && w.chainType === 'ethereum');
    if (!exists && !consent) return <p role="status">Reconnect the Spicenet account used for your previous transfer.</p>;
    return <>
      <p>{exists ? 'Reconnect your existing Spicenet wallet to resume.' : 'Create your linked Spicenet wallet to route funding to BELL.'}</p>
      {exists ? <button className={primary} type="button" onClick={() => void logout()}>Sign out and reconnect</button> :
        <button className={primary} type="button" disabled={creating} onClick={async () => {
          setCreating(true);
          try { await createWallet(); } catch { setError('Could not create a funding wallet. Check your sign-in and try again.'); }
          finally { setCreating(false); }
        }}>Create funding wallet</button>}
      {error && <p role="alert">{error}</p>}
    </>;
  }
  return <p role="status">Connecting your funding wallet…</p>;
}

function FundingForm({ account, signer, provider, initialAmount, consent, onRevoke, onBusy, onDelivery, onClose, sessionActive }:
  Props & { signer: Address; sessionActive: boolean }) {
  const { wrongChain, switchChain, account: current, provider: connected, status: connection } = useWallet();
  const [amount, setAmount] = useState(initialAmount);
  const [source, setSource] = useState<Asset | null>(null);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<{ hash: string; amount: bigint }>();
  const units = fundingAmount(amount);
  const submitting = useRef(false);
  const mounted = useRef(false);
  const currentConsent = useRef<FundingConsent | null>(null);
  const admission = useRef<Awaited<ReturnType<typeof authorizeFunding>>>(null);
  const submitted = useRef(false);
  const active = sessionActive && connection === 'connected' && current?.toLowerCase() === account.toLowerCase() && connected === provider;
  useLayoutEffect(() => {
    mounted.current = active;
    currentConsent.current = active ? consent : null;
    return () => { mounted.current = false; currentConsent.current = null; admission.current = null; };
  }, [active, consent]);

  function denyFunding(): never {
    onRevoke();
    throw new Error('Funding eligibility could not be confirmed. Reopen funding to check again.');
  }

  const flow = useAction({
    source, amount: units ? formatUnits(units, 6) : '', amountDirection: 'output',
    actions: [deliverUsdg(account, signer)], recipient: account, beneficiaryWallet: 'external',
    balances: { external: true, embedded: true }, combineSourceBalances: false, sourceChains,
    gasTopUp: 'automatic', feeFunding: source?.chainId === usdg.chainId ? ['input', 'proceeds'] : undefined,
    beforeSubmit: async ({ selectedAsset, feeQuote }) => {
      admission.current = null;
      if (!mounted.current || currentConsent.current !== consent || !canFund(consent, account)) denyFunding();
      const asset = selectedAsset?.asset;
      const addresses = await provider.request({ method: 'eth_accounts' });
      if (!mounted.current || !addresses[0] || !isAddressEqual(addresses[0], account) || !asset ||
          !eligible(asset, account, signer) || !source || assetPositionId(asset) !== assetPositionId(source)) {
        throw new Error('The wallet changed. Reconnect and review funding again.');
      }
      const next = reviewedFees(feeQuote, units, account, asset);
      if (!next || !review || next.cap !== review.cap || next.amount !== review.amount ||
          next.gasAmount !== review.gasAmount || next.gasCost !== review.gasCost ||
          next.platform !== review.platform || next.bridge !== review.bridge || next.network !== review.network ||
          next.sponsored !== review.sponsored) throw new Error('Your quote changed. Review the updated amounts.');
      const permit = await authorizeFunding(consent, account);
      if (!permit?.(currentConsent.current)) denyFunding();
      admission.current = permit;
    },
    onSubmit: () => {
      if (!mounted.current) throw new Error('Reconnect the original wallet before funding.');
      const permit = admission.current;
      admission.current = null;
      if (!permit?.(currentConsent.current)) denyFunding();
      submitted.current = true;
      onBusy(true);
    },
    onSuccess: async hash => {
      if (!isHash(hash)) throw new Error('Waiting for the Robinhood Chain receipt.');
      const result = await chain.getTransactionReceipt({ hash });
      if (!mounted.current) throw new Error('Reconnect your original wallet and check delivery.');
      if (result.transactionHash.toLowerCase() !== hash.toLowerCase()) throw new Error('Unable to verify this transaction.');
      const credited = delivered(result, account, signer);
      if (!credited || (submitted.current && credited !== units)) throw new Error('Check the original USDG delivery before funding again.');
      setReceipt({ hash, amount: credited });
      onDelivery();
    },
  });
  const { assets, fees, status, quote } = flow;
  const options = assets.selectable.filter(asset => eligible(asset, account, signer));
  const selected = source && options.find(a => assetPositionId(a) === assetPositionId(source));
  const review = selected && reviewedFees(fees, units, account, selected);
  const signing = status.isExecuting || status.finalizing;
  const checking = status.recoveryChecking || status.pending || status.submissionStatus === 'unknown';
  const locked = signing || checking || !!status.finalizationError || !!status.recoveryError;
  const ready = active && canFund(consent, account) && !!review && !!selected && flow.canExecute && !locked && !fees.isLoading && !quote.isQuoting;
  const retain = signing || status.pending || status.submissionStatus === 'unknown' ||
    !!status.finalizationError || (submitted.current && (!!status.recoveryError || status.recoveryChecking));
  useLayoutEffect(() => {
    // A disconnected wallet can temporarily hide pending status in the SDK.
    if (active) onBusy(retain);
  }, [active, retain, onBusy]);

  async function confirm() {
    if (!ready || submitting.current) return;
    submitting.current = true;
    setError('');
    try { await flow.submit(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not submit funding. Check your wallet.'); }
    finally { submitting.current = false; admission.current = null; }
  }

  if (receipt) return <>
    <p role="status" className="text-lg text-ink">{usd(receipt.amount)} delivered to {shortAddress(account)}</p>
    <a className="block text-ink underline decoration-ion underline-offset-4" target="_blank" rel="noopener noreferrer"
      href={robinhoodMainnet.blockExplorers.default.url + '/tx/' + receipt.hash}>View Robinhood Chain receipt</a>
    {wrongChain ? <button className={primary} type="button" onClick={() => void switchChain(4663)}>Switch to Robinhood Chain</button> :
      <button className={primary} type="button" onClick={onClose}>Done</button>}
  </>;

  const message = error || status.finalizationError || status.recoveryError || status.error ||
    (amount && !units ? (overFundingCap(amount) ? fundingCapMessage : 'Enter a positive USDG amount with up to six decimals.') : '') ||
    (source && !selected && !assets.loading ? 'Select an available wallet balance.' : '') ||
    fees.error || quote.quoteError || (!selected && assets.error) ||
    (flow.amount.isInsufficientBalance ? 'Insufficient balance including fees.' : '') ||
    (selected && units && fees.preview && !review && !fees.isLoading ? 'Choose a balance that covers the delivery and all fees.' : '');
  const quoting = quote.isQuoting || fees.isLoading;
  return <>
    {!consent && !locked && <p role="status">Status only. Reopen funding to check eligibility for a new transfer.</p>}
    {consent && <>
      <label className="block">Pay from
        <select className={field} disabled={locked || !options.length} value={selected ? assetPositionId(selected) : ''}
          onChange={event => { setSource(options.find(a => assetPositionId(a) === event.target.value) ?? null); setError(''); }}>
          <option value="">{options.length ? 'Choose a balance' : assets.loading ? 'Checking balances…' : 'No eligible balances'}</option>
          {options.map(a => <option key={assetPositionId(a)} value={assetPositionId(a)}>
            {a.symbol} · {getChainName(a.chainId)} · {formatUnits(a.balance, a.decimals)} · {shortAddress(a.owner!)}
          </option>)}
        </select>
      </label>
      {!options.length && !assets.loading && <button type="button" disabled={locked} className="underline"
        onClick={() => void assets.refreshWalletAssets()}>Refresh balances</button>}
      <label className="block">Receive on Robinhood Chain (USDG, up to 500)
        <input className={field + ' num text-lg'} disabled={locked} inputMode="decimal" placeholder="0.00"
          value={amount} onChange={event => { setAmount(event.target.value); setError(''); }}/>
      </label>
      <dl className="space-y-2 text-xs">
        <div><dt>BELL wallet · receives USDG</dt><dd className="break-all font-mono text-ink">{account}</dd></div>
        <div><dt>Spicenet wallet · routes funding</dt><dd className="break-all font-mono text-ink">{signer}</dd></div>
      </dl>
      {selected && review && !quoting && <div className="space-y-2 border-y border-line py-3 text-xs">
        <p>From {shortAddress(selected.owner!)} on {getChainName(selected.chainId)}</p>
        <div className="flex justify-between gap-3 text-sm text-ink"><span>Maximum debit</span>
          <strong className="break-all text-right">{formatUnits(review.cap, selected.decimals)} {selected.symbol}</strong></div>
        <p>{review.sponsored ? 'Relayer covers fees' : 'Included in debit'} · Network {usd(review.network)} · Spicenet {usd(review.platform)}
          {review.bridge > 0n && ' · Bridge ' + usd(review.bridge)}</p>
        {review.gasAmount > 0n && <p>Also receive {formatEther(review.gasAmount)} ETH for gas. Gas purchase of {usd(review.gasCost)} included above.</p>}
        {review.gasAmount === 0n && <p>This quote includes no ETH for trading.</p>}
        {selected.location === 'external' && <p>Your wallet sends the maximum debit to your Spicenet wallet and pays source gas separately. Unused funds can remain there, including wrapped tokens.</p>}
      </div>}
      <p className="text-xs">You’ll approve any BELL trade separately. Trading requires ETH on Robinhood Chain.</p>
    </>}
    {message && <p role="alert" className="break-words text-warn">{message.length > 240 || /0x[0-9a-f]{64}|https?:/i.test(message)
      ? 'Unable to complete this request. Check your wallet balance and original funding status.' : message}</p>}
    {status.actionId && <p className="break-all font-mono text-xs">Funding reference · {status.actionId}</p>}
    {status.sourceTransfer && <p className="break-all font-mono text-xs">Source transaction · {status.sourceTransfer.hash}</p>}
    {(signing || checking) && <p role="status">{status.statusMsg || 'Checking funding status…'}</p>}
    {status.finalizationError ? <button type="button" className={primary} disabled={status.finalizing} onClick={flow.retryFinalization}>Check delivery</button>
      : !consent || status.recoveryError || checking ? <button type="button" className={primary} disabled={signing || status.recoveryChecking} onClick={() => void flow.refreshStatus()}>Check funding status</button>
      : <button type="button" className={primary} disabled={!ready} onClick={confirm}>{signing ? 'Funding…' : quoting ? 'Getting quote…' : 'Confirm funding'}</button>}
  </>;
}
