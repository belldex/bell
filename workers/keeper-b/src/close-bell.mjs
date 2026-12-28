/**
 * Closing Bell + v6 Nest close-window keeper, run from Cloudflare.
 * `bell-keeper-b` calls it every minute through a service binding. It acts only on dates in CLOSE_DAYS
 * or on market days in recurring mode. Recurring mode simulates unless explicitly enabled.
 *
 * Pre-window: activates calendars, arms closing auctions, and prepares token allowances.
 * In-window (15:50-16:00 ET): submits v5 orders, ANT counterparty sell (except NEST_FALLBACK_ANT_DAYS),
 *   NestCloseRouter.submitBatch batches for NVDA & ANT, and TWAP samples (up to 2 txs/tick).
 * Post-close: settles auctions, runs NestCloseRouter.distributeBatch, claims deployer payouts,
 *   and records Specialist D3 close duty.
 */
import { createPublicClient, createWalletClient, http, parseAbi, parseUnits, formatUnits, keccak256, stringToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { buildCalendarActivation } from './calendar-maintenance.mjs';
import { buildAntUpdate } from './ant-update.mjs';
import { orderNests } from './nest-order.mjs';
import { EARLY_CLOSES, HOLIDAYS, etWallTimeToUnix } from '../../../scripts/calendar/et-market-calendar.mjs';
import deploy from '../../../evidence/v5/deploy.json' with { type: 'json' };
import nestDeploy from '../../../evidence/nest/deploy-v61.json' with { type: 'json' };
import specialist from '../../../evidence/v5/specialist-v2-4663-v5test.json' with { type: 'json' };
import rootsNvda from '../../../evidence/deploy/calendar-roots-NVDA.json' with { type: 'json' };
import rootsAnt from '../../../evidence/deploy/calendar-roots-ANT.json' with { type: 'json' };

const AUCTION = parseAbi([
  'function armNext() returns (bool)',
  'function sample()',
  'function settle()',
  'function submitOrder(bool,uint128,uint160) returns (uint32)',
  'function claimUnfilled(uint64,uint32)',
  'function cycleId() view returns (uint64)',
  'function cycleTradingDay(uint64) view returns (uint32)',
  'function closeTime() view returns (uint64)',
  'function currentStage() view returns (uint8)',
  'function cycleSummary(uint64) view returns (uint64,uint64,uint8,uint160,uint128,bool)',
  'function cycleOrderCount(uint64) view returns (uint32)',
  'function cycleOrderId(uint64,uint32) view returns (uint32)',
  'function order(uint32) view returns (address,uint128,uint160,uint64,bool,bool,bool)',
  'function sampleCount(uint64) view returns (uint256)',
  'function sampleAt(uint64,uint256) view returns (uint64,uint160)',
  'function referenceNow() view returns (uint256,uint64,bool)',
]);
const ERC = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'function transfer(address,uint256) returns (bool)',
]);
const NEST_FACTORY = parseAbi([
  'function nestCount() view returns (uint256)',
  'function nestAt(uint256) view returns (address)',
]);
const NEST_ROUTER = parseAbi([
  'function batches(address,uint64) view returns (uint32,bool,bool,uint32,uint32,uint256,uint256,uint256,uint256,bool,bool)',
  'function submitBatch(address,address[],uint160,uint160)',
  'function distributeBatch(address,uint64)',
]);
const LEAF = '(bytes32 assetId,uint32 year,uint32 index,uint64 start,uint64 end,uint8 phase,bytes32 provenanceHash)';
const ACTIVATE = parseAbi([`function activateInterval(bytes32 assetId,${LEAF} current,${LEAF} previous,${LEAF} next,bytes32[][] proofs)`]);
const CALENDAR = parseAbi([
  'struct Leaf { bytes32 assetId; uint16 year; uint32 index; uint64 start; uint64 end; uint8 phase; bytes32 provenanceHash; }',
  'function currentInterval(bytes32) view returns (Leaf)',
]);
const SPECIALIST = parseAbi(['function recordClose(bytes32)']);
const DIRECT_ADAPTER = parseAbi([
  'function publishDirect((bytes32 descriptorId,bytes32 feedId,uint8 phase,uint128 price18,uint64 observedAt,uint64 inputAt,uint64 validFrom,uint64 expiresAt,uint64 validUntil,bytes32 reportHash),bytes)',
]);

