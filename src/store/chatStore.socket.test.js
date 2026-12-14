/**
 * Desktop chat — the N+1 participant-session model, at the STORE level.
 *
 * The chat store is what opens sessions (one per participant, per chat) and
 * routes sends through them, so these tests drive it against a controllable
 * WebSocket double: every assertion is about the FRAMES that reach the engine
 * and the timeline that comes back, not about internal bookkeeping.
 *
 * Node has no WebSocket; the store constructs `ChatSocketService` lazily, so
 * installing the double on `globalThis` before importing the store is enough.
 */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

class FakeWebSocket {
    static instances = [];

    constructor(url) {
        this.url = url;
        this.sent = [];
        this.closed = false;
        FakeWebSocket.instances.push(this);
    }

    open() {
        if (this.closed) return;
        this.onopen?.();
    }

    send(data) {
        this.sent.push(JSON.parse(data));
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.onclose?.();
    }

    /** Deliver an engine frame to the client. */
    deliver(frame) {
        this.onmessage?.({ data: JSON.stringify(frame) });
    }

    frames(eventType) {
        return this.sent.filter((frame) => frame.event_type === eventType);
    }
}

globalThis.WebSocket = FakeWebSocket;

/**
 * REST double. `nextBody` answers the reconnect-tail reads; `jsonByUrl` holds
 * per-test overrides so the avatar endpoints (state snapshot / resolved
 * manifest) answer their own documents. Fragments are matched in insertion
 * order, so a test can re-point an override by setting the same key again.
 */
let nextBody = { messages: [] };
const jsonByUrl = new Map();
globalThis.fetch = async (url) => {
    const target = String(url ?? '');
    for (const [fragment, body] of jsonByUrl) {
        if (target.includes(fragment)) return { ok: true, status: 200, json: async () => body };
    }
    return { ok: true, status: 200, json: async () => nextBody };
};

const { default: useChatStore } = await import('./chatStore.js');
const { default: useAvatarStageStore } = await import('./avatarStageStore.js');

const CONVERSATION = {
    entityId: 'ai1',
    personaId: 'user',
    participantIds: ['ai1', 'user'],
    participantKey: 'ai1:user',
    replyMode: 'instant',
};

/** Fresh registry + the open conversation, as `openConversation` leaves it. */
function reset(conversation = CONVERSATION) {
    FakeWebSocket.instances = [];
    jsonByUrl.clear();
    useAvatarStageStore.getState().unregisterStageHandle('ai1');
    useAvatarStageStore.setState({
        modeByEntity: {},
        avatarsOff: false,
        previousModeByEntity: {},
        activeAppearanceByEntity: {},
        currentExpressionByEntity: {},
        stageStatus: 'idle',
        stageError: null,
    });
    useChatStore.setState({
        activeConversation: conversation,
        messages: [],
        connectionState: 'connected',
        connectionDropSince: null,
        error: null,
        sessionErrors: [],
        wireFrames: [],
    });
}

