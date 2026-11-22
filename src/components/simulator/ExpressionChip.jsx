import React from 'react';
import { useTranslation } from 'react-i18next';
import useAvatarStageStore from '../../store/avatarStageStore.js';
import { expressionChipView } from '../../store/avatarStageEvents.js';

/**
 * Read-only "what is on this entity's face right now" chip (phase 4-1).
 *
 * The engine owns expression selection: it picks a key per turn (and on idle
 * emotion changes) and broadcasts `AI_EXPRESSION_UPDATE`. There is no
 * client-side "set expression" surface — the simulator control that pretended
 * otherwise (`COGNITION_GENERATE_EXPRESSION`, no engine handler since `fdfc782`)
 * is gone. This chip renders the last payload the store received; with no
 * expression yet it renders nothing at all.
 *
 * Fed by `avatarStageStore`, never by a socket of its own: the desktop chat
 * store writes the feed for chat sessions, and the simulator writes it from its
 * own event history — one source, two ingress points.
 *
 * @param {Object} props
 * @param {string} props.entityId
 * @param {string} [props.className]
 */
const ExpressionChip = ({ entityId, className = '' }) => {
    const { t } = useTranslation();
    // Select the stored payload itself: a stable reference, so the chip only
    // re-renders when a new expression actually lands.
    const expression = useAvatarStageStore(
        (state) => (entityId ? state.currentExpressionByEntity[entityId] : undefined),
    );
    const chip = expressionChipView(expression);
    if (!chip) return null;

    const detail = [chip.emotionalState, chip.dominantEmotion]
        .filter((part) => typeof part === 'string' && part !== '')
        .join(' · ');
    const expressionSet = chip.set !== '' ? chip.set : t('avatar:expression.noSet');

    return (
        <div
            className={`inline-flex items-center gap-1.5 rounded-full border border-border-glass bg-background-surface/40 px-2.5 py-0.5 text-xs text-text-secondary ${className}`.trim()}
            title={t('avatar:expression.tooltip', { key: chip.key, set: expressionSet })}
            data-expression-key={chip.key}
            data-expression-set={chip.set}
        >
            <span className="w-1.5 h-1.5 rounded-full bg-accent-primary" aria-hidden="true" />
            <span className="font-medium text-text-primary">{chip.key}</span>
            {detail ? <span className="text-text-muted">{detail}</span> : null}
            <span className="sr-only">{t('avatar:expression.label')}</span>
        </div>
    );
};

export default ExpressionChip;
