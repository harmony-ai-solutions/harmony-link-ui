/**
 * Phase 4-2 — the tiered editor's use of the shared 2-2 model.
 *
 * Every refusal below is asserted by the MODEL's code, not by a string this
 * repo invented: `expression_entry_locked`, `expression_entry_description`,
 * `expression_set_neutral`. If the shared validator changes, these fail.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CORE_KEYS,
    addCustomEntry,
    addQuickRule,
    canRedoEdit,
    canUndoEdit,
    coreRows,
    customRows,
    editorSummary,
    entryByKey,
    exportJson,
    importJson,
    quickRuleAvailable,
    redoEdit,
    removeCustomEntry,
    removeRule,
    safeCreateEditorState,
    setEntryVariants,
    toggleEntryHidden,
    undoEdit,
    updateEntryDescription,
    IDLE_QUICK_RULES,
} from './avatarExpressionUtils.js';

const fresh = () => {
    const result = safeCreateEditorState(null);
    assert.equal(result.ok, true);
    return result.state;
};

const codeOf = (fn) => {
    try {
        fn();
    } catch (error) {
        return error.code;
    }
    return null;
};

test('an absent document starts from the nine core keys, all visible', () => {
    const state = fresh();
    assert.deepEqual(state.doc.entries.map((entry) => entry.key), [...CORE_KEYS]);
    assert.deepEqual(coreRows(state).map((row) => row.key), [...CORE_KEYS]);
    assert.equal(coreRows(state).every((row) => row.locked && !row.hidden), true);
    assert.deepEqual(customRows(state), []);
});

test('core keys are locked present — remove is refused by the model', () => {
    const state = fresh();
    assert.equal(
        codeOf(() => removeCustomEntry(state, 'joy')),
        'expression_entry_locked',
    );
    assert.equal(
        codeOf(() => removeCustomEntry(state, 'nope')),
        'expression_entry_unknown',
    );
});

test('the fallback floor cannot be hidden: neutral must stay visible', () => {
    const state = fresh();
    assert.equal(
        codeOf(() => toggleEntryHidden(state, 'neutral')),
        'expression_set_neutral',
    );
    const hiddenJoy = toggleEntryHidden(state, 'joy');
    assert.equal(coreRows(hiddenJoy).find((row) => row.key === 'joy').hidden, true);
});

test('a custom entry requires a description (the engine rule)', () => {
    const state = fresh();
    assert.equal(
        codeOf(() => addCustomEntry(state, { key: 'smirk' })),
        'expression_entry_description',
    );
    assert.equal(
        codeOf(() => addCustomEntry(state, { key: 'smirk', description: '   ' })),
        'expression_entry_description',
    );
    const added = addCustomEntry(state, { key: 'smirk', description: 'a knowing smirk' });
    assert.equal(customRows(added).length, 1);
    assert.equal(customRows(added)[0].source, 'custom');
    assert.equal(editorSummary(added).custom, 1);
});

test('clearing a custom description is refused; clearing a core one is allowed', () => {
    const added = addCustomEntry(fresh(), { key: 'smirk', description: 'a smirk' });
    assert.equal(
        codeOf(() => updateEntryDescription(added, 'smirk', '')),
        'expression_entry_description',
    );
    const core = updateEntryDescription(added, 'joy', 'a bright grin');
    assert.equal(entryByKey(core, 'joy').description, 'a bright grin');
    const cleared = updateEntryDescription(core, 'joy', '');
    assert.equal(entryByKey(cleared, 'joy').description, undefined);
});

test('every operation rides the undo/redo stack', () => {
    const state = fresh();
    assert.equal(canUndoEdit(state), false);
    const added = addCustomEntry(state, { key: 'smirk', description: 'a smirk' });
    assert.equal(canUndoEdit(added), true);
    const undone = undoEdit(added);
    assert.equal(customRows(undone).length, 0);
    assert.equal(canRedoEdit(undone), true);
    assert.equal(customRows(redoEdit(undone)).length, 1);
});

test('stance entries round-trip as stances', () => {
    const state = addCustomEntry(fresh(), { key: 'bow', kind: 'stance', description: 'a small bow' });
    assert.equal(entryByKey(state, 'bow').kind, 'stance');
    assert.equal(editorSummary(state).stances, 1);
});

test('variants edits are validated through the model and keep undo history', () => {
    const state = addCustomEntry(fresh(), { key: 'smirk', description: 'a smirk' });
    const withVariants = setEntryVariants(state, 'smirk', { left: 'up', right: 'down' });
    assert.deepEqual(entryByKey(withVariants, 'smirk').variants, { left: 'up', right: 'down' });
    assert.equal(canUndoEdit(withVariants), true);

    const cleared = setEntryVariants(withVariants, 'smirk', {});
    assert.equal(entryByKey(cleared, 'smirk').variants, undefined, 'an empty map removes the field');

    assert.equal(
        codeOf(() => setEntryVariants(state, 'nope', { a: 'b' })),
        'expression_entry_unknown',
    );
});

test('export → import is a canonical round trip', () => {
    let state = addCustomEntry(fresh(), { key: 'smirk', description: 'a smirk' });
    state = toggleEntryHidden(state, 'joy');
    const json = exportJson(state);
    assert.equal(json.includes('"idle_rules"'), false, 'no idle_rules key when there are none');

    const reimported = importJson(fresh(), json);
    assert.equal(reimported.ok, true);
    assert.equal(exportJson(reimported.state), json);
});

test('import refuses malformed JSON and keeps the current document intact', () => {
    const state = fresh();
    const result = importJson(state, '{ not json');
    assert.equal(result.ok, false);
    assert.equal(result.issues[0].code, 'expression_set_schema');
    assert.equal(state.doc.entries.length, 9);
});

test('quick idle rules are appended through the model, and hide the ones that need a hidden key', () => {
    const state = fresh();
    const withRule = addQuickRule(state, 'calm');
    assert.equal(withRule.doc.idleRules.length, 1);
    assert.deepEqual(withRule.doc.idleRules[0].then, { key: 'neutral' });
    assert.equal(removeRule(withRule, 0).doc.idleRules.length, 0);

    const happy = IDLE_QUICK_RULES.find((rule) => rule.id === 'happy');
    assert.equal(quickRuleAvailable(state, happy), true);
    const joyHidden = toggleEntryHidden(state, 'joy');
    assert.equal(quickRuleAvailable(joyHidden, happy), false);
});

test('an invalid stored document is reported instead of throwing', () => {
    const result = safeCreateEditorState({ version: 9, entries: [] });
    assert.equal(result.ok, false);
    assert.equal(result.issues[0].code, 'expression_set_version');
    assert.equal(result.state, null);
});
