/**
 * Phase 4-2 — reject-code surfacing.
 *
 * The engine's thirteen typed codes are the contract. These tests pin three
 * things the UI depends on:
 *
 *   1. every code has a 1:1 human string in `avatar.json` (no silent fallback);
 *   2. a 422 `AvatarClientError` is normalized with its per-file results intact;
 *   3. a multi-file failure aggregates every distinct code, not just the first.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    AVATAR_REJECT_REASON_CODES,
    failureReasonCodes,
    hasUsableFiles,
    httpErrorKey,
    isRejectReasonCode,
    normalizeImportFailure,
    rejectReasonKey,
} from './avatarRejectCodes.js';
import { AvatarClientError } from '@soulbitsai/avatar-profile-client';

const locale = JSON.parse(
    readFileSync(new URL('../i18n/locales/en/avatar.json', import.meta.url), 'utf8'),
);

test('the client vocabulary still has exactly the thirteen engine codes', () => {
    assert.deepEqual([...AVATAR_REJECT_REASON_CODES], [
        'audio_track',
        'interlaced',
        'bit_depth',
        'too_long',
        'too_many_frames',
        'oversize_dimensions',
        'oversize_bytes',
        'not_faststart',
        'animated_still',
        'sole_webm_source',
        'watermark_detected',
        'invalid_container',
        'licence_missing',
    ]);
});

test('every typed code maps to an i18n key AND a human string in avatar.json', () => {
    for (const code of AVATAR_REJECT_REASON_CODES) {
        assert.equal(rejectReasonKey(code), `reject.codes.${code}`);
        const message = locale.reject.codes[code];
        assert.equal(typeof message, 'string', `${code} has no human string`);
        assert.ok(message.trim().length > 10, `${code} string is too short`);
    }
    // The mapping is 1:1 — no orphan strings the UI can never render.
    assert.deepEqual(
        Object.keys(locale.reject.codes).sort(),
        [...AVATAR_REJECT_REASON_CODES].sort(),
    );
});

test('HTTP-class fallbacks have their own strings, and unknown codes do not', () => {
    assert.equal(httpErrorKey('network_error'), 'reject.http.network_error');
    assert.equal(locale.reject.http.network_error.length > 0, true);
    assert.equal(isRejectReasonCode('network_error'), false);
    assert.equal(rejectReasonKey('made_up_code'), null);
    assert.equal(httpErrorKey('made_up_code'), null);
});

test('normalizeImportFailure keeps the typed code and every per-file outcome', () => {
    const error = new AvatarClientError({
        code: 'too_long',
        reason: 'clip is 12s (max 10s)',
        status: 422,
        fields: {
            results: [
                { filename: 'a.mp4', usable: false, reasons: ['too_long'], warnings: [] },
                { filename: 'b.webm', usable: false, reasons: ['sole_webm_source'], warnings: ['derived'] },
                { filename: 'c.png', usable: true, reasons: [], warnings: [] },
            ],
        },
        body: {},
    });

    const failure = normalizeImportFailure(error);
    assert.equal(failure.code, 'too_long');
    assert.equal(failure.typed, true);
    assert.equal(failure.reason, 'clip is 12s (max 10s)');
    assert.equal(failure.status, 422);
    assert.equal(failure.fileKept, true, 'a rejected asset is stored, never dropped');
    assert.equal(failure.results.length, 3);
    assert.deepEqual(failure.results[1].reasons, ['sole_webm_source']);
    assert.deepEqual(failure.results[1].warnings, ['derived']);
    assert.equal(hasUsableFiles(failure), true, 'a mixed import has usable files');
});

test('failureReasonCodes aggregates distinct codes across files', () => {
    const failure = normalizeImportFailure(new AvatarClientError({
        code: 'too_long',
        status: 422,
        fields: {
            results: [
                { filename: 'a.mp4', usable: false, reasons: ['too_long'] },
                { filename: 'b.mp4', usable: false, reasons: ['too_long', 'audio_track'] },
                { filename: 'c.riv', usable: false, reasons: ['watermark_detected'] },
            ],
        },
        body: {},
    }));
    assert.deepEqual(failureReasonCodes(failure), ['too_long', 'audio_track', 'watermark_detected']);
});

test('a non-typed failure keeps its raw code and never claims the file was kept', () => {
    const failure = normalizeImportFailure(new AvatarClientError({
        code: 'server_error',
        reason: 'boom',
        status: 500,
        body: {},
    }));
    assert.equal(failure.typed, false);
    assert.equal(failure.code, 'server_error');
    assert.equal(failure.fileKept, false);
    assert.deepEqual(failure.results, []);
    assert.deepEqual(failureReasonCodes(failure), [], 'an HTTP code is not a reject reason');
});

test('a plain transport error becomes a network_error without throwing', () => {
    const failure = normalizeImportFailure(new Error('connection refused'));
    assert.equal(failure.code, 'network_error');
    assert.equal(failure.reason, 'connection refused');
    assert.equal(failure.typed, false);
    assert.equal(failure.fileKept, false);
});
