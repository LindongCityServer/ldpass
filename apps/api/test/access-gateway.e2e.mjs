// 本地真实 ldpass API 与 ldbuild 网关联调，所有数据库和日志置于临时目录。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const buildRoot = resolve(root, '../ldbuild');
const tmp = resolve(root, 'apps/api/test/.tmp', `gateway-${process.pid}-${Date.now()}`);
mkdirSync(tmp, { recursive: true });
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = `file:${tmp.replaceAll('\\', '/')}/test.sqlite`;
process.env.SESSION_SECRET = randomBytes(32).toString('hex');
process.env.PASSWORD_PEPPER = randomBytes(32).toString('hex');
process.env.PIN_PEPPER = randomBytes(32).toString('hex');
process.env.LDPASS_ACCESS_SECRET = randomBytes(32).toString('hex');
process.env.WEBHOOK_DISPATCH_ENABLED = 'false';
process.env.ACTION_LINK_EXPIRY_SWEEP_ENABLED = 'false';
process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_ENABLED = 'false';
execFileSync(process.execPath, [resolve(root, 'packages/database/node_modules/prisma/build/index.js'), 'db', 'push'], { cwd: resolve(root, 'packages/database'), stdio: 'inherit' });
const { PrismaClient, createPrismaClientOptions } = await import('@ldpass/database');
const { handleNextApiRequest, shutdownNextApiApplication } = await import('../dist/next-handler.js');
const prisma = new PrismaClient(createPrismaClientOptions());
let child;
const server = createServer(async (req, res) => {
  try {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const request = new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers, ...(req.method === 'GET' ? {} : { body: Buffer.concat(chunks) }) });
    const result = await handleNextApiRequest(request, new URL(request.url).pathname.replace(/^\/api\//, '').split('/'));
    res.writeHead(result.status, Object.fromEntries(result.headers)); res.end(await result.text());
  } catch { res.writeHead(500); res.end('{}'); }
});
try {
  const user = await prisma.user.create({ data: { username: 'gateway_builder', email: 'gateway@test.example', passwordHash: 'fixture', status: 'Active', serverAccountVerified: true } });
  const provider = await prisma.provider.create({ data: { slug: 'gateway-test', name: 'Gateway fixture', status: 'Active' } });
  const template = await prisma.passTemplate.create({ data: { providerId: provider.id, category: 'identity_key', benefitType: 'access', displayName: '施工证', status: 'Active' } });
  const version = await prisma.passTemplateVersion.create({ data: { templateId: template.id, version: 1, status: 'Approved', title: '施工证', cardStyle: {}, fields: [], rules: { requireServerVerifiedUser: true, transferable: false, shareable: false } } });
  await prisma.passTemplate.update({ where: { id: template.id }, data: { activeVersionId: version.id } });
  const pass = await prisma.pass.create({ data: { providerId: provider.id, templateId: template.id, templateVersionId: version.id, userId: user.id, status: 'Active', expiresAt: new Date(Date.now() + 86400000) } });
  const { AccessService } = await import('../dist/modules/access/access.service.js');
  const access = new AccessService(prisma);
  const { token, key } = await access.create(user.id, pass.id, { name: '集成测试', expiresInDays: 90, readOnly: false });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const port = server.address().port;
  const driver = String.raw`
import sys, os, json, asyncio
sys.path.insert(0, os.path.join(os.environ['BUILD_ROOT'], 'gateway'))
import httpx
from config import Settings
from server import build_app
async def main():
    app, gw, mcp = build_app(Settings.from_env())
    token = sys.stdin.readline().strip()
    async with mcp.session_manager.run():
      async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://127.0.0.1:8080') as client:
        headers={'Authorization':'Bearer '+token,'Accept':'application/json, text/event-stream'}
        async def rpc(method,params=None):
          return await client.post('/mcp',headers=headers,json={'jsonrpc':'2.0','id':1,'method':method,'params':params or {}})
        def payload(r):
          assert r.status_code==200, (r.status_code,r.text)
          if r.headers.get('content-type','').startswith('application/json'): return r.json()
          return json.loads(next(x[6:] for x in r.text.splitlines() if x.startswith('data: ')))
        r=await rpc('initialize',{'protocolVersion':'2024-11-05','capabilities':{},'clientInfo':{'name':'integration','version':'1'}})
        assert r.status_code==200, r.text
        if r.headers.get('mcp-session-id'): headers['mcp-session-id']=r.headers['mcp-session-id']
        r=await client.post('/mcp',headers=headers,json={'jsonrpc':'2.0','method':'notifications/initialized'})
        names={x['name'] for x in payload(await rpc('tools/list'))['result']['tools']}
        assert len(names)==19 and 'we_set' in names, names
        print('BUILDER_OK',flush=True)
        await asyncio.to_thread(sys.stdin.readline)
        await gw.ldpass.refresh()
        names={x['name'] for x in payload(await rpc('tools/list'))['result']['tools']}
        assert len(names)==12 and 'we_set' not in names, names
        r=payload(await rpc('tools/call',{'name':'we_set','arguments':{'from_':[0,1,0],'to':[0,1,0],'block':'stone'}}))
        assert r['result']['isError'] is True, r
        assert 'TOOL_FORBIDDEN' in json.dumps(r), r
        print('READONLY_OK',flush=True)
        await asyncio.to_thread(sys.stdin.readline)
        await gw.ldpass.refresh()
        r=await rpc('tools/list')
        assert r.status_code==401, (r.status_code,r.text)
        print('REVOKED_OK',flush=True)
    await gw.ldpass.aclose()
asyncio.run(main())
`;
  child = spawn(resolve(buildRoot, '.venv/Scripts/python.exe'), ['-u', '-c', driver], { cwd: buildRoot, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, BUILD_ROOT: buildRoot, AUTH_MODE: 'ldpass', LDPASS_BASE_URL: `http://127.0.0.1:${port}/`, LDPASS_ROLE_MAP: JSON.stringify([{ providerId: provider.id, templateId: template.id, role: 'builder' }]), UPSTREAM_URL: 'http://127.0.0.1:1', PING_TARGET: '127.0.0.1:1', AUDIT_LOG: resolve(tmp, 'audit.jsonl') } });
  const lines = createInterface({ input: child.stdout });
  const iter = lines[Symbol.asyncIterator]();
  const next = async (expected) => { for (;;) { const line = await iter.next(); assert.equal(line.done, false, 'Python 提前退出'); if (line.value === expected) break; } console.log(expected); };
  const finished = new Promise((done, reject) => { child.on('error', reject); child.on('exit', (code) => code === 0 ? done() : reject(new Error(`网关联调失败 ${code}`))); });
  child.stdin.write(`${token}\n`);
  await next('BUILDER_OK');
  await prisma.accessKey.update({ where: { id: key.id }, data: { readOnly: true } }); child.stdin.write('refresh\n');
  await next('READONLY_OK');
  await access.revoke(user.id, pass.id, key.id); child.stdin.write('refresh\n');
  await next('REVOKED_OK');
  child.stdin.end(); await finished;
  console.log('真实临东通 API 与 MCP 网关联调通过');
} finally {
  child?.kill(); server.closeAllConnections(); await new Promise((done) => server.close(done));
  await shutdownNextApiApplication(); await prisma.$disconnect();
  // tmp 为本脚本创建的固定测试目录，保留日志供本地核对。
}
