# Clock Relay: the brief checked against the chain and the repo (30 Nov 2026)

Every row below was read from the live chain, LayerZero's docs and metadata API, or the repo. Nothing is assumed.

## What the brief got right

| Claim | Check |
| --- | --- |
| LayerZero is a fit for the clock | The v2 endpoint is **live on Robinhood Chain mainnet**: EID 30416, chain 4663, EndpointV2 `0x6F475642a6e85809B1c36Fa62763669b1b48DD5B`. Read on chain: `eid()` returns 30416, the contract has code, and `isSupportedEid` is true for Base (30184), Arbitrum (30110), Ethereum (30101) and Zero (33002). LayerZero's deployed-contracts page lists the same endpoint, SendUln302 `0xC39161…2de7`, ReceiveUln302 `0xe1844c…1043`, executor `0x4208D6…0a0b`. |
| Zero mainnet and ATLAS launch 30 Nov 2026 | Reported by several outlets (crypto.news, The Block, CoinRanking). None of those results mention Robinhood Chain, so the brief's "LayerZero is a Robinhood Chain partner" line is not something we can cite. We only use the public messaging. |
| Set DVNs explicitly | Essential, and worse than the brief says. See gap 1. |
| Sender reads, does not trust input | Both registries expose what is needed, see below. |
| HaltRegistry address `0xc7cD9dd0…6A1B` | Correct (`0xc7cD9dd031989536EfFB999BcA4cCc92e03F6A1B`). |

## Gaps found, and how each is closed

1. **The default DVN on Robinhood is a dead one.** `SendUln302.getUlnConfig` for any new OApp towards Base or Arbitrum returns one required DVN, `0x6788f524…e842`, which LayerZero's metadata marks `LZDeadDVN`, deprecated. A message sent with defaults would never verify. On Base the default receive config for 30416 is also one required DVN, `0x6498b063…9703`, which the metadata also marks `LZDeadDVN`, deprecated. **Fix:** both sides get an explicit 2 required DVN config set by the deployer, then the delegate is revoked. This makes C2 a hard requirement, not a nicety.
2. **Assets are `bytes32` ids, not token addresses.** CalendarRegistry and HaltRegistry are both keyed by `assetId`. The message carries `bytes32 assetId`. The destination does not need the Robinhood token address.
3. **The session numbering in the brief is wrong.** The brief lists REGULAR, PRE, POST, OVERNIGHT, CLOSED, UNKNOWN. BELL's own constants are UNKNOWN 0, PRE 1, REGULAR 2, POST 3, OVERNIGHT 4, CLOSED 5 (`PolicyConstants`). The relay uses BELL's numbers so a consumer can compare with the hook.
4. **There is no "signed root" to read.** CalendarRegistry keeps the current root private. What it exposes is `currentInterval(assetId)` (a Merkle-proven leaf with `phase`, `start`, `end`, `provenanceHash`). The message carries the hash of that leaf, computed with `CalendarProof.hashLeaf(chainId, registry, leaf)`, which is the same hash the registry binds to the signed root and emits in `IntervalActivated`. Anyone can match it against that event. C3 checks it this way.
5. **`currentInterval` returns an empty struct** when no interval is active or the active one has ended. The sender reverts (`NoClock`) rather than spend a fee on "unknown". The interval is activated by the keeper Worker (`activateInterval` in `workers/keeper-b`), so the relayer must run after it. Consequence: the relay is never fresher than the activation.
6. **Halt phase has three states, not a boolean.** `HaltRegistry.phase` returns NORMAL, HALTED, RESUME_AUCTION (5 minutes after resume). The message carries the phase as a `uint8` and `haltedUntil`. `halted` is derived as `phase == HALTED`. A resume auction is not "open" either, so the receiver treats HALTED and RESUME_AUCTION both as not open.
7. **`eventFlags` (asset event, sector event, WAFER) has no on-chain source.** There is no WAFER or earnings registry in the repo or on chain (grep over contracts, scripts and docs finds nothing). Carrying a field the sender cannot fill would claim something unproven. **Fix:** dropped from v1. Earnings and sector events return in a later version once a registry exists. The intro of the brief ("earnings window") is not delivered by v1 and the page says so.
8. **`feeHint` can be read, but only as policy v1.** The base fees (REGULAR 500, PRE/POST 3000, OVERNIGHT 5000, CLOSED 10000 pips) are constants in `PolicyConstants`. Pools do not all use the same numbers, so the receiver returns them labelled "policy v1 base fee, reference only".
9. **Fail-closed needs two clocks.** `validUntil` is the earlier of the interval end and the halt end, in Robinhood time. The receiver compares with its own `block.timestamp`. The max age (900 seconds suggested) is an immutable of the receiver.
10. **Unordered delivery.** The receiver returns nonce 0 from `nextNonce`, so a stuck or old message never blocks a newer one, and the `sourceBlock` rule rejects stale content. Equal `sourceBlock` is allowed (an identical resend is harmless).
11. **Ownership.** Contracts have no owner. The only privileged address is the endpoint delegate, which can set DVN and library config. The deployer is the delegate until the config txs are done, then `setDelegate(address(0))`. The fork test sets the config as delegate against the real endpoint and checks that it fails after the delegate is cleared.
12. **The sender and receiver address cycle.** The receiver needs the sender's address and the sender needs the receiver's. Solved by predicting the sender's CREATE address from the deployer nonce on Robinhood and checking it after deploy (the receiver constructor refuses to be used if the sender is different, because there is no setter).
13. **Website claim (29 Nov).** The homepage text confirms it: it describes pools and sessions only, no Einstein, ANT, Specialist, Upstairs or v3 Evolve. Sprint task T5 is not part of this work and is listed as a blocker for the announcement, not for the contracts.
14. **Zero as the first destination is not ready.** LayerZero's metadata lists Zero (`zerointerop`, EID 33002) with only four DVNs shared with Robinhood (LayerZero Labs, Twinstake, Blockaid, Canary Sponsored) and no public RPC in the metadata. **Decision: Base first** (EID 30184). It has public RPCs, a live endpoint, default receive config for 30416, and 19 shared non-deprecated DVNs. Zero is added when it has a public RPC and a settled endpoint.
15. **Independent DVN.** Candidates that exist on both Robinhood and Base, are not deprecated, and are independent of LayerZero Labs: Paxos, Canary, Horizen, Luganodes, P2P, Nansen, Deutsche Telekom, Fidelity Center for Applied Technology. **Recommendation: LayerZero Labs plus Paxos**, because Paxos is a regulated issuer already in the BELL stack (USDG). This is a team decision, listed under "needs a decision".
16. **Who pays.** Sending needs the LayerZero fee in the sender's native token (ETH on Robinhood). `quote()` is called on the endpoint on chain. The deployer holds about 0.0002 ETH, so a mainnet send is not funded yet. See "blocked".
17. **B8 audit scope.** The brief asks whether Clock Relay goes into the B8 audit. The standing decision is no external audit, so it stays a team-reviewed immutable contract with Sourcify exact match and a public test set.

