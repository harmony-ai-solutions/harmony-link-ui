import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { MicIcon, XIcon } from '../../constants/icons.jsx';
import Tooltip from '../ui/Tooltip.jsx';
import useAvatarStageStore from '../../store/avatarStageStore.js';
import {
    capabilityFlagsForStageMode,
    clampPanelWidth,
    loadPanelWidth,
} from '../../store/avatarStageUtils.js';
import ModePillDock from './ModePillDock.jsx';

/**
 * Reserved-capability glyph (⚑ controls come from the shared registry; this is
 * only the drawing).
 *
 * @param {{id: string, className?: string}} props
 */
const CapabilityGlyph = ({ id, className = 'w-4 h-4' }) => {
    if (id === 'camera') {
        return (
            <svg className={className} fill="none" stroke="currentColor" strokeWidth={1.8}
                viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round"
                    d="M3 8.5A2.5 2.5 0 015.5 6h7A2.5 2.5 0 0115 8.5v7A2.5 2.5 0 0112.5 18h-7A2.5 2.5 0 013 15.5v-7z" />
                <path strokeLinecap="round" strokeLinejoin="round"
                    d="M15 10.5l5-2v7l-5-2" />
            </svg>
        );
    }
    return <MicIcon className={className} />;
};

/**
 * Disabled ⚑ control with a tooltip that states what it will do and where it
 * comes from (mode contract §6). The tooltip is attached to the WRAPPER, not the
 * button: a disabled button receives no pointer events.
 *
 * @param {{flag: import('@soulbitsai/avatar-stage').CapabilityFlagDefinition}} props
 */
const CapabilityFlagControl = ({ flag }) => {
    const { t } = useTranslation();
    return (
        <Tooltip content={t(`avatar:capabilities.${flag.id}.tooltip`)}>
            <span className="avatar-chrome-flag-wrap" tabIndex={0}>
                <button
                    type="button"
                    className="avatar-chrome-btn avatar-chrome-btn-reserved"
                    disabled
                    aria-label={t(`avatar:capabilities.${flag.id}.label`)}
                    aria-disabled="true"
                >
                    <CapabilityGlyph id={flag.id} />
                    <span className="avatar-chrome-flag-mark" aria-hidden="true">⚑</span>
                </button>
            </span>
        </Tooltip>
    );
};

/**
 * Side-by-side panel chrome (avatar feature phase 3-2, desktop).
 *
 * The panel's outer box and the live stage host are owned by
 * `AvatarStageSurface` (so a switch to fullscreen keeps the same stage
 * instance); this component draws the draggable width and the full chrome:
 *
 *   - mode pill dock (shared visibility rules);
 *   - reserved ⚑ controls for the mode (disabled + tooltip; camera is Phase 10);
 *   - mic placeholder (voice capture is not part of view modes);
 *   - expand-to-fullscreen and collapse-to-chat-only actions.
 *
 * The resize handle is a real separator: pointer drag AND arrow keys, with the
 * width persisted in localStorage on release/commit.
 *
 * @param {Object} props
 * @param {string} props.entityId
 * @param {number} props.appearanceCount
 * @param {number} props.panelWidth
 * @param {(width: number, options?: {commit?: boolean}) => void} props.onResize
 * @param {() => void} [props.onAddAppearance]
 */
const StagePanel = ({
    entityId,
    appearanceCount,
    panelWidth,
    onResize,
    onAddAppearance,
}) => {
    const { t } = useTranslation();
    const setMode = useAvatarStageStore((s) => s.setMode);
    const widthRef = useRef(panelWidth);
    widthRef.current = panelWidth;

    const flags = capabilityFlagsForStageMode('side-by-side');

    /**
     * Begin a drag on the separator. `pointermove`/`pointerup` live on the
     * window so the drag survives leaving the 8px handle; the width is written
     * to storage on release, not per frame.
     */
    const startResize = useCallback((event) => {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = widthRef.current;
        const handleMove = (moveEvent) => {
            // The panel sits on the RIGHT: dragging left widens it.
            onResize(clampPanelWidth(startWidth - (moveEvent.clientX - startX)));
        };
        const handleUp = () => {
            window.removeEventListener('pointermove', handleMove);
            window.removeEventListener('pointerup', handleUp);
            onResize(widthRef.current, { commit: true });
            document.body.classList.remove('avatar-resizing');
        };
        document.body.classList.add('avatar-resizing');
        window.addEventListener('pointermove', handleMove);
        window.addEventListener('pointerup', handleUp);
    }, [onResize]);

    /** Keyboard resize on the separator (Arrow keys, Home resets to default). */
    const handleKeyDown = useCallback((event) => {
        const STEP = 24;
        let next = widthRef.current;
        if (event.key === 'ArrowLeft') next += STEP;
        else if (event.key === 'ArrowRight') next -= STEP;
        else if (event.key === 'Home') next = loadPanelWidth(undefined);
        else return;
        event.preventDefault();
        onResize(clampPanelWidth(next), { commit: true });
    }, [onResize]);

    // A mouse drag must not keep the col-resize cursor after unmount.
    useEffect(() => () => document.body.classList.remove('avatar-resizing'), []);

    return (
        <div className="avatar-stage-panel-chrome-shell">
            <div
                className="avatar-stage-panel-resizer"
                role="separator"
                aria-orientation="vertical"
                aria-label={t('avatar:panel.resize')}
                aria-valuemin={320}
                aria-valuemax={760}
                aria-valuenow={panelWidth}
                tabIndex={0}
                onPointerDown={startResize}
                onKeyDown={handleKeyDown}
            />
            <div className="avatar-stage-panel-chrome">
                <ModePillDock
                    entityId={entityId}
                    appearanceCount={appearanceCount}
                    surface="chat"
                    onAddAppearance={onAddAppearance}
                />
                <div className="avatar-stage-panel-controls">
                    {flags.map((flag) => (
                        <CapabilityFlagControl key={flag.id} flag={flag} />
                    ))}
                    <Tooltip content={t('avatar:chrome.micSoon')}>
                        <span className="avatar-chrome-flag-wrap" tabIndex={0}>
                            <button
                                type="button"
                                className="avatar-chrome-btn"
                                disabled
                                aria-label={t('avatar:chrome.mic')}
                                aria-disabled="true"
                            >
                                <MicIcon className="w-4 h-4" />
                            </button>
                        </span>
                    </Tooltip>
                    <Tooltip content={t('avatar:chrome.fullscreen')}>
                        <button
                            type="button"
                            className="avatar-chrome-btn"
                            aria-label={t('avatar:chrome.fullscreen')}
                            onClick={() => setMode(entityId, 'fullscreen')}
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8}
                                viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round"
                                    d="M4 9V5a1 1 0 011-1h4M20 9V5a1 1 0 00-1-1h-4M4 15v4a1 1 0 001 1h4M20 15v4a1 1 0 01-1 1h-4" />
                            </svg>
                        </button>
                    </Tooltip>
                    <Tooltip content={t('avatar:chrome.collapse')}>
                        <button
                            type="button"
                            className="avatar-chrome-btn"
                            aria-label={t('avatar:chrome.collapse')}
                            onClick={() => setMode(entityId, 'chat-only')}
                        >
                            <XIcon className="w-4 h-4" />
                        </button>
                    </Tooltip>
                </div>
            </div>
        </div>
    );
};

export default StagePanel;
