/**
 * Device pixel ratio for the desktop host (avatar phase 3-2 §5 / 3-3).
 *
 * The shared rive adapter sizes its canvas backing store from
 * `adapterOptions.devicePixelRatio` (adapter.ts:324, :950-968) but defaults to
 * `1` when the host says nothing. The desktop host used to say nothing, so the
 * rig rendered into a 1× buffer and looked soft on a HiDPI display. This pure
 * helper is the host's answer and is node-testable without the Vite-only
 * `riveWasm.js` module (which imports `rive.wasm?url`).
 *
 * @param {Window|{devicePixelRatio?: unknown}|undefined} [win] - injectable
 *   window (tests); the real `window` in the app.
 * @returns {number} a finite ratio > 0, else `1`.
 */
export function hostDevicePixelRatio(win) {
    const source = win ?? (typeof window === 'undefined' ? null : window);
    const ratio = source ? source.devicePixelRatio : undefined;
    return typeof ratio === 'number' && Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

export default hostDevicePixelRatio;
