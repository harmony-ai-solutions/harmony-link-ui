/**
 * Phase 4-3 — analyzer front end under a stubbed Web Audio context.
 *
 * No real audio device and no browser: the context, the frame scheduler and the
 * clock are injected, which is exactly the seam the audio service uses in
 * production. What is pinned here is the part that is easy to get wrong:
 * one `createMediaElementSource` per element, the pass-through graph (audio must
 * not go silent), band bin mapping, and start/stop idempotence.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    bandEnergies,
    createRmsAnalyzer,
    DEFAULT_ANALYSIS_FFT_SIZE,
    DEFAULT_BAND_RANGES,
    rmsFromWaveform,
} from './rmsAnalyzer.js';

/** A byte time-domain buffer: 128 is silence. */
function byteWave(amplitude = 0, length = 1024) {
    const buffer = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) {
        buffer[i] = 128 + Math.round(Math.sin((i / length) * Math.PI * 2) * 128 * amplitude);
    }
    return buffer;
}

/**
 * Minimal `AudioContext` double. `spectrumAt` maps a bin index to a 0..255 value.
 */
function stubContext({ sampleRate = 48000, wave = () => 128, spectrumAt = () => 0 } = {}) {
    const calls = [];
    const analyser = {
        fftSize: 0,
        frequencyBinCount: 512,
        smoothingTimeConstant: 0,
        connect(node) { calls.push({ from: 'analyser', to: node }); },
        getByteTimeDomainData(buffer) {
            for (let i = 0; i < buffer.length; i += 1) buffer[i] = wave(i, buffer.length);
        },
        getByteFrequencyData(buffer) {
            for (let i = 0; i < buffer.length; i += 1) buffer[i] = spectrumAt(i, buffer.length);
        },
    };
    const destination = { name: 'destination' };
    const source = {
        connect(node) { calls.push({ from: 'source', to: node }); },
    };
    const context = {
        sampleRate,
        destination,
        analyser,
        source,
        calls,
        resumeCalls: 0,
        mediaElementSourceCalls: 0,
        createMediaElementSource(element) {
            context.mediaElementSourceCalls += 1;
            context.lastElement = element;
            return source;
        },
        createAnalyser() { return analyser; },
        resume() { context.resumeCalls += 1; return Promise.resolve(); },
        close() { context.closed = true; },
    };
    return context;
}

/** Deterministic frame scheduler double. */
function framePump() {
    const queue = [];
    const cancelled = [];
    const pump = {
        cancelled,
        requestFrame(callback) {
            queue.push(callback);
            return queue.length;
        },
        cancelFrame(handle) {
            cancelled.push(handle);
        },
        /** Run the oldest scheduled callback (if any). */
        runNext() {
            const callback = queue.shift();
            if (!callback) return false;
            callback(0);
            return true;
        },
        pending: () => queue.length,
    };
    return pump;
}

// ── pure helpers ───────────────────────────────────────────────────────────

test('rmsFromWaveform: silence is 0 and full scale is 1', () => {
    assert.equal(rmsFromWaveform(new Uint8Array(64).fill(128)), 0);
    const square = new Uint8Array(64);
    for (let i = 0; i < square.length; i += 1) square[i] = i % 2 === 0 ? 255 : 0;
    assert.ok(Math.abs(rmsFromWaveform(square) - 1) < 0.02);
    // A byte buffer is centred on 128: an all-zero buffer is full negative DC.
    assert.equal(rmsFromWaveform(new Uint8Array(64)), 1);
    assert.equal(rmsFromWaveform(null), 0);
    assert.equal(rmsFromWaveform(new Uint8Array(0)), 0);
    assert.ok(Math.abs(rmsFromWaveform(byteWave(0.5, 512)) - 0.3536) < 0.01);
});

test('bandEnergies maps bins into the four coarse bands', () => {
    const binCount = 512;
    const sampleRate = 48000; // binHz = 46.875
    const atBin = (bin) => {
        const data = new Uint8Array(binCount);
        data[bin] = 255;
        return data;
    };
    const low = bandEnergies(atBin(2), sampleRate); // ~94 Hz
    assert.ok(low.low > 0);
    assert.equal(low.midMid, 0);
    assert.equal(low.midHigh, 0);
    assert.equal(low.high, 0);

    const midHigh = bandEnergies(atBin(20), sampleRate); // ~937 Hz
    assert.ok(midHigh.midHigh > 0);
    assert.equal(midHigh.low, 0);
    assert.equal(midHigh.high, 0);

    const high = bandEnergies(atBin(80), sampleRate); // ~3750 Hz
    assert.ok(high.high > 0);
    assert.equal(high.low, 0);
    assert.equal(high.midHigh, 0);

    assert.deepEqual(
        bandEnergies(new Uint8Array(binCount), sampleRate),
        Object.fromEntries(Object.keys(DEFAULT_BAND_RANGES).map((key) => [key, 0])),
    );
    assert.deepEqual(bandEnergies(null, sampleRate), { low: 0, midMid: 0, midHigh: 0, high: 0 });
});

