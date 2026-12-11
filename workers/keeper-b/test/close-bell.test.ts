import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { tick } from '../src/close-bell.mjs';
import deploy from '../../../evidence/v5/deploy.json' with { type: 'json' };
import nestDeploy from '../../../evidence/nest/deploy.json' with { type: 'json' };

const DEPLOYER_KEY = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const BUYER_KEY = '0xabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
const deployerAddr = privateKeyToAccount(DEPLOYER_KEY).address;
const buyerAddr = privateKeyToAccount(BUYER_KEY).address;

const NVDA = deploy.auctions.NVDA;
const ANT = deploy.auctions.ANT;
const USDG = NVDA.config.quoteToken;
const NVDA_TOKEN = NVDA.config.baseToken;
const ANT_TOKEN = ANT.config.baseToken;
const NEST_1 = '0x000000000000000000000000000000000000n101'.replace('n', 'a');
const NEST_2 = '0x000000000000000000000000000000000000b202';

function makeHarness({
  timestamp,
  nvdaStage = 2,
  antStage = 2,
  nvdaCloseTime,
  antCloseTime,
  nvdaOrders = [],
  antOrders = [],
  batches = {},
  finalized = false,
  balances = {},
  allowances = {},
  nestCount = 2n,
  nvdaSampleCount = 3n,
  antSampleCount = 3n,
  antSampleAt = 0,
} = {}) {
  const writes = [];
  const defaultBal = {
    [`${USDG}:${deployerAddr}`.toLowerCase()]: 0n,
    [`${USDG}:${buyerAddr}`.toLowerCase()]: 0n,
    [`${NVDA_TOKEN}:${deployerAddr}`.toLowerCase()]: 10n ** 16n, // 0.01 NVDA
    [`${ANT_TOKEN}:${deployerAddr}`.toLowerCase()]: 2n * 10n ** 16n, // 0.02 ANT
    ...Object.fromEntries(Object.entries(balances).map(([k, v]) => [k.toLowerCase(), v])),
  };
  const defaultAllow = Object.fromEntries(Object.entries(allowances).map(([k, v]) => [k.toLowerCase(), v]));
  let nonce = 10;

  const client = {
    getBlock: async () => ({ timestamp: BigInt(timestamp) }),
    getTransactionCount: async () => nonce++,
    readContract: async ({ address, functionName, args = [] }) => {
      const a = address.toLowerCase();
      if (functionName === 'currentInterval') return { phase: 2 };
      if (functionName === 'nestCount') return nestCount;
      if (functionName === 'nestAt') return Number(args[0]) === 0 ? NEST_1 : NEST_2;
      if (functionName === 'batches') {
        const key = `${a}:${args[0].toLowerCase()}:${args[1]}`;
        const hit = batches[args[0].toLowerCase()] ?? batches[key];
        return hit ?? [20261210, false, false, 0, 0, 0n, 0n, 0n, 0n, false, false];
      }
      if (functionName === 'balanceOf') return defaultBal[`${a}:${args[0].toLowerCase()}`] ?? 0n;
      if (functionName === 'allowance') return defaultAllow[`${a}:${args[0].toLowerCase()}:${args[1].toLowerCase()}`] ?? 0n;
      if (functionName === 'referenceNow') {
        if (a === NVDA.address.toLowerCase()) return [130n * 10n ** 18n, BigInt(timestamp), true];
        if (a === ANT.address.toLowerCase()) return [100n * 10n ** 18n, BigInt(timestamp), true];
      }
      if (functionName === 'currentStage') return a === NVDA.address.toLowerCase() ? nvdaStage : antStage;
      if (functionName === 'cycleId') return 4n;
      if (functionName === 'closeTime') return BigInt(a === NVDA.address.toLowerCase() ? nvdaCloseTime : antCloseTime);
      if (functionName === 'cycleOrderCount') return a === NVDA.address.toLowerCase() ? nvdaOrders.length : antOrders.length;
      if (functionName === 'cycleOrderId') return Number(args[1]) + 1;
      if (functionName === 'order') {
        const list = a === NVDA.address.toLowerCase() ? nvdaOrders : antOrders;
        return list[Number(args[0]) - 1];
      }
      if (functionName === 'sampleCount') return a === NVDA.address.toLowerCase() ? nvdaSampleCount : antSampleCount;
      if (functionName === 'sampleAt') return [BigInt(antSampleAt), 10n ** 30n];
      if (functionName === 'cycleSummary') return [BigInt(nvdaCloseTime ?? timestamp), BigInt((nvdaCloseTime ?? timestamp) + 900), 4, 10n ** 30n, 1n, finalized];
      throw new Error(`Unexpected readContract ${address}.${functionName}`);
    },
    simulateContract: async ({ account, address, functionName, args }) => ({
      request: { account, address, functionName, args },
    }),
    waitForTransactionReceipt: async ({ hash }) => ({ status: 'success', hash }),
  };

  const wallet = (account) => ({
    writeContract: async (req) => {
      writes.push({
        from: account.address,
        to: req.address,
        fn: req.functionName,
        args: req.args,
        nonce: req.nonce,
      });
      return `0x${String(writes.length).padStart(64, '0')}`;
    },
  });

  return { client, wallet, writes };
}

