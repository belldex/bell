// Transactions are run together against one block with eth_simulateV1. Nothing is signed or sent.
import { encodeFunctionData, erc20Abi, toHex } from 'viem';
import { HOOK_ABI, ROUTER_ABI } from './abi.mjs';
import { HOOK, ROUTER } from './addresses.mjs';
import { OutcryError, cleanMessage, decodeRevert } from './errors.mjs';

const MIN_SQRT_LIMIT = 4295128740n;
const MAX_SQRT_LIMIT = 1461446703485210103287273052203988822378723970341n;

export async function swapRequest({ client, block, market, zeroForOne, exactInput, specified, limit, sender, ttlSeconds = 180 }) {
  const [nonce, configHash] = await Promise.all([
    client.readContract({ address: ROUTER, abi: ROUTER_ABI, functionName: 'nonces', args: [sender], blockNumber: block.number }),
    client.readContract({ address: HOOK, abi: HOOK_ABI, functionName: 'configHash', args: [market.poolId], blockNumber: block.number }),
  ]);
  return {
    hook: HOOK,
    poolId: market.poolId,
    zeroForOne,
    exactInput,
    amountSpecified: specified,
    limitAmount: limit,
    sqrtPriceLimitX96: zeroForOne ? MIN_SQRT_LIMIT : MAX_SQRT_LIMIT,
    recipient: sender,
    nonce,
    deadline: block.timestamp + BigInt(ttlSeconds),
    expectedConfigHash: configHash,
    wrapInput: false,
    unwrapOutput: false,
    unwrapRefund: false,
  };
}

export const approval = (token, spender, value) => ({
  step: 'approve',
  to: token,
  data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, value] }),
});

export const swapCall = (request) => ({ step: 'swap', to: ROUTER, data: encodeFunctionData({ abi: ROUTER_ABI, functionName: 'swap', args: [request] }) });

/** Runs the calls in order from the sender. `revert` explains the first one that fails. */
export async function simulate({ client, block, sender, calls }) {
  let results;
  try {
    const response = await client.request({
      method: 'eth_simulateV1',
      params: [{ blockStateCalls: [{ calls: calls.map(({ to, data }) => ({ from: sender, to, data })) }] }, toHex(block.number)],
    });
    results = response[0].calls;
  } catch (error) {
    throw new OutcryError('SIMULATION_FAILED', `This RPC could not simulate the transaction (eth_simulateV1): ${cleanMessage(error)}`);
  }
  const failed = results.find((r) => r.status !== '0x1');
  if (failed) {
    const data = failed.error?.data && failed.error.data !== '0x' ? failed.error.data : failed.returnData;
    return { success: false, revert: decodeRevert(data) };
  }
  return { success: true, returnData: results[results.length - 1].returnData, gas: results.reduce((sum, r) => sum + BigInt(r.gasUsed), 0n) };
}
