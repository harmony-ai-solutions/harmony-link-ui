/**
 * Desktop lip-sync runtime (avatar 4-3): analyzer frames → visemes → stage.
 *
 * This is the glue between the host's only mouth-timing source (the shared TTS
 * `HTMLAudioElement`, analyzed by `rmsAnalyzer.js`), the pure classifier
 * (`visemeClassifier.js`) and the two consumers:
 *
 *   - the live stage, fed through `avatarStageStore.dispatchStageEvent` with the
 *     stage-local events the vendored reducer defines — `host/viseme`
 *     (`{viseme, amplitude}`) and `host/playback` (`{active, duration_ms}`).
 *     Desktop dispatches in-page, so the bridge is not involved; the event
 *     SHAPE is identical to the stage's own `stage.setSpeaking()` output, which
 *     is what keeps desktop and phone parity.
 *   - the host store feed (`speakingByEntity`), written EVERY frame with the
 *     smoothed amplitude envelope. Adapters that scale mouth openness by
 *     amplitude (Rive 6-1, VRM 7-1) read that stream.
 *
 * ── WHY TWO CHANNELS ──────────────────────────────────────────────────────
 *
 * The 4-3 contract is explicit: the VISEME event is transition-driven (never
 * per frame — the classifier's hysteresis already removes flicker, and a
 * duplicate event costs a reducer pass on every adapter tick), while the
 * AMPLITUDE envelope is continuous. So `host/viseme` fires only when the
 * confirmed viseme changes, and the store feed carries the per-frame envelope.
 * Consequence, by design: the stage reducer's `speaking.amplitude` holds the
 * value from the last transition, while a mouth that scales openness by
 * amplitude reads the store feed. The sheet adapter ignores both (no mouth
 * channel); Rive/VRM adapters take the feed.
 *
 * ── STUCK MOUTHS ──────────────────────────────────────────────────────────
 *
 * `end()` is the single exit: pause, `ended`, decoder `error`, an aborted load
 * (another note started / the source was unloaded) and teardown all converge
 * here. It stops the analyzer, resets the classifier (so a pending candidate
 * cannot resurface) and dispatches `{viseme:'sil', amplitude:0}` plus
 * `{active:false}` — the reducer's `host/playback false` clears the whole
 * speaking window. `end()` is idempotent, so a 4 Hz player notify storm cannot
 * spam events.
 */

import { envelopeStep, STAGE_LOCAL_EVENT_TYPE } from '@soulbitsai/avatar-stage';
import useAvatarStageStore from '../../store/avatarStageStore.js';
import { createRmsAnalyzer } from './rmsAnalyzer.js';
import { createVisemeClassifier, SILENCE_VISEME } from './visemeClassifier.js';

/**
 * The stage-local event names actually dispatched. Read from the vendored
 * package so the host can never drift from the reducer it feeds
 * (`host/viseme`, `host/playback` — NOT the spec's shorthand `stage/viseme`).
 */
export const LIP_SYNC_EVENTS = Object.freeze({
    VISEME: STAGE_LOCAL_EVENT_TYPE.HOST_VISEME,
    PLAYBACK: STAGE_LOCAL_EVENT_TYPE.HOST_PLAYBACK,
});

/**
 * Amplitude / envelope defaults. `gain` maps a typical speech RMS (~0.05–0.25)
 * onto the reducer's 0..1 mouth-opening range; the envelope keeps it from
 * chattering frame to frame.
 */
export const LIP_SYNC_DEFAULTS = Object.freeze({
    /** RMS at or below this is no audio at all. */
    noiseFloor: 0.01,
    /** Linear gain applied to (rms − noiseFloor). */
    gain: 5,
    /** Envelope attack (seconds to ~95% of a rising target). */
    attackMs: 40,
    /** Envelope release (a mouth closes slower than it opens). */
    releaseMs: 120,
    /** Never leave a speaking mouth fully shut. */
    floor: 0,
    /** Assumed frame interval for the first frame (no previous timestamp yet). */
    frameIntervalMs: 16,
});

/** Empty band vector used when a frame cannot carry one. */
const ZERO_BANDS = Object.freeze({ low: 0, midMid: 0, midHigh: 0, high: 0 });

/**
 * @param {unknown} value
 * @returns {number} clamped into 0..1
 */
function clamp01(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
    if (value <= 0) return 0;
    if (value >= 1) return 1;
    return value;
}