const OPEN_STAGE = 2;
const LOCKED_STAGE = 3;
const BUY = parseUnits('1', 6);
const SPECIALIST_BUY = parseUnits('0.05', 6);
const ANT_SELL = parseUnits('0.002', 18);
const NEST_SELL = parseUnits('0.001', 18);
const NEST_ACCOUNT = parseAbi(['function lastExecutedDay(address) view returns (uint32)']);
const Q96 = 2n ** 96n;
const limitX96 = (usd) => (BigInt(Math.round(usd * 1e6)) * Q96) / 10n ** 18n;
const price18ToQ96 = (price18) => (price18 * Q96) / 10n ** 30n; // 18-dec stock vs 6-dec USDG
const csvSet = (raw) => new Set(String(raw ?? '').split(',').map((d) => d.trim()).filter(Boolean));

export function session(ts, closeDays) {
  const day = new Date(ts * 1000).toISOString().slice(0, 10);
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  const [year, month, date] = day.split('-').map(Number);
  if ((!closeDays.includes('market') && !closeDays.includes(day)) ||
      year < 2026 || year > 2028 || weekday === 0 || weekday === 6 || HOLIDAYS.has(day)) return null;
  const at = (hour, minute = 0) => etWallTimeToUnix(year, month, date, hour, minute);
  return { day, open: at(9, 30), close: at(EARLY_CLOSES.has(day) ? 13 : 16) };
}

