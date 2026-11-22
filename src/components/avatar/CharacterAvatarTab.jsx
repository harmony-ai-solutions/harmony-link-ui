import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as avatarService from '../../services/avatar/avatarProfileService.js';
import { tryParse } from '@soulbitsai/avatar-profile-client';
import CharacterAppearancesPanel from './appearances/CharacterAppearancesPanel.jsx';
import ExpressionSetEditor from './expressions/ExpressionSetEditor.jsx';

/**
 * The character editor's Avatar tab: appearances + the tiered expression editor.
 *
 * This wrapper exists so BOTH panels read the SAME expression document. Saving
 * an expression-set edit re-reads the profile and hands the new document to the
 * appearance panel, whose key pickers must never offer a key the character just
 * removed. Bindings themselves are independent of the profile form's Save — they
 * are their own CRUD calls, which is why this tab is rendered outside the
 * editor's `<form>`.
 *
 * @param {Object} props
 * @param {string} props.profileId
 * @param {string} [props.profileName]
 * @param {Function} [props.onExtensionsChanged] - receives the profile's
 *   extensions string after every reload, so the editor's own Save cannot write
 *   a stale `character.expressions` back over the document this tab just saved.
 */
export default function CharacterAvatarTab({ profileId, profileName = '', onExtensionsChanged = null }) {
    const { t } = useTranslation('avatar');
    const [raw, setRaw] = useState(null);
    const [doc, setDoc] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    // The callback is held in a ref: callers pass an inline arrow, and making it
    // a dependency of `reload` would re-run the effect on every parent render.
    const extensionsCallbackRef = useRef(onExtensionsChanged);
    useEffect(() => {
        extensionsCallbackRef.current = onExtensionsChanged;
    }, [onExtensionsChanged]);

    const reload = useCallback(async () => {
        if (!profileId) return;
        setLoading(true);
        setError('');
        try {
            const source = await avatarService.loadExpressionSetSource(profileId);
            setRaw(source.raw ?? null);
            const parsed = tryParse(source.raw ?? null);
            setDoc(parsed.ok ? parsed.doc : null);
            extensionsCallbackRef.current?.(source.profile?.extensions ?? '');
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, [profileId]);

    useEffect(() => {
        reload();
    }, [reload]);

    if (!profileId) return null;

    return (
        <div className="space-y-4">
            {error && (
                <div className="avatar-banner avatar-banner-error" role="alert">
                    <div className="avatar-banner-body">
                        <p className="avatar-banner-text">{error}</p>
                    </div>
                </div>
            )}
            {loading && <p className="avatar-expr-placeholder">{t('library.loading')}</p>}

            <CharacterAppearancesPanel
                profileId={profileId}
                profileName={profileName}
                expressionDoc={doc}
            />

            <ExpressionSetEditor
                profileId={profileId}
                raw={raw}
                onSaved={reload}
            />
        </div>
    );
}
