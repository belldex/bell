// An agent's side of one swap: ask BELL Outcry for an unsigned ticket, check it, sign it with your own wallet and send it.
// Outcry never sees your key. This file runs on your machine only.
//
//   npm i viem
//   node swap-example.mjs --not-us-person              shows the ticket, sends nothing
//   node swap-example.mjs --not-us-person --send       signs and sends it
//
// Use a wallet of your own holding a little ETH for gas and some USDG on Robinhood Chain (chain 4663). Give it one of two ways:
//   --keystore <file or name>   an encrypted keystore such as Foundry's (a name is looked up in ~/.foundry/keystores);
//                               the password is asked for, or read from --password-file <path>
//   AGENT_PRIVATE_KEY           the raw key in an environment variable
// Options: --amount 1 (USDG, at most 10). RPC_URL and OUTCRY_URL replace the defaults.
// Stock tokens are not offered to U.S. persons. This is not investment advice.
import { createDecipheriv, pbkdf2Sync, scryptSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { createPublicClient, createWalletClient, decodeFunctionData, defineChain, erc20Abi, formatEther, http, keccak256, parseUnits } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const ROUTER = '0x388Ca6BCd0CDe4239CD8b9781ba468B1Ced7ABD5'; // the BELL router: the only contract a swap ticket should call
const RPC = process.env.RPC_URL || 'https://rpc.mainnet.chain.robinhood.com';
const OUTCRY = process.env.OUTCRY_URL || 'https://mcp.bellstocks.tech/mcp';

const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const stop = (message) => { console.error(message); process.exit(1); };
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

function askHidden(question) {
  process.stdout.write(question);
  const silent = new Writable({ write: (chunk, encoding, done) => done() });
  const lines = createInterface({ input: process.stdin, output: silent, terminal: true });
  return new Promise((resolve) => lines.question('', (answer) => { lines.close(); process.stdout.write('\n'); resolve(answer); }));
}

// Web3 Secret Storage (version 3), the format of Foundry and geth keystores. The key is decrypted in memory and never written.
async function unlock(nameOrPath) {
  const path = existsSync(nameOrPath) ? nameOrPath : join(homedir(), '.foundry', 'keystores', nameOrPath);
  if (!existsSync(path)) stop(`No keystore at ${path}.`);
  const file = JSON.parse(readFileSync(path, 'utf8'));
  const c = file.crypto ?? file.Crypto;
  if (c?.cipher !== 'aes-128-ctr' || !['scrypt', 'pbkdf2'].includes(c.kdf)) stop('This keystore format is not supported.');
  const passwordFile = flag('password-file');
  const password = passwordFile ? readFileSync(passwordFile, 'utf8').replace(/\r?\n$/, '') : await askHidden('Keystore password: ');
  const { n, r, p, c: rounds, dklen, salt } = c.kdfparams;
  const derived = c.kdf === 'scrypt'
    ? scryptSync(password, Buffer.from(salt, 'hex'), dklen, { N: n, r, p, maxmem: 256 * n * r })
    : pbkdf2Sync(password, Buffer.from(salt, 'hex'), rounds, dklen, 'sha256');
  const sealed = Buffer.from(c.ciphertext, 'hex');
  if (keccak256(Buffer.concat([derived.subarray(16, 32), sealed])).slice(2) !== c.mac.toLowerCase()) stop('Wrong keystore password.');
  const opened = createDecipheriv('aes-128-ctr', derived.subarray(0, 16), Buffer.from(c.cipherparams.iv, 'hex'));
  return `0x${Buffer.concat([opened.update(sealed), opened.final()]).toString('hex')}`;
}

if (!process.argv.includes('--not-us-person')) stop('Stock tokens are not offered to U.S. persons. Add --not-us-person if that is not you.');
const amount = flag('amount', '1');
if (!(Number(amount) > 0 && Number(amount) <= 10)) stop('--amount is in USDG, above 0 and at most 10.');
const keystore = flag('keystore');
const key = keystore ? await unlock(keystore) : process.env.AGENT_PRIVATE_KEY;
if (!key) stop('Pass --keystore <file or name>, or set AGENT_PRIVATE_KEY to your own wallet.');

const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
const chain = defineChain({ id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const client = createPublicClient({ chain, transport: http(RPC) });
if (await client.getChainId() !== 4663) stop('RPC_URL is not Robinhood Chain.');

async function outcry(name, args) {
  const response = await fetch(OUTCRY, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const text = await response.text();
  const line = text.split('\n').find((l) => l.startsWith('data: '));
  const message = JSON.parse(line ? line.slice(6) : text);
  if (message.error) stop(`Outcry: ${message.error.message}`);
  if (message.result.isError) stop(`Outcry refused: ${message.result.content[0].text}`);
  return message.result.structuredContent;
}

console.log(`wallet ${account.address}, ${formatEther(await client.getBalance({ address: account.address }))} ETH`);
const ticket = await outcry('outcry_ticket', { action: 'swap', sender: account.address, token_in: 'USDG', token_out: 'NVDA', amount_in: amount, eligibility_confirmed: true });

// Check the ticket before signing: the right chain and sender, no ETH moved, and only an exact approval and a call to the router.
if (ticket.chain_id !== 4663 || !same(ticket.from, account.address)) stop('The ticket is for another chain or sender.');
for (const tx of ticket.transactions) {
  if (tx.value !== '0') stop('The ticket moves ETH.');
  if (same(tx.to, ROUTER)) continue;
  if (!same(tx.to, USDG)) stop(`The ticket calls an unexpected contract: ${tx.to}`);
  const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: tx.data });
  if (functionName !== 'approve' || !same(args[0], ROUTER) || args[1] > parseUnits(amount, 6)) stop('The ticket asks for more than this swap needs.');
}
console.log(JSON.stringify(ticket.summary, null, 2));
const { amount_in: paid, amount_out: got } = ticket.simulation;
console.log(`expected: pay ${paid.value} USDG, receive ${got.value} NVDA, ${(Number(paid.value) / Number(got.value)).toFixed(2)} USDG per NVDA (pool fee included)`);
console.log(`deadline ${ticket.expires.deadline_eastern}`);

if (!process.argv.includes('--send')) {
  console.log('Nothing sent. Add --send to sign and send it.');
} else {
  const wallet = createWalletClient({ account, chain, transport: http(RPC) });
  try {
    for (const tx of ticket.transactions) {
      // A limit with headroom; unused gas is not charged. If the RPC cannot estimate, the ticket's own simulated figure is used.
      const gas = await client.estimateGas({ account, to: tx.to, data: tx.data }).then((g) => (g * 3n) / 2n, () => BigInt(ticket.simulation.gas_estimate));
      const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, gas });
      const receipt = await client.waitForTransactionReceipt({ hash });
      console.log(`${tx.step}: ${receipt.status} ${hash}`);
      if (receipt.status !== 'success') process.exit(1);
    }
  } catch (error) {
    stop(`Sending failed: ${error.shortMessage ?? error.message}`);
  }
  console.log(`Done: https://robinhoodchain.blockscout.com/address/${account.address}`);
}