describe('close-bell Cloudflare worker with v6 Nest', () => {
  const baseEnv = {
    RPC_URL: 'https://rpc.example.invalid',
    DEPLOYER_KEY,
    BUYER_KEY,
    CLOSE_DAYS: '2026-12-10,2026-12-11',
    NEST_FALLBACK_ANT_DAYS: '2026-12-10',
  };

  it('skips ANT counterparty sell on NEST_FALLBACK_ANT_DAYS while submitting both Nest batches', async () => {
    // 2026-12-10 20:51:00 UTC = inside 15:50-16:00 ET window
    const ts = Math.floor(Date.parse('2026-12-10T20:51:00Z') / 1000);
    const nvdaSellId = [`${NVDA_TOKEN}:${deployerAddr}`.toLowerCase(), 1n];
    const h = makeHarness({
      timestamp: ts,
      nvdaCloseTime: Math.floor(Date.parse('2026-12-10T21:00:00Z') / 1000),
      antCloseTime: Math.floor(Date.parse('2026-12-10T21:00:00Z') / 1000),
      nvdaOrders: [[deployerAddr, 100n, 100n, 4n, false, false, false]], // deployer NVDA sell already on book
      allowances: Object.fromEntries([[`${NVDA_TOKEN}:${deployerAddr}:${NVDA.address}`.toLowerCase(), 10n ** 18n]]),
      balances: Object.fromEntries([nvdaSellId]),
    });

    const res = await tick(baseEnv, { client: h.client, wallet: h.wallet, log: () => {} });
    expect(res).toContain('Nest submitBatch NVDA: success');
    expect(res).toContain('Nest submitBatch ANT: success');
    expect(h.writes).toHaveLength(2);
    expect(h.writes[0]).toMatchObject({ to: nestDeploy.router, fn: 'submitBatch', nonce: 10 });
    expect(h.writes[1]).toMatchObject({ to: nestDeploy.router, fn: 'submitBatch', nonce: 11 });
    expect(h.writes[0].args[0]).toBe(NVDA_TOKEN);
    expect(h.writes[1].args[0]).toBe(ANT_TOKEN);
    expect(h.writes[0].args[1]).toEqual([NEST_1, NEST_2]);
  });

  it('submits deployer ANT counterparty sell BEFORE Nest ANT batch on normal days (2026-12-11)', async () => {
    const ts = Math.floor(Date.parse('2026-12-11T20:51:00Z') / 1000);
    const h = makeHarness({
      timestamp: ts,
      nvdaCloseTime: Math.floor(Date.parse('2026-12-11T21:00:00Z') / 1000),
      antCloseTime: Math.floor(Date.parse('2026-12-11T21:00:00Z') / 1000),
      nvdaOrders: [[deployerAddr, 100n, 100n, 4n, false, false, false]],
      allowances: {
        [`${NVDA_TOKEN}:${deployerAddr}:${NVDA.address}`]: 10n ** 18n,
        [`${ANT_TOKEN}:${deployerAddr}:${ANT.address}`]: 10n ** 18n,
      },
    });

    const res = await tick(baseEnv, { client: h.client, wallet: h.wallet, log: () => {} });
    expect(res).toContain('ANT counterparty sell: success');
    expect(res).toContain('Nest submitBatch NVDA: success');
    expect(h.writes[0]).toMatchObject({ to: ANT.address, fn: 'submitOrder' });
    expect(h.writes[0].args[0]).toBe(false); // sell order
    expect(h.writes[1]).toMatchObject({ to: nestDeploy.router, fn: 'submitBatch' });
  });

  it('waits <=10s when MIN_SAMPLE_GAP is almost met instead of skipping a full minute', async () => {
    const ts = Math.floor(Date.parse('2026-12-11T20:54:04Z') / 1000);
    const sleeps = [];
    const h = makeHarness({
      timestamp: ts,
      nvdaCloseTime: Math.floor(Date.parse('2026-12-11T21:00:00Z') / 1000),
      antCloseTime: Math.floor(Date.parse('2026-12-11T21:00:00Z') / 1000),
      nvdaOrders: [[deployerAddr, 100n, 100n, 4n, false, false, false]],
      antOrders: [[deployerAddr, 100n, 100n, 4n, false, false, false]],
      batches: {
        [NVDA_TOKEN.toLowerCase()]: [20261211, true, false, 1, 0, 10n, 10n, 1n, 0n, true, false],
        [ANT_TOKEN.toLowerCase()]: [20261211, true, false, 1, 0, 10n, 10n, 1n, 0n, true, false],
      },
      antSampleCount: 1n,
      antSampleAt: ts - 57, // 3 seconds short of 60s gap
    });

    const res = await tick(baseEnv, {
      client: h.client,
      wallet: h.wallet,
      log: () => {},
      sleep: async (ms) => { sleeps.push(ms); },
    });
    expect(sleeps).toEqual([4000]);
    expect(res).toBe('sample ANT: success');
  });

  it('distributes finalized Nest batches and claims deployer ANT order post-close', async () => {
    const closeTs = Math.floor(Date.parse('2026-12-11T21:00:00Z') / 1000);
    const ts = closeTs + 90;
    const h = makeHarness({
      timestamp: ts,
      nvdaStage: 4,
      antStage: 4,
      nvdaCloseTime: closeTs,
      antCloseTime: closeTs,
      finalized: true,
      batches: {
        [NVDA_TOKEN.toLowerCase()]: [20261211, true, false, 1, 0, 10n, 10n, 1n, 0n, true, false],
        [ANT_TOKEN.toLowerCase()]: [20261211, true, false, 1, 0, 10n, 10n, 1n, 0n, true, false],
      },
    });

    const res = await tick(baseEnv, { client: h.client, wallet: h.wallet, log: () => {} });
    expect(res).toBe('Nest distributeBatch NVDA: success; Nest distributeBatch ANT: success');
    expect(h.writes.map((w) => [w.to, w.fn, w.args])).toEqual([
      [nestDeploy.router, 'distributeBatch', [NVDA_TOKEN, 4n]],
      [nestDeploy.router, 'distributeBatch', [ANT_TOKEN, 4n]],
    ]);
  });
});
