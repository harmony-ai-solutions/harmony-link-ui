/**
 * Desktop stage transport: engine-origin resolution for root-relative asset URLs.
 *
 * The engine's resolved manifest reports `assets[].url` as
 * `/api/avatar/assets/<id>` (and `/poster`, `/thumb` beside it). The desktop UI
 * is served from the Wails/Vite origin, so an un-resolved fetch reaches the app
 * shell and the Rive runtime reports `Bad header` (observed on the 6-2 plumbing
 * rig mount, 3-3 §1). These tests pin the host-side resolution; the adapter's
 * own fetch is only as good as the URL it is handed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    absoluteEngineUrl,
    avatarManifestUrl,
    stageFetchBytesWithAuth,
    stageFetchWithAuth,
} from './avatarService.js';
import { getManagementApiUrl } from './baseService.js';

const ORIGIN = getManagementApiUrl();

/** Replace `globalThis.fetch` for one test; returns the captured calls. */
function stubFetch(responder = () => ({ ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) })) {
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        calls.push({ url, init });
        return responder(url, init);
    };
    return { calls, restore: () => { globalThis.fetch = original; } };
}

test('absoluteEngineUrl resolves engine-root paths against the management origin', () => {
    const asset = '/api/avatar/assets/01a2756c-a524-7104-80e1-a57d439020b4';
    assert.equal(absoluteEngineUrl(asset), `${ORIGIN}${asset}`);
    assert.equal(absoluteEngineUrl(`${asset}/poster`), `${ORIGIN}${asset}/poster`);
    // A relative path without a leading slash is still rooted at the origin.
    assert.equal(absoluteEngineUrl('api/x'), `${ORIGIN}/api/x`);
});

test('absoluteEngineUrl leaves absolute and data URLs untouched', () => {
    assert.equal(absoluteEngineUrl('https://cdn.example/rig.riv'), 'https://cdn.example/rig.riv');
    assert.equal(absoluteEngineUrl('blob:abc'), 'blob:abc');
    assert.equal(absoluteEngineUrl('data:image/webp;base64,AAAA'), 'data:image/webp;base64,AAAA');
    assert.equal(absoluteEngineUrl(''), '');
    assert.equal(absoluteEngineUrl(null), '');
    assert.equal(absoluteEngineUrl(undefined), '');
});

test('stageFetchBytesWithAuth requests the .riv from the engine origin', async () => {
    const stub = stubFetch();
    try {
        const response = await stageFetchBytesWithAuth('/api/avatar/assets/asset-1');
        assert.equal(stub.calls.length, 1);
        assert.equal(stub.calls[0].url, `${ORIGIN}/api/avatar/assets/asset-1`);
        assert.equal(typeof response.arrayBuffer, 'function');
        assert.equal(response.ok, true);
    } finally {
        stub.restore();
    }
});

test('stageFetchWithAuth requests JSON from the engine origin and keeps auth', async () => {
    const stub = stubFetch();
    try {
        await stageFetchWithAuth('/api/avatar/assets/asset-2?x=1');
        assert.equal(stub.calls[0].url, `${ORIGIN}/api/avatar/assets/asset-2?x=1`);
        assert.ok(stub.calls[0].init, 'the host still attaches its auth headers');
        assert.ok(
            String(stub.calls[0].init.headers['X-Admin-API-Key'] ?? '').length > 0,
            'the admin key header is present (value never asserted)',
        );
    } finally {
        stub.restore();
    }
});

test('the manifest URL builder is already absolute (no double-prefix)', () => {
    const url = avatarManifestUrl('lib-1');
    assert.ok(url.startsWith(ORIGIN), url);
    assert.equal(absoluteEngineUrl(url), url);
});
