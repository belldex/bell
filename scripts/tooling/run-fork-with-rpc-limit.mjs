import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const READ_METHODS = new Set([
  'eth_chainId', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getBlockByHash',
  'eth_getBalance', 'eth_getTransactionCount', 'eth_getCode', 'eth_getStorageAt',
  'eth_getProof', 'eth_call', 'eth_getTransactionByHash', 'eth_getTransactionReceipt',
  'eth_getLogs', 'net_version', 'web3_clientVersion',
]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Serialize read-only fork requests across all Forge backends. The upstream URL
// stays in this process and is never included in responses or logs.
export async function startRpcLimiter(upstream, { interval = 1200, retryDelay = 60000, fetchRpc = fetch } = {}) {
  if (!/^https?:\/\//i.test(upstream ?? '')) throw new Error('A valid read-only RPC URL is required');
  let queue = Promise.resolve();
  const server = createServer(async (req, res) => {
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'POST') return reply(405, { error: 'POST required' });
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1_000_000) return reply(413, { error: 'Request too large' });
      }
      const parsed = JSON.parse(body);
      const batch = Array.isArray(parsed) ? parsed : [parsed];
      if (!batch.length || batch.some(item => !item || !READ_METHODS.has(item.method))) {
        return reply(400, { error: 'Only read-only RPC methods are supported' });
      }
      const work = queue.then(async () => {
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            const response = await fetchRpc(upstream, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(30000) });
            const result = await response.json();
            const errors = (Array.isArray(result) ? result : [result]).map(item => item?.error?.message ?? '').join(' ');
            const limited = response.status === 429 || response.status >= 500 || /rate.?limit|limit exceeded|too many requests|temporarily unavailable/i.test(errors);
            if (!limited) {
              const clean = item => item?.error ? { ...item, error: { code: item.error.code, message: 'Upstream RPC rejected the request' } } : item;
              return [response.status, Array.isArray(result) ? result.map(clean) : clean(result)];
            }
          } catch { /* Retry transient transport failures without exposing the URL. */ }
          if (attempt < 3) await sleep(retryDelay);
        }
        return [503, { jsonrpc: '2.0', id: Array.isArray(parsed) ? null : parsed.id, error: { code: -32000, message: 'Upstream RPC unavailable' } }];
      });
      queue = work.then(() => sleep(interval * batch.length), () => sleep(interval * batch.length));
      const [status, result] = await work;
      return reply(status, result);
    } catch { return reply(400, { error: 'Invalid RPC request' }); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const limiter = await startRpcLimiter(process.env.RH_MAINNET_RPC_SECONDARY);
  const child = spawn('forge', ['test', '--root', 'contracts', '--match-path', 'test/shared/fork/*', '--threads', '1', '--rpc-timeout', '300', '-vv'], {
    stdio: 'inherit', env: { ...process.env, RH_MAINNET_RPC_SECONDARY: limiter.url },
  });
  const code = await new Promise(resolve => { child.once('error', () => resolve(1)); child.once('exit', code => resolve(code ?? 1)); });
  await limiter.close();
  process.exitCode = code;
}
