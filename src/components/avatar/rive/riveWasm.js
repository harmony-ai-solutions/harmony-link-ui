/**
 * Rive WASM serving for the desktop (Vite) host — avatar feature phase 6-2.
 *
 * The shared `rive` adapter reaches its runtime through a lazy
 * `import('@rive-app/canvas-advanced')`; the runtime then asks for a file named
 * `canvas_advanced.wasm`. That name is NOT a path (HOSTING.md §1): the host must
 * answer with the URL of the package's `rive.wasm`, so the adapter is handed a
 * `locateFile` callback.
 *
 * Vite's `?url` import is the desktop answer (HOSTING.md §2): it copies
 * `node_modules/@rive-app/canvas-advanced/rive.wasm` into the build output with
 * a content hash, so dev serves it from the module graph and `vite build` emits
 * it as an asset next to the bundle. Nothing is fetched from a CDN.
 *
 * This module must only be loaded in a Vite context. It is imported lazily by
 * `avatarStageController.js` for `variant: "rive"` only, so `node --test` (which
 * has no Vite asset pipeline) never evaluates it, and hosts that never render
 * Rive never download the runtime or the wasm.
 *
 * CSP note (documented in `docs/avatar-rive-hosting.md`): WebAssembly
 * compilation needs `script-src 'wasm-unsafe-eval'` (older WebKit:
 * `'unsafe-eval'`). The Wails desktop webview ships no CSP meta today, so this
 * is a note for whenever one is added — no extra network origin is required.
 */

import riveWasmUrl from '@rive-app/canvas-advanced/rive.wasm?url';

/** The hashed, build-emitted URL of `rive.wasm`. */
export const RIVE_WASM_URL = riveWasmUrl;

/**
 * The `adapterOptions` bag the rive adapter expects.
 *
 * `locateFile` ignores the runtime's requested name on purpose: only one wasm
 * exists in this bundle, and the package's SIMD build is the one we ship.
 *
 * @returns {{locateFile: (file: string) => string}}
 */
export function riveAdapterOptions() {
    return {
        // eslint-disable-next-line no-unused-vars -- signature is the runtime's
        locateFile: (file) => RIVE_WASM_URL,
    };
}

export default riveAdapterOptions;
