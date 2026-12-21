#!/usr/bin/env node
// Three steps in a row, like the 18 Dec rebalance: (1) burn the old v7.1 NFT and take everything to the wallet,
// (2) buy some stock with USDG in the plain 0.01% NVDA/USDG pool on the canonical PoolManager,
// (3) mint a new NFT in the BELL pool, centred on --target-price, from what the wallet holds.
//
//   Fork rehearsal: node scripts/ops/rebalance-v7-swap.mjs --token 4528257 --target-price 139.45 --buy-usdg 20 --rpc http://127.0.0.1:8546 --fork --broadcast
//   Mainnet:        node scripts/ops/rebalance-v7-swap.mjs ... --key DEPLOYER_PRIVATE_KEY --broadcast   (only on the owner's go)
//   Without --broadcast it only prints the plan and the Quoter's price for the buy.
import { readFileSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, encodeFunctionData, http, parseAbi, encodeAbiParameters, parseAbiParameters, encodePacked, keccak256,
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
// Uniswap's official UniversalRouter on Robinhood Chain (developers.uniswap.org deployments page).
const UR = arg('router', '0x8876789976decbfcbbbe364623c63652db8c0904');
const QUOTER = '0x8dc178efb8111bb0973dd9d722ebeff267c98f94';
const STATE_VIEW = '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b';
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const ZERO = '0x0000000000000000000000000000000000000000';
const tokenId = BigInt(arg('token'));
const target = Number(arg('target-price'));
const halfWidth = Number(arg('half-width', '6')) / 100;
const buyUsdg = BigInt(Math.round(Number(arg('buy-usdg', '0')) * 1e6));
const minPriceCheck = Number(arg('max-avg-price', '150'));
// Where the stock is bought. v3 = the deep Uniswap v3 NVDA/USDG pool (0.05%, about $1.7M); v4 = the thin plain v4 pool used on 18 Dec.
const venue = arg('venue', 'v3');
const V3_POOL = arg('v3-pool', '0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3');
const V3_FEE = 500;
const SWAP_ROUTER02 = '0xcaf681a66d020601342297493863e78c959e5cb2';
const sr02Abi = parseAbi(['function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256 amountOut)']);
const rpc = arg('rpc', env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY);
const fork = flag('fork');
const broadcast = flag('broadcast');
if (!(target > 0)) throw new Error('--target-price (USDG per stock) is required');

const chain = { id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const pc = createPublicClient({ chain, transport: http(rpc, { timeout: 180000 }) });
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
const urAbi = parseAbi(['function execute(bytes,bytes[],uint256) payable']);
const quoterAbi = parseAbi(['function quoteExactInputSingle(((address,address,uint24,int24,address) poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData)) returns (uint256 amountOut,uint256 gasEstimate)']);

const sgn = (x) => (x >= 2 ** 23 ? x - 2 ** 24 : x);
const Q96 = 2 ** 96;
const sqrtAt = (tick) => 1.0001 ** (tick / 2);
const tickForPrice = (p) => Math.log(1e12 / p) / Math.log(1.0001);
const priceAtTick = (tick) => 1e12 / 1.0001 ** tick;
const human = (n, d) => Number(n) / 10 ** d;

const [owner, liq, [pk, info], nextId] = await Promise.all([
  pc.readContract({ address: POSM, abi: posmAbi, functionName: 'ownerOf', args: [tokenId] }),
  pc.readContract({ address: POSM, abi: posmAbi, functionName: 'getPositionLiquidity', args: [tokenId] }),
  pc.readContract({ address: POSM, abi: posmAbi, functionName: 'getPoolAndPositionInfo', args: [tokenId] }),
  pc.readContract({ address: POSM, abi: posmAbi, functionName: 'nextTokenId' }),
]);
const [usdgAddr, stockAddr] = [pk.currency0, pk.currency1];
const poolId = keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'), [pk.currency0, pk.currency1, pk.fee, pk.tickSpacing, pk.hooks]));
const [sqrtP, tick] = await pc.readContract({ address: STATE_VIEW, abi: svAbi, functionName: 'getSlot0', args: [poolId] });
const spacing = Number(pk.tickSpacing);
const oldLower = sgn(Number((info >> 8n) & 0xffffffn));
const oldUpper = sgn(Number((info >> 32n) & 0xffffffn));

// What the old NFT pays out at the current price, plus what the wallet already holds.
const sP = Number(sqrtP) / Q96;
const sA = sqrtAt(oldLower), sB = sqrtAt(oldUpper), L = Number(liq);
const amounts = (Lq, a, b) => (sP <= a ? [Lq * (1 / a - 1 / b), 0] : sP >= b ? [0, Lq * (b - a)] : [Lq * (1 / sP - 1 / b), Lq * (sP - a)]);
const [h0, h1] = amounts(L, sA, sB);
const [w0, w1] = await Promise.all([usdgAddr, stockAddr].map((t) => pc.readContract({ address: t, abi: erc20, functionName: 'balanceOf', args: [owner] })));
const totalUsdg = h0 + Number(w0);
const totalStock0 = h1 + Number(w1);

// The buy: priced by the canonical Quoter before anything is sent.
const swapKey = [usdgAddr, stockAddr, 100, 1, ZERO];
let boughtStock = 0n;
if (buyUsdg > 0n) {
  if (venue === 'v3') {
    // Deep pool: price impact of a few hundred dollars is tiny, so the estimate is the pool price less the fee; the on-chain minimum is 1% under it.
    const v3 = parseAbi(['function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)', 'function fee() view returns (uint24)', 'function token0() view returns (address)', 'function liquidity() view returns (uint128)']);
    const [slot, fee, t0, deep] = await Promise.all(['slot0', 'fee', 'token0', 'liquidity'].map((fn) => pc.readContract({ address: V3_POOL, abi: v3, functionName: fn })));
    if (t0.toLowerCase() !== usdgAddr.toLowerCase() || Number(fee) !== V3_FEE) throw new Error('v3 pool is not the expected USDG/stock pool at 0.05%');
    const raw = (Number(slot[0]) / Q96) ** 2;
    boughtStock = BigInt(Math.floor(Number(buyUsdg) * raw * (1 - V3_FEE / 1e6)));
    console.log('v3 pool liquidity', deep.toString(), 'pool price', (1e12 / raw).toFixed(2));
  } else {
    const { result } = await pc.simulateContract({ address: QUOTER, abi: quoterAbi, functionName: 'quoteExactInputSingle', args: [{ poolKey: swapKey, zeroForOne: true, exactAmount: buyUsdg, hookData: '0x' }] });
    boughtStock = result[0];
  }
  const avg = human(buyUsdg, 6) / human(boughtStock, 18);
  console.log(`quote (${venue}): ${human(buyUsdg, 6)} USDG -> ${human(boughtStock, 18).toFixed(4)} NVDA, average $${avg.toFixed(2)} (market about $${target})`);
  if (avg > minPriceCheck) throw new Error(`average price ${avg.toFixed(2)} is above --max-avg-price ${minPriceCheck}`);
}
const useUsdg = totalUsdg - Number(buyUsdg);
const useStock = totalStock0 + Number(boughtStock);

const newLower = Math.floor(tickForPrice(target * (1 + halfWidth)) / spacing) * spacing;
const newUpper = Math.ceil(tickForPrice(target * (1 - halfWidth)) / spacing) * spacing;
if (!(newLower < Number(tick) && Number(tick) < newUpper)) throw new Error(`current tick ${tick} is outside ${newLower}..${newUpper}`);
const nA = sqrtAt(newLower), nB = sqrtAt(newUpper);
const newL = BigInt(Math.floor(Math.min(useUsdg / (1 / sP - 1 / nB), useStock / (sP - nA)) * 0.998));
const [n0, n1] = amounts(Number(newL), nA, nB);
console.log('old NFT', tokenId.toString(), 'range', oldLower, oldUpper, 'L', liq.toString());
console.log('after burn   USDG', human(totalUsdg, 6).toFixed(2), 'stock', human(totalStock0, 18).toFixed(4));
console.log('after buy    USDG', human(useUsdg, 6).toFixed(2), 'stock', human(useStock, 18).toFixed(4));
console.log('new range', newLower, newUpper, `($${priceAtTick(newUpper).toFixed(2)} to $${priceAtTick(newLower).toFixed(2)})`, 'L', newL.toString(), `= ${(Number(newL) / L * 100).toFixed(0)}% of the old L`);
console.log('mints        USDG', human(Math.round(n0), 6).toFixed(2), 'stock', human(Math.round(n1), 18).toFixed(4));

if (!broadcast) { console.log('plan only: nothing sent'); process.exit(0); }

let wallet;
let signer = owner;
if (fork) {
  const raw = (m, p) => fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: m, params: p }) }).then((r) => r.json());
  await raw('anvil_impersonateAccount', [owner]);
  await raw('anvil_setBalance', [owner, '0x56BC75E2D63100000']);
  wallet = createWalletClient({ account: owner, chain, transport: http(rpc, { timeout: 180000 }) });
  await pc.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: usdgAddr, abi: erc20, functionName: 'approve', args: [SWAP_ROUTER02, 2n ** 255n] }) });
  for (const token of [usdgAddr, stockAddr]) {
    await pc.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: token, abi: erc20, functionName: 'approve', args: [PERMIT2, 2n ** 255n] }) });
    for (const spender of [POSM, UR]) {
      await pc.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: PERMIT2, abi: p2Abi, functionName: 'approve', args: [token, spender, 2n ** 160n - 1n, 2 ** 47] }) });
    }
  }
} else {
  const k = env[arg('key', 'DEPLOYER_PRIVATE_KEY')];
  if (!k) throw new Error('key not found in .env');
  const acct = privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`);
  if (acct.address.toLowerCase() !== owner.toLowerCase()) throw new Error(`key is ${acct.address}, owner is ${owner}`);
  wallet = createWalletClient({ account: acct, chain, transport: http(rpc, { timeout: 180000 }) });
  signer = acct;
  // The PositionManager needs both tokens through Permit2; the UniversalRouter needs only the USDG that is sold.
  const soon = Date.now() / 1000 + 3600;
  const missing = [];
  for (const [token, spender, label] of [[usdgAddr, POSM, 'USDG->PositionManager'], [stockAddr, POSM, 'NVDA->PositionManager'], ...(venue === 'v3' ? [] : [[usdgAddr, UR, 'USDG->UniversalRouter']])]) {
    const [erc, [pa, pe]] = await Promise.all([
      pc.readContract({ address: token, abi: erc20, functionName: 'allowance', args: [owner, PERMIT2] }),
      pc.readContract({ address: PERMIT2, abi: p2Abi, functionName: 'allowance', args: [owner, token, spender] }),
    ]);
    const ok = erc >= 2n ** 128n && pa >= 2n ** 100n && Number(pe) > soon;
    console.log('approval', label, ok ? 'ok' : 'missing or expired');
    if (!ok) missing.push([token, spender, erc]);
  }
  if (venue === 'v3') {
    const direct = await pc.readContract({ address: usdgAddr, abi: erc20, functionName: 'allowance', args: [owner, SWAP_ROUTER02] });
    const okDirect = direct >= buyUsdg;
    console.log('approval USDG->SwapRouter02', okDirect ? 'ok' : 'missing');
    if (!okDirect) {
      if (!flag('approve')) throw new Error('USDG is not approved for SwapRouter02: run again with --approve');
      const h = await wallet.writeContract({ address: usdgAddr, abi: erc20, functionName: 'approve', args: [SWAP_ROUTER02, buyUsdg] });
      console.log('approved USDG->SwapRouter02 (exact amount)', (await pc.waitForTransactionReceipt({ hash: h })).status);
    }
  }
  if (missing.length) {
    if (!flag('approve')) throw new Error('Permit2 approvals missing or expired (see above): run again with --approve to renew them (small transactions, no funds move)');
    for (const [token, spender, erc] of missing) {
      if (erc < 2n ** 128n) { const h = await wallet.writeContract({ address: token, abi: erc20, functionName: 'approve', args: [PERMIT2, 2n ** 255n] }); await pc.waitForTransactionReceipt({ hash: h }); }
      const h = await wallet.writeContract({ address: PERMIT2, abi: p2Abi, functionName: 'approve', args: [token, spender, 2n ** 160n - 1n, Math.floor(Date.now() / 1000) + 30 * 86400] });
      const r = await pc.waitForTransactionReceipt({ hash: h });
      console.log('approved', token.slice(0, 8), '->', spender.slice(0, 8), r.status);
    }
  }
}
const send = async (label, request) => { const hash = await wallet.writeContract(request); const rc = await pc.waitForTransactionReceipt({ hash }); console.log(label, hash, rc.status, 'gas', rc.gasUsed.toString()); if (rc.status !== 'success') throw new Error(`${label} failed`); };
const dl = () => BigInt(Math.floor(Date.now() / 1000) + 900);

// 1. burn the old NFT, take everything to the wallet.
{
  const burn = encodeAbiParameters(parseAbiParameters('uint256,uint128,uint128,bytes'), [tokenId, 0n, 0n, '0x']);
  const take = encodeAbiParameters(parseAbiParameters('address,address,address'), [usdgAddr, stockAddr, owner]);
  const data = encodeAbiParameters(parseAbiParameters('bytes,bytes[]'), [encodePacked(['uint8', 'uint8'], [0x03, 0x11]), [burn, take]]);
  const sim = await pc.simulateContract({ address: POSM, abi: posmAbi, functionName: 'modifyLiquidities', args: [data, dl()], account: signer });
  await send('1 burn', sim.request);
}
// 2. buy stock.
if (buyUsdg > 0n) {
  const minOut = venue === 'v3' ? (boughtStock * 990n) / 1000n : (boughtStock * 995n) / 1000n;
  if (venue === 'v3') {
    const sim = await pc.simulateContract({ address: SWAP_ROUTER02, abi: sr02Abi, functionName: 'exactInputSingle', args: [{ tokenIn: usdgAddr, tokenOut: stockAddr, fee: V3_FEE, recipient: owner, amountIn: buyUsdg, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }], account: signer });
    await send('2 buy (v3)', sim.request);
  } else {
  const swap = encodeAbiParameters(parseAbiParameters('((address,address,uint24,int24,address),bool,uint128,uint128,uint256,bytes)'), [[swapKey, true, buyUsdg, minOut, 0n, '0x']]);
  const settle = encodeAbiParameters(parseAbiParameters('address,uint128'), [usdgAddr, buyUsdg]);
  const takeAll = encodeAbiParameters(parseAbiParameters('address,uint128'), [stockAddr, minOut]);
  const v4 = encodeAbiParameters(parseAbiParameters('bytes,bytes[]'), [encodePacked(['uint8', 'uint8', 'uint8'], [0x06, 0x0c, 0x0f]), [swap, settle, takeAll]]);
  let sim;
  try { sim = await pc.simulateContract({ address: UR, abi: urAbi, functionName: 'execute', args: ['0x10', [v4], dl()], account: signer }); } catch (e) { console.log('SWAP_CALLDATA', encodeFunctionData({ abi: urAbi, functionName: 'execute', args: ['0x10', [v4], dl()] })); throw new Error('buy simulation failed: ' + (e.shortMessage || e.message).slice(0, 200)); }
  await send('2 buy', sim.request);
  }
}
// 3. mint the new NFT from what the wallet holds now.
{
  const [b0, b1] = await Promise.all([usdgAddr, stockAddr].map((t) => pc.readContract({ address: t, abi: erc20, functionName: 'balanceOf', args: [owner] })));
  const [sq2] = await pc.readContract({ address: STATE_VIEW, abi: svAbi, functionName: 'getSlot0', args: [poolId] });
  const s2 = Number(sq2) / Q96;
  const Lnow = BigInt(Math.floor(Math.min(Number(b0) / (1 / s2 - 1 / nB), Number(b1) / (s2 - nA)) * 0.998));
  const mint = encodeAbiParameters(
    parseAbiParameters('(address,address,uint24,int24,address),int24,int24,uint256,uint128,uint128,address,bytes'),
    [[pk.currency0, pk.currency1, pk.fee, pk.tickSpacing, pk.hooks], newLower, newUpper, Lnow, b0, b1, owner, '0x']);
  const c0 = encodeAbiParameters(parseAbiParameters('address'), [usdgAddr]);
  const c1 = encodeAbiParameters(parseAbiParameters('address'), [stockAddr]);
  const data = encodeAbiParameters(parseAbiParameters('bytes,bytes[]'), [encodePacked(['uint8', 'uint8', 'uint8'], [0x02, 0x12, 0x12]), [mint, c0, c1]]);
  const sim = await pc.simulateContract({ address: POSM, abi: posmAbi, functionName: 'modifyLiquidities', args: [data, dl()], account: signer });
  const mintHash = await wallet.writeContract(sim.request);
  const mintRc = await pc.waitForTransactionReceipt({ hash: mintHash });
  console.log('3 mint', mintHash, mintRc.status, 'gas', mintRc.gasUsed.toString());
  if (mintRc.status !== 'success') throw new Error('3 mint failed');
  // The new token id comes from the mint's own Transfer event: other people mint NFTs too, so nextTokenId read earlier can be wrong.
  const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const minted = mintRc.logs.find((l) => l.address.toLowerCase() === POSM.toLowerCase() && l.topics[0] === TRANSFER && BigInt(l.topics[1]) === 0n);
  const newTokenId = minted ? BigInt(minted.topics[3]) : nextId;
  const nl = await pc.readContract({ address: POSM, abi: posmAbi, functionName: 'getPositionLiquidity', args: [newTokenId] });
  const [a0, a1] = await Promise.all([usdgAddr, stockAddr].map((t) => pc.readContract({ address: t, abi: erc20, functionName: 'balanceOf', args: [owner] })));
  console.log('new NFT', newTokenId.toString(), 'L', nl.toString(), `= ${(Number(nl) / L * 100).toFixed(0)}% of the old L`, '| wallet left USDG', human(a0, 6).toFixed(2), 'stock', human(a1, 18).toFixed(4));
}
