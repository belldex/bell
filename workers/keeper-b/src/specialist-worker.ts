// @ts-nocheck
/**
 * The Specialist keeper as its own Worker, so it has its own subrequest budget (the free plan allows 50 per invocation and the main keeper already
 * uses most of it). One registry per invocation: the first config on even minutes, the second on odd minutes, so each is read every two minutes.
 * Only RH_MAINNET_RPC_SECONDARY is set on this Worker: a dead primary URL would cost three failed subrequests before every call.
 */
import { tick } from './specialist-keeper';

export default {
  async fetch(_request, env) {
    const minute = Math.floor(Date.now() / 60000);
    const only = minute % 2 === 0 ? { SPECIALIST_CONFIG_2: undefined } : { SPECIALIST_CONFIG: undefined };
    await tick({ ...env, ...only });
    return new Response('ok');
  },
};
