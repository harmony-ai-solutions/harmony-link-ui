/**
 * Phase 4-2 — appearance-binding rules.
 *
 * These are the two host-side rules the engine enforces but the shared model
 * cannot see: the declared key subset must belong to the character's set, and
 * only one binding may be active. Both are mirrored here so the panel refuses
 * the save before a round trip.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '@soulbitsai/avatar-profile-client';
import {
    activeAppearance,
    appearanceToDraft,
    createAppearanceDraft,
    expressionKeyOptions,
    gatingLintFor,
    keySubsetLabel,
    moveAppearance,
    nextSortOrder,
    sortAppearances,
    stanceKeyOptions,
    subsetViolations,
    validateAppearanceDraft,
    withSingleActive,
} from './avatarBindingUtils.js';

const characterDoc = parse({
    version: 1,
    entries: [
        { key: 'smirk', description: 'a knowing smirk' },
        { key: 'bow', kind: 'stance', description: 'a small bow' },
    ],
});

const draft = (overrides = {}) => createAppearanceDraft({
    libraryItemId: 'lib-1',
    label: 'Auri',
    ...overrides,
});

test('the character vocabulary splits expressions from stances (core-9 included)', () => {
    assert.deepEqual(expressionKeyOptions(characterDoc), [
        'smirk', 'joy', 'sadness', 'trust', 'disgust', 'fear', 'anger', 'surprise', 'anticipation', 'neutral',
    ]);
    assert.deepEqual(stanceKeyOptions(characterDoc), ['bow']);
    assert.deepEqual(expressionKeyOptions(null), []);
});

test('subsetViolations: null means "all keys" and is always valid', () => {
    assert.deepEqual(subsetViolations(null, ['joy']), []);
    assert.deepEqual(subsetViolations(['joy'], ['joy']), []);
    assert.deepEqual(subsetViolations(['joy', 'smirk', 'nope'], ['joy', 'smirk']), ['nope']);
});

test('validateAppearanceDraft accepts a draft whose keys belong to the set', () => {
    const result = validateAppearanceDraft(
        draft({ expressionKeys: ['smirk', 'joy'], stanceKeys: ['bow'], gatingText: 'Only after we talk.' }),
        { doc: characterDoc },
    );
    assert.equal(result.ok, true);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.warnings, []);
});

test('validateAppearanceDraft refuses keys outside the character set', () => {
    const result = validateAppearanceDraft(
        draft({ expressionKeys: ['smirk', 'flirt'], stanceKeys: ['joy'] }),
        { doc: characterDoc },
    );
    assert.equal(result.ok, false);
    const codes = result.errors.map((issue) => issue.code);
    assert.ok(codes.includes('expression_keys_not_in_set'));
    assert.ok(codes.includes('stance_keys_not_in_set'), 'a stance cannot be an expression key');
    const expressionError = result.errors.find((issue) => issue.code === 'expression_keys_not_in_set');
    assert.deepEqual(expressionError.keys, ['flirt']);
});

test('validateAppearanceDraft requires a library item and a known visibility', () => {
    assert.equal(validateAppearanceDraft(draft({ libraryItemId: '' })).errors[0].code, 'library_item_required');
    assert.equal(
        validateAppearanceDraft(draft({ visibility: 'secret' })).errors.some((issue) => issue.code === 'visibility_invalid'),
        true,
    );
    assert.equal(validateAppearanceDraft(draft({ visibility: '' })).ok, true, 'unset is legal engine-side');
});

test('gating text: the length guard is an error, the partner heuristic is a warning', () => {
    const tooLong = gatingLintFor('x'.repeat(281));
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong.errors[0].code, 'gating_text_too_long');
    assert.equal(tooLong.length, 281);

    const otherPartner = gatingLintFor('You are not like my other partner.');
    assert.equal(otherPartner.ok, true, 'warnings never block saving');
    assert.equal(otherPartner.warnings[0].code, 'gating_text_mentions_another_partner');
    assert.ok(otherPartner.warnings[0].match.includes('other partner'));

    const named = gatingLintFor('Bram would never say that.', { partners: ['Bram'] });
    assert.equal(named.warnings[0].code, 'gating_text_mentions_another_partner');
    assert.equal(named.warnings[0].match, 'Bram');

    const clean = gatingLintFor('Only when we are alone.');
    assert.deepEqual(clean.warnings, []);
    assert.equal(clean.ok, true);
});

test('validateAppearanceDraft surfaces a too-long gate as a blocking error', () => {
    const result = validateAppearanceDraft(draft({ gatingText: 'x'.repeat(300) }), { doc: characterDoc });
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].code, 'gating_text_too_long');
});

test('withSingleActive mirrors the engine: exactly the chosen binding stays active', () => {
    const rows = [
        { id: 'a', isActive: true },
        { id: 'b', isActive: false },
        { id: 'c', isActive: false },
    ];
    assert.deepEqual(withSingleActive(rows, 'b').map((row) => row.isActive), [false, true, false]);
    assert.deepEqual(withSingleActive(rows, null).map((row) => row.isActive), [false, false, false]);
    assert.equal(activeAppearance(withSingleActive(rows, 'c')).id, 'c');
    assert.equal(activeAppearance(rows).id, 'a');
});

test('sorting and moving bindings uses sort_order, then id', () => {
    const rows = [
        { id: 'b', sortOrder: 2 },
        { id: 'a', sortOrder: 1 },
        { id: 'c', sortOrder: 2 },
    ];
    assert.deepEqual(sortAppearances(rows).map((row) => row.id), ['a', 'b', 'c']);
    assert.equal(nextSortOrder(rows), 3);
    assert.equal(nextSortOrder([]), 0);

    const moved = moveAppearance(rows, 'c', -1);
    assert.equal(moved.changed, true);
    assert.deepEqual(moved.ids, ['a', 'c', 'b']);

    assert.deepEqual(moveAppearance(rows, 'a', -1), { ids: ['a', 'b', 'c'], changed: false });
    assert.deepEqual(moveAppearance(rows, 'c', 1), { ids: ['a', 'b', 'c'], changed: false });
});

test('appearanceToDraft round-trips the engine row and defaults a null subset to "all"', () => {
    const converted = appearanceToDraft({
        id: 'app-1',
        libraryItemId: 'lib-1',
        label: 'Auri',
        gatingText: 'later',
        visibility: 'private',
        expressionKeys: null,
        stanceKeys: ['bow'],
        isActive: true,
        sortOrder: 4,
    });
    assert.equal(converted.expressionKeys, null);
    assert.deepEqual(converted.stanceKeys, ['bow']);
    assert.equal(converted.isActive, true);
    assert.equal(converted.sortOrder, 4);
    assert.equal(keySubsetLabel(null, (key) => key), 'bindings.keys.all');
    assert.equal(keySubsetLabel([], (key) => key), 'bindings.keys.none');
    assert.equal(keySubsetLabel(['joy', 'smirk'], (key) => key), 'joy, smirk');
});