/**
 * Build one `host/viseme` event (the stage's own `setSpeaking()` shape).
 *
 * @param {string|null} viseme
 * @param {number} amplitude
 * @param {number} t - host-clock ms.
 * @returns {{type: string, payload: {viseme: string|null, amplitude: number}, t: number}}
 */
export function visemeEvent(viseme, amplitude, t) {
    return {
        type: LIP_SYNC_EVENTS.VISEME,
        payload: { viseme: viseme ?? null, amplitude: clamp01(amplitude) },
        t,
    };
}

/**
 * Build one `host/playback` event.
 *
 * @param {boolean} active
 * @param {number} [durationMs] - utterance length when known (sets the stage's
 *   self-closing `speaking.until` guard).
 * @param {number} [t]
 * @returns {{type: string, payload: {active: boolean, duration_ms?: number}, t: number}}
 */
export function playbackEvent(active, durationMs = 0, t = Date.now()) {
    /** @type {{active: boolean, duration_ms?: number}} */
    const payload = { active: active === true };
    if (Number.isFinite(durationMs) && durationMs > 0) payload.duration_ms = Math.round(durationMs);
    return { type: LIP_SYNC_EVENTS.PLAYBACK, payload, t };
}

/**
 * Create a lip-sync runtime. Everything browser-y is injected, so the whole
 * transition/speaking-state machine is testable in Node.
 *
 * @param {Object} [options]
 * @param {{start: (listener: Function) => boolean, stop: () => void,
 *   attach?: (element: object) => object, detach?: () => void}} [options.analyzer]
 * @param {{classify: (rms: number, bands: object) => {viseme: string, changed: boolean},
 *   reset: (viseme?: string) => void}} [options.classifier]
 * @param {(event: object) => void} [options.dispatch] - stage event sink.
 * @param {(speaking: {active: boolean, viseme: string, amplitude: number, t: number}) => void}
 *   [options.observe] - per-frame store sink.
 * @param {() => number} [options.now]
 * @param {Partial<typeof LIP_SYNC_DEFAULTS>} [options.tuning]
 * @returns {{
 *   attach: (element: object) => object|null,
 *   setPlayback: (playing: boolean, options?: {at?: number, durationMs?: number, reason?: string}) => boolean,
 *   begin: (options?: {at?: number, durationMs?: number}) => boolean,
 *   end: (options?: {at?: number, reason?: string}) => boolean,
 *   handleFrame: (frame: {rms: number, bands: object, t: number}) => ({viseme: string, amplitude: number, t: number}|null),
 *   getState: () => {active: boolean, viseme: string, amplitude: number},
 *   isActive: () => boolean,
 * }}
 */
