/**
 * Appearance-binding rules shared by the panel, the picker and their tests
 * (avatar feature phase 4-2).
 *
 * Everything here delegates to the shared `@soulbitsai/avatar-profile-client`
 * model where the model exists (gating lint, visible-key derivation). The only
 * host-side rules are the two the engine enforces but the model cannot see:
 *
 *   1. the declared expression/stance key subset must be a subset of the
 *      character's vocabulary (the engine compares them when it validates the
 *      appearance);
 *   2. exactly one binding per character may be active — the engine deactivates
 *      the others inside the same transaction, so the UI mirrors that ordering
 *      optimistically instead of waiting for a refetch.
 */

import {
    GATING_TEXT_MAX_LENGTH,
    lintGatingText,
    visibleExpressionKeys,
    visibleStanceKeys,
} from '@soulbitsai/avatar-profile-client';

/** The engine's CHECK values; `''` means "no coarse gate was chosen". */
export const AVATAR_VISIBILITIES = Object.freeze(['', 'hidden', 'private', 'public']);

/** Visibility values a user can pick in the editor (same list, labelled). */
export const AVATAR_VISIBILITY_CHOICES = Object.freeze(['hidden', 'private', 'public']);

/**
 * Visible expression keys of a parsed character expression-set document.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetDoc|null|undefined} doc
 * @returns {string[]}
 */
export function expressionKeyOptions(doc) {
    if (!doc) return [];
    return visibleExpressionKeys(doc);
}

/**
 * Visible stance keys of a parsed character expression-set document.
 *
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetDoc|null|undefined} doc
 * @returns {string[]}
 */
export function stanceKeyOptions(doc) {
    if (!doc) return [];
    return visibleStanceKeys(doc);
}

/**
 * A new, unsaved binding draft.
 *
 * `expressionKeys`/`stanceKeys` stay `null` until the user narrows them: `null`
 * is the engine's "every key this character offers" sentinel, `[]` is "none".
 *
 * @param {Object} [input]
 * @returns {Object}
 */
export function createAppearanceDraft(input = {}) {
    return {
        libraryItemId: input.libraryItemId ?? '',
        label: input.label ?? '',
        gatingText: input.gatingText ?? '',
        visibility: input.visibility ?? '',
        expressionKeys: input.expressionKeys === undefined ? null : input.expressionKeys,
        stanceKeys: input.stanceKeys === undefined ? null : input.stanceKeys,
        isActive: input.isActive === true,
        sortOrder: Number.isFinite(input.sortOrder) ? input.sortOrder : 0,
    };
}

/**
 * Turn a stored appearance into an editable draft (identity fields included —
 * save splits them back out).
 *
 * @param {Object} appearance
 * @returns {Object}
 */
export function appearanceToDraft(appearance) {
    return {
        id: appearance?.id ?? null,
        libraryItemId: appearance?.libraryItemId ?? '',
        label: appearance?.label ?? '',
        gatingText: appearance?.gatingText ?? '',
        visibility: appearance?.visibility ?? '',
        expressionKeys: appearance?.expressionKeys === undefined ? null : appearance.expressionKeys,
        stanceKeys: appearance?.stanceKeys === undefined ? null : appearance.stanceKeys,
        isActive: appearance?.isActive === true,
        sortOrder: Number.isFinite(appearance?.sortOrder) ? appearance.sortOrder : 0,
    };
}

/**
 * Selected keys that the character's vocabulary does not offer.
 *
 * @param {string[]|null} selected - `null` means "all keys", which is always valid
 * @param {string[]} allowed
 * @returns {string[]}
 */
export function subsetViolations(selected, allowed) {
    if (selected === null || selected === undefined) return [];
    const allowedSet = new Set(Array.isArray(allowed) ? allowed : []);
    return (Array.isArray(selected) ? selected : []).filter((key) => !allowedSet.has(key));
}

/**
 * Lint one gating text and flatten the result for rendering.
 *
 * `errors` block saving; `warnings` (the "mentions another partner" heuristic)
 * are advisory, exactly as the shared model defines them.
 *
 * @param {string} text
 * @param {{partners?: readonly string[], maxLength?: number}} [options]
 * @returns {{ok: boolean, length: number, maxLength: number, errors: Array<Object>, warnings: Array<Object>}}
 */
export function gatingLintFor(text, options = {}) {
    const result = lintGatingText(typeof text === 'string' ? text : '', options);
    const maxLength = options.maxLength ?? GATING_TEXT_MAX_LENGTH;
    return {
        ok: result.ok,
        length: result.length,
        maxLength,
        errors: result.issues.filter((issue) => issue.severity === 'error'),
        warnings: result.issues.filter((issue) => issue.severity === 'warning'),
    };
}

/**
 * Validate one binding draft.
 *
 * @param {Object} draft
 * @param {Object} [options]
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetDoc|null} [options.doc]
 *   the character's parsed expression set (feeds the subset check)
 * @param {readonly string[]} [options.partnerNames] other partners' display
 *   names, for the gating lint's "mentions another partner" warning
 * @param {boolean} [options.requireLibraryItem=true]
 * @returns {{ok: boolean, errors: Array<{field: string, code: string, message: string, keys?: string[]}>, warnings: Array<{field: string, code: string, message: string}>}}
 */
