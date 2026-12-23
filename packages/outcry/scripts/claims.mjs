#!/usr/bin/env node
/**
 * Proves Outcry's claims against mainnet history, on local Anvil forks. Nothing is signed or sent to mainnet.
 *   OUTCRY_FORK_URL=<archive RPC> node scripts/claims.mjs [--only 2,3] [--anvil path/to/anvil] [--until ISO time] [--tx hash] [--dry-run]
 *   Claim 8 is checked only on request: OUTCRY_FORK_URL=<mainnet RPC> node scripts/claims.mjs --only 8 --tx <hash of the outside swap>
 * Writes evidence/outcry/claims.json.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createPublicClient, decodeFunctionData, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, erc20Abi, formatUnits, http, keccak256, parseAbi, toHex } from 'viem';
import { CALENDAR_ABI, HOOK_ABI, LENS_ABI, ROUTER_ABI } from '../src/abi.mjs';
import { CLOSING_AUCTIONS, HOOK, LENS, ROUTER, USDG } from '../src/addresses.mjs';
import { createReadClient } from '../src/client.mjs';
import { allTools, callTool, VERSION } from '../src/server.mjs';
import { listMarkets } from '../src/market.mjs';
import { approval, simulate, swapCall, swapRequest } from '../src/simulate.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const FORK = process.env.OUTCRY_FORK_URL;
if (!FORK) throw new Error('Set OUTCRY_FORK_URL to an RPC that keeps old state.');
const only = new Set(flag('only', '1,2,3,4,5,6,7').split(',').map(Number));
const PORT = Number(flag('port', '8599'));
const ANVIL = flag('anvil', `${homedir()}/.foundry/bin/anvil`);
const AGENT = '0x0c7c000000000000000000000000000000000001'; // a test address that exists only on the forks
const NVDA = CLOSING_AUCTIONS.NVDA.stock;

// A fixed seed, so a rerun samples the same amounts.
let seed = 20261223;
const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
const between = (low, high) => low + BigInt(Math.floor(random() * 1e9)) * (high - low) / 1_000_000_000n;

const upstream = createPublicClient({ transport: http(FORK, { retryCount: 6, retryDelay: 500, timeout: 60_000 }) });

async function blockAt(unix) {
  const head = await upstream.getBlock();
  let low = head.number - 12_000_000n;
  let high = head.number;
  while (high - low > 1n) {
    const middle = (low + high) / 2n;
    if (Number((await upstream.getBlock({ blockNumber: middle })).timestamp) <= unix) low = middle;
    else high = middle;
  }
  return low;
}
const unix = (iso) => Date.parse(iso) / 1000;

// ------------------------------------------------------------------ the fork

let anvil = null;
const forkUrl = `http://127.0.0.1:${PORT}`;
const rpc = createPublicClient({ transport: http(forkUrl, { retryCount: 4, retryDelay: 500, timeout: 90_000 }) });
const send = (method, params = []) => rpc.request({ method, params });

async function startFork(blockNumber) {
  if (anvil) return reset(blockNumber);
  anvil = spawn(ANVIL, ['--fork-url', FORK, '--fork-block-number', String(blockNumber), '--port', String(PORT), '--compute-units-per-second', '250', '--retries', '10', '--silent'], { stdio: 'ignore' });
  for (let i = 0; ; i += 1) {
    try { await rpc.getBlockNumber(); return undefined; } catch (error) {
      if (i > 60) throw new Error(`Anvil did not start: ${error.shortMessage ?? error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}
const reset = (blockNumber) => send('anvil_reset', [{ forking: { jsonRpcUrl: FORK, blockNumber: Number(blockNumber) } }]);
const stopFork = () => anvil?.kill();

async function mine(timestamp) {
  await send('anvil_setNextBlockTimestamp', [toHex(timestamp)]);
  await send('anvil_mine', ['0x1']);
}

/** Write a token balance straight into storage: the slot is whichever one balanceOf reads in the token itself. */
async function deal(token, who, value) {
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [who] });
  const { accessList } = await send('eth_createAccessList', [{ to: token, data }, 'latest']);
  const keys = accessList.find((entry) => entry.address.toLowerCase() === token.toLowerCase())?.storageKeys ?? [];
  for (const slot of [...keys].reverse()) {
    const before = await send('eth_getStorageAt', [token, slot, 'latest']);
    await send('anvil_setStorageAt', [token, slot, toHex(value, { size: 32 })]);
    const balance = await rpc.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [who] });
    if (balance === value) return;
    await send('anvil_setStorageAt', [token, slot, before]);
  }
  throw new Error(`No balance slot found for ${token}`);
}

