// Writes a copy of BELL Perps whose waits are short, so a whole testnet cycle fits in two hours.
// Only the time constants differ from contracts/src/perps; the copy lives in contracts/.perps-fast
// (not committed) and is never deployed to mainnet.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const OUT = 'contracts/.perps-fast';
const CHANGES = {
  'src/perps/PerpsClearinghouse.sol': [
    ['SLOT = 3600;', 'SLOT = 300;'],
    ['WITHDRAW_DELAY = 24 hours;', 'WITHDRAW_DELAY = 10 minutes;'],
    ['STALE_AFTER = 3 hours;', 'STALE_AFTER = 15 minutes;'],
    ['SETTLE_AFTER = 7 days;', 'SETTLE_AFTER = 1 hours;'],
  ],
  'src/perps/SiliquaAdapter.sol': [
    ['SLOT = 3600;', 'SLOT = 300;'],
    ['LATE_WINDOW = 3 hours;', 'LATE_WINDOW = 15 minutes;'],
  ],
  'src/perps/testnet/MockSiliquaOracle.sol': [
    ['uint256(timestamp) + 3600;', 'uint256(timestamp) + 300;'],
    ['timestamp % 3600 != 0', 'timestamp % 300 != 0'],
    ['opens + 3 hours', 'opens + 15 minutes'],
  ],
  'script/DeployPerps.s.sol': [['require(mainnet || block.chainid == 46630, "wrong chain");', 'require(block.chainid == 46630, "testnet only");']],
};

await rm(OUT, { recursive: true, force: true });
await mkdir(`${OUT}/script`, { recursive: true });
await writeFile(`${OUT}/.gitignore`, '*\n');
await cp('contracts/src/perps', `${OUT}/src/perps`, { recursive: true });
await cp('contracts/script/DeployPerps.s.sol', `${OUT}/script/DeployPerps.s.sol`);
for (const [file, changes] of Object.entries(CHANGES)) {
  let source = await readFile(`${OUT}/${file}`, 'utf8');
  for (const [from, to] of changes) {
    if (source.split(from).length !== 2) throw new Error(`${file}: expected exactly one "${from}"`);
    source = source.replace(from, to);
  }
  await writeFile(`${OUT}/${file}`, source);
}
console.log(`fast copy written to ${OUT}`);
