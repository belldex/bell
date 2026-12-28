#!/usr/bin/env node
// Nest for Machines, whole pilot in one command. Follows the order of HEPH's own SetupBazaarMachine script, then connects the machine to
// the owner's BELL Nest and makes the first payment with machine-save.mjs.
//
//   Plan (reads only, says what it would spend):
//     node scripts/machines/pilot.mjs --owner-key-env DEPLOYER_PRIVATE_KEY
//   Run it:   add --broadcast
//   --rpc <url>            default RH_MAINNET_RPC_SECONDARY / PRIMARY from .env
//   --float 2.5            USDG put on the machine account (its income to save from)
//   --credit 0.5           USDG of gas credit at HEPH's paymaster (the machine's gas is paid from it)
//   --first-save 2         USDG paid into the Nest at the end (0 to skip)
//   --per-payment 5 --daily 25   limits HEPH enforces on payments to the Nest
//   --salt N               account salt (default 20261221)
//
// One key does everything: the owner key signs the owner calls and also relays the operation. The robot's SESSION key is made here and saved to
// .env.machines-pilot (gitignored) — it is never printed. Needs: a BELL Nest with an NVDA plan for the owner (bellstocks.tech/nest), USDG
// and a little ETH in the owner wallet. Every step is skipped when already done, so it is safe to run again.
import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createPublicClient, createWalletClient, http, parseAbi, parseUnits, formatUnits, formatEther, parseEther, stringToHex, getAddress, zeroAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const env = {};
for (const file of ['.env', '.env.machines-pilot']) {
  try {
    for (const l of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* file missing */ }
}
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;

const rpc = arg('rpc', env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY);
if (!rpc) throw new Error('no RPC: pass --rpc or set RH_MAINNET_RPC_SECONDARY in .env');
const broadcast = process.argv.includes('--broadcast');
const ownerKeyEnv = arg('owner-key-env', 'DEPLOYER_PRIVATE_KEY');
const ownerPk = env[ownerKeyEnv];
if (!ownerPk) throw new Error(`no key in $${ownerKeyEnv}`);
const owner = privateKeyToAccount(ownerPk);
const float = parseUnits(arg('float', '2.5'), 6);
const credit = parseUnits(arg('credit', '0.5'), 6);
const firstSave = parseUnits(arg('first-save', '2'), 6);
const perPayment = parseUnits(arg('per-payment', '5'), 6);
const daily = parseUnits(arg('daily', '25'), 6);
const salt = BigInt(arg('salt', '20261221'));
const GAS_BUDGET = parseEther('0.0003'); // what a stolen session key could cost at most (HEPH's own default)
const SESSION_DAYS = 14n * 86_400n;

const FACTORY = '0x664dccfb9f0884b867559712ea4983e4815dc89d';
const REGISTRY = '0x45A173603b6b71B307Ccf709Bd0fB0723F715b31';
const PAYMASTER = '0xa1739BC3CAd77BE357b687c6328801a884180973';
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const NEST_FACTORY = '0xc3E16189A573959CE2Ac9acFc94FB77139d8B122';
const VENDOR_ID = stringToHex('bell-nest', { size: 32 });

const chain = { id: Number(arg('chain-id', '4663')), name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const pc = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account: owner, chain, transport: http(rpc) });

const abi = {
  factory: parseAbi(['function getAddress(address owner, address sessionKey, uint48 validUntil, uint48 validAfter, uint256 salt) view returns (address)', 'function createAccount(address owner, address sessionKey, uint48 validUntil, uint48 validAfter, uint256 salt) returns (address)']),
  registry: parseAbi(['function registrationFee() view returns (uint256)', 'function machineIdOf(address) view returns (bytes32)', 'function registerMachine(address account, address signer, bytes32 attestationHash, (uint128 maxUsdgOutPerSwap, uint128 dailyUsdgOutCap, bool enabled) policy) returns (bytes32)']),
  erc20: parseAbi(['function balanceOf(address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function transfer(address,uint256) returns (bool)']),
  paymaster: parseAbi(['function creditOf(address) view returns (uint256)', 'function depositCredit(address,uint256)']),
  account: parseAbi(['function sessionKey() view returns (address)', 'function sessionKeyValidUntil() view returns (uint48)', 'function dailyLimit() view returns (uint256)', 'function allocatedDaily() view returns (uint256)', 'function sessionGasBudget() view returns (uint256)', 'function vendorOf(address) view returns (bytes32)', 'function vendorLimits(bytes32) view returns (uint256 perPayment, uint256 daily)', 'function setSessionKey(address,uint48,uint48)', 'function setDailyLimit(uint256)', 'function setSessionGasBudget(uint256)', 'function setVendor(bytes32,uint256,uint256)', 'function setVendorRecipient(bytes32,address,bool)']),
  nestFactory: parseAbi(['function nestOf(address) view returns (address)']),
  nest: parseAbi(['function hasActivePlan() view returns (bool)']),
};
const read = (address, a, functionName, args = []) => pc.readContract({ address, abi: a, functionName, args });
const zero32 = `0x${'0'.repeat(64)}`;

