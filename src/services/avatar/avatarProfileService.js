/**
 * Avatar management façade (avatar feature phase 4-2).
 *
 * Wraps the vendored `@soulbitsai/avatar-profile-client` — the shared typed REST
 * client, the expression-set editor model and the gating helpers — so the
 * desktop UI never talks to raw endpoints or re-implements wire mapping.
 *
 * ── TRANSPORT ───────────────────────────────────────────────────────────────
 *
 * The shared client's default transport is a same-origin `fetch`. The desktop
 * engine lives on a different origin and requires the management API key, so
 * this module injects a fetch implementation that merges `X-Admin-API-Key` from
 * `baseService` (the same auth every other management call uses). The client's
 * own `createFetchTransport` still owns serialization (JSON/multipart/binary).
 *
 * ── EXPRESSION-SET PERSISTENCE (Correction B) ───────────────────────────────
 *
 * CORRECTION, recorded honestly: the plan text and the 4-2 correction both name
 * "the engine's avatar expression-set endpoint" as the write path. In the engine
 * as committed (1-4, `management/routes_avatar_state.go`) that endpoint is
 * **GET-only** — `GET /api/avatar/entities/:id/expression-set` is the REST
 * fallback for the register-event handshake. The shared client likewise exposes
 * only `getEntityExpressionSet`. The authored document itself lives in
 * `character_profiles.extensions["character.expressions"]`
 * (`avatar/registry.go`, `ProfileExtensionsKey`), and the ONLY write route for
 * profile extensions today is the full character-profile UPDATE.
 *
 * So the read path uses the 1-4 surface where it can (`getEntityExpressionSet`
 * for the effective vocabulary) and reads the authored document from the
 * profile; the write path is isolated in ONE function
 * ({@link saveExpressionSet}). When the engine grows a dedicated PUT, only that
 * function changes. This is reported as a blocker in the phase report.
 */

import {
    createAvatarClient,
} from '@soulbitsai/avatar-profile-client';
import {
    getApiPath,
    getAuthHeaders,
    getManagementApiUrl,
} from '../management/baseService.js';
import {
    getCharacterProfile,
    updateCharacterProfile,
} from '../management/characterService.js';

/** The profile-extensions namespace the engine reads (`avatar/registry.go`). */
export const AVATAR_PROFILE_EXTENSIONS_KEY = 'character.expressions';

/**
 * The management origin the client's `/api/...` paths are resolved against.
 *
 * The shared client hard-codes `/api/avatar/...`, so the base is the engine
 * origin plus whatever precedes `/api` in this app's configured API path.
 *
 * @returns {string}
 */
export function avatarApiBaseUrl() {
    const apiPath = typeof getApiPath() === 'string' ? getApiPath() : '/api';
    const prefix = apiPath.replace(/\/api\/?$/i, '');
    return `${getManagementApiUrl()}${prefix}`;
}

/**
 * Build the authenticated fetch the shared transport calls.
 *
 * @param {typeof fetch|null} [fetchImpl] - override for tests
 * @returns {typeof fetch}
 */
function createAuthFetch(fetchImpl = null) {
    const baseFetch = fetchImpl ?? globalThis.fetch;
    return (url, init = {}) => baseFetch(url, {
        ...init,
        headers: {
            ...(init.headers ?? {}),
            ...getAuthHeaders(),
        },
    });
}

/**
 * Create a client against an explicit origin (exported for tests).
 *
 * @param {{baseUrl?: string, fetchImpl?: typeof fetch}} [options]
 * @returns {import('@soulbitsai/avatar-profile-client').AvatarClient}
 */
export function createAvatarProfileClient({ baseUrl = avatarApiBaseUrl(), fetchImpl = null } = {}) {
    // The client builds its own `createFetchTransport(baseUrl, {fetchImpl})`;
    // injecting the auth wrapper here keeps serialization in the shared package.
    return createAvatarClient({
        baseUrl,
        fetchImpl: createAuthFetch(fetchImpl),
    });
}

/** Lazily-created singleton: one transport, one auth closure. */
let client = null;

/**
 * The shared client for this session.
 *
 * @returns {import('@soulbitsai/avatar-profile-client').AvatarClient}
 */
export function getAvatarClient() {
    if (client === null) client = createAvatarProfileClient();
    return client;
}

/** Test seam: drop the singleton (also used after an auth/config change). */
export function resetAvatarClient() {
    client = null;
}

/**
 * Prefix one client path with the management origin (for `<img>` fallbacks and
 * diagnostics — asset bytes normally load through {@link fetchAvatarAssetObjectUrl}).
 *
 * @param {string} path
 * @returns {string}
 */
