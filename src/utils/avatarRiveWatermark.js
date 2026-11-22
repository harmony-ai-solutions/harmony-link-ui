/**
 * Watermark detection + badge rules for Rive rigs (avatar feature phase 6-2).
 *
 * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
 *
 * The engine's `.riv` gate (`avatar/import_rive.go`, phase 1-3) scans for known
 * Rive trial/export markers and, when one is found, records
 * `flags.watermarked: true` and surfaces `watermark_detected` as a WARNING. It
 * deliberately does NOT reject: a 422 would throw the file away and rob the UI
 * of the fact it has to display. Phase 6-2's normative rule ("reject by default
 * with an import-anyway override") is therefore HOST UX, and the host can only
 * honour it by looking at the bytes BEFORE it submits:
 *
 *   1. the import dialog scans every selected `.riv` file here;
 *   2. a hit renders the rejection-style panel and blocks submit until the
 *      user explicitly overrides;
 *   3. the override is persisted into `provenance.watermarked` (so every
 *      library surface can show the badge from the list DTO) and the engine's
 *      own asset flag remains the source of truth on the resolved manifest.
 *
 * The marker list below is a deliberate mirror of
 * `avatar/import_rive.go::riveWatermarkMarkers`; `avatarRiveWatermark.test.js`
 * pins the two lists together in spirit (the engine list is copied verbatim,
 * including its ordering). Matching is case-insensitive over the raw bytes,
 * exactly like the engine's `strings.ToLower(string(data))` scan.
 *
 * Pure JS, no DOM, no fetch: `node --test` imports this directly.
 */

/** Trial/export markers, verbatim from `avatar/import_rive.go`. */
export const RIVE_WATERMARK_MARKERS = Object.freeze([
    'rive_watermark',
    'rivewatermark',
    'rive watermark',
    'made with rive',
    'trial version',
    'watermark',
]);

/** The engine reject vocabulary's watermark code (typed, shown verbatim). */
export const RIVE_WATERMARK_CODE = 'watermark_detected';

/**
 * Decode bytes as latin1 (one char per byte) without blowing the call stack on
 * multi-megabyte rigs. `TextDecoder` is preferred; the manual path is a
 * dependency-free fallback for old runtimes.
 *
 * @param {ArrayBuffer|Uint8Array|number[]|null|undefined} bytes
 * @returns {string}
 */
function bytesToLatin1(bytes) {
    if (!bytes) return '';
    /** @type {Uint8Array|null} */
    let view = null;
    if (bytes instanceof Uint8Array) view = bytes;
    else if (bytes instanceof ArrayBuffer) view = new Uint8Array(bytes);
    else if (ArrayBuffer.isView(bytes)) {
        view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    } else if (Array.isArray(bytes)) view = Uint8Array.from(bytes);
    if (!view) return '';

    if (typeof TextDecoder === 'function') {
        try {
            return new TextDecoder('latin1').decode(view);
        } catch {
            /* fall through to the manual decoder */
        }
    }
    let out = '';
    const chunk = 0x2000;
    for (let index = 0; index < view.length; index += chunk) {
        out += String.fromCharCode(...view.subarray(index, index + chunk));
    }
    return out;
}

/**
 * Scan `.riv` bytes for the engine's watermark markers.
 *
 * @param {ArrayBuffer|Uint8Array|number[]|null|undefined} bytes
 * @returns {{watermarked: boolean, markers: string[]}}
 */
export function scanRiveWatermarkBytes(bytes) {
    const text = bytesToLatin1(bytes).toLowerCase();
    if (text === '') return { watermarked: false, markers: [] };
    /** @type {string[]} */
    const markers = [];
    for (const marker of RIVE_WATERMARK_MARKERS) {
        if (text.includes(marker) && !markers.includes(marker)) markers.push(marker);
    }
    return { watermarked: markers.length > 0, markers };
}

/**
 * Async wrapper for a `File`/`Blob` (or any object with `arrayBuffer()`).
 * Never throws: an unreadable file is reported as "not scanned" (`null`), which
 * the dialog treats as a hard stop for `.riv` rigs (fail closed, not open).
 *
 * @param {{arrayBuffer: () => Promise<ArrayBuffer>}|null|undefined} file
 * @returns {Promise<{watermarked: boolean, markers: string[]}|null>}
 */
export async function scanRiveWatermarkFile(file) {
    if (!file || typeof file.arrayBuffer !== 'function') return null;
    try {
        const bytes = await file.arrayBuffer();
        return scanRiveWatermarkBytes(bytes);
    } catch {
        return null;
    }
}

/**
 * True when a filename looks like a Rive rig (`.riv`, case-insensitive).
 *
 * @param {unknown} name
 * @returns {boolean}
 */
export function isRiveFilename(name) {
    return typeof name === 'string' && /\.riv$/i.test(name.trim());
}

