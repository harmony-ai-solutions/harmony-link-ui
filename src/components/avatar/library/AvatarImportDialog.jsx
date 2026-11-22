import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useDropzone } from 'react-dropzone';
import { useTranslation } from 'react-i18next';
import useAvatarLibraryStore from '../../../store/avatarLibraryStore.js';
import {
    failureReasonCodes,
    isRejectReasonCode,
} from '../../../utils/avatarRejectCodes.js';
import { AVATAR_VARIANTS } from '../../../utils/avatarLibraryUtils.js';

/** Asset kinds the import endpoint accepts (field `kind_<part>`). */
const KIND_OPTIONS = ['', 'still', 'clip', 'poster', 'thumb', 'model', 'rive', 'manifest'];

/**
 * Avatar import dialog.
 *
 * Two modes, both routed through the engine's phase 1-3 surface:
 *
 *   - **Files** — create a library item, then multipart each file to
 *     `POST /api/avatar/library/:id/assets` (the engine validates each part and
 *     answers 422 with a typed code on the first reject);
 *   - **.sba bundle** — `POST /api/avatar/library/install-bundle`, idempotent by
 *     content hash and never auto-binding.
 *
 * A rejected file is NEVER dropped: the engine stores it with `usable:false`
 * and the same typed code, which is why the failure banner says so explicitly
 * and offers to open the created item.
 *
 * @param {Object} props
 * @param {Function} props.onClose
 * @param {Function} [props.onOpenItem] - open the created item's detail
 * @param {Function} [props.onImported] - called after a successful import
 */