/** Let the fire-and-forget avatar promises (state → manifest → load) settle. */
async function settle(times = 8) {
    for (let i = 0; i < times; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** `CharacterAppearanceSync` (avatar state snapshot entry). */
const appearance = (id, libraryItemId = `lib-${id}`, expressionKeys = null, stanceKeys = null) => ({
    id,
    character_profile_id: 'profile-1',
    library_item_id: libraryItemId,
    label: id,
    gating_text: '',
    visibility: 'visible',
    expression_keys_json: expressionKeys,
    stance_keys_json: stanceKeys,
    is_active: 1,
    sort_order: 0,
    created_at: '2026-11-22T00:00:00Z',
    updated_at: '2026-11-22T00:00:00Z',
    deleted_at: null,
});

/** `GET /api/avatar/entities/:id/state`. */
const stateBody = (appearances = []) => ({
    entity_id: 'ai1',
    current_expression: null,
    active_appearance: appearances[0] ?? null,
    available_appearances: appearances,
    expression_set_ref: { set: 'character', registry: true, presences: [] },
});

/** `GET /api/avatar/library/:id/manifest`. */
const resolvedManifest = (libraryItemId) => ({
    library_item_id: libraryItemId,
    name: 'Sheet avatar',
    variant: 'sheet',
    manifest: { entries: {} },
    assets: [],
});

/** A registered stage double (the store's dispatch seam). */
function fakeStageHandle(extra = {}) {
    return {
        variant: 'sheet',
        dispatched: [],
        loaded: [],
        destroyed: false,
        manifest: { id: 'a1', library_item_id: 'lib-a1', variant: 'sheet' },
        dispatch(event) { this.dispatched.push(event); },
        snapshot() { return {}; },
        destroy() { this.destroyed = true; },
        getManifest() { return this.manifest; },
        async loadAppearance(manifest) { this.loaded.push(manifest); this.manifest = manifest; },
        ...extra,
    };
}

/**
 * Open the chat's participant sessions and let the double report `open`.
 * `connectSocket` creates every socket synchronously before its first await,
 * so both instances exist as soon as it is called.
 */
async function connect(conversation = CONVERSATION) {
    const pending = useChatStore.getState().connectSocket(conversation);
    for (const ws of FakeWebSocket.instances) ws.open();
    await pending;
    return FakeWebSocket.instances.slice();
}

/** Identify a session's socket by the entity_id in its INIT_ENTITY frame. */
function socketFor(instances, entityId) {
    return instances.find((ws) => ws.frames('INIT_ENTITY')[0]?.payload?.entity_id === entityId);
}

// Any delivered frame starts the session heartbeat; a manual close is what
// stops it and guarantees the test process can exit.
afterEach(() => {
    useChatStore.setState({ activeConversation: CONVERSATION });
    useChatStore.getState().closeSocket();
    useAvatarStageStore.getState().unregisterStageHandle('ai1');
    jsonByUrl.clear();
});

/** Deliver an INIT_ENTITY SUCCESS exactly as the engine does. */
function initSuccess(ws, { interactionId, capabilities }) {
    ws.deliver({
        event_id: `init-${interactionId}`,
        event_type: 'INIT_ENTITY',
        status: 'SUCCESS',
        payload: { interaction_id: interactionId, capabilities },
    });
}

test('opening a private chat opens TWO sessions — persona AND partner', async () => {
    reset();
    const instances = await connect();

    assert.equal(instances.length, 2, 'N+1: one session per participant');

    const partner = socketFor(instances, 'ai1');
    const persona = socketFor(instances, 'user');
    assert.ok(partner, 'the partner session is open');
    assert.ok(persona, 'the persona session is open — it is NOT optional');

    const partnerInit = partner.frames('INIT_ENTITY')[0];
    const personaInit = persona.frames('INIT_ENTITY')[0];
    assert.deepEqual(partnerInit.payload.participant_ids, ['ai1', 'user']);
    assert.deepEqual(personaInit.payload.participant_ids, ['ai1', 'user'], 'the SAME participant set on both');
    assert.equal(partnerInit.payload.entity_id, 'ai1');
    assert.equal(personaInit.payload.entity_id, 'user');
    assert.equal(partnerInit.payload.device_type, 'web');
    assert.equal(personaInit.payload.device_type, 'web');
    assert.equal(partnerInit.payload.device_id, personaInit.payload.device_id, 'one desktop, one device id');
    assert.equal(partnerInit.payload.reply_mode, 'instant');
    assert.equal(personaInit.payload.reply_mode, 'instant');
});

test('a send is written on the persona session as well as the partner session', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    const persona = socketFor(instances, 'user');

    assert.equal(useChatStore.getState().sendText('user', 'hello there'), true);

    const partnerUtterance = partner.frames('ENTITY_UTTERANCE');
    const personaUtterance = persona.frames('ENTITY_UTTERANCE');
    assert.equal(partnerUtterance.length, 1, 'cognition must receive it to answer');
    assert.equal(personaUtterance.length, 1, 'the recorder needs it for the persona-POV copy');
    assert.equal(personaUtterance[0].payload.entity_id, 'user', 'the SPEAKER is the persona');
    assert.equal(partnerUtterance[0].payload.entity_id, 'user');
    assert.equal(
        personaUtterance[0].payload.message_id,
        partnerUtterance[0].payload.message_id,
        'one origin id across POVs (the engine dedupes on it)'
    );

    // The optimistic row is the only copy the session will ever see: a session
    // never receives its own utterance back.
    const { messages } = useChatStore.getState();
    assert.equal(messages.length, 1);
    assert.equal(messages[0].sender_entity_id, 'user');
});

test('audio and edits use the same origin id on every participant session', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    const persona = socketFor(instances, 'user');

    useChatStore.getState().sendAudio('user', { audioBase64: 'AAA', mimeType: 'audio/ogg', duration: 1 });
    assert.equal(partner.frames('ENTITY_UTTERANCE').length, 1);
    assert.equal(persona.frames('ENTITY_UTTERANCE').length, 1);
    assert.equal(
        partner.frames('ENTITY_UTTERANCE')[0].payload.message_id,
        persona.frames('ENTITY_UTTERANCE')[0].payload.message_id
    );

    useChatStore.getState().editMessage('user', 'm1', 'edited');
    assert.equal(partner.frames('ENTITY_UTTERANCE_EDIT').length, 1);
    assert.equal(persona.frames('ENTITY_UTTERANCE_EDIT').length, 1);
});

