#!/usr/bin/env node
// Moves a BELL v7.1 liquidity position on the canonical Uniswap v4 PositionManager to a new range centred on a price
// you give: burns the NFT, mints a new one, returns what is left over. One PositionManager call, no swap, no hook change.
//
//   Plan only (reads chain, simulates, sends nothing):
//     node scripts/ops/rebalance-v7.mjs --token 4528257 --target-price 139.45 [--half-width 6]
//   Fork rehearsal (anvil forked from mainnet, owner impersonated):
//     node scripts/ops/rebalance-v7.mjs --token 4528257 --target-price 139.45 --rpc http://127.0.0.1:8546 --fork --broadcast
//   Mainnet (only when the owner says so; key is read from .env, never printed):
//     node scripts/ops/rebalance-v7.mjs --token 4528257 --target-price 139.45 --key DEPLOYER_PRIVATE_KEY --broadcast
//
// Price orientation: currency0 is USDG (6 decimals), currency1 is the stock (18 decimals), so USDG per stock falls as the tick rises.
import { readFileSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, http, parseAbi, encodeAbiParameters, parseAbiParameters, encodePacked,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes(`--${n}`);
const env = {};
try {
  for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;

const POSM = '0x58daec3116aae6D93017bAAea7749052E8a04fA7';
const STATE_VIEW = '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b';
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const tokenId = BigInt(arg('token'));
const target = Number(arg('target-price'));
const halfWidth = Number(arg('half-width', '6')) / 100;
const rpc = arg('rpc', env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY);
const fork = flag('fork');
const broadcast = flag('broadcast');
const slippage = 0.005;
if (!(target > 0)) throw new Error('--target-price (USDG per stock) is required');

const posmAbi = parseAbi([
  'function modifyLiquidities(bytes,uint256) payable',
  'function ownerOf(uint256) view returns (address)',
  'function nextTokenId() view returns (uint256)',
  'function getPositionLiquidity(uint256) view returns (uint128)',
  'function getPoolAndPositionInfo(uint256) view returns ((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks),uint256 info)',
]);
const svAbi = parseAbi(['function getSlot0(bytes32) view returns (uint160 sqrtPriceX96,int24 tick,uint24 protocolFee,uint24 lpFee)']);
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)']);
const p2Abi = parseAbi(['function allowance(address,address,address) view returns (uint160,uint48,uint48)', 'function approve(address,address,uint160,uint48)']);

const chain = { id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const pc = createPublicClient({ chain, transport: http(rpc) });
const sgn = (x) => (x >= 2 ** 23 ? x - 2 ** 24 : x);
const Q96 = 2 ** 96;
const sqrtAt = (tick) => 1.0001 ** (tick / 2);
const tickForPrice = (usdgPerStock) => Math.log(1e12 / usdgPerStock) / Math.log(1.0001);
const priceAtTick = (tick) => 1e12 / 1.0001 ** tick;
const human = (n, d) => Number(n) / 10 ** d;

const [owner, liq, [pk, info], nextId] = await Promise.all([
  pc.readContract({ address: POSM, abi: posmAbi, functionName: 'ownerOf', args: [tokenId] }),
  pc.readContract({ address: POSM, abi: posmAbi, functionName: 'getPositionLiquidity', args: [tokenId] }),
  pc.readContract({ address: POSM, abi: posmAbi, functionName: 'getPoolAndPositionInfo', args: [tokenId] }),
  pc.readContract({ address: POSM, abi: posmAbi, functionName: 'nextTokenId' }),
]);
const oldLower = sgn(Number((info >> 8n) & 0xffffffn));
const oldUpper = sgn(Number((info >> 32n) & 0xffffffn));
const poolId = (await import('viem')).keccak256(encodeAbiParameters(
  parseAbiParameters('address,address,uint24,int24,address'), [pk.currency0, pk.currency1, pk.fee, pk.tickSpacing, pk.hooks]));
const [sqrtP, tick] = await pc.readContract({ address: STATE_VIEW, abi: svAbi, functionName: 'getSlot0', args: [poolId] });
const spacing = Number(pk.tickSpacing);

// What the old position holds at the current price.
const sP = Number(sqrtP) / Q96;
const L = Number(liq);
const sA = sqrtAt(oldLower), sB = sqrtAt(oldUpper);
const amounts = (Lq, a, b) => (sP <= a ? [Lq * (1 / a - 1 / b), 0] : sP >= b ? [0, Lq * (b - a)] : [Lq * (1 / sP - 1 / b), Lq * (sP - a)]);
const [h0, h1] = amounts(L, sA, sB);
const heldUsdg = Math.round(h0), heldStock = Math.round(h1);

// New range: target price +/- halfWidth, snapped outwards to the tick spacing.
const newLower = Math.floor(tickForPrice(target * (1 + halfWidth)) / spacing) * spacing;
const newUpper = Math.ceil(tickForPrice(target * (1 - halfWidth)) / spacing) * spacing;
if (!(newLower < Number(tick) && Number(tick) < newUpper)) {
  throw new Error(`current tick ${tick} (price ${priceAtTick(Number(tick)).toFixed(2)}) is outside the new range ${newLower}..${newUpper}; widen --half-width or move --target-price`);
}
const nA = sqrtAt(newLower), nB = sqrtAt(newUpper);
const liqFromUsdg = heldUsdg / (1 / sP - 1 / nB);
const liqFromStock = heldStock / (sP - nA);
const newL = BigInt(Math.floor(Math.min(liqFromUsdg, liqFromStock) * 0.998));
const [n0, n1] = amounts(Number(newL), nA, nB);
const max0 = BigInt(Math.ceil(n0 * (1 + slippage))) + 10n;
const max1 = BigInt(Math.ceil(n1 * (1 + slippage))) + 10n;

console.log('position', tokenId.toString(), 'owner', owner);
console.log('pool tick', Number(tick), 'price', priceAtTick(Number(tick)).toFixed(3), '| target', target);
console.log('old range', oldLower, oldUpper, `($${priceAtTick(oldUpper).toFixed(2)} to $${priceAtTick(oldLower).toFixed(2)})`, 'L', liq.toString());
console.log('holds now   USDG', human(heldUsdg, 6).toFixed(4), 'stock', human(heldStock, 18).toFixed(6));
console.log('new range', newLower, newUpper, `($${priceAtTick(newUpper).toFixed(2)} to $${priceAtTick(newLower).toFixed(2)})`, 'L', newL.toString());
console.log('mints       USDG', human(Math.round(n0), 6).toFixed(4), 'stock', human(Math.round(n1), 18).toFixed(6), '(rest returned to the owner)');

// Calls.
const burn = encodeAbiParameters(parseAbiParameters('uint256,uint128,uint128,bytes'), [tokenId, 0n, 0n, '0x']);
const mint = encodeAbiParameters(
  parseAbiParameters('(address,address,uint24,int24,address),int24,int24,uint256,uint128,uint128,address,bytes'),
  [[pk.currency0, pk.currency1, pk.fee, pk.tickSpacing, pk.hooks], newLower, newUpper, newL, max0, max1, owner, '0x']);
// CLOSE_CURRENCY settles a debt or takes a credit, whichever each currency ends with after the burn and the mint.
const close0 = encodeAbiParameters(parseAbiParameters('address'), [pk.currency0]);
const close1 = encodeAbiParameters(parseAbiParameters('address'), [pk.currency1]);
const actions = encodePacked(['uint8', 'uint8', 'uint8', 'uint8'], [0x03, 0x02, 0x12, 0x12]);
const data = encodeAbiParameters(parseAbiParameters('bytes,bytes[]'), [actions, [burn, mint, close0, close1]]);
const deadline = BigInt(Math.floor(Date.now() / 1000) + 900);

// Approvals the PositionManager needs from the owner (through Permit2); only reported on mainnet, fixed on a fork.
const needs = [];
for (const [token, max] of [[pk.currency0, max0], [pk.currency1, max1]]) {
  const [erc, [p2, exp]] = await Promise.all([
    pc.readContract({ address: token, abi: erc20, functionName: 'allowance', args: [owner, PERMIT2] }),
    pc.readContract({ address: PERMIT2, abi: p2Abi, functionName: 'allowance', args: [owner, token, POSM] }),
  ]);
  const ok = erc >= max && p2 >= max && Number(exp) > Date.now() / 1000;
  console.log('approval', token.slice(0, 8), ok ? 'ok' : 'missing');
  if (!ok) needs.push(token);
}

let account = owner;
let wallet;
if (fork) {
  const raw = (m, p) => fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: m, params: p }) }).then((r) => r.json());
  await raw('anvil_impersonateAccount', [owner]);
  await raw('anvil_setBalance', [owner, '0x56BC75E2D63100000']);
  wallet = createWalletClient({ account: owner, chain, transport: http(rpc) });
  for (const token of needs) {
    const max = 2n ** 255n;
    await pc.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: token, abi: erc20, functionName: 'approve', args: [PERMIT2, max] }) });
    await pc.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: PERMIT2, abi: p2Abi, functionName: 'approve', args: [token, POSM, 2n ** 160n - 1n, 2 ** 47] }) });
  }
  if (needs.length) console.log('fork: approvals set for', needs.length, 'token(s)');
} else if (broadcast) {
  if (needs.length) throw new Error('approvals missing: the owner must approve Permit2 and the PositionManager first');
  const k = env[arg('key', 'DEPLOYER_PRIVATE_KEY')];
  if (!k) throw new Error('key not found in .env');
  const acct = privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`);
  if (acct.address.toLowerCase() !== owner.toLowerCase()) throw new Error(`key is ${acct.address}, owner is ${owner}`);
  wallet = createWalletClient({ account: acct, chain, transport: http(rpc) });
}

const before = await Promise.all([pk.currency0, pk.currency1].map((t) => pc.readContract({ address: t, abi: erc20, functionName: 'balanceOf', args: [owner] })));
const sim = await pc.simulateContract({ address: POSM, abi: posmAbi, functionName: 'modifyLiquidities', args: [data, deadline], account });
const gas = await pc.estimateContractGas({ address: POSM, abi: posmAbi, functionName: 'modifyLiquidities', args: [data, deadline], account });
const gasPrice = await pc.getGasPrice();
console.log('simulated ok | gas', gas.toString(), '| about', (Number(gas * gasPrice) / 1e18).toFixed(8), 'ETH at', Number(gasPrice) / 1e9, 'gwei');
if (!broadcast) { console.log('plan only: nothing sent'); process.exit(0); }

const hash = await wallet.writeContract(sim.request);
const rc = await pc.waitForTransactionReceipt({ hash });
console.log('sent', hash, rc.status);
const after = await Promise.all([pk.currency0, pk.currency1].map((t) => pc.readContract({ address: t, abi: erc20, functionName: 'balanceOf', args: [owner] })));
console.log('wallet change  USDG', human(after[0] - before[0], 6), 'stock', human(after[1] - before[1], 18));
const newId = nextId;
const [newLiq, [, ninfo]] = await Promise.all([
  pc.readContract({ address: POSM, abi: posmAbi, functionName: 'getPositionLiquidity', args: [newId] }),
  pc.readContract({ address: POSM, abi: posmAbi, functionName: 'getPoolAndPositionInfo', args: [newId] }),
]);
console.log('new NFT', newId.toString(), 'liquidity', newLiq.toString(), 'ticks', sgn(Number((ninfo >> 8n) & 0xffffffn)), sgn(Number((ninfo >> 32n) & 0xffffffn)));
const oldLeft = await pc.readContract({ address: POSM, abi: posmAbi, functionName: 'ownerOf', args: [tokenId] }).catch(() => 'burned');
console.log('old NFT', tokenId.toString(), oldLeft === 'burned' ? 'burned' : `still owned by ${oldLeft}`);
