import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useUIModeStore, { isModeAllowed } from '../../../store/uiModeStore.js';
import Toggle from '../../ui/Toggle.jsx';
import { toast } from '../../../store/toastStore.js';
import * as avatarService from '../../../services/avatar/avatarProfileService.js';
import {
    IDLE_QUICK_RULES,
    addCustomEntry,
    addCustomIdleRule,
    addQuickRule,
    canRedoEdit,
    canUndoEdit,
    coreRows,
    customRows,
    editorSummary,
    entryByKey,
    exportJson,
    idleRuleVocabulary,
    importJson,
    issuesOf,
    quickRuleAvailable,
    redoEdit,
    removeCustomEntry,
    removeRule,
    ruleValueBounds,
    safeCreateEditorState,
    setEntryVariants,
    toggleEntryHidden,
    undoEdit,
    updateEntryDescription,
} from '../../../utils/avatarExpressionUtils.js';

/**
 * The tiered expression-set editor (avatar feature phase 4-2).
 *
 * BOTH tiers edit the SAME document through the shared 2-2 editor model —
 * validation, core-9 locking, description-required and undo all come from
 * `@soulbitsai/avatar-profile-client`; this component never re-implements a rule.
 *
 *   - **Simple** (default): core-9 hide/show + descriptions, custom entry with a
 *     required description, and the idle-rule quick list.
 *   - **Advanced** (Pro, in-section expander): per-entry variants map, the full
 *     idle-rule builder (emotion/op/value/then-key/stance), JSON import/export,
 *     and the raw JSON view in Developer mode only.
 *
 * @param {Object} props
 * @param {string} props.profileId
 * @param {unknown} props.raw - the stored `character.expressions` value
 * @param {Function} [props.onSaved] - called with the saved document
 */