test('the persona session is scoped PER CHAT — two chats, two persona sockets', async () => {
    reset();
    const chatA = await connect();
    const personaA = socketFor(chatA, 'user');

    // A different thread with the SAME persona shares no socket slot.
    const conversationB = {
        entityId: 'ai2',
        personaId: 'user',
        participantIds: ['ai2', 'user'],
        participantKey: 'ai2:user',
    };
    useChatStore.setState({ activeConversation: conversationB });
    const baseline = FakeWebSocket.instances.length;
    await connect(conversationB);
    const chatB = FakeWebSocket.instances.slice(baseline);
    const personaB = socketFor(chatB, 'user');

    assert.ok(personaA && personaB);
    assert.notEqual(personaA, personaB, 'a shared entity-user slot would race the two chats');
    assert.equal(FakeWebSocket.instances.length, 4);
    assert.equal(FakeWebSocket.instances.filter((ws) => !ws.closed).length, 4);

    // Sends belong to the OPEN chat only.
    const beforeA = personaA.frames('ENTITY_UTTERANCE').length;
    useChatStore.getState().sendText('user', 'to ai2');
    assert.equal(personaA.frames('ENTITY_UTTERANCE').length, beforeA, 'chat A was not written to');
    assert.equal(personaB.frames('ENTITY_UTTERANCE').length, 1);

    // Leaving chat B closes ITS sessions and leaves chat A's alone.
    useChatStore.getState().closeSocket();
    assert.equal(personaB.closed, true);
    assert.equal(socketFor(chatB, 'ai2').closed, true);
    assert.equal(personaA.closed, false);
    assert.equal(socketFor(chatA, 'ai1').closed, false);

    // Cleanup: close the still-open chat A.
    useChatStore.setState({ activeConversation: CONVERSATION });
    useChatStore.getState().closeSocket();
});

test('leaving a thread closes BOTH participant sessions', async () => {
    reset();
    const instances = await connect();

    useChatStore.getState().closeSocket();

    assert.deepEqual(instances.map((ws) => ws.closed), [true, true]);
    assert.equal(useChatStore.getState().connectionState, 'idle');
});

test('one logical message that arrives twice renders once (dedupe by id)', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    initSuccess(partner, { interactionId: 'int-ai', capabilities: ['chat', 'cognition'] });

    const payload = { message_id: 'm1', entity_id: 'ai1', content: 'hello', message_type: 'text' };
    partner.deliver({ event_id: 'e1', event_type: 'AI_UTTERANCE', status: 'NEW', payload });
    // The same perception relayed under the other event type.
    partner.deliver({ event_id: 'e2', event_type: 'ENTITY_UTTERANCE', status: 'NEW', payload });

    const { messages } = useChatStore.getState();
    assert.equal(messages.length, 1, 'mergeMessages collapses the duplicate by message id');
    assert.equal(messages[0].id, 'm1');
});

