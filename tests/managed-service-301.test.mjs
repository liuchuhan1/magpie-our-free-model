import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { managedEnvironment } from '../src/managed-runtime.mjs';
import { startStandalone } from '../vendor/ofm/packages/standalone/service.mjs';

test('the Node service inherits Magpie Bun without overriding a configured executable', () => {
  const executable = path.join(os.tmpdir(), 'magpie-bun.exe');
  assert.equal(managedEnvironment({}, executable, true).OUR_FREE_MODEL_BUN, executable);
  assert.equal(managedEnvironment({ OUR_FREE_MODEL_BUN: 'custom' }, executable, true).OUR_FREE_MODEL_BUN, 'custom');
  assert.equal(managedEnvironment({}, executable, false).OUR_FREE_MODEL_BUN, undefined);
  assert.equal(managedEnvironment({}, path.join(os.tmpdir(), 'other.exe'), true).OUR_FREE_MODEL_BUN, undefined);
});

test('standalone tests public channel model IDs and reports disabled native middleware', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ofm-console-'));
  let service;
  t.after(async () => { await service?.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const previous = { state: 'available', source: 'manual', at: Date.now() - 100, ttftMs: 321 };
  await fs.writeFile(path.join(dataDir, 'availability.json'), JSON.stringify({ manualResults: { 'qodercn/MiniMax-M4': previous } }));
  const fixture = path.join(dataDir, 'channel-fixture.mjs');
  const business = new URL('../vendor/ofm/packages/standalone/channels/business.mjs', import.meta.url).href;
  await fs.writeFile(fixture, `
    export * from ${JSON.stringify(business)};
    export function apply(ctx) {
      for (const [provider, id, name] of [
        ['qodercn', 'mmodel_latest', 'MiniMax-M4 · x0'],
        ['cline', 'cline-pass/minimax-m3.1-flash', 'MiniMax M3.1 Flash'],
      ]) {
        ctx.llm.registerAdapter([provider], {
          async listModels() { return [{ provider, id, name, inputModalities: ['text'] }]; },
          async resolveModel() { return { provider, id, name, context: { contextWindow: 128000 } }; },
          async prepareCall() {
            return { async *stream(options) {
              if (options.model !== id || options.messages[0]?.role !== 'user') throw new Error('Wrong channel request');
              yield { type: 'text-delta', index: 0, text: 'OK' };
              yield { type: 'finish', reason: { kind: 'stop' } };
            } };
          },
        });
      }
      ctx.provide('accountPool', { async listAllAccounts() { return []; } });
    }
  `);
  service = await startStandalone({ dataDir, port: 0, refresh: false, channelBusiness: pathToFileURL(fixture).href,
    logger: { info() {}, warn() {}, error() {} } });
  await service.ready;
  const { forwardKey, managementKey } = JSON.parse(await fs.readFile(service.keyFile, 'utf8'));
  const headers = { authorization: `Bearer ${forwardKey}`, 'content-type': 'application/json', origin: service.url };
  const summary = async () => {
    const response = await fetch(`${service.url}/api/management/summary`, { headers });
    assert.equal(response.status, 200);
    return (await response.json()).catalog.find(row => row.id === 'qodercn/MiniMax-M4');
  };
  assert.equal((await summary()).ttftMs, previous.ttftMs);
  for (const model of ['qodercn/MiniMax-M4', 'qodercn/mmodel_latest', 'cline/cline-pass/minimax-m3.1-flash']) {
    const response = await fetch(`${service.url}/api/management/models/test`, {
      method: 'POST', headers, body: JSON.stringify({ model }),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.model, model);
    assert.equal(result.sample, 'OK');
  }
  const unknown = await fetch(`${service.url}/api/management/models/test`, {
    method: 'POST', headers, body: JSON.stringify({ model: 'qodercn/missing' }),
  });
  assert.equal(unknown.status, 404);
  await unknown.body.cancel();
  assert.equal((await summary()).availabilitySource, 'manual');
  const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'availability.json'), 'utf8'));
  assert.ok(saved.manualResults['account:qodercn/MiniMax-M4']);
  assert.ok(saved.manualResults['account:cline/cline-pass/minimax-m3.1-flash']);

  const nativeStatus = `${service.url}/api/management/native/status`;
  const forbidden = await fetch(nativeStatus, { headers });
  assert.equal(forbidden.status, 403);
  await forbidden.body.cancel();
  const session = await fetch(`${service.url}/api/management/session`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: service.url }, body: JSON.stringify({ key: managementKey }),
  });
  assert.equal(session.status, 200);
  const cookie = session.headers.get('set-cookie').split(';')[0];
  await session.body.cancel();
  const status = await fetch(nativeStatus, { headers: { cookie } });
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { packagesManager: { enabled: false, packages: [] } });
});