/** A forked block with a funded test agent in it, one second after the real one. */
async function fundedFork(blockNumber) {
  await startFork(blockNumber);
  const { timestamp } = await rpc.getBlock();
  await send('anvil_setBalance', [AGENT, toHex(10n ** 18n)]);
  await deal(USDG, AGENT, 1_000_000_000n);
  await deal(NVDA, AGENT, 10n ** 19n);
  await mine(timestamp + 1n);
}

async function execute(from, { to, data }) {
  await send('anvil_impersonateAccount', [from]);
  const hash = await send('eth_sendTransaction', [{ from, to, data, gas: toHex(2_000_000) }]);
  return rpc.waitForTransactionReceipt({ hash, pollingInterval: 100 });
}

const client = createReadClient(forkUrl);
const tools = new Map(allTools({ client }).map((tool) => [tool.name, tool]));
async function ask(name, args) {
  const answer = await callTool(tools.get(name), args);
  const body = JSON.parse(answer.content[0].text);
  return answer.isError ? { error: body.error } : body;
}

const balanceOf = (token, who) => rpc.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [who] });
const symbolOf = { [USDG]: ['USDG', 6], [NVDA]: ['NVDA', 18] };
const legs = (buy) => (buy ? [USDG, NVDA] : [NVDA, USDG]);
const human = (token, raw) => formatUnits(raw, symbolOf[token][1]);

/** The same swap sent straight to the router, without any of Outcry's tool code around it: the reference answer. */
async function routerSwap(buy, exactInput, specified, limit) {
  const block = await rpc.getBlock();
  const [market] = await listMarkets(client, block.number);
  const [tokenIn] = legs(buy);
  const zeroForOne = market.tokens[0].address.toLowerCase() === tokenIn.toLowerCase();
  const request = await swapRequest({ client, block, market, zeroForOne, exactInput, specified, limit, sender: AGENT });
  const allowance = exactInput ? specified : limit;
  const result = await simulate({ client, block, sender: AGENT, calls: [approval(tokenIn, ROUTER, allowance), swapCall(request)] });
  if (!result.success) return { revert: result.revert };
  const [amountIn, amountOut] = decodeFunctionResult({ abi: ROUTER_ABI, functionName: 'swap', data: result.returnData });
  return { amountIn, amountOut };
}

async function openBlocks(count) {
  const [poolId] = await upstream.readContract({ address: LENS, abi: LENS_ABI, functionName: 'listPools' });
  const found = [];
  for (const day of ['21', '22', '18', '17']) {
    for (let minute = 9 * 60 + 40; minute < 16 * 60 - 15 && found.length < count; minute += 37) {
      const hh = String(Math.floor(minute / 60) + 5).padStart(2, '0'); // ET is UTC-5 in December
      const blockNumber = await blockAt(unix(`2026-12-${day}T${hh}:${String(minute % 60).padStart(2, '0')}:00Z`));
      const status = await upstream.readContract({ address: LENS, abi: LENS_ABI, functionName: 'getSwapStatus', args: [poolId, true, 100_000n], blockNumber }).catch(() => null);
      if (status?.allowed) found.push(blockNumber);
    }
  }
  return found;
}

// ------------------------------------------------------------------ the claims

const results = {};
const record = (id, title, pass, detail) => {
  results[id] = { id, title, verdict: pass ? 'PASS' : 'FAIL', ...detail };
  console.log(`${id} ${pass ? 'PASS' : 'FAIL'} ${title} ${JSON.stringify(detail).slice(0, 700)}`);
};

function claim1() {
  const forbidden = /createWalletClient|privateKeyToAccount|mnemonicToAccount|hdKeyToAccount|viem\/accounts|signTransaction|signMessage|signTypedData|sendTransaction|sendRawTransaction|writeContract|PRIVATE_KEY/;
  const files = (dir) => readdirSync(at(dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : e.name.endsWith('.mjs') && e.name !== 'abi.mjs' ? [`${dir}/${e.name}`] : []));
  const scanned = [...files('../src'), ...files('../bin'), ...files('../../../workers/outcry/src')];
  const hits = scanned.filter((file) => forbidden.test(readFileSync(at(file), 'utf8')));
  record('C1', 'Outcry contains no signer and no private key', hits.length === 0, { files_scanned: scanned.length, files_with_signer_code: hits.length });
}

