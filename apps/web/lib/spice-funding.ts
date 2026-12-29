import { getTokenByAddress, requireViemChain } from '@spicenet-io/spiceflow-core';
import type { Action, Asset, SupplyFeeQuote, UseActionResult } from '@spicenet-io/spiceflow-ui';
import {
  encodeFunctionData, erc20Abi, isAddressEqual, parseEventLogs, parseUnits, zeroAddress,
  type Address, type TransactionReceipt,
} from 'viem';

// This is the token held by the trader. BELL's routers spend it only in a separate trade.
export const usdg = {
  address: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', chainId: 4663, symbol: 'USDG', decimals: 6,
} as const;
// Some networks redirect Robinhood's RPC host, so the page reaches the chain through our own /rpc
// (functions/rpc.js). The dev server on localhost has no such route and uses the public host.
export const robinhoodRpc = (at?: { hostname: string; origin: string }) =>
  at && at.hostname !== 'localhost' && at.hostname !== '127.0.0.1' ? `${at.origin}/rpc` : 'https://rpc.mainnet.chain.robinhood.com';

export const rpcOverrides: Record<number, string> = {
  1: 'https://ethereum-rpc.publicnode.com',
  56: 'https://bsc-dataseed.bnbchain.org',
  137: 'https://polygon.drpc.org',
  143: 'https://rpc.monad.xyz',
  4114: 'https://rpc.mainnet.citrea.xyz',
  4663: robinhoodRpc(typeof window === 'undefined' ? undefined : window.location),
  8453: 'https://mainnet.base.org',
  42161: 'https://arb1.arbitrum.io/rpc',
  99901: 'https://rpc.elysium.kinetiq.xyz',
};
export const sourceChains = Object.keys(rpcOverrides).map(Number);

// Most USDG one funding may deliver. A limit of this screen only: Spicenet's contracts do not know it.
export const fundingCap = parseUnits('500', usdg.decimals);
export const fundingCapMessage = 'Each funding is limited to 500 USDG.';

function parsedAmount(text: string) {
  if (!/^\d{1,18}(?:\.\d{1,6})?$/.test(text)) return 0n;
  return parseUnits(text, usdg.decimals);
}

export const overFundingCap = (text: string) => parsedAmount(text) > fundingCap;

export function fundingAmount(text: string) {
  const amount = parsedAmount(text);
  return amount > fundingCap ? 0n : amount;
}

export function eligible(asset: Asset, account: Address, embedded: Address) {
  if (!sourceChains.includes(asset.chainId) || !asset.owner || asset.balance <= 0n ||
      asset.balanceError || asset.balanceStatus === 'stale' || asset._source === 'spice') return false;
  if (asset.location === 'external') {
    if (!isAddressEqual(asset.owner, account)) return false;
  } else if (asset.location !== 'embedded' || !isAddressEqual(asset.owner, embedded)) return false;

  // USDG already in the trading wallet is immediately usable. Never charge it to fund itself.
  if (asset.chainId === usdg.chainId) {
    return asset.location === 'embedded' && isAddressEqual(asset.address, usdg.address) &&
      asset.symbol === usdg.symbol && asset.decimals === usdg.decimals && !asset.isNative;
  }
  if (asset.isNative) {
    const native = requireViemChain(asset.chainId).nativeCurrency;
    return asset.symbol === native.symbol && asset.decimals === native.decimals &&
      [zeroAddress, '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'].includes(asset.address.toLowerCase());
  }
  const token = getTokenByAddress(asset.address, asset.chainId);
  return !!token && asset.symbol === token.symbol && asset.decimals === token.decimals;
}

export function deliverUsdg(account: Address, signer: Address): Action {
  return {
    input: usdg, beneficiary: account, key: account.toLowerCase(), executor: 'embedded',
    build(amount, { beneficiary, chainId, executor }) {
      if (amount <= 0n || amount > fundingCap || chainId !== usdg.chainId || !isAddressEqual(beneficiary, account) ||
          !isAddressEqual(executor, signer) || isAddressEqual(account, signer)) {
        throw new Error('Reconnect your BELL wallet and review the delivery.');
      }
      return { calls: [{
        to: usdg.address, value: 0n,
        data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [account, amount] }),
      }] };
    },
  };
}

type Fees = SupplyFeeQuote | UseActionResult['fees'];

// Only admit a single reviewed debit. SDK gas purchases can be folded into that debit.
export function reviewedFees(fees: Fees | null | undefined, amount: bigint, account: Address, source: Asset) {
  if (!fees?.preview || amount <= 0n || fees.destinationAmount !== amount ||
      !fees.sourceSpendCap || fees.sourceSpendCap <= 0n || fees.sourceSpendCap > source.balance ||
      fees.preview.symbol !== usdg.symbol || fees.preview.decimals !== usdg.decimals ||
      ('tokenAddress' in fees.preview && String(fees.preview.tokenAddress).toLowerCase() !== usdg.address) ||
      ('chainId' in fees.preview && fees.preview.chainId !== usdg.chainId) ||
      fees.fundingSource?.kind === 'balance' || fees.fundingConversion ||
      ('fundingPlan' in fees && fees.fundingPlan) || ('sourceAllocation' in fees && fees.sourceAllocation) ||
      ('feeSourceAllocation' in fees && fees.feeSourceAllocation)) return null;
  const gas = fees.externalGasReserve;
  const remote = source.chainId !== usdg.chainId;
  if (gas && (gas.fundingSource || gas.chainId !== usdg.chainId || !isAddressEqual(gas.recipient, account) ||
      gas.nativeAmount < 0n || gas.feeAmount < 0n || (gas.nativeAmount === 0n && gas.feeAmount > 0n) ||
      (gas.nativeAmount > 0n && (gas.feeAmount === 0n || !gas.feeToken || !isAddressEqual(gas.feeToken, usdg.address))))) return null;
  const gasCost = gas?.feeAmount ?? 0n;
  const network = fees.preview.gasFee - (remote ? gasCost : 0n);
  if (network < 0n || fees.preview.spicenetFee < 0n || (fees.preview.bridgeFee ?? 0n) < 0n) return null;
  return {
    cap: fees.sourceSpendCap, amount, network, gasCost, gasAmount: gas?.nativeAmount ?? 0n,
    platform: fees.preview.spicenetFee, bridge: fees.preview.bridgeFee ?? 0n,
    sponsored: fees.preview.feePayer === 'relayer',
  };
}

export function delivered(receipt: Pick<TransactionReceipt, 'logs' | 'status'>, account: Address, signer: Address) {
  if (receipt.status !== 'success') return 0n;
  const logs = receipt.logs.filter(log => isAddressEqual(log.address, usdg.address));
  return parseEventLogs({ logs, abi: erc20Abi, eventName: 'Transfer' })
    .filter(({ args }) => isAddressEqual(args.from, signer) && isAddressEqual(args.to, account))
    .reduce((amount, { args }) => amount + args.value, 0n);
}
