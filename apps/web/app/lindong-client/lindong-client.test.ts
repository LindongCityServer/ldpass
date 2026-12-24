import assert from 'node:assert/strict';
import {
  canApprove,
  createLoginHref,
  createReturnPath,
  type LindongSessionState,
} from './lindong-client-flow';

const query = new URLSearchParams({
  challenge: 'c'.repeat(43),
  state: 's'.repeat(43),
  platform: 'windows',
  port: '19132',
});
const returnPath = createReturnPath('/lindong-client', `?${query.toString()}`);
const loginUrl = new URL(`https://ldpass.local${createLoginHref(returnPath)}`);
assert.equal(loginUrl.pathname, '/login');
assert.equal(loginUrl.searchParams.get('next'), returnPath);
const restored = new URL(`https://ldpass.local${loginUrl.searchParams.get('next') ?? ''}`);
assert.deepEqual(
  Object.fromEntries(restored.searchParams.entries()),
  Object.fromEntries(query.entries()),
  'login next retains every lindong-client query parameter',
);

const user = { status: 'Active' };
const states: LindongSessionState[] = ['loading', 'signed-out', 'error'];
for (const state of states) {
  assert.equal(canApprove(false, state, user), false, `${state} must block approval`);
}
assert.equal(canApprove(true, 'ready', user), false, 'busy must block approval');
assert.equal(
  canApprove(false, 'ready', { status: 'PendingReview' }),
  false,
  'inactive account must block approval',
);
assert.equal(canApprove(false, 'ready', null), false, 'missing user must block approval');
assert.equal(canApprove(false, 'ready', user), true, 'active loaded account may approve');

console.log('lindong-client executable flow checks passed');
