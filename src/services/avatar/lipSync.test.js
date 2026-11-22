/**
 * Phase 4-3 — dispatch transitions, the amplitude feed and the speaking window.
 *
 * Two layers are pinned here:
 *
 *   - `createLipSyncRuntime` with a stubbed analyzer: only CONFIRMED viseme
 *     CHANGES reach the stage (`host/viseme`), the envelope reaches the store on
 *     every frame, and every stuck-mouth exit (pause, ended, decoder error,
 *     aborted load, teardown) converges on `sil` + `speaking.active = false`.
 *   - the real `attachSharedAudioPlayer` binding over the real store registry,
 *     driven by the player's own state (the transport events the shared
 *     `HTMLAudioElement` already surfaces).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import useAvatarStageStore from '../../store/avatarStageStore.js';
import {
    attachSharedAudioPlayer,
    createLipSyncRuntime,
    getLipSyncRuntime,
    LIP_SYNC_DEFAULTS,
    LIP_SYNC_EVENTS,
    playbackEvent,
    registerLipSyncStage,
    resetLipSync,
    unregisterLipSyncStage,
    visemeEvent,
} from './lipSync.js';

const AA = { low: 0.5, midMid: 0.2, midHigh: 0.15, high: 0.1 };
const O = { low: 0.2, midMid: 0.5, midHigh: 0.2, high: 0.1 };
const LOUD = 0.2;

/**
 * @param {object} [overrides] runtime options to override
 */
function harness(overrides = {}) {
    const events = [];
    const observed = [];
    /** @type {((frame: object) => void)|null} */
    let frameListener = null;
    const analyzer = {
        attaches: 0,
        starts: 0,
        stops: 0,
        attachedElement: null,
        attach(element) {
            this.attaches += 1;
            this.attachedElement = element;
            return { attached: true, reason: 'attached' };
        },
        start(listener) {
            this.starts += 1;
            frameListener = listener;
            return true;
        },
        stop() {
            this.stops += 1;
            frameListener = null;
        },
    };
    const runtime = createLipSyncRuntime({
        analyzer,
        dispatch: (event) => events.push(event),
        observe: (speaking) => observed.push(speaking),
        now: () => 1000,
        ...overrides,
    });
    return {
        runtime,
        events,
        observed,
        analyzer,
        emit: (frame) => frameListener?.(frame),
        visemes: () => events.filter((event) => event.type === LIP_SYNC_EVENTS.VISEME),
        playback: () => events.filter((event) => event.type === LIP_SYNC_EVENTS.PLAYBACK),
    };
}

// ── event names (parity with the vendored reducer) ─────────────────────────

test('the dispatched names are the vendored stage-local ones, not the spec shorthand', () => {
    // The 4-3 spec says `stage/viseme`; the vendored reducer — which the stage
    // actually runs — handles `host/viseme` and `host/playback`.
    assert.equal(LIP_SYNC_EVENTS.VISEME, 'host/viseme');
    assert.equal(LIP_SYNC_EVENTS.PLAYBACK, 'host/playback');
});

test('event builders clamp amplitude and only carry a real duration', () => {
    assert.deepEqual(visemeEvent('aa', 2, 5), {
        type: 'host/viseme',
        payload: { viseme: 'aa', amplitude: 1 },
        t: 5,
    });
    assert.deepEqual(visemeEvent(null, -1, 5).payload, { viseme: null, amplitude: 0 });
    assert.deepEqual(playbackEvent(true, 0, 7), {
        type: 'host/playback',
        payload: { active: true },
        t: 7,
    });
    assert.deepEqual(playbackEvent(true, 1500, 7).payload, { active: true, duration_ms: 1500 });
});

// ── transitions vs amplitude ───────────────────────────────────────────────

