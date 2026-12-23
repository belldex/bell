import { describe, expect, it, vi } from 'vitest';
import { activateCalendars, rpcUrls, scrub } from '../src/v71-tick.mjs';

const env = {
  BELL_TRANSACTION_PRIVATE_KEY: `0x${'11'.repeat(32)}`,
  BELL_ANT_KEEPER: 'off',
  BELL_ANT_CONFIG: JSON.stringify({ assetId: 'ant', calendar: {}, extraCalendars: [{ label: 'NVDA', assetId: 'nvda' }] }),
};
const urls = ['https://one.invalid/key-a', 'https://two.invalid/key-b'];

describe('v7.1 tick', () => {
  it('tries the next RPC when one refuses, and keeps the endpoint key out of the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('x'), { shortMessage: 'Missing or invalid parameters.', details: `bad request at ${urls[0]}` }))
      .mockResolvedValue({ status: 'calendar-current', phase: 4 });
    const results = await activateCalendars(env, { nowSeconds: 1, urls, run });
    expect(results).toEqual({ NVDA: { status: 'calendar-current', phase: 4 } });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1][0].cfg.assetId).toBe('nvda');
    expect(JSON.stringify(log.mock.calls)).not.toContain('key-a');
    log.mockRestore();
  });

  it('reports the reason when every RPC refuses', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = vi.fn().mockRejectedValue(new Error(`boom ${urls[1]}`));
    const results = await activateCalendars(env, { nowSeconds: 1, urls, run });
    expect(results.NVDA).toEqual({ status: 'failed', reason: 'boom [url]' });
    log.mockRestore();
  });

  it('orders RPCs and drops duplicates', () => {
    expect(rpcUrls({ BELL_RPC_URL: 'a', RH_MAINNET_RPC_PRIMARY: 'a', RH_MAINNET_RPC_SECONDARY: 'b' })).toEqual(['a', 'b']);
    expect(scrub({ shortMessage: 'no', details: 'because' })).toBe('no | because');
  });
});