/**
 * The watermark gate for the import dialog — the normative 6-2 rule as a pure
 * decision.
 *
 *   - no `.riv` selected            → nothing to gate;
 *   - `.riv` present, scan running  → blocked (never submit before the answer);
 *   - `.riv` present, watermarked   → panel shown, submit BLOCKED until the
 *     explicit override flips `override` to `true`;
 *   - `.riv` present, clean         → submit allowed.
 *
 * @param {Object} [input]
 * @param {boolean} [input.hasRiveFile] - at least one selected file is `.riv`
 * @param {boolean} [input.watermarked] - the pre-submit scan found a marker
 * @param {boolean} [input.scanning] - a scan is still in flight
 * @param {boolean} [input.override] - the user explicitly chose "import anyway"
 * @param {boolean} [input.scanFailed] - bytes could not be read
 * @returns {{showPanel: boolean, mustOverride: boolean, blocked: boolean,
 *   canSubmit: boolean, reason: 'clean'|'no_rive'|'scanning'|'override'|'blocked'|'unreadable'}}
 */
export function resolveWatermarkGate({
    hasRiveFile = false,
    watermarked = false,
    scanning = false,
    override = false,
    scanFailed = false,
} = {}) {
    if (!hasRiveFile) {
        return { showPanel: false, mustOverride: false, blocked: false, canSubmit: true, reason: 'no_rive' };
    }
    if (scanning) {
        return { showPanel: false, mustOverride: false, blocked: true, canSubmit: false, reason: 'scanning' };
    }
    if (scanFailed) {
        // Fail closed: a rig we cannot read must not slip past the gate.
        return { showPanel: true, mustOverride: true, blocked: true, canSubmit: false, reason: 'unreadable' };
    }
    if (!watermarked) {
        return { showPanel: false, mustOverride: false, blocked: false, canSubmit: true, reason: 'clean' };
    }
    if (override === true) {
        return { showPanel: true, mustOverride: true, blocked: false, canSubmit: true, reason: 'override' };
    }
    return { showPanel: true, mustOverride: true, blocked: true, canSubmit: false, reason: 'blocked' };
}

/**
 * True when one resolved asset carries the engine's watermark flag/warning.
 * The engine writes BOTH (`flags.watermarked` and the `watermark_detected`
 * warning); either is enough for the badge.
 *
 * @param {{flags?: Record<string, unknown>, warnings?: unknown[]}|null|undefined} asset
 * @returns {boolean}
 */
export function assetIsWatermarked(asset) {
    if (!asset) return false;
    if (asset.flags && typeof asset.flags === 'object' && asset.flags.watermarked === true) return true;
    return Array.isArray(asset.warnings) && asset.warnings.includes(RIVE_WATERMARK_CODE);
}

/**
 * Watermark markers the engine recorded on a resolved asset list.
 *
 * @param {{assets?: unknown[]}|null|undefined} resolved
 * @returns {string[]}
 */
export function watermarkMarkersOf(resolved) {
    const assets = Array.isArray(resolved?.assets) ? resolved.assets : [];
    /** @type {string[]} */
    const out = [];
    for (const asset of assets) {
        const markers = asset?.flags?.watermark_markers;
        if (Array.isArray(markers)) {
            for (const marker of markers) {
                if (typeof marker === 'string' && marker !== '' && !out.includes(marker)) out.push(marker);
            }
        }
    }
    return out;
}

/**
 * True when a library list/detail item is watermarked.
 *
 * The library LIST route does not send assets, so the durable signal there is
 * `provenance.watermarked` — which the host writes when the user overrides the
 * gate, and reconciles from the engine's asset flags after an import. Detail
 * reads may also carry assets; those flags are checked too.
 *
 * @param {{provenance?: unknown, assets?: unknown[]}|null|undefined} item
 * @returns {boolean}
 */
export function isWatermarkedItem(item) {
    const provenance = item?.provenance;
    if (provenance && typeof provenance === 'object' && provenance.watermarked === true) return true;
    const assets = Array.isArray(item?.assets) ? item.assets : [];
    return assets.some(assetIsWatermarked);
}

/**
 * True when a resolved manifest (`GET /api/avatar/library/:id/manifest`) is
 * watermarked — via provenance or any asset flag/warning.
 *
 * @param {{provenance?: unknown, assets?: unknown[]}|null|undefined} resolved
 * @returns {boolean}
 */
export function isWatermarkedManifest(resolved) {
    return isWatermarkedItem(resolved);
}

/**
 * Build the provenance object an import should persist. Only an explicit
 * override or the engine's own flag may add `watermarked`.
 *
 * @param {{source?: string, author?: string, licence?: string, rightsUrl?: string}} input
 * @param {boolean} watermarked
 * @returns {Record<string, string|boolean>}
 */
export function importProvenance(input = {}, watermarked = false) {
    /** @type {Record<string, string|boolean>} */
    const provenance = { source: 'import' };
    if (input.author) provenance.author = String(input.author).trim();
    if (input.licence) provenance.licence = String(input.licence).trim();
    if (input.rightsUrl) provenance.rights_url = String(input.rightsUrl).trim();
    if (watermarked === true) provenance.watermarked = true;
    return provenance;
}
