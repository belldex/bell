// Test signer for driving /perps on a local dev server. Listens on 127.0.0.1 only, serves a testnet
// key that never reaches the page, and refuses any chain but Robinhood testnet.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const env = Object.fromEntries(
  (await readFile('.env', 'utf8'))
    .split(/\r?\n/)
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^["']|["']$/g, '')]),
);
const rpc = env.RH_TESTNET_RPC_PRIMARY;
const chain = { id: 46630, name: 'testnet', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const account = privateKeyToAccount(env.PERPS_UI_TEST_KEY);
const client = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account, chain, transport: http(rpc) });
if ((await client.getChainId()) !== 46630) throw new Error('testnet only');

createServer(async (request, response) => {
  response.setHeader('Access-Control-Allow-Origin', 'http://localhost:3100');
  response.setHeader('Access-Control-Allow-Headers', 'content-type');
  if (request.method === 'OPTIONS') return response.end();
  let body = '';
  for await (const chunk of request) body += chunk;
  try {
    const { method, params = [] } = JSON.parse(body || '{}');
    let result;
    if (method === 'eth_accounts' || method === 'eth_requestAccounts') result = [account.address];
    else if (method === 'eth_sendTransaction') {
      const [tx] = params;
      result = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : 0n });
      console.log('sent', result, 'to', tx.to);
    } else result = await client.request({ method, params });
    response.end(JSON.stringify({ result }));
  } catch (error) {
    response.end(JSON.stringify({ error: String(error.shortMessage ?? error.message).slice(0, 300) }));
  }
}).listen(8899, '127.0.0.1', () => console.log('test signer for', account.address));