async function claim2(blocks) {
  const cases = [];
  const perBlock = Math.ceil(100 / blocks.length);
  for (const blockNumber of blocks) {
    await fundedFork(blockNumber);
    const block = await rpc.getBlock();
    const [market] = await listMarkets(client, block.number);
    for (let i = 0; i < perBlock && cases.length < 100; i += 1) {
      const buy = i % 2 === 0;
      const [tokenIn, tokenOut] = legs(buy);
      const zeroForOne = market.tokens[0].address.toLowerCase() === tokenIn.toLowerCase();
      const [, , , , maxIn] = await client.readContract({ address: LENS, abi: LENS_ABI, functionName: 'quoteExactIn', args: [market.poolId, zeroForOne, buy ? 100_000n : 10n ** 14n], blockNumber: block.number });
      const amountIn = between(buy ? 20_000n : 10n ** 14n, (maxIn * 95n) / 100n);
      const quoted = await ask('outcry_quote', { token_in: symbolOf[tokenIn][0], token_out: symbolOf[tokenOut][0], amount_in: human(tokenIn, amountIn) });
      const paid = await routerSwap(buy, true, amountIn, 1n);
      const match = quoted.fill === true && paid.amountOut !== undefined && quoted.amount_out.raw === String(paid.amountOut) && quoted.uniswap_quoter?.match === true;
      cases.push({ block: Number(blockNumber), buy, amount_in: String(amountIn), quote: quoted.amount_out?.raw ?? quoted.error?.message, router: String(paid.amountOut ?? paid.revert?.name), match });
    }
  }
  const matched = cases.filter((c) => c.match).length;
  record('C2', 'outcry_quote equals what the router pays at the same block, to the wei', matched === 100, {
    sampled: cases.length, matched, blocks: blocks.length, buys: cases.filter((c) => c.buy).length, mismatches: cases.filter((c) => !c.match).slice(0, 5),
  });
}

async function refusalCases(blockNumber, count, amounts, kind, prepare) {
  await fundedFork(blockNumber);
  if (prepare) await prepare();
  const cases = [];
  for (let i = 0; i < count; i += 1) {
    const buy = i % 2 === 0;
    const [tokenIn, tokenOut] = legs(buy);
    const amountIn = amounts(buy);
    const truth = await routerSwap(buy, true, amountIn, 1n);
    if (!truth.revert) continue; // only trades that revert are part of this claim
    const answer = await ask('outcry_will_it_fill', { token_in: symbolOf[tokenIn][0], token_out: symbolOf[tokenOut][0], amount_in: human(tokenIn, amountIn), sender: AGENT });
    const said = answer.market?.refused?.selector ?? answer.simulation?.refused?.selector ?? null;
    cases.push({ kind, block: Number(blockNumber), buy, amount_in: String(amountIn), router: truth.revert.name ?? truth.revert.selector, outcry: answer.market?.refused?.name ?? answer.simulation?.refused?.name ?? answer.error?.message ?? null, same: answer.fill === false && said === truth.revert.selector });
  }
  return cases;
}

