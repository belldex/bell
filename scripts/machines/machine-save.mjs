#!/usr/bin/env node
// Nest for Machines, robot side. Makes a HEPH machine pay USDG straight into its owner's BELL Nest account, the way HEPH's own
// PayFromMachine script does: the machine's SESSION key signs a `pay` operation, a relayer submits it to the ERC-4337 EntryPoint,
// and HEPH's paymaster takes the gas from the machine's prepaid USDG credit. No contract of ours is in the path.
//
//   Check only (default, sends nothing):
//     node scripts/machines/machine-save.mjs --account 0xHEPHACCOUNT --nest 0xOWNERNEST --amount 5 \
//          --session-key-env MACHINE_SESSION_KEY --relayer-key-env MACHINE_RELAYER_KEY
//   Send:  add --broadcast
//   --rpc <url>   defaults to RH_MAINNET_RPC_SECONDARY / PRIMARY from .env
//   --chain-id N  default 4663 (a local fork keeps 4663)
//
// The keys are read from environment variables whose NAMES you pass; they are never printed or written. The relayer only needs ETH for gas
// (the paymaster pays it back from the machine's credit). Every check below is also made by HEPH's contracts; running them first turns a
// failed transaction into a clear message.
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, parseUnits, formatUnits, encodeFunctionData, encodePacked, concat, pad, toHex, getAddress, isAddress, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const env = {};
try {
  for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;

const ENTRY_POINT = '0x0000000071727De22E5E9d8BAf0edAc6f37da032';
const PAYMASTER = '0xa1739BC3CAd77BE357b687c6328801a884180973';
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const REGISTRY = '0x45A173603b6b71B307Ccf709Bd0fB0723F715b31';
const NEST_FACTORY = '0x59962Fa1933e9A853dE86b60335a44776f4A0448';

const account = arg('account');
const nest = arg('nest');
if (!isAddress(account ?? '') || !isAddress(nest ?? '')) throw new Error('--account (HEPH machine account) and --nest (the owner\'s Nest account) must be addresses');
const amount = parseUnits(arg('amount', '5'), 6);
const rpc = arg('rpc', env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY);
if (!rpc) throw new Error('no RPC: pass --rpc or set RH_MAINNET_RPC_SECONDARY in .env');
const chainId = Number(arg('chain-id', '4663'));
const broadcast = process.argv.includes('--broadcast');
const sessionKeyEnv = arg('session-key-env', 'MACHINE_SESSION_KEY');
const relayerKeyEnv = arg('relayer-key-env', 'MACHINE_RELAYER_KEY');

const chain = { id: chainId, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const pc = createPublicClient({ chain, transport: http(rpc) });

const accountAbi = parseAbi([
  'function owner() view returns (address)',
  'function sessionKey() view returns (address)',
  'function sessionKeyValidUntil() view returns (uint48)',
  'function sessionKeyValidAfter() view returns (uint48)',
  'function dailyLimit() view returns (uint256)',
  'function vendorOf(address) view returns (bytes32)',
  'function vendorLimits(bytes32) view returns (uint256 perPayment, uint256 daily)',
  'function paidOnDay(uint256) view returns (uint256)',
  'function vendorPaidOnDay(bytes32,uint256) view returns (uint256)',
  'function sessionGasBudget() view returns (uint256)',
  'function pay(address recipient, uint256 amount)',
]);
const registryAbi = parseAbi([
  'function machineIdOf(address) view returns (bytes32)',
  'function isFrozen(bytes32) view returns (bool)',
  'function getMachine(bytes32) view returns ((address account, address operator, address signer, bytes32 attestationHash, uint64 registeredAt, uint64 lastActiveAt, uint64 lastViolationAt, bool attestationValid, bool frozen))',
]);
const erc20Abi = parseAbi(['function balanceOf(address) view returns (uint256)']);
const paymasterAbi = parseAbi(['function creditOf(address) view returns (uint256)']);
const nestAbi = parseAbi(['function hasActivePlan() view returns (bool)', 'function accountValueUsdg() view returns (uint256)']);
const nestFactoryAbi = parseAbi(['function nestOf(address) view returns (address)']);
const epAbi = parseAbi([
  'function getNonce(address sender, uint192 key) view returns (uint256)',
  'function getUserOpHash((address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)) view returns (bytes32)',
  'function handleOps((address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)[] ops, address beneficiary)',
]);

let failed = 0;
const check = (ok, text) => { console.log(`${ok ? 'ok  ' : 'FAIL'}  ${text}`); if (!ok) failed++; };
const read = (address, abi, functionName, args = []) => pc.readContract({ address, abi, functionName, args });

const id = await pc.getChainId();
check(id === chainId, `chain id ${id}`);
const [owner, sessionKey, validUntil, validAfter, dailyLimit, vendorId, gasBudget] = await Promise.all([
  read(account, accountAbi, 'owner'), read(account, accountAbi, 'sessionKey'), read(account, accountAbi, 'sessionKeyValidUntil'),
  read(account, accountAbi, 'sessionKeyValidAfter'), read(account, accountAbi, 'dailyLimit'), read(account, accountAbi, 'vendorOf', [nest]),
  read(account, accountAbi, 'sessionGasBudget'),
]);
const machineId = await read(REGISTRY, registryAbi, 'machineIdOf', [account]);
check(machineId !== `0x${'0'.repeat(64)}`, 'machine is in the HEPH registry');
if (machineId !== `0x${'0'.repeat(64)}`) {
  const m = await read(REGISTRY, registryAbi, 'getMachine', [machineId]);
  check(getAddress(m.operator) === getAddress(owner), `registry operator ${m.operator} equals the account owner ${owner}`);
  check(!(await read(REGISTRY, registryAbi, 'isFrozen', [machineId])), 'machine is not frozen');
}
const nestOfOwner = await read(NEST_FACTORY, nestFactoryAbi, 'nestOf', [owner]);
check(getAddress(nestOfOwner) === getAddress(nest), `${nest} is the owner's own Nest (factory says ${nestOfOwner})`);
check(await read(nest, nestAbi, 'hasActivePlan').catch(() => false), 'the Nest has an active plan, so it buys at the next close');
check(vendorId !== `0x${'0'.repeat(64)}`, 'the Nest address is enabled as a payment address on the account (owner-setup.mjs prints the two calls)');
if (vendorId !== `0x${'0'.repeat(64)}`) {
  const [perPayment, daily] = await read(account, accountAbi, 'vendorLimits', [vendorId]);
  const day = BigInt(Math.floor(Date.now() / 1000 / 86400));
  const [paid, vendorPaid] = await Promise.all([read(account, accountAbi, 'paidOnDay', [day]), read(account, accountAbi, 'vendorPaidOnDay', [vendorId, day])]);
  check(amount <= perPayment, `amount ${formatUnits(amount, 6)} within the per-payment limit ${formatUnits(perPayment, 6)}`);
  check(vendorPaid + amount <= daily, `vendor day total ${formatUnits(vendorPaid + amount, 6)} within ${formatUnits(daily, 6)}`);
  check(paid + amount <= dailyLimit, `account day total ${formatUnits(paid + amount, 6)} within the account limit ${formatUnits(dailyLimit, 6)}`);
}
const balance = await read(USDG, erc20Abi, 'balanceOf', [account]);
check(balance >= amount, `the machine holds ${formatUnits(balance, 6)} USDG`);
const credit = await read(PAYMASTER, paymasterAbi, 'creditOf', [account]);
console.log(`info  paymaster credit ${formatUnits(credit, 6)} USDG, session gas budget ${formatEther(gasBudget)} ETH`);
check(credit > 0n, 'the machine has gas credit at the HEPH paymaster');

const sessionPk = env[sessionKeyEnv];
const relayerPk = env[relayerKeyEnv];
check(!!sessionPk, `session key found in $${sessionKeyEnv}`);
check(!!relayerPk, `relayer key found in $${relayerKeyEnv}`);
if (failed || !sessionPk || !relayerPk) { console.log(`\n${failed} check(s) failed; nothing was sent.`); process.exit(1); }
const sessionAccount = privateKeyToAccount(sessionPk);
const relayer = privateKeyToAccount(relayerPk);
check(getAddress(sessionAccount.address) === getAddress(sessionKey), `session key ${sessionAccount.address} is the account's session key`);
const now = Math.floor(Date.now() / 1000);
check((validUntil === 0 || validUntil > now) && validAfter <= now, `session key window is open (until ${validUntil}, after ${validAfter})`);

const block = await pc.getBlock();
const base = block.baseFeePerGas ?? 0n;
const priority = base / 10n;
let maxFee = base * 2n + priority;
if (maxFee === 0n) maxFee = 50_000_000n;
const word = (hi, lo) => pad(toHex((hi << 128n) | lo), { size: 32 });
const op = {
  sender: account,
  nonce: await read(ENTRY_POINT, epAbi, 'getNonce', [account, 0n]),
  initCode: '0x',
  callData: encodeFunctionData({ abi: accountAbi, functionName: 'pay', args: [nest, amount] }),
  accountGasLimits: word(150_000n, 150_000n),
  preVerificationGas: 60_000n,
  gasFees: word(priority, maxFee),
  paymasterAndData: encodePacked(['address', 'uint128', 'uint128'], [PAYMASTER, 120_000n, 80_000n]),
  signature: '0x',
};
const hash = await read(ENTRY_POINT, epAbi, 'getUserOpHash', [op]);
op.signature = await sessionAccount.signMessage({ message: { raw: hash } });
const reserve = (150_000n + 150_000n + 120_000n + 80_000n + 60_000n) * maxFee;
check(reserve <= gasBudget, `session gas budget covers the operation's largest cost (${formatEther(reserve)} ETH)`);

const data = encodeFunctionData({ abi: epAbi, functionName: 'handleOps', args: [[op], relayer.address] });
try {
  await pc.call({ account: relayer.address, to: ENTRY_POINT, data });
  check(true, 'simulation of handleOps passes');
} catch (e) {
  check(false, `simulation of handleOps reverts: ${(e.shortMessage || e.message).split('\n')[0]}`);
}
if (failed) { console.log(`\n${failed} check(s) failed; nothing was sent.`); process.exit(1); }
if (!broadcast) { console.log(`\nAll checks pass. Nothing was sent (add --broadcast to pay ${formatUnits(amount, 6)} USDG into ${nest}).`); process.exit(0); }

const before = await read(USDG, erc20Abi, 'balanceOf', [nest]);
const wallet = createWalletClient({ account: relayer, chain, transport: http(rpc) });
const txHash = await wallet.sendTransaction({ to: ENTRY_POINT, data, gas: 900_000n });
console.log(`sent  ${txHash}`);
const receipt = await pc.waitForTransactionReceipt({ hash: txHash });
const after = await read(USDG, erc20Abi, 'balanceOf', [nest]);
// An operation can be included while its call fails (a limit hit in between), so the Nest balance is the proof.
check(receipt.status === 'success' && after === before + amount, `the Nest received ${formatUnits(after - before, 6)} USDG (block ${receipt.blockNumber})`);
console.log(`Nest value now ${formatUnits(await read(nest, nestAbi, 'accountValueUsdg'), 6)} USDG; it buys at the next close by the owner's plan.`);
process.exit(failed ? 1 : 0);