export default function ExpressionSetEditor({ profileId, raw, onSaved = null }) {
    const { t } = useTranslation('avatar');
    const mode = useUIModeStore((state) => state.mode);
    const isPro = isModeAllowed(mode, 'pro');
    const isDev = isModeAllowed(mode, 'dev');

    const [tier, setTier] = useState('simple');
    const [state, setState] = useState(null);
    const [loadIssues, setLoadIssues] = useState([]);
    const [actionIssues, setActionIssues] = useState([]);
    const [saving, setSaving] = useState(false);
    const [jsonDraft, setJsonDraft] = useState('');
    const [jsonIssues, setJsonIssues] = useState([]);

    useEffect(() => {
        const result = safeCreateEditorState(raw ?? null);
        if (result.ok) {
            setState(result.state);
            setLoadIssues([]);
        } else {
            setState(null);
            setLoadIssues(result.issues);
        }
        setActionIssues([]);
        setJsonIssues([]);
    }, [raw, profileId]);

    useEffect(() => {
        if (!isPro && tier !== 'simple') setTier('simple');
    }, [isPro, tier]);

    const summary = useMemo(() => (state ? editorSummary(state) : null), [state]);
    const vocabulary = useMemo(() => idleRuleVocabulary(), []);

    const apply = (operation) => {
        if (!state) return false;
        try {
            setState(operation(state));
            setActionIssues([]);
            return true;
        } catch (error) {
            setActionIssues(issuesOf(error));
            return false;
        }
    };

    const handleSave = async () => {
        if (!state || saving) return;
        setSaving(true);
        setActionIssues([]);
        try {
            const json = exportJson(state);
            await avatarService.saveExpressionSet(profileId, state.doc, json);
            toast.success(t('expressionEditor.saved'));
            onSaved?.(state.doc);
        } catch (error) {
            setActionIssues(issuesOf(error));
            toast.error(t('expressionEditor.saveFailed', { message: error.message }));
        } finally {
            setSaving(false);
        }
    };

    const handleImport = () => {
        if (!state) return;
        const result = importJson(state, jsonDraft);
        if (!result.ok) {
            setJsonIssues(result.issues);
            return;
        }
        setState(result.state);
        setJsonIssues([]);
        setJsonDraft('');
        setActionIssues([]);
    };

    const core = useMemo(() => (state ? coreRows(state) : []), [state]);
    const custom = useMemo(() => (state ? customRows(state) : []), [state]);

    if (loadIssues.length > 0) {
        return (
            <section className="avatar-expr">
                <div className="avatar-expr-head">
                    <h3>{t('expressionEditor.title')}</h3>
                    <InvalidIssues issues={loadIssues} />
                </div>
            </section>
        );
    }

    if (!state) return null;

    return (
        <section className="avatar-expr">
            <div className="avatar-expr-head">
                <h3>{t('expressionEditor.title')}</h3>
                <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => apply(undoEdit)}
                    disabled={!canUndoEdit(state)}
                >
                    {t('expressionEditor.undo')}
                </button>
                <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => apply(redoEdit)}
                    disabled={!canRedoEdit(state)}
                >
                    {t('expressionEditor.redo')}
                </button>
                <button
                    type="button"
                    className="btn-primary"
                    onClick={handleSave}
                    disabled={saving}
                >
                    {saving ? t('expressionEditor.saving') : t('expressionEditor.save')}
                </button>
            </div>

            <p className="avatar-bindings-hint">{t('expressionEditor.hint')}</p>
            {summary && (
                <span className="avatar-expr-summary">
                    {t('expressionEditor.summary', {
                        core: summary.core,
                        custom: summary.custom,
                        stances: summary.stances,
                        idleRules: summary.idleRules,
                    })}
                </span>
            )}

            <div className="avatar-tiers" role="tablist">
                <button
                    type="button"
                    role="tab"
                    aria-selected={tier === 'simple'}
                    className={`avatar-tier${tier === 'simple' ? ' avatar-tier-active' : ''}`}
                    onClick={() => setTier('simple')}
                >
                    {t('expressionEditor.simple')}
                </button>
                {isPro && (
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tier === 'advanced'}
                        className={`avatar-tier${tier === 'advanced' ? ' avatar-tier-active' : ''}`}
                        onClick={() => setTier('advanced')}
                    >
                        {t('expressionEditor.advanced')}
                    </button>
                )}
            </div>

            {actionIssues.length > 0 && (
                <div className="avatar-banner avatar-banner-error" role="alert">
                    <div className="avatar-banner-body">
                        <InvalidIssues issues={actionIssues} />
                    </div>
                </div>
            )}

            {/* ── Core-9 (both tiers) ───────────────────────────────────── */}
            <section className="avatar-expr-section">
                <div className="avatar-expr-section-head">
                    <h4>{t('expressionEditor.coreTitle')}</h4>
                </div>
                <div className="avatar-expr-section-body">
                    <p className="avatar-expr-placeholder">{t('expressionEditor.coreHint')}</p>
                    <div className="avatar-expr-core">
                        {core.map((row) => (
                            <div
                                key={row.key}
                                className={`avatar-expr-core-row${row.hidden ? ' avatar-expr-hidden' : ''}`}
                            >
                                <span className="avatar-expr-core-key">{row.key}</span>
                                <span className="avatar-expr-lock">{t('expressionEditor.hidden')}: {row.hidden ? '✓' : '—'}</span>
                                <Toggle
                                    checked={!row.hidden}
                                    onChange={() => apply((current) => toggleEntryHidden(current, row.key))}
                                />
                                <DescriptionInput
                                    value={row.description}
                                    placeholder={t('expressionEditor.descriptionPlaceholder')}
                                    onCommit={(description) => apply((current) => updateEntryDescription(current, row.key, description))}
                                />                            </div>
                        ))}
                    </div>
                    <p className="avatar-expr-placeholder">{t('expressionEditor.lockedNotice')}</p>
                </div>
            </section>

            {/* ── Custom entries ────────────────────────────────────────── */}
            <section className="avatar-expr-section">
                <div className="avatar-expr-section-head">
                    <h4>{t('expressionEditor.customTitle')}</h4>
                </div>
                <div className="avatar-expr-section-body">
                    {custom.length === 0 && (
                        <p className="avatar-expr-placeholder">{t('expressionEditor.customEmpty')}</p>
                    )}
                    {custom.length > 0 && (
                        <ul className="avatar-expr-entries">
                            {custom.map((entry) => (
                                <li key={entry.key} className="avatar-expr-entry">
                                    <div className="avatar-expr-entry-head">
                                        <span className="avatar-expr-entry-key">{entry.key}</span>
                                        <span className="avatar-expr-entry-kind">
                                            {t(`expressionEditor.kinds.${entry.kind === 'stance' ? 'stance' : 'expression'}`)}
                                        </span>
                                        <span className="avatar-expr-entry-actions">
                                            <button
                                                type="button"
                                                className="avatar-icon-btn"
                                                onClick={() => apply((current) => removeCustomEntry(current, entry.key))}
                                                aria-label={t('expressionEditor.remove')}
                                            >
                                                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                                </svg>
                                            </button>
                                        </span>
                                    </div>
                                    <DescriptionInput
                                        value={entry.description ?? ''}
                                        placeholder={t('expressionEditor.descriptionPlaceholder')}
                                        onCommit={(description) => apply((current) => updateEntryDescription(current, entry.key, description))}
                                    />
                                </li>
                            ))}
                        </ul>
                    )}
                    <AddCustomEntry
                        onSubmit={(input) => {
                            const ok = apply((current) => addCustomEntry(current, input));
                            return ok;
                        }}
                    />
                </div>
            </section>

            {/* ── Idle rules (quick list in Simple, builder in Advanced) ─── */}
            <section className="avatar-expr-section">
                <div className="avatar-expr-section-head">
                    <h4>{t('expressionEditor.idleTitle')}</h4>
                </div>
                <div className="avatar-expr-section-body">
                    <p className="avatar-expr-placeholder">{t('expressionEditor.idleHint')}</p>

                    {state.doc.idleRules.length === 0 && (
                        <p className="avatar-expr-placeholder">{t('expressionEditor.idleEmpty')}</p>
                    )}
                    {state.doc.idleRules.length > 0 && (
                        <ul className="avatar-expr-rules">
                            {state.doc.idleRules.map((rule, index) => (
                                <li key={`${rule.when.emotion}-${index}`} className="avatar-expr-rule">
                                    <span className="avatar-expr-rule-text">
                                        {t('expressionEditor.idleRuleText', {
                                            emotion: rule.when.emotion,
                                            op: rule.when.op,
                                            value: rule.when.value,
                                            key: rule.then.key,
                                            stance: rule.then.stance ?? '',
                                        })}
                                    </span>
                                    <button
                                        type="button"
                                        className="avatar-icon-btn"
                                        onClick={() => apply((current) => removeRule(current, index))}
                                        aria-label={t('expressionEditor.idleRemove')}
                                    >
                                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                        </svg>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}

                    <div className="avatar-expr-addrow">
                        <span className="avatar-binding-label">{t('expressionEditor.idleQuickTitle')}</span>
                        {IDLE_QUICK_RULES.map((preset) => (
                            <button
                                key={preset.id}
                                type="button"
                                className="btn-secondary"
                                onClick={() => apply((current) => addQuickRule(current, preset.id))}
                                disabled={!quickRuleAvailable(state, preset)}
                            >
                                {t(`expressionEditor.idleQuick.${preset.id}`)}
                            </button>
                        ))}
                    </div>

                    {tier === 'advanced' && (
                        <IdleRuleBuilder
                            expressions={core.filter((row) => !row.hidden).map((row) => row.key)
                                .concat(custom.filter((entry) => entry.kind !== 'stance').map((entry) => entry.key))}
                            stances={custom.filter((entry) => entry.kind === 'stance').map((entry) => entry.key)}
                            emotions={vocabulary.emotions}
                            ops={vocabulary.ops}
                            onAdd={(rule) => apply((current) => addCustomIdleRule(current, rule))}
                        />
                    )}
                </div>
            </section>

            {/* ── Advanced-only tools ──────────────────────────────────── */}
            {tier === 'advanced' && (
                <>
                    <section className="avatar-expr-section">
                        <div className="avatar-expr-section-head">
                            <h4>{t('expressionEditor.variantsTitle')}</h4>
                        </div>
                        <div className="avatar-expr-section-body">
                            <p className="avatar-expr-placeholder">{t('expressionEditor.variantsHint')}</p>
                            <ul className="avatar-expr-entries">
                                {[...core.map((row) => ({
                                    key: row.key,
                                    kind: 'expression',
                                    variants: entryByKey(state, row.key)?.variants ?? {},
                                })), ...custom.map((entry) => ({
                                    key: entry.key,
                                    kind: entry.kind,
                                    variants: entry.variants ?? {},
                                }))].map((entry) => (
                                    <li key={entry.key} className="avatar-expr-entry">
                                        <div className="avatar-expr-entry-head">
                                            <span className="avatar-expr-entry-key">{entry.key}</span>
                                            <span className="avatar-expr-entry-kind">
                                                {t(`expressionEditor.kinds.${entry.kind === 'stance' ? 'stance' : 'expression'}`)}
                                            </span>
                                        </div>
                                        <VariantsEditor
                                            variants={entry.variants}
                                            onCommit={(variants) => apply((current) => setEntryVariants(current, entry.key, variants))}
                                        />
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </section>

                    <section className="avatar-expr-section">
                        <div className="avatar-expr-section-head">
                            <h4>{t('expressionEditor.jsonTitle')}</h4>
                        </div>
                        <div className="avatar-expr-section-body">
                            <p className="avatar-expr-placeholder">{t('expressionEditor.jsonHint')}</p>
                            <div className="avatar-expr-addrow">
                                <button
                                    type="button"
                                    className="btn-secondary"
                                    onClick={() => {
                                        setJsonDraft(exportJson(state));
                                        setJsonIssues([]);
                                    }}
                                >
                                    {t('expressionEditor.exportJson')}
                                </button>
                                <button
                                    type="button"
                                    className="btn-secondary"
                                    onClick={handleImport}
                                    disabled={jsonDraft.trim() === ''}
                                >
                                    {t('expressionEditor.importJson')}
                                </button>
                            </div>
                            <textarea
                                className="input-field avatar-expr-json"
                                value={jsonDraft}
                                onChange={(event) => setJsonDraft(event.target.value)}
                                spellCheck={false}
                            />
                            {jsonIssues.length > 0 && (
                                <ul className="avatar-expr-issues">
                                    {jsonIssues.map((issue, index) => (
                                        <li key={`${issue.code}-${index}`}>
                                            <span className="avatar-expr-issue-code">{issue.code}</span>
                                            {' — '}
                                            {t(`expressionEditor.issueCodes.${issue.code}`, { defaultValue: issue.message })}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    </section>

                    {isDev && (
                        <section className="avatar-expr-section">
                            <div className="avatar-expr-section-head">
                                <h4>{t('expressionEditor.rawTitle')}</h4>
                            </div>
                            <div className="avatar-expr-section-body">
                                <p className="avatar-expr-placeholder">{t('expressionEditor.rawHint')}</p>
                                <pre className="avatar-detail-code">{exportJson(state.doc)}</pre>
                            </div>
                        </section>
                    )}
                </>
            )}
        </section>
    );
}

/** Local description input: commits on blur, so undo has one step per edit. */
function DescriptionInput({ value, placeholder, onCommit }) {
    const [local, setLocal] = useState(value ?? '');
    useEffect(() => {
        setLocal(value ?? '');
    }, [value]);
    return (
        <input
            type="text"
            className="input-field"
            style={{ flex: 1, minWidth: 0 }}
            value={local}
            placeholder={placeholder}
            onChange={(event) => setLocal(event.target.value)}
            onBlur={() => {
                if (local !== (value ?? '')) onCommit(local);
            }}
        />
    );
}

/**
 * Variants map editor: one `name=value` per line, committed on blur. Keeping it
 * a plain text block means the model still owns the validation, and typing does
 * not push an undo step per keystroke.
 */
function VariantsEditor({ variants, onCommit }) {
    const { t } = useTranslation('avatar');
    const serialized = Object.entries(variants ?? {})
        .map(([name, value]) => `${name}=${value}`)
        .join('\n');
    const [local, setLocal] = useState(serialized);
    useEffect(() => {
        setLocal(serialized);
    }, [serialized]);

    const commit = () => {
        const next = {};
        for (const line of local.split('\n')) {
            const trimmed = line.trim();
            if (trimmed === '') continue;
            const index = trimmed.indexOf('=');
            if (index <= 0) continue;
            next[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
        }
        onCommit(next);
    };

    return (
        <div className="avatar-binding-field">
            <span className="avatar-binding-label">{t('expressionEditor.variantsTitle')}</span>
            <textarea
                className="input-field avatar-expr-json"
                style={{ minHeight: '56px' }}
                value={local}
                placeholder={`${t('expressionEditor.variantName')}=${t('expressionEditor.variantValue')}`}
                onChange={(event) => setLocal(event.target.value)}
                onBlur={commit}
                spellCheck={false}
            />
            <p className="avatar-binding-hint">{t('expressionEditor.variantsHint')}</p>
        </div>
    );
}

/** Add-custom-key form; the model refuses a missing description/key. */
function AddCustomEntry({ onSubmit }) {
    const { t } = useTranslation('avatar');
    const [key, setKey] = useState('');
    const [kind, setKind] = useState('expression');
    const [description, setDescription] = useState('');
    const [error, setError] = useState('');

    const submit = () => {
        if (key.trim() === '' || description.trim() === '') {
            setError(t('expressionEditor.descriptionRequired'));
            return;
        }
        const ok = onSubmit({ key: key.trim(), kind, description: description.trim() });
        if (ok) {
            setKey('');
            setDescription('');
            setError('');
        }
    };

    return (
        <div className="avatar-expr-entry">
            <span className="avatar-binding-label">{t('expressionEditor.addTitle')}</span>
            <div className="avatar-expr-inline">
                <input
                    type="text"
                    className="input-field"
                    value={key}
                    placeholder={t('expressionEditor.keyPlaceholder')}
                    onChange={(event) => setKey(event.target.value)}
                    aria-label={t('expressionEditor.key')}
                />
                <select
                    className="input-field"
                    value={kind}
                    onChange={(event) => setKind(event.target.value)}
                    aria-label={t('expressionEditor.kind')}
                >
                    <option value="expression">{t('expressionEditor.kinds.expression')}</option>
                    <option value="stance">{t('expressionEditor.kinds.stance')}</option>
                </select>
            </div>
            <input
                type="text"
                className="input-field w-full"
                value={description}
                placeholder={t('expressionEditor.descriptionPlaceholder')}
                onChange={(event) => setDescription(event.target.value)}
                aria-label={t('expressionEditor.description')}
            />
            {error && <p className="avatar-binding-hint avatar-binding-hint-error">{error}</p>}
            <div className="avatar-binding-actions-row">
                <button type="button" className="btn-secondary" onClick={submit}>
                    {t('expressionEditor.add')}
                </button>
            </div>
            <p className="avatar-binding-hint">{t('expressionEditor.keyHint')}</p>
        </div>
    );
}

/** Full idle-rule builder (Advanced): emotion / op / value / then key + stance. */
function IdleRuleBuilder({ expressions, stances, emotions, ops, onAdd }) {    const { t } = useTranslation('avatar');
    const [emotion, setEmotion] = useState(emotions[0]);
    const [op, setOp] = useState(ops[0]);
    const [value, setValue] = useState('5');
    const bounds = ruleValueBounds(emotion);
    const [key, setKey] = useState(expressions[0] ?? '');
    const [stance, setStance] = useState('');

    useEffect(() => {
        if (expressions.length > 0 && !expressions.includes(key)) setKey(expressions[0]);
    }, [expressions, key]);

    const submit = () => {
        const numeric = Number(value);
        onAdd({
            emotion,
            op,
            value: Number.isFinite(numeric) ? numeric : 0,
            key,
            ...(stance ? { stance } : {}),
        });
    };

    return (
        <div className="avatar-expr-entry">
            <span className="avatar-binding-label">{t('expressionEditor.builderTitle')}</span>
            <div className="avatar-expr-addrow">
                <label className="avatar-import-field">
                    <span className="avatar-binding-label">{t('expressionEditor.builderEmotion')}</span>
                    <select
                        className="input-field w-full"
                        value={emotion}
                        onChange={(event) => setEmotion(event.target.value)}
                    >
                        {emotions.map((id) => (
                            <option key={id} value={id}>{id}</option>
                        ))}
                    </select>
                </label>
                <label className="avatar-import-field">
                    <span className="avatar-binding-label">{t('expressionEditor.builderOp')}</span>
                    <select
                        className="input-field w-full"
                        value={op}
                        onChange={(event) => setOp(event.target.value)}
                    >
                        {ops.map((id) => (
                            <option key={id} value={id}>{id}</option>
                        ))}
                    </select>
                </label>
                <label className="avatar-import-field">
                    <span className="avatar-binding-label">{t('expressionEditor.builderValue')}</span>
                    <input
                        type="number"
                        className="input-field w-full"
                        min={bounds.min}
                        max={bounds.max}
                        step={emotion === 'missing' ? 0.1 : 1}
                        value={value}
                        onChange={(event) => setValue(event.target.value)}
                    />
                    <span className="avatar-binding-hint">
                        {t('expressionEditor.boundsHint', bounds)}
                    </span>
                </label>
                <label className="avatar-import-field">
                    <span className="avatar-binding-label">{t('expressionEditor.builderKey')}</span>
                    <select
                        className="input-field w-full"
                        value={key}
                        onChange={(event) => setKey(event.target.value)}
                    >
                        {expressions.map((id) => (
                            <option key={id} value={id}>{id}</option>
                        ))}
                    </select>
                </label>
                {stances.length > 0 && (
                    <label className="avatar-import-field">
                        <span className="avatar-binding-label">{t('expressionEditor.builderStance')}</span>
                        <select
                            className="input-field w-full"
                            value={stance}
                            onChange={(event) => setStance(event.target.value)}
                        >
                            <option value="">{t('expressionEditor.builderNone')}</option>
                            {stances.map((id) => (
                                <option key={id} value={id}>{id}</option>
                            ))}
                        </select>
                    </label>
                )}
            </div>
            <div className="avatar-binding-actions-row">
                <button
                    type="button"
                    className="btn-secondary"
                    onClick={submit}
                    disabled={!key}
                >
                    {t('expressionEditor.builderAdd')}
                </button>
            </div>
        </div>
    );
}

/** Issue list with the engine/model code kept visible. */
function InvalidIssues({ issues }) {
    const { t } = useTranslation('avatar');
    return (
        <ul className="avatar-expr-issues">
            {issues.map((issue, index) => (
                <li key={`${issue.code}-${index}`}>
                    <span className="avatar-expr-issue-code">{issue.code}</span>
                    {' — '}
                    {t(`expressionEditor.issueCodes.${issue.code}`, { defaultValue: issue.message })}
                    {issue.path ? ` (${issue.path})` : ''}
                </li>
            ))}
        </ul>
    );
}
