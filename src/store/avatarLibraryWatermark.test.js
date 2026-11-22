/**
 * Phase 6-2 — watermark provenance + rive manifest write path.
 *
 * The library LIST route does not send assets, so `provenance.watermarked` is
 * the durable signal every card/picker badge reads. These tests pin that the
 * override is persisted, that the engine's own asset flag is reconciled into
 * provenance, and that manifest saves go through the existing library update
 * route (`PUT /api/avatar/library/:id` via `updateLibraryItem`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAvatarLibraryStore } from './avatarLibraryStore.js';

const libraryRow = (id = 'lib-1', provenance = { source: 'import' }) => ({
    id,
    name: 'Rive rig',
    variant: 'rive',
    manifest: { artboard: 'Character' },
    provenance,
    thumbAssetId: null,
    posterAssetId: null,
    deletedAt: null,
});

function makeService(overrides = {}) {
    const calls = { created: [], updates: [], manifests: [] };
    const service = {
        listLibrary: async () => [libraryRow()],
        createLibraryItem: async (input) => {
            calls.created.push(input);
            return libraryRow('lib-new', input.provenance);
        },
        importLibraryAssets: async () => ({ results: [], posterAssetId: null, thumbAssetId: null, warnings: [] }),
        deleteLibraryItem: async () => ({ status: 'deleted', id: 'lib-1' }),
        getLibraryManifest: async (id) => {
            calls.manifests.push(id);
            return { libraryItemId: id, assets: [] };
        },
        updateLibraryItem: async (id, input) => {
            calls.updates.push({ id, input });
            return libraryRow(id, input.provenance ?? { source: 'import' });
        },
        ...overrides,
    };
    return { service, calls };
}

test('an explicit override persists provenance.watermarked on create', async () => {
    const { service, calls } = makeService();
    const store = createAvatarLibraryStore(service);
    const outcome = await store.getState().importFiles({
        name: 'Rive rig',
        variant: 'rive',
        files: [{ file: { name: 'hero.riv' }, kind: 'rive' }],
        watermarked: true,
    });
    assert.equal(outcome.ok, true);
    assert.deepEqual(calls.created[0].provenance, { source: 'import', watermarked: true });
});

test('a normal import does not invent a watermark flag', async () => {
    const { service, calls } = makeService();
    const store = createAvatarLibraryStore(service);
    await store.getState().importFiles({
        name: 'Rive rig',
        variant: 'rive',
        files: [{ file: { name: 'hero.riv' }, kind: 'rive' }],
    });
    assert.deepEqual(calls.created[0].provenance, { source: 'import' });
    assert.equal(calls.updates.length, 0, 'a clean manifest is never rewritten');
});

test('the engine asset flag is reconciled into provenance after an import', async () => {
    const { service, calls } = makeService({
        getLibraryManifest: async (id) => ({
            libraryItemId: id,
            assets: [{ id: 'riv-1', kind: 'riv', flags: { watermarked: true } }],
        }),
    });
    const store = createAvatarLibraryStore(service);
    const outcome = await store.getState().importFiles({
        name: 'Rive rig',
        variant: 'rive',
        files: [{ file: { name: 'hero.riv' }, kind: 'rive' }],
    });
    assert.equal(outcome.ok, true, 'reconciliation never changes the import outcome');
    assert.equal(calls.updates.length, 1);
    assert.deepEqual(calls.updates[0].input, {
        provenance: { source: 'import', watermarked: true },
    });
});

test('a failed reconcile is swallowed and the import still succeeds', async () => {
    const { service } = makeService({
        getLibraryManifest: async () => { throw new Error('manifest route down'); },
    });
    const store = createAvatarLibraryStore(service);
    const outcome = await store.getState().importFiles({
        name: 'Rive rig',
        variant: 'rive',
        files: [{ file: { name: 'hero.riv' }, kind: 'rive' }],
    });
    assert.equal(outcome.ok, true);
    assert.equal(store.getState().importState.status, 'done');
});

test('reconcileWatermarkProvenance never downgrades an existing flag', async () => {
    const { service, calls } = makeService();
    const store = createAvatarLibraryStore(service);
    const changed = await store.getState().reconcileWatermarkProvenance(
        'lib-1',
        { source: 'import', watermarked: true },
    );
    assert.equal(changed, false);
    assert.equal(calls.manifests.length, 0);
    assert.equal(calls.updates.length, 0);
});

test('saveManifest writes through the library update route and refreshes the cache', async () => {
    const { service, calls } = makeService();
    const store = createAvatarLibraryStore(service);
    const manifest = { artboard: 'Character', stateMachine: 'Main', mappings: { joy: { input: 'expr_joy' } } };
    const outcome = await store.getState().saveManifest('lib-1', manifest);
    assert.equal(outcome.ok, true);
    assert.deepEqual(calls.updates[0], { id: 'lib-1', input: { manifest } });
    assert.deepEqual(store.getState().manifestById['lib-1'].libraryItemId, 'lib-1');

    assert.equal((await store.getState().saveManifest('', manifest)).ok, false);
    assert.equal((await store.getState().saveManifest('lib-1', null)).ok, false);
});

test('a manifest save failure is reported, not thrown', async () => {
    const { service } = makeService({
        updateLibraryItem: async () => { throw new Error('manifest_json invalid'); },
    });
    const store = createAvatarLibraryStore(service);
    const outcome = await store.getState().saveManifest('lib-1', { artboard: 'X' });
    assert.equal(outcome.ok, false);
    assert.match(outcome.error, /manifest_json/);
});

test('a watermarked bundle install also mirrors the flag into provenance', async () => {
    const { service, calls } = makeService({
        installLibraryBundle: async () => ({
            alreadyInstalled: false,
            bundleSha256: 'sha',
            assetsImported: 1,
            assetsReused: 0,
            warnings: ['watermark_detected'],
            item: libraryRow('lib-bundle'),
        }),
        getLibraryManifest: async (id) => ({
            libraryItemId: id,
            assets: [{ id: 'riv-1', flags: { watermarked: true } }],
        }),
    });
    const store = createAvatarLibraryStore(service);
    const outcome = await store.getState().installBundle({ name: 'rig.sba' });
    assert.equal(outcome.ok, true);
    assert.equal(calls.updates.length, 1);
    assert.equal(calls.updates[0].input.provenance.watermarked, true);
});
