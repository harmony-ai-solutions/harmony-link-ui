import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useAvatarLibraryStore from '../../../store/avatarLibraryStore.js';
import PageHeader from '../../ui/PageHeader.jsx';
import EmptyState from '../../ui/EmptyState.jsx';
import ConfirmDialog from '../../modals/ConfirmDialog.jsx';
import AvatarLibraryCard from './AvatarLibraryCard.jsx';
import AvatarImportDialog from './AvatarImportDialog.jsx';
import AvatarLibraryDetail from './AvatarLibraryDetail.jsx';
import { PROVENANCE_SOURCES, AVATAR_VARIANTS, filterLibraryItems } from '../../../utils/avatarLibraryUtils.js';
import { MagnifierIcon, RobotIcon } from '../../../constants/icons.jsx';
import { toast } from '../../../store/toastStore.js';

/**
 * Avatar Library — the GLOBAL management surface (avatar feature phase 4-2).
 *
 * Every avatar lives here once; a character's appearances are a filtered view
 * over these rows (decision #1), which is why this screen owns importing and
 * deleting while the character editor only binds existing items.
 *
 * Simple-mode destination (`minMode: simple`): importing an avatar is not a
 * power feature.
 */
export default function AvatarLibraryView() {
    const { t } = useTranslation('avatar');
    const items = useAvatarLibraryStore((state) => state.items);
    const isLoading = useAvatarLibraryStore((state) => state.isLoading);
    const error = useAvatarLibraryStore((state) => state.error);
    const loadLibrary = useAvatarLibraryStore((state) => state.loadLibrary);
    const deleteItem = useAvatarLibraryStore((state) => state.deleteItem);
    const clearImportState = useAvatarLibraryStore((state) => state.clearImportState);

    const [query, setQuery] = useState('');
    const [variant, setVariant] = useState('all');
    const [source, setSource] = useState('all');
    const [showImport, setShowImport] = useState(false);
    const [detailId, setDetailId] = useState(null);
    const [deleteTarget, setDeleteTarget] = useState(null);
    const [deleting, setDeleting] = useState(false);

    useEffect(() => {
        loadLibrary();
    }, [loadLibrary]);

    const filtered = useMemo(
        () => filterLibraryItems(items, { query, variant, source }),
        [items, query, variant, source],
    );

    const detailItem = useMemo(
        () => items.find((item) => item.id === detailId) ?? null,
        [items, detailId],
    );

    const variantCounts = useMemo(() => {
        const counts = {};
        for (const item of items) {
            counts[item.variant] = (counts[item.variant] ?? 0) + 1;
        }
        return counts;
    }, [items]);

    const handleConfirmDelete = async () => {
        if (!deleteTarget || deleting) return;
        setDeleting(true);
        const outcome = await deleteItem(deleteTarget.id);
        setDeleting(false);
        if (outcome.ok) {
            toast.success(t('library.deleted'));
            setDeleteTarget(null);
            if (detailId === deleteTarget.id) setDetailId(null);
        } else {
            toast.error(t('library.deleteFailed', { message: outcome.error }));
        }
    };

    const openImport = () => {
        clearImportState();
        setShowImport(true);
    };

    return (
        <div className="avatar-mgmt-page">
            <PageHeader
                sticky
                icon={RobotIcon}
                title={t('library.title')}
                subtitle={t('library.subtitle')}
                actions={(
                    <>
                        <button
                            type="button"
                            className="btn-secondary px-4 py-2 text-sm font-semibold"
                            onClick={() => loadLibrary()}
                            disabled={isLoading}
                        >
                            {t('library.refresh')}
                        </button>
                        <button
                            type="button"
                            className="btn-primary px-4 py-2 text-sm font-semibold"
                            onClick={openImport}
                        >
                            {t('library.import')}
                        </button>
                    </>
                )}
            />

            <div className="avatar-mgmt-scroll">
                <div className="avatar-mgmt-pane">
                    <div className="avatar-mgmt-toolbar">
                        <div className="avatar-mgmt-search relative">
                            <MagnifierIcon className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
                            <input
                                type="search"
                                className="input-field w-full pl-9"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                placeholder={t('library.search')}
                                aria-label={t('library.search')}
                            />
                        </div>
                        <span className="avatar-mgmt-toolbar-meta">
                            {t('library.count', { total: filtered.length })}
                        </span>
                    </div>

                    <div className="avatar-mgmt-chips" role="group" aria-label={t('library.variant')}>
                        <button
                            type="button"
                            className={`avatar-chip${variant === 'all' ? ' avatar-chip-active' : ''}`}
                            onClick={() => setVariant('all')}
                        >
                            {t('library.allVariants')}
                            <span className="avatar-chip-count">{items.length}</span>
                        </button>
                        {AVATAR_VARIANTS.map((id) => (
                            <button
                                key={id}
                                type="button"
                                className={`avatar-chip${variant === id ? ' avatar-chip-active' : ''}`}
                                onClick={() => setVariant(id)}
                            >
                                {t(`library.variant.${id}`)}
                                <span className="avatar-chip-count">{variantCounts[id] ?? 0}</span>
                            </button>
                        ))}
                    </div>

                    <div className="avatar-mgmt-chips" role="group" aria-label={t('library.source')}>
                        <button
                            type="button"
                            className={`avatar-chip${source === 'all' ? ' avatar-chip-active' : ''}`}
                            onClick={() => setSource('all')}
                        >
                            {t('library.allSources')}
                        </button>
                        {PROVENANCE_SOURCES.map((id) => (
                            <button
                                key={id}
                                type="button"
                                className={`avatar-chip${source === id ? ' avatar-chip-active' : ''}`}
                                onClick={() => setSource(id)}
                            >
                                {t(`library.source.${id}`)}
                            </button>
                        ))}
                    </div>

                    {error && (
                        <div className="avatar-banner avatar-banner-error" role="alert">
                            <div className="avatar-banner-body">
                                <p className="avatar-banner-text">{t('library.error', { message: error })}</p>
                            </div>
                        </div>
                    )}

                    {isLoading && items.length === 0 && (
                        <p className="avatar-expr-placeholder">{t('library.loading')}</p>
                    )}

                    {!isLoading && !error && items.length === 0 && (
                        <EmptyState
                            icon={RobotIcon}
                            title={t('library.emptyTitle')}
                            description={t('library.emptyDescription')}
                            actionLabel={t('library.import')}
                            onAction={openImport}
                        />
                    )}

                    {!isLoading && items.length > 0 && filtered.length === 0 && (
                        <p className="avatar-expr-placeholder">{t('library.noMatches')}</p>
                    )}

                    {filtered.length > 0 && (
                        <div className="avatar-lib-grid">
                            {filtered.map((item) => (
                                <AvatarLibraryCard
                                    key={item.id}
                                    item={item}
                                    onOpen={setDetailId}
                                    onDelete={setDeleteTarget}
                                />
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {showImport && (
                <AvatarImportDialog
                    onClose={() => setShowImport(false)}
                    onOpenItem={(itemId) => {
                        setShowImport(false);
                        setDetailId(itemId);
                    }}
                    onImported={() => {
                        setShowImport(false);
                        clearImportState();
                    }}
                />
            )}

            {detailItem && (
                <AvatarLibraryDetail
                    item={detailItem}
                    onClose={() => setDetailId(null)}
                />
            )}

            <ConfirmDialog
                isOpen={deleteTarget !== null}
                title={t('library.deleteTitle')}
                message={t('library.deleteMessage', { name: deleteTarget?.name ?? '' })}
                confirmText={deleting ? t('library.deleting') : t('library.delete')}
                cancelText={t('import.cancel')}
                onConfirm={handleConfirmDelete}
                onCancel={() => setDeleteTarget(null)}
            />
        </div>
    );
}
