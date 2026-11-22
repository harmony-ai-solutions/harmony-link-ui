/**
 * Phase 6-2 — Rive watermark gate + badge rules.
 *
 * Pins the normative rule (a watermarked rig imports only through an explicit
 * override) and the marker scan that mirrors the engine's `.riv` gate.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    RIVE_WATERMARK_MARKERS,
    assetIsWatermarked,
    importProvenance,
    isRiveFilename,
    isWatermarkedItem,
    isWatermarkedManifest,
    resolveWatermarkGate,
    scanRiveWatermarkBytes,
    scanRiveWatermarkFile,
    watermarkMarkersOf,
} from './avatarRiveWatermark.js';

/** ASCII/latin1 bytes for a fake `.riv` body. */
function bytesOf(text) {
    return Uint8Array.from(Buffer.from(text, 'latin1'));
}

test('the marker list mirrors the engine gate (avatar/import_rive.go)', () => {
    assert.deepEqual([...RIVE_WATERMARK_MARKERS], [
        'rive_watermark',
        'rivewatermark',
        'rive watermark',
        'made with rive',
        'trial version',
        'watermark',
    ]);
});

test('a clean .riv body is not watermarked', () => {
    const result = scanRiveWatermarkBytes(bytesOf('RIVE\x07\x00\x00\x00ArtboardHero\x00state machine Main'));
    assert.equal(result.watermarked, false);
    assert.deepEqual(result.markers, []);
});

test('a watermark marker is found case-insensitively, like the engine scan', () => {
    const result = scanRiveWatermarkBytes(bytesOf('RIVE\x07\x00RiveWatermark\x00ArtboardHero'));
    assert.equal(result.watermarked, true);
    // The engine reports every marker its (ordered) list contains: `watermark`
    // is a substring of `rivewatermark` too.
    assert.deepEqual(result.markers, ['rivewatermark', 'watermark']);
});

test('every matching marker is reported once, in engine order', () => {
    const result = scanRiveWatermarkBytes(bytesOf('watermark and TRIAL VERSION and watermark'));
    assert.equal(result.watermarked, true);
    assert.deepEqual(result.markers, ['trial version', 'watermark']);
});

test('bytes are accepted as ArrayBuffer, Uint8Array or null; empty never throws', () => {
    const text = 'rive watermark';
    const buffer = bytesOf(text).buffer;
    assert.equal(scanRiveWatermarkBytes(buffer).watermarked, true);
    assert.equal(scanRiveWatermarkBytes(null).watermarked, false);
    assert.equal(scanRiveWatermarkBytes(undefined).watermarked, false);
    assert.equal(scanRiveWatermarkBytes([]).watermarked, false);
});

test('scanRiveWatermarkFile reads a blob and fails soft on an unreadable one', async () => {
    const file = { arrayBuffer: async () => bytesOf('made with rive').buffer };
    const result = await scanRiveWatermarkFile(file);
    assert.deepEqual(result, { watermarked: true, markers: ['made with rive'] });

    assert.equal(await scanRiveWatermarkFile(null), null);
    assert.equal(await scanRiveWatermarkFile({ arrayBuffer: async () => { throw new Error('gone'); } }), null);
});

test('.riv filenames are detected case-insensitively', () => {
    assert.equal(isRiveFilename('hero.riv'), true);
    assert.equal(isRiveFilename('HERO.RIV'), true);
    assert.equal(isRiveFilename('hero.riv  '), true);
    assert.equal(isRiveFilename('hero.png'), false);
    assert.equal(isRiveFilename(null), false);
});

test('the gate blocks a watermarked rig until the explicit override', () => {
    const blocked = resolveWatermarkGate({ hasRiveFile: true, watermarked: true });
    assert.deepEqual(blocked, {
        showPanel: true,
        mustOverride: true,
        blocked: true,
        canSubmit: false,
        reason: 'blocked',
    });

    const overridden = resolveWatermarkGate({ hasRiveFile: true, watermarked: true, override: true });
    assert.equal(overridden.showPanel, true);
    assert.equal(overridden.mustOverride, true);
    assert.equal(overridden.blocked, false);
    assert.equal(overridden.canSubmit, true);
    assert.equal(overridden.reason, 'override');
});

test('a clean rig, a non-rive selection and a scan in flight', () => {
    assert.equal(resolveWatermarkGate({ hasRiveFile: true, watermarked: false }).canSubmit, true);
    assert.equal(resolveWatermarkGate({ hasRiveFile: true }).reason, 'clean');
    assert.equal(resolveWatermarkGate({ hasRiveFile: false }).canSubmit, true);
    assert.equal(resolveWatermarkGate({ hasRiveFile: false }).reason, 'no_rive');

    const scanning = resolveWatermarkGate({ hasRiveFile: true, scanning: true });
    assert.equal(scanning.canSubmit, false, 'never submit before the scan answers');
    assert.equal(scanning.showPanel, false);

    const unreadable = resolveWatermarkGate({ hasRiveFile: true, scanFailed: true });
    assert.equal(unreadable.canSubmit, false, 'fail closed: an unreadable rig cannot import');
    assert.equal(unreadable.showPanel, true);
    assert.equal(unreadable.reason, 'unreadable');
});

test('an override only matters when the scan actually found a marker', () => {
    const cleanButChecked = resolveWatermarkGate({ hasRiveFile: true, watermarked: false, override: true });
    assert.equal(cleanButChecked.showPanel, false);
    assert.equal(cleanButChecked.canSubmit, true);
    assert.equal(cleanButChecked.reason, 'clean');
});

test('badge visibility reads provenance AND the engine asset flags', () => {
    assert.equal(isWatermarkedItem({ provenance: { watermarked: true } }), true);
    assert.equal(isWatermarkedItem({ provenance: { source: 'import' } }), false);
    assert.equal(isWatermarkedItem(null), false);
    assert.equal(isWatermarkedItem({ assets: [{ flags: { watermarked: true } }] }), true);
    assert.equal(isWatermarkedItem({ assets: [{ warnings: ['watermark_detected'] }] }), true);
    assert.equal(isWatermarkedManifest({ provenance: { watermarked: true } }), true);
    assert.equal(isWatermarkedManifest({ assets: [{ flags: {} }] }), false);
    assert.equal(assetIsWatermarked({ flags: { watermarked: false } }), false);
    assert.equal(assetIsWatermarked(null), false);
});

test('watermark markers are collected from the engine flags, de-duplicated', () => {
    assert.deepEqual(
        watermarkMarkersOf({
            assets: [
                { flags: { watermark_markers: ['watermark', 'trial version'] } },
                { flags: { watermark_markers: ['watermark'] } },
            ],
        }),
        ['watermark', 'trial version'],
    );
    assert.deepEqual(watermarkMarkersOf({ assets: [] }), []);
});

test('import provenance carries the override flag only when asked', () => {
    assert.deepEqual(importProvenance({ author: ' Studio ', licence: 'CC-BY-4.0' }, false), {
        source: 'import',
        author: 'Studio',
        licence: 'CC-BY-4.0',
    });
    assert.deepEqual(importProvenance({ rightsUrl: 'https://x.test/r' }, true), {
        source: 'import',
        rights_url: 'https://x.test/r',
        watermarked: true,
    });
});
