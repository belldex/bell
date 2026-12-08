#!/usr/bin/env node
/**
 * Runs one whole Closing Bell day, from arming to the proof, at the right second for each step. Start it before the window and leave it running.
 *
 *   node scripts/v5/run-close-day.mjs --plan                      # check the balances and print the schedule, send nothing, wait for nothing
 *   node scripts/v5/run-close-day.mjs --broadcast                 # run it for real: it waits, and sends the transactions as each time comes
 *
 * Options: --close-utc 2026-12-07T21:00:00Z (default: the next weekday 16:00 ET, valid while New York is on standard time, until 14 Mar 2027),
 *          --deployer-key RH_MAINNET_DEPLOYER_PRIVATE_KEY --buy-key SPECIALIST_2_PRIVATE_KEY --usdg 1 --burn-key LP_TEST_PRIVATE_KEY --burn-token 7 --no-burn
 *          --halt-test (V5-5: halt NVDA inside the window through the halt workflow, so the close records HALTED and every order is refunded)
 *          --vault-exit (position 7 is in the Einstein Vault: remove half of it through the vault with both keys instead of burning it: V5-9)
 *          --specialist (once the deployer is bonded and assigned on Specialist registry V2: it adds its buy beside its sell, and records D3 after settle: V5-7)
 *
 * What it does, with T the close: arm NVDA and ANT until it works; T-11 min the 15:49 probe (an order that must revert: V5-2); T-9:55 the backup orders
 * from two wallets and the first pool samples; a sample a minute on both stocks; T-7 min the out-of-band probe (V5-6); T-4 min the liquidity exit
 * through the PositionManager (V5-9); T+1 min the 16:01 probe; T+75 s settle both; T+135 s claim, so every order gets its fill and refund; then it
 * rebuilds the proof. A step that fails is logged and the rest still run. The terminal has to stay open and the computer awake until it ends.
 *
 * The orders are team orders, and the buy and the sell come from two different wallets. Moving tokens is what --broadcast does: read the plan first.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { HOLIDAYS, EARLY_CLOSES } from '../calendar/et-market-calendar.mjs';
import { createPublicClient, http, parseAbi, formatUnits, parseUnits } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const fail = (e) => { console.error(String(e?.shortMessage ?? e?.message ?? e).split(/\r?\n/)[0].slice(0, 300)); process.exit(1); };
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes(`--${n}`);
const broadcast = flag('broadcast');
if (!broadcast && !flag('plan')) throw new Error('say --plan or --broadcast');
const env = {};
try { for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, ''); } } catch { /* CI */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;
const deploy = JSON.parse(readFileSync('evidence/v5/deploy.json', 'utf8'));
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
const pc = createPublicClient({ transport: http(rpc) });
const DEPLOYER = arg('deployer-key', 'RH_MAINNET_DEPLOYER_PRIVATE_KEY');
const BUYER = arg('buy-key', 'SPECIALIST_2_PRIVATE_KEY');
const BURNER = arg('burn-key', 'LP_TEST_PRIVATE_KEY');
const BURN_TOKEN = arg('burn-token', '7');
const vaultExit = flag('vault-exit');
const burn = !flag('no-burn') && !vaultExit;
const vaultDir = env.VAULT_KEY_DIR || path.join(os.homedir(), '.bell-vault');
if (vaultExit) {
  if (!existsSync(path.join(vaultDir, 'team-key.json'))) throw new Error(`no team vault key in ${vaultDir}: run scripts/vault/run-claims.mjs first`);
  env.VAULT_KEY_PASSWORD = readFileSync(path.join(vaultDir, 'team-key.password'), 'utf8').trim();
}
const usdg = Number(arg('usdg', '1'));
const specialist = flag('specialist');
const spFile = specialist ? readdirSync('evidence/v5').find((f) => /^specialist-v2-4663-.*\.json$/.test(f)) : null;
if (specialist && !spFile) throw new Error('Specialist registry V2 is not deployed: no evidence/v5/specialist-v2-4663-*.json');
const SP = spFile ? JSON.parse(readFileSync(`evidence/v5/${spFile}`, 'utf8')) : null;
const quit = async (code) => { await new Promise((r) => setTimeout(r, 150)); process.exit(code); }; // lets the open connections close first, which avoids a Windows shutdown assertion
const wib = (ms) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', hour12: false });
const addr = (name) => { const k = env[name]; if (!k) throw new Error(`${name} is not set`); return privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`).address; };

// the close
const nextClose = () => {
  const d = new Date();
  for (;;) {
    const day = d.toISOString().slice(0, 10);
    d.setUTCHours(EARLY_CLOSES.has(day) ? 18 : 21, 0, 0, 0); // 13:00 ET on a half day, 16:00 ET otherwise
    if (![0, 6].includes(d.getUTCDay()) && !HOLIDAYS.has(day) && d.getTime() >= Date.now() + 15 * 60_000) return d.getTime();
    d.setUTCDate(d.getUTCDate() + 1);
    d.setUTCHours(0, 0, 0, 0);
  }
};
const T = arg('close-utc') ? new Date(arg('close-utc')).getTime() : nextClose();
const OPEN = new Date(T).setUTCHours(14, 30, 0, 0); // 09:30 ET while New York is on standard time
if (Number.isNaN(T)) throw new Error('--close-utc is not a date');

// preflight: the wallets must hold what the orders need, or the night would fail quietly at 03:50
const ERC = parseAbi(['function balanceOf(address) view returns (uint256)']);
const NV = deploy.auctions.NVDA.config;
const ref = Number(formatUnits((await pc.readContract({ address: deploy.auctions.NVDA.address, abi: parseAbi(['function referenceNow() view returns (uint256,uint64,bool)']), functionName: 'referenceNow' }))[0], 18));
const stockNeeded = (usdg / ref) * 1.01;
const [buyerUsdg, sellerStock, sellerEth] = await Promise.all([
  pc.readContract({ address: NV.quoteToken, abi: ERC, functionName: 'balanceOf', args: [addr(BUYER)] }),
  pc.readContract({ address: NV.baseToken, abi: ERC, functionName: 'balanceOf', args: [addr(DEPLOYER)] }),
  pc.getBalance({ address: addr(DEPLOYER) }),
]);
const problems = [];
const needFund = Number(formatUnits(buyerUsdg, 6)) < usdg;
if (needFund && !flag('fund')) problems.push(`the buyer ${addr(BUYER)} holds ${formatUnits(buyerUsdg, 6)} USDG and needs ${usdg} (add --fund to send it from the deployer)`);
if (Number(formatUnits(sellerStock, 18)) < stockNeeded) problems.push(`the seller ${addr(DEPLOYER)} holds ${formatUnits(sellerStock, 18)} NVDA and needs about ${stockNeeded.toFixed(6)}`);
if (Number(sellerEth) / 1e18 < 0.0002) problems.push('the deployer holds under 0.0002 ETH for gas');
console.log(`close ${new Date(T).toISOString()} = ${wib(T)} WIB · reference ${ref} USD · buyer ${addr(BUYER)} · seller ${addr(DEPLOYER)}`);
if (problems.length) { console.error(`NOT READY:\n- ${problems.join('\n- ')}`); await quit(1); }
if (needFund) {
  const amount = String(usdg + 0.5);
  console.log(`MOVES TOKENS: ${amount} USDG from the deployer to the buyer ${addr(BUYER)}${broadcast ? '' : ' (plan only, nothing sent)'}`);
  if (broadcast) {
    const r = spawnSync(process.execPath, ['scripts/v5/close-ops.mjs', 'transfer', '--stock', 'NVDA', '--token', 'usdg', '--amount', amount, '--to', addr(BUYER), '--key', DEPLOYER, '--broadcast'], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 180_000 });
    console.log(`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-3).join('\n'));
    if (r.status !== 0) { console.error('the funding transfer failed: nothing else was sent'); await quit(1); }
  }
}

