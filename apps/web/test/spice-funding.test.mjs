import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getTokenByAddress } from '@spicenet-io/spiceflow-core';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, erc20Abi, getAddress, zeroAddress } from 'viem';
import {
  deliverUsdg, delivered, eligible, fundingAmount, fundingCap, overFundingCap, reviewedFees, sourceChains, usdg,
  robinhoodRpc,
} from '../lib/spice-funding.ts';

const account = '0x' + 'ab'.repeat(20);
const signer = '0x' + 'cd'.repeat(20);
const other = '0x' + 'ef'.repeat(20);
const amount = 12_345_678n;
const baseUsdc = {
  chainId: 8453, address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', symbol: 'USDC', decimals: 6,
  owner: account, balance: 20_000_000n, isNative: false, location: 'external', _source: 'wallet',
};
const localUsdg = { ...baseUsdc, ...usdg, location: 'embedded', owner: signer };

test('the USDG destination matches BELL production wiring and the Spice Flow registry', async () => {
  const read = async file => JSON.parse(await readFile(new URL('../../../evidence/deploy/' + file, import.meta.url), 'utf8'));
  const deployment = await read('mainnet-4663.json');
  const verification = await read('mainnet-4663-verification.json');
  const contract = verification.contracts.feeToken;
  assert.deepEqual(usdg, {
    address: deployment.feeToken.toLowerCase(), chainId: deployment.chainId, symbol: 'USDG', decimals: contract.decimals,
  });
  assert.equal(verification.chainId, usdg.chainId);
  assert.equal(contract.address.toLowerCase(), usdg.address);
  assert.equal(verification.wiringChecks['poolFactory.serviceToken'].toLowerCase(), usdg.address);
  const token = getTokenByAddress(usdg.address, usdg.chainId);
  assert.equal(token.symbol, usdg.symbol);
  assert.equal(token.decimals, usdg.decimals);
});

test('funding accepts exact USDG units and rejects inputs that would require rounding', () => {
  assert.equal(fundingAmount('12.345678'), amount);
  assert.equal(fundingAmount('0.000001'), 1n);
  assert.equal(fundingAmount('499.999999'), fundingCap - 1n);
  for (const text of ['', '0', '0.000000', '-1', '1.0000001', '1e2', '3,000', ' 1', '999999999999999999.999999']) {
    assert.equal(fundingAmount(text), 0n, text);
  }
});

test('a funding source must belong to the correct wallet and match a current registered balance', () => {
  const accepts = changes => eligible({ ...baseUsdc, ...changes }, getAddress(account), getAddress(signer));
  assert.equal(accepts({}), true);
  assert.equal(accepts({ location: 'embedded', owner: signer }), true);
  for (const changes of [
    { owner: other }, { owner: signer }, { owner: undefined }, { location: 'embedded' }, { location: 'rollup' },
    { balance: 0n }, { balanceError: 'RPC failed' }, { balanceStatus: 'stale' }, { _source: 'spice' },
    { symbol: 'USDG' }, { decimals: 18 }, { address: other }, { chainId: 46630 },
  ]) assert.equal(accepts(changes), false, Object.keys(changes).join());
  const eth = { address: zeroAddress, isNative: true, symbol: 'ETH', decimals: 18 };
  assert.equal(accepts(eth), true);
  assert.equal(accepts({ ...eth, symbol: 'USDC' }), false);
  assert.equal(accepts({ ...eth, address: other }), false);
  assert.equal(accepts(usdg), false, 'the trading wallet already holds this USDG');
  assert.equal(accepts(localUsdg), true);
  assert.equal(accepts({ ...localUsdg, address: other }), false);
  assert.equal(new Set(sourceChains).size, 9);
});

test('delivery builds one token transfer to the reviewed account and refuses a changed context', () => {
  const action = deliverUsdg(account, signer);
  const context = { beneficiary: account, chainId: usdg.chainId, executor: signer };
  assert.deepEqual(action.input, usdg);
  assert.equal(action.beneficiary, account);
  assert.equal(action.executor, 'embedded');
  const { calls } = action.build(amount, context);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].to, usdg.address);
  assert.equal(calls[0].value, 0n);
  const decoded = decodeFunctionData({ abi: erc20Abi, data: calls[0].data });
  assert.equal(decoded.functionName, 'transfer');
  assert.deepEqual(decoded.args, [getAddress(account), amount]);
  for (const change of [{ executor: other }, { beneficiary: other }, { chainId: 1 }]) {
    assert.throws(() => action.build(amount, { ...context, ...change }));
  }
  assert.throws(() => action.build(0n, context));
  assert.throws(() => deliverUsdg(account, account).build(amount, { ...context, executor: account }));
});