console.log(broadcast ? 'RUN (sends transactions)' : 'PLAN (reads only; add --broadcast to run)');
console.log(`owner wallet     ${owner.address}`);
const [eth, usdg] = await Promise.all([pc.getBalance({ address: owner.address }), read(USDG, abi.erc20, 'balanceOf', [owner.address])]);
const nest = await read(NEST_FACTORY, abi.nestFactory, 'nestOf', [owner.address]);
const hasNest = nest !== zeroAddress;
const fee = await read(REGISTRY, abi.registry, 'registrationFee');
const sessionPk = env.MACHINE_SESSION_KEY || (broadcast ? generatePrivateKey() : null);
const sessionAddr = sessionPk ? privateKeyToAccount(sessionPk).address : zeroAddress;
const predicted = await read(FACTORY, abi.factory, 'getAddress', [owner.address, zeroAddress, 0, 0, salt]);
const existingCode = await pc.getCode({ address: predicted });
const registered = existingCode ? (await read(REGISTRY, abi.registry, 'machineIdOf', [predicted])) !== zero32 : false;
const haveCredit = existingCode ? await read(PAYMASTER, abi.paymaster, 'creditOf', [predicted]) : 0n;
const needFee = registered ? 0n : fee;
const needFloat = existingCode ? 0n : float; // the float is only the first funding; later income is the machine's own
const needCredit = haveCredit < credit / 2n ? credit - haveCredit : 0n;
const need = needFee + needFloat + needCredit; // only what is still to be done, so a second run asks for nothing
console.log(`machine account  ${predicted}${existingCode ? ' (exists)' : ' (will be created)'}`);
console.log(`Nest             ${hasNest ? nest : 'NONE: create one with an NVDA plan at bellstocks.tech/nest first'}`);
console.log(`wallet holds     ${formatUnits(usdg, 6)} USDG, ${formatEther(eth)} ETH`);
console.log(`USDG needed      ${formatUnits(need, 6)} still to put in (registration fee ${formatUnits(needFee, 6)} + machine float ${formatUnits(needFloat, 6)} + gas credit ${formatUnits(needCredit, 6)}); the first save of ${formatUnits(firstSave, 6)} comes out of the float`);
console.log(`ETH needed       about ${formatEther(parseEther('0.0003') + parseEther('0.0004'))} (session gas budget ${formatEther(GAS_BUDGET)} is set on the account, not spent; owner calls + relaying cost a few cents)`);
if (!hasNest || !(await read(nest, abi.nest, 'hasActivePlan').catch(() => false))) { console.log('\nSTOP: the owner needs a Nest with an active plan first.'); process.exit(1); }
if (usdg < need) { console.log(`\nSTOP: fund the owner wallet with at least ${formatUnits(need - usdg, 6)} more USDG.`); if (broadcast) process.exit(1); }
if (eth < parseEther('0.0007')) { console.log('\nSTOP: fund the owner wallet with about 0.001 ETH for gas.'); if (broadcast) process.exit(1); }
if (!broadcast) { console.log('\nPlan only. Nothing was sent.'); process.exit(0); }

