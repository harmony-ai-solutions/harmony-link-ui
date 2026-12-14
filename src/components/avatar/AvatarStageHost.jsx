import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    appearanceCountOf,
    posterUrlFromManifest,
    shouldMountStage,
    STAGE_STATUS,
} from '../../store/avatarStageUtils.js';
import useAvatarStageStore from '../../store/avatarStageStore.js';
import {
    absoluteEngineUrl,
    getAvatarLibraryManifest,
    getEntityAvatarState,
    stageFetchBytesWithAuth,
    stageFetchWithAuth,
} from '../../services/management/avatarService.js';
import { LogDebug, LogError, LogWarning } from '../../utils/logger.js';
import { isWatermarkedManifest } from '../../utils/avatarRiveWatermark.js';
import { mountAvatarStage, teardownAvatarStage } from './avatarStageController.js';
import { registerLipSyncStage } from '../../services/avatar/lipSync.js';
import { hostDevicePixelRatio } from './rive/devicePixelRatio.js';
import { syncCanvasBackingStore } from './rive/canvasBackingStore.js';

/**
 * The desktop stage host (avatar feature phase 3-2).
 *
 * One `createStage()` instance per hosted surface. The lazy lifecycle is the
 * mode contract's (phase 3-1 §5):
 *
 *   - `chat-only`, `avatarsOff`, an appearance-less entity or a chat-only-locked
 *     surface ⇒ this component renders NOTHING and creates nothing (no canvas,
 *     no adapter, no frame loop). `shouldMountStage` is the single guard.
 *   - entering a stage mode ⇒ mount: state snapshot → manifest → createStage →
 *     snapshot replay → frames.
 *   - leaving for `chat-only` ⇒ teardown on unmount; a stage-mode → stage-mode
 *     change is a LAYOUT change only and never re-seeds (`none` in the shared
 *     transition table), so the instance survives.
 *   - WebGL context loss ⇒ destroy + recreate from the state snapshot (never
 *     patch a half-alive stage).
 *
 * The live handle is registered in `avatarStageStore` so Phase 4-1's
 * `dispatchStageEvent` seam can feed it without prop-drilling.
 *
 * Phase 4-3 adds the lip-sync consumer registration: once the handle is live
 * (not while hydrating — viseme frames must not crowd the bounded pending-event
 * queue) the entity is registered with `services/avatar/lipSync.js`, which then
 * dispatches `host/viseme` transitions and the `host/playback` lifecycle into
 * that stage and writes the per-frame amplitude envelope to the store's
 * `speakingByEntity` feed. Teardown unregisters, so a closed stage receives
 * nothing. The sheet adapter has no mouth channel, so the visemes are a
 * documented no-op there; `avatar-stage-host--talking` is the (optional) subtle
 * poster-side hook for it.
 *
 * @param {Object} props
 * @param {string} props.entityId
 * @param {import('@soulbitsai/avatar-stage').StageMode} props.mode - resolved stage mode.
 * @param {string} [props.surface] - `chat` | `floating-chat` | `chat-only-locked`.
 * @param {string} [props.className]
 * @param {string|null} [props.posterUrl] - placeholder poster while hydrating.
 * @param {(stage: import('@soulbitsai/avatar-stage').Stage|null) => void} [props.onHandle]
 *   - optional observer for the live handle (the store registry is the primary seam).
 */
