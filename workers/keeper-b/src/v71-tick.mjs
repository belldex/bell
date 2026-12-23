/**
 * The v7.1 part of the cron tick: switch on the current calendar interval, then recover shared pools.
 *
 * This runs inside the KeeperState Durable Object, not in the cron handler. A Free plan cron invocation gets 10 ms of CPU, and rebuilding a
 * calendar plus signing a transaction needs more than that, so the handler was killed before it could activate anything. A Durable Object request
 * has its own 30 s budget. The two steps run one after the other because they sign with the same key.
 */
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { runAntCalendar } from './ant-calendar.mjs';

/** Error text for logs and /status: viem's short message plus what the RPC itself said, with endpoint URLs (they carry keys) removed. */
export function scrub(error) {
  return [error?.shortMessage ?? error?.message ?? String(error), error?.details]
    .filter(Boolean).join(' | ').replace(/https?:\/\/[^\s"'`]+/g, '[url]').slice(0, 300);
}

export function rpcUrls(env) {
  return [...new Set([env.BELL_RPC_URL, env.RH_MAINNET_RPC_PRIMARY, env.RH_MAINNET_RPC_SECONDARY].filter(Boolean))];
}

/** Activates every configured calendar. An RPC that refuses a call is skipped and the next one is tried. */
export async function activateCalendars(env, { nowSeconds, urls = rpcUrls(env), run = runAntCalendar } = {}) {
  if (!env.BELL_ANT_CONFIG || !env.BELL_TRANSACTION_PRIVATE_KEY || urls.length === 0) return {};
  const cfg = JSON.parse(env.BELL_ANT_CONFIG);
  const targets = [
    ...(env.BELL_ANT_KEEPER !== 'off' ? [{ label: 'ANT', cfg }] : []),
    ...(cfg.extraCalendars ?? []).map((extra) => ({ label: extra.label, cfg: { ...cfg, ...extra } })),
  ];
  const account = privateKeyToAccount(env.BELL_TRANSACTION_PRIVATE_KEY);
  const results = {};
  for (const target of targets) {
    for (const [index, url] of urls.entries()) {
      try {
        const client = createPublicClient({ transport: http(url) });
        const wallet = createWalletClient({ account, transport: http(url) });
        results[target.label] = await run({ cfg: target.cfg, client, wallet, account, nowSeconds });
        break;
      } catch (error) {
        results[target.label] = { status: 'failed', reason: scrub(error) };
        console.error('scheduled calendar failed', target.label, `rpc ${index + 1}/${urls.length}`, scrub(error));
      }
    }
    if (results[target.label]?.status === 'calendar-activated') console.log('scheduled calendar', target.label, JSON.stringify(results[target.label]));
  }
  return results;
}
