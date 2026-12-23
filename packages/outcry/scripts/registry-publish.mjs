#!/usr/bin/env node
/**
 * Lists server.json in the official MCP Registry, proving ownership of bellstocks.tech with an ed25519 key.
 * The public half is at https://bellstocks.tech/.well-known/mcp-registry-auth; the private half stays in .env.mcp-registry.
 *   node --env-file=.env.mcp-registry packages/outcry/scripts/registry-publish.mjs [--validate]
 */
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const REGISTRY = 'https://registry.modelcontextprotocol.io/v0.1';
const DOMAIN = 'bellstocks.tech';
const server = JSON.parse(readFileSync(new URL('../server.json', import.meta.url), 'utf8'));

async function post(path, body, headers = {}) {
  const response = await fetch(`${REGISTRY}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${path} ${response.status}: ${text.slice(0, 400)}`);
  return JSON.parse(text);
}

const check = await post('/validate', server);
console.log('validate', JSON.stringify(check).slice(0, 300));
if (check.valid === false) process.exit(1);
if (process.argv.includes('--validate')) process.exit(0);

if (!process.env.MCP_REGISTRY_KEY) throw new Error('MCP_REGISTRY_KEY is not set');
const key = createPrivateKey({ key: Buffer.from(process.env.MCP_REGISTRY_KEY, 'base64'), format: 'der', type: 'pkcs8' });
const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const { registry_token: token } = await post('/auth/http', { domain: DOMAIN, timestamp, signed_timestamp: sign(null, Buffer.from(timestamp), key).toString('hex') });
const published = await post('/publish', server, { authorization: `Bearer ${token}` });
console.log('published', published.server?.name ?? '', published.server?.version ?? '');