async function claim3(blocks) {
  const oversize = (buy) => (buy ? between(11_000_000n, 900_000_000n) : between(10n ** 17n, 9n * 10n ** 18n));
  const normal = (buy) => (buy ? between(20_000n, 9_000_000n) : between(10n ** 14n, 5n * 10n ** 16n));
  const cases = [];
  for (const blockNumber of blocks.slice(0, 4)) cases.push(...await refusalCases(blockNumber, 10, oversize, 'cap'));
  for (const iso of ['2026-12-19T15:00:00Z', '2026-12-22T15:00:00Z', '2026-12-23T03:00:00Z', '2026-12-18T23:30:00Z']) {
    cases.push(...await refusalCases(await blockAt(unix(iso)), 10, normal, 'closed_or_unrefreshed'));
  }

  // A live pause needs the guardian's hybrid signature, so on the fork the controller's paused flag is written into storage.
  const controller = await upstream.readContract({ address: HOOK, abi: parseAbi(['function safetyController() view returns (address)']), functionName: 'safetyController' });
  const pauseAbi = parseAbi(['function pauseState(bytes32) view returns (bool paused, uint64 nonce)']);
  const pause = (kind, target) => async () => {
    const id = keccak256(encodeAbiParameters([{ type: 'uint8' }, { type: 'address' }], [kind, target]));
    const data = encodeFunctionData({ abi: pauseAbi, functionName: 'pauseState', args: [id] });
    const { accessList } = await send('eth_createAccessList', [{ to: controller, data }, 'latest']);
    for (const slot of accessList.find((entry) => entry.address.toLowerCase() === controller.toLowerCase())?.storageKeys ?? []) {
      const before = await send('eth_getStorageAt', [controller, slot, 'latest']);
      await send('anvil_setStorageAt', [controller, slot, toHex(1n, { size: 32 })]);
      if ((await rpc.readContract({ address: controller, abi: pauseAbi, functionName: 'pauseState', args: [id] }))[0]) return;
      await send('anvil_setStorageAt', [controller, slot, before]);
    }
    throw new Error('No pause slot found on the safety controller');
  };
  const [pausedPool] = await upstream.readContract({ address: LENS, abi: LENS_ABI, functionName: 'listPools' });
  const poolTarget = await upstream.readContract({ address: HOOK, abi: parseAbi(['function pauseTarget(bytes32) pure returns (address)']), functionName: 'pauseTarget', args: [pausedPool] });
  cases.push(...await refusalCases(blocks[0], 5, normal, 'hook_paused', pause(1, HOOK)));
  cases.push(...await refusalCases(blocks[3], 5, normal, 'pool_paused', pause(1, poolTarget)));
  cases.push(...await refusalCases(blocks[1], 5, normal, 'asset_paused', pause(2, NVDA)));

  // The opening auction has never run, so its hold is reproduced by giving its address code that answers "yes" to every call.
  const [poolId] = await upstream.readContract({ address: LENS, abi: LENS_ABI, functionName: 'listPools' });
  const [, , , auction] = await upstream.readContract({ address: LENS, abi: LENS_ABI, functionName: 'getPoolInfo', args: [poolId] });
  cases.push(...await refusalCases(blocks[2], 10, normal, 'auction_hold', () => send('anvil_setCode', [auction, '0x600160005260206000f3'])));

  const same = cases.filter((c) => c.same).length;
  const by = Object.fromEntries([...new Set(cases.map((c) => c.kind))].map((k) => [k, { cases: cases.filter((c) => c.kind === k).length, reasons: [...new Set(cases.filter((c) => c.kind === k).map((c) => c.router))] }]));
  record('C3', 'outcry_will_it_fill refuses every trade that reverts, with the same reason', cases.length >= 100 && same === cases.length, {
    reverting_trades: cases.length, same_refusal: same, by_kind: by, differences: cases.filter((c) => !c.same).slice(0, 6),
  });
}

/** Builds the ticket, then signs it on the fork and sends it: what an agent does with it. */
async function useTicket(args, log) {
  const ticket = await ask('outcry_ticket', { sender: AGENT, eligibility_confirmed: true, ...args });
  if (ticket.error) { log.push({ action: args.action, built: false, error: ticket.error.message }); return null; }
  const receipts = [];
  for (const transaction of ticket.transactions) receipts.push(await execute(AGENT, transaction));
  log.push({ action: ticket.action, built: true, executed: receipts.every((r) => r.status === 'success'), steps: ticket.transactions.map((t) => t.step) });
  return ticket;
}

