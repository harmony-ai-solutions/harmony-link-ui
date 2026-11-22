/**
 * Stage mount orchestration (avatar feature phase 3-2).
 *
 * Kept as plain JS — no JSX, no React — so the lazy-lifecycle rules the mode
 * contract pins (phase 3-1 §5) are directly testable under `node --test` with
 * an injected `createStage` and fetch pair:
 *
 *   mount()
 *     ├─ GET /api/avatar/entities/:id/state   → AvatarStateSnapshot
 *     ├─ GET /api/avatar/library/:id/manifest → resolved manifest (+ variant)
 *     ├─ createStage({variant, manifest, canvas, transitionBudget:"desktop"})
 *     ├─ stage.applySnapshot(snapshot)         // seed BEFORE live events
 *     └─ stage.start()                         // frames begin
 *
 * No warm state is assumed: a re-created stage shares nothing with the one it
 * replaces. Callers destroy the previous handle before calling this again.
 */

import { createStage } from '@soulbitsai/avatar-stage';
// Side-effect imports: register the variants with the adapter registry. Without
// them `createStage({variant:"sheet"|"rive"})` throws `adapter_not_registered`.
// The rive entry is a separate chunk whose peer runtime
// (`@rive-app/canvas-advanced`) is only imported lazily inside `mount()`.
import '@soulbitsai/avatar-stage/adapters/sheet';
import '@soulbitsai/avatar-stage/adapters/rive';
import {
    buildStageManifest,
    normalizeAvatarStateSnapshot,
    pickStageAppearance,
    STAGE_STATUS,
    validateRiveStageManifest,
} from '../../store/avatarStageUtils.js';

/**
 * @typedef {Object} AvatarStageFetchOptions
 * @property {AbortSignal} [signal]
 */

/**
 * @typedef {Object} MountAvatarStageOptions
 * @property {string} entityId
 * @property {HTMLElement} container - element the adapter mounts its layers under.
 * @property {(entityId: string, options?: AvatarStageFetchOptions) => Promise<unknown>} fetchState
 * @property {(libraryItemId: string, options?: AvatarStageFetchOptions) => Promise<object>} fetchManifest
 * @property {typeof createStage} [createStageImpl] - injectable (tests).
 * @property {(url: string) => Promise<{ok: boolean, status: number, json: () => Promise<unknown>}>} [fetchImpl]
 *   - injected fetch for the stage core (auth headers live in the host).
 * @property {boolean} [reducedMotion]
 * @property {'desktop'|'phone'|'reducedMotion'} [transitionBudget]
 * @property {(status: string, error?: string|null) => void} [onStatus]
 * @property {(warning: unknown) => void} [onWarning]
 * @property {(error: unknown) => void} [onError]
 * @property {(state: unknown) => void} [onState]
 * @property {(resolved: object) => void} [onManifest] - fires as soon as the
 *   resolved manifest is known (so the host can show its poster while the stage
 *   is still being created).
 * @property {Record<string, unknown>} [adapterOptions] - variant-owned options
 *   passed to `createStage` verbatim (tests; the rive wasm location is resolved
 *   automatically when omitted).
 * @property {() => Promise<Record<string, unknown>>} [loadRiveAdapterOptions]
 *   - injectable resolver for the rive wasm `locateFile` (defaults to the lazy
 *   Vite `?url` module, which `node --test` must not evaluate).
 * @property {(url: string) => Promise<{ok: boolean, status: number, arrayBuffer: () => Promise<ArrayBuffer>}>} [fetchBytes]
 *   - authenticated byte fetch handed to the rive adapter for the `.riv` file.
 *   The asset route is behind the admin-key middleware, so the adapter cannot
 *   use the bare global fetch (media elements cannot send headers either).
 */

/**
 * The default rive `adapterOptions`: lazily load the Vite `?url` module so the
 * wasm URL is only fetched when a rive appearance actually mounts.
 *
 * @returns {Promise<Record<string, unknown>|null>}
 */
async function defaultRiveAdapterOptions() {
    const module = await import('./rive/riveWasm.js');
    return module.riveAdapterOptions();
}

