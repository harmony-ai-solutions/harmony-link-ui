import React from 'react';
import { useTranslation } from 'react-i18next';
import useAvatarAssetImage from '../../../hooks/useAvatarAssetImage.js';
import { avatarThumbPath } from '../../../services/avatar/avatarProfileService.js';
import {
    libraryItemPreviewAssetId,
    provenanceRightsLine,
    provenanceSourceOf,
} from '../../../utils/avatarLibraryUtils.js';
import { isWatermarkedItem } from '../../../utils/avatarRiveWatermark.js';
import { RobotIcon } from '../../../constants/icons.jsx';

/**
 * One library tile. Thumb-first: the preview fills the card and carries the
 * variant + provenance badges, mirroring how a character card leads with its
 * art. Actions stay in the body so a mis-click on the art only opens details.
 *
 * @param {Object} props
 * @param {Object} props.item
 * @param {Function} props.onOpen
 * @param {Function} props.onDelete
 */
export default function AvatarLibraryCard({ item, onOpen, onDelete }) {
    const { t } = useTranslation('avatar');
    const previewId = libraryItemPreviewAssetId(item);
    const previewPath = avatarThumbPath(previewId);
    const src = useAvatarAssetImage(previewPath);
    const source = provenanceSourceOf(item);
    const rights = provenanceRightsLine(item);
    const watermarked = isWatermarkedItem(item);

    return (
        <article className="avatar-lib-card">
            <button
                type="button"
                className="avatar-lib-art"
                onClick={() => onOpen?.(item.id)}
                aria-label={t('library.details')}
            >
                {src ? (
                    <img src={src} alt="" loading="lazy" />
                ) : (
                    <span className="avatar-lib-placeholder" aria-hidden="true">
                        <RobotIcon className="w-8 h-8" />
                    </span>
                )}
                <span className="avatar-lib-badges">
                    <span className="avatar-lib-badge">{t(`library.variant.${item.variant}`, { defaultValue: item.variant })}</span>
                    <span className={`avatar-lib-badge${source === 'marketplace' ? ' avatar-lib-badge-marketplace' : ''}`}>
                        {t(`library.source.${source}`)}
                    </span>
                    {watermarked && (
                        <span
                            className="avatar-lib-badge avatar-lib-badge-watermark"
                            title={t('watermark.badgeTooltip')}
                        >
                            {t('watermark.badge')}
                        </span>
                    )}
                </span>
            </button>

            <div className="avatar-lib-card-body">
                <h3 className="avatar-lib-name" title={item.name}>{item.name}</h3>
                <p className="avatar-lib-meta" title={rights}>
                    {rights || t(`library.variant.${item.variant}`, { defaultValue: item.variant })}
                </p>
                <div className="avatar-lib-card-actions">
                    <button type="button" className="btn-secondary" onClick={() => onOpen?.(item.id)}>
                        {t('library.details')}
                    </button>
                    <button type="button" className="btn-danger" onClick={() => onDelete?.(item)}>
                        {t('library.delete')}
                    </button>
                </div>
            </div>
        </article>
    );
}