test('a partner utterance is relayed to the persona session, once', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    const persona = socketFor(instances, 'user');
    initSuccess(partner, { interactionId: 'int-ai', capabilities: ['chat', 'cognition'] });
    initSuccess(persona, { interactionId: 'int-user', capabilities: ['chat'] });

    const payload = { message_id: 'relay-1', entity_id: 'ai1', content: 'hello', message_type: 'text' };
    partner.deliver({ event_id: 'e1', event_type: 'ENTITY_UTTERANCE', status: 'NEW', payload });
    // A duplicate delivery must not be relayed twice.
    partner.deliver({ event_id: 'e2', event_type: 'ENTITY_UTTERANCE', status: 'NEW', payload });

    assert.equal(persona.frames('ENTITY_UTTERANCE').length, 1, 'the recorder sink got it exactly once');
    assert.equal(persona.frames('ENTITY_UTTERANCE')[0].payload.message_id, 'relay-1');
    assert.equal(partner.frames('ENTITY_UTTERANCE').length, 0, 'never echoed back to its origin');

    // The navigation handle stays the PARTNER's interaction id (deterministic).
    assert.equal(useChatStore.getState().activeConversation.interactionId, 'int-ai');
});

test('the persona session never relays onward (loop safety)', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    const persona = socketFor(instances, 'user');
    initSuccess(partner, { interactionId: 'int-ai', capabilities: ['chat', 'cognition'] });
    initSuccess(persona, { interactionId: 'int-user', capabilities: ['chat'] });

    persona.deliver({
        event_id: 'e1',
        event_type: 'ENTITY_UTTERANCE',
        status: 'NEW',
        payload: { message_id: 'm-user', entity_id: 'user', content: 'hi' },
    });

    assert.equal(partner.frames('ENTITY_UTTERANCE').length, 0, 'relaying it would re-enter cognition');
});

test('a partner session without cognition is not relayed (phone directional rule)', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    const persona = socketFor(instances, 'user');
    initSuccess(partner, { interactionId: 'int-ai', capabilities: ['chat'] });

    partner.deliver({
        event_id: 'e1',
        event_type: 'ENTITY_UTTERANCE',
        status: 'NEW',
        payload: { message_id: 'm1', entity_id: 'ai1', content: 'hi' },
    });

    assert.equal(persona.frames('ENTITY_UTTERANCE').length, 0);
});

test('SET_REPLY_MODE is remembered by every session and pushed to partners only', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    const persona = socketFor(instances, 'user');

    assert.equal(useChatStore.getState().setReplyMode('realistic'), true);

    const partnerFrames = partner.frames('SET_REPLY_MODE');
    assert.equal(partnerFrames.length, 1);
    assert.equal(partnerFrames[0].payload.reply_mode, 'realistic');
    assert.equal(partnerFrames[0].payload.entity_id, 'user', 'the phone names the persona as the changing entity');
    assert.equal(persona.frames('SET_REPLY_MODE').length, 0, 'the persona has no reply pacing');

    // The mode still rides INIT_ENTITY after a fresh connect (reconnect replay).
    reset();
    const reconnected = await connect({ ...CONVERSATION, replyMode: 'realistic' });
    assert.deepEqual(
        reconnected.map((ws) => ws.frames('INIT_ENTITY')[0].payload.reply_mode),
        ['realistic', 'realistic']
    );
});

test('a failing sibling keeps the chat Degraded until it recovers', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    const persona = socketFor(instances, 'user');

    // The persona session is rejected; the partner reports a healthy INIT.
    persona.deliver({
        event_id: 'e-err',
        event_type: 'INIT_ENTITY',
        status: 'ERROR',
        payload: { error: 'entity_not_defined', error_code: 'entity_not_defined' },
    });
    initSuccess(partner, { interactionId: 'int-ai', capabilities: ['chat', 'cognition'] });

    let state = useChatStore.getState();
    assert.equal(state.connectionState, 'error', 'one failed participant means Degraded');
    assert.equal(state.sessionErrors.length, 1, 'the sibling success must not wipe the failure');

    // ...and only ITS recovery clears the slate.
    initSuccess(persona, { interactionId: 'int-user', capabilities: ['chat'] });
    state = useChatStore.getState();
    assert.deepEqual(state.sessionErrors, []);
    assert.equal(state.connectionState, 'connected', 'the chat leaves Degraded once the last session is healthy');
});

