/**
 * Host DPR + canvas backing-store helpers for the desktop rive stage (3-2 §5,
 * 3-3 findings). Kept out of `riveWasm.js` because that module imports the
 * Vite-only `rive.wasm?url` asset and must not be evaluated by `node --test`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { hostDevicePixelRatio } from './devicePixelRatio.js';
import { syncCanvasBackingStore } from './canvasBackingStore.js';

// ── hostDevicePixelRatio ─────────────────────────────────────────────────

test('hostDevicePixelRatio uses the window ratio when it is a positive finite number', () => {
    assert.equal(hostDevicePixelRatio({ devicePixelRatio: 2 }), 2);
    assert.equal(hostDevicePixelRatio({ devicePixelRatio: 1.5 }), 1.5);
    assert.equal(hostDevicePixelRatio({ devicePixelRatio: 1.25 }), 1.25);
});

test('hostDevicePixelRatio falls back to 1 for a missing/invalid ratio or window', () => {
    assert.equal(hostDevicePixelRatio({ devicePixelRatio: 0 }), 1);
    assert.equal(hostDevicePixelRatio({ devicePixelRatio: -2 }), 1);
    assert.equal(hostDevicePixelRatio({ devicePixelRatio: Number.NaN }), 1);
    assert.equal(hostDevicePixelRatio({ devicePixelRatio: Number.POSITIVE_INFINITY }), 1);
    assert.equal(hostDevicePixelRatio({ devicePixelRatio: '2' }), 1);
    assert.equal(hostDevicePixelRatio({}), 1);
    assert.equal(hostDevicePixelRatio(null), 1);
});

test('hostDevicePixelRatio reads the ambient window when no argument is passed', () => {
    const original = globalThis.window;
    try {
        globalThis.window = { devicePixelRatio: 1.75 };
        assert.equal(hostDevicePixelRatio(), 1.75);
        delete globalThis.window;
        assert.equal(hostDevicePixelRatio(), 1);
    } finally {
        if (original === undefined) delete globalThis.window;
        else globalThis.window = original;
    }
});

// ── syncCanvasBackingStore ───────────────────────────────────────────────

const canvas = (width = 10, height = 10) => ({ width, height });
const container = (clientWidth, clientHeight) => ({ clientWidth, clientHeight });

test('syncCanvasBackingStore sizes the buffer to container × dpr', () => {
    const c = canvas(419, 422);
    assert.equal(syncCanvasBackingStore(c, container(1384, 905), 1), true);
    assert.deepEqual(c, { width: 1384, height: 905 }, 'fullscreen box, DPR 1');

    const hi = canvas(419, 422);
    assert.equal(syncCanvasBackingStore(hi, container(1384, 905), 2), true);
    assert.deepEqual(hi, { width: 2768, height: 1810 }, 'HiDPI backing store is 2× the CSS box');
});

test('syncCanvasBackingStore is a no-op when already in sync', () => {
    const c = canvas(500, 400);
    assert.equal(syncCanvasBackingStore(c, container(500, 400), 1), false);
    assert.deepEqual(c, { width: 500, height: 400 });
});

test('syncCanvasBackingStore ignores an unsized container and floors fractions', () => {
    const c = canvas(10, 10);
    assert.equal(syncCanvasBackingStore(c, container(0, 400), 1), false);
    assert.equal(syncCanvasBackingStore(c, container(300, 0), 1), false);
    assert.equal(syncCanvasBackingStore(c, container(undefined, undefined), 1), false);
    assert.deepEqual(c, { width: 10, height: 10 });

    const f = canvas(10, 10);
    assert.equal(syncCanvasBackingStore(f, container(333, 201), 1.5), true);
    assert.deepEqual(f, { width: 499, height: 301 }, 'Math.floor(333*1.5)=499, Math.floor(201*1.5)=301');
});

test('syncCanvasBackingStore normalises a bad dpr to 1 and tolerates missing operands', () => {
    const c = canvas(10, 10);
    assert.equal(syncCanvasBackingStore(c, container(100, 50), 0), true);
    assert.deepEqual(c, { width: 100, height: 50 });
    assert.equal(syncCanvasBackingStore(null, container(100, 50), 2), false);
    assert.equal(syncCanvasBackingStore(c, null, 2), false);
});
