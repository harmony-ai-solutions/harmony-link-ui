/**
 * The chat store forwards these engine event types into the stage. Phase 4-1
 * wired the five face/appearance events; phase 3-3 adds the activity and mouth
 * channels the stage reducer already consumes (`ENTITY_UTTERANCE`,
 * `ENTITY_UTTERANCE_EDIT`, the STT pair, `TYPING_INDICATOR`) plus the two
 * stage-local types the engine's dev stage-input surface borrows
 * (`host/viseme`, `host/playback`).
 *
 *   in  `AI_EXPRESSION_UPDATE`              → `StageEvent` + the store's chip feed
 *   in  `APPEARANCE_UPDATE`                 → `StageEvent` + a manifest hot-swap
 *   in  `EXPRESSION_SET`                    → `StageEvent` (vocabulary preload)
 *   in  `AVATAR_V1_REQUEST_CAPABILITIES`    → the register answer (outbound)
 *   in  `AVATAR_V1_PRESENCE_REJECTED`       → `StageEvent` (diagnostic)
 *   in  `ENTITY_UTTERANCE[_EDIT]`           → `StageEvent` (speaking window)
 *   in  `STT_SPEECH_*` / `STT_START/STOP_LISTEN` → `StageEvent` (listening)
 *   in  `TYPING_INDICATOR`                  → `StageEvent` (thinking)
 *   in  `host/viseme` / `host/playback`     → `StageEvent` (mouth + playback)
 *
 * Every payload tag below is copied verbatim from the Go source, snake_case:
 *
 *   - `modules/cognition/base.go`   → `CharacterExpression` (`AI_EXPRESSION_UPDATE`)
 *   - `avatar/handlers.go`          → `AppearanceUpdatePayload` sketch (phase 8),
 *     `registerPayload` / `RegisterEntry`, `AvatarState` / `ExpressionSetRef`
 *   - `database/models/avatar.go`   → `CharacterAppearanceSync`
 *
 * Nothing here dispatches or fetches: the caller owns side effects. Malformed
 * input always degrades to `null` (+ a caller-side warning), never a throw.
 */

import { ENGINE_EVENT_TYPE, STAGE_LOCAL_EVENT_TYPE, fromEngineEvent, parseKeyList } from '@soulbitsai/avatar-stage';
import { pickStageAppearance } from './avatarStageUtils.js';

/**
 * The desktop host's presence/plugin id (avatar feature 1-1, rev 9): the id the
 * engine stamps on the `ExpressionSet` of everything this client registered and
 * the key the at-most-one-active-session-per-(entity, pluginID) claim uses.
 */
export const DESKTOP_AVATAR_PLUGIN_ID = 'soulbits.desktop.ui';

/** Engine event types the desktop chat wires into the stage. */
export const AVATAR_STAGE_ENGINE_EVENTS = Object.freeze({
    EXPRESSION: ENGINE_EVENT_TYPE.AI_EXPRESSION_UPDATE,
    APPEARANCE: ENGINE_EVENT_TYPE.APPEARANCE_UPDATE,
    EXPRESSION_SET: ENGINE_EVENT_TYPE.EXPRESSION_SET,
    REQUEST_CAPABILITIES: ENGINE_EVENT_TYPE.AVATAR_V1_REQUEST_CAPABILITIES,
    PRESENCE_REJECTED: ENGINE_EVENT_TYPE.AVATAR_V1_PRESENCE_REJECTED,
    UTTERANCE: ENGINE_EVENT_TYPE.ENTITY_UTTERANCE,
    UTTERANCE_EDIT: ENGINE_EVENT_TYPE.ENTITY_UTTERANCE_EDIT,
    STT_SPEECH_STARTED: ENGINE_EVENT_TYPE.STT_SPEECH_STARTED,
    STT_SPEECH_STOPPED: ENGINE_EVENT_TYPE.STT_SPEECH_STOPPED,
    STT_START_LISTEN: ENGINE_EVENT_TYPE.STT_START_LISTEN,
    STT_STOP_LISTEN: ENGINE_EVENT_TYPE.STT_STOP_LISTEN,
    TYPING: ENGINE_EVENT_TYPE.TYPING_INDICATOR,
    HOST_VISEME: STAGE_LOCAL_EVENT_TYPE.HOST_VISEME,
    HOST_PLAYBACK: STAGE_LOCAL_EVENT_TYPE.HOST_PLAYBACK,
});

