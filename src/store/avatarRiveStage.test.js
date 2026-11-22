/**
 * Phase 6-2 — rive manifest → stage manifest plumbing.
 *
 * Pins that a `variant: "rive"` library item routes through the existing stage
 * creation path with the authored `manifest_json` + resolved assets intact, that
 * the host's wasm `locateFile` reaches `createStage({adapterOptions})`, and that
 * `validateRiveManifest` issues are surfaced as warnings (never a failed mount).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { hasAdapter } from '@soulbitsai/avatar-stage';
import {
    buildStageManifest,
    validateRiveStageManifest,
} from './avatarStageUtils.js';
import { mountAvatarStage } from '../components/avatar/avatarStageController.js';

const riveResolved = (manifestOverrides = {}) => ({
    library_item_id: 'lib-rive',
    name: 'Rive rig',
    variant: 'rive',
    manifest: {
        artboard: 'Character',
        stateMachine: 'Main',
        defaultState: 'neutral',
        mappings: { neutral: { input: 'expr_neutral' }, joy: { input: 'expr_joy' } },
        visemes: { aa: 'mouth_aa' },
        ...manifestOverrides,
    },
    assets: [
        {
            id: 'riv-1',
            kind: 'riv',
            mime: 'application/octet-stream',
            url: '/api/avatar/assets/riv-1',
            flags: { watermarked: false },
        },
    ],
});

const stateBody = (appearances) => ({
    entity_id: 'e1',
    current_expression: null,
    active_appearance: appearances[0] ?? null,
    available_appearances: appearances,
    expression_set_ref: { set: 'core', registry: false, presences: [] },
});

const appearance = { id: 'a1', library_item_id: 'lib-rive', label: 'Hero' };

function fakeStage() {
    return {
        calls: [],
        applySnapshot() { this.calls.push(['snapshot']); },
        start() { this.calls.push(['start']); },
        destroy() { this.calls.push(['destroy']); },
    };
}

test('importing the controller registers the rive adapter alongside sheet', () => {
    assert.equal(hasAdapter('rive'), true);
    assert.equal(hasAdapter('sheet'), true);
});

test('buildStageManifest hands a rive item through with its authored manifest and assets', () => {
    const manifest = buildStageManifest({ resolved: riveResolved(), appearance });
    assert.equal(manifest.id, 'a1');
    assert.equal(manifest.variant, 'rive');
    assert.equal(manifest.library_item_id, 'lib-rive');
    assert.equal(manifest.manifest.artboard, 'Character');
    assert.deepEqual(Object.keys(manifest.manifest.mappings), ['neutral', 'joy']);
    assert.equal(manifest.assets.length, 1);
    assert.equal(manifest.assets[0].id, 'riv-1');

    const unbound = buildStageManifest({ resolved: riveResolved() });
    assert.equal(unbound.id, 'lib-rive', 'the library item is the fallback binding id');
});

test('validateRiveStageManifest only validates rive docs and never throws', () => {
    assert.equal(validateRiveStageManifest({ variant: 'sheet', manifest: {} }), null);
    assert.equal(validateRiveStageManifest(null), null);
    const validation = validateRiveStageManifest(riveResolved());
    assert.equal(validation.ok, true);
    assert.deepEqual(validation.issues, []);
    assert.equal(validation.manifest.source.url, '/api/avatar/assets/riv-1');
});

test('mountAvatarStage creates a rive stage, seeds it and passes the wasm locateFile', async () => {
    const stage = fakeStage();
    const created = [];
    const warnings = [];
    /** @type {string[]} */
    const byteFetches = [];

    const result = await mountAvatarStage({
        entityId: 'e1',
        container: { tagName: 'DIV' },
        fetchState: async () => stateBody([appearance]),
        fetchManifest: async () => riveResolved(),
        createStageImpl: async (options) => {
            created.push(options);
            return stage;
        },
        loadRiveAdapterOptions: async () => ({
            locateFile: () => 'https://example.test/assets/rive-abc.wasm',
        }),
        fetchBytes: async (url) => {
            byteFetches.push(url);
            return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
        },
        onWarning: (warning) => warnings.push(warning),
    });

    assert.equal(created.length, 1);
    assert.equal(created[0].variant, 'rive');
    assert.equal(created[0].manifest.variant, 'rive');
    assert.equal(created[0].manifest.manifest.stateMachine, 'Main');
    assert.equal(created[0].manifest.assets[0].kind, 'riv');
    assert.equal(
        created[0].adapterOptions.locateFile('canvas_advanced.wasm'),
        'https://example.test/assets/rive-abc.wasm',
    );
    assert.equal(typeof created[0].adapterOptions.fetchBytes, 'function', 'the .riv fetch is authenticated');
    await created[0].adapterOptions.fetchBytes('/api/avatar/assets/riv-1');
    assert.deepEqual(byteFetches, ['/api/avatar/assets/riv-1']);
    assert.deepEqual(stage.calls.map((call) => call[0]), ['snapshot', 'start']);
    assert.deepEqual(result.manifestIssues, []);
    assert.deepEqual(warnings, []);
});

test('a sheet mount never resolves rive adapter options', async () => {
    const created = [];
    let loaderCalls = 0;
    await mountAvatarStage({
        entityId: 'e1',
        container: { tagName: 'DIV' },
        fetchState: async () => stateBody([{ ...appearance, library_item_id: 'lib-sheet' }]),
        fetchManifest: async () => ({
            library_item_id: 'lib-sheet',
            variant: 'sheet',
            manifest: { expressions: {} },
            assets: [],
        }),
        createStageImpl: async (options) => {
            created.push(options);
            return fakeStage();
        },
        loadRiveAdapterOptions: async () => {
            loaderCalls += 1;
            return { locateFile: () => 'nope' };
        },
    });
    assert.equal(loaderCalls, 0);
    assert.equal('adapterOptions' in created[0], false);
});

test('rive manifest issues surface as stage warnings without blocking the mount', async () => {
    const warnings = [];
    const created = [];
    const result = await mountAvatarStage({
        entityId: 'e1',
        container: { tagName: 'DIV' },
        fetchState: async () => stateBody([appearance]),
        fetchManifest: async () => riveResolved({ stateMachine: '' }),
        createStageImpl: async (options) => {
            created.push(options);
            return fakeStage();
        },
        adapterOptions: { locateFile: () => 'https://example.test/rive.wasm' },
        onWarning: (warning) => warnings.push(warning),
    });

    assert.equal(created.length, 1, 'warnings do not stop the stage');
    assert.ok(result.manifestIssues.some((issue) => issue.code === 'missing_state_machine'));
    const surfaced = warnings.find((warning) => warning.code === 'rive_manifest_missing_state_machine');
    assert.ok(surfaced, 'the host console sink receives the structured issue');
    assert.equal(surfaced.severity, 'warning');
    assert.match(surfaced.message, /stateMachine/);
});
