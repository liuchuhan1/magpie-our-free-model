import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyQoderMiniMaxM4Patch, qoderMiniMaxM4Patched } from '../src/qoder-minimax-m4-patch.mjs';
import { managedModel } from '../src/managed.mjs';

const FIXTURE = `var QODER_FALLBACK_MODELS = [
  { id: "dfmodel", name: "DeepSeek-Flash", contextWindow: 1e6, supportsImage: true, supportsThinking: true, priceFactor: 0.1 },
  { id: "mmodel", name: "MiniMax-M3", contextWindow: 1e6, supportsImage: true, supportsThinking: false, priceFactor: 0.2 }
];
var QODER = {
  id: "qoder"
};
var QODER_CN_FALLBACK_MODELS = [
  { id: "kmodel", name: "Kimi-K2.8-Preview", contextWindow: 1e6, supportsImage: true, supportsThinking: true, priceFactor: 0.8 },
  { id: "mmodel", name: "MiniMax-M2.7", contextWindow: 2e5, priceFactor: 0.2 }
];
var QODER_CN = {
  id: "qodercn"
};`;

test('Qoder MiniMax-M4 patch inserts mmodel_latest into both Qoder Global and CN fallback tables', () => {
  assert.equal(qoderMiniMaxM4Patched(FIXTURE), false);
  const patched = applyQoderMiniMaxM4Patch(FIXTURE);
  assert.equal(qoderMiniMaxM4Patched(patched), true);
  assert.equal((patched.match(/"mmodel_latest"/g) ?? []).length, 2);
  assert.match(patched, /id: "mmodel_latest", name: "MiniMax-M4", contextWindow: 1e6, supportsImage: true, supportsThinking: true, isFree: true, priceFactor: 0, originalPriceFactor: 0\.2/);
  // Preserves existing MiniMax-M3 and MiniMax-M2.7 entries.
  assert.match(patched, /name: "MiniMax-M3"/);
  assert.match(patched, /name: "MiniMax-M2\.7"/);
});

test('Qoder MiniMax-M4 patch is idempotent and line-ending agnostic', () => {
  const once = applyQoderMiniMaxM4Patch(FIXTURE);
  assert.equal(applyQoderMiniMaxM4Patch(once), once);
  const crlf = applyQoderMiniMaxM4Patch(FIXTURE.replaceAll('\n', '\r\n'));
  assert.equal(qoderMiniMaxM4Patched(crlf), true);
  assert.ok(crlf.includes('\r\n'));
});

test('Qoder MiniMax-M4 patch completes partial bundles and fails closed on missing anchors', () => {
  const onlyGlobal = FIXTURE.replace(
    '  { id: "mmodel", name: "MiniMax-M3"',
    '  { id: "mmodel_latest", name: "MiniMax-M4" },\n  { id: "mmodel", name: "MiniMax-M3"',
  );
  assert.equal(qoderMiniMaxM4Patched(onlyGlobal), false);
  const completed = applyQoderMiniMaxM4Patch(onlyGlobal);
  assert.equal(qoderMiniMaxM4Patched(completed), true);
  assert.equal((completed.match(/"mmodel_latest"/g) ?? []).length, 2);

  assert.throws(() => applyQoderMiniMaxM4Patch('var QODER = {};'), /QODER_FALLBACK_MODELS start marker not found/);
  assert.throws(
    () => applyQoderMiniMaxM4Patch(FIXTURE.replace('name: "MiniMax-M2.7"', 'name: "Other"')),
    /QODER_CN_FALLBACK_MODELS anchor matched 0 time/,
  );
});

