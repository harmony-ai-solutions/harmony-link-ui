import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MicIcon, XIcon } from '../../constants/icons.jsx';
import Tooltip from '../ui/Tooltip.jsx';
import useAvatarStageStore from '../../store/avatarStageStore.js';
import { capabilityFlagsForStageMode } from '../../store/avatarStageUtils.js';
import {
    enterWindowFullscreen,
    exitWindowFullscreen,
    isWindowFullscreenSupported,
} from '../../utils/wailsWindow.js';
import ModePillDock from './ModePillDock.jsx';

/** How long the control strip stays visible after the last pointer activity. */
const CONTROLS_IDLE_MS = 2500;

/**
 * Chromeless fullscreen chrome — the desktop "call mode" (phase 3-2).
 *
 * This component draws ONLY the overlay chrome: the live stage is a stable
 * sibling in `AvatarStageSurface`, so entering fullscreen from side-by-side
 * keeps the SAME instance (`none` in the shared transition table) — nothing is
 * re-created or re-seeded, only the layout/chrome changes. The instance is
 * created when the surface mounts (stage-mode entry) and destroyed when it
 * unmounts (back to chat-only): exactly `create`/`teardown`.
 *
 * Rules (mode contract §1/§6):
 *
 *   - the stage is full-bleed; app chrome is gone;
 *   - the control strip is revealed by pointer movement and by keyboard focus,
 *     and fades out when idle;
 *   - the transcript is a slide-over DRAWER, toggleable from the strip and with
 *     `T`;
 *   - ESC returns to the previous mode (and exits OS fullscreen);
 *   - OS-level fullscreen is optional and only offered when the Wails runtime
 *     exposes the window API.
 *
 * @param {Object} props
 * @param {string} props.entityId
 * @param {number} props.appearanceCount
 * @param {string} [props.title]
 * @param {Array<Object>} [props.messages] - timeline snapshot for the transcript drawer.
 * @param {string} [props.ownEntityId] - the persona id, to label outbound lines.
 * @param {() => void} props.onExit - return to the previous mode (ESC).
 * @param {() => void} [props.onAddAppearance]
 */
