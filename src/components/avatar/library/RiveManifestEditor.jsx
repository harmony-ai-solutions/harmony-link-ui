import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useAvatarLibraryStore from '../../../store/avatarLibraryStore.js';
import useUIModeStore, { isModeAllowed } from '../../../store/uiModeStore.js';
import { toast } from '../../../store/toastStore.js';
import {
    RIVE_TRIGGER_KEYS,
    RIVE_VALUE_KINDS,
    draftFromManifest,
    manifestFromDraft,
    riveAssetsOf,
    riveInventoryOf,
    validateDraft,
    visemeOptions,
} from '../../../utils/avatarRiveManifestEditor.js';

/** A one-line hint per structured validator code; unknown codes show the message. */
const ISSUE_KEYS = {
    not_an_object: 'not_an_object',
    missing_source: 'missing_source',
    missing_artboard: 'missing_artboard',
    missing_state_machine: 'missing_state_machine',
    no_mappings: 'no_mappings',
    malformed_mapping: 'malformed_mapping',
    duplicate_mapping: 'duplicate_mapping',
    malformed_viseme: 'malformed_viseme',
    unknown_viseme: 'unknown_viseme',
    malformed_stance: 'malformed_stance',
    malformed_trigger: 'malformed_trigger',
};

/** Deep-ish clone of a draft (arrays are the only mutable members). */
function cloneDraft(draft) {
    return {
        ...draft,
        mappings: draft.mappings.map((row) => ({ ...row })),
        visemes: draft.visemes.map((row) => ({ ...row })),
        stances: draft.stances.map((row) => ({ ...row })),
        triggers: { ...draft.triggers },
        extras: { ...draft.extras },
    };
}

/** Replace one row in an array immutably. */
function patchRow(rows, index, patch) {
    return rows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row));
}

/**
 * Rive manifest (mapping) editor — phase 6-2, extending 4-2's advanced tier.
 *
 * Visible for `variant: "rive"` library items only. Validation is delegated to
 * the shared `validateRiveManifest()` (no rule is re-implemented here) and the
 * structured issues are rendered with their code + path; missing artboard /
 * state-machine names are WARNINGS because the runtime falls back to the file's
 * first ones. Saving writes the authored object back into the item's
 * `manifest_json` through the library store's PUT path — the engine's 1-3 CRUD
 * route, no invented endpoint.
 *
 * @param {Object} props
 * @param {Object} props.item - the library list DTO (needs `id`, `variant`, `manifest`)
 * @param {Object|null} [props.resolved] - the resolved manifest (for assets/inventory)
 */
