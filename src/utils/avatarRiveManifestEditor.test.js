/**
 * Phase 6-2 — Rive manifest editor model.
 *
 * Pins the two translations the editor performs (document ↔ rows) and the
 * delegation to the shared `validateRiveManifest()` (structured issues, not a
 * re-implementation).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    draftFromManifest,
    isCanonicalViseme,
    manifestFromDraft,
    riveAssetsOf,
    riveInventoryOf,
    validateDraft,
    visemeOptions,
} from './avatarRiveManifestEditor.js';

const authored = {
    artboard: 'Character',
    stateMachine: 'Main',
    defaultState: 'joy',
    mappings: {
        neutral: { input: 'expr_neutral', value: true },
        joy: { input: 'expression', value: 0.8 },
        calm: 'expr_calm',
    },
    visemes: { aa: 'mouth_aa', MB: { input: 'mouth_MB' } },
    stances: { bow: { input: 'is_bowing', value: true } },
    triggers: { speaking: 'on_speak', listening: { input: 'on_listen' } },
    note: 'kept verbatim',
};

const rivAsset = {
    id: 'riv-1',
    kind: 'riv',
    mime: 'application/octet-stream',
    url: '/api/avatar/assets/riv-1',
    flags: { artboards: ['ArtboardHero'], state_machines: ['Main'] },
};

test('draftFromManifest lifts every authored field into editable rows', () => {
    const draft = draftFromManifest(authored);
    assert.equal(draft.artboard, 'Character');
    assert.equal(draft.stateMachine, 'Main');
    assert.equal(draft.defaultState, 'joy');
    assert.deepEqual(draft.mappings.map((row) => row.key), ['neutral', 'joy', 'calm']);
    assert.deepEqual(draft.mappings[0], { key: 'neutral', input: 'expr_neutral', valueKind: 'boolean', valueText: 'true' });
    assert.deepEqual(draft.mappings[1], { key: 'joy', input: 'expression', valueKind: 'number', valueText: '0.8' });
    assert.deepEqual(draft.mappings[2], { key: 'calm', input: 'expr_calm', valueKind: 'unset', valueText: '' });
    assert.deepEqual(draft.visemes, [{ viseme: 'aa', input: 'mouth_aa' }, { viseme: 'MB', input: 'mouth_MB' }]);
    assert.deepEqual(draft.stances, [{ key: 'bow', input: 'is_bowing', valueKind: 'boolean', valueText: 'true' }]);
    assert.deepEqual(draft.triggers, { speaking: 'on_speak', listening: 'on_listen', thinking: '' });
    assert.equal(draft.extras.note, 'kept verbatim');
});

test('draftFromManifest accepts a resolved manifest and a JSON string', () => {
    const viaResolved = draftFromManifest({ library_item_id: 'lib', variant: 'rive', manifest: authored });
    assert.equal(viaResolved.stateMachine, 'Main');
    const viaString = draftFromManifest(JSON.stringify({ manifest: JSON.stringify(authored) }));
    assert.equal(viaString.artboard, 'Character');
    assert.doesNotThrow(() => draftFromManifest(null));
    assert.equal(draftFromManifest(null).defaultState, 'neutral');
});

test('manifestFromDraft round-trips the authored shape and keeps extras', () => {
    const built = manifestFromDraft(draftFromManifest(authored));
    assert.equal(built.artboard, 'Character');
    assert.equal(built.stateMachine, 'Main');
    assert.equal(built.defaultState, 'joy');
    assert.deepEqual(built.mappings, {
        neutral: { input: 'expr_neutral', value: true },
        joy: { input: 'expression', value: 0.8 },
        calm: { input: 'expr_calm' },
    });
    assert.deepEqual(built.visemes, { aa: { input: 'mouth_aa' }, MB: { input: 'mouth_MB' } });
    assert.deepEqual(built.stances, { bow: { input: 'is_bowing', value: true } });
    assert.deepEqual(built.triggers, { speaking: { input: 'on_speak' }, listening: { input: 'on_listen' } });
    assert.equal(built.note, 'kept verbatim', 'unknown authored fields survive a save');
});

test('incomplete rows are dropped instead of being written as junk', () => {
    const built = manifestFromDraft({
        artboard: '  ',
        stateMachine: '',
        defaultState: '',
        mappings: [
            { key: 'joy', input: '', valueKind: 'unset', valueText: '' },
            { key: '', input: 'expr', valueKind: 'unset', valueText: '' },
            { key: 'calm', input: 'expr_calm', valueKind: 'unset', valueText: '' },
        ],
        visemes: [{ viseme: 'aa', input: '' }],
        stances: [],
        triggers: { speaking: ' ', listening: '', thinking: '' },
        extras: {},
    });
    assert.deepEqual(built.mappings, { calm: { input: 'expr_calm' } });
    assert.deepEqual(built.visemes, {});
    assert.deepEqual(built.triggers, {});
    assert.equal('artboard' in built, false);
    assert.equal('defaultState' in built, false);
});

test('validateDraft delegates to the package validator: a riv source makes it ok', () => {
    const draft = draftFromManifest(authored);
    const validation = validateDraft(draft, [rivAsset]);
    assert.equal(validation.ok, true);
    assert.deepEqual(validation.issues, []);
    assert.equal(validation.manifest.artboard, 'Character');
    assert.equal(validation.manifest.stateMachine, 'Main');
    assert.equal(validation.manifest.mappings.size, 3);
    assert.equal(validation.manifest.source.url, '/api/avatar/assets/riv-1');
});

test('validateDraft surfaces missing artboard/SM as warnings and a missing source as an error', () => {
    const draft = draftFromManifest({ mappings: { neutral: { input: 'expr' } } });
    const noAssets = validateDraft(draft, []);
    assert.equal(noAssets.ok, false, 'no .riv source is an error');
    const codes = noAssets.issues.map((issue) => `${issue.severity}:${issue.code}`);
    assert.ok(codes.includes('error:missing_source'));
    assert.ok(codes.includes('warning:missing_artboard'));
    assert.ok(codes.includes('warning:missing_state_machine'));

    const withAsset = validateDraft(draft, [rivAsset]);
    assert.equal(withAsset.ok, true, 'names are optional when a rig can be decoded');
    assert.equal(withAsset.issues.every((issue) => issue.severity === 'warning'), true);
});

test('validateDraft reports an unknown viseme; incomplete rows are dropped before validation', () => {
    const draft = draftFromManifest({
        artboard: 'Character',
        stateMachine: 'Main',
        mappings: { neutral: { input: 'expr' }, broken: { input: '' } },
        visemes: { ZZZ: 'mouth_zzz' },
    });
    const validation = validateDraft(draft, [rivAsset]);
    const codes = validation.issues.map((issue) => issue.code);
    assert.ok(codes.includes('unknown_viseme'));
    assert.equal(codes.includes('malformed_mapping'), false, 'an empty input row never reaches the validator');
    const issue = validation.issues.find((entry) => entry.code === 'unknown_viseme');
    assert.equal(issue.path, 'visemes.ZZZ');
    assert.equal(issue.severity, 'warning');
    assert.equal(validation.ok, true, 'unknown visemes are warnings');
});

test('rive assets and the gate inventory are read from the resolved manifest', () => {
    const assets = riveAssetsOf({
        assets: [
            rivAsset,
            { id: 'poster', kind: 'poster', url: '/api/avatar/assets/poster' },
            { id: 'x', kind: 'model', url: '/files/hero.riv?t=1' },
        ],
    });
    assert.deepEqual(assets.map((asset) => asset.id), ['riv-1', 'x']);

    const inventory = riveInventoryOf({ assets: [rivAsset] });
    assert.deepEqual(inventory, { artboards: ['ArtboardHero'], stateMachines: ['Main'] });
});

test('viseme options are canonical and tolerate authored aliases', () => {
    const options = visemeOptions(['MB', 'not-a-viseme']);
    assert.ok(options.includes('sil'));
    assert.ok(options.includes('aa'));
    assert.equal(isCanonicalViseme('MB'), true);
    assert.equal(isCanonicalViseme('aa'), true);
    assert.equal(isCanonicalViseme('nope'), false);
});