const FullscreenStage = ({
    entityId,
    appearanceCount,
    title = '',
    messages = [],
    ownEntityId = '',
    onExit,
    onAddAppearance,
}) => {
    const { t } = useTranslation();
    const avatarsOff = useAvatarStageStore((s) => s.avatarsOff);

    const [controlsVisible, setControlsVisible] = useState(true);
    const [transcriptOpen, setTranscriptOpen] = useState(false);
    const [osFullscreen, setOsFullscreen] = useState(false);
    const idleTimer = useRef(null);

    const canGoOsFullscreen = isWindowFullscreenSupported();
    const flags = capabilityFlagsForStageMode('fullscreen');

    const revealControls = useCallback(() => {
        setControlsVisible(true);
        if (idleTimer.current) clearTimeout(idleTimer.current);
        idleTimer.current = setTimeout(() => setControlsVisible(false), CONTROLS_IDLE_MS);
    }, []);

    // Start the idle countdown; the strip is visible on entry.
    useEffect(() => {
        revealControls();
        return () => {
            if (idleTimer.current) clearTimeout(idleTimer.current);
        };
    }, [revealControls]);

    // Leaving fullscreen must never leave the OS window fullscreen.
    useEffect(() => () => {
        if (osFullscreen) void exitWindowFullscreen();
    }, [osFullscreen]);

    /**
     * Keyboard: ESC exits the mode; `T` toggles the transcript. Typing into a
     * field wins — the composer may be open under the overlay in a later phase,
     * and swallowing its keystrokes would be worse than a missed shortcut.
     */
    useEffect(() => {
        const handleKeyDown = (event) => {
            const target = event.target;
            const tag = target?.tagName?.toLowerCase?.() ?? '';
            const typing = tag === 'input' || tag === 'textarea' || target?.isContentEditable;
            if (event.key === 'Escape' && !event.defaultPrevented) {
                event.preventDefault();
                onExit?.();
                return;
            }
            if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
            if (event.key === 't' || event.key === 'T') {
                event.preventDefault();
                setTranscriptOpen((open) => !open);
                revealControls();
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [onExit, revealControls]);

    const toggleOsFullscreen = useCallback(async () => {
        if (osFullscreen) {
            await exitWindowFullscreen();
            setOsFullscreen(false);
            return;
        }
        const entered = await enterWindowFullscreen();
        setOsFullscreen(entered);
    }, [osFullscreen]);

    /** Newest last, capped so the drawer stays cheap on a long thread. */
    const transcript = useMemo(() => {
        const list = Array.isArray(messages) ? messages.slice(-80) : [];
        return list.map((message) => ({
            id: message?.id ?? `${message?.created_at ?? ''}-${message?.content ?? ''}`,
            outbound: !!ownEntityId && message?.sender_entity_id === ownEntityId,
            content: typeof message?.content === 'string' ? message.content : '',
            createdAt: message?.created_at ?? '',
        }));
    }, [messages, ownEntityId]);

    const handleExit = useCallback(() => {
        if (osFullscreen) {
            void exitWindowFullscreen();
            setOsFullscreen(false);
        }
        onExit?.();
    }, [onExit, osFullscreen]);

    return (
        <div
            className={`avatar-fullscreen-chrome${controlsVisible ? ' is-controls-visible' : ''}`}
            onPointerMove={revealControls}
            onPointerDown={revealControls}
            onFocusCapture={revealControls}
            data-avatars-off={avatarsOff ? 'true' : 'false'}
        >
            {/* Edge reveal zones: the strip appears when the pointer reaches the
                top band, even if the idle timer already hid it. */}
            <div className="avatar-fullscreen-reveal" aria-hidden="true" />

            <div className="avatar-fullscreen-hud">
                <div className="avatar-fullscreen-strip">
                    <div className="avatar-fullscreen-title">
                        {(osFullscreen ? '• ' : '') + (title || t('avatar:fullscreen.title'))}
                    </div>
                    <div className="avatar-fullscreen-actions">
                        <ModePillDock
                            entityId={entityId}
                            appearanceCount={appearanceCount}
                            surface="chat"
                            onAddAppearance={onAddAppearance}
                        />
                        {flags.map((flag) => (
                            <Tooltip key={flag.id} content={t(`avatar:capabilities.${flag.id}.tooltip`)}>
                                <span className="avatar-chrome-flag-wrap" tabIndex={0}>
                                    <button
                                        type="button"
                                        className="avatar-chrome-btn avatar-chrome-btn-reserved"
                                        disabled
                                        aria-label={t(`avatar:capabilities.${flag.id}.label`)}
                                        aria-disabled="true"
                                    >
                                        {flag.id === 'camera' ? (
                                            <svg className="w-4 h-4" fill="none" stroke="currentColor"
                                                strokeWidth={1.8} viewBox="0 0 24 24" aria-hidden="true">
                                                <path strokeLinecap="round" strokeLinejoin="round"
                                                    d="M3 8.5A2.5 2.5 0 015.5 6h7A2.5 2.5 0 0115 8.5v7A2.5 2.5 0 0112.5 18h-7A2.5 2.5 0 013 15.5v-7z" />
                                                <path strokeLinecap="round" strokeLinejoin="round"
                                                    d="M15 10.5l5-2v7l-5-2" />
                                            </svg>
                                        ) : (
                                            <MicIcon className="w-4 h-4" />
                                        )}
                                        <span className="avatar-chrome-flag-mark" aria-hidden="true">⚑</span>
                                    </button>
                                </span>
                            </Tooltip>
                        ))}
                        <Tooltip content={t(transcriptOpen ? 'avatar:fullscreen.hideTranscript' : 'avatar:fullscreen.showTranscript')}>
                            <button
                                type="button"
                                className={`avatar-chrome-btn${transcriptOpen ? ' is-active' : ''}`}
                                aria-label={t('avatar:fullscreen.transcript')}
                                aria-expanded={transcriptOpen}
                                onClick={() => setTranscriptOpen((open) => !open)}
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8}
                                    viewBox="0 0 24 24" aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round"
                                        d="M4 6h16M4 10h16M4 14h10M4 18h7" />
                                </svg>
                            </button>
                        </Tooltip>
                        {canGoOsFullscreen && (
                            <Tooltip content={t(osFullscreen ? 'avatar:fullscreen.osExit' : 'avatar:fullscreen.osEnter')}>
                                <button
                                    type="button"
                                    className={`avatar-chrome-btn${osFullscreen ? ' is-active' : ''}`}
                                    aria-label={t('avatar:fullscreen.osToggle')}
                                    aria-pressed={osFullscreen}
                                    onClick={toggleOsFullscreen}
                                >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8}
                                        viewBox="0 0 24 24" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round"
                                            d="M4 9V5a1 1 0 011-1h4M20 9V5a1 1 0 00-1-1h-4M4 15v4a1 1 0 001 1h4M20 15v4a1 1 0 01-1 1h-4" />
                                    </svg>
                                </button>
                            </Tooltip>
                        )}
                        <Tooltip content={t('avatar:fullscreen.exit')}>
                            <button
                                type="button"
                                className="avatar-chrome-btn"
                                aria-label={t('avatar:fullscreen.exit')}
                                onClick={handleExit}
                            >
                                <XIcon className="w-4 h-4" />
                            </button>
                        </Tooltip>
                    </div>
                </div>

                {/* Mic dock — voice-first call mode. Capture itself is not part
                    of the view-mode phase, so this is an honest disabled
                    control rather than a button that silently does nothing. */}
                <div className="avatar-fullscreen-micdock">
                    <Tooltip content={t('avatar:chrome.micSoon')}>
                        <span className="avatar-chrome-flag-wrap" tabIndex={0}>
                            <button
                                type="button"
                                className="avatar-mic-dock"
                                disabled
                                aria-label={t('avatar:chrome.mic')}
                                aria-disabled="true"
                            >
                                <MicIcon className="w-6 h-6" />
                            </button>
                        </span>
                    </Tooltip>
                </div>
            </div>

            {/* Transcript drawer: a slide-over, not a mode. It can be open in
                any stage mode and never creates a second stage. */}
            <aside
                className={`avatar-transcript-drawer${transcriptOpen ? ' is-open' : ''}`}
                aria-hidden={!transcriptOpen}
                aria-label={t('avatar:fullscreen.transcript')}
            >
                <div className="avatar-transcript-header">
                    <span>{t('avatar:fullscreen.transcript')}</span>
                    <button
                        type="button"
                        className="avatar-chrome-btn"
                        aria-label={t('avatar:fullscreen.hideTranscript')}
                        onClick={() => setTranscriptOpen(false)}
                    >
                        <XIcon className="w-4 h-4" />
                    </button>
                </div>
                <div className="avatar-transcript-body">
                    {transcript.length === 0 ? (
                        <p className="avatar-transcript-empty">{t('avatar:fullscreen.transcriptEmpty')}</p>
                    ) : (
                        transcript.map((line) => (
                            <div
                                key={line.id}
                                className={`avatar-transcript-line${line.outbound ? ' is-outbound' : ''}`}
                            >
                                <span className="avatar-transcript-line-content">{line.content}</span>
                            </div>
                        ))
                    )}
                </div>
                <div className="avatar-transcript-hint">{t('avatar:fullscreen.transcriptHint')}</div>
            </aside>
        </div>
    );
};

export default FullscreenStage;
