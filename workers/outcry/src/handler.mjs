// The HTTP face of Outcry: origin check, limits and body size first, then the MCP handler.
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createServer, VERSION } from 'bell-outcry';
import { createReadClient, PUBLIC_RPC, SITE_RPC } from 'bell-outcry/client';

const SITE = 'https://bellstocks.tech';
export const MAX_BODY = 16_384;

const cors = (origin) => (origin
  ? {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, accept, mcp-protocol-version, mcp-method, mcp-name',
    vary: 'origin',
  }
  : {});

// BELL's read door answers much faster than the public RPC, but its quota also serves the site's pages. So it goes first only
// for the first calls of each minute; after that the public RPC goes first. Each is the other's fallback.
async function chainFor(env) {
  if (env.RPC_URL) return createReadClient(env.RPC_URL.split(','));
  const fast = !env.FAST || (await env.FAST.limit({ key: 'all' })).success;
  return createReadClient(fast ? [SITE_RPC, PUBLIC_RPC] : [PUBLIC_RPC, SITE_RPC]);
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const usage = (env) => env.USAGE.get(env.USAGE.idFromName('calls'));

async function limited(env, request, body) {
  const key = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (!(await env.CALLS.limit({ key })).success) return true;
  // A ticket costs far more chain reads than the other tools, so it has its own, lower limit.
  return body.includes('outcry_ticket') && !(await env.TICKETS.limit({ key })).success;
}

export async function handle(request, env, ctx, { client } = {}) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  // MCP requires the Origin check: agents send none, and the only page allowed to call from a browser is BELL's.
  if (origin && origin !== SITE) return json({ error: 'Origin not allowed.' }, 403);
  const headers = cors(origin);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });

  if (request.method === 'GET' && url.pathname === '/') {
    return json({ name: 'BELL Outcry', version: VERSION, mcp: `${url.origin}/mcp`, docs: `${SITE}/outcry/skill.md`, usage: `${url.origin}/stats` }, 200, headers);
  }
  if (request.method === 'GET' && url.pathname === '/stats') return json({ note: 'Calls per tool per UTC day. Includes BELL\'s own test calls, not its monitor. Nothing about callers is stored.', calls: await usage(env).read() }, 200, headers);
  if (url.pathname !== '/mcp') return json({ error: 'Not found. The MCP endpoint is /mcp.' }, 404, headers);

  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return json({ error: 'Request too large.' }, 413, headers);
  const body = request.method === 'POST' ? await request.text() : undefined;
  if (body !== undefined && new TextEncoder().encode(body).length > MAX_BODY) return json({ error: 'Request too large.' }, 413, headers);
  if (await limited(env, request, body ?? '')) return json({ error: 'Too many requests. Try again in a minute.' }, 429, { ...headers, 'retry-after': '60' });

  const monitor = request.headers.get('user-agent') === 'bell-outcry-monitor';
  const onCall = ({ tool, block, ms, error }) => {
    console.log(JSON.stringify({ tool, block, ms, error }));
    if (!monitor) ctx.waitUntil(usage(env).record(tool, Boolean(error)));
  };
  const chain = client ?? await chainFor(env);
  const mcp = createMcpHandler(() => createServer({ client: chain, onCall }), { legacy: 'stateless', responseMode: 'json', maxRequestBodySize: MAX_BODY });
  const response = await mcp.fetch(new Request(request.url, { method: request.method, headers: request.headers, body }));
  const out = new Headers(response.headers);
  for (const [name, value] of Object.entries(headers)) out.set(name, value);
  return new Response(response.body, { status: response.status, headers: out });
}