async function claims456(blocks) {
  const log = [];
  const approvals = [];

  const approvedBy = (ticket) => ticket.transactions.filter((t) => t.step === 'approve')
    .map((t) => BigInt(`0x${t.data.slice(10 + 64)}`));

  // Swaps, in both directions and both exact sides: each one is built, checked for its approval, then executed.
  for (const blockNumber of blocks.slice(0, 6)) {
    await fundedFork(blockNumber);
    for (const args of [
      { token_in: 'USDG', token_out: 'NVDA', amount_in: human(USDG, between(100_000n, 2_000_000n)) },
      { token_in: 'USDG', token_out: 'NVDA', amount_out: human(NVDA, between(10n ** 14n, 10n ** 16n)) },
      { token_in: 'NVDA', token_out: 'USDG', amount_in: human(NVDA, between(10n ** 14n, 10n ** 16n)) },
      { token_in: 'NVDA', token_out: 'USDG', amount_out: human(USDG, between(100_000n, 1_000_000n)) },
    ]) {
      const tokenIn = args.token_in === 'USDG' ? USDG : NVDA;
      const before = await balanceOf(tokenIn, AGENT);
      const ticket = await useTicket({ action: 'swap', ...args }, log);
      if (!ticket) continue;
      const spent = before - await balanceOf(tokenIn, AGENT);
      const most = BigInt((ticket.summary.pay.at_most ?? ticket.summary.pay).raw);
      approvals.push(...approvedBy(ticket).map((approved) => ({ approved, most, spent })));
      // Clear any leftover allowance so the next ticket has to state its own approval.
      await execute(AGENT, approval(tokenIn, ROUTER, 0n));
    }
  }

  // Claim 6 over many more random amounts, without executing.
  await fundedFork(blocks[0]);
  for (let i = 0; i < 200; i += 1) {
    const buy = i % 2 === 0;
    const exactInput = i % 4 < 2;
    const [tokenIn, tokenOut] = legs(buy);
    const spec = exactInput ? between(buy ? 20_000n : 10n ** 14n, buy ? 9_000_000n : 5n * 10n ** 16n) : between(tokenOut === USDG ? 20_000n : 10n ** 14n, tokenOut === USDG ? 5_000_000n : 3n * 10n ** 16n);
    const ticket = await ask('outcry_ticket', {
      action: 'swap', sender: AGENT, eligibility_confirmed: true, token_in: symbolOf[tokenIn][0], token_out: symbolOf[tokenOut][0],
      slippage_bps: 1 + Math.floor(random() * 500), [exactInput ? 'amount_in' : 'amount_out']: human(exactInput ? tokenIn : tokenOut, spec),
    });
    if (ticket.error) continue;
    const most = BigInt((ticket.summary.pay.at_most ?? ticket.summary.pay).raw);
    approvals.push(...approvedBy(ticket).map((approved) => ({ approved, most, spent: null })));
  }

  // Nest payment.
  await fundedFork(blocks[0]);
  await useTicket({ action: 'nest_pay', owner: '0x6C3659988bd5f9E94F927B3FD7d0Ee3746f8d399', amount_in: '0.5' }, log);

  // Closing Bell: order, cancel, order again, settle, claim. 15:52 ET on a day the window ran.
  await fundedFork(await blockAt(unix('2026-12-17T20:52:00Z')));
  const state = await ask('outcry_auction', { ticker: 'NVDA' });
  const price = state.closing_bell.limit_band.reference_price;
  const order = { action: 'auction_order', auction: 'closing', ticker: 'NVDA', side: 'buy', amount_in: '0.5', limit_price: price };
  const first = await useTicket(order, log);
  if (first) await useTicket({ action: 'auction_cancel', auction: 'closing', ticker: 'NVDA', order_id: first.simulation.expected_order_id }, log);
  const second = await useTicket(order, log);
  if (second) {
    const closeAt = state.closing_bell.auction_time_unix;
    await mine(BigInt(closeAt + 1));
    await execute(AGENT, { to: CLOSING_AUCTIONS.NVDA.auction, data: encodeFunctionData({ abi: parseAbi(['function settle()']), functionName: 'settle' }) });
    await useTicket({ action: 'auction_claim', auction: 'closing', ticker: 'NVDA', order_id: second.simulation.expected_order_id }, log);
  }

  // Opening Bell of the v7.1 pool. It has never run on mainnet, so on a weekend fork it is armed by anyone, as the contract allows.
  await fundedFork(await blockAt(unix('2026-12-19T15:00:00Z')));
  const [poolId] = await upstream.readContract({ address: LENS, abi: LENS_ABI, functionName: 'listPools' });
  const [, , , opening] = await upstream.readContract({ address: LENS, abi: LENS_ABI, functionName: 'getPoolInfo', args: [poolId] });
  await execute(AGENT, { to: opening, data: encodeFunctionData({ abi: parseAbi(['function armNext()']), functionName: 'armNext' }) });
  const armed = (await ask('outcry_auction', { ticker: 'NVDA' })).opening_bell;
  if (armed.orders_open_unix) {
    await mine(BigInt(armed.orders_open_unix + 30));
    const bid = { action: 'auction_order', auction: 'opening', ticker: 'NVDA', side: 'buy', amount_in: '2', limit_price: '180' };
    const bought = await useTicket(bid, log);
    if (bought) await useTicket({ action: 'auction_cancel', auction: 'opening', ticker: 'NVDA', order_id: bought.simulation.expected_order_id }, log);
    await useTicket({ ...bid, side: 'sell', amount_in: '0.05' }, log);
    const kept = await useTicket(bid, log);
    if (kept) {
      // Past the settle deadline an unsettled cycle gives every order back.
      await mine(BigInt(armed.auction_time_unix + 3 * 86_400));
      await useTicket({ action: 'auction_claim', auction: 'opening', ticker: 'NVDA', order_id: kept.simulation.expected_order_id }, log);
    }
  } else log.push({ action: 'auction_order', built: false, error: `The opening auction did not arm: ${armed.stage}` });

  const built = log.filter((l) => l.built).length;
  const executed = log.filter((l) => l.executed).length;
  record('C4', 'Every ticket runs without revert, at its own block and when signed and sent', log.length === built && built === executed, {
    tickets: log.length, built, executed_on_fork: executed, actions: [...new Set(log.map((l) => l.action))], failures: log.filter((l) => !l.executed).slice(0, 5),
  });
  const over = approvals.filter((a) => a.approved !== a.most || (a.spent !== null && a.spent > a.approved));
  record('C6', 'An approval is never more than the trade may take', approvals.length >= 200 && over.length === 0, {
    approvals_checked: approvals.length, over_the_trade: over.length,
  });

}

