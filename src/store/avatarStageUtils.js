/**
 * Pure helpers + the persistence shape behind the avatar view-mode store.
 *
 * Everything in this module is side-effect-free and host-free on purpose: the
 * store, the components and the Node tests all read the same decisions from
 * here, and the *contract* itself is never re-implemented — the resolution,
 * transition and dock rules are delegated to the shared
 * `@soulbitsai/avatar-stage` package (phase 3-1).
 *
 * No DOM, no React, no fetch: `node --test` can import this directly.
 */

import {
    CAPABILITY_FLAGS,
    capabilityFlagsForMode,
    isStageMode,
    requiresStageInstance,
    resolveModeSwitcher,
    resolveStageMode,
    resolveStageModeDetailed,
    stageTransitionAction,
    STAGE_MODES,
} from '@soulbitsai/avatar-stage';
import { validateRiveManifest } from '@soulbitsai/avatar-stage/adapters/rive';

/** localStorage key holding `{ modeByEntity, avatarsOff }`. */
export const AVATAR_STAGE_STORAGE_KEY = 'hl.avatar.stagePrefs';

/** localStorage key holding the side-by-side panel width (px). */
export const AVATAR_PANEL_WIDTH_STORAGE_KEY = 'hl.avatar.stagePanelWidth';

/** Panel width bounds (px). Below the floor the stage chrome stops fitting. */
export const AVATAR_PANEL_MIN_WIDTH = 320;
export const AVATAR_PANEL_MAX_WIDTH = 760;
export const AVATAR_PANEL_DEFAULT_WIDTH = 420;

/** Surfaces a stage may be hosted on, mirroring the dock contexts. */
export const AVATAR_SURFACES = ['chat', 'floating-chat', 'chat-only-locked'];

/** Stage lifecycle statuses surfaced to the panel/pill chrome. */
export const STAGE_STATUS = Object.freeze({
    IDLE: 'idle',
    HYDRATING: 'hydrating',
    READY: 'ready',
    ERROR: 'error',
});

/** The persisted preference bag. */
export const DEFAULT_AVATAR_PREFERENCES = Object.freeze({
    /** @type {Record<string, import('@soulbitsai/avatar-stage').StageMode>} */
    modeByEntity: {},
    avatarsOff: false,
});

/**
 * Keep only the entities whose stored value is a real mode. Stored data is
 * untrusted (older build, hand-edited localStorage), so entries are dropped
 * rather than coerced.
 *
 * @param {unknown} raw
 * @returns {Record<string, string>}
 */
export function sanitizeModeMap(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    /** @type {Record<string, string>} */
    const map = {};
    for (const [entityId, mode] of Object.entries(raw)) {
        if (typeof entityId === 'string' && entityId !== '' && isStageMode(mode)) {
            map[entityId] = mode;
        }
    }
    return map;
}

/**
 * Read the persisted avatar preferences. Never throws and never trusts the
 * stored shape.
 *
 * @param {Storage|null} [storage] - injectable for tests; defaults to localStorage.
 * @returns {{modeByEntity: Record<string, string>, avatarsOff: boolean}}
 */
export function loadAvatarPreferences(storage) {
    const target = storage ?? (typeof localStorage === 'undefined' ? null : localStorage);
    if (!target) return { modeByEntity: {}, avatarsOff: false };
    try {
        const raw = target.getItem(AVATAR_STAGE_STORAGE_KEY);
        if (!raw) return { modeByEntity: {}, avatarsOff: false };
        const parsed = JSON.parse(raw);
        return {
            modeByEntity: sanitizeModeMap(parsed?.modeByEntity),
            avatarsOff: parsed?.avatarsOff === true,
        };
    } catch {
        return { modeByEntity: {}, avatarsOff: false };
    }
}

/**
 * Persist the avatar preferences (best effort — storage may be unavailable).
 *
 * @param {{modeByEntity: Record<string, string>, avatarsOff: boolean}} preferences
 * @param {Storage|null} [storage]
 * @returns {void}
 */
