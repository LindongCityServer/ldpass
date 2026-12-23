import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { LindongController } from '../dist/modules/identity/lindong.controller.js';
const user = {
  id: 'test',
  status: 'Active',
  serverAccountName: 'player',
  serverAccountVerified: true,
};
const session = {
  user,
  sessionId: 'mock',
  expiresAt: new Date(Date.now() + 3600000),
  revokedAt: null,
};
const service = new LindongController(
  { requireActiveSession: async () => session },
  { authSession: { findUnique: async () => session } },
);
const req = {
  headers: { origin: 'https://ldpass.shangxiaoguan.top', 'x-lindong-client': 'approve' },
};
const res = { setHeader() {} };
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const approve = () => service.approve(req, { challenge }, res);
const deny = (fn) => assert.rejects(fn, (e) => e.getStatus() === 403);
user.serverAccountVerified = false;
await deny(approve);
user.serverAccountVerified = true;
user.serverAccountName = ' ';
await deny(approve);
user.serverAccountName = 'player';
user.status = 'PendingReview';
await deny(approve);
user.status = 'Active';
await deny(() => service.approve({ headers: {} }, { challenge }, res));
const { code } = await approve();
await deny(() => service.exchange({ code, verifier: 'A'.repeat(43) }, res));
const { token } = await service.exchange({ code, verifier }, res);
await deny(() => service.exchange({ code, verifier }, res));
const launch = () => service.launch({ headers: { authorization: 'Bearer ' + token } }, res);
process.env.LINDONG_BDS_HOST = 'example.invalid';
process.env.LINDONG_BDS_PORT = '19132';
assert.deepEqual(await launch(), { allowed: true, host: 'example.invalid', port: 19132 });
user.serverAccountVerified = false;
await deny(launch);
user.serverAccountVerified = true;
user.status = 'Disabled';
await deny(launch);
user.status = 'Active';
session.revokedAt = new Date();
await deny(launch);
session.revokedAt = null;
user.serverAccountName = 'new-binding';
await deny(launch);
user.id = 'second-member';
assert.ok((await approve()).code);
console.log('LDPass controller checks passed');