async function claim5(blocks) {
  const cases = [];
  for (const [index, ttl] of [30, 180, 600].entries()) {
    await fundedFork(blocks[index]);
    const ticket = await ask('outcry_ticket', { action: 'swap', sender: AGENT, eligibility_confirmed: true, token_in: 'USDG', token_out: 'NVDA', amount_in: '1', ttl_seconds: ttl });
    for (const t of ticket.transactions.filter((t) => t.step === 'approve')) await execute(AGENT, t);
    const before = await Promise.all([balanceOf(USDG, AGENT), balanceOf(NVDA, AGENT)]);
    await mine(BigInt(ticket.expires.deadline_unix + 1));
    const swap = ticket.transactions.find((t) => t.step === 'swap');
    const reason = await rpc.call({ account: AGENT, to: swap.to, data: swap.data }).then(() => null, (error) => error.walk?.((e) => typeof e.data === 'string' || e.data?.errorName)?.data ?? error.details);
    const receipt = await execute(AGENT, swap);
    const after = await Promise.all([balanceOf(USDG, AGENT), balanceOf(NVDA, AGENT)]);
    const selector = typeof reason === 'string' ? reason.slice(0, 10) : null;
    const expected = encodeFunctionData({ abi: parseAbi(['function DeadlineExpired(uint64)']), functionName: 'DeadlineExpired', args: [0n] }).slice(0, 10);
    cases.push({ ttl_seconds: ttl, reverted: receipt.status === 'reverted', deadline_expired: selector === expected, funds_moved: before[0] !== after[0] || before[1] !== after[1] });
  }
  record('C5', 'A swap ticket used after its deadline fails and moves no funds', cases.every((c) => c.reverted && c.deadline_expired && !c.funds_moved), { cases });
}