18. **Which calendar.** BELL has more than one CalendarRegistry on mainnet. ANT and NVDA's live intervals are in `0x77813F7A761bfa5722DC5ee1a6E5b4B849D49003` (read on 1 Dec 2026: OVERNIGHT until 09:00 UTC). The older `0x394983…05a3` returns no interval for them. The sender is built against the first one. The calendar asset ids are `0x20c51040…ecea` (ANT) and `0x9d718288…8fe7` (NVDA); they are not the token or stock ids used elsewhere.

## Tests run (14, all passing)

- 11 unit tests with mock endpoint and registries: relayed state equals the source, older `sourceBlock` rejected, identical resend harmless, expired state reads CLOSED and stale, max age applies to non-closed sessions only, halt and resume auction travel and clear, unknown asset reads CLOSED, no interval reverts `NoClock`, wrong caller or peer rejected, delegate renounce, fee refund target.
- 3 fork tests against the real Robinhood Chain endpoint, calendar and halt registry: the real ANT and NVDA state reads correctly; an unconfigured sender cannot quote (the dead DVN reverts with "Please set your OApp's DVNs and/or Executor"); a delegate sets a 2 DVN config (LayerZero Labs and Paxos), the endpoint stores it, the delegate renounces, and a second `setConfig` reverts; with the config set, a real `relay` reaches the endpoint with a real quote.

What the tests do not cover yet: delivery on a destination chain (needs Base funding) and the Base side DVN config.

## What v1 sends (changed from the brief)

```solidity
struct ClockState {
    uint8   version;       // 1
    bytes32 assetId;       // BELL asset id, the key both registries use
    uint8   session;       // PolicyConstants: 0 UNKNOWN, 1 PRE, 2 REGULAR, 3 POST, 4 OVERNIGHT, 5 CLOSED
    uint8   haltPhase;     // HaltRegistry.Phase: 0 NORMAL, 1 HALTED, 2 RESUME_AUCTION
    uint64  validUntil;    // min(interval end, halt end), Robinhood time
    bytes32 intervalHash;  // CalendarProof.hashLeaf of the interval the session was read from
    uint64  sourceBlock;   // Robinhood block the state was read at
}
```

## Decisions taken (1 Dec 2026, delegated to the engineer: "whatever is best")

- Independent DVN: **Paxos**, next to LayerZero Labs. Both are non-deprecated on Robinhood and Base.
- First destination: **Base** (EID 30184). Zero follows when it has a public RPC.
- A dedicated wallet, `0xB1D20ac3304499cE49c52A695c6051eDc6E3c102` (key in `.env` as `CLOCK_RELAY_PRIVATE_KEY`), deploys both contracts. It is separate from the governance wallet. It holds nothing yet. With a fresh wallet on both chains the sender and receiver land at the same address (nonce 0 on each), which makes the peer relationship easy to read.
- Confirmations: 15 blocks on both sides. Config is set once, read back, and the delegate is renounced (`scripts/clock-relay/deploy.mjs`, dry run by default).

Funding needed: about 0.0005 ETH on Robinhood (deploy at 0.02 gwei, one relay is about 285k gas, plus the LayerZero fee) and about 0.0005 ETH on Base (deploy and config at 0.006 gwei). The first `quote` on chain will give the exact LayerZero fee per relay.

## Needs a decision from the team

- Independent DVN (recommended: Paxos).
- Whether to wait for Zero or go Base first (recommended: Base first).
- Funding the deployer for mainnet fees and a Base wallet.
- Who runs the relayer long term. Done for session changes: `.github/workflows/clock-relay.yml` runs `scripts/clock-relay/relay-auto.mjs` every ten minutes with the Clock Relay wallet and relays only when Base is behind (ANT and NVDA). It skips an asset while the calendar has no active interval (`NoClock`); the keeper Worker activates that interval, so the relay is never fresher than the activation. No heartbeat inside an open session (about 0.015 ETH a day per asset at the 900 s maxAge); `--heartbeat` exists if someone funds it.

## Blocked on things only the team can give

- ETH on Robinhood for deploy gas and the LayerZero fee, and ETH on Base for the receiver deploy and its config. The deployer has about 0.0002 ETH on Robinhood and none was checked on Base.
- An outside consumer for C7 (late Dec): the repo only ships a test consumer.
