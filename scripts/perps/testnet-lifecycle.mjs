// Drives one full testnet cycle through the real keeper: LP deposit, a long and a short on H100,
// and both closes. Each step waits for its hourly print, so the run takes several hours.
// Progress is saved to evidence/perps/testnet-lifecycle.json and the script resumes from it.
import { readFile, writeFile } from 'node:fs/promises';
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { clearinghouseAbi, runKeeper } from '../../workers/perps-keeper/src/keeper.mjs';

const env = Object.fromEntries(
  (await readFile('.env', 'utf8'))
    .split(/\r?\n/)
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^["']|["']$/g, '')]),
);
const deployment = JSON.parse(await readFile('evidence/deploy/perps-testnet-46630.json', 'utf8'));
const FILE = 'evidence/perps/testnet-lifecycle.json';
const record = await readFile(FILE, 'utf8').then(JSON.parse, () => ({ steps: {}, keeper: {}, transactions: [] }));
const save = () => writeFile(FILE, `${JSON.stringify(record, null, 2)}\n`);

const rpc = env.RH_TESTNET_RPC_PRIMARY;
const chain = { id: 46630, name: 'testnet', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const client = createPublicClient({ chain, transport: http(rpc) });
const trader = (key) => createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(rpc) });
const lp = trader(env.DEPLOYER_PRIVATE_KEY);
const alice = lp;
const bob = trader(env.LP_TEST_PRIVATE_KEY);

const abi = parseAbi([
  'function faucet()',
  'function approve(address,uint256) returns (bool)',
  'function requestDeposit(uint256) returns (uint256)',
  'function requestOpen(uint8,bool,uint256,uint256,uint256) returns (uint256)',
  'function requestClose(uint8,uint256) returns (uint256)',
]);

async function send(wallet, label, address, functionName, args = []) {
  const { request } = await client.simulateContract({ account: wallet.account, address, abi, functionName, args });
  const hash = await wallet.writeContract(request);
  const receipt = await client.waitForTransactionReceipt({ hash });
  record.transactions.push({ label, hash, status: receipt.status, from: wallet.account.address });
  console.log(new Date().toISOString(), receipt.status, label, hash);
  await save();
}

const pending = async (wallet) => {
  const next = await client.readContract({ address: deployment.clearinghouse, abi: clearinghouseAbi, functionName: 'nextOrderId' });
  for (let id = 1n; id < next; id += 1n) {
    const order = await client.readContract({ address: deployment.clearinghouse, abi: clearinghouseAbi, functionName: 'order', args: [id] });
    if (order.owner.toLowerCase() === wallet.account.address.toLowerCase()) return true;
  }
  return false;
};
const units = async (wallet) =>
  (await client.readContract({ address: deployment.clearinghouse, abi: clearinghouseAbi, functionName: 'position', args: [wallet.account.address, 0] })).units;

async function prepare(wallet, name) {
  if (record.steps[`prepare ${name}`]) return;
  await send(wallet, `${name} faucet`, deployment.usdg, 'faucet');
  await send(wallet, `${name} approve`, deployment.usdg, 'approve', [deployment.clearinghouse, 2n ** 256n - 1n]);
  record.steps[`prepare ${name}`] = true;
  await save();
}

async function once(step, action) {
  if (record.steps[step]) return;
  await action();
  record.steps[step] = true;
  await save();
}

async function tick() {
  const result = await runKeeper({
    deployment,
    rpc,
    logRpc: env.RH_TESTNET_RPC_SECONDARY,
    mainnetRpc: env.RH_MAINNET_RPC_PRIMARY,
    privateKey: env.PERPS_KEEPER_PRIVATE_KEY,
    state: record.keeper,
  });
  record.keeper = result.state;
  for (const entry of result.log) {
    record.transactions.push(entry);
    console.log(new Date().toISOString(), entry.status, entry.label, entry.hash);
  }
  await save();
}

async function advance() {
  await prepare(alice, 'lp-and-long');
  await prepare(bob, 'short');
  await once('deposit', () => send(lp, 'deposit 900 tUSDG', deployment.clearinghouse, 'requestDeposit', [900_000_000n]));
  if (await pending(lp)) return false;
  await once('open long', () => send(alice, 'open long H100', deployment.clearinghouse, 'requestOpen', [0, true, 50_000_000n, 100_000_000n, 0n]));
  await once('open short', () => send(bob, 'open short H100', deployment.clearinghouse, 'requestOpen', [0, false, 30_000_000n, 60_000_000n, 0n]));
  if ((await pending(alice)) || (await pending(bob))) return false;
  if (await units(alice)) await once('close long', () => send(alice, 'close long', deployment.clearinghouse, 'requestClose', [0, 10n ** 18n]));
  if (await units(bob)) await once('close short', () => send(bob, 'close short', deployment.clearinghouse, 'requestClose', [0, 10n ** 18n]));
  return !(await units(alice)) && !(await units(bob)) && record.steps['close long'] && record.steps['close short'];
}

const onlyOnce = process.argv.includes('--once');
const deadline = Date.now() + 10 * 3600_000;
while (Date.now() < deadline) {
  try {
    await tick();
    if (await advance()) {
      record.completedAt = new Date().toISOString();
      await save();
      console.log('cycle complete');
      break;
    }
  } catch (error) {
    console.log(new Date().toISOString(), 'retry after:', String(error.shortMessage ?? error.message).slice(0, 200));
  }
  if (onlyOnce) break;
  await new Promise((done) => setTimeout(done, 240_000));
}
