import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useAvatarLibraryStore from '../../../store/avatarLibraryStore.js';
import { downloadLibraryItemBundle } from '../../../services/avatar/avatarProfileService.js';
import {
    assetStateBadge,
    manifestAssetCounts,
    provenanceRightsLine,
    provenanceRightsUrl,
    provenanceSourceOf,
} from '../../../utils/avatarLibraryUtils.js';
import { rejectReasonKey } from '../../../utils/avatarRejectCodes.js';
import {
    assetIsWatermarked,
    isWatermarkedItem,
    watermarkMarkersOf,
} from '../../../utils/avatarRiveWatermark.js';
import RiveManifestEditor from './RiveManifestEditor.jsx';

/**
 * Library item detail: the resolved variant manifest the stage will actually
 * read, each asset with its usability flags, plus the authored provenance and
 * a `.sba` export.
 *
 * @param {Object} props
 * @param {Object} props.item - the library DTO from the list
 * @param {Function} props.onClose
 */
export default function AvatarLibraryDetail({ item, onClose }) {
    const { t } = useTranslation('avatar');
    const loadManifest = useAvatarLibraryStore((state) => state.loadManifest);
    const manifest = useAvatarLibraryStore((state) => state.manifestById[item.id] ?? null);
    const loadingId = useAvatarLibraryStore((state) => state.manifestLoadingId);
    const [error, setError] = useState('');
    const [exporting, setExporting] = useState(false);
    const [exportError, setExportError] = useState('');

    useEffect(() => {
        let active = true;
        setError('');
        loadManifest(item.id).then((outcome) => {
            if (active && !outcome.ok) setError(outcome.error || t('library.detail.loadFailed', { message: '' }));
        });
        return () => {
            active = false;
        };
    }, [item.id, loadManifest, t]);

    const counts = useMemo(() => manifestAssetCounts(manifest), [manifest]);
    const rights = provenanceRightsLine(item);
    const rightsUrl = provenanceRightsUrl(item);
    const source = provenanceSourceOf(item);
    const watermarked = isWatermarkedItem(item) || isWatermarkedItem(manifest);
    const watermarkMarkers = useMemo(() => watermarkMarkersOf(manifest), [manifest]);
    const manifestJson = useMemo(() => {
        if (!manifest) return '';
        try {
            return JSON.stringify(manifest, null, 2);
        } catch {
            return '';
        }
    }, [manifest]);

    const handleExport = async () => {
        if (exporting) return;
        setExporting(true);
        setExportError('');
        try {
            await downloadLibraryItemBundle(item.id, item.name);
        } catch (err) {
            setExportError(t('library.detail.exportFailed', { message: err.message }));
        } finally {
            setExporting(false);
        }
    };

    const loading = loadingId === item.id && !manifest;

    return (
        <div className="avatar-overlay" role="presentation" onClick={(event) => {
            if (event.target === event.currentTarget) onClose?.();
        }}>
            <div className="modal-content avatar-detail" role="dialog" aria-modal="true" aria-label={t('library.detail.title')}>
                <div className="avatar-detail-head">
                    <div className="avatar-detail-title">
                        <h3>{item.name}</h3>
                        <p>
                            {t(`library.variant.${item.variant}`, { defaultValue: item.variant })}
                            {' · '}
                            {t(`library.source.${source}`)}
                            {' · '}
                            {t('library.count', { total: counts.total })}
                        </p>
                    </div>
                    <button
                        type="button"
                        className="avatar-detail-close"
                        onClick={onClose}
                        aria-label={t('library.detail.close')}
                    >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <div className="avatar-detail-body">
                    <section className="avatar-detail-section">
                        <h4>{t('library.detail.provenance')}</h4>
                        <p className="avatar-lib-meta">{rights || '—'}</p>
                        {rightsUrl && (
                            <a
                                className="char-editor-inline-link"
                                href={rightsUrl}
                                target="_blank"
                                rel="noreferrer"
                            >
                                {rightsUrl}
                            </a>
                        )}
                        {watermarked && (
                            <div className="avatar-banner avatar-banner-warn" role="status">
                                <div className="avatar-banner-body">
                                    <p className="avatar-banner-title">{t('watermark.badge')}</p>
                                    <p className="avatar-banner-text">{t('watermark.detailBody')}</p>
                                    {watermarkMarkers.length > 0 && (
                                        <p className="avatar-banner-text">
                                            {t('import.watermark.markers', {
                                                markers: watermarkMarkers.join(', '),
                                            })}
                                        </p>
                                    )}
                                </div>
                            </div>
                        )}
                    </section>

                    <section className="avatar-detail-section">
                        <h4>{t('library.detail.assets')}</h4>
                        {loading && <p className="avatar-expr-placeholder">{t('library.detail.loading')}</p>}
                        {error && (
                            <div className="avatar-banner avatar-banner-error" role="alert">
                                <div className="avatar-banner-body">
                                    <p className="avatar-banner-text">{error}</p>
                                </div>
                            </div>
                        )}
                        {!loading && !error && counts.total === 0 && (
                            <p className="avatar-expr-placeholder">{t('library.detail.noAssets')}</p>
                        )}
                        {counts.total > 0 && (
                            <ul className="avatar-detail-assets">
                                {(manifest?.assets ?? []).map((asset) => {
                                    const badge = assetStateBadge(asset);
                                    const reasonKey = badge.code ? rejectReasonKey(badge.code) : null;
                                    return (
                                        <li key={asset.id} className="avatar-detail-asset">
                                            <span className="avatar-detail-asset-kind">{asset.kind}</span>
                                            <span className="avatar-detail-asset-meta">
                                                {asset.width ?? '?'}×{asset.height ?? '?'}
                                                {asset.durationMs ? ` · ${Math.round(asset.durationMs / 1000)}s` : ''}
                                            </span>
                                            <span className={`avatar-detail-state ${badge.tone === 'ok' ? 'avatar-detail-state-ok' : 'avatar-detail-state-warn'}`}>
                                                {badge.tone === 'ok' ? t('library.detail.usable') : t('library.detail.unusable')}
                                            </span>
                                            {badge.code && (
                                                <span className="avatar-code" title={reasonKey ? t(reasonKey) : badge.code}>
                                                    {badge.code}
                                                </span>
                                            )}
                                            {assetIsWatermarked(asset) && (
                                                <span
                                                    className="avatar-code"
                                                    title={t('watermark.badgeTooltip')}
                                                >
                                                    {t('watermark.badge')}
                                                </span>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </section>

                    <section className="avatar-detail-section">
                        <h4>{t('library.detail.manifest')}</h4>
                        <pre className="avatar-detail-code">{manifestJson || '—'}</pre>
                    </section>

                    {item.variant === 'rive' && (
                        <RiveManifestEditor item={item} resolved={manifest} />
                    )}

                    {exportError && (
                        <div className="avatar-banner avatar-banner-error" role="alert">
                            <div className="avatar-banner-body">
                                <p className="avatar-banner-text">{exportError}</p>
                            </div>
                        </div>
                    )}
                </div>

                <div className="avatar-detail-footer">
                    <button
                        type="button"
                        className="btn-secondary"
                        onClick={handleExport}
                        disabled={exporting}
                    >
                        {exporting ? t('library.detail.exporting') : t('library.detail.export')}
                    </button>
                    <button type="button" className="btn-primary" onClick={onClose}>
                        {t('library.detail.close')}
                    </button>
                </div>
            </div>
        </div>
    );
}