export function persistAvatarPreferences(preferences, storage) {
    const target = storage ?? (typeof localStorage === 'undefined' ? null : localStorage);
    if (!target) return;
    try {
        target.setItem(
            AVATAR_STAGE_STORAGE_KEY,
            JSON.stringify({
                modeByEntity: sanitizeModeMap(preferences?.modeByEntity),
                avatarsOff: preferences?.avatarsOff === true,
            }),
        );
    } catch {
        /* non-fatal: the in-memory state still drives this session */
    }
}

/**
 * Normalise an appearance count the way the contract does (non-finite or
 * non-positive ⇒ 0, fractions floor).
 *
 * @param {unknown} count
 * @returns {number}
 */
export function normalizeAppearanceCount(count) {
    const numeric = Number(count);
    if (!Number.isFinite(numeric) || numeric <= 0) return 0;
    return Math.floor(numeric);
}

/**
 * Resolve one entity's mode from the store's preference bag. Delegates to the
 * shared resolver so precedence (avatarsOff ⇒ appearances ⇒ stored ⇒
 * never-auto-enter) is never duplicated here.
 *
 * @param {{modeByEntity: Record<string, string>, avatarsOff: boolean}} preferences
 * @param {string} entityId
 * @param {number} appearanceCount
 * @returns {import('@soulbitsai/avatar-stage').StageMode}
 */
export function resolveEntityStageMode(preferences, entityId, appearanceCount) {
    return resolveStageMode({
        appearanceCount: normalizeAppearanceCount(appearanceCount),
        avatarsOff: preferences?.avatarsOff === true,
        storedPreference: preferences?.modeByEntity?.[entityId] ?? null,
    });
}

/**
 * Resolution plus its reason (debugging / telemetry / test assertions).
 *
 * @param {{modeByEntity: Record<string, string>, avatarsOff: boolean}} preferences
 * @param {string} entityId
 * @param {number} appearanceCount
 * @returns {{mode: import('@soulbitsai/avatar-stage').StageMode, reason: string}}
 */
export function resolveEntityStageModeDetailed(preferences, entityId, appearanceCount) {
    return resolveStageModeDetailed({
        appearanceCount: normalizeAppearanceCount(appearanceCount),
        avatarsOff: preferences?.avatarsOff === true,
        storedPreference: preferences?.modeByEntity?.[entityId] ?? null,
    });
}

/**
 * Does this surface/state combination require a live stage instance?
 *
 * The zero-rendering guarantee is enforced here, not in a `display:none`:
 * chat-only, `avatarsOff`, appearance-less entities and the floating-chat /
 * chat-only-locked surfaces never mount anything.
 *
 * @param {Object} inputs
 * @param {string} inputs.mode - resolved stage mode.
 * @param {boolean} [inputs.avatarsOff]
 * @param {number} [inputs.appearanceCount]
 * @param {string} [inputs.surface] - one of AVATAR_SURFACES.
 * @returns {boolean}
 */
export function shouldMountStage({ mode, avatarsOff, appearanceCount, surface = 'chat' }) {
    if (surface === 'floating-chat' || surface === 'chat-only-locked') return false;
    if (avatarsOff === true) return false;
    if (normalizeAppearanceCount(appearanceCount) === 0) return false;
    return requiresStageInstance(mode);
}

/**
 * What a mode change does to the stage instance — straight from the shared
 * transition table.
 *
 * @param {string} from
 * @param {string} to
 * @returns {'create'|'teardown'|'none'}
 */
export function modeTransitionAction(from, to) {
    return stageTransitionAction(from, to);
}

/**
 * The dock state (visible/enabled) for one surface — delegated to the shared
 * `resolveModeSwitcher`.
 *
 * @param {{appearanceCount: number, avatarsOff: boolean, context?: string}} inputs
 * @returns {{visible: boolean, enabled: boolean, reason: string}}
 */
export function resolveDockState({ appearanceCount, avatarsOff, context = 'chat' }) {
    return resolveModeSwitcher({
        appearanceCount: normalizeAppearanceCount(appearanceCount),
        avatarsOff: avatarsOff === true,
        context,
    });
}

/**
 * The reserved (⚑) controls a mode shows, straight from the shared registry.
 *
 * @param {string} mode
 * @returns {readonly import('@soulbitsai/avatar-stage').CapabilityFlagDefinition[]}
 */