test('only confirmed viseme CHANGES dispatch a viseme event', () => {
    const { runtime, visemes, emit } = harness();
    runtime.begin({ at: 1000, durationMs: 2000 });
    assert.equal(runtime.isActive(), true);

    // Two frames of the same shape confirm `aa` (2-frame hysteresis).
    emit({ rms: LOUD, bands: AA, t: 1016 });
    assert.equal(visemes().length, 0);
    emit({ rms: LOUD, bands: AA, t: 1032 });
    assert.equal(visemes().length, 1);
    assert.equal(visemes()[0].payload.viseme, 'aa');

    // Steady frames dispatch nothing, however many there are.
    for (let i = 0; i < 20; i += 1) emit({ rms: LOUD, bands: AA, t: 1048 + i * 16 });
    assert.equal(visemes().length, 1);

    // A real change (two frames of O) dispatches exactly once more.
    emit({ rms: LOUD, bands: O, t: 1400 });
    emit({ rms: LOUD, bands: O, t: 1416 });
    assert.equal(visemes().length, 2);
    assert.equal(visemes()[1].payload.viseme, 'O');
});

test('the amplitude envelope is fed every frame, not only on transitions', () => {
    const { runtime, observed, visemes, emit } = harness();
    runtime.begin({ at: 1000 });

    emit({ rms: LOUD, bands: AA, t: 1016 });
    emit({ rms: LOUD, bands: AA, t: 1032 });
    emit({ rms: LOUD, bands: AA, t: 1048 });

    // begin() observed once, then one observation per frame.
    assert.equal(observed.length, 4);
    assert.equal(visemes().length, 1, 'three frames, one transition');

    const frames = observed.slice(1);
    assert.ok(frames.every((entry) => entry.active === true));
    assert.ok(frames.every((entry) => entry.viseme === 'aa' || entry.viseme === 'sil'));
    const [first, second, third] = frames.map((entry) => entry.amplitude);
    assert.ok(first > 0, 'a loud frame opens the mouth');
    assert.ok(second > first, 'the attack still rises on the second frame');
    assert.ok(third >= second - 1e-9, 'a steady target does not collapse the mouth');
    assert.ok(frames.every((entry) => entry.amplitude <= 1));
});

test('frames are ignored while no speaking window is open', () => {
    const { runtime, events, observed, emit } = harness();
    assert.equal(emit({ rms: LOUD, bands: AA, t: 1016 }), undefined);
    assert.equal(runtime.handleFrame({ rms: LOUD, bands: AA, t: 1016 }), null);
    assert.equal(events.length, 0);
    assert.equal(observed.length, 0);
});

test('amplitude and envelope constants are tunable', () => {
    const { runtime, observed, emit } = harness({
        tuning: { gain: 1, noiseFloor: 0.01, attackMs: 0, frameIntervalMs: 16 },
    });
    runtime.begin({ at: 1000 });
    emit({ rms: LOUD, bands: AA, t: 1016 });
    const frame = observed[observed.length - 1];
    assert.ok(Math.abs(frame.amplitude - (LOUD - 0.01)) < 1e-9);
    assert.ok(Object.isFrozen(LIP_SYNC_DEFAULTS));
});

// ── speaking window (step 4) ───────────────────────────────────────────────

test('begin opens the window once and announces it with host/playback', () => {
    const { runtime, playback, observed } = harness();
    assert.equal(runtime.begin({ at: 1000, durationMs: 2500 }), true);
    assert.deepEqual(playback(), [{
        type: 'host/playback',
        payload: { active: true, duration_ms: 2500 },
        t: 1000,
    }]);
    assert.deepEqual(observed[0], { active: true, viseme: 'sil', amplitude: 0, t: 1000 });

    // A 4 Hz player notify must not re-open the window.
    assert.equal(runtime.begin({ at: 1250, durationMs: 2500 }), false);
    assert.equal(playback().length, 1);
    assert.equal(observed.length, 1);
});

