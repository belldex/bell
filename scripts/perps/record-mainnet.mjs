// After DeployPerps on mainnet: reads the contracts back, refuses to continue on any wrong setting, then
// writes the addresses for the keeper and the page.
// Usage: node scripts/perps/record-mainnet.mjs [rpcUrl] [broadcastFile]
import { readFile, writeFile } from 'node:fs/promises';
import { createPublicClient, http, parseAbi } from 'viem';

const env = Object.fromEntries(
  (await readFile('.env', 'utf8'))
    .split(/\r?\n/)
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^["']|["']$/g, '')]),
);
const client = createPublicClient({ transport: http(process.argv[2] ?? env.RH_MAINNET_RPC_PRIMARY) });
const run = JSON.parse(await readFile(process.argv[3] ?? 'contracts/broadcast/DeployPerps.s.sol/4663/run-latest.json', 'utf8'));
const ORACLE = '0xb42cea618e0ff2b964ed7919aef71b4ac8ca4f35';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';

const made = Object.fromEntries(
  run.transactions.filter((tx) => tx.transactionType === 'CREATE').map((tx) => [tx.contractName, tx.contractAddress.toLowerCase()]),
);
const { SiliquaFastOracle: fast, SiliquaAdapter: adapter, PerpsVault: vault, PerpsClearinghouse: clearinghouse, TimelockController: timelock } = made;
const deployer = run.transactions[0].transaction.from.toLowerCase();

const abi = parseAbi([
  'struct MarketConfig { bytes32 indexId; uint16 maxLeverageX100; uint16 maintenanceBps; uint16 feeBps; uint16 liquidationBps; uint16 maxImpactBps; uint16 maxOiShareBps; uint32 maxFundingPpm; uint32 borrowBasePpm; uint32 borrowSlopePpm; uint96 minNotional; uint96 maxAccountNotional; }',
  'struct MarketState { uint256 longNotional; uint256 shortNotional; uint256 longUnits; uint256 shortUnits; uint256 margin; uint256 pendingNotional; int256 cumFundingLong; int256 cumFundingShort; uint256 cumBorrow; uint64 lastAccrual; bool settled; }',
  'function admin() view returns (address)',
  'function guardian() view returns (address)',
  'function execFee() view returns (uint256)',
  'function maxVaultAssets() view returns (uint256)',
  'function marketCount() view returns (uint256)',
  'function market(uint8) view returns (MarketConfig, MarketState)',
  'function usdg() view returns (address)',
  'function vault() view returns (address)',
  'function adapter() view returns (address)',
  'function clearinghouse() view returns (address)',
  'function oracle() view returns (address)',
  'function operators() view returns (address)',
  'function domainSeparator() view returns (bytes32)',
  'function getMinDelay() view returns (uint256)',
  'function latest(bytes32) view returns (bool, uint256, uint64)',
]);
const read = (address, functionName, args = []) => client.readContract({ address, abi, functionName, args });
const lower = async (address, functionName) => String(await read(address, functionName)).toLowerCase();

let failed = 0;
const expect = (label, actual, wanted) => {
  const ok = String(actual) === String(wanted);
  failed += ok ? 0 : 1;
  console.log(ok ? 'ok  ' : 'BAD ', label, String(actual));
};

expect('chain', await client.getChainId(), 4663);
expect('admin is the timelock', await lower(clearinghouse, 'admin'), timelock);
expect('timelock delay', await read(timelock, 'getMinDelay'), 86400n);
expect('guardian is the deployer', await lower(clearinghouse, 'guardian'), deployer);
expect('collateral is USDG', await lower(clearinghouse, 'usdg'), USDG);
expect('vault', await lower(clearinghouse, 'vault'), vault);
expect('vault points back', await lower(vault, 'clearinghouse'), clearinghouse);
expect('adapter', await lower(clearinghouse, 'adapter'), adapter);
expect('adapter reads the fast oracle', await lower(adapter, 'oracle'), fast);
expect('signers are Siliqua operators', await lower(fast, 'operators'), ORACLE);
expect('signature domain is Siliqua', await read(fast, 'domainSeparator'), await read(ORACLE, 'domainSeparator'));
expect('execution fee', await read(clearinghouse, 'execFee'), 20_000n);
expect('vault cap', await read(clearinghouse, 'maxVaultAssets'), 100_000_000n);
expect('markets', await read(clearinghouse, 'marketCount'), 3n);
for (let id = 0; id < 3; id += 1) {
  const [config] = await read(clearinghouse, 'market', [id]);
  expect(`market ${id} position limit`, config.maxAccountNotional, 4_000_000n);
  const [ok, price] = await read(adapter, 'latest', [config.indexId]);
  // Prices arrive once the keeper delivers them, so there may be none yet.
  console.log('     price', ok ? Number(price) / 1e6 : 'none yet');
}
if (failed) throw new Error(`${failed} setting(s) wrong: do not point anything at this deployment`);

const receipts = run.receipts.map((receipt) => Number(receipt.blockNumber));
const deployment = {
  chainId: 4663,
  deployBlock: Math.min(...receipts),
  usdg: USDG,
  oracle: fast,
  slotSeconds: 600,
  adapter,
  vault,
  clearinghouse,
  markets: ['GRI-H100', 'GRI-B200', 'GRI-4090'],
};
const text = `${JSON.stringify(deployment, null, 2)}\n`;
if (process.argv[2]) {
  console.log('rehearsal only, nothing written');
  console.log(text);
} else {
  await writeFile('evidence/deploy/perps-mainnet-4663.json', `${JSON.stringify({ ...deployment, timelock }, null, 2)}\n`);
  await writeFile('apps/web/components/perps/deployment.json', text);
  console.log('written: evidence/deploy/perps-mainnet-4663.json and apps/web/components/perps/deployment.json');
}