/**
 * Wrap a raw engine payload into the shared `StageEvent` (the same shape the
 * reducer consumes), keeping every field. `null` for a type the stage does not
 * consume, so callers can fall through to their default logging.
 *
 * @param {string} type - engine event type.
 * @param {unknown} payload - the event's `payload` object, verbatim.
 * @param {number} [at] - host-clock ms; the reducer's only time source.
 * @returns {import('@soulbitsai/avatar-stage').StageEvent|null}
 */
export function toStageEvent(type, payload, at = Date.now()) {
    if (typeof type !== 'string' || type === '') return null;
    return fromEngineEvent(type, payload ?? {}, at);
}

/**
 * Validate an `AI_EXPRESSION_UPDATE` payload (`cognition.CharacterExpression`).
 *
 * `emotional_state` and `facial_expression` have no `omitempty` in Go (so they
 * are always on the wire); a payload carrying none of them — nor
 * `expression_key` / `entity_id` — is not an expression update and is refused.
 *
 * @param {unknown} raw
 * @returns {import('@soulbitsai/avatar-stage').CharacterExpressionPayload|null}
 */
export function normalizeExpressionPayload(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const identity = ['entity_id', 'emotional_state', 'facial_expression', 'expression_key'];
    const known = identity.some((key) => typeof raw[key] === 'string' && raw[key] !== '');
    if (!known) return null;
    return { ...raw };
}

/**
 * Validate an `APPEARANCE_UPDATE` payload. The type is defined by phase 1-4 and
 * emitted by phase 8; the two identity fields (`entity_id`, `appearance_id`) are
 * what make a hot-swap possible, so both are required.
 *
 * @param {unknown} raw
 * @returns {{entity_id: string, appearance_id: string, binding_id?: string,
 *   preview?: {poster_url?: string, generated_image_ref?: string}, reason?: string}|null}
 */
export function normalizeAppearanceUpdatePayload(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const entityId = typeof raw.entity_id === 'string' ? raw.entity_id.trim() : '';
    const appearanceId = typeof raw.appearance_id === 'string' ? raw.appearance_id.trim() : '';
    if (entityId === '' || appearanceId === '') return null;

    /** @type {{entity_id: string, appearance_id: string, binding_id?: string,
     *   preview?: {poster_url?: string, generated_image_ref?: string}, reason?: string}} */
    const payload = { entity_id: entityId, appearance_id: appearanceId };
    if (typeof raw.binding_id === 'string' && raw.binding_id !== '') payload.binding_id = raw.binding_id;
    if (typeof raw.reason === 'string' && raw.reason !== '') payload.reason = raw.reason;
    if (raw.preview && typeof raw.preview === 'object') {
        const preview = {};
        if (typeof raw.preview.poster_url === 'string' && raw.preview.poster_url !== '') {
            preview.poster_url = raw.preview.poster_url;
        }
        if (typeof raw.preview.generated_image_ref === 'string' && raw.preview.generated_image_ref !== '') {
            preview.generated_image_ref = raw.preview.generated_image_ref;
        }
        if (Object.keys(preview).length > 0) payload.preview = preview;
    }
    return payload;
}

/**
 * Parse one appearance key list. The wire field is a JSON-encoded string array;
 * the literal `"null"` means "every key the profile's vocabulary offers", and
 * anything unparseable reads as "nothing declared". A raw array is tolerated so
 * a future non-string encoding cannot break the client.
 *
 * @param {unknown} raw
 * @returns {string[]} unique, non-empty keys in wire order.
 */
