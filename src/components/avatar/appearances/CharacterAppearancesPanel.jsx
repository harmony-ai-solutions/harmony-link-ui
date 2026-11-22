import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useAvatarAssetImage from '../../../hooks/useAvatarAssetImage.js';
import * as avatarService from '../../../services/avatar/avatarProfileService.js';
import AppearanceLibraryPicker from './AppearanceLibraryPicker.jsx';
import ConfirmDialog from '../../modals/ConfirmDialog.jsx';
import { toast } from '../../../store/toastStore.js';
import { RobotIcon } from '../../../constants/icons.jsx';
import {
    appearanceToDraft,
    createAppearanceDraft,
    expressionKeyOptions,
    gatingLintFor,
    keySubsetLabel,
    moveAppearance,
    nextSortOrder,
    sortAppearances,
    stanceKeyOptions,
    validateAppearanceDraft,
    withSingleActive,
} from '../../../utils/avatarBindingUtils.js';
import {
    libraryItemPreviewAssetId,
} from '../../../utils/avatarLibraryUtils.js';
import { isWatermarkedItem } from '../../../utils/avatarRiveWatermark.js';

/**
 * Per-character appearance panel (avatar feature phase 4-2).
 *
 * A binding is a VIEW over the global library: this panel lists only bound
 * items, and "add" opens the filtered library picker (no direct upload here —
 * upload lives on the Avatar Library screen). The expression/stance key pickers
 * are fed by the character's OWN expression set, and save validation mirrors the
 * engine's subset + one-active rules.
 *
 * @param {Object} props
 * @param {string} props.profileId
 * @param {import('@soulbitsai/avatar-profile-client').ExpressionSetDoc|null} [props.expressionDoc]
 * @param {Function} [props.onChanged] - notify the parent after a binding change
 */
