# Einstein Vault (BELL v5.2)

A liquidity position NFT that needs two signatures to move: the depositor's wallet (as the caller) and the depositor's own SHRINCS key.

Contract: [`contracts/src/vault/EinsteinVault.sol`](../contracts/src/vault/EinsteinVault.sol), on Robinhood Chain mainnet at `0x7e323b70ecc27085679c64123a09004971028b22`
(deploy transaction `0x7cecc29a9e90d5b9ef7a8441eb3d225139db441ba8f5f96fde31dc4ac6ab7c52`, Sourcify match). Page: `bellstocks.tech/vault`.

## Who can move a vaulted position

| Holds | Can do |
| --- | --- |
| Wallet key only | Nothing. Withdraw, decrease, collect, cancel and key changes revert |
| SHRINCS key only | Start an escape to the recovery address, which finishes after 72 hours |
| Both | Withdraw, decrease, collect, cancel an escape, queue a key change (48 hours) |
| BELL | Nothing. No owner, no pause, no upgrade |

## Decisions on the brief's open questions

| Question | Decision | Why |
| --- | --- | --- |
| Is 1,024 signatures enough? | Default 1,024, from 32 to 4,096 | Key generation takes under a second. Signature size grows by 32 bytes per leaf, from 2.8 KB to 35.5 KB at leaf 1,024, so bigger budgets cost more gas later |
| Escape delay | 72 hours | As suggested; long enough to notice a stolen SHRINCS key and cancel with both keys |
| Cheaper ECDSA-only fee collection | No | It would be a value path without the second key |
| Quip partnership for the browser | None needed | The open `@quip.network/hashsigs-wasm` package signs in the browser |

## Where this differs from the brief

1. **No stateless fallback.** The deployed SHRINCS verifier has the stateless path switched off, so the vault cannot offer it. Instead, the last 16 signatures
   of a budget are kept for leaving (withdraw, escape, cancel, key change), and when a budget is used up, anyone can start the escape without a signature.
   It can still only go to the recovery address, after 72 hours. Without that rule, someone holding a stolen SHRINCS key could have used up the budget and
   locked the other positions in for good.
2. **Leaves may skip forward.** A leaf below the counter is refused. Skipping forward is allowed, so a signature made and never sent does not lock the key.
3. **Only pools with USDG on one side.** The 5,000 USDG cap needs a value, and it is read from the pool's spot price: a guard rail, not a security boundary.
4. **EV1 is a Sourcify match, not an exact match:** this repository builds without a metadata hash.

## Limits

- Not independently audited, and no independent cryptography review.
- The threat is theoretical today: no practical attack on ECDSA has been demonstrated.
- Tokens in your own wallet get no protection from the vault.
- Lose both keys and the position is gone.
- A signature costs about 460,000 gas for a partial exit with an early leaf, and more with later leaves.
- Never restore an old key file on another device after signing: a one-time leaf must not sign two messages. The page keeps the highest counter it has seen in
  the browser, downloads a new backup after every signature, and follows the chain's counter.
- An NFT sent to the vault with a plain `transferFrom`, without `deposit`, cannot be recovered. Use the page or `deposit`.

## Evidence

- Unit tests: `forge test --root contracts --match-path "test/EinsteinVault.t.sol"` (26 tests, one fuzzed).
- Fork rehearsal with the live verifier, the real PositionManager and real signatures: [`evidence/vault/rehearsal.json`](../evidence/vault/rehearsal.json). It is
  a rehearsal, not mainnet evidence.
- Mainnet claims EV1 to EV9: [`evidence/vault/proof.json`](../evidence/vault/proof.json), rebuilt by
  `node scripts/vault/verify-vault.mjs --rpc <RPC url> --write`.

## Running the mainnet claims with team positions

`scripts/vault/vault-ops.mjs` simulates unless given `--broadcast`; its header lists every command. EV7 needs 72 hours between `start-escape` and `finalize`,
and needs a second position or a second deposit. The brief's "done" also needs an LP from outside the team.
