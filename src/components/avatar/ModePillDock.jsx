import { useTranslation } from 'react-i18next';
import Tooltip from '../ui/Tooltip.jsx';
import useAvatarStageStore from '../../store/avatarStageStore.js';
import { resolveDockState, resolveEntityStageMode, STAGE_MODES } from '../../store/avatarStageUtils.js';

/**
 * Three-state mode pill (chat-only · side-by-side · fullscreen).
 *
 * Behaviour is the shared contract's (`resolveModeSwitcher`, phase 3-1 §7) —
 * this component only maps it onto glass-pill visuals:
 *
 *   - visible + enabled for an entity with ≥1 appearance and avatars on;
 *   - visible but DISABLED with zero appearances (it advertises the feature and
 *     pairs with the "+ Add appearance" affordance);
 *   - HIDDEN — not disabled — in FloatingChat, in chat-only-locked surfaces and
 *     under `avatarsOff`.
 *
 * The pill never keeps a parallel truth: the selected state is the resolved
 * mode, and clicking writes the per-entity preference so the resolution +
 * transition table drive the stage.
 *
 * @param {Object} props
 * @param {string} props.entityId
 * @param {number} props.appearanceCount
 * @param {string} [props.surface] - `chat` (default) | `floating-chat` | `chat-only-locked`.
 * @param {string} [props.className]
 * @param {() => void} [props.onAddAppearance] - paired affordance for the zero-appearance state.
 */
const ModePillDock = ({
    entityId,
    appearanceCount,
    surface = 'chat',
    className = '',
    onAddAppearance,
}) => {
    const { t } = useTranslation();
    const avatarsOff = useAvatarStageStore((s) => s.avatarsOff);
    const setMode = useAvatarStageStore((s) => s.setMode);
    // Subscribed selector (not the store action): the selected pill must update
    // the moment the preference changes.
    const currentMode = useAvatarStageStore(
        (s) => resolveEntityStageMode(s, entityId, appearanceCount),
    );

    const dock = resolveDockState({ appearanceCount, avatarsOff, context: surface });
    if (!dock.visible) return null;

    const needsAppearance = dock.reason === 'no-appearances';

    return (
        <div
            className={`avatar-mode-dock ${className}`.trim()}
            role="group"
            aria-label={t('avatar:modes.label')}
            data-avatar-dock-reason={dock.reason}
        >
            <div className="avatar-mode-pill">
                {STAGE_MODES.map((mode) => {
                    const selected = currentMode === mode;
                    return (
                        <Tooltip key={mode} content={t(`avatar:modes.${mode}.tooltip`)}>
                            <button
                                type="button"
                                className={`avatar-mode-pill-option${selected ? ' is-selected' : ''}`}
                                aria-pressed={selected}
                                disabled={!dock.enabled}
                                onClick={() => setMode(entityId, mode)}
                            >
                                {t(`avatar:modes.${mode}.label`)}
                            </button>
                        </Tooltip>
                    );
                })}
            </div>
            {needsAppearance && onAddAppearance && (
                <button
                    type="button"
                    className="avatar-mode-dock-add"
                    onClick={onAddAppearance}
                >
                    {t('avatar:empty.addAppearance')}
                </button>
            )}
        </div>
    );
};

export default ModePillDock;