export default function RiveManifestEditor({ item, resolved = null }) {
    const { t } = useTranslation('avatar');
    const mode = useUIModeStore((state) => state.mode);
    const isPro = isModeAllowed(mode, 'pro');
    const saveManifest = useAvatarLibraryStore((state) => state.saveManifest);

    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState('');

    const source = useMemo(
        () => item?.manifest ?? resolved?.manifest ?? {},
        [item?.manifest, resolved?.manifest],
    );

    useEffect(() => {
        setDraft(draftFromManifest(source));
        setSaveError('');
    }, [item?.id, source]);

    const assets = useMemo(() => riveAssetsOf(resolved), [resolved]);
    const inventory = useMemo(() => riveInventoryOf(resolved), [resolved]);
    const validation = useMemo(
        () => (draft ? validateDraft(draft, assets) : null),
        [draft, assets],
    );

    const visemeList = useMemo(
        () => visemeOptions((draft?.visemes ?? []).map((row) => row.viseme)),
        [draft?.visemes],
    );

    const patch = (changes) => setDraft((current) => ({ ...current, ...changes }));
    const patchMapping = (index, changes) => patch({ mappings: patchRow(draft.mappings, index, changes) });
    const patchStance = (index, changes) => patch({ stances: patchRow(draft.stances, index, changes) });
    const patchViseme = (index, changes) => patch({ visemes: patchRow(draft.visemes, index, changes) });

    const addMapping = () => patch({ mappings: [...draft.mappings, { key: '', input: '', valueKind: 'unset', valueText: '' }] });
    const addViseme = () => patch({ visemes: [...draft.visemes, { viseme: 'aa', input: '' }] });
    const addStance = () => patch({ stances: [...draft.stances, { key: '', input: '', valueKind: 'unset', valueText: '' }] });

    const handleSave = async () => {
        if (!draft || saving) return;
        setSaving(true);
        setSaveError('');
        try {
            const authored = manifestFromDraft(cloneDraft(draft));
            const outcome = await saveManifest(item.id, authored);
            if (!outcome.ok) {
                setSaveError(outcome.error ?? t('riveEditor.saveFailed', { message: '' }));
                toast.error(t('riveEditor.saveFailed', { message: outcome.error ?? '' }));
                return;
            }
            toast.success(t('riveEditor.saved'));
        } finally {
            setSaving(false);
        }
    };

    const issues = validation?.issues ?? [];
    const errors = issues.filter((issue) => issue.severity === 'error');
    const warnings = issues.filter((issue) => issue.severity !== 'error');

    return (
        <section className="avatar-detail-section avatar-rive-editor">
            <div className="avatar-rive-editor-head">
                <h4>{t('riveEditor.title')}</h4>
                {isPro && (
                    <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => setOpen((value) => !value)}
                        aria-expanded={open}
                    >
                        {open ? t('riveEditor.collapse') : t('riveEditor.expand')}
                    </button>
                )}
            </div>

            {!isPro && (
                <p className="avatar-binding-hint">{t('riveEditor.proOnly')}</p>
            )}

            {isPro && open && draft && (
                <div className="avatar-rive-editor-body">
                    <p className="avatar-bindings-hint">{t('riveEditor.hint')}</p>

                    <div className="avatar-import-grid">
                        <label className="avatar-import-field">
                            <span className="avatar-import-label">{t('riveEditor.artboard')}</span>
                            <input
                                type="text"
                                className="input-field w-full"
                                value={draft.artboard}
                                list="rive-artboards"
                                onChange={(event) => patch({ artboard: event.target.value })}
                                placeholder={t('riveEditor.artboardPlaceholder')}
                            />
                            <datalist id="rive-artboards">
                                {inventory.artboards.map((name) => <option key={name} value={name} />)}
                            </datalist>
                        </label>
                        <label className="avatar-import-field">
                            <span className="avatar-import-label">{t('riveEditor.stateMachine')}</span>
                            <input
                                type="text"
                                className="input-field w-full"
                                value={draft.stateMachine}
                                list="rive-state-machines"
                                onChange={(event) => patch({ stateMachine: event.target.value })}
                                placeholder={t('riveEditor.stateMachinePlaceholder')}
                            />
                            <datalist id="rive-state-machines">
                                {inventory.stateMachines.map((name) => <option key={name} value={name} />)}
                            </datalist>
                        </label>
                        <label className="avatar-import-field">
                            <span className="avatar-import-label">{t('riveEditor.defaultState')}</span>
                            <input
                                type="text"
                                className="input-field w-full"
                                value={draft.defaultState}
                                onChange={(event) => patch({ defaultState: event.target.value })}
                                placeholder="neutral"
                            />
                        </label>
                    </div>

                    <h5 className="avatar-rive-editor-subtitle">{t('riveEditor.mappingsTitle')}</h5>
                    <p className="avatar-binding-hint">{t('riveEditor.mappingsHint')}</p>
                    <ul className="avatar-rive-rows">
                        {draft.mappings.map((row, index) => (
                            <li key={`mapping-${index}`} className="avatar-rive-row">
                                <input
                                    type="text"
                                    className="input-field"
                                    value={row.key}
                                    onChange={(event) => patchMapping(index, { key: event.target.value })}
                                    placeholder={t('riveEditor.expressionKey')}
                                    aria-label={t('riveEditor.expressionKey')}
                                />
                                <input
                                    type="text"
                                    className="input-field"
                                    value={row.input}
                                    onChange={(event) => patchMapping(index, { input: event.target.value })}
                                    placeholder={t('riveEditor.inputName')}
                                    aria-label={t('riveEditor.inputName')}
                                />
                                <select
                                    className="input-field"
                                    value={row.valueKind}
                                    onChange={(event) => patchMapping(index, { valueKind: event.target.value })}
                                    aria-label={t('riveEditor.valueKind')}
                                >
                                    {RIVE_VALUE_KINDS.map((kind) => (
                                        <option key={kind} value={kind}>{t(`riveEditor.valueKinds.${kind}`)}</option>
                                    ))}
                                </select>
                                {row.valueKind !== 'unset' && (
                                    <input
                                        type="text"
                                        className="input-field"
                                        value={row.valueText}
                                        onChange={(event) => patchMapping(index, { valueText: event.target.value })}
                                        placeholder={row.valueKind === 'boolean' ? 'true' : '1'}
                                        aria-label={t('riveEditor.value')}
                                    />
                                )}
                                <button
                                    type="button"
                                    className="avatar-import-remove"
                                    onClick={() => patch({ mappings: draft.mappings.filter((_, i) => i !== index) })}
                                    aria-label={t('riveEditor.removeRow')}
                                >
                                    ×
                                </button>
                            </li>
                        ))}
                    </ul>
                    <button type="button" className="btn-secondary" onClick={addMapping}>
                        {t('riveEditor.addMapping')}
                    </button>

                    <h5 className="avatar-rive-editor-subtitle">{t('riveEditor.visemesTitle')}</h5>
                    <p className="avatar-binding-hint">{t('riveEditor.visemesHint')}</p>
                    <ul className="avatar-rive-rows">
                        {draft.visemes.map((row, index) => (
                            <li key={`viseme-${index}`} className="avatar-rive-row">
                                <select
                                    className="input-field"
                                    value={row.viseme}
                                    onChange={(event) => patchViseme(index, { viseme: event.target.value })}
                                    aria-label={t('riveEditor.viseme')}
                                >
                                    {visemeList.map((viseme) => (
                                        <option key={viseme} value={viseme}>{viseme}</option>
                                    ))}
                                    {!visemeList.includes(row.viseme) && (
                                        <option value={row.viseme}>{row.viseme}</option>
                                    )}
                                </select>
                                <input
                                    type="text"
                                    className="input-field"
                                    value={row.input}
                                    onChange={(event) => patchViseme(index, { input: event.target.value })}
                                    placeholder={t('riveEditor.inputName')}
                                    aria-label={t('riveEditor.inputName')}
                                />
                                <button
                                    type="button"
                                    className="avatar-import-remove"
                                    onClick={() => patch({ visemes: draft.visemes.filter((_, i) => i !== index) })}
                                    aria-label={t('riveEditor.removeRow')}
                                >
                                    ×
                                </button>
                            </li>
                        ))}
                    </ul>
                    <button type="button" className="btn-secondary" onClick={addViseme}>
                        {t('riveEditor.addViseme')}
                    </button>

                    <h5 className="avatar-rive-editor-subtitle">{t('riveEditor.stancesTitle')}</h5>
                    <p className="avatar-binding-hint">{t('riveEditor.stancesHint')}</p>
                    <ul className="avatar-rive-rows">
                        {draft.stances.map((row, index) => (
                            <li key={`stance-${index}`} className="avatar-rive-row">
                                <input
                                    type="text"
                                    className="input-field"
                                    value={row.key}
                                    onChange={(event) => patchStance(index, { key: event.target.value })}
                                    placeholder={t('riveEditor.stanceKey')}
                                    aria-label={t('riveEditor.stanceKey')}
                                />
                                <input
                                    type="text"
                                    className="input-field"
                                    value={row.input}
                                    onChange={(event) => patchStance(index, { input: event.target.value })}
                                    placeholder={t('riveEditor.inputName')}
                                    aria-label={t('riveEditor.inputName')}
                                />
                                <button
                                    type="button"
                                    className="avatar-import-remove"
                                    onClick={() => patch({ stances: draft.stances.filter((_, i) => i !== index) })}
                                    aria-label={t('riveEditor.removeRow')}
                                >
                                    ×
                                </button>
                            </li>
                        ))}
                    </ul>
                    <button type="button" className="btn-secondary" onClick={addStance}>
                        {t('riveEditor.addStance')}
                    </button>

                    <h5 className="avatar-rive-editor-subtitle">{t('riveEditor.triggersTitle')}</h5>
                    <div className="avatar-import-grid">
                        {RIVE_TRIGGER_KEYS.map((key) => (
                            <label key={key} className="avatar-import-field">
                                <span className="avatar-import-label">{t(`riveEditor.triggers.${key}`)}</span>
                                <input
                                    type="text"
                                    className="input-field w-full"
                                    value={draft.triggers[key] ?? ''}
                                    onChange={(event) => patch({
                                        triggers: { ...draft.triggers, [key]: event.target.value },
                                    })}
                                    placeholder={t('riveEditor.inputName')}
                                />
                            </label>
                        ))}
                    </div>

                    {issues.length > 0 && (
                        <div className="avatar-rive-issues" role="status">
                            <p className="avatar-banner-text">
                                {errors.length > 0
                                    ? t('riveEditor.errorsTitle')
                                    : t('riveEditor.warningsTitle')}
                            </p>
                            <ul className="avatar-banner-codes">
                                {[...errors, ...warnings].map((issue, index) => (
                                    <li key={`${issue.code}-${issue.path}-${index}`}>
                                        <span
                                            className={`avatar-code${issue.severity === 'error' ? ' avatar-code-error' : ''}`}
                                            title={issue.message}
                                        >
                                            {issue.code}
                                        </span>
                                        <span className="avatar-banner-text">
                                            {ISSUE_KEYS[issue.code]
                                                ? t(`riveEditor.issueCodes.${ISSUE_KEYS[issue.code]}`)
                                                : issue.message}
                                            {issue.path ? ` (${issue.path})` : ''}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {saveError && (
                        <div className="avatar-banner avatar-banner-error" role="alert">
                            <div className="avatar-banner-body">
                                <p className="avatar-banner-text">{saveError}</p>
                            </div>
                        </div>
                    )}

                    <div className="avatar-binding-actions-row">
                        <button
                            type="button"
                            className="btn-primary"
                            onClick={handleSave}
                            disabled={saving || errors.length > 0}
                        >
                            {saving ? t('riveEditor.saving') : t('riveEditor.save')}
                        </button>
                        {errors.length > 0 && (
                            <p className="avatar-binding-hint avatar-binding-hint-error">
                                {t('riveEditor.blockedByErrors')}
                            </p>
                        )}
                    </div>
                </div>
            )}
        </section>
    );
}
