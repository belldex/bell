#!/usr/bin/env node
/**
 * Pays the NVDA reward pool its published share of the Upstairs fees on NVDA. Dry run unless --broadcast.
 *
 * The rule, printed on bellstocks.tech/specialist: SHARE_BPS (default 5000, one half) of every fee the UpstairsSettlement charged on NVDA block prints
 * since the registry was deployed goes to the reward pool. The fee recipient is a team wallet, so this is a team payment on a public rule, not an
 * automatic onchain split. The script is idempotent: it compares the share owed with what this wallet has already put in through `fund`, and tops up
 * only the difference. Anyone can recompute the same two numbers from chain events.
 *
 *   node scripts/specialist/fund-share.mjs [--share-bps 5000] [--broadcast]
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, parseAbiItem, formatUnits, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const broadcast = process.argv.includes('--broadcast');
const env = {};
try { for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, ''); } } catch { /* CI */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;

const SHARE_BPS = BigInt(arg('share-bps', '5000'));
const deploy = JSON.parse(readFileSync(`evidence/deploy/specialist-4663-${arg('label', 'test')}.json`, 'utf8'));
const up = JSON.parse(readFileSync('evidence/deploy/upstairs-4663.json', 'utf8'));
const R = getAddress(deploy.contract); const U = getAddress(up.contract); const USDG = deploy.constructor.usdg;
const NVDA = getAddress(arg('stock-token', '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC'));
const STOCK = deploy.constructor.stocks[0].stockId;
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
const pc = createPublicClient({ transport: http(rpc) });
const key = env.RH_MAINNET_DEPLOYER_PRIVATE_KEY;
const me = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);

const fromBlock = BigInt(deploy.block);
const head = await pc.getBlockNumber();
const fees = []; const funded = [];
const print = parseAbiItem('event BlockPrint(address indexed stockToken, address indexed maker, address indexed taker, bool makerSells, uint256 stockAmount, uint256 price, uint256 referencePrice, uint8 session, uint256 feeUsdg)');
const fundEv = parseAbiItem('event RewardPoolFunded(bytes32 indexed stock, address indexed from, uint256 usdg)');
for (let a = fromBlock; a <= head; a += 400_000n) {
  const b = a + 399_999n > head ? head : a + 399_999n;
  fees.push(...await pc.getLogs({ address: U, event: print, args: { stockToken: NVDA }, fromBlock: a, toBlock: b }));
  funded.push(...await pc.getLogs({ address: R, event: fundEv, args: { stock: STOCK, from: me.address }, fromBlock: a, toBlock: b }));
}
const feeTotal = fees.reduce((s, l) => s + l.args.feeUsdg, 0n);
const owed = (feeTotal * SHARE_BPS) / 10_000n;
const paid = funded.reduce((s, l) => s + l.args.usdg, 0n);
const topUp = owed > paid ? owed - paid : 0n;
console.log(JSON.stringify({ registry: R, upstairs: U, prints: fees.length, feesUsdg: formatUnits(feeTotal, 6), shareBps: String(SHARE_BPS), owedUsdg: formatUnits(owed, 6), alreadyFundedUsdg: formatUnits(paid, 6), topUpUsdg: formatUnits(topUp, 6) }, null, 2));
if (topUp === 0n) process.exit(0);

const ERC = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)']);
const REG = parseAbi(['function fund(bytes32,uint256)']);
const bal = await pc.readContract({ address: USDG, abi: ERC, functionName: 'balanceOf', args: [me.address] });
if (bal < topUp) { console.log(`wallet holds ${formatUnits(bal, 6)} USDG, needs ${formatUnits(topUp, 6)}: nothing sent`); process.exit(broadcast ? 1 : 0); }
if (!broadcast) { console.log('dry run: would call fund'); process.exit(0); }
const wc = createWalletClient({ account: me, transport: http(rpc) });
if ((await pc.readContract({ address: USDG, abi: ERC, functionName: 'allowance', args: [me.address, R] })) < topUp) {
  await pc.waitForTransactionReceipt({ hash: await wc.writeContract({ address: USDG, abi: ERC, functionName: 'approve', args: [R, topUp], gas: 120_000n }) });
}
const sim = await pc.simulateContract({ address: R, abi: REG, functionName: 'fund', args: [STOCK, topUp], account: me });
const hash = await wc.writeContract({ ...sim.request, gas: 200_000n });
const r = await pc.waitForTransactionReceipt({ hash });
console.log('fund', hash, r.status);