const ops = (...a) => ['scripts/v5/close-ops.mjs', ...a];
const withB = (a) => (broadcast ? [...a, '--broadcast'] : a);
const steps = [
  { at: T - 11 * 60_000, label: 'probe 15:49 ET (must revert)', cmd: ops('probe', '--stock', 'NVDA', '--kind', 'tooEarly', '--key', DEPLOYER) },
  { at: T - 595_000, until: T - 45_000, label: 'backup orders: a buy and a sell from two wallets', cmd: ops('backup', '--stock', 'NVDA', '--buy-key', BUYER, '--sell-key', DEPLOYER, '--usdg', String(usdg)) },
  ...[0, 1, 2, 3].flatMap((i) => ['NVDA', 'ANT'].map((s) => ({ at: T - 595_000 + i * 70_000 + (s === 'ANT' ? 2000 : 0), label: `sample ${s} #${i + 1}`, cmd: ops('sample', '--stock', s, '--key', DEPLOYER) }))),
  { at: T - 7 * 60_000, label: 'probe out of band (must revert)', cmd: ops('probe', '--stock', 'NVDA', '--kind', 'outOfBand', '--key', DEPLOYER) },
  ...(burn ? [{ at: T - 4 * 60_000, label: `take the liquidity out of position ${BURN_TOKEN} through the PositionManager`, cmd: ['scripts/ops/burn-position.mjs', '--token', BURN_TOKEN, '--key', BURNER], record: 'removeLiquidityTx' }] : []),
  ...(vaultExit ? [{ at: T - 4 * 60_000, label: `remove half of position ${BURN_TOKEN} through the Einstein Vault`, cmd: ['scripts/vault/vault-ops.mjs', 'decrease', '--token', BURN_TOKEN, '--percent', '50', '--key', BURNER, '--to', addr(DEPLOYER), '--file', path.join(vaultDir, 'team-key.json')], record: 'removeLiquidityTx' }] : []),
  ...(flag('halt-test') ? [
    { at: T - 8 * 60_000, until: T - 150_000, label: 'test halt on NVDA (V5-5)', cmd: ['scripts/v5/halt-test.mjs', 'halt'] },
    { at: T + 240_000, until: T + 700_000, label: 'lift the test halt', cmd: ['scripts/v5/halt-test.mjs', 'resume'] },
  ] : []),
  { at: T + 60_000, label: 'probe 16:01 ET (must revert)', cmd: ops('probe', '--stock', 'NVDA', '--kind', 'tooLate', '--key', DEPLOYER) },
  { at: T + 75_000, until: T + 800_000, label: 'settle NVDA', cmd: ops('settle', '--stock', 'NVDA', '--key', DEPLOYER) },
  { at: T + 80_000, until: T + 800_000, label: 'settle ANT', cmd: ops('settle', '--stock', 'ANT', '--key', DEPLOYER) },
  ...(specialist ? [
    { at: T - 560_000, until: T - 45_000, label: 'the Specialist adds its buy (it already sells in the backup pair)', cmd: ops('order', '--stock', 'NVDA', '--side', 'buy', '--amount', '0.05', '--limit-usd', 'REF', '--key', DEPLOYER) },
    { at: T + 100_000, label: 'record the close duty D3', cmd: ['scripts/v5/record-close.mjs', '--registry', SP.contract, '--key', DEPLOYER] },
  ] : []),
  { at: T + 135_000, label: 'claim NVDA', cmd: ops('claim', '--stock', 'NVDA', '--key', DEPLOYER) },
  { at: T + 140_000, label: 'claim ANT', cmd: ops('claim', '--stock', 'ANT', '--key', DEPLOYER) },
].sort((a, b) => a.at - b.at);

