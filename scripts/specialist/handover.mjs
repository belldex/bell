#!/usr/bin/env node
/**
 * One-off for the ANT test registry: the first Specialist wallet is spent (a wallet bonds once), so a second team wallet takes over.
 * Steps (each skipped if already done), from the first wallet: put the removed liquidity back into the position, then send the position,
 * the bond tokens and a little gas to the new wallet. Dry run unless --broadcast.
 *
 *   node scripts/specialist/handover.mjs --new-env SPECIALIST_2_PRIVATE_KEY --token 8 --restore 984885761370 [--broadcast]
 */
import { readFileSync, appendFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, parseAbiParameters, encodeAbiParameters, encodePacked, maxUint256, parseEther, parseUnits, formatUnits } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const broadcast = process.argv.includes('--broadcast');
const env = {};
for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, ''); }
const deploy = JSON.parse(readFileSync('evidence/deploy/specialist-4663-ant.json', 'utf8'));
const POSM = deploy.constructor.positionManager; const BELL = deploy.constructor.bell; const USDG = deploy.constructor.usdg;
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const rpc = env.RH_MAINNET_RPC_SECONDARY;
const pc = createPublicClient({ transport: http(rpc) });
const norm = (k) => (k.startsWith('0x') ? k : `0x${k}`);
const old = privateKeyToAccount(norm(env.LP_TEST_PRIVATE_KEY));
const newEnv = arg('new-env', 'SPECIALIST_2_PRIVATE_KEY');
if (!env[newEnv]) { if (!broadcast) { console.log(`(dry run) would generate ${newEnv}`); process.exit(0); } const k = generatePrivateKey(); appendFileSync('.env', `\n${newEnv}=${k}\n`); env[newEnv] = k; console.log(`generated ${newEnv} in .env`); }
const fresh = privateKeyToAccount(norm(env[newEnv]));
console.log('old', old.address, 'new', fresh.address);
const wc = createWalletClient({ account: old, transport: http(rpc) });
const erc = parseAbi(['function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
const p2 = parseAbi(['function approve(address,address,uint160,uint48)']);
const pm = parseAbi(['function ownerOf(uint256) view returns (address)', 'function getPositionLiquidity(uint256) view returns (uint128)', 'function getPoolAndPositionInfo(uint256) view returns ((address,address,uint24,int24,address),uint256)', 'function modifyLiquidities(bytes,uint256) payable', 'function transferFrom(address,address,uint256)']);
const wait = async (h, what) => { const r = await pc.waitForTransactionReceipt({ hash: h }); if (r.status !== 'success') throw new Error(`${what} reverted ${h}`); console.log(what, h); return r; };
const token = BigInt(arg('token', '8')); const restore = BigInt(arg('restore', '0'));
const [owner, liq, [poolKey]] = await Promise.all([pc.readContract({ address: POSM, abi: pm, functionName: 'ownerOf', args: [token] }), pc.readContract({ address: POSM, abi: pm, functionName: 'getPositionLiquidity', args: [token] }), pc.readContract({ address: POSM, abi: pm, functionName: 'getPoolAndPositionInfo', args: [token] })]);
console.log(`position ${token} owner ${owner} liquidity ${liq}; will add ${restore}`);
if (!broadcast) { console.log('DRY RUN OK. Add --broadcast.'); process.exit(0); }

if (owner.toLowerCase() === old.address.toLowerCase()) {
  if (restore > 0n && liq < 1_500_000_000_000n) {
    for (const t of [poolKey[0], poolKey[1]]) {
      if ((await pc.readContract({ address: t, abi: erc, functionName: 'allowance', args: [old.address, PERMIT2] })) < 2n ** 200n) await wait(await wc.writeContract({ address: t, abi: erc, functionName: 'approve', args: [PERMIT2, maxUint256] }), 'approve permit2');
      await wait(await wc.writeContract({ address: PERMIT2, abi: p2, functionName: 'approve', args: [t, POSM, 2n ** 159n, 2 ** 47] }), 'permit2 approve');
    }
    const actions = encodePacked(['uint8', 'uint8'], [0x00, 0x0d]);
    const inc = encodeAbiParameters(parseAbiParameters('uint256, uint256, uint128, uint128, bytes'), [token, restore, 2n ** 127n, 2n ** 127n, '0x']);
    const settle = encodeAbiParameters(parseAbiParameters('address, address'), [poolKey[0], poolKey[1]]);
    const unlock = encodeAbiParameters(parseAbiParameters('bytes actions, bytes[] params'), [actions, [inc, settle]]);
    const dl = BigInt(Math.floor(Date.now() / 1000) + 600);
    const sim = await pc.simulateContract({ address: POSM, abi: pm, functionName: 'modifyLiquidities', args: [unlock, dl], account: old });
    await wait(await wc.writeContract(sim.request), 'increase liquidity');
    console.log('liquidity now', await pc.readContract({ address: POSM, abi: pm, functionName: 'getPositionLiquidity', args: [token] }));
  }
  await wait(await wc.writeContract({ address: POSM, abi: pm, functionName: 'transferFrom', args: [old.address, fresh.address, token] }), 'transfer position');
}
const sendTok = async (t, amt, what) => { if (amt > 0n) await wait(await wc.writeContract({ address: t, abi: erc, functionName: 'transfer', args: [fresh.address, amt] }), what); };
const have = async (t) => pc.readContract({ address: t, abi: erc, functionName: 'balanceOf', args: [fresh.address] });
await sendTok(BELL, (await have(BELL)) >= parseEther('100') ? 0n : parseEther('100'), 'send 100 BELL');
await sendTok(USDG, (await have(USDG)) >= parseUnits('1', 6) ? 0n : parseUnits('1', 6), 'send 1 USDG');
if ((await pc.getBalance({ address: fresh.address })) < parseEther('0.00006')) await wait(await wc.sendTransaction({ to: fresh.address, value: parseEther('0.00008'), chain: null }), 'send gas');
console.log('new wallet', fresh.address, 'BELL', formatUnits(await have(BELL), 18), 'USDG', formatUnits(await have(USDG), 6), 'ETH', formatUnits(await pc.getBalance({ address: fresh.address }), 18));