export function capabilityFlagsForStageMode(mode) {
    return capabilityFlagsForMode(mode);
}

/** Re-exported so callers do not need a second import for the guard. */
export { CAPABILITY_FLAGS, STAGE_MODES, isStageMode };

// ---------------------------------------------------------------------------
// Engine state → stage seed
// ---------------------------------------------------------------------------

/**
 * Sanitise `GET /api/avatar/entities/:id/state` into the snapshot shape the
 * stage reducer accepts. The endpoint already answers `AvatarStateSnapshot`;
 * this only normalises the arrays so a partial/older answer cannot crash the
 * host.
 *
 * @param {unknown} raw
 * @param {string} entityId
 * @returns {import('@soulbitsai/avatar-stage').AvatarStateSnapshot}
 */
export function normalizeAvatarStateSnapshot(raw, entityId) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const available = Array.isArray(source.available_appearances)
        ? source.available_appearances.filter((item) => item && typeof item === 'object')
        : [];
    const active = source.active_appearance && typeof source.active_appearance === 'object'
        ? source.active_appearance
        : null;
    return {
        entity_id: typeof source.entity_id === 'string' && source.entity_id !== ''
            ? source.entity_id
            : String(entityId ?? ''),
        current_expression: source.current_expression ?? null,
        active_appearance: active,
        available_appearances: available,
        expression_set_ref: source.expression_set_ref ?? {
            set: '',
            registry: false,
            presences: [],
        },
    };
}

/**
 * Number of appearances an entity has, from a normalised snapshot.
 *
 * @param {{available_appearances?: unknown[]}|null|undefined} snapshot
 * @returns {number}
 */
export function appearanceCountOf(snapshot) {
    return normalizeAppearanceCount(Array.isArray(snapshot?.available_appearances)
        ? snapshot.available_appearances.length
        : 0);
}

/**
 * The appearance the stage should render: the active binding when the engine
 * named one, else the first available binding (deterministic order).
 *
 * @param {{active_appearance?: Object|null, available_appearances?: Object[]}|null|undefined} snapshot
 * @returns {Object|null}
 */
export function pickStageAppearance(snapshot) {
    if (snapshot?.active_appearance && typeof snapshot.active_appearance === 'object') {
        return snapshot.active_appearance;
    }
    const available = Array.isArray(snapshot?.available_appearances)
        ? snapshot.available_appearances
        : [];
    return available.find((item) => item && typeof item === 'object') ?? null;
}

/**
 * Build the stage manifest handed to `createStage({manifest})` from the
 * engine's resolved manifest document.
 *
 * The engine answers `{library_item_id, name, variant, manifest, assets}`
 * (`management/routes_avatar.go`); the stage core requires `id` (the appearance
 * binding) and a `variant` that matches the registered adapter. The authored
 * `manifest` and the resolved `assets` ride along untouched — the sheet and rive
 * adapters read both (and substitute asset ids with their id-addressed URLs).
 *
 * @param {Object} inputs
 * @param {Record<string, any>} inputs.resolved - `GET /api/avatar/library/:id/manifest` body.
 * @param {Record<string, any>|null} [inputs.appearance] - binding from the state snapshot.
 * @returns {import('@soulbitsai/avatar-stage').AppearanceManifest}
 */
export function buildStageManifest({ resolved, appearance }) {
    if (!resolved || typeof resolved !== 'object') {
        throw new Error('avatar manifest is missing');
    }
    const variant = typeof resolved.variant === 'string' ? resolved.variant.trim() : '';
    if (variant === '') throw new Error('avatar manifest has no variant');
    const libraryItemId = typeof resolved.library_item_id === 'string' && resolved.library_item_id !== ''
        ? resolved.library_item_id
        : (typeof appearance?.library_item_id === 'string' ? appearance.library_item_id : '');
    if (libraryItemId === '') throw new Error('avatar manifest has no library item id');

    /** @type {import('@soulbitsai/avatar-stage').AppearanceManifest} */
    const manifest = {
        // The binding id, not the library item: a profile can bind the same
        // library item twice and the stage keys appearance state by binding.
        id: typeof appearance?.id === 'string' && appearance.id !== '' ? appearance.id : libraryItemId,
        variant,
        library_item_id: libraryItemId,
        manifest: resolved.manifest ?? null,
        // `AppearanceManifest.assets` is a typed list package-side now (phase
        // 6-2 sync), so the engine's array is handed through as-is.
        assets: resolved.assets ?? [],
    };
    if (typeof resolved.name === 'string' && resolved.name !== '') manifest.label = resolved.name;
    if (typeof appearance?.label === 'string' && appearance.label !== '') manifest.label = appearance.label;
    return manifest;
}

