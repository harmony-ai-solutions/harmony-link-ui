/**
 * Avatar view-mode store (avatar feature phase 3-2, contract phase 3-1).
 *
 * Responsibilities, all host-owned (the engine never stores view-mode state):
 *
 *   - the per-entity stored `StageMode` preference and the user-level
 *     `avatarsOff` flag, persisted to localStorage;
 *   - the resolved mode, DELEGATED to the shared `resolveStageMode` from
 *     `@soulbitsai/avatar-stage` (no second implementation to drift);
 *   - the snapshot of `GET /api/avatar/entities/:id/state` per entity, so the
 *     dock/panel/affordance can react without re-fetching;
 *   - the live `StageHandle` registry and the dispatch-queue seam Phase 4-1
 *     feeds from chatStore (the chatStore wiring itself is out of scope here).
 *
 * Mode is presentation, not data: it is never sent to the engine, never part of
 * `avatar/state`, never synced.
 */

import { create } from 'zustand';
import {
    DEFAULT_STAGE_MODE,
    isStageMode,
    STAGE_MODES,
} from '@soulbitsai/avatar-stage';
import {
    appearanceCountOf,
    AVATAR_SURFACES,
    loadAvatarPreferences,
    normalizeAvatarStateSnapshot,
    persistAvatarPreferences,
    resolveDockState,
    resolveEntityStageMode,
    resolveEntityStageModeDetailed,
    STAGE_STATUS,
    shouldMountStage,
} from './avatarStageUtils.js';

/**
 * Queue cap for events dispatched before the stage handle exists. A mount is
 * asynchronous (state + manifest fetch), so a few early events can arrive
 * during hydration; the contract still forbids buffering in chat-only, which is
 * why nothing is queued outside a hydrating stage.
 */
const PENDING_EVENT_LIMIT = 32;

/** @type {Map<string, import('@soulbitsai/avatar-stage').StageHandle>} */
const handlesByEntity = new Map();

const initialPreferences = loadAvatarPreferences();

