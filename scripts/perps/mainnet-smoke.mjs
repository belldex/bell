// The owner's small real-money test of BELL Perps. Each run does only the next step, so the same command is
// run three times: deposit 6 USDG, open a 1 USDG long on H100, close it. Add --withdraw afterwards to take
// the vault money back. Without --send it only says what it would do.
// --testnet rehearses the same steps on testnet.
// Usage (from the repository root): node scripts/perps/mainnet-smoke.mjs --send
import { readFile, writeFile } from 'node:fs/promises';
import { createPublicClient, createWalletClient, formatUnits, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const env = Object.fromEntries(
  (await readFile('.env', 'utf8'))
    .split(/\r?\n/)
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^["']|["']$/g, '')]),
);
const testnet = process.argv.includes('--testnet');
const d = JSON.parse(await readFile(`evidence/deploy/perps-${testnet ? 'testnet-46630' : 'mainnet-4663'}.json`, 'utf8'));
const FILE = `evidence/perps/${testnet ? 'fast-testnet' : 'mainnet'}-smoke.json`;
const record = await readFile(FILE, 'utf8').then(JSON.parse, () => ({}));
const rpc = testnet ? env.RH_TESTNET_RPC_PRIMARY : env.RH_MAINNET_RPC_SECONDARY;
const chain = { id: d.chainId, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const account = privateKeyToAccount(env.DEPLOYER_PRIVATE_KEY);
const client = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account, chain, transport: http(rpc) });
const send = process.argv.includes('--send');

const abi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function faucet()',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'function requestDeposit(uint256) returns (uint256)',
  'function requestWithdraw(uint256) returns (uint256)',
  'function requestOpen(uint8,bool,uint256,uint256,uint256) returns (uint256)',
  'function requestClose(uint8,uint256) returns (uint256)',
  'function nextOrderId() view returns (uint256)',
  'function order(uint256) view returns ((address owner, uint8 kind, uint8 marketId, bool isLong, uint64 slot, uint256 amount, uint256 size, uint256 limitPrice, uint256 openFee, uint256 execFee))',
  'function position(address,uint8) view returns ((bool isLong, uint16 maintenanceBps, uint256 units, uint256 notional, uint256 margin, int256 fundingOwed, uint256 borrowOwed, int256 fundingCheckpoint, uint256 borrowCheckpoint))',
]);
const read = (address, functionName, args = []) => client.readContract({ address, abi, functionName, args });
const wib = (seconds) => new Date(seconds * 1000).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
const usdg = async () => formatUnits(await read(d.usdg, 'balanceOf', [account.address]), 6);

async function write(address, functionName, args) {
  const { request } = await client.simulateContract({ account, address, abi, functionName, args });
  const hash = await wallet.writeContract(request);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${functionName} gagal: ${hash}`);
  return hash;
}

async function approve(token, amount) {
  if ((await read(token, 'allowance', [account.address, d.clearinghouse])) < amount) await write(token, 'approve', [d.clearinghouse, amount]);
}

/** The order of this wallet that has not run yet, if any. */
async function waiting() {
  const next = await read(d.clearinghouse, 'nextOrderId');
  for (let id = next - 1n; id > 0n && id > next - 60n; id -= 1n) {
    const order = await read(d.clearinghouse, 'order', [id]);
    if (order.owner === account.address) return { id, slot: Number(order.slot) };
  }
  return null;
}

async function step(name, label, action) {
  if (!send) {
    console.log(`Langkah berikutnya: ${label}. Jalankan lagi dengan --send.`);
    return;
  }
  record[name] = { at: new Date().toISOString(), hash: await action() };
  await writeFile(FILE, `${JSON.stringify(record, null, 2)}\n`);
  const order = await waiting();
  console.log(`Terkirim: ${label}. Terisi sekitar jam ${order ? wib(order.slot + d.slotSeconds + 180) : '-'} WIB. Setelah itu jalankan perintah yang sama lagi.`);
}

if (testnet && send && (await read(d.usdg, 'balanceOf', [account.address])) < 10_000_000n) await write(d.usdg, 'faucet', []);
console.log(`Wallet ${account.address}, saldo ${await usdg()} USDG`);
const order = await waiting();
if (order) {
  console.log(`Order #${order.id} masih menunggu harga. Coba lagi sekitar jam ${wib(order.slot + d.slotSeconds + 180)} WIB.`);
} else {
  const shares = await read(d.vault, 'balanceOf', [account.address]);
  const position = await read(d.clearinghouse, 'position', [account.address, 0]);
  if (process.argv.includes('--withdraw')) {
    if (shares === 0n) console.log('Tidak ada dana di brankas.');
    else await step('withdraw', 'tarik semua dana brankas (24 jam)', async () => {
      await approve(d.usdg, 20_000n);
      await approve(d.vault, shares);
      return write(d.clearinghouse, 'requestWithdraw', [shares]);
    });
  } else if (position.units !== 0n) {
    await step('close', 'tutup posisi H100', async () => {
      await approve(d.usdg, 20_000n);
      return write(d.clearinghouse, 'requestClose', [0, 10n ** 18n]);
    });
  } else if (record.close) {
    console.log('Uji selesai: setor, buka dan tutup sudah terbukti. Untuk menarik dana brankas tambahkan --withdraw.');
  } else if (shares === 0n) {
    await step('deposit', 'setor 6 USDG ke brankas', async () => {
      await approve(d.usdg, 6_020_000n);
      return write(d.clearinghouse, 'requestDeposit', [6_000_000n]);
    });
  } else {
    await step('open', 'buka long H100, margin 1 USDG, leverage 2x', async () => {
      await approve(d.usdg, 1_022_000n);
      return write(d.clearinghouse, 'requestOpen', [0, true, 1_000_000n, 2_000_000n, 0n]);
    });
  }
}
