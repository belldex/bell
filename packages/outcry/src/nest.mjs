// The Nest an address owns, on each factory Outcry knows.
import { erc20Abi, zeroAddress } from 'viem';
import { NEST_ACCOUNT_ABI, NEST_FACTORY_ABI } from './abi.mjs';
import { NEST_ASSETS, NEST_FACTORIES, USDG } from './addresses.mjs';
import { OutcryError } from './errors.mjs';
import { amount } from './format.mjs';

const deployed = async (client, address, blockNumber) => Boolean(await client.getCode({ address, blockNumber }));

async function nestAt(client, factory, legacy, owner, blockNumber) {
  if (!(await deployed(client, factory, blockNumber))) return null; // not deployed yet at this block
  const account = await client.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'nestOf', args: [owner], blockNumber });
  if (account === zeroAddress) return null;
  const read = (functionName) => client.readContract({ address: account, abi: NEST_ACCOUNT_ABI, functionName, blockNumber });
  const [hasPlan, plan] = await Promise.all([read('hasActivePlan'), read('activePlan')]);
  const planned = plan.assets.map((address) => address.toLowerCase());
  const tokens = [USDG, ...plan.assets, ...NEST_ASSETS.filter((address) => !planned.includes(address.toLowerCase()))];
  const holdings = await Promise.all(tokens.map(async (address) => {
    const token = { address, abi: erc20Abi, blockNumber };
    const [symbol, decimals, balance] = await Promise.all([
      client.readContract({ ...token, functionName: 'symbol' }),
      client.readContract({ ...token, functionName: 'decimals' }),
      client.readContract({ ...token, functionName: 'balanceOf', args: [account] }),
    ]);
    return { symbol, address, balance: amount(balance, Number(decimals)) };
  }));
  return {
    account,
    factory,
    legacy,
    plan: hasPlan
      ? {
        contribution_usdg: amount(plan.contributionUsdg, holdings[0].balance.decimals),
        cadence: Number(plan.cadence) === 1 ? 'WEEKLY' : 'DAILY',
        drift_bps: Number(plan.driftBps),
        assets: plan.assets.map((address, i) => ({ symbol: holdings[i + 1].symbol, address, weight_bps: Number(plan.weightsBps[i]) })),
      }
      : null,
    holdings,
  };
}

export async function nestsOf(client, owner, blockNumber) {
  const nests = await Promise.all(NEST_FACTORIES.map(({ address, legacy }) => nestAt(client, address, legacy, owner, blockNumber)));
  return nests.filter(Boolean);
}

/** The Nest a payment would go to, checked against the factory in use, with the address that owns the money once it lands. */
export async function payableNest(client, { nest, owner }, blockNumber) {
  const factory = NEST_FACTORIES.find((f) => !f.legacy).address;
  let account = nest;
  if (!account) account = await client.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'nestOf', args: [owner], blockNumber });
  const isNest = account !== zeroAddress
    && await client.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'isNest', args: [account], blockNumber });
  if (!isNest) throw new OutcryError('NOT_A_NEST', 'That is not a Nest of the factory in use. outcry_nest lists an owner\'s Nest.');
  const holder = await client.readContract({ address: account, abi: NEST_ACCOUNT_ABI, functionName: 'OWNER', blockNumber });
  return { account, owner: holder, factory };
}
