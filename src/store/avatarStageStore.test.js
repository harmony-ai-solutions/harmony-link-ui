import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CAPABILITY_FLAGS,
    hasAdapter,
    resolveStageMode,
    stageTransitionAction,
} from '@soulbitsai/avatar-stage';
import {
    CAPABILITY_FLAG_SNAPSHOT,
    MODE_RESOLUTION_CASES,
    MODE_SWITCHER_CASES,
    STAGE_TRANSITION_CASES,
} from '@soulbitsai/avatar-stage/testdata';
import useAvatarStageStore from './avatarStageStore.js';
import {
    appearanceCountOf,
    AVATAR_STAGE_STORAGE_KEY,
    buildStageManifest,
    clampPanelWidth,
    loadAvatarPreferences,
    modeTransitionAction,
    normalizeAvatarStateSnapshot,
    persistAvatarPreferences,
    pickStageAppearance,
    posterUrlFromManifest,
    resolveDockState,
    resolveEntityStageMode,
    shouldMountStage,
} from './avatarStageUtils.js';
import { expressionChipView } from './avatarStageEvents.js';
import {
    mountAvatarStage,
    reloadAvatarStageAppearance,
    teardownAvatarStage,
} from '../components/avatar/avatarStageController.js';

// ── helpers ────────────────────────────────────────────────────────────────

/** Put the store into a clean, known state (zustand state is module-global). */
function resetStore(patch = {}) {
    useAvatarStageStore.setState({
        modeByEntity: {},
        avatarsOff: false,
        previousModeByEntity: {},
        activeAppearanceByEntity: {},
        currentExpressionByEntity: {},
        speakingByEntity: {},
        stageStatus: 'idle',
        stageError: null,
        ...patch,
    });
}

/** In-memory Storage double. */
function fakeStorage(initial = {}) {
    const data = new Map(Object.entries(initial));
    return {
        getItem: (key) => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => { data.set(key, String(value)); },
        removeItem: (key) => { data.delete(key); },
        _data: data,
    };
}

/** Appearance binding shaped like `CharacterAppearanceSync`. */
const appearance = (id, libraryItemId = `lib-${id}`) => ({
    id,
    library_item_id: libraryItemId,
    label: `Appearance ${id}`,
    is_active: id === 'a1' ? 1 : 0,
});

/** `GET /api/avatar/entities/:id/state` body. */
const stateBody = (entityId, appearances = [appearance('a1'), appearance('a2')]) => ({
    entity_id: entityId,
    current_expression: { key: 'joy', intensity: 0.8 },
    active_appearance: appearances[0] ?? null,
    available_appearances: appearances,
    expression_set_ref: { set: 'core', registry: true, presences: [] },
});

/** `GET /api/avatar/library/:id/manifest` body. */
const resolvedManifest = (libraryItemId = 'lib-a1') => ({
    library_item_id: libraryItemId,
    name: 'Sheet avatar',
    variant: 'sheet',
    manifest: {
        background_token: 'studio',
        entries: {
            neutral: { poster: '/api/avatar/assets/neutral/poster', sources: [] },
            joy: { poster: '/api/avatar/assets/joy/poster', sources: [] },
        },
    },
    assets: [
        { id: 'neutral', url: '/api/avatar/assets/neutral', poster_url: '/api/avatar/assets/neutral/poster', kind: 'still', mime: 'image/png' },
    ],
});

/** Recording stage double that satisfies the `StageHandle` shape. */
function fakeStage() {
    const calls = [];
    return {
        calls,
        applied: null,
        started: false,
        destroyed: false,
        dispatch(event) { calls.push(['dispatch', event]); },
        applySnapshot(snapshot) { calls.push(['snapshot', snapshot]); this.applied = snapshot; },
        start() { calls.push(['start']); this.started = true; },
        snapshot() { return {}; },
        destroy() { calls.push(['destroy']); this.destroyed = true; },
    };
}

// ── 1. mode resolution: the shared table, through OUR store ────────────────

