// BELL Perps testnet keeper.
import deployment from '../../../evidence/deploy/perps-testnet-46630.json';
import { keeperWorker } from './worker.mjs';

const { PerpsKeeper, handler } = keeperWorker(deployment, 'testnet');
export { PerpsKeeper };
export default handler;