// ── Perception dedupe (one engine row per POV, DIFFERENT ids) ─────────────
//
// The engine stores the same logical message once per participant and fans
// each row out to that entity's sessions (lifecycle/chat_fanout_observer.go),
// so both sockets deliver the message with their own row id. `mergeMessages`
// cannot see that; the store folds the second perception instead.

test('a peer-applied message perceived on BOTH sessions renders exactly once', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    const persona = socketFor(instances, 'user');

    // Live DB shapes: same sender/content, each row id belongs to its POV.
    partner.deliver({
        event_id: 'e-partner',
        event_type: 'ENTITY_UTTERANCE',
        status: 'NEW',
        payload: {
            message_id: 'pov-partner',
            entity_id: 'ai1',
            sender_entity_id: 'ai1',
            content: 'shared words',
            message_type: 'text',
            created_at: '2026-01-01T00:00:00.000Z',
        },
    });
    persona.deliver({
        event_id: 'e-user',
        event_type: 'ENTITY_UTTERANCE',
        status: 'NEW',
        payload: {
            message_id: 'pov-user',
            entity_id: 'user',
            sender_entity_id: 'ai1',
            content: 'shared words',
            message_type: 'text',
            created_at: '2026-01-01T00:00:01.000Z',
        },
    });

    const { messages } = useChatStore.getState();
    assert.equal(messages.length, 1, 'one logical message, one bubble');
    assert.equal(messages[0].id, 'pov-partner', 'the first perception stands');
});

test('the same words three minutes apart are a genuine second message', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');

    const frame = (id, createdAt) => ({
        event_id: `e-${id}`,
        event_type: 'ENTITY_UTTERANCE',
        status: 'NEW',
        payload: {
            message_id: id,
            entity_id: 'ai1',
            sender_entity_id: 'ai1',
            content: 'shared words',
            message_type: 'text',
            created_at: createdAt,
        },
    });
    partner.deliver(frame('m-first', '2026-01-01T00:00:00.000Z'));
    partner.deliver(frame('m-later', '2026-01-01T00:03:00.000Z'));

    assert.deepEqual(useChatStore.getState().messages.map((m) => m.id), ['m-first', 'm-later']);
});

test('the same words from different senders stay two perceptions', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    const persona = socketFor(instances, 'user');

    partner.deliver({
        event_id: 'e-ai',
        event_type: 'ENTITY_UTTERANCE',
        status: 'NEW',
        payload: {
            message_id: 'from-ai',
            entity_id: 'ai1',
            sender_entity_id: 'ai1',
            content: 'same words',
            message_type: 'text',
            created_at: '2026-01-01T00:00:00.000Z',
        },
    });
    persona.deliver({
        event_id: 'e-user',
        event_type: 'ENTITY_UTTERANCE',
        status: 'NEW',
        payload: {
            message_id: 'from-user',
            entity_id: 'user',
            sender_entity_id: 'user',
            content: 'same words',
            message_type: 'text',
            created_at: '2026-01-01T00:00:01.000Z',
        },
    });

    assert.deepEqual(useChatStore.getState().messages.map((m) => m.id), ['from-ai', 'from-user']);
});

test('a reconnect tail read does not duplicate a live partner-POV bubble', async () => {
    reset();
    useChatStore.setState({
        messages: [{
            id: 'partner-pov',
            entity_id: 'ai1',
            sender_entity_id: 'ai1',
            content: 'shared words',
            message_type: 'text',
            is_read: true,
            created_at: '2026-01-01T00:00:00.000Z',
        }],
    });
    nextBody = {
        messages: [{
            id: 'persona-pov',
            entity_id: 'user',
            sender_entity_id: 'ai1',
            content: 'shared words',
            message_type: 'text',
            is_read: true,
            created_at: '2026-01-01T00:00:02.000Z',
        }],
    };

    assert.equal(await useChatStore.getState().refreshNewestMessages(), true);
    assert.deepEqual(useChatStore.getState().messages.map((m) => m.id), ['partner-pov']);
});

