'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { encodeAbiParameters, formatUnits, getAddress, isAddress, keccak256, parseAbi, parseUnits, stringToHex, type Address } from 'viem';
import { Button } from '@/components/ui/primitives';
import { makeClients, useWallet } from '@/lib/wallet';
import { MAINNET } from '@/lib/mainnet-live';
import { DEPLOY_BLOCK, VAULT, downloadKeyFile, newKey, readKey, signWithKey, vaultAbi, type KeyFile } from '@/lib/vault/browser';
import proof from './vault-proof.json';
import { NewPosition } from './new-position';
import './vault.css';

const posmAbi = parseAbi([
  'function ownerOf(uint256) view returns (address)',
  'function approve(address,uint256)',
  'function getPositionLiquidity(uint256) view returns (uint128)',
  'function getPoolAndPositionInfo(uint256) view returns ((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks),uint256 info)',
]);
const erc20 = parseAbi(['function symbol() view returns (string)', 'function decimals() view returns (uint8)']);
const ZERO32 = `0x${'0'.repeat(64)}` as const;
const ZERO = '0x0000000000000000000000000000000000000000' as const;
const EXPLORER = proof.chain.explorer;

type Chain = { commitment: `0x${string}`; recovery: Address; maxLeaves: number; nextLeaf: number; version: number };
type Held = { id: bigint; value: bigint; liquidity: bigint; escapeAt: number; tokens: { symbol: string; decimals: number }[] };

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const reason = (e: unknown) => {
  const err = e as { cause?: { data?: { errorName?: string } }; shortMessage?: string; message?: string };
  return err.cause?.data?.errorName ?? err.shortMessage ?? err.message ?? String(e);
};

function Step({ n, title, done, children }: { n: string; title: string; done?: boolean; children: ReactNode }) {
  return (
    <section className="vlt-step" data-done={done ? 'yes' : 'no'}>
      <header><span>{n}</span><h2>{title}</h2></header>
      {children}
    </section>
  );
}