/**
 * Resolve the rive adapter options, degrading to `null` (the adapter then uses
 * its own default and reports the mount failure) instead of failing the mount
 * before it starts.
 *
 * @param {(() => Promise<Record<string, unknown>>)|undefined} loader
 * @param {((url: string) => Promise<unknown>)|undefined} fetchBytes
 * @returns {Promise<Record<string, unknown>|null>}
 */
async function resolveRiveAdapterOptions(loader, fetchBytes) {
    /** @type {Record<string, unknown>} */
    let base = {};
    try {
        const loaded = await (loader ?? defaultRiveAdapterOptions)();
        if (loaded && typeof loaded === 'object') base = { ...loaded };
    } catch {
        // Fall through: an injected byte fetch is still worth handing over.
    }
    if (typeof fetchBytes === 'function') base.fetchBytes = fetchBytes;
    return Object.keys(base).length > 0 ? base : null;
}

/**
 * Fetch state, build the stage, replay the snapshot and start frames.
 *
 * @param {MountAvatarStageOptions} options
 * @returns {Promise<{
 *   stage: import('@soulbitsai/avatar-stage').Stage,
 *   snapshot: import('@soulbitsai/avatar-stage').AvatarStateSnapshot,
 *   manifest: import('@soulbitsai/avatar-stage').AppearanceManifest,
 *   resolved: object,
 *   manifestIssues: import('@soulbitsai/avatar-stage/adapters/rive').RiveManifestIssue[],
 * }>}
 */
export async function mountAvatarStage(options) {
    const {
        entityId,
        container,
        fetchState,
        fetchManifest,
        createStageImpl = createStage,
        fetchImpl,
        reducedMotion,
        transitionBudget = 'desktop',
        onStatus,
        onWarning,
        onError,
        onState,
        onManifest,
        adapterOptions,
        loadRiveAdapterOptions,
        fetchBytes,
    } = options;

    if (typeof entityId !== 'string' || entityId === '') {
        throw new Error('avatar stage needs an entity id');
    }
    if (!container) throw new Error('avatar stage needs a mount container');

    onStatus?.(STAGE_STATUS.HYDRATING, null);

    // 1. Snapshot-replay seed (mandatory on every mount).
    const rawState = await fetchState(entityId);
    const snapshot = normalizeAvatarStateSnapshot(rawState, entityId);

    // 2. Resolve the appearance to render: the engine's active binding, else
    //    the first available one (deterministic order).
    const appearance = pickStageAppearance(snapshot);
    if (!appearance) {
        throw new Error('entity has no appearance to render');
    }
    const libraryItemId = typeof appearance.library_item_id === 'string'
        ? appearance.library_item_id
        : '';
    if (libraryItemId === '') {
        throw new Error('active appearance has no library item');
    }

    // 3. Resolved manifest → the stage-core manifest shape (id + variant).
    const resolved = await fetchManifest(libraryItemId);
    const manifest = buildStageManifest({ resolved, appearance });
    onManifest?.(resolved);

    // 3a. Rive manifests carry artboard/state-machine/mapping authoring in
    //     `manifest_json`. The shared validator never throws and missing
    //     artboard/SM names are warnings (the runtime falls back), so issues are
    //     surfaced as stage warnings without blocking the mount.
    const riveValidation = validateRiveStageManifest(resolved);
    const manifestIssues = riveValidation?.issues ?? [];
    for (const issue of manifestIssues) {
        onWarning?.({
            code: `rive_manifest_${issue.code}`,
            message: `${issue.path === '' ? 'manifest' : issue.path}: ${issue.message}`,
            severity: issue.severity,
        });
    }

    // 3b. A rive appearance needs the host's wasm URL; the lazy Vite module is
    //     only loaded here (sheet/VRM mounts never touch it).
    const resolvedAdapterOptions = adapterOptions
        ?? (manifest.variant === 'rive'
            ? await resolveRiveAdapterOptions(loadRiveAdapterOptions, fetchBytes)
            : null);

    // 4. Create the stage and mount the adapter on the container.
    const stage = await createStageImpl({
        variant: manifest.variant,
        manifest,
        canvas: container,
        transitionBudget,
        reducedMotion,
        fetchImpl,
        onWarning,
        onError,
        onState,
        ...(resolvedAdapterOptions ? { adapterOptions: resolvedAdapterOptions } : {}),
    });

    // 5. Seed from the snapshot, then start frames. The snapshot is queued and
    //    reduced on the first tick, before any live event the host dispatches.
    stage.applySnapshot(snapshot);
    stage.start();

    onStatus?.(STAGE_STATUS.READY, null);
    return { stage, snapshot, manifest, resolved, manifestIssues };
}

