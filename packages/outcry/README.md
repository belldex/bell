# BELL Outcry

An MCP server that lets an AI agent ask BELL what the market is doing and whether a trade will fill, and get unsigned transactions to sign itself, on Robinhood Chain (4663).

Outcry holds no key, signs nothing and sends nothing. How an agent should use it: [skill.md](https://bellstocks.tech/outcry/skill.md).

## Connect

Hosted:

```bash
claude mcp add --transport http bell-outcry https://mcp.bellstocks.tech/mcp
```

In the [MCP Registry](https://registry.modelcontextprotocol.io) it is `tech.bellstocks/outcry`.

On your own machine, with Node 20.10+:

```bash
npx -y https://github.com/belldex/bell/releases/download/outcry-v1.0.0/bell-outcry-1.0.0.tgz
```

From a clone: `pnpm install`, then `node packages/outcry/bin/outcry.mjs`.

The local server reads the public Robinhood Chain RPC. Set `OUTCRY_RPC_URL` to use another. `outcry_will_it_fill` and `outcry_ticket` need an RPC that supports `eth_simulateV1`.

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
| `outcry_ticket` | "Give me the transaction to swap 5 USDG into NVDA." |

Every answer carries the block it was read at. A refused trade is a normal answer with the reason and its selector.

A ticket is a swap (exact input or exact output), an order, cancel or claim in the Closing or Opening Bell, or a USDG payment into a Nest. It is simulated at the block it is built on, approves only the amount it may take, and is never returned if it would revert. Pools of the older stack are listed with their state; Outcry does not quote or ticket them.

To swap from a ticket with your own wallet, see [swap-example.mjs](https://bellstocks.tech/outcry/swap-example.mjs).

## Versions

Tool names, their inputs and the fields they return stay as they are within a major version. New fields and new tools may be added. A change that would break a caller ships as a new major version.

## Tested

[evidence/outcry/claims.json](../../evidence/outcry/claims.json) holds the last run: quotes against router swaps, refusals against reverts, tickets signed and sent on forks, expiry, approvals, and sessions against the calendar. None of it sends anything to mainnet.

## Check it

```bash
pnpm --filter bell-outcry check                        # tests, no network
node packages/outcry/scripts/live-check.mjs            # every tool against mainnet, reads only
node packages/outcry/scripts/monitor.mjs               # the hosted endpoint, as the scheduled monitor checks it
OUTCRY_FORK_URL=<archive RPC> node packages/outcry/scripts/claims.mjs   # the claims, on local Anvil forks
pnpm --filter bell-outcry build:data                   # regenerate ABIs and proofs.json (needs forge build)
```

## Hosted endpoint

`workers/outcry` serves the same tools at `https://mcp.bellstocks.tech/mcp`, limited to 60 calls a minute per address (20 for tickets). It keeps a count of calls per tool per day, published at `/stats`, and nothing about who called.

## Notes

Outcry is not investment advice and does not recommend trades. BELL is independent and not affiliated with Robinhood, Uniswap Labs or any agent provider. Stock tokens are not offered to U.S. persons.