test('resolveStageMode matches every shared MODE_RESOLUTION_CASES row (and its reason)', () => {
    for (const testCase of MODE_RESOLUTION_CASES) {
        const preferences = {
            modeByEntity: testCase.storedPreference ? { e1: testCase.storedPreference } : {},
            avatarsOff: testCase.avatarsOff,
        };
        assert.equal(
            resolveEntityStageMode(preferences, 'e1', testCase.appearanceCount),
            testCase.expected,
            `${testCase.id}: resolved mode`,
        );

        // And through the live store action (not just the pure helper).
        resetStore(preferences);
        assert.equal(
            useAvatarStageStore.getState().resolveStageMode('e1', testCase.appearanceCount),
            testCase.expected,
            `${testCase.id}: store resolution`,
        );
        const detailed = useAvatarStageStore.getState()
            .resolveStageModeDetailed('e1', testCase.appearanceCount);
        assert.equal(detailed.mode, testCase.expected, `${testCase.id}: detailed mode`);
        assert.equal(detailed.reason, testCase.reason, `${testCase.id}: detailed reason`);
    }
    resetStore();
});

test('transition table matches every shared STAGE_TRANSITION_CASES row', () => {
    for (const testCase of STAGE_TRANSITION_CASES) {
        assert.equal(modeTransitionAction(testCase.from, testCase.to), testCase.expected, testCase.id);
        assert.equal(stageTransitionAction(testCase.from, testCase.to), testCase.expected, testCase.id);
    }
});

test('lazy lifecycle simulation: create only on stage entry, teardown only on exit', () => {
    for (const testCase of STAGE_TRANSITION_CASES) {
        /** An instance exists exactly when `from` is a stage mode. */
        let instance = testCase.from === 'chat-only' ? null : fakeStage();
        const action = modeTransitionAction(testCase.from, testCase.to);

        if (action === 'create') instance = fakeStage();
        if (action === 'teardown') {
            instance.destroy();
            instance = null;
        }

        const wantsStage = testCase.to !== 'chat-only';
        assert.equal(!!instance, wantsStage, `${testCase.id}: instance presence`);
        if (action === 'none') {
            assert.equal(instance?.destroyed === true, false, `${testCase.id}: untouched instance`);
        }
        if (wantsStage) assert.equal(instance.destroyed, false, `${testCase.id}: live instance`);
    }

    // The zero-rendering baseline: nothing is ever created for chat-only.
    assert.equal(modeTransitionAction('chat-only', 'chat-only'), 'none');
    assert.equal(shouldMountStage({ mode: 'chat-only', avatarsOff: false, appearanceCount: 3 }), false);
});

test('dock visibility/enabled matches every shared MODE_SWITCHER_CASES row', () => {
    for (const testCase of MODE_SWITCHER_CASES) {
        const dock = resolveDockState({
            appearanceCount: testCase.appearanceCount,
            avatarsOff: testCase.avatarsOff,
            context: testCase.context,
        });
        assert.equal(dock.visible, testCase.expectedVisible, `${testCase.id}: visible`);
        assert.equal(dock.enabled, testCase.expectedEnabled, `${testCase.id}: enabled`);
    }
});

test('capability registry matches the pinned snapshot (ids/phases/placement)', () => {
    const strip = CAPABILITY_FLAGS.map(({ id, phase, modes, status }) => ({ id, phase, modes, status }));
    assert.deepEqual(strip, CAPABILITY_FLAG_SNAPSHOT.map(({ id, phase, modes, status }) => ({ id, phase, modes, status })));
    // The retired `stream variant` flag must not come back.
    assert.equal(CAPABILITY_FLAGS.some((flag) => flag.id === 'stream'), false);
});

// ── 2. store preferences + persistence ────────────────────────────────────

test('setMode stores a valid mode, ignores junk, and remembers the previous mode', () => {
    resetStore();
    const store = useAvatarStageStore.getState();

    assert.equal(store.setMode('e1', 'side-by-side'), true);
    assert.equal(useAvatarStageStore.getState().modeByEntity.e1, 'side-by-side');

    assert.equal(useAvatarStageStore.getState().setMode('e1', 'stream'), false);
    assert.equal(useAvatarStageStore.getState().modeByEntity.e1, 'side-by-side');

    assert.equal(useAvatarStageStore.getState().setMode('e1', 'fullscreen'), true);
    assert.equal(useAvatarStageStore.getState().previousModeByEntity.e1, 'side-by-side');
    resetStore();
});

