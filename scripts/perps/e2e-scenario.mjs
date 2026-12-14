// End-to-end test of BELL Perps on testnet, on an instance whose oracle this script drives.
// It reaches what real prices cannot trigger on demand: liquidation, the profit cap, the breaker and a
// quiet oracle and settlement, next to the everyday paths. It runs against the fast build
// (scripts/perps/build-fast.mjs), whose prints come every five minutes.
// Progress is in evidence/perps/e2e.json; run it again to resume.
import { readFile, writeFile } from 'node:fs/promises';
import { createPublicClient, createWalletClient, http, keccak256, parseAbi, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { runKeeper } from '../../workers/perps-keeper/src/keeper.mjs';

const env = Object.fromEntries(
  (await readFile('.env', 'utf8'))
    .split(/\r?\n/)
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^["']|["']$/g, '')]),
);
const deployment = JSON.parse(await readFile('evidence/perps/e2e-deployment.json', 'utf8'));
const FILE = 'evidence/perps/e2e.json';
const record = await readFile(FILE, 'utf8').then(JSON.parse, () => ({ steps: {}, checks: {}, prints: {}, keeper: {}, transactions: [] }));
const save = () => writeFile(FILE, `${JSON.stringify(record, null, 2)}\n`);

const rpc = env.RH_TESTNET_RPC_PRIMARY;
const chain = { id: 46630, name: 'testnet', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const client = createPublicClient({ chain, transport: http(rpc) });
const walletOf = (key) => createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(rpc) });
const alice = walletOf(env.DEPLOYER_PRIVATE_KEY); // LP, admin, guardian and oracle feeder of this instance
const bob = walletOf(env.LP_TEST_PRIVATE_KEY);
const CH = deployment.clearinghouse;
const SLOT = deployment.slotSeconds;
const STALE = 15 * 60;
const SETTLE = 60 * 60;
const SILENT = 3; // the market whose index stops
const SILENT_LAST_K = 4;
const H100 = 0;
const B200 = 1;
const R4090 = 2;
const usd = (n) => BigInt(Math.round(n * 1e6));

const abi = parseAbi([
  'function faucet()',
  'function approve(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
  'function assets() view returns (uint256)',
  'function insurance() view returns (uint256)',
  'function reserved() view returns (uint256)',
  'function requestDeposit(uint256) returns (uint256)',
  'function requestWithdraw(uint256) returns (uint256)',
  'function requestOpen(uint8,bool,uint256,uint256,uint256) returns (uint256)',
  'function requestClose(uint8,uint256) returns (uint256)',
  'function requestRemoveMargin(uint8,uint256) returns (uint256)',
  'function addMargin(uint8,uint256)',
  'function cancelOrder(uint256)',
  'function setOpenPaused(bool)',
  'function liquidate(address,uint8)',
  'function closeSettled(address,uint8)',
  'function marketCount() view returns (uint256)',
  'function nextOrderId() view returns (uint256)',
  'function escrowed() view returns (uint256)',
  'function totalClaimable() view returns (uint256)',
  'function pendingOrder(address,uint8) view returns (uint256)',
  'function order(uint256) view returns ((address owner, uint8 kind, uint8 marketId, bool isLong, uint64 slot, uint256 amount, uint256 size, uint256 limitPrice, uint256 openFee, uint256 execFee))',
  'function position(address,uint8) view returns ((bool isLong, uint16 maintenanceBps, uint256 units, uint256 notional, uint256 margin, int256 fundingOwed, uint256 borrowOwed, int256 fundingCheckpoint, uint256 borrowCheckpoint))',
  'function publish(bytes32,uint64,uint256,uint8,uint8)',
  'function addMarket((bytes32 indexId, uint16 maxLeverageX100, uint16 maintenanceBps, uint16 feeBps, uint16 liquidationBps, uint16 maxImpactBps, uint16 maxOiShareBps, uint32 maxFundingPpm, uint32 borrowBasePpm, uint32 borrowSlopePpm, uint96 minNotional, uint96 maxAccountNotional)) returns (uint8)',
  'function getSlot(bytes32,uint64) view returns (bool, uint256, uint8, uint32, uint64, uint8)',
  'error CapReached()',
  'error BadAmount()',
  'error MarketClosed()',
  'error PriceUnavailable()',
  'error NotCancellable()',
  'error Healthy()',
  'event OrderRefunded(uint256 indexed orderId, bytes32 reason)',
  'event LiquidityWithdrawn(address indexed provider, uint256 assets, uint256 shares, uint256 netAssets)',
  'event OrderExecuted(uint256 indexed orderId, address indexed executor, uint64 slot, uint256 price)',
  'event PositionLiquidated(address indexed owner, uint8 indexed marketId, uint256 price, int256 equity, uint256 returned, uint256 penalty)',
  'event PositionClosed(address indexed owner, uint8 indexed marketId, uint256 fraction, uint256 price, int256 pnl, int256 funding, uint256 borrow, uint256 payout, uint256 fee)',
]);

const read = (address, functionName, args = []) => client.readContract({ address, abi, functionName, args });
const stamp = () => new Date().toISOString();

async function send(wallet, label, address, functionName, args = []) {
  const { request } = await client.simulateContract({ account: wallet.account, address, abi, functionName, args });
  const hash = await wallet.writeContract(request);
  const receipt = await client.waitForTransactionReceipt({ hash });
  record.transactions.push({ at: stamp(), label, hash, status: receipt.status });
  console.log(stamp(), receipt.status, label, hash);
  await save();
  if (receipt.status !== 'success') throw new Error(`${label} failed`);
  return hash;
}

async function check(name, ok, detail) {
  record.checks[name] = { ok: Boolean(ok), detail, at: stamp() };
  console.log(stamp(), ok ? 'PASS' : 'FAIL', name, detail);
  await save();
}

/** Passes when the call is refused with exactly this error. */
async function refused(name, wallet, functionName, args, error) {
  if (record.checks[name]) return;
  try {
    await client.simulateContract({ account: wallet.account, address: CH, abi, functionName, args });
    await check(name, false, 'the call was accepted');
  } catch (failure) {
    const text = String(failure.message);
    await check(name, text.includes(error), text.includes(error) ? error : text.slice(0, 120));
  }
}

async function once(step, action) {
  if (record.steps[step]) return;
  await action();
  record.steps[step] = stamp();
  await save();
}

const position = (wallet, market) => read(CH, 'position', [wallet.account.address, market]);
const hasPending = (wallet, market) => read(CH, 'pendingOrder', [wallet.account.address, market]).then((id) => id !== 0n);
const slotOf = async (wallet, market) => {
  const id = await read(CH, 'pendingOrder', [wallet.account.address, market]);
  return Number((await read(CH, 'order', [id])).slot);
};

/** The scripted price of each market, `k` hours after the print the main positions filled at. */
const PATHS = [
  [4, 3.28, 2.69, 2.21], // H100 falls until a 2x long is liquidated
  [4, 4.78, 5.71, 6.83, 8.17], // B200 climbs past the profit cap in steps under the breaker
  [4, 5.6, 5.6], // 4090 jumps 40% at once
];
const priceAt = (market, slot) => {
  const k = record.openSlot ? Math.floor((slot - record.openSlot) / SLOT) : 0;
  const path = PATHS[market];
  return path[Math.min(Math.max(k, 0), path.length - 1)];
};

async function feed() {
  const now = Math.floor(Date.now() / 1000);
  const current = now - (now % SLOT);
  for (let m = 0; m < 3; m += 1) {
    const indexId = keccak256(toHex(deployment.markets[m]));
    for (let back = 3; back >= 1; back -= 1) {
      const slot = current - back * SLOT;
      const [done] = await read(deployment.oracle, 'getSlot', [indexId, BigInt(slot)]);
      if (done) continue;
      const price = priceAt(m, slot);
      await send(alice, `print ${deployment.markets[m]} ${new Date(slot * 1000).toISOString().slice(11, 16)} $${price}`, deployment.oracle, 'publish', [indexId, BigInt(slot), usd(price), 8, 3]);
      record.prints[`${m}:${slot}`] = price;
    }
  }
  // The fourth market prints until SILENT_LAST_K and then never again.
  if (!record.steps.silentMarket) return;
  const indexId = keccak256(toHex('GRI-A100'));
  for (let back = 3; back >= 1; back -= 1) {
    const slot = current - back * SLOT;
    if (record.openSlot && slot > record.openSlot + SILENT_LAST_K * SLOT) continue;
    const [done] = await read(deployment.oracle, 'getSlot', [indexId, BigInt(slot)]);
    if (done) continue;
    await send(alice, `print GRI-A100 ${new Date(slot * 1000).toISOString().slice(11, 16)} $2`, deployment.oracle, 'publish', [indexId, BigInt(slot), usd(2), 8, 3]);
  }
}

/** Highest k whose print is on chain for all three markets. */
function published() {
  if (!record.openSlot) return -1;
  let k = -1;
  while ([0, 1, 2].every((m) => record.prints[`${m}:${record.openSlot + (k + 1) * SLOT}`] !== undefined)) k += 1;
  return k;
}

async function books() {
  const [chBalance, escrowed, claimable, vaultBalance, assets, insurance, reserved] = await Promise.all([
    read(deployment.usdg, 'balanceOf', [CH]),
    read(CH, 'escrowed'),
    read(CH, 'totalClaimable'),
    read(deployment.usdg, 'balanceOf', [deployment.vault]),
    read(deployment.vault, 'assets'),
    read(deployment.vault, 'insurance'),
    read(deployment.vault, 'reserved'),
  ]);
  let margins = 0n;
  let notional = 0n;
  for (const wallet of [alice, bob]) {
    for (let m = 0; m < 4; m += 1) {
      if (m === SILENT && !record.steps.silentMarket) continue;
      const p = await position(wallet, m);
      margins += p.margin;
      notional += p.notional;
    }
  }
  const pendingOpen = await read(CH, 'nextOrderId').then(async (next) => {
    let sum = 0n;
    for (let id = next > 40n ? next - 40n : 1n; id < next; id += 1n) {
      const o = await read(CH, 'order', [id]);
      if (o.kind === 0 && !/^0x0{40}$/.test(o.owner)) sum += o.size;
    }
    return sum;
  });
  const ok = chBalance === margins + escrowed + claimable && vaultBalance === assets + insurance && reserved === notional + pendingOpen;
  record.books = { ok: ok && (record.books?.ok ?? true), checks: (record.books?.checks ?? 0) + 1, at: stamp() };
  if (!ok) await check('books balance', false, `ch ${chBalance} margins ${margins} escrow ${escrowed} vault ${vaultBalance}/${assets}+${insurance} reserved ${reserved}/${notional}+${pendingOpen}`);
}

async function events(eventName) {
  const logs = createPublicClient({ chain, transport: http(env.RH_TESTNET_RPC_SECONDARY) });
  const head = await logs.getBlockNumber();
  const found = [];
  for (let from = BigInt(deployment.deployBlock); from <= head; from += 50_000n) {
    const to = from + 49_999n < head ? from + 49_999n : head;
    found.push(...(await logs.getContractEvents({ address: CH, abi, eventName, fromBlock: from, toBlock: to })));
  }
  return found;
}
const reasonText = (bytes32) => Buffer.from(bytes32.slice(2), 'hex').toString().replace(/\0+$/, '');

async function advance() {
  await once('setup', async () => {
    for (const wallet of [alice, bob]) {
      await send(wallet, 'faucet', deployment.usdg, 'faucet');
      await send(wallet, 'faucet', deployment.usdg, 'faucet');
      await send(wallet, 'approve', deployment.usdg, 'approve', [CH, 2n ** 256n - 1n]);
    }
    await send(alice, 'approve vault shares', deployment.vault, 'approve', [CH, 2n ** 256n - 1n]);
  });
  await once('deposit', () => send(alice, 'LP deposit 800', CH, 'requestDeposit', [usd(800)]));
  if ((await read(deployment.vault, 'assets')) === 0n) return false;
  if (!record.checks['LP deposit executes at a print']) await check('LP deposit executes at a print', true, 'vault funded');

  // Refusals that need no waiting.
  await refused('order above the market cap is refused', alice, 'requestOpen', [H100, true, usd(250), usd(500), 0n], 'CapReached');
  await refused('leverage above 2x is refused', alice, 'requestOpen', [H100, true, usd(40), usd(100), 0n], 'BadAmount');
  await once('pause', async () => {
    await send(alice, 'guardian pauses new positions', CH, 'setOpenPaused', [true]);
    await refused('paused: new positions are refused', alice, 'requestOpen', [H100, true, usd(50), usd(100), 0n], 'MarketClosed');
    await send(alice, 'unpause', CH, 'setOpenPaused', [false]);
  });
  await once('cancel', async () => {
    const before = await read(deployment.usdg, 'balanceOf', [bob.account.address]);
    const insurance = await read(deployment.vault, 'insurance');
    await send(bob, 'request to be cancelled', CH, 'requestOpen', [H100, true, usd(10), usd(20), 0n]);
    const id = await read(CH, 'pendingOrder', [bob.account.address, H100]);
    await send(bob, 'cancel before the slot', CH, 'cancelOrder', [id]);
    const lost = before - (await read(deployment.usdg, 'balanceOf', [bob.account.address]));
    const gained = (await read(deployment.vault, 'insurance')) - insurance;
    await check('cancel returns margin and fee, keeps the execution fee', lost === 20_000n && gained === 20_000n, `trader -${lost}, insurance +${gained}`);
  });
  await once('limit', () => send(bob, 'open with a limit far below the print', CH, 'requestOpen', [H100, true, usd(10), usd(20), usd(3)]));

  // A fourth market whose index will stop, for the quiet-oracle and settlement cases.
  await once('silentMarket', async () => {
    const indexId = keccak256(toHex('GRI-A100'));
    if ((await read(CH, 'marketCount')) === BigInt(SILENT)) {
      await send(alice, 'add a fourth market', CH, 'addMarket', [{ indexId, maxLeverageX100: 200, maintenanceBps: 1000, feeBps: 10, liquidationBps: 100, maxImpactBps: 50, maxOiShareBps: 5000, maxFundingPpm: 1000, borrowBasePpm: 100, borrowSlopePpm: 400, minNotional: usd(2), maxAccountNotional: usd(1000) }]);
    }
    // A position can only be requested on a market that already has a print.
    const now = Math.floor(Date.now() / 1000);
    await send(alice, 'first print for the fourth market', deployment.oracle, 'publish', [indexId, BigInt(now - (now % SLOT) - SLOT), usd(2), 8, 3]);
  });

  // All positions should target the same print, so do not start just before a boundary.
  if (!record.steps.open && Math.floor(Date.now() / 1000) % SLOT > SLOT - 120) return false;
  await once('open', async () => {
    await send(alice, 'open long H100', CH, 'requestOpen', [H100, true, usd(50), usd(100), 0n]);
    await send(alice, 'open long B200', CH, 'requestOpen', [B200, true, usd(50), usd(100), 0n]);
    await send(alice, 'open short 4090', CH, 'requestOpen', [R4090, false, usd(50), usd(100), 0n]);
    await send(bob, 'open short B200', CH, 'requestOpen', [B200, false, usd(30), usd(60), 0n]);
    await send(bob, 'open long 4090', CH, 'requestOpen', [R4090, true, usd(30), usd(60), 0n]);
    await send(bob, 'open long on the market that will go quiet', CH, 'requestOpen', [SILENT, true, usd(30), usd(60), 0n]);
    record.openSlot = await slotOf(alice, H100);
  });
  await once('withdraw', async () => {
    const shares = await read(deployment.vault, 'balanceOf', [alice.account.address]);
    record.sharesBefore = String(shares);
    await send(alice, 'LP withdraws a quarter (10 minute delay in this build)', CH, 'requestWithdraw', [shares / 4n]);
    record.withdrawId = String((await read(CH, 'nextOrderId')) - 1n);
    await refused('a withdrawal cannot be cancelled', alice, 'cancelOrder', [BigInt(record.withdrawId)], 'NotCancellable');
  });
  const k = published();
  if (k < 0 || (await hasPending(alice, H100)) || (await hasPending(bob, R4090) && !record.steps.breakerOpen)) return false;

  await once('margin', async () => {
    await check('positions fill at the scripted print', (await position(alice, B200)).units > 0n, `k=${published()}`);
    await send(alice, 'add 5 margin on B200', CH, 'addMargin', [B200, usd(5)]);
    await send(alice, 'request margin removal on B200', CH, 'requestRemoveMargin', [B200, usd(5)]);
  });

  if (k === 1) {
    await refused('a 40% jump blocks liquidation until the next print', alice, 'liquidate', [alice.account.address, R4090], 'PriceUnavailable');
  }
  if (k >= 1 && !(await hasPending(bob, R4090))) {
    await once('breakerOpen', async () => {
      await send(bob, 'open during the jump (expected to be refused)', CH, 'requestOpen', [R4090, true, usd(10), usd(20), 0n]);
    });
  }
  if (record.steps.margin && !(await hasPending(alice, B200)) && (await position(alice, B200)).units > 0n && k >= 2) {
    await once('partial', () => send(alice, 'close a quarter of B200', CH, 'requestClose', [B200, 250_000_000_000_000_000n]));
  }
  if (k >= 2 && record.steps.breakerOpen && !(await hasPending(bob, R4090)) && (await position(bob, R4090)).units > 0n) {
    await once('increase', () => send(bob, 'increase long 4090', CH, 'requestOpen', [R4090, true, usd(30), usd(60), 0n]));
  }
  if (k >= 4 && record.steps.increase && !(await hasPending(bob, R4090))) {
    await once('closeRest', async () => {
      await check('a position can be increased', (await position(bob, R4090)).notional === usd(120), `notional ${(await position(bob, R4090)).notional}`);
      await send(bob, 'close all 4090', CH, 'requestClose', [R4090, 10n ** 18n]);
    });
  }
  if (!record.steps.closeRest || (await hasPending(bob, R4090))) return false;
  if ((await position(alice, B200)).units > 0n) return false;

  // Second pass, now that the big positions are gone: the accepted side of the two refusals above.
  await once('spareOpen', () => send(alice, 'open H100 with margin to spare', CH, 'requestOpen', [H100, true, usd(60), usd(100), 0n]));
  if (!(await hasPending(alice, H100)) && (await position(alice, H100)).units > 0n) {
    await once('spareRemove', async () => {
      record.marginBefore = String((await position(alice, H100)).margin);
      await send(alice, 'request margin removal', CH, 'requestRemoveMargin', [H100, usd(5)]);
    });
  }
  if (record.steps.spareRemove && !record.steps.spareClose && !(await hasPending(alice, H100))) {
    const left = (await position(alice, H100)).margin;
    await check('margin can be removed while leverage stays within 2x', left === BigInt(record.marginBefore) - usd(5), `${record.marginBefore} to ${left}`);
    await once('spareClose', () => send(alice, 'close H100 by order', CH, 'requestClose', [H100, 10n ** 18n]));
  }
  if (record.steps.spareClose && !(await hasPending(alice, H100))) {
    if (!record.checks['a full close by order empties the position']) await check('a full close by order empties the position', (await position(alice, H100)).units === 0n, 'units 0');
  }
  await once('withdrawAgain', async () => {
    const shares = await read(deployment.vault, 'balanceOf', [alice.account.address]);
    await send(alice, 'LP withdraws a quarter again', CH, 'requestWithdraw', [shares / 4n]);
    record.withdrawId = String((await read(CH, 'nextOrderId')) - 1n);
  });

  if (!record.checks['LP withdrawal pays out after its delay']) {
    const order = await read(CH, 'order', [BigInt(record.withdrawId)]);
    if (/^0x0{40}$/.test(order.owner)) {
      const paid = (await events('LiquidityWithdrawn')).at(-1);
      await check('LP withdrawal pays out after its delay', Boolean(paid) && paid.args.assets > 0n, `USDG ${paid?.args.assets}`);
    }
  }

  const quietAt = record.openSlot + (SILENT_LAST_K + 1) * SLOT + STALE;
  if (Date.now() / 1000 > quietAt + 30 && !record.checks['quiet oracle: liquidation is refused']) {
    await refused('quiet oracle: new positions are refused', alice, 'requestOpen', [SILENT, true, usd(50), usd(100), 0n], 'PriceUnavailable');
    await refused('quiet oracle: liquidation is refused', alice, 'liquidate', [bob.account.address, SILENT], 'PriceUnavailable');
  }
  // The keeper settles the market once it has been quiet long enough; then the trader takes the margin.
  if (Date.now() / 1000 > record.openSlot + (SILENT_LAST_K + 1) * SLOT + SETTLE + 60 && (await position(bob, SILENT)).units > 0n) {
    const margin = (await position(bob, SILENT)).margin;
    const before = await read(deployment.usdg, 'balanceOf', [bob.account.address]);
    await send(bob, 'close on the settled market', CH, 'closeSettled', [bob.account.address, SILENT]);
    const got = (await read(deployment.usdg, 'balanceOf', [bob.account.address])) - before;
    await check('settled market returns margin less what is owed, at no price', got > 0n && got <= margin, `margin ${margin}, received ${got}`);
  }

  await once('summary', async () => {
    const liquidated = await events('PositionLiquidated');
    const closed = await events('PositionClosed');
    const refunds = (await events('OrderRefunded')).map((e) => reasonText(e.args.reason));
    const who = (e) => `${e.args.owner.toLowerCase()}:${e.args.marketId}`;
    const has = (list, wallet, market) => list.some((e) => who(e) === `${wallet.account.address.toLowerCase()}:${market}`);
    await check('limit price refunds instead of filling', refunds.includes('LIMIT'), refunds.join(','));
    await check('breaker refunds an open after a jump', refunds.includes('BREAKER'), refunds.join(','));
    await check('long liquidated after a fall', has(liquidated, alice, H100), `${liquidated.length} liquidations`);
    await check('short liquidated after a rise', has(liquidated, alice, R4090) && has(liquidated, bob, B200), `${liquidated.length} liquidations`);
    await check('liquidation returns the remainder', liquidated.every((e) => e.args.equity <= 0n || e.args.returned > 0n), liquidated.map((e) => String(e.args.returned)).join(','));
    const b200 = closed.filter((e) => who(e) === `${alice.account.address.toLowerCase()}:${B200}`);
    await check('partial close, then the profit cap closes the rest', b200.length === 2, `${b200.length} closes, pnl ${b200.map((e) => String(e.args.pnl)).join(',')}`);
    const last = b200.at(-1);
    await check('profit stops at the position size', last && last.args.payout <= usd(55) + usd(75), `payout ${last?.args.payout}`);
  });
  return ['margin can be removed while leverage stays within 2x', 'a full close by order empties the position', 'LP withdrawal pays out after its delay', 'quiet oracle: new positions are refused', 'settled market returns margin less what is owed, at no price'].every((name) => record.checks[name]);
}

const deadline = Date.now() + 6 * 3600_000;
while (Date.now() < deadline) {
  try {
    await feed();
    const result = await runKeeper({ deployment, rpc, logRpc: env.RH_TESTNET_RPC_SECONDARY, privateKey: env.PERPS_KEEPER_PRIVATE_KEY, state: record.keeper });
    record.keeper = result.state;
    record.keeperGas = String(result.gas);
    for (const entry of result.log) {
      record.transactions.push({ at: stamp(), ...entry });
      console.log(stamp(), entry.status, entry.label, entry.hash);
    }
    const done = await advance();
    await books();
    await save();
    if (done) {
      await check('books balance after every step', record.books.ok, `${record.books.checks} checks`);
      record.completedAt = stamp();
      await save();
      console.log('end-to-end complete');
      break;
    }
  } catch (error) {
    console.log(stamp(), 'retry after:', String(error.shortMessage ?? error.message).slice(0, 200));
  }
  if (process.argv.includes('--once')) break;
  await new Promise((done) => setTimeout(done, 30_000));
}
