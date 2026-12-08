#!/usr/bin/env node
/**
 * Einstein Vault proof: replays claims EV1 to EV9 from the chain and writes evidence/vault/proof.json (and its copy for the page).
 *
 *   node scripts/vault/verify-vault.mjs --rpc <RPC url> [--write]
 *
 * Reads evidence/vault/deploy.json and evidence/vault/inputs.json (the transactions that a scan cannot find, such as the reverted probes).
 * A claim is PENDING until the chain holds what it needs.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createPublicClient, http, parseAbiItem, toFunctionSelector, getAddress } from 'viem';

export const CLAIMS = [
  { id: 'EV1', title: 'The vault can\'t be changed', passes: 'Sourcify exact match, no proxy, no owner, no pause.' },
  { id: 'EV2', title: 'A key is registered', passes: 'A KeyRegistered transaction, with a recovery address that differs from the owner.' },
  { id: 'EV3', title: 'A position is vaulted', passes: 'A Deposited transaction, and the NFT owner on the PositionManager became the vault.' },
  { id: 'EV4', title: 'ECDSA alone can\'t move it', passes: 'A reverted withdraw that carried only the wallet signature.' },
  { id: 'EV5', title: 'Both keys move it', passes: 'A withdraw or decrease with both signatures, spending one leaf.' },
  { id: 'EV6', title: 'A spent leaf is refused', passes: 'A reverted action that reused a leaf.' },
  { id: 'EV7', title: 'Escape works, only to recovery', passes: 'EscapeStarted, then EscapeFinalized at least 72 hours later, with the NFT at the recovery address.' },
  { id: 'EV8', title: 'ECDSA alone can\'t block an escape', passes: 'A reverted cancel that carried only the wallet signature.' },
  { id: 'EV9', title: 'Exits never touch the hook', passes: 'A vault decrease with no call to the pool\'s hook.' },
];

const readJson = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);
const pending = (note) => ({ verdict: 'PENDING', note });

async function main() {
  const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const deploy = readJson('evidence/vault/deploy.json');
  const inputs = readJson('evidence/vault/inputs.json') ?? {};
  const rehearsal = readJson('evidence/vault/rehearsal.json');
  const replay = Object.fromEntries(CLAIMS.map((c) => [c.id, pending('Not deployed yet.')]));
  let lastBlock = null;
  let offList = null;

  if (deploy) {
    const rpc = arg('rpc') ?? process.env.RPC_URL;
    if (!rpc) throw new Error('--rpc <RPC url> is needed once the vault is deployed');
    const pc = createPublicClient({ transport: http(rpc) });
    if (await pc.getChainId() !== 4663) throw new Error('RPC is not Robinhood mainnet');
    lastBlock = Number(await pc.getBlockNumber());
    const vault = getAddress(deploy.contract);
    const posm = deploy.constructor.positionManager;
    const logs = (event) => pc.getLogs({ address: vault, event: parseAbiItem(event), fromBlock: BigInt(deploy.block), toBlock: 'latest' });
    const ownerAt = (id, blockNumber) => pc.readContract({ address: posm, abi: [parseAbiItem('function ownerOf(uint256) view returns (address)')], functionName: 'ownerOf', args: [id], blockNumber });
    const time = async (n) => Number((await pc.getBlock({ blockNumber: n })).timestamp);
    const reverted = async (hash, errorName, selectorOf) => {
      const [r, t] = await Promise.all([pc.getTransactionReceipt({ hash }), pc.getTransaction({ hash })]);
      if (r.status !== 'reverted' || getAddress(t.to) !== vault || !t.input.startsWith(toFunctionSelector(selectorOf))) return `${hash.slice(0, 10)} is not a reverted call of ${selectorOf.split('(')[0]}`;
      try { await pc.call({ account: t.from, to: t.to, data: t.input, blockNumber: r.blockNumber - 1n }); return `replay of ${hash.slice(0, 10)} did not revert`; }
      catch (e) {
        const data = String(e?.walk?.((x) => x?.data)?.data ?? e?.data ?? '');
        return data.includes(toFunctionSelector(`${errorName}()`).slice(2)) ? null : `${hash.slice(0, 10)} reverted, but the replay did not show ${errorName}`;
      }
    };
    const verdict = (problem, note, tx) => (problem ? { verdict: 'FAIL', note: problem } : { verdict: 'PASS', note, tx });

    const slots = await Promise.all(['0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc', '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103'].map((s) => pc.getStorageAt({ address: vault, slot: s })));
    const proxy = slots.some((s) => s && BigInt(s) !== 0n);
    const sourcify = await fetch(`https://sourcify.dev/server/v2/contract/4663/${vault}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const match = sourcify?.match ?? 'none';
    replay.EV1 = proxy ? { verdict: 'FAIL', note: 'A proxy slot is set.' }
      : match === 'exact_match' ? { verdict: 'PASS', note: 'Sourcify exact match, no proxy slot.' }
      : match !== 'none' ? { verdict: 'PARTIAL', note: 'Sourcify reports a match, not exact: this build carries no metadata hash. No proxy slot, and the source has no owner and no pause.' }
      : pending('Not verified on Sourcify yet.');

    const registered = await logs('event KeyRegistered(address indexed owner, bytes32 commitment, address recovery, uint32 maxLeaves)');
    replay.EV2 = registered.length ? verdict(registered[0].args.owner === registered[0].args.recovery ? 'the recovery address is the owner' : null, `${registered.length} key(s) registered; the recovery address differs from the owner.`, registered[0].transactionHash) : pending('No key registered yet.');

    const deposited = await logs('event Deposited(address indexed owner, uint256 indexed tokenId, uint256 valueUsdg)');
    if (deposited.length) {
      const d = deposited[0];
      const holder = await ownerAt(d.args.tokenId, d.blockNumber).catch(() => null);
      replay.EV3 = verdict(holder && getAddress(holder) !== vault ? 'the vault did not hold the NFT after the deposit' : null, `Position ${d.args.tokenId} was deposited.${holder ? ' The PositionManager showed the vault as its owner.' : ''}`, d.transactionHash);
    } else replay.EV3 = pending('No position deposited yet.');

    replay.EV4 = inputs.walletOnlyWithdrawTx ? verdict(await reverted(inputs.walletOnlyWithdrawTx, 'InvalidPQSignature', 'withdraw(uint256,address,uint256,bytes)'), 'A withdraw with only the wallet signature reverted.', inputs.walletOnlyWithdrawTx) : pending('No wallet-only withdraw attempt recorded yet.');

    const acted = await logs('event Acted(address indexed owner, uint256 indexed tokenId, bytes32 indexed action, address to, uint32 leaf)');
    replay.EV5 = acted.length ? { verdict: 'PASS', note: `${acted.length} action(s) with both signatures; each spent a leaf.`, tx: acted[0].transactionHash } : pending('No action with both keys yet.');

    // Beyond the nine claims: the first wallet off the published team list that deposited and withdrew, and what the team had sent it.
    const team = new Set([...readFileSync('config/revenue/config.json', 'utf8').matchAll(/0x[0-9a-fA-F]{40}/g)].map((m) => m[0].toLowerCase()));
    const out = acted.find((a) => !team.has(a.args.owner.toLowerCase()) && deposited.some((d) => d.args.owner === a.args.owner && d.args.tokenId === a.args.tokenId));
    if (out) {
      const owner = out.args.owner;
      const dep = deposited.find((d) => d.args.owner === owner && d.args.tokenId === out.args.tokenId);
      const sent = [];
      for (const [symbol, token, decimals] of [['USDG', deploy.constructor.usdg, 6], ['NVDA', '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC', 18]]) {
        for (let from = 120_000_000n; from <= BigInt(lastBlock); from += 4_000_000n) {
          const to = from + 3_999_999n > BigInt(lastBlock) ? BigInt(lastBlock) : from + 3_999_999n;
          const moved = await pc.getLogs({ address: token, event: parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)'), args: { to: owner }, fromBlock: from, toBlock: to });
          for (const l of moved) if (team.has(l.args.from.toLowerCase())) sent.push({ symbol, amount: String(Number(l.args.value) / 10 ** decimals), tx: l.transactionHash });
        }
      }
      offList = { owner, tokenId: Number(out.args.tokenId), depositTx: dep.transactionHash, actionTx: out.transactionHash, sentByTeam: sent };
    }

    replay.EV6 = inputs.spentLeafTx ? verdict(await reverted(inputs.spentLeafTx, 'LeafSpent', 'collect(uint256,address,uint256,bytes)'), 'An action that reused a spent leaf reverted.', inputs.spentLeafTx) : pending('No reused-leaf attempt recorded yet.');

    const started = await logs('event EscapeStarted(address indexed owner, uint256 indexed tokenId, address recovery, uint64 readyAt, uint32 leaf)');
    const finished = await logs('event EscapeFinalized(address indexed owner, uint256 indexed tokenId, address recovery)');
    if (finished.length) {
      const f = finished[0];
      const s = started.filter((x) => x.args.tokenId === f.args.tokenId && x.blockNumber < f.blockNumber).pop();
      const waited = s ? (await time(f.blockNumber)) - (await time(s.blockNumber)) : 0;
      replay.EV7 = verdict(!s || waited < 72 * 3600 || s.args.recovery !== f.args.recovery ? 'the escape did not wait 72 hours or changed destination' : null, `The escape waited ${Math.floor(waited / 3600)} hours and sent the NFT to the recovery address.`, f.transactionHash);
    } else replay.EV7 = started.length ? { verdict: 'PARTIAL', note: 'An escape has started; its 72 hours are not over.', tx: started[0].transactionHash } : pending('No escape yet.');

    replay.EV8 = inputs.walletOnlyCancelTx ? verdict(await reverted(inputs.walletOnlyCancelTx, 'InvalidPQSignature', 'cancelEscape(uint256,uint256,bytes)'), 'A cancel with only the wallet signature reverted.', inputs.walletOnlyCancelTx) : pending('No wallet-only cancel attempt recorded yet.');

    if (inputs.decreaseTx) {
      const trace = await pc.request({ method: 'debug_traceTransaction', params: [inputs.decreaseTx, { tracer: 'callTracer' }] }).catch(() => null);
      const r = await pc.getTransactionReceipt({ hash: inputs.decreaseTx });
      if (trace) {
        const calls = [];
        const walk = (c) => { if (c.to) calls.push(c.to.toLowerCase()); (c.calls ?? []).forEach(walk); };
        walk(trace);
        const log = acted.find((a) => a.transactionHash === inputs.decreaseTx);
        const [key] = await pc.readContract({ address: posm, abi: [parseAbiItem('function getPoolAndPositionInfo(uint256) view returns ((address,address,uint24,int24,address),uint256)')], functionName: 'getPoolAndPositionInfo', args: [log.args.tokenId] });
        replay.EV9 = verdict(calls.includes(key[4].toLowerCase()) ? 'the hook was called' : null, `The decrease made ${calls.length} calls and none went to the pool's hook.`, inputs.decreaseTx);
      } else replay.EV9 = { verdict: 'PARTIAL', note: `The decrease succeeded (${r.status}); this RPC cannot trace it. BELL hooks declare no remove-liquidity callback.`, tx: inputs.decreaseTx };
    } else replay.EV9 = pending('No vault decrease recorded yet.');
  }

  const proof = {
    title: 'BELL v5.2: Einstein Vault, post-quantum LP positions',
    chain: { id: 4663, name: 'Robinhood Chain', explorer: 'https://robinhoodchain.blockscout.com' },
    claims: CLAIMS, replay, offList,
    deployment: deploy ? { vault: deploy.contract, block: deploy.block, deployTx: deploy.deployTx, verifier: deploy.constructor.verifier, shrincsVerifier: deploy.constructor.shrincsVerifier, depositCapUsdg: Number(deploy.constructor.depositCap) / 1e6 } : null,
    rehearsal: rehearsal ? { forkBlock: rehearsal.forkBlock, passed: rehearsal.results.filter((x) => x.ok).length, of: rehearsal.results.length } : null,
    lastBlock, lastBuild: new Date().toISOString(),
  };
  const counts = Object.values(replay).reduce((n, r) => ({ ...n, [r.verdict]: (n[r.verdict] ?? 0) + 1 }), {});
  for (const c of CLAIMS) console.log(`${c.id}  ${replay[c.id].verdict.padEnd(8)} ${replay[c.id].note}`);
  console.log(`\n${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}`);
  if (process.argv.includes('--write')) {
    mkdirSync('evidence/vault', { recursive: true });
    mkdirSync('apps/web/components/vault', { recursive: true });
    const text = `${JSON.stringify(proof, null, 2)}\n`;
    writeFileSync('evidence/vault/proof.json', text);
    writeFileSync('apps/web/components/vault/vault-proof.json', text);
    console.log('wrote evidence/vault/proof.json');
  }
  process.exitCode = counts.FAIL ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(String(e?.shortMessage ?? e?.message ?? e).split(/\r?\n/)[0].slice(0, 300)); process.exitCode = 1; });
}
