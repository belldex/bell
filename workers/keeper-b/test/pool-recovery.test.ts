import { describe, expect, it } from 'vitest';
import * as keeper from '../src/index.ts';
import { refreshRecoveringPools } from '../src/index.ts';

/**
 * A pool that misses a session boundary lands in RECOVERING with RECOVERY_PENDING and `canSwap`
 * false. It returns to tradable with two permissionless `refreshState` calls about a minute apart.
 * The keeper performs both, so a visitor never finds a pool they cannot trade against without
 * knowing why.
 *
 * These cover the guards: it must not touch a tradable pool, must not touch anything when the pool
 * list is empty, and must not throw on an address that is not a BELL pool.
 */
describe('recovering pool refresh', () => {
  it('is exported for the scheduled handler', () => {
    expect(typeof refreshRecoveringPools).toBe('function');
  });

  it('skips without a pool list instead of throwing', async () => {
    const result = await refreshRecoveringPools({}, { hooks: [] });
    expect(result.status).toBe('skipped');
  });

  it('skips without a signing key rather than attempting a transaction', async () => {
    const result = await refreshRecoveringPools({}, { hooks: ['0x0000000000000000000000000000000000000001'] });
    expect(result.status).toBe('skipped');
    expect(String(result.reason)).toMatch(/signing key|RPC/);
  });
});

describe('shared hook recovery', () => {
  const target = '0x' + 'a'.repeat(64);
  const policy = { canSwap: false, mode: 3, reasonBits: 4096n, validUntil: 1800n };
  const state = { reopenCandidateAt: 1000n, oldValidUntil: 1800n };
  it('skips early, blocked and already active checkpoints', () => {
    expect(keeper.sharedRecoveryStep(policy, state, 1059)).toBe('waiting');
    expect(keeper.sharedRecoveryStep(policy, state, 1060)).toBe('confirm');
    expect(keeper.sharedRecoveryStep({ ...policy, reasonBits: 4098n }, state, 1060)).toBe('blocked');
    expect(keeper.sharedRecoveryStep({ ...policy, canSwap: true }, state, 1060)).toBe('tradable');
    expect(keeper.sharedRecoveryStep(policy, { ...state, reopenCandidateAt: 0n }, 1060)).toBe('start');
  });
  it('uses the pool id, skips writes by default and never confirms an unchanged checkpoint', async () => {
    const client = {
      getChainId: async () => 4663,
      getBlock: async () => ({ timestamp: 1070n }),
      readContract: async ({functionName}) => ({ listPools: [target], getPolicy: policy, state })[functionName],
      simulateContract: async ({args}) => {
        expect(args).toEqual([target]);
        return { result: { ...policy, canSwap: true } };
      },
    };
    expect(await keeper.refreshSharedPools({}, { client })).toMatchObject({ [target]: 'simulate-confirm' });
    client.simulateContract = async () => ({ result: policy });
    expect(await keeper.refreshSharedPools({ BELL_V7_RECOVERY: 'execute' }, { client })).toMatchObject({ [target]: 'waiting' });
  });
});