test('end closes the window, resets the classifier and is idempotent', () => {
    const { runtime, visemes, playback, emit, analyzer } = harness();
    runtime.begin({ at: 1000 });
    emit({ rms: LOUD, bands: AA, t: 1016 });
    emit({ rms: LOUD, bands: AA, t: 1032 });
    assert.equal(runtime.getState().viseme, 'aa');

    assert.equal(runtime.end({ at: 1100, reason: 'ended' }), true);
    assert.deepEqual(runtime.getState(), { active: false, viseme: 'sil', amplitude: 0 });
    assert.equal(analyzer.stops, 1);
    assert.equal(visemes().at(-1).payload.viseme, 'sil');
    assert.deepEqual(playback().at(-1).payload, { active: false });

    const eventsAfterEnd = visemes().length + playback().length;
    assert.equal(runtime.end({ at: 1200 }), false);
    assert.equal(visemes().length + playback().length, eventsAfterEnd);
    // A late frame cannot resurrect the mouth.
    assert.equal(emit({ rms: LOUD, bands: AA, t: 1216 }), undefined);
    assert.deepEqual(runtime.getState(), { active: false, viseme: 'sil', amplitude: 0 });
});

test('every stuck-mouth exit path closes the mouth (pause, ended, error, abort)', () => {
    for (const reason of ['pause', 'ended', 'error', 'abort']) {
        const { runtime, emit, visemes, playback } = harness();
        runtime.setPlayback(true, { at: 1000, durationMs: 800 });
        emit({ rms: LOUD, bands: O, t: 1016 });
        emit({ rms: LOUD, bands: O, t: 1032 });
        assert.equal(runtime.getState().viseme, 'O', `${reason}: precondition`);

        runtime.setPlayback(false, { at: 1100, reason });
        assert.equal(runtime.getState().active, false, `${reason}: not speaking`);
        assert.equal(runtime.getState().viseme, 'sil', `${reason}: mouth closed`);
        assert.equal(visemes().at(-1).payload.viseme, 'sil', `${reason}: sil dispatched`);
        assert.equal(playback().at(-1).payload.active, false, `${reason}: playback closed`);
    }
});

test('a rapid restart never leaves a stale viseme or a double window', () => {
    const { runtime, emit, playback } = harness();
    runtime.setPlayback(true, { at: 1000 });
    emit({ rms: LOUD, bands: AA, t: 1016 });
    emit({ rms: LOUD, bands: AA, t: 1032 });

    runtime.setPlayback(false, { at: 1100, reason: 'abort' });
    runtime.setPlayback(true, { at: 1110, durationMs: 500 });
    assert.deepEqual(runtime.getState(), { active: true, viseme: 'sil', amplitude: 0 });
    // A restart re-opens exactly one window: true, false, true.
    assert.deepEqual(playback().map((event) => event.payload.active), [true, false, true]);

    emit({ rms: LOUD, bands: O, t: 1126 });
    emit({ rms: LOUD, bands: O, t: 1142 });
    runtime.setPlayback(false, { at: 1200, reason: 'error' });
    assert.deepEqual(runtime.getState(), { active: false, viseme: 'sil', amplitude: 0 });
    assert.equal(playback().at(-1).payload.active, false);
});

// ── the audio-service binding (real store, real registry) ─────────────────

/** Reset every module-global the binding touches. */
function resetBinding() {
    resetLipSync();
    useAvatarStageStore.getState().unregisterStageHandle('e1');
    useAvatarStageStore.setState({ speakingByEntity: {}, stageStatus: 'idle' });
}

