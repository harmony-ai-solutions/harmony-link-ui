/**
 * Host-side façade over the shared expression-set editor model (avatar feature
 * phase 4-2, Correction B).
 *
 * The RULES live in `@soulbitsai/avatar-profile-client` (`expressionSet.ts`): the
 * schema decoder, the engine-mirroring validator, core-9 locking, the
 * description-required rule and the undo/redo stack. This module must never
 * re-implement any of that — it only:
 *
 *   - shapes the stored `character.expressions` value into an editor state;
 *   - groups entries for the Simple (core-9) and Advanced tiers;
 *   - offers the idle-rule quick list;
 *   - adds the ONE operation the model does not expose (editing an entry's
 *     `variants` map), by building a candidate document and committing it through
 *     the model's own validator, with the same undo-stack semantics.
 *
 * Every operation that can be refused returns or throws a
 * `ExpressionSetValidationError`, whose `issues[].code` is the engine-facing
 * vocabulary (e.g. `expression_entry_locked`, `expression_entry_description`).
 * The UI surfaces those codes; it never invents its own.
 */

import {
    CORE_EXPRESSION_KEYS,
    ENTRY_KIND_EXPRESSION,
    ENTRY_KIND_STANCE,
    ExpressionSetValidationError,
    IDLE_RULE_EMOTIONS,
    IDLE_SIGNAL_MISSING,
    RULE_OPS,
    addEntry,
    addIdleRule,
    canRedo,
    canUndo,
    createEditorState,
    editIdleRule,
    idleRule,
    idleRuleValueBounds,
    isCoreExpressionKey,
    parse,
    redo,
    removeEntry,
    removeIdleRule,
    serialize,
    setDescription,
    toWireShape,
    toggleHidden,
    tryParse,
    undo,
    visibleExpressionKeys,
    visibleStanceKeys,
} from '@soulbitsai/avatar-profile-client';

/** The engine's nine locked core keys, in canonical order. */
export const CORE_KEYS = Object.freeze([...CORE_EXPRESSION_KEYS]);

/**
 * Start an editor on a stored document, without throwing.
 *
 * `raw` may be the stored value (`character_profiles.extensions[
 * "character.expressions"]`: a JSON string, an object or `null`). An absent
 * document starts from the empty core-materialized set, like the model does.
 *
 * @param {unknown} raw
 * @returns {{ok: true, state: import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState, issues: []}
 *   | {ok: false, state: null, issues: import('@soulbitsai/avatar-profile-client').ExpressionSetIssue[]}}
 */
export function safeCreateEditorState(raw) {
    const result = tryParse(raw);
    if (!result.ok) return { ok: false, state: null, issues: result.issues };
    try {
        return { ok: true, state: createEditorState(raw === null ? undefined : raw), issues: [] };
    } catch (error) {
        return { ok: false, state: null, issues: issuesOf(error) };
    }
}

/**
 * Flatten any thrown editor/validation error into issue objects.
 *
 * @param {unknown} error
 * @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetIssue[]}
 */
export function issuesOf(error) {
    if (error instanceof ExpressionSetValidationError) return [...error.issues];
    const message = error instanceof Error ? error.message : String(error);
    return [{ code: 'expression_set_schema', message }];
}

/**
 * The locked core-9 rows for the Simple tier, in canonical order.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @returns {Array<{key: string, hidden: boolean, description: string, locked: true}>}
 */
export function coreRows(state) {
    const byKey = new Map((state?.doc?.entries ?? []).map((entry) => [entry.key, entry]));
    return CORE_KEYS.map((key) => {
        const entry = byKey.get(key);
        return {
            key,
            hidden: entry?.hidden === true,
            description: typeof entry?.description === 'string' ? entry.description : '',
            locked: true,
        };
    });
}

/**
 * The author-added rows (custom expressions and every stance).
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @returns {Array<Object>}
 */
export function customRows(state) {
    return (state?.doc?.entries ?? []).filter((entry) => !isCoreExpressionKey(entry.key));
}

/**
 * One entry from the document, or `null`.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @param {string} key
 * @returns {Object|null}
 */
export function entryByKey(state, key) {
    return (state?.doc?.entries ?? []).find((entry) => entry.key === key) ?? null;
}

/**
 * Flip one core key's hidden flag. The model refuses hiding a visible `neutral`
 * (`expression_set_neutral`) and is the single source of that rule.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @param {string} key
 * @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState}
 */
