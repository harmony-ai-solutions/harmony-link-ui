import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useAvatarAssetImage from '../../../hooks/useAvatarAssetImage.js';
import { avatarThumbPath } from '../../../services/avatar/avatarProfileService.js';
import {
    filterLibraryItems,
    libraryItemPreviewAssetId,
    provenanceSourceOf,
} from '../../../utils/avatarLibraryUtils.js';
import { isWatermarkedItem } from '../../../utils/avatarRiveWatermark.js';
import { RobotIcon } from '../../../constants/icons.jsx';

/**
 * Filtered library picker for a new appearance binding.
 *
 * The library is global, so a character NEVER uploads here: the picker only
 * offers existing items (upload lives on the Avatar Library screen). Already
 * bound items are disabled rather than hidden, so the list does not jump around
 * while the user is scanning it.
 *
 * @param {Object} props
 * @param {Array<Object>} props.items
 * @param {string[]} [props.boundItemIds]
 * @param {Function} props.onSelect
 * @param {Function} props.onClose
 */
export default function AppearanceLibraryPicker({ items, boundItemIds = [], onSelect, onClose }) {
    const { t } = useTranslation('avatar');
    const [query, setQuery] = useState('');

    const filtered = useMemo(
        () => filterLibraryItems(items, { query }),
        [items, query],
    );
    const bound = useMemo(() => new Set(boundItemIds), [boundItemIds]);

    return (
        <div className="avatar-overlay" role="presentation" onClick={(event) => {
            if (event.target === event.currentTarget) onClose?.();
        }}>
            <div className="modal-content avatar-picker" role="dialog" aria-modal="true" aria-label={t('bindings.pickerTitle')}>
                <div className="avatar-picker-head">
                    <h3>{t('bindings.pickerTitle')}</h3>
                    <button
                        type="button"
                        className="avatar-detail-close"
                        onClick={onClose}
                        aria-label={t('bindings.cancel')}
                    >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <p className="avatar-bindings-hint">{t('bindings.pickerHint')}</p>

                <input
                    type="search"
                    className="input-field w-full"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t('library.search')}
                    aria-label={t('library.search')}
                />

                {items.length === 0 && (
                    <p className="avatar-expr-placeholder">{t('bindings.pickerEmpty')}</p>
                )}
                {items.length > 0 && filtered.length === 0 && (
                    <p className="avatar-expr-placeholder">{t('bindings.pickerNoMatches')}</p>
                )}

                {filtered.length > 0 && (
                    <div className="avatar-picker-list">
                        {filtered.map((item) => (
                            <PickerTile
                                key={item.id}
                                item={item}
                                disabled={bound.has(item.id)}
                                onSelect={onSelect}
                            />
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

/** One picker tile; its own component so the image hook is per item. */
function PickerTile({ item, disabled, onSelect }) {
    const { t } = useTranslation('avatar');
    const src = useAvatarAssetImage(avatarThumbPath(libraryItemPreviewAssetId(item)));
    const source = provenanceSourceOf(item);
    const watermarked = isWatermarkedItem(item);

    return (
        <button
            type="button"
            className="avatar-picker-item"
            disabled={disabled}
            onClick={() => onSelect?.(item)}
        >
            <span className="avatar-picker-art">
                {src ? <img src={src} alt="" loading="lazy" /> : <RobotIcon className="w-6 h-6" />}
                {watermarked && (
                    <span
                        className="avatar-picker-watermark"
                        title={t('watermark.badgeTooltip')}
                    >
                        {t('watermark.badge')}
                    </span>
                )}
            </span>
            <span className="avatar-picker-name" title={item.name}>{item.name}</span>
            <span className="avatar-picker-meta">
                {t(`library.variant.${item.variant}`, { defaultValue: item.variant })}
                {' · '}
                {t(`library.source.${source}`)}
            </span>
        </button>
    );
}
