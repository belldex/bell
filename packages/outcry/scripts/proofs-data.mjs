// Contracts and proof files, read from the repo's own deployment records.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = (path) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const json = (path) => JSON.parse(readFileSync(root(path), 'utf8'));

const MODULES = ['v5', 'nest', 'einstein', 'vault', 'specialist', 'upstairs', 'perps'];

export function buildProofs() {
  const contracts = [];
  const add = (module, name, address) => contracts.push({ module, name, address, source: `https://sourcify.dev/server/v2/contract/4663/${address}` });
  for (const entry of json('deployments/v7/mainnet-4663.json').entries) add('v7.1', entry.name, entry.address);
  const v5 = json('evidence/v5/deploy.json');
  add('v5', 'CloseRegistry', v5.closeRegistry.address);
  for (const [symbol, auction] of Object.entries(v5.auctions)) add('v5', `BellClosingAuction ${symbol}`, auction.address);
  const nest = json('evidence/nest/deploy.json');
  add('nest', 'NestFactory', nest.factory);
  add('nest', 'NestCloseRouter', nest.router);
  const v61 = json('evidence/nest/deploy-v61.json');
  add('nest', 'NestFactoryV61', v61.factory);
  add('nest', 'NestCloseRouterV61', v61.router);

  const modules = MODULES.filter((m) => existsSync(root(`evidence/${m}/proof.json`))).map((m) => ({
    module: m,
    url: `https://raw.githubusercontent.com/belldex/bell/main/evidence/${m}/proof.json`,
  }));
  return { page: 'https://bellstocks.tech/integrate', explorer: 'https://robinhoodchain.blockscout.com', contracts, modules };
}
