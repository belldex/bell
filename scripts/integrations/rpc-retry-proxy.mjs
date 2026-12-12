#!/usr/bin/env node
/** A local JSON-RPC relay that retries dropped upstream requests, so a long fork run survives a flaky link. */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const env = Object.fromEntries(readFileSync('.env', 'utf8').split(/\r?\n/).map((l) => l.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim().replace(/^['"]|['"]$/g, '')]));
const upstream = [env.RH_MAINNET_RPC_SECONDARY, env.RH_MAINNET_RPC_PRIMARY].filter(Boolean);
const port = Number(process.env.PORT ?? 8547);

createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const body = Buffer.concat(chunks);
    for (let attempt = 0; attempt < 12; attempt += 1) {
      try {
        const reply = await fetch(upstream[attempt % upstream.length], { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(30_000) });
        const text = await reply.text();
        if (reply.ok && !/rate limit|too many requests/i.test(text.slice(0, 300))) return res.writeHead(200, { 'content-type': 'application/json' }).end(text);
      } catch {}
      await new Promise((r) => setTimeout(r, Math.min(500 * (attempt + 1), 4000)));
    }
    res.writeHead(502).end();
  });
}).listen(port, '127.0.0.1', () => console.log(`relaying on 127.0.0.1:${port}`));