const AvatarStageHost = ({
    entityId,
    mode,
    surface = 'chat',
    className = '',
    posterUrl = null,
    onHandle,
}) => {
    const { t } = useTranslation();
    const containerRef = useRef(null);
    /** Bumped on WebGL context loss: cleanup destroys, the effect mounts again. */
    const [generation, setGeneration] = useState(0);
    const [manifestPoster, setManifestPoster] = useState(null);
    const [status, setStatus] = useState(STAGE_STATUS.IDLE);
    /**
     * Phase 6-2: the active appearance's rig carries the engine's trial
     * watermark flag. The badge is small and persistent — a watermarked rig
     * never renders unmarked.
     */
    const [watermarked, setWatermarked] = useState(false);

    const avatarsOff = useAvatarStageStore((s) => s.avatarsOff);
    const cachedSnapshot = useAvatarStageStore(
        (s) => s.activeAppearanceByEntity[entityId],
    );
    const appearanceCount = appearanceCountOf(cachedSnapshot);
    const registerStageHandle = useAvatarStageStore((s) => s.registerStageHandle);
    const unregisterStageHandle = useAvatarStageStore((s) => s.unregisterStageHandle);
    const setStageStatus = useAvatarStageStore((s) => s.setStageStatus);
    const setEntityAvatarState = useAvatarStageStore((s) => s.setEntityAvatarState);
    /**
     * Phase 4-3: is the entity's mouth actually moving? The selector returns a
     * boolean, so the per-frame store writes do not re-render this host — only
     * a real `sil ↔ vowel` flip does.
     */
    const talking = useAvatarStageStore((s) => {
        const speaking = s.speakingByEntity[entityId];
        return speaking?.active === true && speaking?.viseme !== null && speaking?.viseme !== 'sil';
    });

    const allowed = !!entityId && shouldMountStage({
        mode,
        avatarsOff,
        appearanceCount,
        surface,
    });

    /**
     * Mount / re-mount / teardown. Re-running on `mode` is deliberate only for
     * the create↔teardown edges; `allowed` stays true across
     * side-by-side↔fullscreen, and the effect then does not re-run (the deps
     * are the resolved mode, not the raw preference).
     */
    useEffect(() => {
        if (!allowed) {
            setStatus(STAGE_STATUS.IDLE);
            return undefined;
        }
        const container = containerRef.current;
        if (!container) return undefined;

        let cancelled = false;
        let stage = null;
        /** @type {(() => void)|null} */
        let unbindLipSync = null;
        /** @type {ResizeObserver|null} */
        let canvasObserver = null;

        setStatus(STAGE_STATUS.HYDRATING);
        setManifestPoster(null);
        setWatermarked(false);
        setStageStatus(STAGE_STATUS.HYDRATING, null);

        mountAvatarStage({
            entityId,
            container,
            fetchState: (id) => getEntityAvatarState(id),
            fetchManifest: (id) => getAvatarLibraryManifest(id),
            fetchImpl: stageFetchWithAuth,
            // The rive adapter downloads the `.riv` bytes itself; the asset
            // route needs the admin key, which only an injected fetch can send.
            fetchBytes: stageFetchBytesWithAuth,
            reducedMotion: prefersReducedMotion(),
            transitionBudget: 'desktop',
            onStatus: (next, error) => {
                if (cancelled) return;
                setStatus(next);
                setStageStatus(next, error ?? null);
            },
            onWarning: (warning) => LogWarning('[avatar-stage]', warning),
            onError: (error) => LogError('[avatar-stage] tick failed', error),
            onState: (state) => LogDebug('[avatar-stage] state', state?.expression?.key ?? null),
            onManifest: (resolved) => {
                if (cancelled) return;
                setManifestPoster(absoluteEngineUrl(posterUrlFromManifest(resolved)) || null);
                setWatermarked(isWatermarkedManifest(resolved));
            },
        })
            .then((result) => {
                if (cancelled) {
                    // Unmounted or switched to chat-only while hydrating: the
                    // stage must not outlive the effect that asked for it.
                    teardownAvatarStage(result.stage);
                    return;
                }
                stage = result.stage;
                registerStageHandle(entityId, stage);
                // The adapter sizes its canvas once, at mount. Keep the backing
                // store matched to the container so a mode change (side-by-side
                // → fullscreen) re-aligns the artboard instead of upscaling the
                // mount-time buffer (3-3 finding), and so HiDPI stays crisp.
                const canvas = container.querySelector('canvas');
                if (canvas) {
                    const dpr = hostDevicePixelRatio();
                    const sync = () => syncCanvasBackingStore(canvas, container, dpr);
                    sync();
                    if (typeof ResizeObserver === 'function') {
                        canvasObserver = new ResizeObserver(sync);
                        canvasObserver.observe(container);
                    } else if (typeof window !== 'undefined') {
                        window.addEventListener('resize', sync);
                        canvasObserver = /** @type {ResizeObserver} */ ({
                            disconnect: () => window.removeEventListener('resize', sync),
                        });
                    }
                }
                // Only now: the handle is live, so viseme frames reach the
                // reducer instead of filling the bounded hydration queue.
                unbindLipSync = registerLipSyncStage(entityId);
                setEntityAvatarState(entityId, result.snapshot);
                setManifestPoster(absoluteEngineUrl(posterUrlFromManifest(result.resolved)) || null);
                setWatermarked(isWatermarkedManifest(result.resolved));
                onHandle?.(stage);
                setStatus(STAGE_STATUS.READY);
                setStageStatus(STAGE_STATUS.READY, null);
            })
            .catch((error) => {
                if (cancelled) return;
                LogError('[avatar-stage] mount failed', error);
                setStatus(STAGE_STATUS.ERROR);
                setStageStatus(STAGE_STATUS.ERROR, error instanceof Error ? error.message : String(error));
            });

        return () => {
            cancelled = true;
            if (canvasObserver) {
                canvasObserver.disconnect();
                canvasObserver = null;
            }
            if (unbindLipSync) unbindLipSync();
            if (stage) {
                unregisterStageHandle(entityId, stage);
                teardownAvatarStage(stage);
                onHandle?.(null);
            }
            setStageStatus(STAGE_STATUS.IDLE, null);
        };
    }, [
        allowed,
        entityId,
        generation,
        onHandle,
        registerStageHandle,
        setEntityAvatarState,
        setStageStatus,
        unregisterStageHandle,
    ]);

    /**
     * WebGL context loss recovery (contract §5.2). `webglcontextlost` does not
     * bubble, but a capture listener on the mount container sees the adapter's
     * canvases; recreation goes through destroy + mount, i.e. the snapshot path.
     */
    useEffect(() => {
        const container = containerRef.current;
        if (!container) return undefined;
        const handleLost = (event) => {
            if (typeof event.preventDefault === 'function') event.preventDefault();
            LogWarning('[avatar-stage] WebGL context lost; recreating from snapshot');
            setGeneration((value) => value + 1);
        };
        container.addEventListener('webglcontextlost', handleLost, true);
        return () => container.removeEventListener('webglcontextlost', handleLost, true);
    }, [allowed]);

    /**
     * Backing-store re-sync on a layout change (phase 3-3).
     *
     * The adapter sizes its canvas only at `mount()`. The mount effect above does
     * not re-run on a stage-mode change (the instance must survive it), so a
     * side-by-side → fullscreen switch leaves a 419×422 bitmap under a 1384×905
     * CSS box unless the host re-sizes it — a stretched, cropped rig. This effect
     * runs after layout on every mode change and re-syncs over two frames (the
     * fixed-position surface can settle a frame late); the ResizeObserver in the
     * mount effect covers any other resize.
     */
    useEffect(() => {
        if (!allowed) return undefined;
        const container = containerRef.current;
        if (!container) return undefined;
        let frame = 0;
        const sync = () => {
            const canvas = container.querySelector('canvas');
            if (canvas) syncCanvasBackingStore(canvas, container, hostDevicePixelRatio());
        };
        frame = requestAnimationFrame(() => {
            sync();
            frame = requestAnimationFrame(sync);
        });
        return () => cancelAnimationFrame(frame);
    }, [allowed, mode]);

    // Zero-rendering baseline: no wrapper, no canvas, no placeholder.
    if (!allowed) return null;

    const placeholder = posterUrl || manifestPoster;

    return (
        <div className={`avatar-stage-host ${talking ? 'avatar-stage-host--talking' : ''} ${className}`.trim()}>
            <div
                ref={containerRef}
                className="avatar-stage-host-canvas"
                data-avatar-stage-entity={entityId}
            />
            {watermarked && (
                <span
                    className="avatar-stage-host-badge"
                    title={t('avatar:watermark.badgeTooltip')}
                >
                    {t('avatar:watermark.badge')}
                </span>
            )}
            {status !== STAGE_STATUS.READY && (
                <div className="avatar-stage-placeholder" aria-hidden={status === STAGE_STATUS.READY}>
                    {placeholder ? (
                        <img
                            className="avatar-stage-placeholder-poster"
                            src={placeholder}
                            alt=""
                            draggable={false}
                        />
                    ) : null}
                    {status === STAGE_STATUS.ERROR ? (
                        <span className="avatar-stage-placeholder-error">
                            {t('avatar:stage.unavailable')}
                        </span>
                    ) : (
                        <span className="avatar-stage-placeholder-spinner" role="status">
                            <span className="sr-only">{t('avatar:stage.loading')}</span>
                        </span>
                    )}
                </div>
            )}
        </div>
    );
};