export function resolveAvatarUrl(path) {
    if (typeof path !== 'string' || path === '') return '';
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return path;
    return `${avatarApiBaseUrl()}${path.startsWith('/') ? path : `/${path}`}`;
}

/**
 * Thumb path for a library item's preview (`thumb_asset_id` is an asset ROW id;
 * the thumb route resolves it to the item's thumbnail).
 *
 * @param {string|null|undefined} assetId
 * @returns {string|null}
 */
export function avatarThumbPath(assetId) {
    if (!assetId) return null;
    return getAvatarClient().assetThumbPath(assetId);
}

/**
 * Poster path twin of {@link avatarThumbPath}.
 *
 * @param {string|null|undefined} assetId
 * @returns {string|null}
 */
export function avatarPosterPath(assetId) {
    if (!assetId) return null;
    return getAvatarClient().assetPosterPath(assetId);
}

/**
 * Fetch an avatar image through the authenticated fetch and return an object
 * URL. The caller owns the URL and must revoke it (see
 * `useAvatarAssetImage`).
 *
 * @param {string|null|undefined} path
 * @returns {Promise<string|null>}
 */
export async function fetchAvatarAssetObjectUrl(path) {
    if (!path) return null;
    const response = await fetch(resolveAvatarUrl(path), { headers: getAuthHeaders() });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!blob || blob.size === 0) return null;
    return URL.createObjectURL(blob);
}

// ── Library ────────────────────────────────────────────────────────────────

/**
 * Every live library item (soft-deleted rows are already excluded engine-side).
 * @returns {Promise<Array<Object>>}
 */
export function listLibrary() {
    return getAvatarClient().listLibrary();
}

/** @returns {Promise<Object>} */
export function getLibraryItem(itemId) {
    return getAvatarClient().getLibraryItem(itemId);
}

/**
 * @param {{name: string, variant: string, manifest?: Object, provenance?: Object}} input
 * @returns {Promise<Object>}
 */
export function createLibraryItem(input) {
    return getAvatarClient().createLibraryItem(input);
}

/**
 * @param {string} itemId
 * @param {{name?: string, variant?: string, manifest?: Object, provenance?: Object}} input
 * @returns {Promise<Object>}
 */
export function updateLibraryItem(itemId, input) {
    return getAvatarClient().updateLibraryItem(itemId, input);
}

/** @returns {Promise<{status: string, id: string}>} */
export function deleteLibraryItem(itemId) {
    return getAvatarClient().deleteLibraryItem(itemId);
}

/** @returns {Promise<Object>} the resolved variant manifest */
export function getLibraryManifest(itemId) {
    return getAvatarClient().getLibraryManifest(itemId);
}

/**
 * Upload asset files to one library item.
 *
 * The engine reads `kind_<field>` beside each part (or a shared `kind`) and
 * infers from the filename when neither is present. Each part gets its own field
 * name so the UI can set a per-file kind.
 *
 * @param {string} itemId
 * @param {Array<{file: File|Blob, kind?: string}>} files
 * @returns {Promise<Object>} ImportResult (or throws `AvatarClientError`)
 */
export function importLibraryAssets(itemId, files) {
    const parts = (Array.isArray(files) ? files : []).map((entry, index) => {
        const field = `file${index + 1}`;
        const name = entry?.file?.name ?? `upload-${index + 1}`;
        return { field, filename: name, data: entry.file, kind: entry.kind ?? '' };
    });
    const fields = {};
    for (const part of parts) {
        if (part.kind) fields[`kind_${part.field}`] = part.kind;
    }
    return getAvatarClient().importLibraryAssets(itemId, {
        files: parts.map(({ field, filename, data }) => ({ field, filename, data })),
        fields,
    });
}

/**
 * Install a `.sba` bundle (uploaded bytes).
 *
 * @param {File|Blob} file
 * @param {{source?: 'import'|'marketplace'}} [options]
 * @returns {Promise<Object>} BundleInstallResult
 */
export function installLibraryBundle(file, { source = 'import' } = {}) {
    return getAvatarClient().installBundle({
        bundle: {
            filename: file?.name ?? 'avatar.sba',
            data: file,
            ...(file?.type ? { contentType: file.type } : {}),
        },
        source,
    });
}

/** @returns {Promise<Uint8Array>} the `.sba` bytes */
export function exportLibraryItemBundle(itemId) {
    return getAvatarClient().exportLibraryItemBundle(itemId);
}

/**
 * Trigger a browser download of one item's `.sba` export.
 *
 * @param {string} itemId
 * @param {string} filenameBase
 * @returns {Promise<void>}
 */
