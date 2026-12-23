/**
 * Durable Object that owns the keeper schedule and its observable state.
 *
 * The alarm is persisted before any network work, so a crash mid-tick still leaves the next
 * wakeup scheduled. Every tick result (published / skipped / failed) is stored so /status can
 * explain why the keeper is not publishing instead of leaving a silent gap.
 */
import { decodeAbiParameters, parseAbiParameters } from 'viem';
import { refreshSharedPools, runQuote, runTick } from './index.ts';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { runAntKeeper } from './ant-keeper.mjs';
import { activateCalendars, rpcUrls, scrub } from './v71-tick.mjs';

const ALARM_INTERVAL_MS = 90_000;
const HISTORY_LIMIT = 20;

export function nextAlarmTimestamp(nowMilliseconds) {
  if (!Number.isSafeInteger(nowMilliseconds) || nowMilliseconds < 0) {
    throw new RangeError('alarm time must be a non-negative safe integer');
  }
  return (Math.floor(nowMilliseconds / ALARM_INTERVAL_MS) + 1) * ALARM_INTERVAL_MS;
}

export class KeeperState {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);

    // Scheduled maintenance runs in the worker, not in this object, so its outcome would otherwise
    // exist only as a console line. The calendar went empty for two days behind exactly that gap.
    // Recording it here makes the last repair attempt readable from /status.
    if (url.pathname === '/maintenance') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      let payload = null;
      try { payload = await request.json(); } catch { payload = { status: 'unreadable' }; }
      const at = new Date().toISOString();
      await this.ctx.storage.put('lastMaintenance', { at, ...payload });
      const log = (await this.ctx.storage.get('maintenanceLog')) ?? [];
      log.push({ at, status: payload?.status ?? null, assets: payload?.assets ?? null });
      await this.ctx.storage.put('maintenanceLog', log.slice(-HISTORY_LIMIT));
      return Response.json({ ok: true, at });
    }

    // The cron handler's v7.1 work (see v71-tick.mjs). Only the handler reaches this path.
    if (url.pathname === '/v71') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      return Response.json(await this.v71(Number(url.searchParams.get('now')) || Math.floor(Date.now() / 1000)));
    }

    if (url.pathname === '/auction-settlement') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      let payload = null;
      try { payload = await request.json(); } catch { payload = { status: 'unreadable' }; }
      const at = new Date().toISOString();
      await this.ctx.storage.put('lastAuctionSettlement', { at, ...payload });
      const log = (await this.ctx.storage.get('auctionSettlementLog')) ?? [];
      log.push({ at, status: payload?.status ?? null, eligibleCount: payload?.eligibleCount ?? null });
      await this.ctx.storage.put('auctionSettlementLog', log.slice(-HISTORY_LIMIT));
      return Response.json({ ok: true, at });
    }

    // Incremental pool directory cache: the scan cursor and immutable per-pool metadata, so a
    // request does not re-read config/symbol/decimals for every pool on every call.
    if (url.pathname === '/poolcache') {
      if (request.method === 'POST') {
        let cache = null;
        try { cache = await request.json(); } catch { cache = null; }
        if (cache && typeof cache === 'object') await this.ctx.storage.put('poolCache', cache);
        return Response.json({ ok: true });
      }
      return Response.json((await this.ctx.storage.get('poolCache')) ?? null);
    }

    // Known pool hooks, cached so the scheduled handler can refresh recovering pools without
    // repeating the factory log scan on every tick.
    if (url.pathname === '/hooks') {
      if (request.method === 'POST') {
        let hooks = [];
        try { hooks = await request.json(); } catch { hooks = []; }
        if (Array.isArray(hooks)) await this.ctx.storage.put('knownHooks', hooks);
        return Response.json({ ok: true, count: Array.isArray(hooks) ? hooks.length : 0 });
      }
      return Response.json({ hooks: (await this.ctx.storage.get('knownHooks')) ?? [] });
    }

    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });

    if (url.pathname === '/quote') {
      const headers = { 'cache-control': 'no-store' };
      try {
        const symbol = url.searchParams.get('symbol');
        const bundle = await runQuote(this.env, symbol);
        // Revalidate the chain on every request before reusing a bundle. Serialize only the
        // cache update so concurrent callers receive the same report without reserving it.
        const [stream] = decodeAbiParameters(parseAbiParameters('(bytes32 descriptorId,bytes32 feedId,uint8 phase,uint128 price18,uint64 observedAt,uint64 inputAt,uint64 validFrom,uint64 expiresAt,uint64 validUntil,bytes32 reportHash),bytes'), bundle.reports[0]);
        const context = JSON.stringify([this.env.BELL_EXPECTED_CHAIN_ID, this.env.YAHOO_SOURCE_VERIFIER_ADDRESS,
          this.env.BELL_MAINNET_ASSETS, bundle.assetId, stream.phase]);
        const reusable = await this.ctx.blockConcurrencyWhile(async () => {
          const key = `quoteBundle:${symbol}`;
          const cached = await this.ctx.storage.get(key);
          if (cached?.context === context
            && cached.bundle.directSample.observedAt === bundle.directSample.observedAt
            && BigInt(cached.bundle.directSample.validUntil) > BigInt(Math.floor(Date.now() / 1000))) return cached.bundle;
          await this.ctx.storage.put(key, { context, bundle });
          return bundle;
        });
        return Response.json(reusable, { headers });
      } catch (error) {
        const detail = String(error?.shortMessage ?? error?.message ?? error)
          .replace(/https?:\/\/[^\s"'`]+/g, '[url]')
          .slice(0, 240);
        console.error('quote handler failed', error?.name ?? 'Error', detail);
        return Response.json({ error: error.status ? error.message : 'quote service unavailable' }, { status: error.status || 503, headers });
      }
    }
    if (this.env.BELL_ORACLE_MODE === 'pull' && ['/tick', '/ensure-alarm'].includes(url.pathname)) {
      await this.ctx.storage.deleteAlarm();
      return Response.json({ error: 'scheduled transactions disabled in pull mode' }, { status: 409 });
    }
    if (url.pathname === '/ensure-alarm') {
      const alarmAt = await this.ensureAlarm();
      return Response.json({ alarmAt });
    }
    if (url.pathname === '/status') {
      return Response.json({
        alarmAt: await this.ctx.storage.getAlarm(),
        tickCount: (await this.ctx.storage.get('tickCount')) ?? 0,
        publishedCount: (await this.ctx.storage.get('publishedCount')) ?? 0,
        lastResult: (await this.ctx.storage.get('lastResult')) ?? null,
        lastTickAt: (await this.ctx.storage.get('lastTickAt')) ?? null,
        history: (await this.ctx.storage.get('history')) ?? [],
        lastV71: (await this.ctx.storage.get('lastV71')) ?? null,
        lastMaintenance: (await this.ctx.storage.get('lastMaintenance')) ?? null,
        maintenanceLog: (await this.ctx.storage.get('maintenanceLog')) ?? [],
        lastAuctionSettlement: (await this.ctx.storage.get('lastAuctionSettlement')) ?? null,
        auctionSettlementLog: (await this.ctx.storage.get('auctionSettlementLog')) ?? [],
      });
    }
    if (url.pathname === '/tick') {
      const result = await this.tick();
      return Response.json(result);
    }
    return new Response('Not found', { status: 404 });
  }

  async v71(nowSeconds) {
    // A tick that is still waiting for a receipt must not be joined by a second one signing with the same key.
    if (this.v71Running) return { status: 'busy' };
    this.v71Running = true;
    const result = { at: new Date().toISOString(), calendars: {}, sharedRecovery: null };
    try {
      try { result.calendars = await activateCalendars(this.env, { nowSeconds }); }
      catch (error) { result.calendars = { status: 'failed', reason: scrub(error) }; console.error('scheduled calendar failed', scrub(error)); }
      if (this.env.BELL_ANT_KEEPER !== 'off' && this.env.BELL_ANT_CONFIG && this.env.BELL_TRANSACTION_PRIVATE_KEY) {
        try {
          const url = rpcUrls(this.env)[0];
          const account = privateKeyToAccount(this.env.BELL_TRANSACTION_PRIVATE_KEY);
          const keeper = await runAntKeeper({ cfg: JSON.parse(this.env.BELL_ANT_CONFIG), delegateKey: this.env.ANT_DELEGATE_PRIVATE_KEY,
            client: createPublicClient({ transport: http(url) }), wallet: createWalletClient({ account, transport: http(url) }), account });
          if (keeper.status === 'acted') console.log('scheduled ANT keeper', JSON.stringify(keeper));
        } catch (error) { console.error('scheduled ANT keeper failed', scrub(error)); }
      }
      if (['simulate', 'execute'].includes(this.env.BELL_V7_RECOVERY)) {
        try {
          result.sharedRecovery = await refreshSharedPools(this.env);
          console.log('shared recovery', JSON.stringify(result.sharedRecovery));
        } catch (error) {
          result.sharedRecovery = { status: 'failed', reason: scrub(error) };
          console.error('shared recovery failed', scrub(error));
        }
      }
      await this.ctx.storage.put('lastV71', result);
      return result;
    } finally {
      this.v71Running = false;
    }
  }

  async ensureAlarm() {
    if (this.env.BELL_ORACLE_MODE === 'pull') {
      await this.ctx.storage.deleteAlarm();
      return null;
    }
    const desired = nextAlarmTimestamp(Date.now());
    const existing = await this.ctx.storage.getAlarm();
    if (existing === null || existing > desired) await this.ctx.storage.setAlarm(desired);
    return await this.ctx.storage.getAlarm();
  }

  async tick() {
    if (this.env.BELL_ORACLE_MODE === 'pull') {
      await this.ctx.storage.deleteAlarm();
      return { status: 'skipped', reason: 'scheduled transactions disabled in pull mode' };
    }
    // Persist the next wakeup before any network work so a crash cannot stop the schedule.
    await this.ensureAlarm();
    const at = new Date().toISOString();
    let result;
    try {
      result = await runTick(this.env);
    } catch (error) {
      result = { status: 'failed', reason: String(error?.message ?? error).slice(0, 300) };
    }

    const current = await this.ctx.storage.get('tickCount');
    const safeCount = Number.isSafeInteger(current) && current >= 0 ? current : 0;
    await this.ctx.storage.put('tickCount', safeCount + 1);
    await this.ctx.storage.put('lastTickAt', at);
    await this.ctx.storage.put('lastResult', result);

    if (result.status === 'published') {
      const published = await this.ctx.storage.get('publishedCount');
      await this.ctx.storage.put('publishedCount', (Number.isSafeInteger(published) ? published : 0) + 1);
    }

    const history = (await this.ctx.storage.get('history')) ?? [];
    history.push({ at, status: result.status, reason: result.reason ?? null, canSwap: result.canSwap ?? null });
    await this.ctx.storage.put('history', history.slice(-HISTORY_LIMIT));

    return { at, ...result };
  }

  async alarm() {
    await this.tick();
  }
}
