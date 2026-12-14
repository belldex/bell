// BELL Perps mainnet keeper.
import deployment from '../../../evidence/deploy/perps-mainnet-4663.json';
import { keeperWorker } from './worker.mjs';

const { PerpsKeeper, handler } = keeperWorker(deployment, 'mainnet');
export { PerpsKeeper };
export default handler;