async function claim7() {
  const history = createReadClient(FORK);
  let blockNumber = 0n;
  const pinned = { ...history, getBlock: (args) => history.getBlock(args ?? { blockNumber }) };
  const session = allTools({ client: pinned }).find((tool) => tool.name === 'outcry_session');
  const [poolId] = await upstream.readContract({ address: LENS, abi: LENS_ABI, functionName: 'listPools' });
  const config = await upstream.readContract({ address: LENS, abi: LENS_ABI, functionName: 'config', args: [poolId] });
  const assetId = config.asset0.toLowerCase().startsWith('0x9d718288') ? config.asset0 : config.asset1;
  const calendar = await upstream.readContract({ address: HOOK, abi: HOOK_ABI, functionName: 'calendarRegistry' });
  const leaf = (functionName, at_) => upstream.readContract({ address: calendar, abi: CALENDAR_ABI, functionName, args: [assetId], blockNumber: at_ }).catch(() => null);
  const names = ['UNKNOWN', 'PRE', 'REGULAR', 'POST', 'OVERNIGHT', 'CLOSED'];

  // Walk from one session change to the next, from the pool's first day up to ten minutes ago (or --until). The claim asks for five
  // trading days. A stretch the contract holds no interval for does not count as one, and the tool has to say UNKNOWN there.
  const checks = [];
  const gaps = [];
  const tradingDays = new Set();
  const etDay = (seconds) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(seconds * 1000));
  let time = unix('2026-12-17T08:00:00Z'); // the pool was listed in the Lens at 07:30Z that day
  const end = flag('until') ? unix(flag('until')) : Math.floor(Date.now() / 1000) - 600;
  let inGap = false;
  while (time < end) {
    const before = await blockAt(time);
    const covering = (await Promise.all([leaf('currentInterval', before), leaf('nextInterval', before)])).find((l) => l && Number(l.start) <= time && time < Number(l.end));
    if (!covering) {
      if (!inGap) {
        blockNumber = before;
        const got = (await session.run({})).pools[0].session;
        gaps.push({ at: new Date(time * 1000).toISOString(), got, match: got === 'UNKNOWN' });
        inGap = true;
      }
      time += 1800;
      continue;
    }
    inGap = false;
    const change = Number(covering.end);
    for (const [moment, side] of [[change - 90, 'before'], [change + 90, 'after']]) {
      if (moment > end) continue;
      blockNumber = await blockAt(moment);
      const stamp = Number((await upstream.getBlock({ blockNumber })).timestamp);
      // The reference: the leaf the contract holds for this instant, or the next one that was already bound before the change.
      const held = (await Promise.all([leaf('currentInterval', blockNumber), leaf('nextInterval', blockNumber), leaf('nextInterval', before)]))
        .find((l) => l && Number(l.start) <= stamp && stamp < Number(l.end));
      const got = (await session.run({})).pools[0].session;
      // Nothing held at this instant is the start of a gap, not a session: it goes with the gaps.
      if (!held) { gaps.push({ at: new Date(stamp * 1000).toISOString(), got, match: got === 'UNKNOWN' }); continue; }
      const expected = names[held.phase];
      if (expected === got && got === 'REGULAR') tradingDays.add(etDay(stamp));
      checks.push({ at: new Date(stamp * 1000).toISOString(), side, expected, got, match: expected === got });
    }
    time = change + 120;
  }
  const matched = checks.filter((c) => c.match).length;
  const gapsMatched = gaps.every((g) => g.match);
  const last = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' }).format(new Date((checks.at(-1) ? Date.parse(checks.at(-1).at) : end * 1000)));
  record('C7', `outcry_session matches the calendar contract on both sides of every session change, Dec 17 to ${last.replace('Dec ', '')}`,
    checks.length > 0 && matched === checks.length && gapsMatched && tradingDays.size >= 5, {
      window: `every session change from the pool listing (Dec 17, 2026) to ${last}`,
      trading_days: tradingDays.size, days: [...tradingDays].sort(),
      checks: checks.length, matched, sessions_seen: [...new Set(checks.map((c) => c.got))],
      differences: checks.filter((c) => !c.match).slice(0, 8), calendar_gaps: gaps,
    });
}

// Claim 8 is the one the team cannot make itself: a wallet it does not control sends the swap. The team's wallets are the list the
// activity page uses, plus the keeper and test wallets below.
const TEAM = [
  ...JSON.parse(readFileSync(at('../../../config/integrations/team-wallets.json'), 'utf8')).wallets.map((w) => w.address),
  '0x14B71d1BA5dE1e718B1f1e05c8ec0333FE1d0079',
  '0x072f9d4165DccBD9172023601d07bCE2FCF37072',
  '0xF6e272FBF862AE055949C61BC41E6395dfE20841',
  '0xb986a0A77a0df4A77659A63f719349E07b6C3b03',
  '0xaBd42eb3a8C1AB9B0Bb06f33a133B90bc71F2715',
  '0x2832CAB926eF3ae1093Aa37943e7082c1635B3b6',
  '0xbF7D95961719e9dD20079E1929218aff6d69376e',
  '0xB1D20ac3304499cE49c52A695c6051eDc6E3c102',
  '0x52Fc50E9e1aea66260a4816488b54a41A04664a2',
  '0xa5f3C4B63C974912f09f54d357a6Cf405968B7f1',
  '0x6C8bAF28eA08DD00A1A64EE350167A70A7b3E98a',
  '0x0c7c000000000000000000000000000000000001',
].map((a) => a.toLowerCase());

