# X post: Clock Relay

Images: `apps/web/public/og/clock-relay.png` (the route) and `apps/web/public/og/clock-relay-halt.png` (the halt proof). Redraw with `node scripts/og/clock-relay-banner.mjs`.
Post it yourself. Every number below is in `evidence/clock-relay/progress.json` or on chain.

## Post (attach both images)

Clock Relay is live on mainnet.

BELL's market clock now travels from Robinhood Chain to Base over LayerZero. A contract on Base can read whether ANT or NVDA is in a trading session, halted, resuming or stale, and refuse to act when it is not.

What is on chain:
- A sender on Robinhood Chain and a receiver on Base. Immutable, no owner, no proxy. The delegate that set the LayerZero config was renounced after the config was read back.
- Two DVNs have to verify every message: LayerZero Labs and Paxos, 15 confirmations on both sides.
- A relay lands on Base about a minute after the Robinhood transaction.
- A halt recorded on Robinhood reached Base as halt phase 1. A test contract on Base refused to run. After the resume it read phase 2, the resume auction, and refused again. It ran only after a fresh relay read normal. Five transactions, all public, in the second image.
- When the stored state expires, or is older than 15 minutes in an open session, the receiver reads CLOSED instead of the last answer.
- A workflow checks every ten minutes and relays ANT and NVDA only when Base is behind: a session change, a halt or a resume. About 0.00016 ETH per message.

What it is not:
- It reports the clock. It does not make a pool safe, and it says nothing about a price.
- It is not real time. There is no heartbeat inside an open session, so after 15 minutes Base reads CLOSED until the next change or until someone pays for a fresh relay. The halt lag of the source carries over.
- Our first deployment ran out of gas: the executor got 120,000 and the message needed about 199,000. It was verified but not delivered. We redeployed with 300,000. The first pair stays on chain, unused.
- Sourcify says match, not exact. The old-state rejection is covered by tests only, because LayerZero never delivers an older message after a newer one. The contract that uses the clock is a test contract written by us, not an outside one. No external audit.

bellstocks.tech/clock-relay

## Shorter version, if the long one is too long

Clock Relay is live on mainnet. BELL's market clock (session, halt, resume) goes from Robinhood Chain to Base over LayerZero, verified by two DVNs, LayerZero Labs and Paxos. A halt on Robinhood reached Base and a test contract there refused to run until a fresh relay read normal. It reports the clock, it is not real time, and the consumer we tested with is ours. Every transaction is on the page.

bellstocks.tech/clock-relay