/**
 * Ask for `prefers-reduced-motion` without assuming a DOM (Node tests import
 * this module's siblings, not the component, but be defensive anyway).
 *
 * @returns {boolean}
 */
function prefersReducedMotion() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
    } catch {
        return false;
    }
}

/**
 * Snapshot probe: fetches `GET /api/avatar/entities/:id/state` into the store so
 * the dock and the "+ Add appearance" affordance know the appearance count
 * BEFORE any stage exists — and so none of them has to infer it.
 *
 * Renders nothing at all. It is deliberately separate from the host: probing is
 * a read-only REST request, whereas the stage modes' zero-rendering guarantee
 * forbids creating any stage resources in `chat-only`.
 *
 * @param {Object} props
 * @param {string} props.entityId
 * @param {string} [props.surface] - probing is skipped on non-chat surfaces.
 */
export function AvatarStageProbe({ entityId, surface = 'chat' }) {
    const setEntityAvatarState = useAvatarStageStore((s) => s.setEntityAvatarState);
    const hasSnapshot = useAvatarStageStore(
        (s) => !!s.activeAppearanceByEntity[entityId],
    );

    useEffect(() => {
        if (!entityId || surface !== 'chat' || hasSnapshot) return undefined;
        let cancelled = false;
        getEntityAvatarState(entityId)
            .then((snapshot) => {
                if (!cancelled) setEntityAvatarState(entityId, snapshot);
            })
            .catch((error) => {
                // A missing/disabled avatar endpoint is not fatal: the UI simply
                // stays at zero appearances (chat-only + the quiet affordance).
                LogDebug('[avatar-stage] state probe failed', error);
            });
        return () => { cancelled = true; };
    }, [entityId, hasSnapshot, setEntityAvatarState, surface]);

    return null;
}

export default AvatarStageHost;