/**
 * Validate a library item's authored `manifest_json` with the shared rive
 * validator (phase 6-2). The resolved manifest is passed whole so the validator
 * can resolve the `.riv` source from `assets`; issues are structured and are
 * surfaced as stage warnings / host console lines, never thrown.
 *
 * @param {Record<string, any>|null|undefined} resolved - resolved manifest body.
 * @returns {import('@soulbitsai/avatar-stage/adapters/rive').RiveManifestValidation|null}
 *   `null` when the document is not a rive manifest (or nothing was resolved).
 */
export function validateRiveStageManifest(resolved) {
    if (!resolved || typeof resolved !== 'object') return null;
    const variant = typeof resolved.variant === 'string' ? resolved.variant.trim() : '';
    if (variant !== 'rive') return null;
    try {
        return validateRiveManifest(resolved);
    } catch {
        // The parser is documented as never throwing; a host-side surprise must
        // still not break a mount.
        return null;
    }
}

/**
 * Best-effort poster URL for the hydrating placeholder: the library item's
 * poster asset when it names one, else the first asset that exposes a poster.
 *
 * @param {Record<string, any>|null|undefined} resolved
 * @returns {string|null}
 */
export function posterUrlFromManifest(resolved) {
    if (!resolved || typeof resolved !== 'object') return null;
    const assets = Array.isArray(resolved.assets) ? resolved.assets : [];
    const posterId = typeof resolved.poster_asset_id === 'string' ? resolved.poster_asset_id : '';
    if (posterId !== '') {
        const match = assets.find((asset) => asset?.id === posterId);
        if (match?.poster_url) return match.poster_url;
        if (match?.url) return match.url;
    }
    for (const asset of assets) {
        if (typeof asset?.poster_url === 'string' && asset.poster_url !== '') return asset.poster_url;
    }
    for (const asset of assets) {
        if (typeof asset?.url === 'string' && asset.url !== '') return asset.url;
    }
    return null;
}

// ---------------------------------------------------------------------------
// Side-by-side panel width
// ---------------------------------------------------------------------------

/**
 * Clamp a width into the panel bounds.
 *
 * @param {unknown} width
 * @param {number} [min]
 * @param {number} [max]
 * @returns {number}
 */
export function clampPanelWidth(width, min = AVATAR_PANEL_MIN_WIDTH, max = AVATAR_PANEL_MAX_WIDTH) {
    const numeric = Number(width);
    if (!Number.isFinite(numeric)) return AVATAR_PANEL_DEFAULT_WIDTH;
    return Math.min(max, Math.max(min, Math.round(numeric)));
}

/**
 * Read the persisted panel width.
 *
 * @param {Storage|null} [storage]
 * @returns {number}
 */
export function loadPanelWidth(storage) {
    const target = storage ?? (typeof localStorage === 'undefined' ? null : localStorage);
    if (!target) return AVATAR_PANEL_DEFAULT_WIDTH;
    try {
        const raw = target.getItem(AVATAR_PANEL_WIDTH_STORAGE_KEY);
        if (!raw) return AVATAR_PANEL_DEFAULT_WIDTH;
        return clampPanelWidth(Number(raw));
    } catch {
        return AVATAR_PANEL_DEFAULT_WIDTH;
    }
}

/**
 * Persist the panel width (best effort).
 *
 * @param {number} width
 * @param {Storage|null} [storage]
 * @returns {void}
 */
export function savePanelWidth(width, storage) {
    const target = storage ?? (typeof localStorage === 'undefined' ? null : localStorage);
    if (!target) return;
    try {
        target.setItem(AVATAR_PANEL_WIDTH_STORAGE_KEY, String(clampPanelWidth(width)));
    } catch {
        /* non-fatal */
    }
}