export function createLipSyncRuntime(options = {}) {
    const config = { ...LIP_SYNC_DEFAULTS, ...(options.tuning ?? {}) };
    const analyzer = options.analyzer ?? null;
    const classifier = options.classifier ?? createVisemeClassifier();
    const dispatch = typeof options.dispatch === 'function' ? options.dispatch : () => {};
    const observe = typeof options.observe === 'function' ? options.observe : () => {};
    const now = typeof options.now === 'function' ? options.now : () => Date.now();
    const envelopeOptions = {
        attackMs: config.attackMs,
        releaseMs: config.releaseMs,
        floor: config.floor,
    };

    let active = false;
    /** @type {string} */
    let viseme = SILENCE_VISEME;
    let amplitude = 0;
    /** @type {number|null} */
    let lastFrameAt = null;
    /** @type {object|null} */
    let attachedElement = null;

    /**
     * Map a frame's RMS onto the reducer's 0..1 amplitude.
     *
     * @param {unknown} rms
     * @returns {number}
     */
    function amplitudeFor(rms) {
        const level = typeof rms === 'number' && Number.isFinite(rms) ? rms : 0;
        if (level <= config.noiseFloor) return 0;
        return clamp01((level - config.noiseFloor) * config.gain);
    }

    /**
     * Consume one analyzer frame. Only the CONFIRMED viseme is dispatched, and
     * only when it changed; the envelope goes out on every frame.
     *
     * @param {{rms: number, bands: object, t: number}} frame
     * @returns {{viseme: string, amplitude: number, t: number}|null} null when idle.
     */
    function handleFrame(frame) {
        if (!active) return null;
        const t = Number.isFinite(frame?.t) ? frame.t : now();
        const dtMs = lastFrameAt === null
            ? config.frameIntervalMs
            : Math.max(0, Math.min(200, t - lastFrameAt));
        lastFrameAt = t;

        amplitude = envelopeStep(amplitude, amplitudeFor(frame?.rms), dtMs, envelopeOptions);
        const result = classifier.classify(
            typeof frame?.rms === 'number' ? frame.rms : 0,
            frame?.bands ?? ZERO_BANDS,
        );
        viseme = result.viseme;
        if (result.changed) dispatch(visemeEvent(viseme, amplitude, t));
        observe({ active: true, viseme, amplitude, t });
        return { viseme, amplitude, t };
    }

    /**
     * Open a speaking window and start polling. Idempotent: a 4 Hz player
     * notify while the same note plays must not re-open the window.
     *
     * `durationMs` is passed through so the reducer can derive its own
     * `speaking.until` guard. It is 0 until the element has metadata, and the
     * reducer keeps the previous `until` in that case (its contract; the value
     * the engine estimated from `ENTITY_UTTERANCE` is a legitimate bound).
     *
     * @param {{at?: number, durationMs?: number}} [options]
     * @returns {boolean} true when a new window was opened.
     */
    function begin({ at, durationMs = 0 } = {}) {
        if (active) return false;
        const t = Number.isFinite(at) ? at : now();
        active = true;
        viseme = SILENCE_VISEME;
        amplitude = 0;
        lastFrameAt = null;
        classifier.reset(SILENCE_VISEME);
        dispatch(playbackEvent(true, durationMs, t));
        observe({ active: true, viseme: SILENCE_VISEME, amplitude: 0, t });
        analyzer?.start?.(handleFrame);
        return true;
    }

    /**
     * Close the speaking window: every stuck-mouth path funnels through here.
     *
     * @param {{at?: number, reason?: string}} [options]
     * @returns {boolean} true when an open window was closed.
     */
    function end({ at } = {}) {
        const wasActive = active;
        active = false;
        analyzer?.stop?.();
        classifier.reset(SILENCE_VISEME);
        const previous = viseme;
        viseme = SILENCE_VISEME;
        amplitude = 0;
        lastFrameAt = null;
        if (!wasActive) return false;

        const t = Number.isFinite(at) ? at : now();
        // `host/playback false` already clears the reducer's window; the extra
        // `sil` event keeps the transition log honest for adapters that only
        // read visemes (and for a store-only consumer).
        if (previous !== SILENCE_VISEME) dispatch(visemeEvent(SILENCE_VISEME, 0, t));
        dispatch(playbackEvent(false, 0, t));
        observe({ active: false, viseme: SILENCE_VISEME, amplitude: 0, t });
        return true;
    }

    return {
        /**
         * Attach the analyzer to a media element (created once, reused).
         *
         * @param {object} element
         * @returns {object|null}
         */
        attach(element) {
            if (!analyzer || typeof analyzer.attach !== 'function' || !element) return null;
            if (attachedElement === element) return attachedElement;
            try {
                const result = analyzer.attach(element);
                if (result?.attached === false) return null;
                attachedElement = element;
                return attachedElement;
            } catch {
                return null;
            }
        },

        /**
         * Playback lifecycle → speaking window (step 4). `playing === false`
         * covers pause, ended, decoder error and an aborted load.
         *
         * @param {boolean} playing
         * @param {{at?: number, durationMs?: number, reason?: string}} [options]
         * @returns {boolean}
         */
        setPlayback(playing, options = {}) {
            return playing ? begin(options) : end(options);
        },

        begin,
        end,
        handleFrame,

        /** Snapshot for tests and for a future amplitude-scaling consumer. */
        getState: () => ({ active, viseme, amplitude }),

        isActive: () => active,
    };
}

// ---------------------------------------------------------------------------
// Shared instance wiring (the audio service and the stage host use this)
// ---------------------------------------------------------------------------

/**
 * Entity ids whose stage is live. Viseme/amplitude events are only delivered
 * to mounted stages: `chat-only` stays zero-cost by contract.
 *
 * @type {Set<string>}
 */
const stageEntities = new Set();

/** @type {ReturnType<typeof createLipSyncRuntime>|null} */
let sharedRuntime = null;

/** @type {(() => void)|null} */
let playerSubscription = null;

/** @param {object} event */
function dispatchToStages(event) {
    if (stageEntities.size === 0) return;
    const store = useAvatarStageStore.getState();
    for (const entityId of stageEntities) {
        store.dispatchStageEvent(entityId, event);
    }
}