export default function CharacterAppearancesPanel({ profileId, expressionDoc = null, onChanged = null }) {
    const { t } = useTranslation('avatar');

    const [appearances, setAppearances] = useState([]);
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [draft, setDraft] = useState(null);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [saveErrors, setSaveErrors] = useState([]);
    const [removeTarget, setRemoveTarget] = useState(null);

    const reload = async () => {
        if (!profileId) return;
        setLoading(true);
        setError('');
        try {
            const [loadedAppearances, loadedItems] = await Promise.all([
                avatarService.listAppearances(profileId),
                avatarService.listLibrary(),
            ]);
            setAppearances(sortAppearances(loadedAppearances));
            setItems(loadedItems);
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        setDraft(null);
        setSaveErrors([]);
        reload();
        // `reload` is recreated per render on purpose; keying on the profile is
        // what matters (switching characters must refetch).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [profileId]);

    const itemsById = useMemo(
        () => new Map(items.map((item) => [item.id, item])),
        [items],
    );

    const expressionKeys = useMemo(() => expressionKeyOptions(expressionDoc), [expressionDoc]);
    const stanceKeys = useMemo(() => stanceKeyOptions(expressionDoc), [expressionDoc]);

    const validation = useMemo(
        () => (draft ? validateAppearanceDraft(draft, { doc: expressionDoc }) : { ok: true, errors: [], warnings: [] }),
        [draft, expressionDoc],
    );
    const gatingLint = useMemo(
        () => (draft ? gatingLintFor(draft.gatingText) : null),
        [draft],
    );

    const patchDraft = (patch) => setDraft((current) => ({ ...current, ...patch }));

    const openAdd = () => {
        setSaveErrors([]);
        setPickerOpen(true);
    };

    const handlePick = (item) => {
        const hasActive = appearances.some((appearance) => appearance.isActive);
        setDraft({
            ...createAppearanceDraft({
                libraryItemId: item.id,
                label: item.name,
                sortOrder: nextSortOrder(appearances),
                isActive: !hasActive,
            }),
            id: null,
        });
        setPickerOpen(false);
    };

    const handleSave = async () => {
        if (!draft || busy) return;
        const result = validateAppearanceDraft(draft, { doc: expressionDoc });
        if (!result.ok) {
            setSaveErrors(result.errors);
            return;
        }
        setBusy(true);
        setSaveErrors([]);
        const payload = {
            label: draft.label,
            gatingText: draft.gatingText,
            visibility: draft.visibility,
            expressionKeys: draft.expressionKeys,
            stanceKeys: draft.stanceKeys,
            isActive: draft.isActive,
            sortOrder: draft.sortOrder,
        };
        try {
            if (draft.id) {
                await avatarService.updateAppearance(profileId, draft.id, payload);
            } else {
                await avatarService.createAppearance(profileId, {
                    libraryItemId: draft.libraryItemId,
                    ...payload,
                });
            }
            toast.success(t('bindings.saved'));
            setDraft(null);
            await reload();
            onChanged?.();
        } catch (err) {
            setSaveErrors([{ code: 'save_failed', message: err.message }]);
        } finally {
            setBusy(false);
        }
    };

    const handleActivate = async (appearance, active) => {
        if (busy) return;
        setBusy(true);
        setAppearances((current) => withSingleActive(current, active ? appearance.id : null));
        try {
            await avatarService.updateAppearance(profileId, appearance.id, { isActive: active });
            await reload();
            onChanged?.();
        } catch (err) {
            toast.error(t('bindings.activateFailed', { message: err.message }));
            await reload();
        } finally {
            setBusy(false);
        }
    };

    const handleRemove = async () => {
        if (!removeTarget || busy) return;
        setBusy(true);
        try {
            await avatarService.deleteAppearance(profileId, removeTarget.id);
            toast.success(t('bindings.removed'));
            setRemoveTarget(null);
            if (draft?.id === removeTarget.id) setDraft(null);
            await reload();
            onChanged?.();
        } catch (err) {
            toast.error(t('bindings.removeFailed', { message: err.message }));
        } finally {
            setBusy(false);
        }
    };

    const handleMove = async (appearance, delta) => {
        if (busy) return;
        const { ids, changed } = moveAppearance(appearances, appearance.id, delta);
        if (!changed) return;
        setBusy(true);
        const ordered = ids
            .map((id) => appearances.find((entry) => entry.id === id))
            .filter(Boolean)
            .map((entry, index) => ({ ...entry, sortOrder: index }));
        setAppearances(ordered);
        try {
            await Promise.all(ordered.map((entry) => (
                avatarService.updateAppearance(profileId, entry.id, { sortOrder: entry.sortOrder })
            )));
            await reload();
        } catch (err) {
            toast.error(t('bindings.sortFailed', { message: err.message }));
            await reload();
        } finally {
            setBusy(false);
        }
    };

    const errorText = (issue) => {
        if (issue.code === 'gating_text_too_long') {
            return t('bindings.gatingTooLong', { message: issue.message });
        }
        return t(`bindings.errors.${issue.code}`, {
            keys: Array.isArray(issue.keys) ? issue.keys.join(', ') : '',
            defaultValue: issue.message,
        });
    };

    const renderEditor = () => {
        if (!draft) return null;
        const combined = [...validation.errors, ...saveErrors];
        const seen = new Set();
        const issues = combined.filter((issue) => {
            const key = `${issue.field ?? ''}:${issue.code}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        return (
            <div className="avatar-binding-editor">
                <div className="avatar-binding-grid">
                    <label className="avatar-binding-field">
                        <span className="avatar-binding-label">{t('bindings.label')}</span>
                        <input
                            type="text"
                            className="input-field w-full"
                            value={draft.label}
                            placeholder={t('bindings.labelPlaceholder')}
                            onChange={(event) => patchDraft({ label: event.target.value })}
                            disabled={busy}
                        />
                    </label>
                    <label className="avatar-binding-field">
                        <span className="avatar-binding-label">{t('bindings.visibility')}</span>
                        <select
                            className="input-field w-full"
                            value={draft.visibility}
                            onChange={(event) => patchDraft({ visibility: event.target.value })}
                            disabled={busy}
                        >
                            <option value="">{t('bindings.visibilityOptions.unset')}</option>
                            <option value="hidden">{t('bindings.visibilityOptions.hidden')}</option>
                            <option value="private">{t('bindings.visibilityOptions.private')}</option>
                            <option value="public">{t('bindings.visibilityOptions.public')}</option>
                        </select>
                    </label>
                </div>

                <div className="avatar-binding-field">
                    <span className="avatar-binding-label">
                        {t('bindings.gating')}
                        <span className="avatar-binding-count">
                            {t('bindings.gatingCount', {
                                used: gatingLint?.length ?? 0,
                                max: gatingLint?.maxLength ?? 0,
                            })}
                        </span>
                    </span>
                    <textarea
                        className="input-field w-full resize-none"
                        rows={3}
                        value={draft.gatingText}
                        onChange={(event) => patchDraft({ gatingText: event.target.value })}
                        disabled={busy}
                    />
                    <p className="avatar-binding-hint">{t('bindings.gatingHint')}</p>
                    {gatingLint?.errors.map((issue) => (
                        <p key={issue.code} className="avatar-binding-hint avatar-binding-hint-error">
                            {t('bindings.gatingTooLong', { message: issue.message })}
                        </p>
                    ))}
                    {gatingLint?.warnings.map((issue) => (
                        <p key={issue.code} className="avatar-binding-hint avatar-binding-hint-warn">
                            {t('bindings.gatingWarning', { message: issue.message })}
                            {issue.match ? ` (${issue.match})` : ''}
                        </p>
                    ))}
                </div>

                <KeySubsetPicker
                    title={t('bindings.expressionKeys')}
                    hint={t('bindings.expressionKeysHint')}
                    allKeys={expressionKeys}
                    selected={draft.expressionKeys}
                    onChange={(expressionKeysNext) => patchDraft({ expressionKeys: expressionKeysNext })}
                    emptyText={t('bindings.noVocabulary')}
                    disabled={busy}
                />

                {stanceKeys.length > 0 && (
                    <KeySubsetPicker
                        title={t('bindings.stanceKeys')}
                        allKeys={stanceKeys}
                        selected={draft.stanceKeys}
                        onChange={(stanceKeysNext) => patchDraft({ stanceKeys: stanceKeysNext })}
                        emptyText={t('bindings.noVocabulary')}
                        disabled={busy}
                    />
                )}

                {(issues)
                    .filter((issue) => issue.code !== 'gating_text_too_long')
                    .map((issue, index) => (
                        <p key={`${issue.code}-${index}`} className="avatar-binding-hint avatar-binding-hint-error">
                            {errorText(issue)}
                        </p>
                    ))}

                <div className="avatar-binding-actions-row">
                    <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => { setDraft(null); setSaveErrors([]); }}
                        disabled={busy}
                    >
                        {t('bindings.cancel')}
                    </button>
                    <button
                        type="button"
                        className="btn-primary"
                        onClick={handleSave}
                        disabled={busy || !validation.ok}
                    >
                        {busy ? t('bindings.saving') : t('bindings.save')}
                    </button>
                </div>
            </div>
        );
    };

    return (
        <section className="avatar-bindings">
            <div className="avatar-bindings-head">
                <h3>{t('bindings.title')}</h3>
                <button type="button" className="btn-primary" onClick={openAdd} disabled={busy}>
                    {t('bindings.add')}
                </button>
            </div>
            <p className="avatar-bindings-hint">{t('bindings.hint')}</p>

            {error && (
                <div className="avatar-banner avatar-banner-error" role="alert">
                    <div className="avatar-banner-body">
                        <p className="avatar-banner-text">{error}</p>
                    </div>
                </div>
            )}

            {loading && appearances.length === 0 && (
                <p className="avatar-expr-placeholder">{t('library.loading')}</p>
            )}

            {!loading && appearances.length === 0 && !error && (
                <div className="ui-empty ui-empty-compact">
                    <span className="ui-empty-icon" aria-hidden="true"><RobotIcon className="ui-empty-icon-svg" /></span>
                    <p className="ui-empty-title">{t('bindings.empty')}</p>
                    <div className="ui-empty-actions">
                        <button type="button" className="btn-primary ui-empty-action" onClick={openAdd}>
                            {t('bindings.addFromLibrary')}
                        </button>
                    </div>
                </div>
            )}

            {appearances.length > 0 && (
                <ul className="avatar-bindings-list">
                    {appearances.map((appearance, index) => {
                        const item = itemsById.get(appearance.libraryItemId) ?? null;
                        const editing = draft?.id === appearance.id;
                        return (
                            <li
                                key={appearance.id}
                                className={`avatar-binding${appearance.isActive ? ' avatar-binding-active' : ''}`}
                            >
                                <div className="avatar-binding-row">
                                    <BindingThumb item={item} />
                                    <div className="avatar-binding-body">
                                        <span className="avatar-binding-name">
                                            {appearance.label || t('bindings.labelPlaceholder')}
                                            {appearance.isActive && (
                                                <span className="avatar-binding-state" style={{ marginLeft: '0.4rem' }}>
                                                    {t('bindings.active')}
                                                </span>
                                            )}
                                        </span>
                                        <span className="avatar-binding-meta">
                                            {item
                                                ? t('bindings.boundTo', { name: item.name })
                                                : t('bindings.missingItem')}
                                            {item && isWatermarkedItem(item) && (
                                                <span
                                                    className="avatar-lib-badge avatar-lib-badge-watermark"
                                                    style={{ marginLeft: '0.4rem' }}
                                                    title={t('watermark.badgeTooltip')}
                                                >
                                                    {t('watermark.badge')}
                                                </span>
                                            )}
                                        </span>
                                        <span className="avatar-binding-meta">
                                            {keySubsetLabel(appearance.expressionKeys, t)}
                                        </span>
                                    </div>
                                    <div className="avatar-binding-actions">
                                        <button
                                            type="button"
                                            className="btn-secondary"
                                            onClick={() => handleActivate(appearance, !appearance.isActive)}
                                            disabled={busy}
                                            title={t('bindings.activateHint')}
                                        >
                                            {appearance.isActive ? t('bindings.deactivate') : t('bindings.activate')}
                                        </button>
                                        <button
                                            type="button"
                                            className="avatar-icon-btn"
                                            onClick={() => handleMove(appearance, -1)}
                                            disabled={busy || index === 0}
                                            aria-label={t('bindings.moveUp')}
                                        >
                                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
                                            </svg>
                                        </button>
                                        <button
                                            type="button"
                                            className="avatar-icon-btn"
                                            onClick={() => handleMove(appearance, 1)}
                                            disabled={busy || index === appearances.length - 1}
                                            aria-label={t('bindings.moveDown')}
                                        >
                                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                            </svg>
                                        </button>
                                        <button
                                            type="button"
                                            className="btn-secondary"
                                            onClick={() => {
                                                setSaveErrors([]);
                                                setDraft(editing ? null : appearanceToDraft(appearance));
                                            }}
                                            disabled={busy}
                                        >
                                            {editing ? t('bindings.collapse') : t('bindings.edit')}
                                        </button>
                                        <button
                                            type="button"
                                            className="btn-danger"
                                            onClick={() => setRemoveTarget(appearance)}
                                            disabled={busy}
                                        >
                                            {t('bindings.remove')}
                                        </button>
                                    </div>
                                </div>
                                {editing && renderEditor()}
                            </li>
                        );
                    })}
                </ul>
            )}

            {draft && draft.id === null && (
                <div className="avatar-binding">
                    <div className="avatar-binding-row">
                        <BindingThumb item={itemsById.get(draft.libraryItemId) ?? null} />
                        <div className="avatar-binding-body">
                            <span className="avatar-binding-name">{draft.label || t('bindings.labelPlaceholder')}</span>
                            <span className="avatar-binding-meta">
                                {itemsById.get(draft.libraryItemId)?.name ?? ''}
                            </span>
                        </div>
                    </div>
                    {renderEditor()}
                </div>
            )}

            {pickerOpen && (
                <AppearanceLibraryPicker
                    items={items}
                    boundItemIds={appearances.map((appearance) => appearance.libraryItemId)}
                    onSelect={handlePick}
                    onClose={() => setPickerOpen(false)}
                />
            )}

            <ConfirmDialog
                isOpen={removeTarget !== null}
                title={t('bindings.removeTitle')}
                message={t('bindings.removeMessage', { label: removeTarget?.label ?? '' })}
                confirmText={t('bindings.remove')}
                cancelText={t('bindings.cancel')}
                onConfirm={handleRemove}
                onCancel={() => setRemoveTarget(null)}
            />
        </section>
    );
}

/** One binding's library thumbnail; own component so the image hook is per row. */
function BindingThumb({ item }) {
    const src = useAvatarAssetImage(avatarThumbPathSafe(item));
    return (
        <span className="avatar-binding-thumb">
            {src ? <img src={src} alt="" loading="lazy" /> : <RobotIcon className="w-5 h-5" />}
        </span>
    );
}

/**
 * Resolve a binding thumb without importing the path builder at module scope
 * (keeps the component testable when services are stubbed).
 *
 * @param {Object|null} item
 * @returns {string|null}
 */
function avatarThumbPathSafe(item) {
    const assetId = libraryItemPreviewAssetId(item);
    if (!assetId) return null;
    return avatarService.avatarThumbPath(assetId);
}

/**
 * A key subset control: `null` means "use every key" (the engine's sentinel),
 * an array is the explicit subset. Turning the checkbox off pre-selects every
 * key, so narrowing never silently drops a key the author did not see.
 */
function KeySubsetPicker({ title, hint, allKeys, selected, onChange, emptyText, disabled = false }) {
    const { t } = useTranslation('avatar');
    const all = selected === null || selected === undefined;
    const selectedSet = new Set(Array.isArray(selected) ? selected : []);

    if (allKeys.length === 0) {
        return (
            <div className="avatar-binding-field">
                <span className="avatar-binding-label">{title}</span>
                <p className="avatar-binding-hint">{emptyText}</p>
            </div>
        );
    }

    return (
        <div className="avatar-binding-field">
            <span className="avatar-binding-label">{title}</span>
            <label className="avatar-binding-hint" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                <input
                    type="checkbox"
                    checked={all}
                    disabled={disabled}
                    onChange={(event) => onChange(event.target.checked ? null : allKeys.slice())}
                />
                {t('bindings.keysAll')}
            </label>
            {!all && (
                <div className="avatar-key-list">
                    {allKeys.map((key) => (
                        <button
                            key={key}
                            type="button"
                            className={`avatar-key${selectedSet.has(key) ? ' avatar-key-selected' : ''}`}
                            onClick={() => {
                                const next = new Set(selectedSet);
                                if (next.has(key)) next.delete(key);
                                else next.add(key);
                                onChange(allKeys.filter((candidate) => next.has(candidate)));
                            }}
                            disabled={disabled}
                        >
                            {key}
                        </button>
                    ))}
                </div>
            )}
            {hint && <p className="avatar-binding-hint">{hint}</p>}
        </div>
    );
}
