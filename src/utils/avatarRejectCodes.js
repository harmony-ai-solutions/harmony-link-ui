/**
 * Engine reject-code vocabulary → UI presentation (avatar feature phase 4-2).
 *
 * The engine owns the vocabulary (phase 1-3 import gates, `avatar/import_sheet.go`):
 *
 *   audio_track, interlaced, bit_depth, too_long, too_many_frames,
 *   oversize_dimensions, oversize_bytes, not_faststart, animated_still,
 *   sole_webm_source, watermark_detected, invalid_container, licence_missing
 *
 * The UI MUST surface those codes verbatim — a creator comparing the app with
 * the desktop has to see the same word. Human strings are therefore mapped 1:1
 * through i18n keys, never re-worded into an invented code.
 *
 * `REJECT_REASON_CODES` is imported from the shared client rather than copied:
 * if the engine adds a code and the client learns it, this module's mapping test
 * fails until the locale file catches up.
 */

import {
    REJECT_REASON_CODES,
    isAvatarClientError,
} from '@soulbitsai/avatar-profile-client';

/** The engine's typed reject codes, in the client's canonical order. */
export const AVATAR_REJECT_REASON_CODES = Object.freeze([...REJECT_REASON_CODES]);

const REJECT_CODE_SET = new Set(AVATAR_REJECT_REASON_CODES);

/** Client-side HTTP-class codes that can replace a missing typed code. */
export const AVATAR_HTTP_ERROR_CODES = Object.freeze([
    'bad_request',
    'unauthorized',
    'forbidden',
    'not_found',
    'conflict',
    'unprocessable',
    'server_error',
    'unavailable',
    'network_error',
    'invalid_response',
]);

const HTTP_CODE_SET = new Set(AVATAR_HTTP_ERROR_CODES);

/**
 * True when `code` is one of the engine's typed reject reasons.
 *
 * @param {unknown} code
 * @returns {boolean}
 */
export function isRejectReasonCode(code) {
    return typeof code === 'string' && REJECT_CODE_SET.has(code);
}

/**
 * i18n key for a typed reject code, or `null` when the code is not typed.
 * The key layout is 1:1 with the engine vocabulary (`avatar:reject.codes.<code>`).
 *
 * @param {string} code
 * @returns {string|null}
 */
export function rejectReasonKey(code) {
    return isRejectReasonCode(code) ? `reject.codes.${code}` : null;
}

/**
 * i18n key for an HTTP-class client code, or `null`.
 *
 * @param {string} code
 * @returns {string|null}
 */
export function httpErrorKey(code) {
    return typeof code === 'string' && HTTP_CODE_SET.has(code)
        ? `reject.http.${code}`
        : null;
}

/**
 * One per-file import outcome, normalized for rendering.
 *
 * @typedef {Object} ImportFileFailure
 * @property {string} filename
 * @property {boolean} usable
 * @property {string[]} reasons - engine codes, verbatim
 * @property {string[]} warnings - engine codes, verbatim
 */

/**
 * Normalized failure from a library import or a bundle install.
 *
 * `typed` is true when the engine sent one of its 13 reject codes; `code` keeps
 * the raw string either way so the banner can print it verbatim.
 *
 * @typedef {Object} ImportFailure
 * @property {string} code
 * @property {boolean} typed
 * @property {string} reason - engine `error` text, when it sent one
 * @property {number|null} status
 * @property {ImportFileFailure[]} results
 * @property {string[]} warnings
 * @property {boolean} fileKept - the engine stores rejected assets (never drops them)
 */

/**
 * Turn any thrown import failure into the shape the banners render.
 *
 * Works for `AvatarClientError` (the normal path) and for plain errors thrown by
 * a transport shim (network down). Never throws.
 *
 * @param {unknown} error
 * @returns {ImportFailure}
 */
export function normalizeImportFailure(error) {
    if (isAvatarClientError(error)) {
        const fields = error.fields ?? {};
        const results = Array.isArray(fields.results)
            ? fields.results.map((entry) => ({
                filename: typeof entry?.filename === 'string' ? entry.filename : '',
                usable: entry?.usable !== false,
                reasons: Array.isArray(entry?.reasons) ? entry.reasons.filter(isString) : [],
                warnings: Array.isArray(entry?.warnings) ? entry.warnings.filter(isString) : [],
            }))
            : [];
        return {
            code: error.code,
            typed: isRejectReasonCode(error.code),
            reason: typeof error.reason === 'string' ? error.reason : '',
            status: typeof error.status === 'number' ? error.status : null,
            results,
            warnings: [],
            fileKept: isRejectReasonCode(error.code),
        };
    }

    const record = typeof error === 'object' && error !== null ? error : {};
    const code = typeof record.code === 'string' && record.code !== ''
        ? record.code
        : 'network_error';
    const reason = typeof record.message === 'string' ? record.message : String(error ?? '');
    return {
        code,
        typed: isRejectReasonCode(code),
        reason,
        status: typeof record.status === 'number' ? record.status : null,
        results: [],
        warnings: [],
        fileKept: isRejectReasonCode(code),
    };
}

/**
 * Aggregate the engine codes across a failure's per-file results, de-duplicated
 * and in first-seen order. The 422 body's top-level `code` is only the FIRST
 * reject; this is what a multi-file import actually hit.
 *
 * @param {ImportFailure|null|undefined} failure
 * @returns {string[]}
 */
export function failureReasonCodes(failure) {
    const out = [];
    for (const result of failure?.results ?? []) {
        for (const reason of result.reasons ?? []) {
            if (!out.includes(reason)) out.push(reason);
        }
    }
    if (out.length === 0 && failure?.typed) out.push(failure.code);
    return out;
}

/**
 * True when at least one file in the failure was usable (a mixed import).
 *
 * @param {ImportFailure|null|undefined} failure
 * @returns {boolean}
 */
export function hasUsableFiles(failure) {
    return (failure?.results ?? []).some((result) => result.usable);
}

function isString(value) {
    return typeof value === 'string' && value !== '';
}
