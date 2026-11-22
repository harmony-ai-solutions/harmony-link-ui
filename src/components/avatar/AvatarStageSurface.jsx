import { useTranslation } from 'react-i18next';
import AvatarStageHost from './AvatarStageHost.jsx';
import StagePanel from './StagePanel.jsx';
import FullscreenStage from './FullscreenStage.jsx';

/**
 * The single stage surface for the chat canvas (avatar feature phase 3-2).
 *
 * Why this component exists: the mode contract's transition table says a
 * stage-mode → stage-mode change is `none` — the SAME stage instance survives
 * and only the layout/chrome changes (phase 3-1 §5: "Resizing is not a
 * remount"; side-by-side ↔ fullscreen must not re-create or re-seed).
 *
 * So the host lives in a stable child slot here, and only the surrounding
 * chrome/layout swaps:
 *
 *   - `side-by-side` ⇒ the surface is an in-flow flex sibling of the chat column
 *     with a draggable width; `StagePanel` renders the panel chrome.
 *   - `fullscreen`    ⇒ the same DOM node becomes `position: fixed; inset: 0`,
 *     the WebGL/canvas subtree untouched; `FullscreenStage` renders the
 *     chromeless HUD + transcript drawer.
 *
 * Entering/leaving the stage modes still creates/tears down the instance
 * (`create`/`teardown`), because this component is only mounted for stage modes.
 *
 * @param {Object} props
 * @param {string} props.entityId
 * @param {number} props.appearanceCount
 * @param {import('@soulbitsai/avatar-stage').StageMode} props.mode - `side-by-side` | `fullscreen`.
 * @param {number} props.panelWidth - side-by-side width in px (persisted by the parent).
 * @param {(width: number) => void} props.onPanelResize
 * @param {string} [props.title]
 * @param {Array<Object>} [props.messages]
 * @param {string} [props.ownEntityId]
 * @param {string|null} [props.posterUrl]
 * @param {() => void} [props.onExit]
 * @param {() => void} [props.onAddAppearance]
 */
const AvatarStageSurface = ({
    entityId,
    appearanceCount,
    mode,
    panelWidth,
    onPanelResize,
    title = '',
    messages = [],
    ownEntityId = '',
    posterUrl = null,
    onExit,
    onAddAppearance,
}) => {
    const isFullscreen = mode === 'fullscreen';
    const { t } = useTranslation();

    return (
        <div
            className={`avatar-stage-surface ${isFullscreen ? 'is-fullscreen' : 'is-panel'}`}
            style={isFullscreen ? undefined : { width: `${panelWidth}px` }}
            role="region"
            aria-label={t('avatar:panel.label')}
            data-avatar-mode={mode}
        >
            {isFullscreen ? (
                <FullscreenStage
                    entityId={entityId}
                    appearanceCount={appearanceCount}
                    title={title}
                    messages={messages}
                    ownEntityId={ownEntityId}
                    onExit={onExit}
                    onAddAppearance={onAddAppearance}
                />
            ) : (
                <StagePanel
                    entityId={entityId}
                    appearanceCount={appearanceCount}
                    panelWidth={panelWidth}
                    onResize={onPanelResize}
                    onAddAppearance={onAddAppearance}
                />
            )}

            {/* Stable slot: this child never changes identity across a
                side-by-side ↔ fullscreen switch, which is what keeps the one
                live stage instance alive (`none` in the transition table). */}
            <div className="avatar-stage-surface-stage">
                <AvatarStageHost
                    entityId={entityId}
                    mode={mode}
                    surface="chat"
                    posterUrl={posterUrl}
                    className="avatar-stage-surface-host"
                />
            </div>
        </div>
    );
};

export default AvatarStageSurface;
