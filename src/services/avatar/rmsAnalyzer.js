/**
 * RMS / band analyzer for the host's shared TTS audio element (avatar 4-3).
 *
 * Desktop plays every voice note through ONE shared `HTMLAudioElement`
 * (`services/chat/audioPlayer.js`) — AI TTS and the user's own recordings alike.
 * This module is the lip-sync *producer's* front end: it taps that element with
 * a Web Audio graph and emits, once per animation frame while speaking,
 *
 *   { rms: 0..1, bands: { low, midMid, midHigh, high }, t: hostClockMs }
 *
 * ── GRAPH RULES (why the code looks the way it does) ──────────────────────
 *
 * 1. **`createMediaElementSource` may be called ONCE per element per context.**
 *    A second call throws `InvalidStateError`, and a re-created analyzer (Vite
 *    HMR, a remount, a second caller) must not blow up the chat. So the graph is
 *    cached in a module-level `WeakMap` keyed by the element: every analyzer
 *    instance attaches to the same nodes, and `attach()` reports
 *    `{attached:false, reason:'already-attached'}` instead of throwing.
 *
 * 2. **The graph must stay connected to `destination`.** A
 *    `MediaElementSource` REPLACES the element's default output: connecting it
 *    only to an analyser would make the TTS silent. The chain is therefore
 *    `source → analyser → destination`, and `detach()` only stops the polling
 *    loop — it never disconnects, because disconnecting would mute the voice.
 *    (Same-origin audio only: the chat plays `blob:` object URLs, so the
 *    element is never tainted by CORS; a cross-origin source would be silenced
 *    by the analyzer instead.)
 *
 * 3. **Resume is the playback path's job.** Creating an `AudioContext` outside
 *    a user gesture leaves it `suspended` (all-zero samples ⇒ `sil`, the safe
 *    fallback). `start()` makes a best-effort `resume()` because the only call
 *    site is the shared player's `play` event, which always follows the user's
 *    tap or an autoplay the browser already allowed. No extra gesture handling
 *    lives here.
 *
 * Everything that touches a browser API is injectable (`createContext`,
 * `requestFrame`, `cancelFrame`, `now`), so the module is exercised under
 * `node --test` with a stubbed context and no audio device.
 */

/** Analyser FFT size (4-3 spec: 1024 → 512 frequency bins, ~46 Hz per bin). */
export const DEFAULT_ANALYSIS_FFT_SIZE = 1024;

/** Light smoothing: raw speech RMS is already jittery; the envelope smooths further. */
export const DEFAULT_SMOOTHING_TIME_CONSTANT = 0.5;

/**
 * Coarse formant bands in Hz. The classifier only needs four gross regions;
 * calibration on real voices happens through `visemeClassifier.js` tunables.
 *
 * @type {Readonly<{low: readonly [number, number], midMid: readonly [number, number],
 *   midHigh: readonly [number, number], high: readonly [number, number]}>}
 */
export const DEFAULT_BAND_RANGES = Object.freeze({
    low: Object.freeze([60, 260]),
    midMid: Object.freeze([260, 800]),
    midHigh: Object.freeze([800, 1800]),
    high: Object.freeze([1800, 4500]),
});

/** Sample rate assumed when a stubbed context cannot report one. */
const FALLBACK_SAMPLE_RATE = 48000;

/**
 * Graphs already created per element (see rule 1 in the module docs).
 *
 * @type {WeakMap<object, {context: object, source: object, analyser: object}>}
 */
const audioGraphs = new WeakMap();

/**
 * Root-mean-square level of a byte time-domain window (the buffer
 * `AnalyserNode.getByteTimeDomainData` fills: 128 is silence).
 *
 * @param {ArrayLike<number>|null|undefined} timeData
 * @returns {number} 0..1
 */
export function rmsFromWaveform(timeData) {
    const length = timeData?.length ?? 0;
    if (length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < length; i += 1) {
        const value = ((timeData[i] ?? 128) - 128) / 128;
        sum += value * value;
    }
    const rms = Math.sqrt(sum / length);
    if (!Number.isFinite(rms)) return 0;
    return rms < 0 ? 0 : rms > 1 ? 1 : rms;
}

/**
 * Mean magnitude (0..1) of each coarse band in a byte frequency window
 * (`getByteFrequencyData`; 255 = full scale).
 *
 * @param {ArrayLike<number>|null|undefined} frequencyData
 * @param {number} sampleRate
 * @param {typeof DEFAULT_BAND_RANGES} [bandRanges]
 * @returns {{low: number, midMid: number, midHigh: number, high: number}}
 */