export async function downloadLibraryItemBundle(itemId, filenameBase = 'avatar') {
    const bytes = await exportLibraryItemBundle(itemId);
    const blob = new Blob([bytes], { type: 'application/zip' });
    const safe = String(filenameBase || 'avatar').replace(/[^\w.-]+/g, '_').replace(/^[._]+|[._]+$/g, '') || 'avatar';
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${safe}.sba`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
}

// ── Appearance bindings ────────────────────────────────────────────────────

/** @returns {Promise<Array<Object>>} */
export function listAppearances(profileId) {
    return getAvatarClient().listAppearances(profileId);
}

/**
 * @param {string} profileId
 * @param {{libraryItemId: string, label?: string, gatingText?: string,
 *   visibility?: string, expressionKeys?: string[]|null,
 *   stanceKeys?: string[]|null, isActive?: boolean, sortOrder?: number}} input
 * @returns {Promise<Object>}
 */
export function createAppearance(profileId, input) {
    return getAvatarClient().createAppearance(profileId, input);
}

/**
 * @param {string} profileId
 * @param {string} appearanceId
 * @param {Object} input
 * @returns {Promise<Object>}
 */
export function updateAppearance(profileId, appearanceId, input) {
    return getAvatarClient().updateAppearance(profileId, appearanceId, input);
}

/** @returns {Promise<{status: string, id: string}>} */
export function deleteAppearance(profileId, appearanceId) {
    return getAvatarClient().deleteAppearance(profileId, appearanceId);
}

// ── Entity reads (1-4 surface) ─────────────────────────────────────────────

/** @returns {Promise<Object>} */
export function getEntityAvatarState(entityId) {
    return getAvatarClient().getEntityState(entityId);
}

/**
 * The effective expression vocabulary for one entity (merged presence set).
 *
 * @param {string} entityId
 * @param {{presence?: string}} [query]
 * @returns {Promise<Object>}
 */
export function getEntityExpressionVocabulary(entityId, query = {}) {
    return getAvatarClient().getEntityExpressionSet(entityId, query);
}

// ── Authored expression set (profile extensions) ───────────────────────────

/**
 * Read the raw `character.expressions` value out of a profile's extensions.
 *
 * @param {unknown} extensions - the stored JSON string or an object
 * @returns {unknown} the namespace value (object/string) or `null`
 */
export function expressionNamespaceOf(extensions) {
    if (extensions === null || extensions === undefined) return null;
    let parsed = extensions;
    if (typeof extensions === 'string') {
        if (extensions.trim() === '') return null;
        try {
            parsed = JSON.parse(extensions);
        } catch {
            return null;
        }
    }
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed[AVATAR_PROFILE_EXTENSIONS_KEY] ?? null;
}

/**
 * Load a profile and its authored expression document.
 *
 * @param {string} profileId
 * @returns {Promise<{profile: Object, raw: unknown}>}
 */
export async function loadExpressionSetSource(profileId) {
    const profile = await getCharacterProfile(profileId);
    return { profile, raw: expressionNamespaceOf(profile?.extensions) };
}

/**
 * Persist a validated expression-set document into the profile's extensions.
 *
 * ⚠ SEE THE MODULE HEADER: there is no dedicated expression-set write route in
 * the committed engine, so this uses the full character-profile UPDATE (the only
 * writer of `extensions`). The payload is the CURRENT profile with only the
 * `character.expressions` namespace replaced — the engine writes every column,
 * so omitting fields would zero them.
 *
 * @param {string} profileId
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetDoc|null} doc
 *   a model document (camelCase); `null` removes the namespace
 * @param {string} docJson - the document already serialized by the model
 *   (`serialize(doc)`); kept explicit so the caller owns validation
 * @returns {Promise<Object>} the updated profile
 */
export async function saveExpressionSet(profileId, doc, docJson) {
    const profile = await getCharacterProfile(profileId);
    let extensions = profile?.extensions;
    if (typeof extensions === 'string') {
        try {
            extensions = extensions.trim() === '' ? {} : JSON.parse(extensions);
        } catch {
            extensions = {};
        }
    }
    if (typeof extensions !== 'object' || extensions === null) extensions = {};
    const nextExtensions = { ...extensions };
    if (doc === null) {
        delete nextExtensions[AVATAR_PROFILE_EXTENSIONS_KEY];
    } else {
        nextExtensions[AVATAR_PROFILE_EXTENSIONS_KEY] = JSON.parse(docJson);
    }
    return updateCharacterProfile(profile.id, {
        ...profile,
        extensions: JSON.stringify(nextExtensions),
    });
}