test('a reconnect tail read still updates a row it already knows by id', async () => {
    reset();
    useChatStore.setState({
        messages: [{
            id: 'live-1',
            entity_id: 'ai1',
            sender_entity_id: 'ai1',
            content: 'old text',
            message_type: 'text',
            is_read: false,
            created_at: '2026-01-01T00:00:00.000Z',
        }],
    });
    nextBody = {
        messages: [{
            id: 'live-1',
            entity_id: 'ai1',
            sender_entity_id: 'ai1',
            content: 'edited text',
            message_type: 'text',
            is_read: true,
            created_at: '2026-01-01T00:00:00.000Z',
        }],
    };

    assert.equal(await useChatStore.getState().refreshNewestMessages(), true);
    const { messages } = useChatStore.getState();
    assert.equal(messages.length, 1);
    assert.equal(messages[0].content, 'edited text', 'same-id rows still merge their fields');
    assert.equal(messages[0].is_read, true);
});

// ── Avatar stage wiring (phase 4-1) ───────────────────────────────────────
//
// The engine broadcasts `AI_EXPRESSION_UPDATE` / `APPEARANCE_UPDATE` to an
// entity's sessions and asks each presence to register at session start
// (`avatar/handlers.go` RequestCapabilitiesEvent → pending events, ~500 ms
// after INIT). These tests drive those frames through the REAL socket double
// into the REAL store, and assert the stage/store outcome — not internals.

test('AI_EXPRESSION_UPDATE feeds the store and the live stage, and never the history', async () => {
    reset();
    const stage = fakeStageHandle();
    useAvatarStageStore.getState().registerStageHandle('ai1', stage);
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');

    partner.deliver({
        event_id: 'expr-1',
        event_type: 'AI_EXPRESSION_UPDATE',
        status: 'SUCCESS',
        payload: {
            emotional_state: 'happy',
            facial_expression: 'smile',
            expression_key: 'joy',
            expression_set: 'character',
            source: 'turn',
            dominant_emotion: 'joy',
            dominant_intensity: 0.72,
            entity_id: 'ai1',
            message_id: 'm-1',
        },
    });

    const stored = useAvatarStageStore.getState().currentExpressionFor('ai1');
    assert.equal(stored.expression_key, 'joy', 'the snake_case payload is parsed verbatim');
    assert.equal(stored.dominant_intensity, 0.72);

    assert.equal(stage.dispatched.length, 1, 'the live stage got the StageEvent');
    assert.equal(stage.dispatched[0].type, 'AI_EXPRESSION_UPDATE');
    assert.equal(stage.dispatched[0].payload.expression_key, 'joy');

    assert.deepEqual(useChatStore.getState().messages, [], 'a face is not a message');
});

test('APPEARANCE_UPDATE hot-swaps the manifest on the same stage instance', async () => {
    reset();
    jsonByUrl.set('/avatar/entities/ai1/state', stateBody([appearance('a1')]));
    const stage = fakeStageHandle();
    useAvatarStageStore.getState().registerStageHandle('ai1', stage);

    const instances = await connect();
    await settle();
    assert.equal(useAvatarStageStore.getState().activeAppearanceByEntity.ai1.active_appearance.id, 'a1');

    // The engine re-points the binding (phase 8 reveal), then announces it.
    jsonByUrl.set('/avatar/entities/ai1/state', stateBody([appearance('a2')]));
    jsonByUrl.set('/avatar/library/lib-a2/manifest', resolvedManifest('lib-a2'));

    socketFor(instances, 'ai1').deliver({
        event_id: 'app-1',
        event_type: 'APPEARANCE_UPDATE',
        status: 'SUCCESS',
        payload: { entity_id: 'ai1', appearance_id: 'a2', reason: 'reveal' },
    });
    await settle();

    assert.equal(stage.destroyed, false, 'the instance survives the swap');
    assert.equal(stage.loaded.length, 1, 'the new manifest is loaded on it');
    assert.equal(stage.loaded[0].id, 'a2');
    assert.equal(stage.loaded[0].library_item_id, 'lib-a2');
    assert.ok(
        stage.dispatched.some((event) => event.type === 'APPEARANCE_UPDATE'),
        'the reducer also saw the update (preview/reason)',
    );
    assert.equal(
        useAvatarStageStore.getState().activeAppearanceByEntity.ai1.active_appearance.id,
        'a2',
        'the cached snapshot follows the engine',
    );
});