test('vendored business bundle exposes MiniMax-M4 (mmodel_latest) for both qoder and qodercn with full capabilities', async t => {
  const businessFile = new URL('../vendor/ofm/packages/standalone/channels/business.mjs', import.meta.url);
  const source = await fs.readFile(businessFile, 'utf8');
  assert.equal(qoderMiniMaxM4Patched(source), true);

  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ofm-qoder-m4-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dataDir, 'channel-pack'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'channel-pack', 'state.json'), JSON.stringify({
    accounts: [
      { id: 'qoder-fixture', provider: 'qoder', nickname: 'Qoder Global', enabled: true, refreshable: false,
        createdAt: Date.now(), expiresAt: Date.now() + 86400000, credentialRef: 'QODER_ACCESS_TOKEN' },
      { id: 'qodercn-fixture', provider: 'qodercn', nickname: 'Qoder CN', enabled: true, refreshable: false,
        createdAt: Date.now(), expiresAt: Date.now() + 86400000, credentialRef: 'QODERCN_ACCESS_TOKEN' },
    ],
    disabledModels: {},
  }));
  const { createCredentials } = await import('../vendor/ofm/packages/standalone/channels/credentials.mjs');
  const { apply, collectGatewayModels, collectGatewayEffortViews, toOpenAiModels } = await import(pathToFileURL(path.resolve(businessFile.pathname.replace(/^\/([A-Za-z]:)/, '$1'))).href);

  const credentials = createCredentials(dataDir);
  t.after(() => credentials.dispose());
  await credentials.set('QODER_ACCESS_TOKEN', JSON.stringify({ security_oauth_token: 'fixture-qoder', access_token: 'fixture-qoder', machine_id: 'fixture-machine' }));
  await credentials.set('QODERCN_ACCESS_TOKEN', JSON.stringify({ security_oauth_token: 'fixture-qodercn', access_token: 'fixture-qodercn', machine_id: 'fixture-machine' }));

  const adapters = new Map();
  const cleanups = [];
  const ctx = {
    platform: { channelHome: dataDir },
    credentials,
    logger: { info() {}, warn() {}, error() {} },
    attachments: {},
    connection: { fetch: { register() {} } },
    get(name) { return this[name]; },
    provide(name, value) { this[name] = value; },
    effect(body) { const fn = body(); if (typeof fn === 'function') cleanups.push(fn); return fn; },
    inject() {},
    emit() {},
    llm: {
      registerAdapter(providers, adapter) { for (const p of providers) adapters.set(p, adapter); },
      listProviders() { return [...adapters.keys()].map(id => ({ id })); },
      async listModels(provider) { return await adapters.get(provider)?.listModels(provider) ?? []; },
      async resolveModel(provider, model, signal) { return adapters.get(provider).resolveModel(provider, model, signal); },
      async resolveModelInfo(provider, model, signal) { return this.resolveModel(provider, model, signal); },
    },
  };
  apply(ctx, { disableOpencode: true });
  t.after(async () => { for (const fn of cleanups.reverse()) await fn(); });

  for (const provider of ['qoder', 'qodercn']) {
    const models = await ctx.llm.listModels(provider);
    const m4 = models.find(row => row.id === 'mmodel_latest');
    assert.ok(m4, `${provider} should list mmodel_latest`);
    assert.ok(m4.name.startsWith('MiniMax-M4 · '), `unexpected name: ${m4.name}`);
    assert.deepEqual(m4.inputModalities, ['text', 'image']);

    const info = await ctx.llm.resolveModel(provider, 'mmodel_latest');
    assert.equal(info.context?.contextWindow, 1000000);
    assert.deepEqual(info.inputModalities, ['text', 'image']);
    assert.deepEqual(info.reasoning?.efforts.map(e => e.id), ['low', 'medium', 'high', 'xhigh', 'max']);
    assert.equal(info.reasoning?.defaultEffort, 'xhigh');
  }

  // Verify gateway OpenAI projection and Magpie managedModel mapping.
  const groups = await collectGatewayModels(ctx.llm);
  const views = await collectGatewayEffortViews(ctx.llm, groups);
  const openAiRows = toOpenAiModels(groups, views);
  for (const id of ['qoder/mmodel_latest', 'qodercn/mmodel_latest']) {
    const row = openAiRows.find(entry => entry.id === id);
    assert.ok(row, `${id} should appear in gateway rows`);
    const mapped = managedModel({
      id: row.id,
      name: row.name,
      vision: row.input?.includes('image'),
      context_window: 1000000,
      input: row.input,
      reasoning: true,
      reasoning_efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    }, 'http://127.0.0.1:18900/v1');
    assert.equal(mapped.limit.context, 1000000);
    assert.equal(mapped.capabilities.input.image, true);
    assert.equal(mapped.capabilities.reasoning, true);
    assert.deepEqual(Object.keys(mapped.variants), ['low', 'medium', 'high', 'xhigh', 'max']);
  }
});
