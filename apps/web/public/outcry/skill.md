---
name: bell-outcry
description: Ask BELL on Robinhood Chain what the market is doing, whether a trade will fill, and get unsigned transactions to sign yourself. Use before swapping a stock token on a BELL pool, ordering in a BELL auction or paying into a Nest.
---

# BELL Outcry

BELL pools follow the US market clock and can refuse a swap that a standard quoter would price. Outcry is an MCP server that answers from the deployed contracts, on Robinhood Chain (chain id 4663). It holds no key, signs nothing and sends nothing.

## Connect

Hosted, over Streamable HTTP:

```bash
claude mcp add --transport http bell-outcry https://mcp.bellstocks.tech/mcp
```

```json
{ "mcpServers": { "bell-outcry": { "type": "http", "url": "https://mcp.bellstocks.tech/mcp" } } }
```

On your own machine, over stdio (Node 20.10 or newer):

```bash
npx -y bell-outcry
```

The local server reads the public RPC. Set `OUTCRY_RPC_URL` to use your own; `outcry_will_it_fill` and `outcry_ticket` need an RPC with `eth_simulateV1`.

## Tools

| Tool | Arguments | Answers |
| --- | --- | --- |
| `outcry_session` | `ticker` (optional) | Market session, halt state, next change, and whether the pool takes swaps now |
| `outcry_pools` | none | Every BELL pool, with liquidity and state |
| `outcry_quote` | `token_in`, `token_out`, `amount_in` or `amount_out` | The quote, or the reason the pool refuses |
| `outcry_will_it_fill` | the same plus `sender` | The trade simulated from that address |
| `outcry_depth` | `pool` | How much moves the price 1% and 5% |
| `outcry_auction` | `ticker`, `owner` (optional) | Opening and Closing Bell state, last clearing, that owner's orders |
| `outcry_nest` | `owner` | The owner's Nest |
| `outcry_proofs` | `module` | Contracts and recorded transactions |
| `outcry_ticket` | `action`, `sender` and the fields of that action | Unsigned transactions |

Amounts are decimal strings in token units (`"5"` is 5 USDG). Every answer names the block it was read at.

## Ticket actions

| `action` | Needs |
| --- | --- |
| `swap` | `token_in`, `token_out`, `amount_in` or `amount_out`; optional `slippage_bps` (1 to 500, default 50) and `ttl_seconds` (30 to 600, default 180) |
| `auction_order` | `auction` (`closing` or `opening`), `ticker`, `side`, `amount_in`, `limit_price` |
| `auction_cancel`, `auction_claim` | `auction`, `ticker`, `order_id` |
| `nest_pay` | `amount_in` (USDG) and one of `owner` or `nest` |

## How to use it

1. Call `outcry_session` first. A closed or unrefreshed pool refuses every swap.
2. Call `outcry_quote`. If `fill` is false, read `refused` and stop; do not retry the same trade.
3. Before `swap`, `auction_order` or `nest_pay`, ask the person whether the sender is a U.S. person. Stock tokens are not offered to U.S. persons. Set `eligibility_confirmed` to true only if they say it is not.
4. Show the `summary` of the ticket to the person. Sign and send the `transactions` in order with their wallet.
5. A swap ticket stops working at its deadline. Ask for a new one rather than reusing it, and keep one open swap ticket per sender.

## A whole swap in one file

[swap-example.mjs](https://bellstocks.tech/outcry/swap-example.mjs) asks for a swap ticket, checks it, signs it with your own key and sends it. It runs on your machine; Outcry never sees the key.

```bash
curl -O https://bellstocks.tech/outcry/swap-example.mjs
npm i viem
AGENT_PRIVATE_KEY=0x... node swap-example.mjs --not-us-person          # shows the ticket
AGENT_PRIVATE_KEY=0x... node swap-example.mjs --not-us-person --send   # sends it
```

Keys kept in an encrypted keystore (Foundry's, for one) work too: replace `AGENT_PRIVATE_KEY=0x...` with `--keystore <file or name>`. The password is asked for, or read from `--password-file <path>`.

Use a wallet of your own with a little ETH for gas and some USDG on Robinhood Chain. `--amount` is in USDG (default 1).

## Good to know

- `TradeCapExceeded`: the input is above the per-trade limit; use `max_in` or less.
- `PolicyBlocked`: market hours, a halt, or a pool still waiting for its checkpoint after a session change.
- Session `UNKNOWN`: the on-chain calendar has no active interval for this moment, so the pool refuses swaps until someone activates it.
- A refusal is a normal answer, not a failure of the server.
- Calls are limited per address: 60 a minute, tickets 20 a minute.
- Daily call counts per tool: https://mcp.bellstocks.tech/stats

Outcry is not investment advice. BELL is independent and not affiliated with Robinhood, Uniswap Labs or any agent provider.