test('AVATAR_V1_REQUEST_CAPABILITIES is answered with the desktop register events', async () => {
    reset();
    jsonByUrl.set(
        '/avatar/entities/ai1/state',
        stateBody([appearance('a1', 'lib-a1', '["neutral","joy"]', '["guarded"]')]),
    );
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    await settle();

    partner.deliver({
        event_id: 'req-1',
        event_type: 'AVATAR_V1_REQUEST_CAPABILITIES',
        status: 'NEW',
        payload: { entity_id: 'ai1' },
    });
    await settle();

    const expressions = partner.frames('AVATAR_V1_REGISTER_EXPRESSIONS');
    assert.equal(expressions.length, 1, 'one register per session, on the asking socket');
    assert.deepEqual(expressions[0].payload, {
        plugin_id: 'soulbits.desktop.ui',
        entries: [{ key: 'neutral' }, { key: 'joy' }],
    });
    const stances = partner.frames('AVATAR_V1_REGISTER_STANCES');
    assert.equal(stances.length, 1);
    assert.deepEqual(stances[0].payload, {
        plugin_id: 'soulbits.desktop.ui',
        entries: [{ key: 'guarded' }],
    });
});

test('the register answer is silent when the bound appearance declares no set', async () => {
    reset();
    // expression_keys_json "null" = "every key the profile offers": the desktop
    // cannot name those keys, so it must not claim a plugin vocabulary.
    jsonByUrl.set('/avatar/entities/ai1/state', stateBody([appearance('a1', 'lib-a1', 'null')]));
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');
    await settle();

    partner.deliver({
        event_id: 'req-2',
        event_type: 'AVATAR_V1_REQUEST_CAPABILITIES',
        status: 'NEW',
        payload: { entity_id: 'ai1' },
    });
    await settle();

    assert.equal(partner.frames('AVATAR_V1_REGISTER_EXPRESSIONS').length, 0);
    assert.equal(partner.frames('AVATAR_V1_REGISTER_STANCES').length, 0);
});

test('malformed avatar payloads degrade to warnings, never errors or history', async () => {
    reset();
    const stage = fakeStageHandle();
    useAvatarStageStore.getState().registerStageHandle('ai1', stage);
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');

    assert.doesNotThrow(() => {
        partner.deliver({
            event_id: 'bad-1',
            event_type: 'AI_EXPRESSION_UPDATE',
            status: 'SUCCESS',
            payload: {},
        });
        partner.deliver({
            event_id: 'bad-2',
            event_type: 'AI_EXPRESSION_UPDATE',
            status: 'SUCCESS',
            payload: 'not an object',
        });
        partner.deliver({
            event_id: 'bad-3',
            event_type: 'APPEARANCE_UPDATE',
            status: 'SUCCESS',
            payload: { entity_id: 'ai1' },
        });
        partner.deliver({
            event_id: 'bad-4',
            event_type: 'AVATAR_V1_REQUEST_CAPABILITIES',
            status: 'NEW',
            payload: {},
        });
    });
    await settle();

    assert.equal(useAvatarStageStore.getState().currentExpressionFor('ai1'), null);
    assert.equal(stage.loaded.length, 0, 'no manifest was loaded');
    assert.deepEqual(useChatStore.getState().messages, []);
    assert.equal(useChatStore.getState().connectionState, 'connected', 'a bad face never degrades the chat');
});

test('unknown engine event types pass through to the store switch', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');

    const seen = [];
    const original = useChatStore.getState().handleSocketEvent;
    useChatStore.setState({
        handleSocketEvent: (type, payload, meta) => {
            seen.push([type, payload?.event_type ?? null]);
            return original(type, payload, meta);
        },
    });

    try {
        partner.deliver({
            event_id: 'future-1',
            event_type: 'SOME_FUTURE_ENGINE_EVENT',
            status: 'NEW',
            payload: { anything: true },
        });
    } finally {
        useChatStore.setState({ handleSocketEvent: original });
    }

    assert.deepEqual(
        seen,
        [['event', 'SOME_FUTURE_ENGINE_EVENT']],
        'the socket filters nothing: every frame reaches the store switch',
    );
});


