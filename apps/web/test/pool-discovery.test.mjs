import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalId, content, fixture, legacyId, nodes, page } from './pool-discovery-fixture.mjs';

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

test('canonical failure preserves a healthy legacy pool and reports incomplete discovery', async () => {
  const { live, calls } = fixture();
  const result = await live.readPoolDiscovery();
  assert.equal(result.complete, false);
  assert.equal(result.pools.length, 1);
  assert.equal(result.pools[0].poolId, legacyId);
  assert.match(result.warnings.join(' '), /canonical/i);
  assert.ok(calls.some((call) => call.endsWith(':getPolicy')));
  assert.equal((await live.readLivePools())[0].poolId, legacyId);
});

test('NewPosition retains a healthy legacy choice, warns, and recovers after retry', async () => {
  const { live, state } = fixture();
  const view = page('components/vault/new-position.tsx', {
    live,
    wallet: { provider: {}, account: `0x${'5'.repeat(40)}`, chainId: 4663 },
  });
  view.render({ onMinted: () => {} });
  await view.effects();
  let tree = view.render({ onMinted: () => {} });
  assert.match(content(nodes(tree, 'select')[0]), /LEG\/USDG/);
  assert.match(content(nodes(tree, 'p').filter((node) => node.props.role === 'alert')), /incomplete/i);
  const retry = nodes(tree, 'button').find((node) => /retry/i.test(content(node)));
  assert.ok(retry, 'retry is available');
  state.canonicalFails = false;
  retry.props.onClick();
  view.render({ onMinted: () => {} });
  await view.effects();
  tree = view.render({ onMinted: () => {} });
  assert.match(content(nodes(tree, 'select')[0]), /LEG\/USDG/);
  assert.match(content(nodes(tree, 'select')[0]), /CAN\/USDG/);
  assert.match(nodes(tree, 'select')[0].props.value, new RegExp(legacyId));
  assert.equal(nodes(tree, 'p').filter((node) => node.props.role === 'alert').length, 0);
});

test('a truly empty discovery is complete, with no incomplete warning', async () => {
  const { live, state } = fixture();
  state.canonicalIds = [];
  state.legacyPools = [];
  const result = await live.readPoolDiscovery();
  assert.equal(result.complete, true);
  assert.equal(result.pools.length, 0);
  assert.deepEqual(Array.from(result.warnings), []);
});

test('pool directory displays healthy legacy pools with an incomplete warning', async () => {
  const { live } = fixture();
  const view = page('app/(app)/pools/page.tsx', { live });
  view.render();
  await view.effects();
  const tree = view.render();
  assert.match(content(tree), /LEG\s+\/\s+USDG/);
  assert.match(content(nodes(tree, 'div').filter((node) => node.props.role === 'alert')), /incomplete/i);
});

test('an explicitly requested canonical pool is unavailable, then returns after retry', async () => {
  const { live, state } = fixture();
  const view = page('app/(app)/pool/page.tsx', { live, params: new URLSearchParams({ id: canonicalId }) });
  view.render();
  await view.effects();
  let tree = view.render();
  assert.match(content(tree), /unavailable/i);
  assert.doesNotMatch(content(tree), /Pool not found on Mainnet/);
  state.canonicalFails = false;
  const retry = nodes(tree, 'button').find((node) => /retry/i.test(content(node)));
  assert.ok(retry);
  retry.props.onClick();
  view.render();
  await view.effects();
  tree = view.render();
  assert.match(content(tree), /CAN\s+\/\s+USDG/);
  assert.doesNotMatch(content(tree), /unavailable/i);
});

test('swap retains an unreadable selected pool and amount without offering submission', async () => {
  const { live, state } = fixture();
  state.canonicalFails = false;
  const view = page('app/(app)/swap/page.tsx', { live, params: new URLSearchParams({ poolId: canonicalId }) });
  view.render();
  await view.effects();
  let tree = view.render();
  assert.equal(view.states[1].poolId, canonicalId);
  nodes(tree, 'input').find((node) => node.props.id === 'swap-amount').props.onChange({ target: { value: '12' } });
  state.canonicalFails = true;
  const refresh = nodes(tree, 'button').find((node) => /Refresh/.test(content(node)));
  assert.ok(refresh);
  refresh.props.onClick();
  view.render();
  await view.effects();
  tree = view.render();
  assert.match(content(tree), /unavailable/i);
  assert.equal(view.states[1], null);
  assert.equal(view.states[5], '12');
  assert.equal(nodes(tree, 'button').some((node) => /Swap on Mainnet/.test(content(node))), false);
  state.canonicalFails = false;
  const retry = nodes(tree, 'button').find((node) => /Retry|Refresh/.test(content(node)));
  retry.props.onClick();
  view.render();
  await view.effects();
  assert.equal(view.states[1].poolId, canonicalId);
});