// ── analyzer lifecycle ─────────────────────────────────────────────────────

test('attach builds the pass-through graph once and reuses it', () => {
    const context = stubContext();
    const pump = framePump();
    const analyzer = createRmsAnalyzer({
        createContext: () => context,
        requestFrame: pump.requestFrame,
        cancelFrame: pump.cancelFrame,
    });
    const element = {};

    assert.deepEqual(analyzer.attach(element), { attached: true, reason: 'attached' });
    assert.equal(context.mediaElementSourceCalls, 1);
    assert.equal(context.analyser.fftSize, DEFAULT_ANALYSIS_FFT_SIZE);
    assert.equal(context.analyser.smoothingTimeConstant, 0.5);
    // source → analyser → destination: the element's only output path, so the
    // voice stays audible.
    assert.deepEqual(context.calls, [
        { from: 'source', to: context.analyser },
        { from: 'analyser', to: context.destination },
    ]);

    // A second analyzer on the same element must not call
    // createMediaElementSource again (it would throw in a real browser).
    const second = createRmsAnalyzer({
        createContext: () => stubContext(),
        requestFrame: pump.requestFrame,
        cancelFrame: pump.cancelFrame,
    });
    assert.deepEqual(second.attach(element), { attached: true, reason: 'attached' });
    assert.equal(context.mediaElementSourceCalls, 1);
});

test('attach degrades gracefully without a context or a hookable source', () => {
    const noContext = createRmsAnalyzer({ createContext: () => null });
    assert.equal(noContext.attach({}).attached, false);
    assert.equal(noContext.attach(null).attached, false);
    assert.equal(noContext.isAttached(), false);
    assert.equal(noContext.sample(), null);
    assert.equal(noContext.start(() => {}), false);

    const throwing = createRmsAnalyzer({
        createContext: () => {
            const context = stubContext();
            context.createMediaElementSource = () => { throw new Error('already attached'); };
            return context;
        },
    });
    assert.deepEqual(throwing.attach({}), { attached: false, reason: 'graph-unavailable' });
    assert.equal(throwing.isAttached(), false);
});

test('sample reads one frame from the analyser and normalises it', () => {
    const context = stubContext({
        wave: (index, length) => 128 + Math.round(Math.sin((index / length) * Math.PI * 2) * 64),
        spectrumAt: (bin) => (bin === 20 ? 255 : 0),
    });
    const analyzer = createRmsAnalyzer({
        createContext: () => context,
        requestFrame: () => 1,
        cancelFrame: () => {},
        now: () => 1234,
    });
    analyzer.attach({});

    const frame = analyzer.sample();
    assert.equal(frame.t, 1234);
    assert.ok(frame.rms > 0 && frame.rms < 1);
    assert.ok(frame.bands.midHigh > 0);
    assert.equal(frame.bands.low, 0);
});

test('start emits one frame per scheduled animation frame and stop halts it', () => {
    const context = stubContext({ wave: () => 160 });
    const pump = framePump();
    let clock = 5000;
    const analyzer = createRmsAnalyzer({
        createContext: () => context,
        requestFrame: pump.requestFrame,
        cancelFrame: pump.cancelFrame,
        now: () => (clock += 16),
    });
    analyzer.attach({});

    const frames = [];
    assert.equal(analyzer.start((frame) => frames.push(frame)), true);
    assert.equal(analyzer.isRunning(), true);
    assert.equal(context.resumeCalls, 1, 'start resumes a suspended context (best effort)');

    assert.equal(pump.runNext(), true);
    assert.equal(pump.runNext(), true);
    assert.equal(frames.length, 2);
    assert.ok(frames.every((frame) => frame.rms > 0));
    assert.deepEqual(Object.keys(frames[0].bands).sort(), ['high', 'low', 'midHigh', 'midMid']);

    analyzer.stop();
    assert.equal(analyzer.isRunning(), false);
    assert.ok(pump.cancelled.length >= 1);
    const emitted = frames.length;
    // The already-scheduled callback runs once more, but does not re-arm.
    pump.runNext();
    assert.equal(frames.length, emitted);
});

test('detach forgets the graph but never disconnects the audio path', () => {
    const context = stubContext();
    const analyzer = createRmsAnalyzer({
        createContext: () => context,
        requestFrame: () => 1,
        cancelFrame: () => {},
    });
    const element = {};
    analyzer.attach(element);
    analyzer.start(() => {});
    analyzer.detach();

    assert.equal(analyzer.isAttached(), false);
    assert.equal(analyzer.isRunning(), false);
    assert.equal(context.calls.length, 2, 'source → analyser → destination stays connected');

    // Re-attaching the same element reuses the cached graph (no second
    // createMediaElementSource, which would throw in a real browser).
    analyzer.attach(element);
    assert.equal(context.mediaElementSourceCalls, 1);
});
