/**
 * Phase 4-1 — the engine-event ⇄ stage wiring rules.
 *
 * Every string here is copied from the Go source (snake_case tags), so a drift
 * in the engine structs shows up as a failing assertion rather than a silently
 * blank face:
 *
 *   `modules/cognition/base.go`  → CharacterExpression
 *   `avatar/handlers.go`         → registerPayload / AvatarState / ExpressionSetRef
 *   `database/models/avatar.go`  → CharacterAppearanceSync
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildRegisterPayloads,
    DESKTOP_AVATAR_PLUGIN_ID,
    expressionChipView,
    keyListOf,
    latestExpressionUpdate,
    AVATAR_STAGE_ENGINE_EVENTS,
    normalizeAppearanceUpdatePayload,
    normalizeExpressionPayload,
    toStageEvent,
} from './avatarStageEvents.js';

/** `CharacterAppearanceSync` as the state endpoint serialises it. */
const appearance = (id, libraryItemId = `lib-${id}`, extra = {}) => ({
    id,
    character_profile_id: 'profile-1',
    library_item_id: libraryItemId,
    label: `Appearance ${id}`,
    gating_text: '',
    visibility: 'visible',
    expression_keys_json: null,
    stance_keys_json: null,
    is_active: 0,
    sort_order: 0,
    created_at: '2026-11-22T00:00:00Z',
    updated_at: '2026-11-22T00:00:00Z',
    deleted_at: null,
    ...extra,
});

/** `GET /api/avatar/entities/:id/state`. */
const stateBody = (overrides = {}) => ({
    entity_id: 'e1',
    current_expression: null,
    active_appearance: null,
    available_appearances: [],
    expression_set_ref: { set: 'character', registry: true, presences: [] },
    ...overrides,
});

// ── payload validation (the wire tags) ────────────────────────────────────

test('normalizeExpressionPayload accepts a CharacterExpression and refuses junk', () => {
    const wire = {
        emotional_state: 'happy',
        facial_expression: 'smile',
        expression_key: 'joy',
        expression_set: 'character',
        stance_key: '',
        source: 'turn',
        dominant_emotion: 'joy',
        dominant_intensity: 0.8,
        entity_id: 'e1',
        message_id: 'm1',
    };
    const parsed = normalizeExpressionPayload(wire);
    assert.deepEqual(parsed, wire);
    assert.notEqual(parsed, wire, 'the payload is copied, never aliased');

    assert.equal(normalizeExpressionPayload(null), null);
    assert.equal(normalizeExpressionPayload('joy'), null);
    assert.equal(normalizeExpressionPayload([{ expression_key: 'joy' }]), null);
    assert.equal(normalizeExpressionPayload({}), null, 'an empty payload is not an expression');
    assert.equal(normalizeExpressionPayload({ unrelated: true }), null);

    // Any one of the identity fields is enough (the engine omits optional tags).
    assert.equal(normalizeExpressionPayload({ facial_expression: 'smile' }).facial_expression, 'smile');
    assert.equal(normalizeExpressionPayload({ expression_key: 'neutral' }).expression_key, 'neutral');
});

test('normalizeAppearanceUpdatePayload requires both identity fields and keeps the rest', () => {
    const parsed = normalizeAppearanceUpdatePayload({
        entity_id: ' e1 ',
        appearance_id: 'a2',
        binding_id: 'binding-2',
        preview: { poster_url: '/p.png', generated_image_ref: 'img-1', ignored: true },
        reason: 'reveal',
    });
    assert.deepEqual(parsed, {
        entity_id: 'e1',
        appearance_id: 'a2',
        binding_id: 'binding-2',
        preview: { poster_url: '/p.png', generated_image_ref: 'img-1' },
        reason: 'reveal',
    });

    // Minimal legal payload.
    assert.deepEqual(
        normalizeAppearanceUpdatePayload({ entity_id: 'e1', appearance_id: 'a2' }),
        { entity_id: 'e1', appearance_id: 'a2' },
    );

    assert.equal(normalizeAppearanceUpdatePayload({ entity_id: 'e1' }), null, 'appearance_id is required');
    assert.equal(normalizeAppearanceUpdatePayload({ appearance_id: 'a2' }), null, 'entity_id is required');
    assert.equal(normalizeAppearanceUpdatePayload(null), null);
    assert.equal(normalizeAppearanceUpdatePayload([]), null);
});