export function bandEnergies(frequencyData, sampleRate, bandRanges = DEFAULT_BAND_RANGES) {
    /** @type {{low: number, midMid: number, midHigh: number, high: number}} */
    const bands = { low: 0, midMid: 0, midHigh: 0, high: 0 };
    const binCount = frequencyData?.length ?? 0;
    const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : FALLBACK_SAMPLE_RATE;
    if (binCount === 0) return bands;

    // getByteFrequencyData covers 0..Nyquist in `binCount` bins.
    const binHz = rate / (2 * binCount);
    if (!Number.isFinite(binHz) || binHz <= 0) return bands;

    for (const key of /** @type {const} */ (['low', 'midMid', 'midHigh', 'high'])) {
        const range = bandRanges?.[key];
        if (!Array.isArray(range) || range.length < 2) continue;
        const start = Math.max(0, Math.floor(range[0] / binHz));
        const end = Math.min(binCount - 1, Math.ceil(range[1] / binHz));
        let sum = 0;
        let count = 0;
        for (let bin = start; bin <= end; bin += 1) {
            sum += (frequencyData[bin] ?? 0) / 255;
            count += 1;
        }
        bands[key] = count > 0 ? sum / count : 0;
    }
    return bands;
}

/**
 * The real `AudioContext` constructor, or `null` outside a browser.
 *
 * @returns {object|null}
 */
function defaultCreateContext() {
    const globalScope = typeof globalThis !== 'undefined' ? globalThis : undefined;
    const Ctor = globalScope?.AudioContext ?? globalScope?.webkitAudioContext;
    if (typeof Ctor !== 'function') return null;
    try {
        return new Ctor();
    } catch {
        return null;
    }
}

/**
 * Default frame scheduler: `requestAnimationFrame` where it exists (browsers),
 * a 16 ms timer otherwise (tests / exotic runtimes).
 *
 * @param {(timestamp?: number) => void} callback
 * @returns {unknown} handle
 */
function defaultRequestFrame(callback) {
    if (typeof globalThis?.requestAnimationFrame === 'function') {
        return globalThis.requestAnimationFrame(callback);
    }
    return setTimeout(() => callback(Date.now()), 16);
}

/**
 * Default frame canceller matching `defaultRequestFrame`.
 *
 * @param {unknown} handle
 */
function defaultCancelFrame(handle) {
    if (handle == null) return;
    if (typeof globalThis?.cancelAnimationFrame === 'function'
        && typeof globalThis?.requestAnimationFrame === 'function'
        && typeof handle === 'number') {
        globalThis.cancelAnimationFrame(handle);
        return;
    }
    clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (handle));
}

/**
 * Build (or reuse) the Web Audio graph for one media element.
 *
 * @param {object} element - the shared `HTMLAudioElement`.
 * @param {{fftSize: number, smoothingTimeConstant: number, createContext: () => object|null}} config
 * @returns {{context: object, source: object, analyser: object}|null}
 */
function getAudioGraph(element, config) {
    if (!element || typeof element !== 'object') return null;
    const existing = audioGraphs.get(element);
    if (existing) return existing;

    const context = config.createContext();
    if (!context || typeof context.createMediaElementSource !== 'function') {
        try {
            context?.close?.();
        } catch {
            /* closing is best-effort */
        }
        return null;
    }

    try {
        const source = context.createMediaElementSource(element);
        const analyser = typeof context.createAnalyser === 'function' ? context.createAnalyser() : null;
        if (!source || !analyser) return null;
        analyser.fftSize = config.fftSize;
        analyser.smoothingTimeConstant = config.smoothingTimeConstant;
        // Pass-through: the analyser must not swallow the voice (graph rule 2).
        source.connect(analyser);
        analyser.connect(context.destination);
        const graph = { context, source, analyser };
        audioGraphs.set(element, graph);
        return graph;
    } catch {
        // Already attached by another module instance, a closed context, or a
        // context that refuses the element: lip sync degrades to `sil`.
        try {
            context.close?.();
        } catch {
            /* ignore */
        }
        return null;
    }
}

/**
 * Create an analyzer bound to a media element.
 *
 * Lifecycle: `attach(element)` once → `start(listener)` while playing →
 * `stop()` on pause/end → `detach()` on teardown. Every method is idempotent
 * and never throws.
 *
 * @param {Object} [options]
 * @param {number} [options.fftSize]
 * @param {number} [options.smoothingTimeConstant]
 * @param {typeof DEFAULT_BAND_RANGES} [options.bandRanges]
 * @param {() => object|null} [options.createContext] - injectable (`AudioContext` factory).
 * @param {(callback: (timestamp?: number) => void) => unknown} [options.requestFrame]
 * @param {(handle: unknown) => void} [options.cancelFrame]
 * @param {() => number} [options.now] - host clock for the emitted `t`.
 * @returns {{
 *   attach: (element: object) => {attached: boolean, reason: string},
 *   detach: () => void,
 *   start: (listener: (frame: {rms: number, bands: object, t: number}) => void) => boolean,
 *   stop: () => void,
 *   sample: () => {rms: number, bands: object, t: number}|null,
 *   isAttached: () => boolean,
 *   isRunning: () => boolean,
 * }}
 */