if (!broadcast) {
  console.log('\nPLAN (nothing is sent):');
  console.log(`  ${wib(OPEN + 30_000)} WIB  arm NVDA and ANT (retried every minute until it works)`);
  for (const s of steps) console.log(`  ${wib(s.at)} WIB  ${s.label}`);
  console.log(`  ${wib(T + 200_000)} WIB  rebuild the proof (scripts/v5/verify-v5.mjs)`);
  await quit(0);
}

// everything printed from here on is kept in a file too, without the RPC address
mkdirSync('evidence/v5/logs', { recursive: true });
const logFile = `evidence/v5/logs/close-${new Date(T).toISOString().slice(0, 10)}.log`;
for (const name of ['log', 'error']) {
  const print = console[name].bind(console);
  console[name] = (...a) => { const line = a.join(' ').replace(/https?:\/\/(rpc|robinhood[.-])\S+/g, '<rpc>'); print(line); appendFileSync(logFile, `${line}\n`); };
}

const sleepUntil = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms - Date.now())));
const failures = [];
const run = (label, cmd, record) => {
  console.log(`\n[${wib(Date.now())} WIB] ${label}`);
  const args = cmd[0].includes('close-ops') && !['claim'].includes(cmd[1]) ? withB(cmd) : cmd[0].includes('burn-position') ? [...cmd, '--broadcast'] : withB(cmd);
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 600_000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  console.log(out.split('\n').slice(-6).join('\n'));
  if (record && r.status === 0) {
    const tx = out.match(/0x[0-9a-fA-F]{64}/g)?.at(-1);
    if (tx) {
      const file = 'evidence/v5/inputs.json'; const inputs = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
      inputs[record] = tx; mkdirSync('evidence/v5', { recursive: true }); writeFileSync(file, `${JSON.stringify(inputs, null, 2)}\n`);
      console.log(`recorded ${record} = ${tx}`);
    }
  }
  return r.status === 0;
};

