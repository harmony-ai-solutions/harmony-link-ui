import { getApiPath, getAuthHeaders, getManagementApiUrl, handleResponse } from './baseService.js';

/**
 * Avatar stage reads (avatar feature phase 3-2).
 *
 * Two READ-ONLY engine endpoints feed the desktop stage:
 *
 *   - `GET /api/avatar/entities/:id/state`  — the snapshot the stage replays on
 *     every mount (phase 1-4, `management/routes_avatar_state.go`);
 *   - `GET /api/avatar/library/:id/manifest` — the resolved variant manifest for
 *     a library item (`management/routes_avatar.go`).
 *
 * No write helper lives here: view-mode state is host-owned and never sent to
 * the engine (mode contract §3), and appearance/library mutations belong to the
 * management UI (phase 4-2).
 */

/**
 * Absolute URL of a library item's resolved manifest. The stage adapter may
 * fetch this directly, and the host uses the same builder for diagnostics.
 *
 * @param {string} libraryItemId
 * @returns {string}
 */
export function avatarManifestUrl(libraryItemId) {
    return `${getManagementApiUrl()}${getApiPath()}/avatar/library/${encodeURIComponent(libraryItemId)}/manifest`;
}

/**
 * Absolute URL of an entity's avatar state snapshot.
 *
 * @param {string} entityId
 * @returns {string}
 */
export function avatarStateUrl(entityId) {
    return `${getManagementApiUrl()}${getApiPath()}/avatar/entities/${encodeURIComponent(entityId)}/state`;
}

/**
 * Fetch the stage snapshot for one entity.
 *
 * @param {string} entityId
 * @returns {Promise<import('@soulbitsai/avatar-stage').AvatarStateSnapshot>}
 */
export async function getEntityAvatarState(entityId) {
    const resp = await fetch(avatarStateUrl(entityId), { headers: getAuthHeaders() });
    await handleResponse(resp, 'Failed to load avatar state');
    return await resp.json();
}

/**
 * Fetch the resolved manifest document for one library item. The document is
 * `{library_item_id, name, variant, manifest, assets}`; the stage core needs it
 * normalised through `buildStageManifest` before `createStage`.
 *
 * @param {string} libraryItemId
 * @returns {Promise<object>}
 */
export async function getAvatarLibraryManifest(libraryItemId) {
    const resp = await fetch(avatarManifestUrl(libraryItemId), { headers: getAuthHeaders() });
    await handleResponse(resp, 'Failed to load avatar manifest');
    return await resp.json();
}

/**
 * Absolute engine URL for a management-API path.
 *
 * The engine's resolved manifest reports asset URLs as **root-relative**
 * (`/api/avatar/assets/<id>`, `/api/avatar/assets/<id>/poster`). The desktop UI
 * is served from its own origin (Wails' `wails://wails`, or the Vite dev
 * server), so a bare `fetch('/api/...')` — and an `<img src="/api/...">` —
 * resolves against the UI origin, not the engine: the request returns the app
 * shell and the rive runtime fails with `Bad header` (the stage then keeps the
 * poster). Everything that reaches the engine must be made absolute here.
 *
 * @param {unknown} url
 * @returns {string} the input when it is already absolute / a data URL, else
 *   the engine origin + path (`''` stays `''`).
 */
export function absoluteEngineUrl(url) {
    if (typeof url !== 'string' || url === '') return '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
    const base = getManagementApiUrl().replace(/\/+$/, '');
    return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

/**
 * Inject an auth header on a raw request the stage core makes itself. The core
 * calls `fetchImpl(url)` with a bare URL (injected on purpose so it stays
 * host-free); the engine requires `X-Admin-API-Key`, so the host supplies this.
 *
 * The URL is resolved against the engine origin first — see
 * {@link absoluteEngineUrl} for why a root-relative manifest asset URL cannot
 * be fetched as-is from the Wails/Vite origin.
 *
 * @param {string} url
 * @returns {Promise<{ok: boolean, status: number, json: () => Promise<unknown>}>}
 */
export async function stageFetchWithAuth(url) {
    const resp = await fetch(absoluteEngineUrl(url), { headers: getAuthHeaders() });
    return {
        ok: resp.ok,
        status: resp.status,
        json: () => resp.json(),
    };
}

/**
 * Byte-fetch twin of {@link stageFetchWithAuth} for adapters that read an asset
 * file themselves (phase 6-2: the rive adapter downloads the `.riv` bytes from
 * the id-addressed `/api/avatar/assets/:id` route, which is behind the same
 * admin-key middleware). Media elements cannot send that header, an injected
 * fetch can.
 *
 * `url` is the resolved manifest's asset URL (root-relative), so it is made
 * absolute against the engine origin before the request.
 *
 * @param {string} url
 * @returns {Promise<{ok: boolean, status: number, arrayBuffer: () => Promise<ArrayBuffer>}>}
 */
export async function stageFetchBytesWithAuth(url) {
    const resp = await fetch(absoluteEngineUrl(url), { headers: getAuthHeaders() });
    return {
        ok: resp.ok,
        status: resp.status,
        arrayBuffer: () => resp.arrayBuffer(),
    };
}