export function VaultPanel() {
  const wallet = useWallet();
  const [file, setFile] = useState<KeyFile | null>(null);
  const [password, setPassword] = useState('');
  const [leaves, setLeaves] = useState(1024);
  const [recovery, setRecovery] = useState('');
  const [tokenId, setTokenId] = useState('');
  const [chain, setChain] = useState<Chain | null>(null);
  const [held, setHeld] = useState<Held[]>([]);
  const [percent, setPercent] = useState(50);
  const [minimums, setMinimums] = useState<Record<string, [string, string]>>({});
  const [rescueId, setRescueId] = useState('');
  const [nextFile, setNextFile] = useState<KeyFile | null>(null);
  const [pending, setPending] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [hash, setHash] = useState('');

  const ready = Boolean(wallet.provider && wallet.account && wallet.chainId === MAINNET.chainId && VAULT);

  const refresh = useCallback(async () => {
    if (!ready) return;
    const { publicClient } = makeClients(wallet.provider!);
    const read = <T,>(functionName: string, args: readonly unknown[]) => publicClient.readContract({ address: VAULT!, abi: vaultAbi, functionName: functionName as never, args: args as never }) as Promise<T>;
    const key = await read<Chain>('keyOf', [wallet.account]);
    setChain(key.version ? key : null);
    const change = await read<{ readyAt: bigint }>('pendingChange', [wallet.account]);
    setPending(Number(change.readyAt));
    const logs = await publicClient.getLogs({ address: VAULT!, event: vaultAbi.find((x) => x.type === 'event' && x.name === 'Deposited') as never, args: { owner: wallet.account } as never, fromBlock: DEPLOY_BLOCK });
    const ids = [...new Set((logs as unknown as { args: { tokenId: bigint } }[]).map((l) => l.args.tokenId))];
    const rows = await Promise.all(ids.map(async (id): Promise<Held | null> => {
      if ((await read<Address>('ownerOfPosition', [id])).toLowerCase() !== wallet.account!.toLowerCase()) return null;
      const [[pool], liquidity, escape] = await Promise.all([
        publicClient.readContract({ address: MAINNET.positionManager, abi: posmAbi, functionName: 'getPoolAndPositionInfo', args: [id] }),
        publicClient.readContract({ address: MAINNET.positionManager, abi: posmAbi, functionName: 'getPositionLiquidity', args: [id] }),
        read<{ readyAt: bigint; keyVersion: number }>('escapeOf', [id]),
      ]);
      const tokens = await Promise.all([pool.currency0, pool.currency1].map(async (address) => address === ZERO
        ? { symbol: 'ETH', decimals: 18 }
        : { symbol: await publicClient.readContract({ address, abi: erc20, functionName: 'symbol' }), decimals: await publicClient.readContract({ address, abi: erc20, functionName: 'decimals' }) }));
      const value = liquidity ? await read<bigint>('positionValue', [id]) : 0n;
      return { id, value, liquidity, escapeAt: key.version === escape.keyVersion ? Number(escape.readyAt) : 0, tokens };
    }));
    setHeld(rows.filter((r): r is Held => r !== null));
  }, [ready, wallet.provider, wallet.account]);

  useEffect(() => { refresh().catch((e) => setMessage(reason(e))); }, [refresh]);

  const run = async (label: string, task: () => Promise<`0x${string}` | void>) => {
    setBusy(true); setHash(''); setMessage(`${label}…`);
    try {
      const sent = await task();
      if (sent) {
        const { publicClient } = makeClients(wallet.provider!);
        setHash(sent);
        const receipt = await publicClient.waitForTransactionReceipt({ hash: sent });
        if (receipt.status !== 'success') throw new Error('The transaction reverted.');
      }
      setMessage(`${label}: done.`);
      await refresh();
    } catch (e) {
      setMessage(`${label} failed: ${reason(e)}`);
    } finally { setBusy(false); }
  };

  /** Simulate first, then ask the wallet. */
  const send = async (functionName: string, args: readonly unknown[]) => {
    const { publicClient, walletClient } = makeClients(wallet.provider!);
    const { request } = await publicClient.simulateContract({ account: wallet.account!, address: VAULT!, abi: vaultAbi, functionName: functionName as never, args: args as never });
    return walletClient.writeContract({ ...(request as object), account: wallet.account!, chain: undefined } as never);
  };

  const signature = async (owner: Address, action: string, id: bigint, params: `0x${string}`, to: Address) => {
    if (!file) throw new Error('Load your key file first.');
    const { publicClient } = makeClients(wallet.provider!);
    const key = (await publicClient.readContract({ address: VAULT!, abi: vaultAbi, functionName: 'keyOf', args: [owner] })) as Chain;
    if (key.commitment.toLowerCase() !== file.commitment.toLowerCase()) throw new Error('This key file is not the key registered for that wallet.');
    const deadline = (await publicClient.getBlock()).timestamp + 900n;
    const digest = (await publicClient.readContract({ address: VAULT!, abi: vaultAbi, functionName: 'actionDigest', args: [owner, keccak256(stringToHex(action)), id, params, to, deadline] })) as `0x${string}`;
    const signed = await signWithKey(file, password, digest, key.nextLeaf);
    setFile(signed.file);
    return { deadline, sig: signed.signature, key };
  };

  const loadFile = (input: HTMLInputElement, set: (f: KeyFile) => void) => {
    const picked = input.files?.[0];
    if (!picked) return;
    picked.text().then((text) => { set(readKey(text)); setMessage('Key file loaded.'); }).catch((e) => setMessage(reason(e)));
    input.value = '';
  };

  const used = chain ? chain.nextLeaf - 1 : 0;
  const passed = Object.values(proof.replay).filter((r) => (r as { verdict: string }).verdict === 'PASS').length;

  return (
    <div className="app-content-frame space-y-7 vlt">
      <header>
        <p className="font-mono text-xs uppercase tracking-[0.14em] text-ion">Einstein Vault · BELL Mainnet</p>
        <h1 className="mt-3 font-display text-4xl font-bold tracking-tight text-ink">Two keys to move a position.</h1>
        <p className="mt-3 max-w-3xl text-base text-muted">Your wallet, and your own post-quantum SHRINCS key, made in this browser and never sent anywhere. Both keys move it where you signed. The SHRINCS key alone can only send it to your recovery address, after 72 hours. The wallet alone reverts.</p>
      </header>

      <aside className="vlt-warn">
        <b>Read this first.</b> Not independently audited, and no independent cryptography review. Deposits are capped at 5,000 USDG of value per position. If you lose both keys the position is lost: BELL cannot recover it. Each signature costs roughly 460,000 gas or more. No practical attack on ECDSA has been demonstrated; this is preparation.
      </aside>

      {!VAULT && <p className="vlt-msg">The vault is not deployed.</p>}
      {!wallet.account && <p className="border border-line bg-surface p-5 text-sm text-muted">Connect your wallet to use the vault.</p>}
      {wallet.account && wallet.chainId !== MAINNET.chainId && <p className="border border-warn/30 bg-warn/5 p-5 text-sm text-warn">Switch your wallet to BELL Mainnet (4663).</p>}

      <NewPosition onMinted={setTokenId} />

      <div className="vlt-grid">
        <Step n="1" title="Your post-quantum key" done={Boolean(file)}>
          <label>Backup password (12 characters or more)<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></label>
          <label>Signatures in the key<select value={leaves} onChange={(e) => setLeaves(Number(e.target.value))}><option value={256}>256</option><option value={1024}>1,024 (suggested)</option><option value={4096}>4,096</option></select></label>
          <div className="vlt-row">
            <Button disabled={busy || password.length < 12} onClick={() => run('Making your key', async () => { const made = await newKey(password, leaves); setFile(made); downloadKeyFile(made); })}>Create key and download backup</Button>
            <label className="vlt-file">Load backup<input type="file" accept="application/json" onChange={(e) => loadFile(e.target, setFile)} /></label>
          </div>
          {file && <p className="vlt-small">Loaded {file.commitment.slice(0, 14)}… · next signature {file.nextLeaf} of {file.maxLeaves}. A new backup downloads after every signature: keep the newest one.</p>}
        </Step>

        <Step n="2" title="Register it" done={Boolean(chain)}>
          {chain ? (
            <p className="vlt-small">Registered. Recovery address <a href={`${EXPLORER}/address/${chain.recovery}`} target="_blank" rel="noreferrer">{short(chain.recovery)}</a>. {chain.maxLeaves - used} of {chain.maxLeaves} signatures left{used >= chain.maxLeaves * 0.78 ? '. Change to a new key now.' : '.'}</p>
          ) : (
            <>
              <label>Recovery address (a different wallet that you control)<input value={recovery} onChange={(e) => setRecovery(e.target.value.trim())} placeholder="0x…" spellCheck={false} /></label>
              <Button disabled={busy || !ready || !file || !isAddress(recovery)} onClick={() => run('Registering your key', () => send('registerKey', [file!.commitment, getAddress(recovery), file!.maxLeaves]))}>Register</Button>
            </>
          )}
        </Step>

        <Step n="3" title="Deposit a position" done={held.length > 0}>
          <label>Position NFT number<input inputMode="numeric" value={tokenId} onChange={(e) => setTokenId(e.target.value.replace(/\D/g, ''))} placeholder="from step 0 or the Positions page" /></label>
          <Button disabled={busy || !ready || !chain || !tokenId} onClick={() => run('Depositing', async () => {
            const { publicClient, walletClient } = makeClients(wallet.provider!);
            const id = BigInt(tokenId);
            const approval = await walletClient.writeContract({ address: MAINNET.positionManager, abi: posmAbi, functionName: 'approve', args: [VAULT!, id], account: wallet.account!, chain: undefined });
            await publicClient.waitForTransactionReceipt({ hash: approval });
            return send('deposit', [id]);
          })}>Approve and deposit</Button>
          <p className="vlt-small">Your wallet alone is enough here, because depositing only adds protection. Only pools with USDG on one side.</p>
        </Step>
      </div>

      {held.length > 0 && (
        <section className="vlt-held">
          <h2>In the vault</h2>
          {held.map((p) => {
            const mins = minimums[String(p.id)] ?? ['', ''];
            const setMin = (i: 0 | 1, v: string) => setMinimums((m) => ({ ...m, [String(p.id)]: i === 0 ? [v, mins[1]] : [mins[0], v] }));
            const waiting = p.escapeAt > 0;
            return (
              <article key={String(p.id)}>
                <header><b>Position {String(p.id)} · {p.tokens[0].symbol}/{p.tokens[1].symbol}</b><span>about {Number(formatUnits(p.value, 6)).toFixed(2)} USDG</span></header>
                <div className="vlt-row">
                  <Button disabled={busy || !file} onClick={() => run('Withdrawing', async () => { const s = await signature(wallet.account!, 'WITHDRAW', p.id, ZERO32, wallet.account!); return send('withdraw', [p.id, wallet.account, s.deadline, s.sig]); })}>Withdraw</Button>
                  <Button variant="outline" disabled={busy || !file} onClick={() => run('Collecting fees', async () => { const s = await signature(wallet.account!, 'COLLECT', p.id, ZERO32, wallet.account!); return send('collect', [p.id, wallet.account, s.deadline, s.sig]); })}>Collect fees</Button>
                </div>
                <div className="vlt-row">
                  <label>Remove %<input type="number" min={1} max={100} value={percent} onChange={(e) => setPercent(Math.min(100, Math.max(1, Number(e.target.value))))} /></label>
                  <label>Minimum {p.tokens[0].symbol}<input inputMode="decimal" value={mins[0]} onChange={(e) => setMin(0, e.target.value)} /></label>
                  <label>Minimum {p.tokens[1].symbol}<input inputMode="decimal" value={mins[1]} onChange={(e) => setMin(1, e.target.value)} /></label>
                  <Button variant="outline" disabled={busy || !file || !p.liquidity || (!mins[0] && !mins[1])} onClick={() => run('Removing liquidity', async () => {
                    const liquidity = (p.liquidity * BigInt(percent)) / 100n;
                    const min0 = parseUnits(mins[0] || '0', p.tokens[0].decimals);
                    const min1 = parseUnits(mins[1] || '0', p.tokens[1].decimals);
                    const params = keccak256(encodeAbiParameters([{ type: 'uint128' }, { type: 'uint128' }, { type: 'uint128' }], [liquidity, min0, min1]));
                    const s = await signature(wallet.account!, 'DECREASE', p.id, params, wallet.account!);
                    return send('decrease', [p.id, liquidity, min0, min1, wallet.account, s.deadline, s.sig]);
                  })}>Remove</Button>
                </div>
                {waiting && (
                  <div className="vlt-escape">
                    <span>Escape to recovery is running. It can finish after {new Date(p.escapeAt * 1000).toLocaleString('en-US')}.</span>
                    <Button variant="outline" disabled={busy || !file} onClick={() => run('Cancelling the escape', async () => { const s = await signature(wallet.account!, 'CANCEL_ESCAPE', p.id, ZERO32, ZERO); return send('cancelEscape', [p.id, s.deadline, s.sig]); })}>Cancel (both keys)</Button>
                  </div>
                )}
              </article>
            );
          })}
        </section>
      )}

      <div className="vlt-grid">
        <Step n="↗" title="Escape to recovery">
          <p className="vlt-small">If your wallet is lost or broken: load the key file, enter the position number, and send this from any wallet. It can only go to the recovery address, after 72 hours.</p>
          <label>Position NFT number<input inputMode="numeric" value={rescueId} onChange={(e) => setRescueId(e.target.value.replace(/\D/g, ''))} /></label>
          <div className="vlt-row">
            <Button variant="outline" disabled={busy || !ready || !file || !rescueId} onClick={() => run('Starting the escape', async () => {
              const { publicClient } = makeClients(wallet.provider!);
              const id = BigInt(rescueId);
              const owner = (await publicClient.readContract({ address: VAULT!, abi: vaultAbi, functionName: 'ownerOfPosition', args: [id] })) as Address;
              if (owner === ZERO) throw new Error('That position is not in the vault.');
              const key = (await publicClient.readContract({ address: VAULT!, abi: vaultAbi, functionName: 'keyOf', args: [owner] })) as Chain;
              const s = await signature(owner, 'START_ESCAPE', id, ZERO32, key.recovery);
              return send('startEscape', [id, s.deadline, s.sig]);
            })}>Start escape</Button>
            <Button variant="outline" disabled={busy || !ready || !rescueId} onClick={() => run('Finishing the escape', () => send('finalizeEscape', [BigInt(rescueId)]))}>Finish after 72h</Button>
          </div>
        </Step>

        <Step n="⟳" title="Change key or recovery">
          <p className="vlt-small">Needs both keys and waits 48 hours. Load your current key above, then the new one here (or the same one, to change only the recovery address).</p>
          <label className="vlt-file">Load the next key<input type="file" accept="application/json" onChange={(e) => loadFile(e.target, setNextFile)} /></label>
          <label>Recovery address<input value={recovery} onChange={(e) => setRecovery(e.target.value.trim())} placeholder="0x…" spellCheck={false} /></label>
          <div className="vlt-row">
            <Button variant="outline" disabled={busy || !ready || !chain || !file || !nextFile || !isAddress(recovery)} onClick={() => run('Queuing the change', async () => {
              const to = getAddress(recovery);
              const budget = nextFile!.commitment.toLowerCase() === chain!.commitment.toLowerCase() ? chain!.maxLeaves : nextFile!.maxLeaves;
              const params = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'address' }, { type: 'uint32' }], [nextFile!.commitment, to, budget]));
              const s = await signature(wallet.account!, 'QUEUE_KEY_CHANGE', 0n, params, ZERO);
              return send('queueKeyChange', [nextFile!.commitment, to, budget, s.deadline, s.sig]);
            })}>Queue change</Button>
            <Button variant="outline" disabled={busy || !ready || !pending || Date.now() / 1000 < pending} onClick={() => run('Applying the change', () => send('applyKeyChange', [wallet.account]))}>Apply</Button>
          </div>
          {pending > 0 && <p className="vlt-small">A change can be applied after {new Date(pending * 1000).toLocaleString('en-US')}.</p>}
        </Step>
      </div>

      {message && <p className="vlt-msg" role="status">{message} {hash && <a href={`${EXPLORER}/tx/${hash}`} target="_blank" rel="noreferrer">Transaction</a>}</p>}

      <section className="vlt-proof">
        <h2>Nine claims, replayed from the chain <small>{passed} of {proof.claims.length} proven on mainnet</small></h2>
        <table>
          <tbody>
            {proof.claims.map((c) => {
              const r = (proof.replay as Record<string, { verdict: string; note: string; tx?: string }>)[c.id];
              return (
                <tr key={c.id} data-v={r.verdict}>
                  <td>{c.id}</td>
                  <td><b>{c.title}</b><span>{r.note}</span></td>
                  <td>{r.tx ? <a href={`${EXPLORER}/tx/${r.tx}`} target="_blank" rel="noreferrer">{r.verdict}</a> : r.verdict}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {proof.offList && (
          <p className="vlt-small">
            Beyond the nine: a wallet that is not on the published team list (<a href={`${EXPLORER}/address/${proof.offList.owner}`} target="_blank" rel="noreferrer">{short(proof.offList.owner)}</a>) <a href={`${EXPLORER}/tx/${proof.offList.depositTx}`} target="_blank" rel="noreferrer">deposited position {proof.offList.tokenId}</a> and <a href={`${EXPLORER}/tx/${proof.offList.actionTx}`} target="_blank" rel="noreferrer">withdrew it with both keys</a>.
            {proof.offList.sentByTeam.length > 0 && ` The team had sent it ${proof.offList.sentByTeam.map((x) => `${x.amount} ${x.symbol}`).join(' and ')} to do this.`}
          </p>
        )}
        {proof.rehearsal && <p className="vlt-small">Before deployment the whole flow ran on a copy of mainnet (block {proof.rehearsal.forkBlock.toLocaleString('en-US')}) with the live verifier and real signatures: {proof.rehearsal.passed} of {proof.rehearsal.of} checks passed. A rehearsal is not mainnet evidence.</p>}
        <p className="vlt-small">
          {proof.deployment && <><a href={`${EXPLORER}/address/${proof.deployment.vault}`} target="_blank" rel="noreferrer">Vault contract</a> · </>}
          <a href="https://github.com/belldex/bell/blob/main/contracts/src/vault/EinsteinVault.sol" target="_blank" rel="noreferrer">Source</a> · <a href="https://github.com/belldex/bell/blob/main/evidence/vault/proof.json" target="_blank" rel="noreferrer">proof.json</a> · <a href="https://github.com/belldex/bell/blob/main/docs/vault.md" target="_blank" rel="noreferrer">Design and limits</a>
        </p>
      </section>
    </div>
  );
}