export async function tick(env, { log = console.log, client, wallet, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), fetchImpl = fetch } = {}) {
  const closeDays = [...csvSet(env.CLOSE_DAYS)];
  const recurring = closeDays.includes('market');
  const simulateOnly = env.CLOSE_MODE === 'simulate' || (recurring && env.CLOSE_MODE !== 'execute');
  const publicSender = recurring && simulateOnly && /^0x[0-9a-f]{40}$/i.test(env.SIMULATION_SENDER ?? '');
  if (!env.RPC_URL || (!publicSender && !env.DEPLOYER_KEY) || (!recurring && !env.BUYER_KEY)) return 'not configured';
  const pc = client ?? createPublicClient({
    pollingInterval: 1500,
    transport: http(env.RPC_URL, { batch: { batchSize: 15, wait: 16 } }),
  });
  const key = (k) => privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`);
  const deployer = publicSender ? { address: env.SIMULATION_SENDER, type: 'json-rpc' } : key(env.DEPLOYER_KEY);
  const buyer = recurring ? null : key(env.BUYER_KEY);
  const walletFor = wallet ?? ((account) => createWalletClient({ account, transport: http(env.RPC_URL) }));
  const now = Number((await pc.getBlock()).timestamp);
  const s = session(now, closeDays);
  if (!s || now < s.open || now > s.close + 3600) return 'idle';

  if (typeof pc.getChainId === 'function' && await pc.getChainId() !== 4663) throw new Error('Wrong close chain');
  // Recurring mode maintains auctions and Nest mandates only. The old demonstration
  // orders and buyer funding are limited to explicitly selected rehearsal dates.
  const { NVDA, ANT } = deploy.auctions;
  const stocks = [['NVDA', NVDA], ['ANT', ANT]];
  const usdg = NVDA.config.quoteToken;
  const nvda = NVDA.config.baseToken;
  const ant = ANT.config.baseToken;
  const nestFactory = env.NEST_FACTORY || nestDeploy?.factory;
  const nestRouter = env.NEST_ROUTER || nestDeploy?.router;
  const fallbackAntToday = csvSet(env.NEST_FALLBACK_ANT_DAYS).has(s.day);

  const read = (address, abi, functionName, args = []) => pc.readContract({ address, abi, functionName, args });
  const call = (account, address, abi, functionName, args = []) => ({ account, address, abi, functionName, args });

  const allowanceFor = async (account, token, spender, wanted, label) => {
    const held = await read(token, ERC, 'balanceOf', [account.address]);
    if (held < wanted) return null;
    return (await read(token, ERC, 'allowance', [account.address, spender])) >= wanted
      ? null
      : { label, ...call(account, token, ERC, 'approve', [spender, wanted]) };
  };

  const orderCache = new Map();
  const mine = async (auction, cycle) => {
    const k = `${auction}:${cycle}`;
    if (orderCache.has(k)) return orderCache.get(k);
    const out = [];
    const count = await read(auction, AUCTION, 'cycleOrderCount', [cycle]);
    for (let i = 0; i < count; i += 1) {
      const id = await read(auction, AUCTION, 'cycleOrderId', [cycle, i]);
      const o = await read(auction, AUCTION, 'order', [id]);
      out.push({ id, owner: o[0], isBuyer: o[4], cancelled: o[5], claimed: o[6] });
    }
    orderCache.set(k, out);
    return out;
  };

  let nestsCache = null;
  const loadNests = async () => {
    if (nestsCache) return nestsCache;
    if (!nestFactory) return (nestsCache = []);
    const count = Number(await read(nestFactory, NEST_FACTORY, 'nestCount'));
    nestsCache = count > 0
      ? await Promise.all(Array.from({ length: count }, (_, i) => read(nestFactory, NEST_FACTORY, 'nestAt', [BigInt(i)])))
      : [];
    return nestsCache;
  };

  const sample = (stock, a) => async () => {
    const cycle = await read(a.address, AUCTION, 'cycleId');
    const taken = await read(a.address, AUCTION, 'sampleCount', [cycle]);
    if (taken >= 3n) return null;
    if (taken > 0n) {
      const lastAt = Number((await read(a.address, AUCTION, 'sampleAt', [cycle, taken - 1n]))[0]);
      const waitSec = lastAt + 60 - now;
      if (waitSec > 10) return null;
      if (waitSec > 0) await sleep((waitSec + 1) * 1000);
    }
    return { label: `sample ${stock}`, ...call(deployer, a.address, AUCTION, 'sample') };
  };

  const actions = [];
  const inWindow = now >= s.close - 600 && now < s.close - 20;
  const nearWindow = now >= s.close - 900 && now < s.close - 20;
  const antCfg = env.BELL_ANT_CONFIG ? JSON.parse(env.BELL_ANT_CONFIG) : null;
  let antRef = nearWindow ? [...(await read(ANT.address, AUCTION, 'referenceNow'))] : null;

  if (!simulateOnly && nearWindow && !antRef?.[2] && env.ANT_DELEGATE_PRIVATE_KEY && antCfg?.adapters?.tokenPriceAdapter) {
    actions.push(async () => {
      const b = await buildAntUpdate({ cfg: antCfg, delegateKey: env.ANT_DELEGATE_PRIVATE_KEY, client: pc, fetchImpl });
      const sampleObj = Object.fromEntries(
        Object.entries(b.directSample).map(([k, v]) =>
          ['price18', 'observedAt', 'inputAt', 'validFrom', 'expiresAt', 'validUntil', 'phase'].includes(k) ? [k, BigInt(v)] : [k, v],
        ),
      );
      antRef[0] = sampleObj.price18;
      antRef[1] = sampleObj.observedAt;
      antRef[2] = true;
      return {
        label: 'refresh ANT reference',
        ...call(deployer, antCfg.adapters.tokenPriceAdapter, DIRECT_ADAPTER, 'publishDirect', [sampleObj, b.directSignature]),
      };
    });
  }

  if (now < s.close - 20) {
    for (const [symbol, file] of [['NVDA', rootsNvda], ['ANT', rootsAnt]]) {
      actions.push(async () => {
        const have = await read(file.calendarRegistry, CALENDAR, 'currentInterval', [file.assetId]);
        if (have.phase !== 0) return null;
        const config = file.roots.find((r) => now >= r.coverageStart && now < r.coverageEnd);
        const a = buildCalendarActivation({ config, chainId: 4663, calendarRegistry: file.calendarRegistry, assetId: file.assetId, nowSeconds: now });
        return { label: `calendar ${symbol}`, ...call(deployer, file.calendarRegistry, ACTIVATE, 'activateInterval', [file.assetId, a.current, a.previous, a.next, a.proofs]) };
      });
    }
    for (const [symbol, a] of stocks) {
      actions.push(async () => (Number(await read(a.address, AUCTION, 'closeTime')) === s.close ? null : { label: `arm ${symbol}`, ...call(deployer, a.address, AUCTION, 'armNext') }));
    }
  }

  // One team NVDA sell so a named team Nest's buy has a counterparty. Off unless both vars are set, and it stops by itself once
  // that Nest has bought NVDA on or after NEST_SELL_SINCE (YYYYMMDD).
  const sellFor = recurring ? env.NEST_SELL_FOR : null;
  const sellSince = Number(env.NEST_SELL_SINCE ?? 0);
  const nestStillWaiting = async () => Number(await read(sellFor, NEST_ACCOUNT, 'lastExecutedDay', [nvda])) < sellSince;
  const approveNestSell = () => allowanceFor(deployer, nvda, NVDA.address, NEST_SELL, 'approve NVDA (Nest counterparty)');
  if (sellFor && sellSince && now < s.close - 600) {
    actions.push(async () => ((await nestStillWaiting()) ? approveNestSell() : null));
  }

  if (!recurring && now < s.close - 600) {
    actions.push(async () => {
      if ((await read(usdg, ERC, 'balanceOf', [buyer.address])) >= BUY) return null;
      if ((await read(usdg, ERC, 'balanceOf', [deployer.address])) < parseUnits('1.5', 6)) return null;
      return { label: 'fund the buyer', ...call(deployer, usdg, ERC, 'transfer', [buyer.address, parseUnits('1.5', 6)]) };
    });
    actions.push(() => allowanceFor(buyer, usdg, NVDA.address, BUY, 'approve USDG (buyer)'));
    actions.push(() => allowanceFor(deployer, usdg, NVDA.address, SPECIALIST_BUY, 'approve USDG (specialist)'));
    actions.push(() => allowanceFor(deployer, nvda, NVDA.address, parseUnits('0.01', 18), 'approve NVDA (seller)'));
    if (!recurring && !fallbackAntToday) {
      actions.push(() => allowanceFor(deployer, ant, ANT.address, parseUnits('0.01', 18), 'approve ANT (seller)'));
    }
  }

  if (inWindow) {
    const nvdaRef = await read(NVDA.address, AUCTION, 'referenceNow');
    const nvdaPrice = recurring ? 0 : Number(formatUnits(nvdaRef[0], 18));
    const wanted = nvdaPrice ? parseUnits((1 / nvdaPrice).toFixed(6), 18) : 0n;
    const heldNvda = nvdaPrice ? await read(nvda, ERC, 'balanceOf', [deployer.address]) : 0n;
    const sellAmount = heldNvda < wanted ? (heldNvda / 10n ** 12n) * 10n ** 12n : wanted;

    // 1. v5 team orders for NVDA (only when funded and fresh)
    const nvdaOrders = [
      { who: buyer, isBuyer: true, amount: BUY, limit: nvdaPrice * 1.001, token: usdg, minToken: BUY, label: 'buy order' },
      { who: deployer, isBuyer: false, amount: sellAmount, limit: nvdaPrice * 0.999, token: nvda, minToken: sellAmount, label: 'sell order' },
      { who: deployer, isBuyer: true, amount: SPECIALIST_BUY, limit: nvdaPrice, token: usdg, minToken: SPECIALIST_BUY, label: 'specialist buy' },
    ];
    for (const o of recurring ? [] : nvdaOrders) {
      actions.push(async () => {
        if (!nvdaRef[2] || o.amount === 0n || (await read(NVDA.address, AUCTION, 'currentStage')) !== OPEN_STAGE) return null;
        if ((await read(o.token, ERC, 'balanceOf', [o.who.address])) < o.minToken) return null;
        const cycle = await read(NVDA.address, AUCTION, 'cycleId');
        const book = await mine(NVDA.address, cycle);
        if (book.some((x) => x.owner.toLowerCase() === o.who.address.toLowerCase() && x.isBuyer === o.isBuyer && !x.cancelled)) return null;
        return (await allowanceFor(o.who, o.token, NVDA.address, o.amount, `approve for the ${o.label}`))
          ?? { label: o.label, ...call(o.who, NVDA.address, AUCTION, 'submitOrder', [o.isBuyer, o.amount, limitX96(o.limit)]) };
      });
    }

    // 2. v6 Nest counterparty ANT sell (skipped intentionally on NEST_FALLBACK_ANT_DAYS so N4 passes cleanly)
    if (!recurring && !fallbackAntToday) {
      actions.push(async () => {
        if (!antRef[2] || antRef[0] === 0n || (await read(ANT.address, AUCTION, 'currentStage')) !== OPEN_STAGE) return null;
        if ((await read(ant, ERC, 'balanceOf', [deployer.address])) < ANT_SELL) return null;
        const cycle = await read(ANT.address, AUCTION, 'cycleId');
        const book = await mine(ANT.address, cycle);
        if (book.some((x) => !x.isBuyer && !x.cancelled)) return null;
        orderCache.delete(`${ANT.address}:${cycle}`);
        const refQ96 = price18ToQ96(antRef[0]);
        return (await allowanceFor(deployer, ant, ANT.address, ANT_SELL, 'approve ANT (counterparty)'))
          ?? { label: 'ANT counterparty sell', ...call(deployer, ANT.address, AUCTION, 'submitOrder', [false, ANT_SELL, refQ96]) };
      });
    }

    if (sellFor && sellSince) {
      actions.push(async () => {
        if (!nvdaRef[2] || nvdaRef[0] === 0n || (await read(NVDA.address, AUCTION, 'currentStage')) !== OPEN_STAGE) return null;
        if (!(await nestStillWaiting()) || (await read(nvda, ERC, 'balanceOf', [deployer.address])) < NEST_SELL) return null;
        const cycle = await read(NVDA.address, AUCTION, 'cycleId');
        const book = await mine(NVDA.address, cycle);
        if (book.some((x) => !x.isBuyer && !x.cancelled && x.owner.toLowerCase() === deployer.address.toLowerCase())) return null;
        const limit = price18ToQ96((nvdaRef[0] * 9990n) / 10000n);
        return (await approveNestSell())
          ?? { label: 'Nest counterparty NVDA sell', ...call(deployer, NVDA.address, AUCTION, 'submitOrder', [false, NEST_SELL, limit]) };
      });
    }

    // 3. v6 Nest aggregated batch submission per asset (NVDA + ANT)
    if (nestRouter && nestFactory) {
      for (const [symbol, a, ref] of [['NVDA', NVDA, nvdaRef], ['ANT', ANT, antRef]]) {
        actions.push(async () => {
          if (!ref[2] || ref[0] === 0n || (await read(a.address, AUCTION, 'currentStage')) !== OPEN_STAGE) return null;
          const cycle = await read(a.address, AUCTION, 'cycleId');
          const b = await read(nestRouter, NEST_ROUTER, 'batches', [a.config.baseToken, cycle]);
          if (b[9]) return null; // already submitted
          // On normal ANT days, let the deployer counterparty sell land first unless close is < 3 min away
          if (!recurring && symbol === 'ANT' && !fallbackAntToday && now < s.close - 180) {
            const book = await mine(ANT.address, cycle);
            const hasSeller = book.some((x) => !x.isBuyer && !x.cancelled);
            const depAnt = await read(ant, ERC, 'balanceOf', [deployer.address]);
            if (!hasSeller && depAnt >= ANT_SELL) return null;
          }
          const tradingDay = Number(await read(a.address, AUCTION, 'cycleTradingDay', [cycle]));
          const { ordered: nests, dust } = await orderNests({
            read, router: nestRouter, usdg, asset: a.config.baseToken, tradingDay, nests: await loadNests(),
          });
          if (dust.length) log(`${s.day} Nest ${symbol}: left out ${dust.length} order(s) under 0.01 USDG: ${dust.join(', ')}`);
          if (nests.length === 0) return null;
          const refQ96 = price18ToQ96(ref[0]);
          const buyLimit = (refQ96 * 10140n) / 10000n;
          const sellLimit = (refQ96 * 9860n) / 10000n;
          return {
            label: `Nest submitBatch ${symbol}`,
            ...call(deployer, nestRouter, NEST_ROUTER, 'submitBatch', [a.config.baseToken, nests, buyLimit, sellLimit]),
          };
        });
      }
    }

    // 4. TWAP fallback price samples (spaced 60s apart)
    actions.push(sample('ANT', ANT), sample('NVDA', NVDA));
  }

  if (now >= s.close + 20 && now < s.close + 900) {
    for (const [symbol, a] of stocks) {
      actions.push(async () => ((await read(a.address, AUCTION, 'currentStage')) !== LOCKED_STAGE ? null : { label: `settle ${symbol}`, ...call(deployer, a.address, AUCTION, 'settle') }));
    }
  }

  if (now >= s.close + 20) {
    if (nestRouter) {
      for (const [symbol, a] of stocks) {
        actions.push(async () => {
          if (Number(await read(a.address, AUCTION, 'closeTime')) !== s.close) return null;
          const cycle = await read(a.address, AUCTION, 'cycleId');
          const b = await read(nestRouter, NEST_ROUTER, 'batches', [a.config.baseToken, cycle]);
          if (!b[9] || b[10]) return null; // not submitted or already distributed
          const summary = await read(a.address, AUCTION, 'cycleSummary', [cycle]);
          if (!summary[5]) return null; // not finalized yet
          return {
            label: `Nest distributeBatch ${symbol}`,
            ...call(deployer, nestRouter, NEST_ROUTER, 'distributeBatch', [a.config.baseToken, cycle]),
          };
        });
      }
    }

    for (const [symbol, a] of stocks) {
      actions.push(async () => {
        if (Number(await read(a.address, AUCTION, 'closeTime')) !== s.close) return null;
        const cycle = await read(a.address, AUCTION, 'cycleId');
        const open = (await mine(a.address, cycle)).find(
          (x) => x.owner.toLowerCase() === deployer.address.toLowerCase() && !x.cancelled && !x.claimed,
        );
        if (!open) return null;
        orderCache.delete(`${a.address}:${cycle}`);
        return { label: `claim ${symbol} order ${open.id}`, ...call(deployer, a.address, AUCTION, 'claimUnfilled', [cycle, open.id]) };
      });
    }

    actions.push(async () => ({ label: 'record the close duty D3', quiet: true, ...call(deployer, specialist.contract, SPECIALIST, 'recordClose', [keccak256(stringToHex('NVDA'))]) }));
  }

  // Allow up to 2 sequential transactions per tick during close window & settlement so orders, Nest batches,
  // and TWAP samples comfortably finish within the 10-minute window even under cron jitter.
  const maxTxPerTick = inWindow || now >= s.close + 20 ? 2 : 1;
  const done = [];
  const nextNonce = new Map();

  for (const next of actions) {
    if (done.length >= maxTxPerTick) break;
    let label = 'step';
    try {
      const action = await next();
      if (!action) continue;
      label = action.label;
      const { account, address, abi, functionName, args, quiet } = action;
      let request;
      try {
        const simulation = await pc.simulateContract({ account, address, abi, functionName, args });
        // The auction returns false outside REGULAR, on a calendar gap or when already armed.
        // A successful eth_call alone does not mean that the transaction would change state.
        if (functionName === 'armNext' && simulation.result !== true) continue;
        request = simulation.request;
      } catch (e) {
        if (quiet) continue;
        throw e;
      }
      if (simulateOnly) {
        done.push(label + ': simulated');
        continue;
      }
      const addrKey = account.address.toLowerCase();
      let usedNonce;
      let txParams = request;
      if (maxTxPerTick > 1 && typeof pc.getTransactionCount === 'function') {
        usedNonce = nextNonce.has(addrKey)
          ? nextNonce.get(addrKey)
          : await pc.getTransactionCount({ address: account.address, blockTag: 'pending' });
        txParams = { ...request, nonce: usedNonce };
      }
      const hash = await walletFor(account).writeContract(txParams);
      if (usedNonce !== undefined) nextNonce.set(addrKey, usedNonce + 1);
      const receipt = await pc.waitForTransactionReceipt({ hash });
      log(`${s.day} ${label}: ${receipt.status} ${hash}`);
      done.push(`${label}: ${receipt.status}`);
    } catch (e) {
      log(`${s.day} ${label} failed: ${String(e?.shortMessage ?? e?.message ?? e).split('\n')[0].slice(0, 200)}`);
    }
  }
  return done.length ? done.join('; ') : 'nothing to do';
}

export default {
  async fetch(_request, env) {
    return new Response(await tick(env));
  },
};
