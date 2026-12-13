// BELL Perps testnet keeper. A Durable Object re-arms its own alarm, so no cron trigger is needed.
import { DurableObject } from 'cloudflare:workers';
import { formatEther } from 'viem';
import deployment from '../../../evidence/deploy/perps-testnet-46630.json';
import { runKeeper } from './keeper.mjs';

const PERIOD = 5 * 60_000;
const LOW_GAS = 200_000_000_000_000n; // 0.0002 ETH

export class PerpsKeeper extends DurableObject {
  async ensure() {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 1_000);
    return this.ctx.storage.get('last');
  }

  async alarm() {
    // Re-arm first: a failed run must not stop the next one.
    await this.ctx.storage.setAlarm(Date.now() + PERIOD);
    const state = (await this.ctx.storage.get('state')) ?? {};
    const result = await runKeeper({
      deployment,
      rpc: this.env.RPC_URL,
      logRpc: this.env.LOG_RPC_URL,
      mainnetRpc: this.env.MAINNET_RPC_URL,
      privateKey: this.env.PERPS_KEEPER_PRIVATE_KEY,
      state,
    });
    await this.ctx.storage.put('state', result.state);
    await this.ctx.storage.put('last', {
      at: new Date().toISOString(),
      transactions: result.log.length,
      gasEth: formatEther(result.gas),
    });
    for (const entry of result.log) console.log(entry.status, entry.label, entry.hash);
    if (result.gas < LOW_GAS) console.warn(`keeper gas low: ${formatEther(result.gas)} ETH`);
  }
}

export default {
  // Any request arms the alarm if it is not armed, and reports the last run. It can do nothing else.
  async fetch(_request, env) {
    const keeper = env.KEEPER.get(env.KEEPER.idFromName('testnet'));
    return Response.json({ keeper: 'bell-perps testnet', last: (await keeper.ensure()) ?? null });
  },
};
