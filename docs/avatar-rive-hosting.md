# Hosting the Rive adapter on the desktop

Phase 6-2 wires the shared `rive` stage adapter
(`@soulbitsai/avatar-stage/adapters/rive`, vendored) into the desktop frontend.
The canonical hosting notes live beside the adapter source
(`avatar-stage/src/adapters/rive/HOSTING.md`); this file records exactly what
the desktop does and what to check when it stops working.

## Dependency

`@rive-app/canvas-advanced@^2.54.0` is a **real dependency** of
`frontend/package.json` (the desktop renders Rive). The adapter package declares
it as an optional peer; installing it here satisfies that peer.

The runtime is reached only through the adapter's lazy
`import("@rive-app/canvas-advanced")` inside `mount()` and stays out of the
stage entry bundle. `vite.config.js` excludes it from dependency pre-bundling so
its `import.meta.url`-relative default `locateFile` is never rewritten — our
`locateFile` is the only answer.

## WASM serving

`src/components/avatar/rive/riveWasm.js`:

```js
import riveWasmUrl from "@rive-app/canvas-advanced/rive.wasm?url";
export function riveAdapterOptions() {
    return { locateFile: () => riveWasmUrl };
}
```

- **Dev (`vite dev`)**: the `?url` import resolves through Vite's asset pipeline;
  the file is served from `/node_modules/.vite/...` or `/@fs/...` and the browser
  compiles it in place.
- **Prod (`vite build`)**: Vite copies `rive.wasm` into `dist/assets/` with a
  content hash (≈2.3 MB) and the module keeps the emitted URL; the dynamic rive
  runtime becomes a lazy chunk. Verify with:

  ```powershell
  & "C:\Program Files\nodejs\npm.cmd" run build
  Get-ChildItem dist/assets -Filter *.wasm
  ```

- The URL module is loaded lazily (`await import("./rive/riveWasm.js")`) only
  when an appearance has `variant: "rive"`, so sheet/VRM-only sessions never
  download the runtime or the wasm, and `node --test` never evaluates a Vite-only
  import.
- The adapter is registered by a side-effect import of
  `@soulbitsai/avatar-stage/adapters/rive` in `avatarStageController.js` next to
  the existing sheet registration.

## `.riv` bytes are authenticated

The `.riv` file is fetched from the engine's id-addressed asset route
(`/api/avatar/assets/:id`), which sits behind the admin-key middleware. The
adapter's default `fetchBytes` is the bare `globalThis.fetch` and cannot send
that header, so the host injects `stageFetchBytesWithAuth`
(`services/management/avatarService.js`) through `adapterOptions.fetchBytes`
(`AvatarStageHost`). Without it a rive mount fails with `bytes_fetch_failed` and
the stage shows its poster/fallback.

If the browser lacks WebAssembly SIMD, serve `rive_fallback.wasm` instead: copy
it over the same emitted asset name (or point `locateFile` at a URL for it).
Both files ship in the package.

## CSP

WebAssembly compilation requires

```
script-src 'wasm-unsafe-eval'
```

(older WebKit builds: `'unsafe-eval'`). The Wails desktop webview does not set a
Content-Security-Policy today, so nothing needs changing; if a CSP is introduced
later it must include this directive, or the Rive stage fails with a compile
error while every other avatar variant keeps working. No network origin beyond
the engine's asset route (`/api/avatar/assets/:id`) is needed.

## Manual checks (owner review)

- Import a `.riv` rig, bind it, and confirm expressions/visemes drive the state
  machine (transition feel is authored in Rive — the adapter reports
  `budget: "state-machine"` and imposes no crossfade).
- Repeat once under `vite dev` and once from a production `vite build`, watching
  the network panel for exactly one `rive.wasm` request.