/**
 * Destroy a stage handle, tolerating a half-initialised or already-destroyed
 * one. Teardown must be idempotent (contract §5) and must never throw into a
 * React cleanup.
 *
 * @param {{destroy?: () => void}|null|undefined} stage
 * @returns {void}
 */
export function teardownAvatarStage(stage) {
    if (!stage || typeof stage.destroy !== 'function') return;
    try {
        stage.destroy();
    } catch {
        /* teardown is best-effort by contract */
    }
}

/**
 * Hot-swap the appearance of a LIVE stage (phase 4-1 `APPEARANCE_UPDATE`).
 *
 * This is the reload path 3-2's controller was missing: the same instance keeps
 * running (its reducer state, frames and listeners survive) and only the
 * manifest changes, so an appearance swap is not a re-seed. Re-read the state
 * endpoint first — the binding may have been re-pointed by the same engine
 * action that emitted the event — then resolve that binding's manifest.
 *
 * Two refusals, both deliberate and neither fatal:
 *
 *   - the engine's snapshot still names the appearance the stage already
 *     renders ⇒ `changed: false`, nothing is reloaded (a duplicate event must
 *     not crossfade);
 *   - the new manifest's variant differs from the live stage's variant ⇒
 *     `requiresRemount: true` and no `loadAppearance` call (`createStage` pins
 *     the variant; the stage core throws `manifest_variant_mismatch`). The host
 *     recreates from the snapshot on its next mount, which is the contract's
 *     "variant change ⇒ new instance" rule.
 *
 * @param {Object} options
 * @param {string} options.entityId
 * @param {import('@soulbitsai/avatar-stage').Stage} options.stage
 *   - the live `createStage()` result (the registry stores it as a `StageHandle`;
 *   the reload path is the one caller that needs the appearance surface).
 * @param {(entityId: string) => Promise<unknown>} options.fetchState
 * @param {(libraryItemId: string) => Promise<object>} options.fetchManifest
 * @returns {Promise<{
 *   snapshot: import('@soulbitsai/avatar-stage').AvatarStateSnapshot,
 *   resolved: object|null,
 *   manifest: import('@soulbitsai/avatar-stage').AppearanceManifest|null,
 *   changed: boolean,
 *   requiresRemount: boolean,
 * }>}
 */
export async function reloadAvatarStageAppearance({ entityId, stage, fetchState, fetchManifest }) {
    if (typeof entityId !== 'string' || entityId === '') {
        throw new Error('avatar stage reload needs an entity id');
    }
    if (!stage || typeof stage.loadAppearance !== 'function') {
        throw new Error('avatar stage reload needs a live stage handle');
    }

    const rawState = await fetchState(entityId);
    const snapshot = normalizeAvatarStateSnapshot(rawState, entityId);
    const appearance = pickStageAppearance(snapshot);
    if (!appearance) {
        // Nothing to render: the engine says this entity has no appearance.
        // The caller drops the stage on its next mode/allowance re-evaluation.
        return { snapshot, resolved: null, manifest: null, changed: false, requiresRemount: false };
    }

    const libraryItemId = typeof appearance.library_item_id === 'string'
        ? appearance.library_item_id
        : '';
    if (libraryItemId === '') {
        return { snapshot, resolved: null, manifest: null, changed: false, requiresRemount: false };
    }

    const resolved = await fetchManifest(libraryItemId);
    const manifest = buildStageManifest({ resolved, appearance });

    const live = typeof stage.getManifest === 'function' ? stage.getManifest() : null;
    const sameBinding = !!live
        && live.id === manifest.id
        && live.library_item_id === manifest.library_item_id;
    if (sameBinding) {
        return { snapshot, resolved, manifest, changed: false, requiresRemount: false };
    }

    const liveVariant = typeof stage.variant === 'string' ? stage.variant : '';
    if (liveVariant !== '' && manifest.variant !== liveVariant) {
        return { snapshot, resolved, manifest, changed: false, requiresRemount: true };
    }

    await stage.loadAppearance(manifest);
    return { snapshot, resolved, manifest, changed: true, requiresRemount: false };
}