test('toStageEvent wraps only types the stage consumes', () => {
    const payload = { entity_id: 'e1', emotional_state: 'calm', facial_expression: 'neutral' };
    const event = toStageEvent('AI_EXPRESSION_UPDATE', payload, 1234);
    assert.deepEqual(event, { type: 'AI_EXPRESSION_UPDATE', payload, t: 1234 });

    assert.equal(toStageEvent('NOT_A_STAGE_EVENT', payload), null);
    assert.equal(toStageEvent('', payload), null);
    assert.equal(toStageEvent('APPEARANCE_UPDATE', { entity_id: 'e1', appearance_id: 'a2' }).type, 'APPEARANCE_UPDATE');
});

// ── the appearance's declared key lists ───────────────────────────────────

test('keyListOf parses the wire JSON array, treats "null" as inherit and dedupes', () => {
    assert.deepEqual(keyListOf('["neutral","joy"]'), ['neutral', 'joy']);
    assert.deepEqual(keyListOf('[" joy ","joy","neutral"]'), ['joy', 'neutral']);
    assert.deepEqual(keyListOf('null'), [], 'the literal "null" means "every profile key"');
    assert.deepEqual(keyListOf(''), []);
    assert.deepEqual(keyListOf('{not json'), []);
    assert.deepEqual(keyListOf(null), []);
    assert.deepEqual(keyListOf(['joy', '', 3]), ['joy'], 'a raw array is tolerated');
});

// ── register handshake ────────────────────────────────────────────────────

test('buildRegisterPayloads names the desktop plugin id and the declared keys', () => {
    const snapshot = stateBody({
        active_appearance: appearance('a1', 'lib-a1', {
            expression_keys_json: '["neutral","joy","sorrow"]',
            stance_keys_json: '["guarded"]',
        }),
        available_appearances: [appearance('a1')],
    });
    const register = buildRegisterPayloads(snapshot);
    assert.equal(register.reason, 'declared');
    assert.equal(register.expressionSet, 'character');
    assert.deepEqual(register.expressions, {
        plugin_id: DESKTOP_AVATAR_PLUGIN_ID,
        entries: [{ key: 'neutral' }, { key: 'joy' }, { key: 'sorrow' }],
    });
    assert.deepEqual(register.stances, {
        plugin_id: DESKTOP_AVATAR_PLUGIN_ID,
        entries: [{ key: 'guarded' }],
    });

    // The plugin id is ours to name, not the engine's.
    assert.equal(register.expressions.plugin_id, 'soulbits.desktop.ui');
});

test('buildRegisterPayloads stays silent when the appearance declares no set', () => {
    // expression_keys_json "null" = "every key the profile offers": the desktop
    // cannot name those keys, and the engine already owns the profile set.
    const inherit = stateBody({
        active_appearance: appearance('a1', 'lib-a1', { expression_keys_json: 'null' }),
        available_appearances: [appearance('a1', 'lib-a1', { expression_keys_json: 'null' })],
    });
    const silent = buildRegisterPayloads(inherit);
    assert.equal(silent.expressions, null);
    assert.equal(silent.stances, null);
    assert.equal(silent.reason, 'no-declared-expression-set');

    const none = buildRegisterPayloads(stateBody());
    assert.equal(none.reason, 'no-appearance');
    assert.equal(none.expressions, null);

    const noSnapshot = buildRegisterPayloads(null);
    assert.equal(noSnapshot.reason, 'no-appearance');
    assert.equal(noSnapshot.expressionSet, '');
});

test('buildRegisterPayloads falls back to the first available binding and honours a plugin id', () => {
    const snapshot = stateBody({
        available_appearances: [
            appearance('a1', 'lib-a1', { expression_keys_json: '["neutral"]', stance_keys_json: '[]' }),
        ],
    });
    const register = buildRegisterPayloads(snapshot, ' custom.host ');
    assert.equal(register.expressions.plugin_id, 'custom.host');
    assert.deepEqual(register.expressions.entries, [{ key: 'neutral' }]);
    assert.equal(register.stances, null, 'an empty stance list registers nothing');
});

