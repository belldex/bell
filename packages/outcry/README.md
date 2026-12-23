# BELL Outcry

An MCP server that lets an AI agent ask BELL what the market is doing and whether a trade will fill, on Robinhood Chain (4663).

**Status: in build.** The eight read tools work. The unsigned-ticket tool, the npm release and the hosted endpoint are not out yet.

Outcry holds no key, signs nothing and sends nothing.

## Run it

From a clone of this repository, with Node 20+:

```bash
pnpm install
node packages/outcry/bin/outcry.mjs
```

In an MCP client:

```json
{
  "mcpServers": {
    "bell-outcry": { "command": "node", "args": ["<path to the clone>/packages/outcry/bin/outcry.mjs"] }
  }
}
```

It reads the public Robinhood Chain RPC. Set `OUTCRY_RPC_URL` to use another. `outcry_will_it_fill` needs an RPC that supports `eth_simulateV1`.

## Tools

| Tool | Ask it like this |
| --- | --- |
| `outcry_session` | "Is NVDA trading right now, and when does the session change?" |
| `outcry_pools` | "Which pools does BELL have?" |
| `outcry_quote` | "How much NVDA do 5 USDG buy right now?" |
| `outcry_will_it_fill` | "Will 5 USDG of NVDA fill from my address?" |
| `outcry_depth` | "How many USDG move NVDA by 1 percent?" |
| `outcry_auction` | "What did the last Closing Bell for NVDA clear at?" |
| `outcry_nest` | "What does this address's Nest hold?" |
| `outcry_proofs` | "Show me the Nest contracts and claim transactions." |

Every answer carries the block it was read at. A refused trade is a normal answer with the reason and its selector.

## Check it

```bash
pnpm --filter bell-outcry check                        # tests, no network
node packages/outcry/scripts/live-check.mjs            # every tool against mainnet, reads only
pnpm --filter bell-outcry build:data                   # regenerate ABIs and proofs.json (needs forge build)
```

## Notes

Outcry is not investment advice and does not recommend trades. BELL is independent and not affiliated with Robinhood, Uniswap Labs or any agent provider. Stock tokens are not offered to U.S. persons.