test('a complete swap refresh leaves a missing selection unavailable until the user chooses another pool', async () => {
  const { live, state } = fixture();
  state.canonicalFails = false;
  state.einsteinFails = false;
  const view = page('app/(app)/swap/page.tsx', { live, params: new URLSearchParams({ poolId: canonicalId }) });
  view.render();
  await view.effects();
  let tree = view.render();
  assert.equal(view.states[1].poolId, canonicalId);
  nodes(tree, 'input').find((node) => node.props.id === 'swap-amount').props.onChange({ target: { value: '12' } });
  state.canonicalIds = [];
  nodes(tree, 'button').find((node) => /Refresh/.test(content(node))).props.onClick();
  view.render();
  await view.effects();
  tree = view.render();
  assert.match(content(tree), /Selected pool unavailable/);
  assert.equal(view.states[1], null);
  assert.equal(view.states[5], '12');
  assert.equal(nodes(tree, 'p').some((node) => node.props.role === 'alert' && /incomplete/.test(content(node))), false);
  assert.equal(nodes(tree, 'button').some((node) => /Swap on Mainnet/.test(content(node))), false);

  state.canonicalIds = [canonicalId];
  nodes(tree, 'button').find((node) => /Retry selected pool/.test(content(node))).props.onClick();
  view.render();
  await view.effects();
  tree = view.render();
  assert.equal(view.states[1].poolId, canonicalId);
  assert.equal(view.states[5], '12');

  state.canonicalIds = [];
  nodes(tree, 'button').find((node) => /Refresh/.test(content(node))).props.onClick();
  view.render();
  await view.effects();
  tree = view.render();
  nodes(tree, 'LogoSelect')[0].props.onChange(legacyId);
  tree = view.render();
  assert.equal(view.states[1].poolId, legacyId);
  nodes(tree, 'button').find((node) => /Refresh/.test(content(node))).props.onClick();
  view.render();
  await view.effects();
  assert.equal(view.states[1].poolId, legacyId, 'an explicit selection survives a later refresh');
});

test('refresh cancels a pending final simulation but leaves a submitted swap to finish', async () => {
  const { live, state } = fixture();
  state.canonicalIds = [];
  state.einsteinFails = false;
  const pendingSimulation = deferred();
  const pendingReceipt = deferred();
  const writes = [];
  let simulations = 0;
  const client = {
    async readContract() { return 0n; },
    async simulateContract() {
      simulations++;
      if (simulations === 2) return pendingSimulation.promise;
      return { result: [12n, 11n], request: { poolId: legacyId } };
    },
    async waitForTransactionReceipt() { return pendingReceipt.promise; },
  };
  const view = page('app/(app)/swap/page.tsx', {
    live, client, walletClient: { async writeContract(request) { writes.push(request); return `0x${'6'.repeat(64)}`; } },
    wallet: { account: `0x${'5'.repeat(40)}`, status: 'connected', wrongChain: false, provider: {} },
  });
  view.render();
  await view.effects();
  view.render();
  await view.effects();
  let tree = view.render();
  nodes(tree, 'input').find((node) => node.props.id === 'swap-amount').props.onChange({ target: { value: '12' } });
  nodes(tree, 'input').find((node) => node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  view.render();
  await view.effects();
  tree = view.render();
  nodes(tree, 'button').find((node) => /Simulate swap/.test(content(node))).props.onClick();
  await settle();
  tree = view.render();
  nodes(tree, 'button').find((node) => /Swap on Mainnet/.test(content(node))).props.onClick();
  await settle();
  assert.equal(simulations, 2);
  nodes(tree, 'button').find((node) => /Refresh/.test(content(node))).props.onClick();
  pendingSimulation.resolve({ result: [12n, 11n], request: { poolId: legacyId } });
  await settle();
  assert.equal(writes.length, 0, 'obsolete simulation must not request a wallet signature');

  view.render();
  await view.effects();
  tree = view.render();
  nodes(tree, 'button').find((node) => /Simulate swap/.test(content(node))).props.onClick();
  await settle();
  tree = view.render();
  nodes(tree, 'button').find((node) => /Swap on Mainnet/.test(content(node))).props.onClick();
  await settle();
  assert.equal(writes.length, 1, 'a fresh ordinary swap reaches the wallet');
  nodes(tree, 'button').find((node) => /Refresh/.test(content(node))).props.onClick();
  view.render();
  await view.effects();
  pendingReceipt.resolve({ status: 'success', blockNumber: 123n });
  await settle();
  assert.match(content(view.render()), /Swap confirmed in block 123/);
});