if (!env.MACHINE_SESSION_KEY) {
  const file = '.env.machines-pilot';
  if (existsSync(file)) throw new Error(`${file} exists but has no MACHINE_SESSION_KEY: fix it before running`);
  writeFileSync(file, `MACHINE_SESSION_KEY=${sessionPk}\n`);
  console.log(`session key      ${sessionAddr} (private key saved to ${file}, gitignored, not printed)`);
}
const step = async (label, address, a, functionName, args) => {
  const { request } = await pc.simulateContract({ account: owner, address, abi: a, functionName, args });
  const hash = await wallet.writeContract(request);
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label} reverted (${hash})`);
  console.log(`done  ${label}  ${hash}`);
};

if (!existingCode) await step('create the machine account', FACTORY, abi.factory, 'createAccount', [owner.address, zeroAddress, 0, 0, salt]);
const account = predicted;
if ((await read(REGISTRY, abi.registry, 'machineIdOf', [account])) === zero32) {
  if (fee > 0n) await step('approve the registration fee', USDG, abi.erc20, 'approve', [REGISTRY, fee]);
  await step('register the machine with HEPH', REGISTRY, abi.registry, 'registerMachine', [account, sessionAddr, zero32, { maxUsdgOutPerSwap: 50_000n, dailyUsdgOutCap: 100_000n, enabled: true }]);
} else console.log('skip  already registered');
const now = BigInt((await pc.getBlock()).timestamp);
const key = await read(account, abi.account, 'sessionKey');
if (getAddress(key) !== getAddress(sessionAddr) || (await read(account, abi.account, 'sessionKeyValidUntil')) < now + 86_400n) {
  await step('set the session key (14 days)', account, abi.account, 'setSessionKey', [sessionAddr, Number(now + SESSION_DAYS), 0]);
} else console.log('skip  session key already set');
const allocated = await read(account, abi.account, 'allocatedDaily');
// The Nest vendor's own share is already inside `allocated` on a rerun (a new Nest address), so count it once.
const [, ours] = await read(account, abi.account, 'vendorLimits', [VENDOR_ID]);
const needed = allocated - ours + daily;
if ((await read(account, abi.account, 'dailyLimit')) < needed) await step('set the account daily limit', account, abi.account, 'setDailyLimit', [needed]);
if ((await read(account, abi.account, 'sessionGasBudget')) < GAS_BUDGET / 3n) await step('set the session gas budget', account, abi.account, 'setSessionGasBudget', [GAS_BUDGET]);
const have = await read(USDG, abi.erc20, 'balanceOf', [account]);
if (!existingCode && have < float) await step('fund the machine with USDG', USDG, abi.erc20, 'transfer', [account, float - have]);
const have2 = await read(PAYMASTER, abi.paymaster, 'creditOf', [account]);
if (have2 < credit / 2n) {
  await step('approve gas credit', USDG, abi.erc20, 'approve', [PAYMASTER, credit - have2]);
  await step('deposit gas credit', PAYMASTER, abi.paymaster, 'depositCredit', [account, credit - have2]);
}
if ((await read(account, abi.account, 'vendorOf', [nest])) === zero32) {
  const [, d0] = await read(account, abi.account, 'vendorLimits', [VENDOR_ID]);
  if (d0 !== daily) await step('set the limits for payments to your Nest', account, abi.account, 'setVendor', [VENDOR_ID, perPayment, daily]);
  await step('list your Nest as a payment address', account, abi.account, 'setVendorRecipient', [VENDOR_ID, nest, true]);
} else console.log('skip  Nest already listed');

if (firstSave > 0n) {
  console.log(`\nfirst payment: ${formatUnits(firstSave, 6)} USDG from the machine into your Nest`);
  const r = spawnSync('node', ['scripts/machines/machine-save.mjs', '--account', account, '--nest', nest, '--amount', formatUnits(firstSave, 6), '--rpc', rpc, '--chain-id', String(chain.id), '--broadcast'],
    { env: { ...process.env, ...env, MACHINE_SESSION_KEY: env.MACHINE_SESSION_KEY || sessionPk, MACHINE_RELAYER_KEY: ownerPk }, encoding: 'utf8' });
  console.log(r.stdout);
  if (r.status !== 0) { console.error(r.stderr); process.exit(1); }
}
console.log(`\nDone. Machine account ${account}. The Nest buys NVDA with the payment at the next close, by your plan.`);
console.log(`Next payments: node scripts/machines/machine-save.mjs --account ${account} --nest ${nest} --amount 1 --broadcast   (session key is in .env.machines-pilot)`);
