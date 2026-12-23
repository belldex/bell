import { handle } from './handler.mjs';

export { Usage } from './usage.mjs';

export default { fetch: (request, env, ctx) => handle(request, env, ctx) };
