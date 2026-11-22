/**
 * Phase 4-2 — Avatar Library store (import error mapping).
 *
 * The service is injected so the flow is exercised without a network: this pins
 * that a typed 422 leaves the created item in state, keeps the engine's per-file
 * reasons, and never turns a rejection into a success.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { AvatarClientError } from '@soulbitsai/avatar-profile-client';
import { createAvatarLibraryStore } from './avatarLibraryStore.js';

const libraryRow = (id = 'lib-1') => ({
    id,
    name: 'Auri',
    variant: 'sheet',
    provenance: { source: 'import' },
    thumbAssetId: null,
    posterAssetId: null,
    deletedAt: null,
});

function makeService(overrides = {}) {
    const calls = { list: 0, created: [], imported: [] };
    const service = {
        listLibrary: async () => {
            calls.list += 1;
            return [libraryRow()];
        },
        createLibraryItem: async (input) => {
            calls.created.push(input);
            return libraryRow('lib-new');
        },
        importLibraryAssets: async (itemId, files) => {
            calls.imported.push({ itemId, count: files.length });
            return { results: [], posterAssetId: null, thumbAssetId: null, warnings: [] };
        },
        deleteLibraryItem: async () => ({ status: 'deleted', id: 'lib-1' }),
        getLibraryManifest: async () => ({ libraryItemId: 'lib-1', assets: [] }),
        installLibraryBundle: async () => ({
            alreadyInstalled: false,
            bundleSha256: 'sha',
            assetsImported: 2,
            assetsReused: 0,
            warnings: [],
            item: libraryRow('lib-bundle'),
        }),
        ...overrides,
    };
    return { service, calls };
}

test('loadLibrary populates the grid', async () => {
    const { service } = makeService();
    const store = createAvatarLibraryStore(service);
    const result = await store.getState().loadLibrary();
    assert.equal(result.ok, true);
    assert.equal(store.getState().items.length, 1);
    assert.equal(store.getState().error, null);
});

test('loadLibrary keeps the previous list when the engine is unreachable', async () => {
    const { service } = makeService({
        listLibrary: async () => { throw new Error('offline'); },
    });
    const store = createAvatarLibraryStore(service);
    store.setState({ items: [libraryRow('kept')] });
    const result = await store.getState().loadLibrary();
    assert.equal(result.ok, false);
    assert.equal(store.getState().error, 'offline');
    assert.deepEqual(store.getState().items.map((item) => item.id), ['kept']);
});

test('importFiles creates the item with authored provenance, then uploads', async () => {
    const { service, calls } = makeService();
    const store = createAvatarLibraryStore(service);
    const outcome = await store.getState().importFiles({
        name: '  Auri  ',
        variant: 'sheet',
        author: 'Studio',
        licence: 'CC-BY-4.0',
        rightsUrl: 'https://example.test/rights',
        files: [{ file: { name: 'a.png' } }],
    });

    assert.equal(outcome.ok, true);
    assert.equal(calls.created[0].name, 'Auri');
    assert.deepEqual(calls.created[0].provenance, {
        source: 'import',
        author: 'Studio',
        licence: 'CC-BY-4.0',
        rights_url: 'https://example.test/rights',
    });
    assert.equal(calls.imported[0].itemId, 'lib-new');
    assert.equal(store.getState().importState.status, 'done');
});

test('a typed 422 keeps the item and the per-file reasons (nothing is dropped)', async () => {
    const { service, calls } = makeService({
        importLibraryAssets: async () => {
            throw new AvatarClientError({
                code: 'too_long',
                reason: 'clip is 12s (max 10s)',
                status: 422,
                fields: {
                    results: [
                        { filename: 'a.mp4', usable: false, reasons: ['too_long'], warnings: [] },
                    ],
                },
                body: {},
            });
        },
    });
    const store = createAvatarLibraryStore(service);
    const outcome = await store.getState().importFiles({
        name: 'Auri',
        variant: 'sheet',
        files: [{ file: { name: 'a.mp4' } }],
    });

    assert.equal(outcome.ok, false);
    const state = store.getState().importState;
    assert.equal(state.status, 'failed');
    assert.equal(state.itemId, 'lib-new', 'the created item is still addressable');
    assert.equal(state.created, 1);
    assert.equal(state.failure.code, 'too_long');
    assert.equal(state.failure.typed, true);
    assert.equal(state.failure.fileKept, true);
    assert.deepEqual(state.failure.results[0].reasons, ['too_long']);
    assert.equal(calls.list >= 1, true, 'the grid refreshes so the item appears');
});

test('a failed CREATE has no item id and does not claim the file was kept', async () => {
    const { service } = makeService({
        createLibraryItem: async () => { throw new Error('bad name'); },
    });
    const store = createAvatarLibraryStore(service);
    const outcome = await store.getState().importFiles({
        name: 'Auri',
        variant: 'sheet',
        files: [{ file: { name: 'a.png' } }],
    });
    assert.equal(outcome.ok, false);
    const state = store.getState().importState;
    assert.equal(state.itemId, null);
    assert.equal(state.failure.code, 'network_error');
    assert.equal(state.failure.fileKept, false);
});

test('client-side validation refuses an empty import before any request', async () => {
    const { service, calls } = makeService();
    const store = createAvatarLibraryStore(service);
    const outcome = await store.getState().importFiles({ name: '', variant: 'sheet', files: [] });
    assert.equal(outcome.ok, false);
    assert.equal(calls.created.length, 0);
    assert.equal(store.getState().importState.status, 'failed');
    assert.ok(store.getState().importState.error);
});

test('a bundle install reports an idempotent re-install as nothing created', async () => {
    const { service } = makeService({
        installLibraryBundle: async () => ({
            alreadyInstalled: true,
            bundleSha256: 'sha',
            assetsImported: 0,
            assetsReused: 2,
            warnings: [],
            item: libraryRow('lib-existing'),
        }),
    });
    const store = createAvatarLibraryStore(service);
    const outcome = await store.getState().installBundle({ name: 'a.sba' });
    assert.equal(outcome.ok, true);
    assert.equal(store.getState().importState.created, 0);
    assert.equal(store.getState().importState.itemId, 'lib-existing');
});

test('deleteItem removes the row only after the engine confirms', async () => {
    const { service } = makeService();
    const store = createAvatarLibraryStore(service);
    await store.getState().loadLibrary();
    const outcome = await store.getState().deleteItem('lib-1');
    assert.equal(outcome.ok, true);
    assert.deepEqual(store.getState().items, []);

    const failing = createAvatarLibraryStore(makeService({
        deleteLibraryItem: async () => { throw new Error('in use'); },
    }).service);
    await failing.getState().loadLibrary();
    const failed = await failing.getState().deleteItem('lib-1');
    assert.equal(failed.ok, false);
    assert.equal(failing.getState().items.length, 1);
});

test('loadManifest caches the resolved document per item', async () => {
    const { service } = makeService({
        getLibraryManifest: async (id) => ({ libraryItemId: id, assets: [{ id: 'a' }] }),
    });
    const store = createAvatarLibraryStore(service);
    const outcome = await store.getState().loadManifest('lib-9');
    assert.equal(outcome.ok, true);
    assert.equal(store.getState().manifestById['lib-9'].assets.length, 1);
    assert.equal(store.getState().manifestLoadingId, null);
});