test('setAvatarsOff overrides the mode without rewriting the stored preference', () => {
    resetStore({ modeByEntity: { e1: 'fullscreen' } });
    useAvatarStageStore.getState().setAvatarsOff(true);

    assert.equal(useAvatarStageStore.getState().avatarsOff, true);
    assert.equal(useAvatarStageStore.getState().modeByEntity.e1, 'fullscreen');
    assert.equal(useAvatarStageStore.getState().resolveStageMode('e1', 3), 'chat-only');

    useAvatarStageStore.getState().setAvatarsOff(false);
    assert.equal(useAvatarStageStore.getState().resolveStageMode('e1', 3), 'fullscreen');
    resetStore();
});

test('exitFullscreen returns to the previous mode (ESC path)', () => {
    resetStore();
    useAvatarStageStore.getState().setMode('e1', 'side-by-side');
    useAvatarStageStore.getState().setMode('e1', 'fullscreen');

    assert.equal(useAvatarStageStore.getState().exitFullscreen('e1'), 'side-by-side');
    assert.equal(useAvatarStageStore.getState().modeByEntity.e1, 'side-by-side');
    resetStore();
});

test('preferences persist and survive a reload; untrusted values are dropped', () => {
    const storage = fakeStorage();
    persistAvatarPreferences({ modeByEntity: { e1: 'fullscreen' }, avatarsOff: true }, storage);
    assert.ok(storage.getItem(AVATAR_STAGE_STORAGE_KEY));

    assert.deepEqual(loadAvatarPreferences(storage), {
        modeByEntity: { e1: 'fullscreen' },
        avatarsOff: true,
    });

    const tampered = fakeStorage({
        [AVATAR_STAGE_STORAGE_KEY]: JSON.stringify({
            modeByEntity: { e1: 'FULLSCREEN', e2: '', e3: 'side-by-side' },
            avatarsOff: 'yes',
        }),
    });
    assert.deepEqual(loadAvatarPreferences(tampered), {
        modeByEntity: { e3: 'side-by-side' },
        avatarsOff: false,
    });

    const broken = fakeStorage({ [AVATAR_STAGE_STORAGE_KEY]: '{not json' });
    assert.deepEqual(loadAvatarPreferences(broken), { modeByEntity: {}, avatarsOff: false });
});

// ── 3. lazy lifecycle + snapshot seeding (controller) ─────────────────────

test('the sheet variant is registered by importing the controller', () => {
    // Regression guard: without the side-effect import, createStage({variant:
    // "sheet"}) would throw `adapter_not_registered` at the first mount.
    assert.equal(hasAdapter('sheet'), true);
});

test('mountAvatarStage creates once, seeds from the state endpoint, then starts', async () => {
    const created = [];
    const stage = fakeStage();
    const order = [];
    let stateFetches = 0;
    let manifestFetches = 0;

    const result = await mountAvatarStage({
        entityId: 'e1',
        container: { tagName: 'DIV' },
        fetchState: async (entityId) => {
            stateFetches += 1;
            return stateBody(entityId);
        },
        fetchManifest: async (libraryItemId) => {
            manifestFetches += 1;
            return resolvedManifest(libraryItemId);
        },
        createStageImpl: async (options) => {
            order.push('create');
            created.push(options);
            return stage;
        },
        onManifest: () => order.push('manifest'),
    });

    assert.equal(created.length, 1, 'exactly one stage instance');
    assert.equal(stateFetches, 1, 'seeded from GET .../state');
    assert.equal(manifestFetches, 1, 'manifest resolved for the active appearance');
    assert.equal(created[0].variant, 'sheet');
    assert.equal(created[0].canvas.tagName, 'DIV');
    assert.equal(created[0].transitionBudget, 'desktop');
    assert.equal(created[0].manifest.id, 'a1');
    assert.equal(created[0].manifest.variant, 'sheet');
    assert.equal(created[0].manifest.library_item_id, 'lib-a1');

    // Seed BEFORE frames: snapshot queued, then start().
    assert.deepEqual(stage.calls.map((call) => call[0]), ['snapshot', 'start']);
    // The manifest is reported before the stage is created, so the host can
    // paint a poster while hydration finishes.
    assert.deepEqual(order, ['manifest', 'create']);
    assert.equal(result.snapshot.current_expression.key, 'joy');
    assert.equal(result.snapshot.available_appearances.length, 2);
});

