// Approval and swap run together against one block with eth_simulateV1. Nothing is signed or sent.
import { decodeFunctionResult, encodeFunctionData, erc20Abi, toHex } from 'viem';
import { HOOK_ABI, ROUTER_ABI } from './abi.mjs';
import { HOOK, ROUTER } from './addresses.mjs';
import { OutcryError, cleanMessage, decodeRevert } from './errors.mjs';

const MIN_SQRT_LIMIT = 4295128740n;
const MAX_SQRT_LIMIT = 1461446703485210103287273052203988822378723970341n;

export async function swapRequest({ client, block, market, zeroForOne, amountIn, minOut, sender, ttlSeconds = 180 }) {
  const [nonce, configHash] = await Promise.all([
    client.readContract({ address: ROUTER, abi: ROUTER_ABI, functionName: 'nonces', args: [sender], blockNumber: block.number }),
    client.readContract({ address: HOOK, abi: HOOK_ABI, functionName: 'configHash', args: [market.poolId], blockNumber: block.number }),
  ]);
  return {
    hook: HOOK,
    poolId: market.poolId,
    zeroForOne,
    exactInput: true,
    amountSpecified: amountIn,
    limitAmount: minOut,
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

export async function simulateSwap({ client, block, tokenIn, request, sender, allowance }) {
  const calls = [];
  if (allowance < request.amountSpecified) {
    calls.push({ from: sender, to: tokenIn.address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [ROUTER, request.amountSpecified] }) });
  }
  calls.push({ from: sender, to: ROUTER, data: encodeFunctionData({ abi: ROUTER_ABI, functionName: 'swap', args: [request] }) });

  let results;
  try {
    const response = await client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ calls }] }, toHex(block.number)] });
    results = response[0].calls;
  } catch (error) {
    throw new OutcryError('SIMULATION_FAILED', `This RPC could not simulate the swap (eth_simulateV1): ${cleanMessage(error)}`);
  }

  const last = results[results.length - 1];
  const approvalNeeded = calls.length === 2;
  if (last.status === '0x1') {
    const [, amountOut] = decodeFunctionResult({ abi: ROUTER_ABI, functionName: 'swap', data: last.returnData });
    return { success: true, approvalNeeded, amountOut, gas: results.reduce((sum, r) => sum + BigInt(r.gasUsed), 0n), calls };
  }
  const failed = results.find((r) => r.status !== '0x1');
  const data = failed.error?.data && failed.error.data !== '0x' ? failed.error.data : failed.returnData;
  return { success: false, approvalNeeded, revert: decodeRevert(data), calls };
}