const useAvatarStageStore = create((set, get) => ({
    // ── state ────────────────────────────────────────────────────────────
    /** @type {Record<string, import('@soulbitsai/avatar-stage').StageMode>} */
    modeByEntity: initialPreferences.modeByEntity,
    avatarsOff: initialPreferences.avatarsOff,
    /**
     * Mode the entity was in before the current one — used by ESC in
     * fullscreen ("return to the previous mode"). Session-only, never persisted,
     * and never part of the mode contract.
     *
     * @type {Record<string, import('@soulbitsai/avatar-stage').StageMode>}
     */
    previousModeByEntity: {},
    /**
     * Normalised `GET /api/avatar/entities/:id/state` snapshots.
     *
     * @type {Record<string, import('@soulbitsai/avatar-stage').AvatarStateSnapshot>}
     */
    activeAppearanceByEntity: {},
    /** Lifecycle of the currently hosted stage (`STAGE_STATUS`). */
    stageStatus: STAGE_STATUS.IDLE,
    /** @type {string|null} */
    stageError: null,

    // ── preferences ──────────────────────────────────────────────────────
    /**
     * Store one entity's mode preference. Unknown values are ignored (stored
     * data is untrusted) and persisted state is written in the same call so a
     * restart restores the choice.
     *
     * @param {string} entityId
     * @param {import('@soulbitsai/avatar-stage').StageMode} mode
     * @returns {boolean} true when the preference was accepted.
     */
    setMode: (entityId, mode) => {
        if (typeof entityId !== 'string' || entityId === '' || !isStageMode(mode)) return false;
        const state = get();
        const previous = state.modeByEntity[entityId]
            ?? state.previousModeByEntity[entityId]
            ?? DEFAULT_STAGE_MODE;
        const modeByEntity = { ...state.modeByEntity, [entityId]: mode };
        set({
            modeByEntity,
            previousModeByEntity: { ...state.previousModeByEntity, [entityId]: previous },
        });
        persistAvatarPreferences({ modeByEntity, avatarsOff: state.avatarsOff });
        return true;
    },

    /**
     * Set the user-level "avatars off" flag. It does NOT rewrite the stored
     * per-entity preferences (contract §4: turning avatars back on restores the
     * user's previous mode).
     *
     * @param {boolean} value
     */
    setAvatarsOff: (value) => {
        const avatarsOff = value === true;
        set({ avatarsOff });
        persistAvatarPreferences({ modeByEntity: get().modeByEntity, avatarsOff });
    },

    /**
     * Leave fullscreen for the mode the entity was in before it (the ESC path).
     * `previousModeByEntity` is session-only; a cold fullscreen start falls back
     * to `chat-only`, which is the safe zero-rendering baseline.
     *
     * @param {string} entityId
     * @returns {import('@soulbitsai/avatar-stage').StageMode}
     */
    exitFullscreen: (entityId) => {
        const state = get();
        const previous = isStageMode(state.previousModeByEntity[entityId])
            ? state.previousModeByEntity[entityId]
            : DEFAULT_STAGE_MODE;
        const target = previous === 'fullscreen' ? DEFAULT_STAGE_MODE : previous;
        state.setMode(entityId, target);
        return target;
    },

    // ── resolution (delegated) ───────────────────────────────────────────
    /**
     * Resolve an entity's mode from its appearance count + the stored
     * preferences. Delegates to the shared resolver.
     *
     * @param {string} entityId
     * @param {number} appearanceCount
     * @returns {import('@soulbitsai/avatar-stage').StageMode}
     */
    resolveStageMode: (entityId, appearanceCount) => resolveEntityStageMode(
        get(),
        entityId,
        appearanceCount,
    ),

    /**
     * Same answer plus the reason (`avatars-off`, `no-appearances`, …).
     *
     * @param {string} entityId
     * @param {number} appearanceCount
     * @returns {{mode: import('@soulbitsai/avatar-stage').StageMode, reason: string}}
     */
    resolveStageModeDetailed: (entityId, appearanceCount) => resolveEntityStageModeDetailed(
        get(),
        entityId,
        appearanceCount,
    ),

    /**
     * Dock visibility/enabled for a surface (shared `resolveModeSwitcher`).
     *
     * @param {string} entityId
     * @param {string} surface
     * @returns {{visible: boolean, enabled: boolean, reason: string}}
     */
    resolveDock: (entityId, surface = 'chat') => resolveDockState({
        appearanceCount: appearanceCountOf(get().activeAppearanceByEntity[entityId]),
        avatarsOff: get().avatarsOff,
        context: surface,
    }),

    /**
     * Should a stage instance exist for this entity on this surface? The single
     * guard every usage site uses (chat-only / avatars off / no appearance /
     * FloatingChat ⇒ false).
     *
     * @param {string} entityId
     * @param {string} surface
     * @returns {boolean}
     */
    shouldMountStage: (entityId, surface = 'chat') => {
        const state = get();
        const appearanceCount = appearanceCountOf(state.activeAppearanceByEntity[entityId]);
        return shouldMountStage({
            mode: resolveEntityStageMode(state, entityId, appearanceCount),
            avatarsOff: state.avatarsOff,
            appearanceCount,
            surface,
        });
    },

    // ── engine state cache ───────────────────────────────────────────────
    /**
     * Cache the (already fetched) appearance snapshot for an entity. Called by
     * AvatarStageHost after `GET .../state` resolves, so the dock knows the
     * appearance count before a stage exists.
     *
     * @param {string} entityId
     * @param {unknown} snapshot
     */
    setEntityAvatarState: (entityId, snapshot) => {
        if (typeof entityId !== 'string' || entityId === '') return;
        set({
            activeAppearanceByEntity: {
                ...get().activeAppearanceByEntity,
                [entityId]: normalizeAvatarStateSnapshot(snapshot, entityId),
            },
        });
    },

    /**
     * Appearance count for an entity from the cached snapshot (0 when unknown).
     *
     * @param {string} entityId
     * @returns {number}
     */
    appearanceCountFor: (entityId) => appearanceCountOf(get().activeAppearanceByEntity[entityId]),

    // ── stage status ─────────────────────────────────────────────────────
    /**
     * @param {string} status - one of STAGE_STATUS.
     * @param {string|null} [error]
     */
    setStageStatus: (status, error = null) => {
        set({ stageStatus: status, stageError: error });
    },

    // ── stage handle registry + dispatch seam ────────────────────────────
    /**
     * Register the live stage handle for an entity. Flushes any events queued
     * while the stage was hydrating.
     *
     * @param {string} entityId
     * @param {import('@soulbitsai/avatar-stage').StageHandle} handle
     */
    registerStageHandle: (entityId, handle) => {
        if (!handle || typeof handle.dispatch !== 'function') return;
        handlesByEntity.set(entityId, handle);
        const queued = pendingEventsByEntity.get(entityId);
        if (queued && queued.length > 0) {
            pendingEventsByEntity.delete(entityId);
            for (const event of queued) {
                try {
                    handle.dispatch(event);
                } catch {
                    /* a destroyed handle must not break the flush */
                }
            }
        }
    },

    /**
     * Unregister a handle (teardown). Only removes it when it is still the
     * registered one, so a late teardown cannot evict its replacement.
     *
     * @param {string} entityId
     * @param {import('@soulbitsai/avatar-stage').StageHandle} [handle]
     */
    unregisterStageHandle: (entityId, handle) => {
        const current = handlesByEntity.get(entityId);
        if (!handle || current === handle) {
            handlesByEntity.delete(entityId);
            pendingEventsByEntity.delete(entityId);
        }
    },

    /**
     * The dispatch-queue seam. Forwards to the live stage handle when one is
     * mounted; queues (bounded) while the stage is hydrating; drops when there
     * is no stage — chat-only is a zero-rendering guarantee, so nothing may be
     * accumulated for a stage that does not exist.
     *
     * Phase 4-1 feeds this from chatStore; the event shape is the shared
     * `StageEvent`.
     *
     * @param {string} entityId
     * @param {import('@soulbitsai/avatar-stage').StageEvent} event
     * @returns {boolean} true when the event reached a live handle.
     */
    dispatchStageEvent: (entityId, event) => {
        if (!event || typeof event !== 'object' || typeof event.type !== 'string') return false;
        const handle = handlesByEntity.get(entityId);
        if (handle) {
            try {
                handle.dispatch(event);
                return true;
            } catch {
                // A stage that was destroyed between registration and dispatch
                // must not throw into the caller (the engine event path).
                handlesByEntity.delete(entityId);
                return false;
            }
        }
        if (get().stageStatus === STAGE_STATUS.HYDRATING) {
            const queue = pendingEventsByEntity.get(entityId) ?? [];
            if (queue.length >= PENDING_EVENT_LIMIT) queue.shift();
            queue.push(event);
            pendingEventsByEntity.set(entityId, queue);
        }
        return false;
    },

    /**
     * Is a live stage handle registered for this entity? (Tests + 4-1 wiring.)
     *
     * @param {string} entityId
     * @returns {boolean}
     */
    hasStageHandle: (entityId) => handlesByEntity.has(entityId),

    /** Read the registered handle without exposing the map (4-1 wiring seam). */
    getStageHandle: (entityId) => handlesByEntity.get(entityId) ?? null,
}));

/**
 * Events dispatched while a stage is hydrating, per entity. Module-level (not
 * store state) so a queue never triggers a re-render.
 *
 * @type {Map<string, import('@soulbitsai/avatar-stage').StageEvent[]>}
 */
const pendingEventsByEntity = new Map();

export { STAGE_STATUS, STAGE_MODES, AVATAR_SURFACES, DEFAULT_STAGE_MODE };

export default useAvatarStageStore;