export function createRmsAnalyzer(options = {}) {
    const config = {
        fftSize: Number.isFinite(options.fftSize) && options.fftSize > 0
            ? Math.floor(options.fftSize)
            : DEFAULT_ANALYSIS_FFT_SIZE,
        smoothingTimeConstant: Number.isFinite(options.smoothingTimeConstant)
            ? options.smoothingTimeConstant
            : DEFAULT_SMOOTHING_TIME_CONSTANT,
        bandRanges: options.bandRanges ?? DEFAULT_BAND_RANGES,
        createContext: typeof options.createContext === 'function'
            ? options.createContext
            : defaultCreateContext,
        requestFrame: typeof options.requestFrame === 'function'
            ? options.requestFrame
            : defaultRequestFrame,
        cancelFrame: typeof options.cancelFrame === 'function'
            ? options.cancelFrame
            : defaultCancelFrame,
        now: typeof options.now === 'function' ? options.now : () => Date.now(),
    };

    /** @type {{context: object, source: object, analyser: object}|null} */
    let graph = null;
    /** @type {object|null} */
    let element = null;
    /** @type {((frame: {rms: number, bands: object, t: number}) => void)|null} */
    let listener = null;
    /** @type {unknown} */
    let frameHandle = null;
    /** @type {Uint8Array|null} */
    let timeData = null;
    /** @type {Uint8Array|null} */
    let frequencyData = null;

    /** Read one frame from the live graph (no scheduling side effects). */
    function sample() {
        if (!graph) return null;
        const { analyser, context } = graph;
        const timeLength = typeof analyser.fftSize === 'number' && analyser.fftSize > 0
            ? analyser.fftSize
            : config.fftSize;
        const frequencyLength = typeof analyser.frequencyBinCount === 'number' && analyser.frequencyBinCount > 0
            ? analyser.frequencyBinCount
            : Math.max(1, Math.floor(timeLength / 2));
        if (!timeData || timeData.length !== timeLength) timeData = new Uint8Array(timeLength);
        if (!frequencyData || frequencyData.length !== frequencyLength) {
            frequencyData = new Uint8Array(frequencyLength);
        }
        analyser.getByteTimeDomainData(timeData);
        analyser.getByteFrequencyData(frequencyData);
        const sampleRate = Number.isFinite(context?.sampleRate) && context.sampleRate > 0
            ? context.sampleRate
            : FALLBACK_SAMPLE_RATE;
        return {
            rms: rmsFromWaveform(timeData),
            bands: bandEnergies(frequencyData, sampleRate, config.bandRanges),
            t: config.now(),
        };
    }

    /** Poll one frame and re-arm; stops silently if something tore down. */
    function tick() {
        frameHandle = null;
        if (!listener) return;
        let frame = null;
        try {
            frame = sample();
        } catch {
            frame = null;
        }
        if (frame && listener) listener(frame);
        schedule();
    }

    /** Arm the next animation frame (idempotent). */
    function schedule() {
        if (!listener || frameHandle != null) return;
        frameHandle = config.requestFrame(tick);
    }

    /**
     * Stop emitting (the graph remains attached). Closure function, not a
     * method, so it keeps working when the API is destructured.
     */
    function stop() {
        listener = null;
        if (frameHandle != null) {
            try {
                config.cancelFrame(frameHandle);
            } catch {
                /* cancelling is best-effort */
            }
            frameHandle = null;
        }
    }

    /**
     * Begin emitting one frame per animation frame.
     *
     * @param {(frame: {rms: number, bands: object, t: number}) => void} nextListener
     * @returns {boolean} false when no graph is attached.
     */
    function start(nextListener) {
        if (!graph || typeof nextListener !== 'function') return false;
        listener = nextListener;
        // Best-effort resume: this runs inside the shared player's `play`
        // path, which follows the user's gesture (module docs, rule 3).
        try {
            const resumed = graph.context?.resume?.();
            if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {});
        } catch {
            /* a suspended context simply yields silence */
        }
        schedule();
        return true;
    }

    return {
        /**
         * Attach to the shared media element (graph created once, reused).
         *
         * @param {object} nextElement
         * @returns {{attached: boolean, reason: string}}
         */
        attach(nextElement) {
            if (!nextElement || typeof nextElement !== 'object') {
                return { attached: false, reason: 'no-element' };
            }
            if (graph && element === nextElement) return { attached: true, reason: 'attached' };
            element = nextElement;
            graph = getAudioGraph(nextElement, config);
            if (!graph) return { attached: false, reason: 'graph-unavailable' };
            return { attached: true, reason: 'attached' };
        },

        /**
         * Stop polling and forget the graph reference. The nodes stay connected
         * on purpose: they are the element's only output path, so disconnecting
         * would mute the voice.
         */
        detach() {
            stop();
            graph = null;
            element = null;
            timeData = null;
            frequencyData = null;
        },

        start,
        stop,
        sample,

        isAttached: () => graph !== null,
        isRunning: () => listener !== null,
    };
}
