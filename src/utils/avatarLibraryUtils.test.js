/**
 * Phase 4-2 — library grid + appearance-picker rules.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    assetStateBadge,
    filterLibraryItems,
    libraryItemPreviewAssetId,
    manifestAssetCounts,
    provenanceRightsLine,
    provenanceRightsUrl,
    provenanceSourceOf,
} from './avatarLibraryUtils.js';

const item = (overrides = {}) => ({
    id: 'lib-1',
    name: 'Auri',
    variant: 'sheet',
    thumbAssetId: 'thumb-1',
    posterAssetId: 'poster-1',
    provenance: { source: 'import' },
    deletedAt: null,
    ...overrides,
});

test('the preview prefers the thumb, then the poster, then nothing', () => {
    assert.equal(libraryItemPreviewAssetId(item()), 'thumb-1');
    assert.equal(libraryItemPreviewAssetId(item({ thumbAssetId: null })), 'poster-1');
    assert.equal(libraryItemPreviewAssetId(item({ thumbAssetId: null, posterAssetId: null })), null);
    assert.equal(libraryItemPreviewAssetId(null), null);
});

test('provenance badge is marketplace only when explicitly marked', () => {
    assert.equal(provenanceSourceOf(item()), 'import');
    assert.equal(provenanceSourceOf(item({ provenance: { source: 'marketplace' } })), 'marketplace');
    assert.equal(provenanceSourceOf(item({ provenance: {} })), 'import');
    assert.equal(provenanceSourceOf(item({ provenance: 'not-json' })), 'import');
});

test('rights line reads author + licence without duplicates', () => {
    assert.equal(
        provenanceRightsLine(item({ provenance: { author: 'Studio', licence: 'CC-BY-4.0' } })),
        'Studio · CC-BY-4.0',
    );
    assert.equal(
        provenanceRightsLine(item({ provenance: { author: 'Studio', license: 'Studio' } })),
        'Studio',
    );
    assert.equal(provenanceRightsLine(item({ provenance: {} })), '');
    assert.equal(
        provenanceRightsUrl(item({ provenance: { rights_url: 'https://example.test/rights' } })),
        'https://example.test/rights',
    );
});

test('the picker filters by name, variant and provenance source', () => {
    const items = [
        item({ id: '1', name: 'Auri' }),
        item({ id: '2', name: 'Bram', variant: 'vrm' }),
        item({ id: '3', name: 'Auri Deluxe', provenance: { source: 'marketplace' } }),
        item({ id: '4', name: 'Deleted', deletedAt: '2026-01-01T00:00:00Z' }),
    ];

    assert.deepEqual(
        filterLibraryItems(items, { query: 'auri' }).map((entry) => entry.id),
        ['1', '3'],
    );
    assert.deepEqual(
        filterLibraryItems(items, { variant: 'vrm' }).map((entry) => entry.id),
        ['2'],
    );
    assert.deepEqual(
        filterLibraryItems(items, { source: 'marketplace' }).map((entry) => entry.id),
        ['3'],
    );
    assert.deepEqual(
        filterLibraryItems(items, { query: 'AURI', variant: 'sheet', source: 'import' }).map((entry) => entry.id),
        ['1'],
        'filters compose (search is case-insensitive)',
    );
    assert.equal(filterLibraryItems(items, { query: 'nobody' }).length, 0);
    assert.equal(filterLibraryItems(items).length, 4, 'no filter keeps every row');
    assert.deepEqual(filterLibraryItems(null), []);
});

test('manifest counts separate usable from unusable assets', () => {
    assert.deepEqual(
        manifestAssetCounts({ assets: [{ usable: true }, { usable: false }, {}] }),
        { total: 3, usable: 2, unusable: 1 },
    );
    assert.deepEqual(manifestAssetCounts(null), { total: 0, usable: 0, unusable: 0 });
});

test('an unusable asset badge carries the first engine code verbatim', () => {
    assert.deepEqual(assetStateBadge({ usable: false, rejectReasons: ['interlaced', 'bit_depth'] }), {
        tone: 'warn',
        code: 'interlaced',
    });
    assert.deepEqual(assetStateBadge({ usable: true }), { tone: 'ok', code: null });
});