test('mountAvatarStage refuses an appearance-less entity before creating anything', async () => {
    let createCalls = 0;
    await assert.rejects(
        mountAvatarStage({
            entityId: 'e1',
            container: { tagName: 'DIV' },
            fetchState: async () => stateBody('e1', []),
            fetchManifest: async () => resolvedManifest(),
            createStageImpl: async () => {
                createCalls += 1;
                return fakeStage();
            },
        }),
        /no appearance/,
    );
    assert.equal(createCalls, 0);
});

test('failures surface and never start a stage', async () => {
    const statuses = [];
    await assert.rejects(
        mountAvatarStage({
            entityId: 'e1',
            container: { tagName: 'DIV' },
            fetchState: async () => {
                throw new Error('engine down');
            },
            fetchManifest: async () => resolvedManifest(),
            createStageImpl: async () => fakeStage(),
            onStatus: (status) => statuses.push(status),
        }),
        /engine down/,
    );
    assert.deepEqual(statuses, ['hydrating']);
});

test('teardown is idempotent and never throws (destroyed stage / null)', () => {
    const stage = fakeStage();
    teardownAvatarStage(stage);
    assert.equal(stage.destroyed, true);
    stage.destroy = () => { throw new Error('already gone'); };
    assert.doesNotThrow(() => teardownAvatarStage(stage));
    assert.doesNotThrow(() => teardownAvatarStage(null));
    assert.doesNotThrow(() => teardownAvatarStage(undefined));
});

// ── 4. chat-only / FloatingChat zero-rendering guards ─────────────────────

test('chat-only never mounts a stage, even with appearances and avatars on', () => {
    assert.equal(shouldMountStage({ mode: 'chat-only', avatarsOff: false, appearanceCount: 3 }), false);
    assert.equal(shouldMountStage({ mode: 'side-by-side', avatarsOff: false, appearanceCount: 0 }), false);
    assert.equal(shouldMountStage({ mode: 'side-by-side', avatarsOff: true, appearanceCount: 3 }), false);
    assert.equal(shouldMountStage({ mode: 'side-by-side', avatarsOff: false, appearanceCount: 3 }), true);
    assert.equal(shouldMountStage({ mode: 'fullscreen', avatarsOff: false, appearanceCount: 1 }), true);
});

test('FloatingChat and chat-only-locked surfaces are guarded at the usage site', () => {
    for (const surface of ['floating-chat', 'chat-only-locked']) {
        assert.equal(
            shouldMountStage({ mode: 'fullscreen', avatarsOff: false, appearanceCount: 3, surface }),
            false,
            `${surface}: no stage instance`,
        );
        assert.equal(
            resolveDockState({ appearanceCount: 3, avatarsOff: false, context: surface }).visible,
            false,
            `${surface}: pill hidden, not disabled`,
        );
        assert.equal(resolveDockState({ appearanceCount: 3, avatarsOff: false, context: surface }).enabled, false);
    }
});

test('store.shouldMountStage follows the resolved mode and the cached appearance count', () => {
    resetStore();
    useAvatarStageStore.getState().setEntityAvatarState('e1', stateBody('e1'));
    assert.equal(useAvatarStageStore.getState().shouldMountStage('e1'), false, 'chat-only by default');

    useAvatarStageStore.getState().setMode('e1', 'side-by-side');
    assert.equal(useAvatarStageStore.getState().shouldMountStage('e1'), true);
    assert.equal(useAvatarStageStore.getState().shouldMountStage('e1', 'floating-chat'), false);

    useAvatarStageStore.getState().setAvatarsOff(true);
    assert.equal(useAvatarStageStore.getState().shouldMountStage('e1'), false);
    resetStore();
});

// ── 5. dispatch-queue seam (Phase 4-1 input) ──────────────────────────────

