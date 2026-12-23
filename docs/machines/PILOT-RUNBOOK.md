# Nest for Machines: pilot runbook (mainnet, 4663)

Goal: one real HEPH machine pays USDG into its owner's BELL Nest, and Nest buys NVDA with it at the next close. Every step that moves
money or signs is done by the machine's owner, from their own wallet. BELL's tools only print, check and simulate; the one that sends
(`machine-save.mjs --broadcast`) runs with the robot's own session key and a relayer key that the owner supplies.

Rehearsed first on a fork with the real HEPH account, EntryPoint, paymaster and Nest: `node scripts/machines/e2e-fork.mjs` (passes).
The Foundry fork test `test_fork_directPaymentFromRealMachineIntoRealNest` checks HEPH's own refusal of over-limit and unlisted payments.

## The short way: one command

`node scripts/machines/pilot.mjs --owner-key-env <NAME OF THE ENV VAR HOLDING THE OWNER KEY>` prints the plan (nothing is sent): the machine account it will
create, the Nest it will use, and exactly how much USDG and ETH the wallet still needs. With `--broadcast` it does steps 1 to 5 below in HEPH's own order
(create the account, register it, session key, limits, fund, gas credit, list the Nest, first payment). Every step is skipped when already done, so
it is safe to run again. The robot's session key is made by the script and saved to `.env.machines-pilot` (gitignored, never printed).
Rehearsed from an empty wallet on a fork with the real contracts: `node scripts/machines/pilot-fork.mjs` (passes; a second run changes nothing).
Cost on mainnet, measured from the live registry: 2 USDG registration fee + 2.5 USDG on the machine + 0.5 USDG gas credit, about 5 USDG in total,
and about 0.001 ETH for gas. The money is the owner's: the owner funds the wallet and runs the command.

## What the owner needs

- A HEPH machine account made by HEPH's factory and registered with the owner as operator (Fleet Pro at hephfleet.tech, or HEPH's SDK).
- A BELL Nest account with an NVDA plan (bellstocks.tech/nest). Nest is not offered to U.S. persons.
- A few USDG on the machine account, about 1 USDG of gas credit at HEPH's paymaster, a session key (the robot's), and a relayer wallet with
  a little ETH (about 0.0001 ETH per payment; the paymaster pays it back from the machine's credit).

## Steps

1. **Connect the Nest to the machine (owner wallet, two calls).**
   `node scripts/machines/owner-setup.mjs --machine <HEPH account> --nest <your Nest account> --per-payment 5 --daily 25`
   prints them. Sign both from the wallet that owns the HEPH account. If the account's daily limit is too low, raise it first with
   `setDailyLimit` (the vendor limits count against it).
2. **Give the robot its session key and gas.** `setSessionKey(<session key address>, <valid until>, 0)` and `setSessionGasBudget(<wei>)`
   (about 0.002 ETH is plenty for a pilot). Fleet Pro may do this for you.
3. **Fund the machine.** Send USDG to the HEPH account. Deposit gas credit: approve HEPH's paymaster
   `0xa1739BC3CAd77BE357b687c6328801a884180973` for about 1 USDG, then `depositCredit(<HEPH account>, 1000000)`.
4. **Check before sending (sends nothing).**
   ```powershell
   $env:MACHINE_SESSION_KEY = "<session key>"; $env:MACHINE_RELAYER_KEY = "<relayer key>"
   node scripts/machines/machine-save.mjs --account <HEPH account> --nest <your Nest account> --amount 2
   ```
   It lists every condition (owner equals operator, Nest is yours and has a plan, limits, USDG on the machine, gas credit, session key
   window, gas budget) and simulates the operation. Fix whatever says FAIL.
5. **Send the first payment, small.** Same command with `--broadcast` and `--amount 2`. It ends by reading the Nest's USDG balance.
6. **Confirm the buy.** At the next close the Nest buys NVDA by its plan; `node scripts/nest/verify-nest.mjs` rebuilds the statement.
7. **Make it routine.** The robot software calls the same payment on its own schedule or after income; `machine-save.mjs` shows how the
   operation is built (the same as HEPH's PayFromMachine script).

## Limits and honest notes

- Pilot size is set by the owner's HEPH limits (the per-payment and daily limits from step 1). BELL has no cap or pause in this path.
- Nest's 5,000 USDG account cap is not checked on a plain transfer into a Nest.
- HEPH's SDK is beta and its docs say not to use it with real funds; HEPH's contracts are not externally audited, and neither is this tool.
- In public: listed on HEPH's Bazaar; say the pilot machine and Nest are the team's own. BELL is independent and not affiliated with HEPH or Robinhood.
