import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { createReadClient } from './client.mjs';
import { cleanMessage, OutcryError } from './errors.mjs';
import { marketTools } from './tools/market.mjs';
import { recordTools } from './tools/records.mjs';

export const VERSION = '0.1.0';
const NOTE = 'Read-only. Not investment advice; BELL does not recommend trades.';
const INSTRUCTIONS = 'Outcry reads BELL pools, auctions and Nests on Robinhood Chain (4663). It holds no key and sends nothing. '
  + 'Stock tokens are not offered to U.S. persons. BELL is independent and not affiliated with Robinhood or Uniswap Labs.';

export function allTools({ client, fetchImpl }) {
  return [...marketTools({ client }), ...recordTools({ client, fetchImpl })];
}

export async function callTool(tool, args) {
  try {
    const result = await tool.run(args ?? {});
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
  } catch (error) {
    const body = error instanceof OutcryError
      ? { code: error.code, message: error.message }
      : { code: 'RPC_UNAVAILABLE', message: `The chain could not be read: ${cleanMessage(error)}` };
    return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: body }) }] };
  }
}

export function createServer({ client = createReadClient(process.env.OUTCRY_RPC_URL || undefined), fetchImpl } = {}) {
  const server = new McpServer({ name: 'bell-outcry', version: VERSION }, { instructions: INSTRUCTIONS });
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
      (args) => callTool(tool, args),
    );
  }
  return server;
}