test('dispatchStageEvent forwards to the live handle and queues only while hydrating', () => {
    resetStore({ stageStatus: 'hydrating' });
    const stage = fakeStage();
    const store = useAvatarStageStore.getState();

    // Hydrating: queued, not dispatched.
    assert.equal(store.dispatchStageEvent('e1', { type: 'AI_EXPRESSION_UPDATE' }), false);
    assert.equal(stage.calls.length, 0);

    // Registration flushes the queue in order.
    store.registerStageHandle('e1', stage);
    assert.deepEqual(stage.calls.map((call) => call[0]), ['dispatch']);

    // Live: forwarded immediately.
    assert.equal(
        useAvatarStageStore.getState().dispatchStageEvent('e1', { type: 'ENTITY_UTTERANCE' }),
        true,
    );
    assert.equal(stage.calls.length, 2);

    // Chat-only (idle): dropped — no stage may accumulate work. The handle
    // registry is module-level (deliberately, so a queue never re-renders), so
    // the test unregisters it explicitly.
    useAvatarStageStore.getState().unregisterStageHandle('e1');
    resetStore({ stageStatus: 'idle' });
    assert.equal(
        useAvatarStageStore.getState().dispatchStageEvent('e1', { type: 'ENTITY_UTTERANCE' }),
        false,
    );
    assert.equal(useAvatarStageStore.getState().hasStageHandle('e1'), false);
    resetStore();
});

test('unregisterStageHandle only removes the handle it owns', () => {
    resetStore();
    const first = fakeStage();
    const second = fakeStage();
    useAvatarStageStore.getState().registerStageHandle('e1', first);
    useAvatarStageStore.getState().registerStageHandle('e1', second);

    useAvatarStageStore.getState().unregisterStageHandle('e1', first);
    assert.equal(useAvatarStageStore.getState().getStageHandle('e1'), second);

    useAvatarStageStore.getState().unregisterStageHandle('e1', second);
    assert.equal(useAvatarStageStore.getState().getStageHandle('e1'), null);
});

// ── 5b. host lip-sync feed (Phase 4-3) ────────────────────────────────────

test('setEntitySpeaking clamps the amplitude and normalises the viseme', () => {
    resetStore();

    useAvatarStageStore.getState().setEntitySpeaking('e1', {
        active: true,
        viseme: 'aa',
        amplitude: 1.7,
        t: 1234,
    });
    assert.deepEqual(useAvatarStageStore.getState().currentSpeakingFor('e1'), {
        active: true,
        viseme: 'aa',
        amplitude: 1,
        t: 1234,
    });

    // Junk degrades to a closed, silent frame instead of throwing.
    useAvatarStageStore.getState().setEntitySpeaking('e1', {
        active: 'yes',
        viseme: '',
        amplitude: Number.NaN,
        t: 'later',
    });
    const closed = useAvatarStageStore.getState().currentSpeakingFor('e1');
    assert.equal(closed.active, false);
    assert.equal(closed.viseme, null);
    assert.equal(closed.amplitude, 0);
    assert.equal(typeof closed.t, 'number');

    // An empty id is ignored, not stored under ''.
    useAvatarStageStore.getState().setEntitySpeaking('', { active: true, viseme: 'aa', amplitude: 0.5 });
    assert.equal(useAvatarStageStore.getState().speakingByEntity[''], undefined);

    useAvatarStageStore.getState().clearEntitySpeaking('e1');
    assert.equal(useAvatarStageStore.getState().currentSpeakingFor('e1'), null);
    // Clearing twice is a no-op (no state churn).
    useAvatarStageStore.getState().clearEntitySpeaking('e1');
    resetStore();
});

// ── 6. engine-state normalisation + manifest assembly ─────────────────────

test('normalizeAvatarStateSnapshot tolerates partial answers', () => {
    const snapshot = normalizeAvatarStateSnapshot(null, 'e1');
    assert.equal(snapshot.entity_id, 'e1');
    assert.equal(snapshot.active_appearance, null);
    assert.deepEqual(snapshot.available_appearances, []);
    assert.equal(appearanceCountOf(snapshot), 0);

    const withJunk = normalizeAvatarStateSnapshot(
        { available_appearances: [null, appearance('a1')], active_appearance: 'nope' },
        'e1',
    );
    assert.equal(withJunk.available_appearances.length, 1);
    assert.equal(withJunk.active_appearance, null);
    assert.equal(appearanceCountOf(withJunk), 1);
});

test('pickStageAppearance prefers the active binding, else the first available', () => {
    const active = appearance('a2');
    assert.equal(pickStageAppearance({ active_appearance: active, available_appearances: [appearance('a1')] }), active);
    assert.equal(pickStageAppearance({ active_appearance: null, available_appearances: [appearance('a1')] }).id, 'a1');
    assert.equal(pickStageAppearance({ active_appearance: null, available_appearances: [] }), null);
});

