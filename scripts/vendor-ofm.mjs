// Copy a pinned upstream runtime without changing its authentication or business logic.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { removeEmbeddedOAuthDefaults, externalizeEacCredentials, removeSubscriptionOAuthDefaults } from './ofm-google-config-patch.mjs';
import { patchChannelSource } from './ofm-channel-source-patch.mjs';
import { patchEacDiagnostics, patchEacSetupUi, patchEacLegacyLogin } from './ofm-eac-setup-patch.mjs';
import { applyQoderMiniMaxM4Patch } from '../src/qoder-minimax-m4-patch.mjs';
import { patchFreeLaneCatalog, patchFreeLaneRuntime } from './ofm-free-price-patch.mjs';
import { patchPortPersistence, patchManagedSummary, patchChannelTestDispatch, patchChannelTestLookup,
  patchDisabledMiddlewareStatus, patchWorkbenchStatusUi } from './ofm-managed-host-patch.mjs';

const pin = '5dbc301dfbb0fbee3606f14e5aa5532dceafa6c7';
const root = path.resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('Usage: node scripts/vendor-ofm.mjs /path/to/upstream');
if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() !== pin) throw new Error(`Expected upstream ${pin}`);
const snapshot = fileURLToPath(new URL('../vendor/ofm/', import.meta.url));
if (fs.existsSync(snapshot) && process.argv[3] !== '--replace') throw new Error('Snapshot already exists; review changes before using --replace');
const dest = fs.mkdtempSync(path.join(path.dirname(snapshot), '.ofm-stage-'));
process.on('exit', () => fs.rmSync(dest, { recursive: true, force: true }));
const files = new Set(['LICENSE', 'package.json', 'packages/standalone/package.json', 'packages/standalone/README.md',
  'scripts/standalone-third-party.txt', 'vendor/channel-pack/LICENSE', 'vendor/channel-pack/NOTICE.md',
  'vendor/channel-pack/qoder-auth-wasm.wasm']);
for (const dir of ['src', 'packages/standalone/channels', 'packages/standalone/web', 'packages/plugin-sdk/src', 'packages/plugin-sdk/generated']) {
  const walk = base => {
    for (const entry of fs.readdirSync(path.join(root, base), { withFileTypes: true })) {
      const name = `${base}/${entry.name}`;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile() && !name.includes('.test.') && !name.includes('/test/') && !name.includes('/tests/')) files.add(name);
    }
  };
  walk(dir);
}
for (const entry of fs.readdirSync(path.join(root, 'packages/standalone'), { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.mjs') && !entry.name.includes('.test.')) {
    files.add(`packages/standalone/${entry.name}`);
  }
}
const manifest = [];
for (const name of [...files].sort()) {
  const source = path.join(root, name);
  if (!fs.lstatSync(source).isFile()) throw new Error(`Not a regular file: ${name}`);
  const bytes = fs.readFileSync(source);
  const target = path.join(dest, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  manifest.push({ path: name, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
}
const adaptation = removeEmbeddedOAuthDefaults(dest);
const eacAdaptations = externalizeEacCredentials(dest);
const subscriptionAdaptation = removeSubscriptionOAuthDefaults(dest);
const adaptations = [adaptation, ...eacAdaptations, subscriptionAdaptation];
const digest = content => crypto.createHash('sha256').update(content).digest('hex');
const eacUiFiles = manifest.filter(row =>
  /^packages\/standalone\/web\/(?:channels|_ofm-shared-client)-[^/]+\.js$/.test(row.path) &&
  fs.readFileSync(path.join(dest, row.path), 'utf8').includes('a("eac.noLane")'),
);
if (!eacUiFiles.length) throw new Error('Upstream EAC UI bundle missing');
for (const [file, patch, reason] of [
  ['packages/standalone/eac.mjs', patchEacDiagnostics, 'Expose safe EAC installation diagnostics.'],
  ['src/eac-login.js', patchEacLegacyLogin, 'Restore 0.9.9 plain-link EAC login handshake compatible with gateways without S256 login binding.'],
  ['packages/standalone/channels/business.mjs', source => applyQoderMiniMaxM4Patch(source),
    'Add MiniMax-M4 (mmodel_latest) to Qoder Global and Qoder China fallback catalogs.'],
  ...eacUiFiles.map(row => [row.path, patchEacSetupUi, 'Display safe EAC installation and binding diagnostics.']),
  ...eacUiFiles.filter(row => row.path.includes('/_ofm-shared-client-')).map(row =>
    [row.path, patchWorkbenchStatusUi, 'Display a localized state when the optional standalone workbench is not installed.']),
  ...['packages/standalone/service.mjs', 'packages/standalone/channels/runtime.mjs', 'packages/standalone/channels/worker.mjs']
    .map(file => [file, source => patchChannelSource(file, source), 'Select verified unchanged upstream channel business in the Worker.']),
  ['packages/standalone/service.mjs', patchPortPersistence, 'Do not persist a transient fallback port as the configured standalonePort.'],
  ['packages/standalone/management.mjs', patchManagedSummary, 'Expose managedModels in the management summary so a second Magpie host publishes identical capability rows.'],
  ['packages/standalone/management.mjs', patchDisabledMiddlewareStatus, 'Report disabled native middleware as a status while preserving management authentication.'],
  ['packages/standalone/service.mjs', patchChannelTestDispatch, 'Route text tests for public channel IDs through the account channel bridge.'],
  ['src/core/runtime.js', patchChannelTestLookup, 'Resolve account channel tests by public ID and store results under the ID shown in the console.'],
  ['src/catalog.js', patchFreeLaneCatalog, 'Admit free-lane rows on the gateway zero-price record instead of the id suffix; keep charged ids out until a zero-price refresh readmits them.'],
  ['src/core/runtime.js', patchFreeLaneRuntime, 'Carry the listing prices through refresh and persist the priced-at-zero/priced-above-zero id sets so admission survives a restart.'],
]) {
  const target = path.join(dest, file);
  const updated = patch(fs.readFileSync(target, 'utf8'));
  fs.writeFileSync(target, updated);
  const existing = adaptations.find(row => row.path === file);
  if (existing) { existing.sha256 = digest(updated); existing.reason += ` ${reason}`; }
  else adaptations.push({ path: file, originalSha256: manifest.find(row => row.path === file).sha256, sha256: digest(updated), reason });
}
const omitted = ['src/vault-data.js', 'src/vault-anchor.js'];
fs.writeFileSync(path.join(dest, 'UPSTREAM.json'), JSON.stringify({ repository: 'https://github.com/Ebony-Vinyl/dsh-our-free-model', commit: pin,
  files: manifest.filter(file => !omitted.includes(file.path)), omitted, adaptations }, null, 2) + '\n');
// Keep the separately collected complete UI dependency licenses.
const webLicenses = path.join(snapshot, 'WEB_THIRD_PARTY_LICENSES.txt');
if (fs.existsSync(webLicenses)) fs.copyFileSync(webLicenses, path.join(dest, 'WEB_THIRD_PARTY_LICENSES.txt'));
const backup = `${dest}-previous`;
if (fs.existsSync(snapshot)) fs.renameSync(snapshot, backup);
try { fs.renameSync(dest, snapshot); }
catch (error) {
  if (fs.existsSync(backup)) fs.renameSync(backup, snapshot);
  throw error;
}
fs.rmSync(backup, { recursive: true, force: true });
console.log('Copied runtime without embedded OAuth/EAC defaults; recorded all adaptations');