export function validateAppearanceDraft(draft, {
    doc = null,
    partnerNames = [],
    requireLibraryItem = true,
} = {}) {
    const errors = [];
    const warnings = [];

    if (requireLibraryItem && (!draft?.libraryItemId || String(draft.libraryItemId).trim() === '')) {
        errors.push({
            field: 'libraryItemId',
            code: 'library_item_required',
            message: 'a library item is required',
        });
    }

    if (!AVATAR_VISIBILITIES.includes(draft?.visibility ?? '')) {
        errors.push({
            field: 'visibility',
            code: 'visibility_invalid',
            message: `visibility must be one of ${AVATAR_VISIBILITIES.filter(Boolean).join(', ')}`,
        });
    }

    const lint = gatingLintFor(draft?.gatingText ?? '', { partners: partnerNames });
    for (const issue of lint.errors) {
        errors.push({ field: 'gatingText', code: issue.code, message: issue.message });
    }
    for (const issue of lint.warnings) {
        warnings.push({
            field: 'gatingText',
            code: issue.code,
            message: issue.message,
            match: issue.match,
        });
    }

    const expressionViolations = subsetViolations(draft?.expressionKeys, expressionKeyOptions(doc));
    if (expressionViolations.length > 0) {
        errors.push({
            field: 'expressionKeys',
            code: 'expression_keys_not_in_set',
            message: `expression key(s) are not in this character's set: ${expressionViolations.join(', ')}`,
            keys: expressionViolations,
        });
    }

    const stanceViolations = subsetViolations(draft?.stanceKeys, stanceKeyOptions(doc));
    if (stanceViolations.length > 0) {
        errors.push({
            field: 'stanceKeys',
            code: 'stance_keys_not_in_set',
            message: `stance key(s) are not in this character's set: ${stanceViolations.join(', ')}`,
            keys: stanceViolations,
        });
    }

    return { ok: errors.length === 0, errors, warnings };
}

/**
 * Mirror the engine's one-active rule on the client list.
 *
 * The engine deactivates every other binding in the same transaction, so the UI
 * returns a list where exactly the chosen id is active. A `null` id deactivates
 * everything (the engine allows no active binding).
 *
 * @param {Array<Object>} appearances
 * @param {string|null} activeId
 * @returns {Array<Object>} new array
 */
export function withSingleActive(appearances, activeId) {
    const list = Array.isArray(appearances) ? appearances : [];
    return list.map((appearance) => ({
        ...appearance,
        isActive: activeId !== null && appearance.id === activeId,
    }));
}

/**
 * The active binding, if any.
 *
 * @param {Array<Object>} appearances
 * @returns {Object|null}
 */
export function activeAppearance(appearances) {
    const list = Array.isArray(appearances) ? appearances : [];
    return list.find((appearance) => appearance?.isActive) ?? null;
}

/**
 * Bindings in the user's explicit sort order (`sort_order`, then id).
 *
 * @param {Array<Object>} appearances
 * @returns {Array<Object>} new array
 */
export function sortAppearances(appearances) {
    const list = Array.isArray(appearances) ? appearances : [];
    return [...list].sort((a, b) => {
        const left = Number.isFinite(a?.sortOrder) ? a.sortOrder : 0;
        const right = Number.isFinite(b?.sortOrder) ? b.sortOrder : 0;
        if (left !== right) return left - right;
        return String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
    });
}

/**
 * The next free `sort_order` (append at the end).
 *
 * @param {Array<Object>} appearances
 * @returns {number}
 */
export function nextSortOrder(appearances) {
    const list = Array.isArray(appearances) ? appearances : [];
    const highest = list.reduce((max, appearance) => {
        const value = Number.isFinite(appearance?.sortOrder) ? appearance.sortOrder : 0;
        return value > max ? value : max;
    }, -1);
    return highest + 1;
}

/**
 * Move one binding one slot up/down in the mutation order the panel persists.
 *
 * Returns the complete ordered id list (the panel PUTs each changed `sort_order`
 * after an optimistic reorder), or the input order when the move is a no-op.
 *
 * @param {Array<Object>} appearances already in display order
 * @param {string} appearanceId
 * @param {-1|1} delta
 * @returns {{ids: string[], changed: boolean}}
 */
export function moveAppearance(appearances, appearanceId, delta) {
    const ordered = sortAppearances(appearances);
    const ids = ordered.map((appearance) => appearance.id);
    const index = ids.indexOf(appearanceId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= ids.length) {
        return { ids, changed: false };
    }
    const next = [...ids];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    return { ids: next, changed: true };
}

/**
 * Human label for a key list: "all keys" for the `null` sentinel.
 *
 * @param {string[]|null|undefined} keys
 * @param {(key: string) => string} translate
 * @returns {string}
 */
export function keySubsetLabel(keys, translate) {
    if (keys === null || keys === undefined) return translate('bindings.keys.all');
    if (keys.length === 0) return translate('bindings.keys.none');
    return keys.join(', ');
}