test('buildStageManifest gives the stage core its id + variant and keeps engine fields', () => {
    const manifest = buildStageManifest({
        resolved: resolvedManifest('lib-a1'),
        appearance: { id: 'binding-7', library_item_id: 'lib-a1', label: 'Casual' },
    });
    assert.equal(manifest.id, 'binding-7');
    assert.equal(manifest.variant, 'sheet');
    assert.equal(manifest.library_item_id, 'lib-a1');
    assert.equal(manifest.label, 'Casual');
    assert.deepEqual(Object.keys(manifest.manifest.entries), ['neutral', 'joy']);
    assert.equal(manifest.assets.length, 1);

    assert.throws(() => buildStageManifest({ resolved: { library_item_id: 'x' } }), /no variant/);
    assert.throws(() => buildStageManifest({ resolved: { variant: 'sheet' } }), /no library item id/);
    assert.throws(() => buildStageManifest({ resolved: null }), /missing/);
});

test('posterUrlFromManifest prefers the named poster asset', () => {
    assert.equal(
        posterUrlFromManifest({ poster_asset_id: 'neutral', assets: resolvedManifest().assets }),
        '/api/avatar/assets/neutral/poster',
    );
    assert.equal(
        posterUrlFromManifest({ assets: [{ id: 'x', url: '/u', poster_url: '/p' }] }),
        '/p',
    );
    assert.equal(posterUrlFromManifest({ assets: [] }), null);
    assert.equal(posterUrlFromManifest(null), null);
});

test('panel width clamps into the documented bounds', () => {
    assert.equal(clampPanelWidth(100), 320);
    assert.equal(clampPanelWidth(9999), 760);
    assert.equal(clampPanelWidth('500'), 500);
    assert.equal(clampPanelWidth('nope'), 420);
});

// ── 7. pointer to the shared resolver (no local copy) ─────────────────────

test('the store delegates to the shared resolver rather than re-implementing it', () => {
    resetStore({ modeByEntity: { e1: 'fullscreen' } });
    assert.equal(useAvatarStageStore.getState().resolveStageMode('e1', 2), 'fullscreen');
    assert.equal(
        resolveStageMode({ appearanceCount: 2, avatarsOff: false, storedPreference: 'fullscreen' }),
        'fullscreen',
    );
    resetStore();
});

// ── 8. chat-open seed + appearance hot-swap (Phase 4-1 wiring) ────────────

test('ensureAvatarState reuses the cache, coalesces callers and force-refetches', async () => {
    resetStore();
    let fetches = 0;
    const fetchState = async (entityId) => {
        fetches += 1;
        // A slow read: both callers must join THIS one.
        await new Promise((resolve) => setImmediate(resolve));
        return stateBody(entityId);
    };

    const [first, second] = await Promise.all([
        useAvatarStageStore.getState().ensureAvatarState('e1', fetchState),
        useAvatarStageStore.getState().ensureAvatarState('e1', fetchState),
    ]);
    assert.equal(fetches, 1, 'concurrent callers share one request');
    assert.equal(first.entity_id, 'e1');
    assert.deepEqual(first, second);
    assert.equal(useAvatarStageStore.getState().appearanceCountFor('e1'), 2, 'the cache is seeded');

    // Warm cache: no request at all (the chat-open path).
    await useAvatarStageStore.getState().ensureAvatarState('e1', fetchState);
    assert.equal(fetches, 1);

    // The appearance path refetches.
    await useAvatarStageStore.getState().ensureAvatarState('e1', fetchState, { force: true });
    assert.equal(fetches, 2);

    // Junk input degrades to null; an unknown entity without a fetcher also.
    assert.equal(await useAvatarStageStore.getState().ensureAvatarState('', fetchState), null);
    assert.equal(await useAvatarStageStore.getState().ensureAvatarState('e2'), null);
    assert.equal(fetches, 2);

    resetStore();
});

