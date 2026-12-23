// BELL Perps keeper. Everything it calls is permissionless, so if it stops anyone can do the same.
// It delivers Siliqua's signed fast values when something needs them, then fills orders, liquidates,
// closes capped positions and settles quiet markets.
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export const clearinghouseAbi = parseAbi([
  'struct MarketConfig { bytes32 indexId; uint16 maxLeverageX100; uint16 maintenanceBps; uint16 feeBps; uint16 liquidationBps; uint16 maxImpactBps; uint16 maxOiShareBps; uint32 maxFundingPpm; uint32 borrowBasePpm; uint32 borrowSlopePpm; uint96 minNotional; uint96 maxAccountNotional; }',
  'struct MarketState { uint256 longNotional; uint256 shortNotional; uint256 longUnits; uint256 shortUnits; uint256 margin; uint256 pendingNotional; int256 cumFundingLong; int256 cumFundingShort; uint256 cumBorrow; uint64 lastAccrual; bool settled; }',
  'function market(uint8) view returns (MarketConfig, MarketState)',
  'function nextOrderId() view returns (uint256)',
  'function marketCount() view returns (uint256)',
  'function order(uint256) view returns ((address owner, uint8 kind, uint8 marketId, bool isLong, uint64 slot, uint256 amount, uint256 size, uint256 limitPrice, uint256 openFee, uint256 execFee))',
  'function position(address,uint8) view returns ((bool isLong, uint16 maintenanceBps, uint256 units, uint256 notional, uint256 margin, int256 fundingOwed, uint256 borrowOwed, int256 fundingCheckpoint, uint256 borrowCheckpoint))',
  'function executeOrder(uint256)',
  'function expireOrder(uint256)',
  'function liquidate(address,uint8)',
  'function closeCapped(address,uint8)',
  'function triggerSettlement(uint8)',
  'event PositionChanged(address indexed owner, uint8 indexed marketId, bool isLong, uint256 units, uint256 notional, uint256 margin)',
]);

const oracleAbi = parseAbi([
  'struct Report { uint256 value; uint8 sources; uint32 methodologyVersion; bytes signature; }',
  'function getSlot(bytes32,uint64) view returns (bool, uint256, uint8, uint32, uint64, uint8)',
  'function latest(bytes32) view returns (uint64, uint256)',
  'function submit(bytes32 indexId, uint64 observedAt, Report[] reports)',
]);

export const FAST_API = 'https://api.siliqua.tech/v1/indexes';
const LOG_CHUNK = 50_000n;
const MAX_CHUNKS_PER_RUN = 20;
const ORDER_LOOKBACK = 100n;
// Gas is spent only when a value matters: for a waiting order at once, for open positions when the price
// moved or after half an hour, and otherwise every 2 h 50 min, inside the three hours after which new orders are refused.
const MOVE_BPS = 50n;
const OPEN_EVERY = 1800n;
const IDLE_EVERY = 10200n;

/**
 * @param {object} o
 * @param {object} o.deployment  contents of evidence/deploy/perps-*.json
 * @param {string} o.rpc         RPC of the chain BELL Perps runs on
 * @param {string} [o.logRpc]    RPC used for log scans, when the main one limits the range
 * @param {`0x${string}`} o.privateKey
 * @param {{clearinghouse?: string, cursor?: string, positions?: string[]}} o.state  persisted between runs
 */