/**
 * Per-frame amplitude feed. Written only while a stage exists, so opening the
 * chat without an avatar costs nothing (the zero-rendering guarantee).
 *
 * @param {{active: boolean, viseme: string, amplitude: number, t: number}} speaking
 */
function observeSpeaking(speaking) {
    if (stageEntities.size === 0) return;
    const store = useAvatarStageStore.getState();
    for (const entityId of stageEntities) {
        store.setEntitySpeaking(entityId, speaking);
    }
}

/**
 * The process-wide runtime (one shared audio element ⇒ one stream).
 *
 * @returns {ReturnType<typeof createLipSyncRuntime>}
 */
export function getLipSyncRuntime() {
    if (sharedRuntime) return sharedRuntime;
    sharedRuntime = createLipSyncRuntime({
        analyzer: createRmsAnalyzer(),
        classifier: createVisemeClassifier(),
        dispatch: dispatchToStages,
        observe: observeSpeaking,
    });
    return sharedRuntime;
}

/**
 * Bind the shared chat audio player (audioPlayer.js) to lip sync. Called once,
 * from the player when it constructs its single element, so the analyzer can
 * never hook a different element.
 *
 * The player's state is the ONE source of playback truth: `playingMessageId`
 * is non-null only while the element is playing, so pause, `ended`, `error` and
 * an aborted load (`unloadCurrent`) all surface here as `playing: false`.
 * `drivesAvatar` says the loaded note is the entity's TTS — a user's own voice
 * note must not move the avatar's mouth.
 *
 * @param {{element?: object, subscribe?: (listener: Function) => (() => void)}} player
 * @returns {ReturnType<typeof createLipSyncRuntime>|null}
 */
export function attachSharedAudioPlayer(player) {
    if (!player || typeof player !== 'object') return null;
    try {
        const runtime = getLipSyncRuntime();
        if (player.element) runtime.attach(player.element);
        if (typeof player.subscribe === 'function' && !playerSubscription) {
            const unsubscribe = player.subscribe((state) => {
                const id = state?.playingMessageId;
                const playing = typeof id === 'string' && id !== '';
                const durationSeconds = state?.duration;
                sharedRuntime?.setPlayback(playing && state?.drivesAvatar === true, {
                    at: Date.now(),
                    durationMs: Number.isFinite(durationSeconds) && durationSeconds > 0
                        ? Math.round(durationSeconds * 1000)
                        : 0,
                });
            });
            playerSubscription = typeof unsubscribe === 'function' ? unsubscribe : () => {};
        }
        return runtime;
    } catch {
        // Lip sync is decoration: a failure here must never break playback.
        return null;
    }
}

/**
 * Mark an entity's stage as a lip-sync consumer. Call after the stage handle is
 * registered (not while hydrating: 60 Hz viseme frames would crowd the bounded
 * pending-event queue). A stage mounted mid-utterance is seeded from the live
 * window, so the first thing its adapters read is not a stale `sil`.
 *
 * @param {string} entityId
 * @returns {() => void} unbind
 */
export function registerLipSyncStage(entityId) {
    if (typeof entityId !== 'string' || entityId === '') return () => {};
    stageEntities.add(entityId);
    seedSpeaking(entityId);
    return () => unregisterLipSyncStage(entityId);
}

/**
 * Write the currently open window to one entity's feed (mount mid-utterance).
 *
 * @param {string} entityId
 */
function seedSpeaking(entityId) {
    if (!sharedRuntime?.isActive?.()) return;
    const state = sharedRuntime.getState();
    try {
        useAvatarStageStore.getState().setEntitySpeaking(entityId, {
            active: state.active,
            viseme: state.viseme,
            amplitude: state.amplitude,
            t: Date.now(),
        });
    } catch {
        /* the store is a best-effort mirror */
    }
}

/**
 * @param {string} entityId
 */
export function unregisterLipSyncStage(entityId) {
    stageEntities.delete(entityId);
    // A stage that goes away mid-utterance must not leave the flag behind.
    try {
        useAvatarStageStore.getState().clearEntitySpeaking(entityId);
    } catch {
        /* the store is a best-effort mirror */
    }
}

/**
 * Tear everything down (app teardown, tests). Idempotent.
 */
export function resetLipSync() {
    try {
        sharedRuntime?.end({});
    } catch {
        /* teardown is best-effort */
    }
    try {
        playerSubscription?.();
    } catch {
        /* ignore */
    }
    playerSubscription = null;
    sharedRuntime = null;
    stageEntities.clear();
}