// ── Stage activity channels (phase 3-3) ──────────────────────────────────
//
// The engine emits these for real turns; the dev stage-input endpoint emits the
// same shapes. Before 3-3 the desktop only forwarded the five face/appearance
// events, so an utterance/STT/typing frame never reached a rig and the
// speaking / listening / thinking channels could not be driven at all.

test('ENTITY_UTTERANCE opens the stage speaking window (chat history unchanged by the face)', async () => {
    reset();
    const stage = fakeStageHandle();
    useAvatarStageStore.getState().registerStageHandle('ai1', stage);
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');

    partner.deliver({
        event_id: 'utt-1',
        event_type: 'ENTITY_UTTERANCE',
        status: 'NEW',
        payload: {
            message_id: 'm-utt-1',
            entity_id: 'ai1',
            type: 'UTTERANCE_VERBAL',
            content: 'hello',
            audio_duration: 2.5,
        },
    });
    await settle();

    const forwarded = stage.dispatched.find((event) => event.type === 'ENTITY_UTTERANCE');
    assert.ok(forwarded, 'the stage received the utterance');
    assert.equal(forwarded.payload.audio_duration, 2.5, 'the self-closing window bound survives');
});

test('STT speech events are forwarded as the listening channel', async () => {
    reset();
    const stage = fakeStageHandle();
    useAvatarStageStore.getState().registerStageHandle('ai1', stage);
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');

    partner.deliver({ event_id: 'stt-1', event_type: 'STT_SPEECH_STARTED', status: 'SUCCESS', payload: {} });
    partner.deliver({ event_id: 'stt-2', event_type: 'STT_SPEECH_STOPPED', status: 'SUCCESS', payload: {} });
    await settle();

    assert.deepEqual(
        stage.dispatched.map((event) => event.type),
        ['STT_SPEECH_STARTED', 'STT_SPEECH_STOPPED'],
    );
});

test('TYPING_INDICATOR drives the thinking channel and the chat flag', async () => {
    reset();
    const stage = fakeStageHandle();
    useAvatarStageStore.getState().registerStageHandle('ai1', stage);
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');

    partner.deliver({
        event_id: 'think-1',
        event_type: 'TYPING_INDICATOR',
        status: 'NEW',
        payload: { entity_id: 'ai1', is_typing: true },
    });
    await settle();

    assert.equal(useChatStore.getState().typingByEntity.ai1, true);
    const forwarded = stage.dispatched.find((event) => event.type === 'TYPING_INDICATOR');
    assert.ok(forwarded);
    assert.equal(forwarded.payload.is_typing, true);
});

test('host/viseme and host/playback carry the mouth channel (fallback entity for playback)', async () => {
    reset();
    const stage = fakeStageHandle();
    useAvatarStageStore.getState().registerStageHandle('ai1', stage);
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');

    partner.deliver({
        event_id: 'vis-1',
        event_type: 'host/viseme',
        status: 'SUCCESS',
        payload: { entity_id: 'ai1', viseme: 'aa', amplitude: 0.8 },
    });
    // host/playback{active:false} has no entity id: the session entity is used.
    partner.deliver({
        event_id: 'play-1',
        event_type: 'host/playback',
        status: 'SUCCESS',
        payload: { active: false },
    });
    await settle();

    assert.deepEqual(
        stage.dispatched.map((event) => event.type),
        ['host/viseme', 'host/playback'],
    );
    assert.equal(stage.dispatched[0].payload.viseme, 'aa');
});

test('activity events reach no stage in chat-only (the dispatch is a no-op, never a throw)', async () => {
    reset();
    const instances = await connect();
    const partner = socketFor(instances, 'ai1');

    assert.doesNotThrow(() => {
        partner.deliver({ event_id: 'stt-3', event_type: 'STT_SPEECH_STARTED', status: 'SUCCESS', payload: {} });
        partner.deliver({
            event_id: 'think-2',
            event_type: 'TYPING_INDICATOR',
            status: 'NEW',
            payload: { entity_id: 'ai1', is_typing: true },
        });
    });
    await settle();
    assert.equal(useChatStore.getState().typingByEntity.ai1, true, 'chat still sees the flag');
});