/** A step that matters is tried again until it works or its time is over. Orders are not placed twice: close-ops checks what is already in the book. */
const attempt = async (s) => {
  for (let i = 1; ; i += 1) {
    if (run(s.label, s.cmd, s.record)) return;
    if (!s.until || i >= 5 || Date.now() > s.until) break;
    console.log('that failed; trying again');
    await new Promise((r) => setTimeout(r, 5000));
  }
  failures.push(s.label);
};

// armNext only works while the REGULAR session runs (from 09:30 ET), and every attempt costs gas: so wait for the open first
await sleepUntil(OPEN + 30_000);
// the auctions read the onchain calendar, and nothing else keeps it filled while the keeper has no gas
run('make sure the calendar has today\'s session', ['scripts/v5/activate-calendar.mjs']);
// arm both, until each is armed for this close
for (const stock of ['NVDA', 'ANT']) {
  for (;;) {
    const s = spawnSync(process.execPath, ops('status', '--stock', stock), { encoding: 'utf8', env: { ...process.env, ...env } });
    let st; try { st = JSON.parse(s.stdout); } catch { st = null; }
    if (st && Date.parse(st.closeTimeUtc) === T && st.stage !== 'IDLE') { console.log(`${stock} is armed for ${st.closeTimeUtc}`); break; }
    if (Date.now() > T - 11 * 60_000) { failures.push(`arm ${stock}`); console.log(`${stock} could not be armed in time`); break; }
    run(`arm ${stock}`, ops('arm', '--stock', stock, '--key', DEPLOYER));
    await sleepUntil(Date.now() + 60_000);
  }
}
for (const s of steps) {
  await sleepUntil(s.at);
  if (s.cmd.includes('REF')) { // a limit at the reference as it stands now
    const now = await pc.readContract({ address: deploy.auctions.NVDA.address, abi: parseAbi(['function referenceNow() view returns (uint256,uint64,bool)']), functionName: 'referenceNow' }).catch(() => null);
    s.cmd = s.cmd.map((x) => (x === 'REF' ? Number(formatUnits(now?.[0] ?? 0n, 18)).toFixed(4) : x));
  }
  await attempt(s);
}
await sleepUntil(T + 200_000);
console.log('\nrebuilding the proof');
const v = spawnSync(process.execPath, ['scripts/v5/verify-v5.mjs', '--rpc', rpc, '--write'], { encoding: 'utf8', env: { ...process.env, ...env } });
console.log(`${v.stdout ?? ''}${v.stderr ?? ''}`.trim().split('\n').slice(-14).join('\n'));
console.log(failures.length ? `\nDONE with ${failures.length} failed steps: ${failures.join('; ')}` : '\nDONE, every step ran. Commit evidence/v5 and apps/web/components/v5/v5-proof.json.');
await quit(failures.length ? 1 : 0);
