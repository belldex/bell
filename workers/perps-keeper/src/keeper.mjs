// BELL Perps keeper. Everything it calls is permissionless, so if it stops anyone can do the same.
// On testnet it also copies mainnet GRI prints into the mirror oracle.
import { createPublicClient, createWalletClient, http, keccak256, parseAbi, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export const clearinghouseAbi = parseAbi([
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
  'function getSlot(bytes32,uint64) view returns (bool, uint256, uint8, uint32, uint64, uint8)',
  'function publish(bytes32,uint64,uint256,uint8,uint8)',
]);

const LOG_CHUNK = 50_000n;
const MAX_CHUNKS_PER_RUN = 20;
const ORDER_LOOKBACK = 100n;

/**
 * @param {object} o
 * @param {object} o.deployment  contents of evidence/deploy/perps-*.json
 * @param {string} o.rpc         RPC of the chain BELL Perps runs on
 * @param {string} [o.logRpc]    RPC used for log scans, when the main one limits the range
 * @param {string} [o.mainnetRpc] set to mirror mainnet prints into the testnet oracle
 * @param {`0x${string}`} o.privateKey
 * @param {{cursor?: string, positions?: string[]}} o.state  persisted between runs
 */
export async function runKeeper({ deployment, rpc, logRpc, mainnetRpc, privateKey, state = {} }) {
  const chain = {
    id: deployment.chainId,
    name: `chain ${deployment.chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  };
  const account = privateKeyToAccount(privateKey);
  const client = createPublicClient({ chain, transport: http(rpc) });
  const wallet = createWalletClient({ account, chain, transport: http(rpc) });
  const log = [];
  const now = (await client.getBlock()).timestamp;
  // Hourly on every real deployment; a test build may print faster.
  const slotSeconds = BigInt(deployment.slotSeconds ?? 3600);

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

  if (mainnetRpc) {
    const source = createPublicClient({ transport: http(mainnetRpc) });
    const currentSlot = now - (now % slotSeconds);
    for (const name of deployment.markets) {
      const indexId = keccak256(toHex(name));
      // The mirror accepts a slot from its end until three hours later.
      for (let back = 3n; back >= 1n; back -= 1n) {
        const slot = currentSlot - back * slotSeconds;
        const args = [indexId, slot];
        const mine = await client.readContract({ address: deployment.oracle, abi: oracleAbi, functionName: 'getSlot', args });
        if (mine[0]) continue;
        const real = await source.readContract({ address: deployment.mainnetOracle, abi: oracleAbi, functionName: 'getSlot', args });
        if (!real[0]) continue;
        await attempt(`mirror ${name} ${slot}`, deployment.oracle, oracleAbi, 'publish', [indexId, slot, real[1], real[2], real[5]]);
      }
    }
  }

  const ch = deployment.clearinghouse;
  const next = await client.readContract({ address: ch, abi: clearinghouseAbi, functionName: 'nextOrderId' });
  for (let id = next > ORDER_LOOKBACK ? next - ORDER_LOOKBACK : 1n; id < next; id += 1n) {
    const order = await client.readContract({ address: ch, abi: clearinghouseAbi, functionName: 'order', args: [id] });
    if (/^0x0{40}$/i.test(order.owner) || now < order.slot + slotSeconds) continue;
    if (!(await attempt(`execute ${id}`, ch, clearinghouseAbi, 'executeOrder', [id]))) {
      await attempt(`expire ${id}`, ch, clearinghouseAbi, 'expireOrder', [id]);
    }
  }

  // Remember every account that ever held a position, then check the ones that still do.
  const logs = createPublicClient({ chain, transport: http(logRpc ?? rpc) });
  const positions = new Set(state.positions ?? []);
  const head = await client.getBlockNumber();
  let from = BigInt(state.cursor ?? deployment.deployBlock);
  for (let i = 0; i < MAX_CHUNKS_PER_RUN && from <= head; i += 1) {
    const to = from + LOG_CHUNK - 1n < head ? from + LOG_CHUNK - 1n : head;
    const found = await logs.getContractEvents({ address: ch, abi: clearinghouseAbi, eventName: 'PositionChanged', fromBlock: from, toBlock: to });
    for (const event of found) positions.add(`${event.args.owner}:${event.args.marketId}`);
    from = to + 1n;
  }

  for (const key of positions) {
    const [owner, market] = key.split(':');
    const args = [owner, Number(market)];
    const position = await client.readContract({ address: ch, abi: clearinghouseAbi, functionName: 'position', args });
    if (position.units === 0n) {
      positions.delete(key);
      continue;
    }
    if (!(await attempt(`liquidate ${key}`, ch, clearinghouseAbi, 'liquidate', args))) {
      await attempt(`close capped ${key}`, ch, clearinghouseAbi, 'closeCapped', args);
    }
  }

  // Asked from the chain, so a market added later is settled without redeploying the keeper.
  const marketCount = Number(await client.readContract({ address: ch, abi: clearinghouseAbi, functionName: 'marketCount' }));
  for (let market = 0; market < marketCount; market += 1) {
    await attempt(`settle market ${market}`, ch, clearinghouseAbi, 'triggerSettlement', [market]);
  }

  const gas = await client.getBalance({ address: account.address });
  return { log, gas, state: { cursor: from.toString(), positions: [...positions] } };
}