// ── chip projection + simulator history feed ─────────────────────────────

test('expressionChipView projects the expression key, set and emotion', () => {
    assert.equal(expressionChipView(null), null);
    assert.equal(expressionChipView({}), null);
    assert.equal(expressionChipView({ unrelated: 1 }), null);

    const chip = expressionChipView({
        emotional_state: 'happy',
        facial_expression: 'smile',
        expression_key: 'joy',
        expression_set: 'plugin:soulbits.desktop.ui',
        source: 'turn',
        dominant_emotion: 'joy',
        dominant_intensity: 0.72,
    });
    assert.deepEqual(chip, {
        key: 'joy',
        set: 'plugin:soulbits.desktop.ui',
        source: 'turn',
        emotionalState: 'happy',
        dominantEmotion: 'joy',
        intensity: 0.72,
    });

    // The legacy pair is the fallback label (still populated by the engine).
    assert.equal(expressionChipView({ facial_expression: 'smile' }).key, 'smile');
    assert.equal(expressionChipView({ expression_key: 'neutral' }).intensity, null);
});

test('latestExpressionUpdate seeds a store from the simulator history page', () => {
    const history = [
        {
            timestamp: '2026-11-22T10:00:02Z',
            event: {
                event_type: 'AI_EXPRESSION_UPDATE',
                payload: { entity_id: 'e1', emotional_state: 'calm', facial_expression: 'neutral', expression_key: 'neutral' },
            },
        },
        {
            timestamp: '2026-11-22T10:00:05Z',
            event: {
                event_type: 'AI_EXPRESSION_UPDATE',
                payload: { entity_id: 'e1', emotional_state: 'happy', facial_expression: 'smile', expression_key: 'joy' },
            },
        },
        {
            timestamp: '2026-11-22T10:00:06Z',
            event: { event_type: 'AI_UTTERANCE', payload: { content: 'not a face' } },
        },
        {
            timestamp: '2026-11-22T10:00:07Z',
            event: {
                event_type: 'AI_EXPRESSION_UPDATE',
                payload: { entity_id: 'other', emotional_state: 'angry', expression_key: 'rage' },
            },
        },
    ];
    assert.equal(latestExpressionUpdate(history, 'e1').expression_key, 'joy');
    assert.equal(latestExpressionUpdate(history).expression_key, 'rage', 'no entity filter ⇒ newest of all');

    // A bare event (no wrapper row) is accepted; junk pages are ignored.
    assert.equal(
        latestExpressionUpdate([
            { event_type: 'AI_EXPRESSION_UPDATE', payload: { facial_expression: 'smile' } },
        ], 'e1').entity_id,
        'e1',
    );
    assert.equal(latestExpressionUpdate([], 'e1'), null);
    assert.equal(latestExpressionUpdate(null, 'e1'), null);
    assert.equal(latestExpressionUpdate([{ event: { event_type: 'AI_UTTERANCE', payload: {} } }], 'e1'), null);
});

test('AVATAR_STAGE_ENGINE_EVENTS covers the activity + mouth channels (phase 3-3)', () => {
    assert.deepEqual(
        Object.values(AVATAR_STAGE_ENGINE_EVENTS).sort(),
        [
            'AI_EXPRESSION_UPDATE',
            'APPEARANCE_UPDATE',
            'AVATAR_V1_PRESENCE_REJECTED',
            'AVATAR_V1_REQUEST_CAPABILITIES',
            'ENTITY_UTTERANCE',
            'ENTITY_UTTERANCE_EDIT',
            'EXPRESSION_SET',
            'STT_SPEECH_STARTED',
            'STT_SPEECH_STOPPED',
            'STT_START_LISTEN',
            'STT_STOP_LISTEN',
            'TYPING_INDICATOR',
            'host/playback',
            'host/viseme',
        ].sort(),
    );
    // Every non-outbound type must be a stage event the reducer consumes.
    for (const type of Object.values(AVATAR_STAGE_ENGINE_EVENTS)) {
        assert.ok(toStageEvent(type, {}) || type === 'AVATAR_V1_REQUEST_CAPABILITIES', type);
    }
});