const preview = {
  tokenAddress: usdg.address, chainId: usdg.chainId, symbol: 'USDG', decimals: 6,
  gasFee: 90_000n, spicenetFee: 10_000n, bridgeFee: 5_000n,
};
const gas = {
  recipient: account, chainId: usdg.chainId, nativeAmount: 10n ** 12n, feeAmount: 20_000n, feeToken: usdg.address,
};
const quote = { preview, externalGasReserve: gas, destinationAmount: amount, sourceSpendCap: amount + 105_000n };
const review = (changes, source = baseUsdc) => reviewedFees({ ...quote, ...changes }, amount, account, source);

test('review shows the spend cap and counts purchased gas exactly once for each route', () => {
  assert.deepEqual(review({}), {
    cap: quote.sourceSpendCap, amount, network: 70_000n, gasCost: gas.feeAmount,
    gasAmount: gas.nativeAmount, platform: 10_000n, bridge: 5_000n, sponsored: false,
  });
  const local = review({ sourceSpendCap: quote.sourceSpendCap + gas.feeAmount }, localUsdg);
  assert.equal(local.network, preview.gasFee);
  assert.equal(local.gasCost, gas.feeAmount);
  assert.equal(review({ sourceSpendCap: baseUsdc.balance }).cap, baseUsdc.balance);
});

test('review rejects mismatched amounts, additional debits and invalid fees', () => {
  for (const change of [
    { preview: null }, { destinationAmount: amount - 1n }, { sourceSpendCap: 0n },
    { sourceSpendCap: baseUsdc.balance + 1n }, { fundingSource: { kind: 'balance' } },
    { fundingConversion: {} }, { fundingPlan: {} }, { sourceAllocation: {} }, { feeSourceAllocation: {} },
  ]) assert.equal(review(change), null, Object.keys(change).join());
  for (const change of [
    { recipient: other }, { chainId: 1 }, { feeToken: other }, { fundingSource: { asset: localUsdg } },
    { nativeAmount: 0n }, { feeAmount: 0n }, { feeAmount: preview.gasFee + 1n },
  ]) assert.equal(review({ externalGasReserve: { ...gas, ...change } }), null, Object.keys(change).join());
  for (const change of [
    { symbol: 'USDC' }, { decimals: 18 }, { tokenAddress: other }, { chainId: 1 },
    { gasFee: -1n }, { spicenetFee: -1n }, { bridgeFee: -1n },
  ]) assert.equal(review({ preview: { ...preview, ...change } }), null, Object.keys(change).join());
});

test('only successful USDG transfers from the routing signer to this trader count as delivery', () => {
  const transfer = (from, to, value) => ({
    address: usdg.address,
    topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from, to } }),
    data: encodeAbiParameters([{ type: 'uint256' }], [value]),
  });
  const valid = transfer(signer, account, amount);
  const unrelated = [
    transfer(other, account, amount), transfer(signer, other, amount),
    { ...valid, address: other }, { ...valid, data: '0x' },
    { ...valid, topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Approval', args: { owner: signer, spender: account } }) },
  ];
  assert.equal(delivered({ status: 'reverted', logs: [valid] }, account, signer), 0n);
  assert.equal(delivered({ status: 'success', logs: unrelated }, account, signer), 0n);
  assert.equal(delivered({ status: 'success', logs: [valid, ...unrelated] }, account, signer), amount);
  assert.equal(delivered({ status: 'success', logs: [transfer(signer, account, 1n)] }, account, signer), 1n);
});

test('one funding delivers at most 500 USDG', () => {
  assert.equal(fundingAmount('500'), fundingCap);
  assert.equal(fundingAmount('500.000001'), 0n);
  assert.equal(overFundingCap('500'), false);
  assert.equal(overFundingCap('500.000001'), true);
  assert.equal(overFundingCap('abc'), false);
  const build = value => deliverUsdg(account, signer).build(value, { beneficiary: account, chainId: usdg.chainId, executor: signer });
  assert.equal(build(fundingCap).calls.length, 1);
  assert.throws(() => build(fundingCap + 1n));
});

test('on the site, Robinhood is reached through our own /rpc; the dev server uses the public host', () => {
  assert.equal(robinhoodRpc({ hostname: 'bellstocks.tech', origin: 'https://bellstocks.tech' }), 'https://bellstocks.tech/rpc');
  assert.equal(robinhoodRpc({ hostname: 'localhost', origin: 'http://localhost:5173' }), 'https://rpc.mainnet.chain.robinhood.com');
  assert.equal(robinhoodRpc(), 'https://rpc.mainnet.chain.robinhood.com');
});
