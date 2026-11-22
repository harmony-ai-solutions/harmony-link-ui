/**
 * Phase 6-2 — vendored avatar-stage sanity.
 *
 * The desktop consumes the shared package's BUILT dist through a `file:`
 * dependency. These assertions catch the two ways a sync can silently go wrong:
 * a dist that predates the rive adapter, and a host that forgot to install the
 * (now real) Rive peer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const vendorRoot = fileURLToPath(new URL('../../vendor/@soulbitsai/avatar-stage/', import.meta.url));
const frontendRoot = fileURLToPath(new URL('../../', import.meta.url));

function readJson(path) {
    return JSON.parse(readFileSync(path, 'utf8'));
}

test('the vendored package records the source SHA it was synced from', () => {
    const synced = readJson(`${vendorRoot}SYNCED-FROM.json`);
    assert.equal(synced.name, '@soulbitsai/avatar-stage');
    assert.match(synced.gitSha, /^[0-9a-f]{40}$/);
    assert.equal(typeof synced.date, 'string');
});

test('the vendored dist exposes the rive adapter entry point', () => {
    const pkg = readJson(`${vendorRoot}package.json`);
    assert.ok(pkg.exports['./adapters/rive'], 'package exports ./adapters/rive');
    assert.ok(pkg.exports['./adapters/sheet'], 'sheet stays exported');
    assert.ok(
        (pkg.sideEffects ?? []).some((entry) => entry.includes('adapters/rive')),
        'the rive entry stays a side-effect module (registration)',
    );

    const entry = `${vendorRoot}dist/adapters/rive/index.js`;
    assert.equal(statSync(entry).isFile(), true);
    const source = readFileSync(entry, 'utf8');
    assert.match(source, /registerAdapter/, 'the entry registers the variant');
    assert.match(source, /import\('@rive-app\/canvas-advanced'\)/, 'the peer runtime stays a lazy dynamic import');
});

test('the shared AppearanceManifest types assets as a list (the 6-2 cast removal)', () => {
    const dist = readdirSync(`${vendorRoot}dist`);
    const adapterTypes = dist.filter((name) => /^adapter-.*\.d\.ts$/.test(name));
    assert.ok(adapterTypes.length > 0, 'an adapter declaration file exists');
    const combined = adapterTypes
        .map((name) => readFileSync(`${vendorRoot}dist/${name}`, 'utf8'))
        .join('\n');
    assert.match(combined, /assets\?: AppearanceAsset\[\]/);
});

test('@rive-app/canvas-advanced is a real frontend dependency (desktop renders Rive)', () => {
    const pkg = readJson(`${frontendRoot}package.json`);
    assert.match(pkg.dependencies['@rive-app/canvas-advanced'] ?? '', /^\^2\.5\d\./);
});