export function keyListOf(raw) {
    const parsed = Array.isArray(raw) ? raw : parseKeyList(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const keys = [];
    for (const item of parsed) {
        if (typeof item !== 'string') continue;
        const key = item.trim();
        if (key === '' || seen.has(key)) continue;
        seen.add(key);
        keys.push(key);
    }
    return keys;
}

/**
 * Build the register handshake answer for one entity snapshot.
 *
 * Semantics (avatar 1-1/1-4, `avatar/handlers.go`):
 *
 *   - the payload is `{plugin_id, entries:[{key, description?}]}` and the wire
 *     event types are `AVATAR_V1_REGISTER_EXPRESSIONS` / `..._REGISTER_STANCES`
 *     (there is no bare `AVATAR_V1_REGISTER` — see `EVENT_TYPE_*` in
 *     `events/events.go`);
 *   - the **bound appearance** is the declaration: its `expression_keys_json`
 *     lists the keys this client can render. The literal `"null"` means "every
 *     key the profile offers" — those keys are not on the wire, so there is
 *     nothing this presence can name and it stays silent (the engine already
 *     owns the profile set);
 *   - `snapshot.expression_set_ref` is carried through as diagnostics: `set`
 *     names the vocabulary the anchor was validated against and `registry`
 *     says whether a profile vocabulary exists at all. It never substitutes
 *     for the key list — a snapshot carries counts, not keys.
 *
 * @param {unknown} snapshot - `GET /api/avatar/entities/:id/state` (normalised or raw).
 * @param {string} [pluginId]
 * @returns {{expressions: {plugin_id: string, entries: Array<{key: string}>}|null,
 *   stances: {plugin_id: string, entries: Array<{key: string}>}|null,
 *   expressionSet: string,
 *   reason: 'declared'|'no-appearance'|'no-declared-expression-set'}}
 */
export function buildRegisterPayloads(snapshot, pluginId = DESKTOP_AVATAR_PLUGIN_ID) {
    const id = typeof pluginId === 'string' && pluginId.trim() !== ''
        ? pluginId.trim()
        : DESKTOP_AVATAR_PLUGIN_ID;
    const expressionSet = typeof snapshot?.expression_set_ref?.set === 'string'
        ? snapshot.expression_set_ref.set
        : '';
    const silent = (reason) => ({ expressions: null, stances: null, expressionSet, reason });

    const appearance = pickStageAppearance(snapshot);
    if (!appearance) return silent('no-appearance');

    const expressionKeys = keyListOf(appearance.expression_keys_json);
    if (expressionKeys.length === 0) return silent('no-declared-expression-set');

    const stanceKeys = keyListOf(appearance.stance_keys_json);
    return {
        expressions: { plugin_id: id, entries: expressionKeys.map((key) => ({ key })) },
        stances: stanceKeys.length > 0
            ? { plugin_id: id, entries: stanceKeys.map((key) => ({ key })) }
            : null,
        expressionSet,
        reason: 'declared',
    };
}

/**
 * Project one `CharacterExpression` onto what a read-only chip shows.
 *
 * `expression_key` is the adapter-facing key (phase 1-4); the legacy
 * `facial_expression` pair is still populated by the engine, so it is the
 * fallback label. `null` when there is nothing honest to render.
 *
 * @param {unknown} expression - an `AI_EXPRESSION_UPDATE` payload.
 * @returns {{key: string, set: string, source: string, emotionalState: string,
 *   dominantEmotion: string, intensity: number|null}|null}
 */
export function expressionChipView(expression) {
    if (!expression || typeof expression !== 'object' || Array.isArray(expression)) return null;
    const key = typeof expression.expression_key === 'string' && expression.expression_key !== ''
        ? expression.expression_key
        : (typeof expression.facial_expression === 'string' ? expression.facial_expression : '');
    if (key === '') return null;
    const numeric = Number(expression.dominant_intensity);
    return {
        key,
        set: typeof expression.expression_set === 'string' ? expression.expression_set : '',
        source: typeof expression.source === 'string' ? expression.source : '',
        emotionalState: typeof expression.emotional_state === 'string' ? expression.emotional_state : '',
        dominantEmotion: typeof expression.dominant_emotion === 'string' ? expression.dominant_emotion : '',
        intensity: Number.isFinite(numeric) ? numeric : null,
    };
}

/**
 * Newest `AI_EXPRESSION_UPDATE` in a simulator event-history page, as a store
 * seed. The simulator is engine-side (no browser socket), so its own history is
 * how the same broadcast reaches this UI; the chip itself only ever reads the
 * store, so the feed stays single-sourced.
 *
 * History rows are `{timestamp, event}` (grouped/paged log) — a bare event is
 * tolerated. Entries whose payload names another entity are skipped.
 *
 * @param {unknown[]} historyEvents
 * @param {string} [entityId]
 * @returns {import('@soulbitsai/avatar-stage').CharacterExpressionPayload|null}
 */
export function latestExpressionUpdate(historyEvents, entityId = '') {
    if (!Array.isArray(historyEvents) || historyEvents.length === 0) return null;
    let best = null;
    for (const row of historyEvents) {
        const event = row?.event ?? row;
        if (!event || event.event_type !== ENGINE_EVENT_TYPE.AI_EXPRESSION_UPDATE) continue;
        const payload = normalizeExpressionPayload(event.payload);
        if (!payload) continue;
        if (entityId !== '' && payload.entity_id && payload.entity_id !== entityId) continue;
        const at = Date.parse(event.created_at || row?.timestamp || '') || 0;
        if (!best || at >= best.at) {
            best = { at, payload: { ...payload, entity_id: payload.entity_id || entityId } };
        }
    }
    return best ? best.payload : null;
}