export function toggleEntryHidden(state, key) {
    return toggleHidden(state, key);
}

/**
 * Set or clear an entry's description (required for non-core keys).
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @param {string} key
 * @param {string} description
 * @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState}
 */
export function updateEntryDescription(state, key, description) {
    return setDescription(state, key, description);
}

/**
 * Add a custom expression/stance. A missing description is refused by the model
 * with `expression_entry_description`.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @param {{key: string, description: string, kind?: string}} input
 * @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState}
 */
export function addCustomEntry(state, input) {
    return addEntry(state, {
        key: input.key,
        kind: input.kind === ENTRY_KIND_STANCE ? ENTRY_KIND_STANCE : ENTRY_KIND_EXPRESSION,
        description: input.description,
    });
}

/**
 * Remove a custom entry. Core keys are locked present
 * (`expression_entry_locked`) — the model enforces it.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @param {string} key
 * @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState}
 */
export function removeCustomEntry(state, key) {
    return removeEntry(state, key);
}

/**
 * Replace an entry's `variants` map (Advanced tier).
 *
 * The model has no variant setter, so this builds a candidate document, runs it
 * through the model's own validator (`parse(toWireShape(candidate))`) and
 * commits with the model's undo-stack semantics. An empty map removes the
 * field, matching the serializer.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @param {string} key
 * @param {Record<string, string>} variants
 * @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState}
 */
export function setEntryVariants(state, key, variants) {
    const index = state.doc.entries.findIndex((entry) => entry.key === key);
    if (index < 0) {
        throw new ExpressionSetValidationError([
            { code: 'expression_entry_unknown', message: `entry ${JSON.stringify(key)} does not exist` },
        ]);
    }
    const entries = state.doc.entries.map((entry) => {
        if (entry.key !== key) return { ...entry };
        const next = { ...entry };
        const cleaned = {};
        for (const [name, value] of Object.entries(variants ?? {})) {
            const trimmedName = String(name).trim();
            if (trimmedName === '') continue;
            cleaned[trimmedName] = String(value ?? '');
        }
        if (Object.keys(cleaned).length > 0) next.variants = cleaned;
        else delete next.variants;
        return next;
    });
    const candidate = { version: state.doc.version, entries, idleRules: state.doc.idleRules };
    const result = tryParse(toWireShape(candidate));
    if (!result.ok) throw new ExpressionSetValidationError(result.issues);
    /* c8 ignore next */
    if (result.doc === null) throw new ExpressionSetValidationError([]);
    return { doc: result.doc, past: [...state.past, state.doc], future: [] };
}

/** @returns {boolean} */
export function canUndoEdit(state) {
    return canUndo(state);
}

/** @returns {boolean} */
export function canRedoEdit(state) {
    return canRedo(state);
}

/** @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} */
export function undoEdit(state) {
    return undo(state);
}

/** @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} */
export function redoEdit(state) {
    return redo(state);
}

/**
 * The canonical engine JSON for the current document (snake_case wire shape).
 * Refuses an invalid document with `ExpressionSetValidationError`.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @returns {string}
 */
export function exportJson(state) {
    return serialize(state.doc);
}

/**
 * Import a `character.expressions` JSON document (Advanced tier).
 *
 * Accepts the same shapes `parse` accepts. A `null` document means "clear the
 * registry" and is imported as the empty core-materialized set so the tiered
 * editor always has something valid to show.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @param {unknown} raw
 * @returns {{ok: true, state: import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState, issues: []}
 *   | {ok: false, state: null, issues: Array<Object>}}
 */
export function importJson(state, raw) {
    const result = tryParse(raw);
    if (!result.ok) return { ok: false, state: null, issues: result.issues };
    const doc = result.doc ?? parse({ version: 1, entries: [] });
    /* c8 ignore next */
    if (doc === null) return { ok: false, state: null, issues: [] };
    return { ok: true, state: { doc, past: [...state.past, state.doc], future: [] }, issues: [] };
}

/**
 * Quick idle-rule presets for the Simple tier.
 *
 * Each is a complete `IdleRule` input; `addQuickRule` still validates visibility
 * and bounds through the shared model. `missing` is the derived "misses you"
 * strength in `[0,1]`; every emotion is `[0,10]`.
 */
