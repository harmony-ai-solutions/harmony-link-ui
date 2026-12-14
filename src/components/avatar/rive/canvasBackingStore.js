/**
 * Canvas backing-store sizing for the desktop stage (avatar phase 3-3).
 *
 * The shared rive adapter sizes its `<canvas>` once, at `mount()`
 * (adapter.ts `resolveCanvas`: `clientWidth × devicePixelRatio`), and there is
 * no resize observation anywhere. The adapter's `canvasFrame()` reads
 * `canvas.width/height` **every frame**, so re-sizing the backing store keeps the
 * artboard aligned — but only if the host does it.
 *
 * Without that, entering `fullscreen` made the CSS box 1384×905 while the
 * bitmap stayed at the side-by-side 419×422: a ~3.3× upscale plus `object-fit`
 * cropping (observed in the 3-3 desktop bring-up). Sizing the buffer to the
 * container (times DPR) on every resize fixes both the blur and the crop, and
 * also gives fullscreen its HiDPI backing store.
 *
 * Pure on purpose: `node --test` passes plain objects.
 *
 * @param {{width: number, height: number}|null|undefined} canvas
 * @param {{clientWidth?: number, clientHeight?: number}|null|undefined} container
 * @param {number} [dpr]
 * @returns {boolean} true when the backing store changed.
 */
export function syncCanvasBackingStore(canvas, container, dpr = 1) {
    if (!canvas || !container) return false;
    const ratio = typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const width = typeof container.clientWidth === 'number' ? container.clientWidth : 0;
    const height = typeof container.clientHeight === 'number' ? container.clientHeight : 0;
    if (width <= 0 || height <= 0) return false;

    const nextWidth = Math.max(1, Math.floor(width * ratio));
    const nextHeight = Math.max(1, Math.floor(height * ratio));
    let changed = false;
    if (canvas.width !== nextWidth) {
        canvas.width = nextWidth;
        changed = true;
    }
    if (canvas.height !== nextHeight) {
        canvas.height = nextHeight;
        changed = true;
    }
    return changed;
}

export default syncCanvasBackingStore;
