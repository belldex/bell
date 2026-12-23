/**
 * A Nest can be paid by a plain ERC-20 transfer (for example a HEPH machine paying it), which emits no
 * NestAccount event. These are the inbound transfers the event replay would otherwise miss.
 * Left out: anything from the close router (CloseExecuted accounts for it, and a skipped order comes back
 * in full) and the transfer made by deposit() itself (UsdgDeposited accounts for it).
 */
export function directTransfersIn({ transfers, deposits = [], router }) {
  const unmatched = deposits.map((d) => ({ tx: d.transactionHash, amount: d.args.amount }));
  return transfers.filter((t) => {
    if (t.args.from.toLowerCase() === router.toLowerCase()) return false;
    const i = unmatched.findIndex((d) => d.tx === t.transactionHash && d.amount === t.args.value);
    if (i < 0) return true;
    unmatched.splice(i, 1);
    return false;
  });
}
