// Read-only door to Robinhood Chain mainnet on our own domain. Some networks redirect the public RPC
// host, which leaves the page unable to read anything. Wallets keep sending through their own RPC, so
// nothing that changes state is accepted here.
const PUBLIC_UPSTREAM = 'https://rpc.mainnet.chain.robinhood.com';
const MAX_CALLS = 100;
const MAX_BYTES = 64 * 1024;
const READS = new Set([
  'eth_blockNumber', 'eth_call', 'eth_chainId', 'eth_estimateGas', 'eth_feeHistory', 'eth_gasPrice', 'eth_getBalance',
  'eth_getBlockByHash', 'eth_getBlockByNumber', 'eth_getCode', 'eth_getTransactionByHash', 'eth_getTransactionCount',
  'eth_getTransactionReceipt', 'eth_maxPriorityFeePerGas', 'net_version',
  // Runs calls and returns what they would do. Outcry builds its tickets with it; nothing is stored or sent.
  'eth_simulateV1',
]);

const refuse = (status, message) => Response.json({ error: message }, { status });

export async function onRequestPost({ request, env }) {
  // Other sites may not spend our upstream quota from a visitor's browser.
  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return refuse(403, 'this door is for our own pages');
  const text = await request.text();
  if (text.length > MAX_BYTES) return refuse(413, 'request too large');
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return refuse(400, 'not JSON');
  }
  const calls = Array.isArray(body) ? body : [body];
  if (!calls.length || calls.length > MAX_CALLS) return refuse(400, 'too many calls');
  if (!calls.every((call) => call && READS.has(call.method))) return refuse(403, 'only reads are served');
  const upstream = await fetch(env.PERPS_RPC_UPSTREAM || PUBLIC_UPSTREAM, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
