import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { createReadClient } from './client.mjs';
import { cleanMessage, OutcryError } from './errors.mjs';
import { marketTools } from './tools/market.mjs';
import { recordTools } from './tools/records.mjs';
import { ticketTools } from './tools/ticket.mjs';

export const VERSION = '1.0.0';
const NOTE = 'Not investment advice; BELL does not recommend trades.';
const INSTRUCTIONS = 'Outcry reads BELL pools, auctions and Nests on Robinhood Chain (4663) and builds unsigned transactions for your own wallet. '
  + 'It holds no key and sends nothing. Stock tokens are not offered to U.S. persons. BELL is independent and not affiliated with Robinhood or Uniswap Labs.';

export function allTools({ client, fetchImpl }) {
  return [...marketTools({ client }), ...recordTools({ client, fetchImpl }), ...ticketTools({ client })];
}

/** `onCall` sees the tool name, the time it took, the block and the error code: never the arguments. */
export async function callTool(tool, args, onCall) {
  const started = Date.now();
  let answer;
  let outcome = { tool: tool.name, block: null, error: null };
  try {
    const result = await tool.run(args ?? {});
    answer = { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    outcome.block = result.block ?? null;
  } catch (error) {
    const body = error instanceof OutcryError
      ? { code: error.code, message: error.message }
      : { code: 'RPC_UNAVAILABLE', message: `The chain could not be read: ${cleanMessage(error)}` };
    outcome.error = body.code;
    answer = { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: body }) }] };
  }
  try {
    await onCall?.({ ...outcome, ms: Date.now() - started });
  } catch {
    // Counting a call must never break it.
  }
  return answer;
}

export function createServer({ client = createReadClient(globalThis.process?.env?.OUTCRY_RPC_URL || undefined), fetchImpl, onCall } = {}) {
  const server = new McpServer({ name: 'bell-outcry', title: 'BELL Outcry', version: VERSION }, { instructions: INSTRUCTIONS });
  for (const tool of allTools({ client, fetchImpl })) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: `${tool.description} ${NOTE}`,
        inputSchema: z.object(tool.input),
        outputSchema: z.looseObject(tool.output),
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
      },
      (args) => callTool(tool, args, onCall),
    );
  }
  return server;
}