export const IDLE_QUICK_RULES = Object.freeze([
    Object.freeze({
        id: 'missing_you',
        when: Object.freeze({ emotion: IDLE_SIGNAL_MISSING, op: '>=', value: 0.6 }),
        then: Object.freeze({ key: 'joy' }),
    }),
    Object.freeze({
        id: 'calm',
        when: Object.freeze({ emotion: 'anger', op: '<=', value: 2 }),
        then: Object.freeze({ key: 'neutral' }),
    }),
    Object.freeze({
        id: 'happy',
        when: Object.freeze({ emotion: 'joy', op: '>=', value: 7 }),
        then: Object.freeze({ key: 'joy' }),
    }),
    Object.freeze({
        id: 'uneasy',
        when: Object.freeze({ emotion: 'fear', op: '>=', value: 6 }),
        then: Object.freeze({ key: 'fear' }),
    }),
]);

/**
 * Can this quick rule be added to the current document? (Its `then.key` must be
 * a visible expression key, and any emotion is always in the closed vocabulary.)
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @param {{then: {key: string}}} preset
 * @returns {boolean}
 */
export function quickRuleAvailable(state, preset) {
    if (!preset?.then?.key) return false;
    return visibleExpressionKeys(state.doc).includes(preset.then.key);
}

/**
 * Append one quick idle rule, validated by the shared model.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @param {string} presetId
 * @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState}
 */
export function addQuickRule(state, presetId) {
    const preset = IDLE_QUICK_RULES.find((rule) => rule.id === presetId);
    if (!preset) {
        throw new ExpressionSetValidationError([
            { code: 'expression_idle_rule', message: `unknown quick rule ${JSON.stringify(presetId)}` },
        ]);
    }
    return addIdleRule(state, idleRule({
        emotion: preset.when.emotion,
        op: preset.when.op,
        value: preset.when.value,
        key: preset.then.key,
    }));
}

/**
 * Add a fully-authored idle rule (Advanced builder).
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @param {{emotion: string, op: string, value: number, key: string, stance?: string}} input
 * @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState}
 */
export function addCustomIdleRule(state, input) {
    return addIdleRule(state, idleRule(input));
}

/** @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} */
export function editRule(state, index, rule) {
    return editIdleRule(state, index, rule);
}

/** @returns {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} */
export function removeRule(state, index) {
    return removeIdleRule(state, index);
}

/**
 * Value bounds for one idle-rule signal (`missing` is `[0,1]`, emotions `[0,10]`).
 *
 * @param {string} emotion
 * @returns {{min: number, max: number}}
 */
export function ruleValueBounds(emotion) {
    return idleRuleValueBounds(emotion);
}

/**
 * The closed vocabularies the Advanced idle-rule builder offers.
 *
 * @returns {{emotions: readonly string[], ops: readonly string[]}}
 */
export function idleRuleVocabulary() {
    return { emotions: [...IDLE_RULE_EMOTIONS], ops: [...RULE_OPS] };
}

/**
 * Visible keys for the two binding pickers: derived from the SAME document the
 * editor is saving, so the picker can never offer a key the character dropped.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetDoc|null} doc
 * @returns {{expressions: string[], stances: string[]}}
 */
export function bindingVocabulary(doc) {
    if (!doc) return { expressions: [], stances: [] };
    return {
        expressions: visibleExpressionKeys(doc),
        stances: visibleStanceKeys(doc),
    };
}

/**
 * A short, read-only summary for the editor header.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetEditorState} state
 * @returns {{core: number, custom: number, stances: number, idleRules: number}}
 */
export function editorSummary(state) {
    const entries = state?.doc?.entries ?? [];
    return {
        core: entries.filter((entry) => isCoreExpressionKey(entry.key)).length,
        custom: entries.filter((entry) => !isCoreExpressionKey(entry.key) && entry.kind === ENTRY_KIND_EXPRESSION).length,
        stances: entries.filter((entry) => entry.kind === ENTRY_KIND_STANCE).length,
        idleRules: state?.doc?.idleRules?.length ?? 0,
    };
}

/** Re-exported so components do not import the package's internals directly. */
export {
    ENTRY_KIND_EXPRESSION,
    ENTRY_KIND_STANCE,
    IDLE_SIGNAL_MISSING,
    isCoreExpressionKey,
    visibleExpressionKeys,
    visibleStanceKeys,
};