export async function runKeeper({ deployment, rpc, logRpc, privateKey, state = {} }) {
  const chain = {
    id: deployment.chainId,
    name: `chain ${deployment.chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  };
  const account = privateKeyToAccount(privateKey);
  // Batched, because a Worker may only make so many requests in one run.
  const client = createPublicClient({ chain, transport: http(rpc, { batch: true }) });
  const wallet = createWalletClient({ account, chain, transport: http(rpc) });
  const log = [];
  const now = (await client.getBlock()).timestamp;
  const slotSeconds = BigInt(deployment.slotSeconds);
  const ch = deployment.clearinghouse;
  const read = (functionName, args = []) => client.readContract({ address: ch, abi: clearinghouseAbi, functionName, args });

  // Sends only what a simulation says would succeed.
  async function attempt(label, address, abi, functionName, args) {
    let request;
    try {
      ({ request } = await client.simulateContract({ account, address, abi, functionName, args }));
    } catch {
      return false;
    }
    const hash = await wallet.writeContract(request);
    const receipt = await client.waitForTransactionReceipt({ hash });
    log.push({ label, hash, status: receipt.status });
    return receipt.status === 'success';
  }

  const next = await read('nextOrderId');
  const ids = [];
  for (let id = next > ORDER_LOOKBACK ? next - ORDER_LOOKBACK : 1n; id < next; id += 1n) ids.push(id);
  const found = await Promise.all(ids.map(async (id) => ({ id, ...(await read('order', [id])) })));
  const orders = found.filter((order) => !/^0x0{40}$/i.test(order.owner));
  const marketCount = Number(await read('marketCount'));

  // Remember every account that ever held a position, then check the ones that still do.
  const logs = createPublicClient({ chain, transport: http(logRpc ?? rpc) });
  // What was remembered about another deployment says nothing about this one.
  const kept = state.clearinghouse === ch ? state : {};
  const positions = new Set(kept.positions ?? []);
  const head = await client.getBlockNumber();
  let from = BigInt(kept.cursor ?? deployment.deployBlock);
  for (let i = 0; i < MAX_CHUNKS_PER_RUN && from <= head; i += 1) {
    const to = from + LOG_CHUNK - 1n < head ? from + LOG_CHUNK - 1n : head;
    const events = await logs.getContractEvents({ address: ch, abi: clearinghouseAbi, eventName: 'PositionChanged', fromBlock: from, toBlock: to });
    for (const event of events) positions.add(`${event.args.owner}:${event.args.marketId}`);
    from = to + 1n;
  }

  // Deliver prices first, so that the orders below can fill in the same run.
  for (let market = 0; market < Math.min(marketCount, deployment.markets.length); market += 1) {
    try {
      const [config, totals] = await read('market', [market]);
      if (totals.settled) continue;
      const slug = deployment.markets[market].slice(4).toLowerCase();
      const feed = await (await fetch(`${FAST_API}/${slug}/fast`)).json();
      const reports = (feed.reports ?? []).filter((report) => report.included);
      if (feed.status !== 'live' || reports.length < 2) continue;
      const observedAt = BigInt(Date.parse(reports[0].observedAt) / 1000);
      const slot = observedAt - (observedAt % slotSeconds);
      const [published] = await client.readContract({ address: deployment.oracle, abi: oracleAbi, functionName: 'getSlot', args: [config.indexId, slot] });
      if (published) continue;
      const [latestSlot, latestValue] = await client.readContract({ address: deployment.oracle, abi: oracleAbi, functionName: 'latest', args: [config.indexId] });
      const exposed = totals.longNotional + totals.shortNotional > 0n;
      // A vault order is valued at the print of every market with open positions.
      const waiting = orders.some((o) => o.slot <= slot && (o.kind <= 2 ? o.marketId === market : exposed));
      const value = BigInt(feed.valueMicroUsd);
      const moved = latestValue === 0n || (value > latestValue ? value - latestValue : latestValue - value) * 10_000n > latestValue * MOVE_BPS;
      const age = slot - latestSlot;
      if (!(waiting || age >= IDLE_EVERY || (exposed && (moved || age >= OPEN_EVERY)))) continue;
      const signed = reports
        .slice()
        .sort((a, b) => (BigInt(a.operator) < BigInt(b.operator) ? -1 : 1))
        .map((r) => ({ value: BigInt(r.valueMicroUsd), sources: r.sources, methodologyVersion: r.methodologyVersion, signature: r.signature }));
      await attempt(`price ${slug} ${new Date(Number(slot) * 1000).toISOString().slice(11, 16)}`, deployment.oracle, oracleAbi, 'submit', [config.indexId, observedAt, signed]);
    } catch (error) {
      // One market's feed must not stop the others.
      log.push({ label: `feed ${deployment.markets[market]}: ${String(error.message).slice(0, 80)}`, status: 'skipped' });
    }
  }

  for (const order of orders) {
    if (now < order.slot + slotSeconds) continue;
    if (!(await attempt(`execute ${order.id}`, ch, clearinghouseAbi, 'executeOrder', [order.id]))) {
      await attempt(`expire ${order.id}`, ch, clearinghouseAbi, 'expireOrder', [order.id]);
    }
  }

  for (const key of positions) {
    const [owner, market] = key.split(':');
    const args = [owner, Number(market)];
    const position = await read('position', args);
    if (position.units === 0n) {
      positions.delete(key);
      continue;
    }
    if (!(await attempt(`liquidate ${key}`, ch, clearinghouseAbi, 'liquidate', args))) {
      await attempt(`close capped ${key}`, ch, clearinghouseAbi, 'closeCapped', args);
    }
  }

  // Asked from the chain, so a market added later is settled without redeploying the keeper.
  for (let market = 0; market < marketCount; market += 1) {
    await attempt(`settle market ${market}`, ch, clearinghouseAbi, 'triggerSettlement', [market]);
  }

  const gas = await client.getBalance({ address: account.address });
  return { log, gas, state: { clearinghouse: ch, cursor: from.toString(), positions: [...positions] } };
}