export default function AvatarImportDialog({ onClose, onOpenItem, onImported }) {
    const { t } = useTranslation('avatar');
    const importState = useAvatarLibraryStore((state) => state.importState);
    const importFiles = useAvatarLibraryStore((state) => state.importFiles);
    const installBundle = useAvatarLibraryStore((state) => state.installBundle);
    const clearImportState = useAvatarLibraryStore((state) => state.clearImportState);

    const [mode, setMode] = useState('files');
    const [name, setName] = useState('');
    const [variant, setVariant] = useState('sheet');
    const [author, setAuthor] = useState('');
    const [licence, setLicence] = useState('');
    const [rightsUrl, setRightsUrl] = useState('');
    const [files, setFiles] = useState([]);
    const [bundle, setBundle] = useState(null);
    const [localError, setLocalError] = useState('');

    const bundleInputRef = useRef(null);

    const busy = importState.status === 'running';

    const onDrop = useCallback((accepted) => {
        setLocalError('');
        setFiles((current) => [
            ...current,
            ...accepted.map((file) => ({ file, kind: '' })),
        ]);
    }, []);

    const { getRootProps, getInputProps, isDragActive } = useDropzone({
        onDrop,
        multiple: true,
        disabled: busy,
        noKeyboard: true,
    });

    const failure = importState.status === 'failed' ? importState.failure : null;
    const codes = useMemo(() => failureReasonCodes(failure), [failure]);

    const handleSubmit = async () => {
        setLocalError('');
        if (mode === 'files') {
            if (name.trim() === '') {
                setLocalError(t('import.needName'));
                return;
            }
            if (files.length === 0) {
                setLocalError(t('import.needFiles'));
                return;
            }
            const outcome = await importFiles({
                name,
                variant,
                author,
                licence,
                rightsUrl,
                files,
            });
            if (outcome.ok) onImported?.(outcome.item);
            return;
        }

        if (!bundle) {
            setLocalError(t('import.needBundle'));
            return;
        }
        const outcome = await installBundle(bundle, { source: 'import' });
        if (outcome.ok) onImported?.(outcome.result?.item ?? null);
    };

    const renderFailure = () => {
        if (!failure && !importState.error) return null;
        if (importState.error) {
            return (
                <div className="avatar-banner avatar-banner-error" role="alert">
                    <div className="avatar-banner-body">
                        <p className="avatar-banner-title">{t('import.failedGeneric')}</p>
                        <p className="avatar-banner-text">{importState.error}</p>
                    </div>
                </div>
            );
        }

        return (
            <div className="avatar-banner avatar-banner-error" role="alert">
                <div className="avatar-banner-body">
                    <p className="avatar-banner-title">
                        {failure.typed ? t('import.failedTitle') : t('import.failedGeneric')}
                    </p>
                    {failure.reason && <p className="avatar-banner-text">{failure.reason}</p>}

                    {codes.length > 0 && (
                        <>
                            <p className="avatar-banner-text">{t('import.codes')}</p>
                            <ul className="avatar-banner-codes">
                                {codes.map((code) => (
                                    <li key={code}>
                                        <span className="avatar-code" title={code}>{code}</span>
                                        {isRejectReasonCode(code) && (
                                            <span className="avatar-banner-text">
                                                {t(`reject.codes.${code}`)}
                                            </span>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}

                    {failure.results.length > 0 && (
                        <>
                            <p className="avatar-banner-text">{t('import.filesHeader')}</p>
                            <ul className="avatar-banner-files">
                                {failure.results.map((result, index) => (
                                    <li key={`${result.filename}-${index}`} className="avatar-banner-file">
                                        <span>{result.filename || `#${index + 1}`}</span>
                                        {result.reasons.map((code) => (
                                            <span key={code} className="avatar-code">{code}</span>
                                        ))}
                                        {result.usable && (
                                            <span className="avatar-code">{t('library.detail.usable')}</span>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}

                    {failure.fileKept && <p className="avatar-banner-text">{t('import.keptFile')}</p>}
                    {importState.itemId && <p className="avatar-banner-text">{t('import.itemCreated')}</p>}
                </div>
            </div>
        );
    };

    const renderSuccess = () => {
        if (importState.status !== 'done') return null;
        const alreadyInstalled = importState.result?.alreadyInstalled === true;
        return (
            <div className="avatar-banner avatar-banner-ok" role="status">
                <div className="avatar-banner-body">
                    <p className="avatar-banner-title">
                        {importState.kind === 'bundle'
                            ? (alreadyInstalled ? t('import.alreadyInstalled') : t('import.bundleDone'))
                            : t('import.done', { name })}
                    </p>
                </div>
            </div>
        );
    };

    return (
        <div className="avatar-overlay" role="presentation" onClick={(event) => {
            if (event.target === event.currentTarget && !busy) onClose?.();
        }}>
            <div className="modal-content avatar-import" role="dialog" aria-modal="true" aria-label={t('import.title')}>
                <div className="avatar-import-head">
                    <h3>{t('import.title')}</h3>
                    <button
                        type="button"
                        className="avatar-detail-close"
                        onClick={onClose}
                        disabled={busy}
                        aria-label={t('import.close')}
                    >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <div className="avatar-import-body">
                    <div className="avatar-import-tabs" role="tablist">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={mode === 'files'}
                            className={`avatar-import-tab${mode === 'files' ? ' avatar-import-tab-active' : ''}`}
                            onClick={() => { setMode('files'); clearImportState(); }}
                            disabled={busy}
                        >
                            {t('import.tabFiles')}
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={mode === 'bundle'}
                            className={`avatar-import-tab${mode === 'bundle' ? ' avatar-import-tab-active' : ''}`}
                            onClick={() => { setMode('bundle'); clearImportState(); }}
                            disabled={busy}
                        >
                            {t('import.tabBundle')}
                        </button>
                    </div>

                    {mode === 'files' ? (
                        <>
                            <div className="avatar-import-grid">
                                <label className="avatar-import-field">
                                    <span className="avatar-import-label">{t('import.name')}</span>
                                    <input
                                        type="text"
                                        className="input-field w-full"
                                        value={name}
                                        onChange={(event) => setName(event.target.value)}
                                        placeholder={t('import.namePlaceholder')}
                                        disabled={busy}
                                    />
                                </label>
                                <label className="avatar-import-field">
                                    <span className="avatar-import-label">{t('import.variant')}</span>
                                    <select
                                        className="input-field w-full"
                                        value={variant}
                                        onChange={(event) => setVariant(event.target.value)}
                                        disabled={busy}
                                    >
                                        {AVATAR_VARIANTS.map((id) => (
                                            <option key={id} value={id}>{t(`library.variant.${id}`)}</option>
                                        ))}
                                    </select>
                                </label>
                            </div>

                            <div className="avatar-import-grid">
                                <label className="avatar-import-field">
                                    <span className="avatar-import-label">{t('import.author')}</span>
                                    <input
                                        type="text"
                                        className="input-field w-full"
                                        value={author}
                                        onChange={(event) => setAuthor(event.target.value)}
                                        disabled={busy}
                                    />
                                </label>
                                <label className="avatar-import-field">
                                    <span className="avatar-import-label">{t('import.licence')}</span>
                                    <input
                                        type="text"
                                        className="input-field w-full"
                                        value={licence}
                                        onChange={(event) => setLicence(event.target.value)}
                                        disabled={busy}
                                    />
                                </label>
                                <label className="avatar-import-field">
                                    <span className="avatar-import-label">{t('import.rightsUrl')}</span>
                                    <input
                                        type="url"
                                        className="input-field w-full"
                                        value={rightsUrl}
                                        onChange={(event) => setRightsUrl(event.target.value)}
                                        disabled={busy}
                                    />
                                </label>
                            </div>

                            <div
                                {...getRootProps({ className: `avatar-import-dropzone${isDragActive ? ' avatar-import-dropzone-active' : ''}` })}
                            >
                                <input {...getInputProps()} />
                                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                                </svg>
                                <span>{t('import.addFiles')}</span>
                                <span className="avatar-import-hint">{t('import.filesHint')}</span>
                            </div>

                            {files.length > 0 && (
                                <ul className="avatar-import-files">
                                    {files.map((entry, index) => (
                                        <li key={`${entry.file.name}-${index}`} className="avatar-import-file">
                                            <span className="avatar-import-file-name" title={entry.file.name}>
                                                {entry.file.name}
                                            </span>
                                            <select
                                                className="input-field"
                                                value={entry.kind}
                                                onChange={(event) => {
                                                    const kind = event.target.value;
                                                    setFiles((current) => current.map((item, itemIndex) => (
                                                        itemIndex === index ? { ...item, kind } : item
                                                    )));
                                                }}
                                                aria-label={t('import.kind')}
                                                disabled={busy}
                                            >
                                                {KIND_OPTIONS.map((id) => (
                                                    <option key={id || 'auto'} value={id}>
                                                        {id ? t(`import.kindOptions.${id}`) : t('import.kindAuto')}
                                                    </option>
                                                ))}
                                            </select>
                                            <button
                                                type="button"
                                                className="avatar-import-remove"
                                                onClick={() => setFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                                                disabled={busy}
                                                aria-label={t('import.removeFile', { name: entry.file.name })}
                                            >
                                                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                                </svg>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </>
                    ) : (
                        <>
                            <button
                                type="button"
                                className="avatar-import-dropzone"
                                onClick={() => bundleInputRef.current?.click()}
                                disabled={busy}
                            >
                                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
                                </svg>
                                <span>{bundle ? bundle.name : t('import.bundleFile')}</span>
                                <span className="avatar-import-hint">{t('import.bundleHint')}</span>
                            </button>
                            <input
                                ref={bundleInputRef}
                                type="file"
                                accept=".sba,application/zip"
                                className="hidden"
                                onChange={(event) => setBundle(event.target.files?.[0] ?? null)}
                            />
                        </>
                    )}

                    {localError && (
                        <div className="avatar-banner avatar-banner-error" role="alert">
                            <div className="avatar-banner-body">
                                <p className="avatar-banner-text">{localError}</p>
                            </div>
                        </div>
                    )}

                    {renderFailure()}
                    {renderSuccess()}
                </div>

                <div className="avatar-import-actions">
                    {failure?.typed && importState.itemId && onOpenItem && (
                        <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => onOpenItem(importState.itemId)}
                        >
                            {t('import.openItem')}
                        </button>
                    )}
                    <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
                        {t('import.cancel')}
                    </button>
                    <button
                        type="button"
                        className="btn-primary"
                        onClick={handleSubmit}
                        disabled={busy || importState.status === 'done'}
                    >
                        {busy ? t('import.submitting') : t('import.submit')}
                    </button>
                </div>
            </div>
        </div>
    );
}
