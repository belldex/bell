/**
 * Closing Bell, run from Cloudflare. The keeper's cron calls it every minute through a service binding; each tick does at most one transaction, chosen from what the chain says is still
 * missing, so a tick that fails is simply done by a later one and nothing is ever done twice. It acts only on the dates in CLOSE_DAYS and does nothing
 * at all until its three secrets are set (RPC_URL, DEPLOYER_KEY, BUYER_KEY).
 *
 * It places team orders: a buy from the buyer wallet, a sell and the Specialist's buy from the deployer.
 */
import { createPublicClient, createWalletClient, http, parseAbi, parseUnits, formatUnits, keccak256, stringToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { buildCalendarActivation } from './calendar-maintenance.mjs';
import { EARLY_CLOSES, HOLIDAYS } from '../../../scripts/calendar/et-market-calendar.mjs';
import deploy from '../../../evidence/v5/deploy.json' with { type: 'json' };
import specialist from '../../../evidence/v5/specialist-v2-4663-v5test.json' with { type: 'json' };
import rootsNvda from '../../../evidence/deploy/calendar-roots-NVDA.json' with { type: 'json' };
import rootsAnt from '../../../evidence/deploy/calendar-roots-ANT.json' with { type: 'json' };

const AUCTION = parseAbi([
  'function armNext() returns (bool)', 'function sample()', 'function settle()', 'function submitOrder(bool,uint128,uint160) returns (uint32)',
  'function claimUnfilled(uint64,uint32)', 'function cycleId() view returns (uint64)', 'function closeTime() view returns (uint64)', 'function currentStage() view returns (uint8)',
  'function cycleOrderCount(uint64) view returns (uint32)', 'function cycleOrderId(uint64,uint32) view returns (uint32)', 'function order(uint32) view returns (address,uint128,uint160,uint64,bool,bool,bool)',
  'function sampleCount(uint64) view returns (uint256)', 'function sampleAt(uint64,uint256) view returns (uint64,uint160)', 'function referenceNow() view returns (uint256,uint64,bool)',
]);
const ERC = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function transfer(address,uint256) returns (bool)']);
const LEAF = '(bytes32 assetId,uint32 year,uint32 index,uint64 start,uint64 end,uint8 phase,bytes32 provenanceHash)';
const ACTIVATE = parseAbi([`function activateInterval(bytes32 assetId,${LEAF} current,${LEAF} previous,${LEAF} next,bytes32[][] proofs)`]);
const CALENDAR = parseAbi([
  'struct Leaf { bytes32 assetId; uint16 year; uint32 index; uint64 start; uint64 end; uint8 phase; bytes32 provenanceHash; }',
  'function currentInterval(bytes32) view returns (Leaf)',
]);
const SPECIALIST = parseAbi(['function recordClose(bytes32)']);
const OPEN_STAGE = 2;
const LOCKED_STAGE = 3;
const BUY = parseUnits('1', 6);
const SPECIALIST_BUY = parseUnits('0.05', 6);
const Q96 = 2n ** 96n;
const limitX96 = (usd) => (BigInt(Math.round(usd * 1e6)) * Q96) / 10n ** 18n;

export function session(ts, closeDays) {
  const day = new Date(ts * 1000).toISOString().slice(0, 10);
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  if (!closeDays.includes(day) || weekday === 0 || weekday === 6 || HOLIDAYS.has(day)) return null;
  const at = (hm) => Math.floor(Date.parse(`${day}T${hm}:00Z`) / 1000);
  return { day, open: at('14:30'), close: at(EARLY_CLOSES.has(day) ? '18:00' : '21:00') }; // New York on standard time
}

export async function tick(env, { log = console.log, client, wallet } = {}) {
  if (!env.RPC_URL || !env.DEPLOYER_KEY || !env.BUYER_KEY) return 'not configured';
  const pc = client ?? createPublicClient({ transport: http(env.RPC_URL) });
  const key = (k) => privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`);
  const deployer = key(env.DEPLOYER_KEY);
  const buyer = key(env.BUYER_KEY);
  const walletFor = wallet ?? ((account) => createWalletClient({ account, transport: http(env.RPC_URL) }));
  const now = Number((await pc.getBlock()).timestamp);
  const s = session(now, String(env.CLOSE_DAYS ?? '').split(',').map((d) => d.trim()).filter(Boolean));
  if (!s || now < s.open || now > s.close + 3600) return 'idle';

  const { NVDA, ANT } = deploy.auctions;
  const read = (address, abi, functionName, args = []) => pc.readContract({ address, abi, functionName, args });
  const call = (account, address, abi, functionName, args = []) => ({ account, address, abi, functionName, args });
  const allowanceFor = async (account, token, spender, wanted, label) =>
    (await read(token, ERC, 'allowance', [account.address, spender])) >= wanted ? null : { label, ...call(account, token, ERC, 'approve', [spender, wanted]) };
  const mine = async (auction, cycle) => {
    const out = [];
    const count = await read(auction, AUCTION, 'cycleOrderCount', [cycle]);
    for (let i = 0; i < count; i += 1) {
      const id = await read(auction, AUCTION, 'cycleOrderId', [cycle, i]);
      const o = await read(auction, AUCTION, 'order', [id]);
      out.push({ id, owner: o[0], isBuyer: o[4], cancelled: o[5], claimed: o[6] });
    }
    return out;
  };
  const sample = (stock, a) => async () => {
    const cycle = await read(a.address, AUCTION, 'cycleId');
    const taken = await read(a.address, AUCTION, 'sampleCount', [cycle]);
    if (taken >= 3n) return null;
    if (taken > 0n && now < Number((await read(a.address, AUCTION, 'sampleAt', [cycle, taken - 1n]))[0]) + 60) return null;
    return { label: `sample ${stock}`, ...call(deployer, a.address, AUCTION, 'sample') };
  };

  const actions = [];
  if (now < s.close - 20) {
    // before the window, and again inside it in case something is still missing
    for (const [symbol, file] of [['NVDA', rootsNvda], ['ANT', rootsAnt]]) {
      actions.push(async () => {
        const have = await read(file.calendarRegistry, CALENDAR, 'currentInterval', [file.assetId]);
        if (have.phase !== 0) return null;
        const config = file.roots.find((r) => now >= r.coverageStart && now < r.coverageEnd);
        const a = buildCalendarActivation({ config, chainId: 4663, calendarRegistry: file.calendarRegistry, assetId: file.assetId, nowSeconds: now });
        return { label: `calendar ${symbol}`, ...call(deployer, file.calendarRegistry, ACTIVATE, 'activateInterval', [file.assetId, a.current, a.previous, a.next, a.proofs]) };
      });
    }
    for (const [symbol, a] of [['NVDA', NVDA], ['ANT', ANT]]) {
      actions.push(async () => (Number(await read(a.address, AUCTION, 'closeTime')) === s.close ? null : { label: `arm ${symbol}`, ...call(deployer, a.address, AUCTION, 'armNext') }));
    }
  }
  const usdg = NVDA.config.quoteToken;
  const nvda = NVDA.config.baseToken;
  const inWindow = now >= s.close - 600 && now < s.close - 20;
  const reference = inWindow || now < s.close - 600 ? await read(NVDA.address, AUCTION, 'referenceNow') : null;
  const price = reference ? Number(formatUnits(reference[0], 18)) : 0;
  // about one USDG worth, or whatever the seller still holds: an order a little smaller still clears, an order it cannot pay for never lands
  const wanted = price ? parseUnits((1 / price).toFixed(6), 18) : 0n;
  const held = price ? await read(nvda, ERC, 'balanceOf', [deployer.address]) : 0n;
  const sellAmount = held < wanted ? (held / 10n ** 12n) * 10n ** 12n : wanted;
  if (now < s.close - 600) {
    actions.push(async () => ((await read(usdg, ERC, 'balanceOf', [buyer.address])) >= BUY ? null : { label: 'fund the buyer', ...call(deployer, usdg, ERC, 'transfer', [buyer.address, parseUnits('1.5', 6)]) }));
    actions.push(() => allowanceFor(buyer, usdg, NVDA.address, BUY, 'approve USDG (buyer)'));
    actions.push(() => allowanceFor(deployer, usdg, NVDA.address, SPECIALIST_BUY, 'approve USDG (specialist)'));
    actions.push(() => allowanceFor(deployer, nvda, NVDA.address, parseUnits('0.01', 18), 'approve NVDA (seller)'));
  }
  if (inWindow) {
    const orders = [
      { who: buyer, isBuyer: true, amount: BUY, limit: price * 1.001, token: usdg, label: 'buy order' },
      { who: deployer, isBuyer: false, amount: sellAmount, limit: price * 0.999, token: nvda, label: 'sell order' },
      { who: deployer, isBuyer: true, amount: SPECIALIST_BUY, limit: price, token: usdg, label: 'specialist buy' },
    ];
    for (const o of orders) {
      actions.push(async () => {
        if (!reference[2] || (await read(NVDA.address, AUCTION, 'currentStage')) !== OPEN_STAGE) return null;
        const book = await mine(NVDA.address, await read(NVDA.address, AUCTION, 'cycleId'));
        if (book.some((x) => x.owner === o.who.address && x.isBuyer === o.isBuyer && !x.cancelled)) return null;
        return (await allowanceFor(o.who, o.token, NVDA.address, o.amount, `approve for the ${o.label}`))
          ?? { label: o.label, ...call(o.who, NVDA.address, AUCTION, 'submitOrder', [o.isBuyer, o.amount, limitX96(o.limit)]) };
      });
    }
    actions.push(sample('ANT', ANT), sample('NVDA', NVDA));
  }
  if (now >= s.close + 20 && now < s.close + 900) {
    for (const [symbol, a] of [['NVDA', NVDA], ['ANT', ANT]]) {
      actions.push(async () => ((await read(a.address, AUCTION, 'currentStage')) !== LOCKED_STAGE ? null : { label: `settle ${symbol}`, ...call(deployer, a.address, AUCTION, 'settle') }));
    }
  }
  if (now >= s.close + 20) {
    actions.push(async () => {
      if (Number(await read(NVDA.address, AUCTION, 'closeTime')) !== s.close) return null;
      const cycle = await read(NVDA.address, AUCTION, 'cycleId');
      const open = (await mine(NVDA.address, cycle)).find((x) => !x.cancelled && !x.claimed);
      return open ? { label: `claim order ${open.id}`, ...call(deployer, NVDA.address, AUCTION, 'claimUnfilled', [cycle, open.id]) } : null;
    });
    actions.push(async () => ({ label: 'record the close duty D3', quiet: true, ...call(deployer, specialist.contract, SPECIALIST, 'recordClose', [keccak256(stringToHex('NVDA'))]) }));
  }

  for (const next of actions) {
    let label = 'step';
    try {
      const action = await next();
      if (!action) continue;
      label = action.label;
      const { account, address, abi, functionName, args, quiet } = action;
      let request;
      try { ({ request } = await pc.simulateContract({ account, address, abi, functionName, args })); }
      catch (e) { if (quiet) continue; throw e; }
      const hash = await walletFor(account).writeContract(request);
      const receipt = await pc.waitForTransactionReceipt({ hash });
      log(`${s.day} ${label}: ${receipt.status} ${hash}`);
      return `${label}: ${receipt.status}`;
    } catch (e) {
      log(`${s.day} ${label} failed: ${String(e?.shortMessage ?? e?.message ?? e).split('\n')[0].slice(0, 200)}`);
    }
  }
  return 'nothing to do';
}

export default {
  async fetch(_request, env) {
    return new Response(await tick(env));
  },
};