test('the store expression feed is what a read-only chip renders', () => {
    resetStore();
    assert.equal(expressionChipView(useAvatarStageStore.getState().currentExpressionFor('e1')), null);

    useAvatarStageStore.getState().setEntityExpression('e1', {
        entity_id: 'e1',
        emotional_state: 'happy',
        facial_expression: 'smile',
        expression_key: 'joy',
        expression_set: 'character',
        source: 'turn',
        dominant_emotion: 'joy',
        dominant_intensity: 0.72,
    });
    const chip = expressionChipView(useAvatarStageStore.getState().currentExpressionFor('e1'));
    assert.equal(chip.key, 'joy');
    assert.equal(chip.emotionalState, 'happy');
    assert.equal(chip.source, 'turn');
    assert.equal(chip.intensity, 0.72);

    // The feed is per entity, junk is dropped and null clears.
    assert.equal(useAvatarStageStore.getState().currentExpressionFor('e2'), null);
    useAvatarStageStore.getState().setEntityExpression('e2', 'nope');
    assert.equal(useAvatarStageStore.getState().currentExpressionFor('e2'), null);
    useAvatarStageStore.getState().setEntityExpression('e1', null);
    assert.equal(useAvatarStageStore.getState().currentExpressionFor('e1'), null);
    resetStore();
});

/** A live-stage double with the appearance surface the reload path needs. */
function fakeLiveStage({ id = 'a1', libraryItemId = 'lib-a1', variant = 'sheet' } = {}) {
    return {
        variant,
        manifest: { id, library_item_id: libraryItemId, variant },
        loaded: [],
        getManifest() { return this.manifest; },
        async loadAppearance(manifest) {
            this.loaded.push(manifest);
            this.manifest = manifest;
        },
    };
}

test('reloadAvatarStageAppearance swaps the manifest on the SAME stage instance', async () => {
    const stage = fakeLiveStage({ id: 'a1', libraryItemId: 'lib-a1' });
    const result = await reloadAvatarStageAppearance({
        entityId: 'e1',
        stage,
        fetchState: async (entityId) => stateBody(entityId, [appearance('a2', 'lib-a2')]),
        fetchManifest: async (libraryItemId) => resolvedManifest(libraryItemId),
    });

    assert.equal(result.changed, true);
    assert.equal(result.requiresRemount, false);
    assert.equal(stage.loaded.length, 1, 'the same instance takes the new manifest');
    assert.equal(stage.loaded[0].id, 'a2');
    assert.equal(stage.loaded[0].library_item_id, 'lib-a2');
    assert.equal(result.snapshot.active_appearance.id, 'a2', 'the fresh snapshot comes back for the cache');
    assert.equal(typeof stage.destroy, 'undefined', 'nothing is torn down for a hot-swap');
});

test('reloadAvatarStageAppearance refuses a no-op and a variant change', async () => {
    const stage = fakeLiveStage({ id: 'a2', libraryItemId: 'lib-a2' });
    const noop = await reloadAvatarStageAppearance({
        entityId: 'e1',
        stage,
        fetchState: async (entityId) => stateBody(entityId, [appearance('a2', 'lib-a2')]),
        fetchManifest: async (libraryItemId) => resolvedManifest(libraryItemId),
    });
    assert.equal(noop.changed, false, 'a duplicate event must not reload');
    assert.equal(stage.loaded.length, 0);

    // A different variant cannot ride the live stage (createStage pins it).
    const remount = await reloadAvatarStageAppearance({
        entityId: 'e1',
        stage,
        fetchState: async (entityId) => stateBody(entityId, [appearance('a3', 'lib-a3')]),
        fetchManifest: async (libraryItemId) => ({ ...resolvedManifest(libraryItemId), variant: 'vrm' }),
    });
    assert.equal(remount.changed, false);
    assert.equal(remount.requiresRemount, true);
    assert.equal(stage.loaded.length, 0, 'the host recreates instead');

    // No appearance ⇒ nothing to load, no throw.
    const empty = await reloadAvatarStageAppearance({
        entityId: 'e1',
        stage,
        fetchState: async (entityId) => stateBody(entityId, []),
        fetchManifest: async (libraryItemId) => resolvedManifest(libraryItemId),
    });
    assert.equal(empty.manifest, null);
    assert.equal(empty.changed, false);

    await assert.rejects(
        reloadAvatarStageAppearance({ entityId: 'e1', stage: null, fetchState: async () => stateBody('e1') }),
        /live stage handle/,
    );
});
