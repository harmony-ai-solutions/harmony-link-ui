/**
 * Phase 4-2 — service wiring.
 *
 * The vendored client owns serialization; this module owns the ORIGIN and the
 * auth header. These tests pin both, plus the 422 → typed-code path the UI
 * depends on.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createAvatarProfileClient,
    expressionNamespaceOf,
    saveExpressionSet,
} from './avatarProfileService.js';

const jsonResponse = (status, body) => ({
    status,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(body),
    arrayBuffer: async () => new ArrayBuffer(0),
});

function recordingFetch(handler) {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        return handler(String(url), init);
    };
    return { fetchImpl, calls };
}

test('the client resolves /api paths against the injected origin and adds the API key', async () => {
    const { fetchImpl, calls } = recordingFetch(() => jsonResponse(200, { items: [] }));
    const client = createAvatarProfileClient({ baseUrl: 'http://engine.test:28081', fetchImpl });

    const items = await client.listLibrary();
    assert.deepEqual(items, []);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://engine.test:28081/api/avatar/library');
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(typeof calls[0].init.headers['X-Admin-API-Key'], 'string');
    assert.ok(calls[0].init.headers['X-Admin-API-Key'].length > 0);
});

test('library rows are unwrapped to camelCase at the boundary', async () => {
    const { fetchImpl } = recordingFetch(() => jsonResponse(200, {
        items: [{
            id: 'lib-1',
            name: 'Auri',
            variant: 'sheet',
            manifest_json: '{"a":1}',
            provenance_json: '{"source":"marketplace"}',
            poster_asset_id: null,
            thumb_asset_id: 'thumb-1',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
            deleted_at: null,
        }],
    }));
    const client = createAvatarProfileClient({ baseUrl: 'http://engine.test', fetchImpl });
    const [item] = await client.listLibrary();
    assert.equal(item.thumbAssetId, 'thumb-1');
    assert.deepEqual(item.provenance, { source: 'marketplace' });
    assert.deepEqual(item.manifest, { a: 1 });
});

test('a 422 import surfaces the engine code and the per-file results', async () => {
    const { fetchImpl } = recordingFetch(() => jsonResponse(422, {
        code: 'too_long',
        error: 'clip is 12s (max 10s)',
        results: [{
            asset: null,
            filename: 'a.mp4',
            usable: false,
            reasons: ['too_long'],
            warnings: [],
            flags: {},
        }],
        poster_asset_id: null,
        thumb_asset_id: null,
    }));
    const client = createAvatarProfileClient({ baseUrl: 'http://engine.test', fetchImpl });

    await assert.rejects(
        () => client.importLibraryAssets('lib-1', {
            files: [{ field: 'file1', filename: 'a.mp4', data: new Uint8Array([1, 2, 3]) }],
            fields: { kind_file1: 'clip' },
        }),
        (error) => {
            assert.equal(error.code, 'too_long');
            assert.equal(error.reason, 'clip is 12s (max 10s)');
            assert.equal(error.fields.results[0].filename, 'a.mp4');
            assert.deepEqual(error.fields.results[0].reasons, ['too_long']);
            return true;
        },
    );
});

test('a plain HTTP failure maps to its class code when the engine sends none', async () => {
    const { fetchImpl } = recordingFetch(() => jsonResponse(503, { error: 'database unavailable' }));
    const client = createAvatarProfileClient({ baseUrl: 'http://engine.test', fetchImpl });
    await assert.rejects(
        () => client.listLibrary(),
        (error) => error.code === 'unavailable',
    );
});

test('expressionNamespaceOf reads the authored document out of extensions', () => {
    const doc = { version: 1, entries: [] };
    assert.deepEqual(
        expressionNamespaceOf(JSON.stringify({ 'character.expressions': doc, other: 1 })),
        doc,
    );
    assert.deepEqual(
        expressionNamespaceOf({ 'character.expressions': doc }),
        doc,
    );
    assert.equal(expressionNamespaceOf('not json'), null);
    assert.equal(expressionNamespaceOf(''), null);
    assert.equal(expressionNamespaceOf({ other: 1 }), null);
    assert.equal(expressionNamespaceOf(null), null);
});

test('saveExpressionSet replaces ONLY the expression namespace on the full profile payload', async () => {
    const storedProfile = {
        id: 'profile-1',
        name: 'Auri',
        description: 'a character',
        extensions: JSON.stringify({ other: { keep: true }, 'character.expressions': { version: 1, entries: [] } }),
    };
    const captured = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
        const method = init.method ?? 'GET';
        if (method === 'PUT') {
            captured.push(JSON.parse(init.body));
            return {
                ok: true,
                status: 200,
                json: async () => JSON.parse(init.body),
                headers: { get: () => 'application/json' },
            };
        }
        return {
            ok: true,
            status: 200,
            json: async () => storedProfile,
            headers: { get: () => 'application/json' },
        };
    };

    try {
        const doc = { version: 1, entries: [], idleRules: [] };
        const extensionDoc = { version: 1, entries: [] };
        await saveExpressionSet('profile-1', doc, JSON.stringify(extensionDoc));

        assert.equal(captured.length, 1, 'one full-profile PUT');
        const sent = JSON.parse(captured[0].extensions);
        assert.deepEqual(sent.other, { keep: true }, 'other namespaces round-trip untouched');
        assert.deepEqual(sent['character.expressions'], extensionDoc);
        assert.equal(captured[0].name, 'Auri', 'the current profile is sent back, never a partial body');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('saving a null document removes the namespace and keeps the rest of extensions', async () => {
    const originalFetch = globalThis.fetch;
    const captured = [];
    globalThis.fetch = async (url, init = {}) => {
        if ((init.method ?? 'GET') === 'PUT') {
            captured.push(JSON.parse(init.body));
            return { ok: true, status: 200, json: async () => ({}), headers: { get: () => 'application/json' } };
        }
        return {
            ok: true,
            status: 200,
            json: async () => ({
                id: 'profile-1',
                name: 'Auri',
                extensions: JSON.stringify({ other: 1, 'character.expressions': { version: 1, entries: [] } }),
            }),
            headers: { get: () => 'application/json' },
        };
    };
    try {
        await saveExpressionSet('profile-1', null, 'null');
        const sent = JSON.parse(captured[0].extensions);
        assert.deepEqual(sent, { other: 1 });
    } finally {
        globalThis.fetch = originalFetch;
    }
});