async function claim8() {
  const hash = flag('tx');
  if (!hash) throw new Error('Claim 8 needs --tx <hash of the outside swap>.');
  const [tx, receipt] = await Promise.all([upstream.getTransaction({ hash }), upstream.getTransactionReceipt({ hash })]);
  const sender = tx.from.toLowerCase();
  let call = null;
  try { call = decodeFunctionData({ abi: ROUTER_ABI, data: tx.input }); } catch { /* not a router call */ }
  const routerSwapCall = tx.to?.toLowerCase() === ROUTER.toLowerCase() && call?.functionName === 'swap';
  const TRANSFER = keccak256(toHex('Transfer(address,address,uint256)'));
  const moved = (token, position) => receipt.logs
    .filter((log) => log.address.toLowerCase() === token.toLowerCase() && log.topics[0] === TRANSFER && `0x${log.topics[position].slice(26)}` === sender)
    .reduce((sum, log) => sum + BigInt(log.data), 0n);
  const [paidUsdg, paidNvda, gotUsdg, gotNvda] = [moved(USDG, 1), moved(NVDA, 1), moved(USDG, 2), moved(NVDA, 2)];
  const traded = (paidUsdg > 0n && gotNvda > 0n) || (paidNvda > 0n && gotUsdg > 0n);
  record('C8', 'A wallet the team does not control swaps on mainnet from an Outcry ticket', receipt.status === 'success' && routerSwapCall && traded && !TEAM.includes(sender), {
    tx: hash, block: Number(receipt.blockNumber), sender: tx.from, team_wallet: TEAM.includes(sender), router_swap: routerSwapCall,
    paid: paidUsdg > 0n ? `${formatUnits(paidUsdg, 6)} USDG` : `${formatUnits(paidNvda, 18)} NVDA`,
    received: gotNvda > 0n ? `${formatUnits(gotNvda, 18)} NVDA` : `${formatUnits(gotUsdg, 6)} USDG`,
    ticket_origin: 'as reported by the sender: the chain does not show which tool built a transaction',
  });
}

try {
  if (only.has(1)) claim1();
  const needFork = [2, 3, 4, 5, 6].some((n) => only.has(n));
  const blocks = needFork ? await openBlocks(10) : [];
  if (needFork) console.log(`open blocks: ${blocks.join(', ')}`);
  if (only.has(2)) await claim2(blocks);
  if (only.has(3)) await claim3(blocks);
  if (only.has(4) || only.has(6)) await claims456(blocks);
  if (only.has(5)) await claim5(blocks);
  if (only.has(7)) await claim7();
  if (only.has(8)) await claim8();
} finally {
  stopFork();
}

if (process.argv.includes('--dry-run')) {
  console.log(JSON.stringify(results, (k, v) => (typeof v === 'bigint' ? String(v) : v), 2));
} else {
  mkdirSync(at('../../../evidence/outcry'), { recursive: true });
  const file = at('../../../evidence/outcry/claims.json');
  let previous = {};
  try { previous = Object.fromEntries(JSON.parse(readFileSync(file, 'utf8')).claims.map((c) => [c.id, c])); } catch { /* first run */ }
  const merged = Object.values({ ...previous, ...results }).sort((a, b) => a.id.localeCompare(b.id));
  writeFileSync(file, `${JSON.stringify({ module: 'outcry', version: VERSION, chainId: 4663, ranAt: new Date().toISOString(), method: 'Mainnet history and local Anvil forks of it. Nothing was sent to mainnet.', claims: merged }, (k, v) => (typeof v === 'bigint' ? String(v) : v), 2)}\n`);
  writeFileSync(at('../../../apps/web/components/integrate/outcry.json'), `${JSON.stringify({ ranAt: new Date().toISOString(), claims: merged.map(({ id, title, verdict, tx }) => ({ id, title, verdict, ...(tx ? { tx } : {}) })), quotes: merged.find((c) => c.id === 'C2'), refusals: merged.find((c) => c.id === 'C3')?.reverting_trades, tickets: merged.find((c) => c.id === 'C4')?.tickets }, null, 2)}\n`);
  console.log(`\n${merged.filter((c) => c.verdict === 'PASS').length}/${merged.length} PASS -> evidence/outcry/claims.json`);
  process.exit(merged.every((c) => c.verdict === 'PASS') ? 0 : 1);
}