test('the shared player binding maps transport state onto speaking.active', () => {
    resetBinding();
    const dispatched = [];
    useAvatarStageStore.getState().registerStageHandle('e1', {
        dispatch: (event) => dispatched.push(event),
    });

    /** @type {((state: object) => void)|null} */
    let listener = null;
    const player = {
        element: { id: 'shared-audio' },
        subscribe(fn) {
            listener = fn;
            return () => { listener = null; };
        },
    };
    const runtime = attachSharedAudioPlayer(player);
    assert.ok(runtime, 'the binding returns the runtime');
    assert.equal(getLipSyncRuntime(), runtime, 'one shared runtime per window');

    // No stage ⇒ nothing written (chat-only stays zero-cost). The window still
    // opens/closes internally; it just has no consumer.
    assert.equal(typeof listener, 'function');
    listener({ playingMessageId: 'm1', duration: 2.5, drivesAvatar: true });
    assert.equal(useAvatarStageStore.getState().speakingByEntity.e1, undefined);
    assert.equal(dispatched.length, 0);
    listener({ playingMessageId: null, duration: 2.5, drivesAvatar: true });
    assert.equal(dispatched.length, 0);

    // Register the entity, then play: the window opens with the real duration.
    const unbind = registerLipSyncStage('e1');
    listener({ playingMessageId: 'm1', duration: 2.5, drivesAvatar: true });
    const speaking = useAvatarStageStore.getState().currentSpeakingFor('e1');
    assert.equal(speaking.active, true);
    assert.equal(speaking.viseme, 'sil');
    const opened = dispatched.find((event) => event.type === 'host/playback');
    assert.equal(opened.payload.active, true);
    assert.equal(opened.payload.duration_ms, 2500);

    // The throttled timeupdate tick does not re-open the window.
    const openedCount = dispatched.filter((event) => event.type === 'host/playback').length;
    listener({ playingMessageId: 'm1', duration: 2.5, drivesAvatar: true });
    assert.equal(dispatched.filter((event) => event.type === 'host/playback').length, openedCount);

    // Pause (and, identically, ended / decoder error / an aborted load: the
    // player reports all of them as "nothing is playing").
    listener({ playingMessageId: null, duration: 2.5, drivesAvatar: true });
    assert.equal(useAvatarStageStore.getState().currentSpeakingFor('e1').active, false);
    assert.equal(useAvatarStageStore.getState().currentSpeakingFor('e1').viseme, 'sil');
    assert.deepEqual(dispatched.at(-1), {
        type: 'host/playback',
        payload: { active: false },
        t: dispatched.at(-1).t,
    });

    // A user's own recording is loaded into the same element but must not move
    // the avatar's mouth.
    const closedCount = dispatched.length;
    listener({ playingMessageId: 'mine', duration: 1, drivesAvatar: false });
    assert.equal(useAvatarStageStore.getState().currentSpeakingFor('e1').active, false);
    assert.equal(dispatched.length, closedCount);

    unbind();
    assert.equal(useAvatarStageStore.getState().speakingByEntity.e1, undefined);
    resetBinding();
});

test('a stage mounted mid-utterance is seeded from the live window', () => {
    resetBinding();
    useAvatarStageStore.getState().registerStageHandle('e1', { dispatch: () => {} });
    /** @type {((state: object) => void)|null} */
    let listener = null;
    attachSharedAudioPlayer({
        element: { id: 'shared-audio' },
        subscribe(fn) {
            listener = fn;
            return () => { listener = null; };
        },
    });
    listener({ playingMessageId: 'm1', duration: 2, drivesAvatar: true });
    assert.equal(useAvatarStageStore.getState().speakingByEntity.e1, undefined);

    // Switching avatar mode on mid-note must not show a closed mouth.
    registerLipSyncStage('e1');
    const speaking = useAvatarStageStore.getState().currentSpeakingFor('e1');
    assert.equal(speaking.active, true);
    assert.equal(speaking.viseme, 'sil');
    assert.equal(typeof speaking.t, 'number');

    unregisterLipSyncStage('e1');
    listener({ playingMessageId: null, duration: 2, drivesAvatar: true });
    resetBinding();
});

test('unregister/then re-register follows the stage lifecycle', () => {
    resetBinding();
    const delivered = [];
    useAvatarStageStore.getState().registerStageHandle('e1', {
        dispatch: (event) => delivered.push(event),
    });
    registerLipSyncStage('e1');
    const runtime = getLipSyncRuntime();
    runtime.begin({ at: 1000 });
    assert.equal(delivered.length, 1);

    unregisterLipSyncStage('e1');
    runtime.end({ at: 1100 });
    assert.equal(delivered.length, 1, 'a torn-down stage receives nothing');
    assert.equal(useAvatarStageStore.getState().speakingByEntity.e1, undefined);
    resetBinding();
});
