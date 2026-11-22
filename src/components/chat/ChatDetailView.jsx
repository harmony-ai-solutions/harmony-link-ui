import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    ChevronRightIcon, ArrowDownIcon, SettingsGearIcon, RefreshIcon, TerminalIcon, WarningIcon,
} from '../../constants/icons.jsx';
import useChatStore from '../../store/chatStore.js';
import {
    messageDirection,
    isUnreadInbound,
    deriveParticipantKey,
    buildDayDividers,
    timelineWindow,
    slideWindowEnd,
    entityAlternateGreetings,
    entityScenario,
    isGreetingOpening,
    TIMELINE_RENDER_LIMIT,
    TIMELINE_PAGE,
} from '../../store/chatStoreUtils.js';
import { draftStorageKey } from '../../store/chatInputUtils.js';
import useChatPrefsStore from '../../store/chatPrefsStore.js';
import {
    toggle as togglePlayback,
    stop as stopPlayback,
    setRate as setPlaybackRate,
} from '../../services/chat/audioPlayer.js';
import {
    newestInboundAudioMessage,
    shouldAutoplayAudio,
} from '../../services/chat/playbackUtils.js';
import { getLastUserSendAt } from '../../services/chat/userActivity.js';
import { fetchMessageAudioObjectUrl } from '../../services/management/chatReadService.js';
import { isNearBottom, NEAR_BOTTOM_THRESHOLD_PX } from '../../services/chat/chatScrollUtils.js';
import { connectionStatusKey } from '../../services/chat/chatConnectionUtils.js';
import ChatBubble from './ChatBubble.jsx';
import ChatInput from './ChatInput.jsx';
import TypingIndicator from './TypingIndicator.jsx';
import NewMessagesDivider from './NewMessagesDivider.jsx';
import DayDivider from './DayDivider.jsx';
import GreetingAlternates from './GreetingAlternates.jsx';
import MessageSearch from './MessageSearch.jsx';
import ImageLightbox from './ImageLightbox.jsx';
import ChatPreferences from './ChatPreferences.jsx';
import ChatErrorModal from './ChatErrorModal.jsx';
import ImpersonationSelector from './ImpersonationSelector.jsx';
import ChatWireInspector from './ChatWireInspector.jsx';
import ConversationMenu from './ConversationMenu.jsx';
import Tooltip from '../ui/Tooltip.jsx';
import EmptyState from '../ui/EmptyState.jsx';
import Skeleton from '../ui/Skeleton.jsx';
import { MessageIcon } from '../../constants/icons.jsx';
import ConfirmDialog from '../modals/ConfirmDialog.jsx';
import InputDialog from '../modals/InputDialog.jsx';
import useUIModeStore, { isModeAllowed } from '../../store/uiModeStore.js';
import useAvatarStageStore from '../../store/avatarStageStore.js';
import { appearanceCountOf, loadPanelWidth, resolveEntityStageMode, savePanelWidth } from '../../store/avatarStageUtils.js';
import { AvatarStageProbe } from '../avatar/AvatarStageHost.jsx';
import AvatarStageSurface from '../avatar/AvatarStageSurface.jsx';
import ModePillDock from '../avatar/ModePillDock.jsx';
import AddAppearanceAffordance from '../avatar/AddAppearanceAffordance.jsx';
import { toast } from '../../store/toastStore.js';
import { translate } from '../../i18n/translate.js';

/**
 * Chat detail screen (F2): the scrolling message timeline, typing dots (F5),
 * the "new messages" divider (F6), the input box (F4) and the message action
 * flows (F9 / F13 / F14). Windowing keeps thousands of messages fast.
 *
 * Task 02-5 adds the thread-level action menu (`⋯` in the header), the
 * mark-read triggers (first page + window focus) and the disabled-AI banner
 * that replaces the composer.
 */
const ChatDetailView = ({ conversation, ownEntityId, personas, onBack, onOwnEntityChange, onNavigate }) => {
    const { t } = useTranslation();
    const messages = useChatStore((s) => s.messages);
    /**
     * The row this thread corresponds to, when the inbox has loaded it. Reading
     * the flag from the STORE (not from the `conversation` prop) is what makes
     * the disabled banner react the instant the menu toggles it — the prop was
     * captured when the thread was opened and never updates.
     */
    const inboxRow = useChatStore((s) => {
        const key = s.activeConversation?.participant_key
            || s.activeConversation?.participantKey
            || conversation.participantKey;
        if (!key) return null;
        return s.conversations.find((row) => row.participant_key === key)
            || s.archivedConversations.find((row) => row.participant_key === key)
            || null;
    });
    const chatEntities = useChatStore((s) => s.chatEntities);
    const loadingMessagesState = useChatStore((s) => s.loadingMessages);
    const markRead = useChatStore((s) => s.markRead);
    const setDisabled = useChatStore((s) => s.setDisabled);
    const hasMore = useChatStore((s) => s.hasMore);
    const loadingMessages = useChatStore((s) => s.loadingMessages);
    const loadingOlder = useChatStore((s) => s.loadingOlder);
    const connectionState = useChatStore((s) => s.connectionState);
    /** Owner-approved session-error surface: a failed ENTITY session shows
     *  Degraded + the warning bubble, never "Offline", and never the global
     *  health pill (see healthStore.SOCKET_DOWN_STATES). */
    const sessionErrors = useChatStore((s) => s.sessionErrors);
    const connectSocket = useChatStore((s) => s.connectSocket);
    const activeConversation = useChatStore((s) => s.activeConversation);
    const typingByEntity = useChatStore((s) => s.typingByEntity);
    const recordingByEntity = useChatStore((s) => s.recordingByEntity);
    const sendText = useChatStore((s) => s.sendText);
    const sendAudio = useChatStore((s) => s.sendAudio);
    const sendImage = useChatStore((s) => s.sendImage);
    const editMessage = useChatStore((s) => s.editMessage);
    const deleteMessage = useChatStore((s) => s.deleteMessage);
    const toggleReaction = useChatStore((s) => s.toggleReaction);
    const setMessagePinned = useChatStore((s) => s.setMessagePinned);
    const requestForward = useChatStore((s) => s.requestForward);
    const retranscribeMessage = useChatStore((s) => s.retranscribeMessage);
    const setReplyMode = useChatStore((s) => s.setReplyMode);
    const loadOlderMessages = useChatStore((s) => s.loadOlderMessages);
    const sendGreetingAlternate = useChatStore((s) => s.sendGreetingAlternate);
    /**
     * Search-jump plumbing (Task 02-9). `focusMessage` is set by the store when
     * a hit is chosen and consumed here exactly once; `loadUntilMessage` pages
     * backwards so an old hit is actually IN the timeline before we scroll.
     */
    const focusMessage = useChatStore((s) => s.focusMessage);
    const clearFocusMessage = useChatStore((s) => s.clearFocusMessage);
    const loadUntilMessage = useChatStore((s) => s.loadUntilMessage);
    const jumpToSearchHit = useChatStore((s) => s.jumpToSearchHit);

    const wireFrames = useChatStore((s) => s.wireFrames);
    const clearWireFrames = useChatStore((s) => s.clearWireFrames);

    // Developer-mode wire inspector (Phase 3, D7) — only available in Dev mode.
    const uiMode = useUIModeStore((s) => s.mode);
    const showWireInspector = isModeAllowed(uiMode, 'dev');

    const prefs = useChatPrefsStore();
    const [replyTo, setReplyTo] = useState(null);
    const [editing, setEditing] = useState(null);
    const [lightbox, setLightbox] = useState({ open: false, url: null, messageId: '' });
    const [showPrefs, setShowPrefs] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(null);
    const [showJump, setShowJump] = useState(false);
    const [showWire, setShowWire] = useState(false);
    const [showErrorModal, setShowErrorModal] = useState(false);
    const [menuPosition, setMenuPosition] = useState(null);
    /**
     * Id of the NEWEST rendered message (Task 02-7 step 4). `null` = follow the
     * live tail.
     *
     * The timeline mounts at most `TIMELINE_RENDER_LIMIT` bubbles instead of
     * every loaded one, which is Android's own cap and costs nothing:
     * virtualization was deliberately not added (see the task note), because a
     * bounded window plus the scroll anchor below removes the stutter a
     * 500-message thread produced without a new dependency.
     */
    const [renderEndId, setRenderEndId] = useState(null);
    /**
     * Id of the message a search jump landed on, or ''. Drives the flash
     * animation; cleared by a timeout so a second jump re-triggers it and the
     * highlight does not become permanent furniture.
     */
    const [flashedId, setFlashedId] = useState('');
    /**
     * Bumped at local midnight so "Today"/"Yesterday" labels re-evaluate even
     * when no message arrives. Without it a window left open overnight keeps
     * calling yesterday's messages "Today".
     */
    const [dayTick, setDayTick] = useState(0);

    const scrollRef = useRef(null);
    const bottomRef = useRef(null);
    /**
     * Whether the reader is following the live tail (phone parity).
     *
     * A REF, not state: it is read inside the scroll/auto-scroll effects, and
     * re-rendering on every scroll event would defeat the point. `true` at mount
     * so the initial page is treated as "watching" until the first real scroll.
     */
    const nearBottomRef = useRef(true);
    /**
     * Id of the message a search jump is landing on, or ''. While it is set the
     * auto-scroll is suspended: the jump deliberately places the reader at an
     * OLD message, and a page load that happens to land at the tail must not
     * undo it. Declared here because the initial-load effect consults it too.
     */
    const jumpTargetIdRef = useRef('');
    /**
     * Scroll anchor for pagination (Task 02-7 step 5).
     *
     * `before` is captured AFTER every commit; on the next commit the same
     * message is located again and `scrollTop` is shifted by however far its
     * top moved. That keeps the reader's place when older pages PREPEND (the
     * whole reason "load older" used to jump) and also when the render window
     * slides in either direction.
     */
    const anchorRef = useRef({ firstId: '', lastId: '', firstTop: null, lastTop: null, scrollTop: 0 });
    const restoringAnchorRef = useRef(false);

    const partnerId = conversation.entityId;

    const isTyping = !!typingByEntity[partnerId];
    const isRecording = !!recordingByEntity[partnerId];

    /**
     * The row the menu and the banner act on: the live inbox row when the
     * thread is in the list, otherwise a row-shaped object built from the open
     * conversation (a brand-new chat has no row until its first message).
     *
     * `entity_disabled` comes from `chatEntities` first: disabling is an ENTITY
     * flag, and the setter patches there, so the banner reacts even for a thread
     * that has no inbox row yet.
     */
    const threadRow = useMemo(() => {
        const entity = chatEntities.find((item) => item.id === partnerId);
        const participantIds = inboxRow?.participant_ids || conversation.participantIds || [];
        // A brand-new chat has no inbox row and no participant_key yet, but the
        // key is DETERMINISTIC (sorted participant set), so it can be derived —
        // that is what lets pin/archive/read work before the first message
        // creates the row.
        const participantKey = inboxRow?.participant_key
            || conversation.participantKey
            || deriveParticipantKey(participantIds, partnerId, 'private');
        return {
            participant_key: participantKey || '',
            entity_id: inboxRow?.entity_id || partnerId,
            interaction_id: inboxRow?.interaction_id || conversation.interactionId || '',
            participant_ids: participantIds,
            companion_display_name: inboxRow?.companion_display_name || conversation.title || '',
            pinned: !!inboxRow?.pinned,
            archived: !!inboxRow?.archived,
            muted: !!inboxRow?.muted,
            unread_count: Number(inboxRow?.unread_count) || 0,
            entity_disabled: entity ? !!entity.is_disabled : !!inboxRow?.entity_disabled,
        };
    }, [inboxRow, chatEntities, conversation, partnerId]);

    const aiDisabled = threadRow.entity_disabled;
    const threadName = conversation.title || threadRow.companion_display_name || partnerId;

    // ── Avatar stage (desktop view modes, phase 3-2) ─────────────────────
    // The probe fills the appearance count BEFORE a stage exists, so the dock
    // can be enabled/disabled without instantiating anything (chat-only is a
    // zero-rendering guarantee — a REST read is not rendering).
    const avatarSnapshot = useAvatarStageStore((s) => s.activeAppearanceByEntity[partnerId]);
    const avatarAvatarsOff = useAvatarStageStore((s) => s.avatarsOff);
    const avatarAppearanceCount = appearanceCountOf(avatarSnapshot);
    // Subscribed selector: resolveEntityStageMode reads `modeByEntity` and
    // `avatarsOff`, so selecting a mode re-renders this view. Calling the
    // store ACTION in render would not subscribe to its inputs.
    const avatarMode = useAvatarStageStore(
        (s) => resolveEntityStageMode(s, partnerId, avatarAppearanceCount),
    );
    const exitFullscreen = useAvatarStageStore((s) => s.exitFullscreen);
    /**
     * Side-by-side width. Owned here (not in the chrome) because the surface
     * element is the flex sibling of the chat column; persisted on commit
     * (pointer release / arrow key), never per frame.
     */
    const [avatarPanelWidth, setAvatarPanelWidth] = useState(() => loadPanelWidth());
    const handlePanelResize = useCallback((width, options) => {
        setAvatarPanelWidth(width);
        if (options?.commit) savePanelWidth(width);
    }, []);
    /**
     * Appearance management destination. Phase 4-2 builds the library/editor
     * UI; until then the character profile editor is the screen that owns
     * appearance bindings, so the affordance is never a dead end. It only
     * NAVIGATES — it never creates, imports or binds anything (contract §2).
     */
    const handleManageAppearances = () => onNavigate?.('characters');

    /**
     * The character's AUTHORED alternate greetings (Task 02-7 step 3).
     *
     * Read from `chatEntities`, which ChatView already loaded — the field rides on
     * the chat-entity option (`listChatEntities` lifts it from the nested
     * profile), so showing the control costs no extra request.
     */
    const alternateGreetings = useMemo(
        () => entityAlternateGreetings(chatEntities.find((item) => item.id === partnerId)),
        [chatEntities, partnerId]
    );

    /**
     * `entityId → entity` for the in-thread search results (Task 02-9).
     *
     * The result rows name their partner through this map and fall back to the
     * raw entity id, so a hit from an entity that is not in `chatEntities` (a
     * thread whose companion was deleted, say) still renders.
     */
    const entityById = useMemo(() => {
        const map = {};
        for (const entity of chatEntities || []) map[entity.id] = entity;
        return map;
    }, [chatEntities]);

    /**
     * The character's authored scenario (Task 02-8 step 3) — what the ✨ button
     * inserts. Read from the SAME already-loaded chat entity as the greetings, so
     * the composer costs no request.
     */
    const scenario = useMemo(
        () => entityScenario(chatEntities.find((item) => item.id === partnerId)),
        [chatEntities, partnerId]
    );

    /**
     * Per-thread draft key (Task 02-8 step 4).
     *
     * `interactionId` is the task's spec (`hl.chat.draft.<interactionId>`), with
     * the deterministic participant key and the entity id as fallbacks for a
     * brand-new thread that has no interaction yet — a draft must not be lost
     * merely because the thread has not produced a message.
     */
    const draftKey = useMemo(() => draftStorageKey({
        interactionId: threadRow.interaction_id,
        participantKey: threadRow.participant_key,
        entityId: threadRow.entity_id,
    }), [threadRow.interaction_id, threadRow.participant_key, threadRow.entity_id]);

    /**
     * True while the thread is still in its opening state: the character greeted
     * and the user has not spoken. Only then is "try another greeting" meaningful
     * — once a turn has happened the greeting is history, and offering to replace
     * it would be a lie.
     */
    const greetingOpening = useMemo(
        () => isGreetingOpening(messages, ownEntityId),
        [messages, ownEntityId]
    );
    const showGreetingAlternates = greetingOpening
        && alternateGreetings.length > 1
        && !aiDisabled;

    /**
     * Scroll to the newest message.
     *
     * The render window is RESET first: while it is slid back the newest messages
     * are not mounted, so scrolling would land on the last MOUNTED row instead of
     * the real tail. Clearing it re-follows the live tail, which is also what the
     * "jump to latest" button means.
     *
     * Every caller either IS the user asking to go to the bottom (the button,
     * the initial load) or has already checked `nearBottomRef` — this helper
     * itself no longer implies "always scroll".
     */
    const scrollToBottom = useCallback((behavior = 'smooth') => {
        setRenderEndId(null);
        bottomRef.current?.scrollIntoView({ behavior, block: 'end' });
        nearBottomRef.current = true;
        setShowJump(false);
    }, []);

    /**
     * Land on the tail ONCE per thread, when its first page arrives.
     *
     * The old effect keyed on `conversation.interactionId` ran at mount, before
     * the first page existed: it scrolled an empty timeline, so the initial load
     * did not actually end up at the bottom. Keying on the loading→loaded edge
     * (and on a message actually being present) makes the landing real. The ref
     * is per-thread so a re-render or an older-page load cannot re-fire it.
     */
    const initialScrollKeyRef = useRef('');
    useEffect(() => {
        const key = threadRow.participant_key || partnerId;
        if (!key || initialScrollKeyRef.current === key) return;
        // A thread with nothing loaded yet is still "new": arm the stickiness so
        // the first message sent into it follows the tail, even if the reader
        // had scrolled up in the PREVIOUS thread.
        if (loadingMessagesState || messages.length === 0) {
            nearBottomRef.current = true;
            setShowJump(false);
            return;
        }
        initialScrollKeyRef.current = key;
        // A search jump is deliberately placing the reader on an OLD message;
        // landing at the tail first is harmless (the jump runs after), but
        // skipping it keeps the frame from ever showing the wrong end.
        if (!jumpTargetIdRef.current) scrollToBottom('auto');
    }, [loadingMessagesState, messages.length, threadRow.participant_key, partnerId, scrollToBottom]);

    /**
     * Mark read ONCE the first page has landed — never on every scroll.
     *
     * The task calls for read receipts on open and on refocus, explicitly not on
     * scroll: a scroll-triggered write would fire a request per wheel event. This
     * effect keys on the loading→loaded EDGE (`loadingMessages` true→false) per
     * thread, so re-renders and older-page loads do not re-fire it.
     *
     * The store's own `openConversation` also marks read (fire-and-forget, so a
     * failure never blocks opening); this effect is what covers a thread opened
     * before the write path existed and a re-open that races the first page.
     */
    const markedThreadRef = useRef('');
    useEffect(() => {
        if (loadingMessagesState) return;
        const key = threadRow.participant_key || partnerId;
        if (!key || markedThreadRef.current === key) return;
        markedThreadRef.current = key;
        markRead(threadRow, { read: true });
    }, [loadingMessagesState, threadRow, partnerId, markRead]);

    /**
     * Mark read when the window regains focus while this thread is open.
     *
     * Returning to the app is exactly when messages arrived unread in the
     * background, so this is the second (and only other) trigger. `document`
     * `visibilitychange` is included for the same reason on platforms where a
     * minimised window fires that but not `focus`.
     *
     * Guarded on `unread_count > 0`: a refocus with nothing new must not send a
     * write (and a successful markRead zeroes the local count, so an immediate
     * second refocus is a no-op rather than a duplicate request).
     */
    const unreadCount = threadRow.unread_count;
    useEffect(() => {
        if (unreadCount <= 0) return undefined;
        const onFocus = () => {
            if (document.visibilityState === 'hidden') return;
            markRead(threadRow, { read: true });
        };
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onFocus);
        return () => {
            window.removeEventListener('focus', onFocus);
            document.removeEventListener('visibilitychange', onFocus);
        };
    }, [threadRow, unreadCount, markRead]);

    // ── Timeline window (Task 02-7 step 4) ───────────────────────────────

    /**
     * The slice of the loaded timeline that is actually mounted.
     *
     * `renderEndId === null` means "follow the tail", which is the normal state
     * for an open, live conversation. It is set to an id only when the user has
     * scrolled back past the window (see `handleScroll`), so browsing history
     * never unmounts the messages being read.
     */
    const renderWindow = useMemo(
        () => timelineWindow(messages, renderEndId, TIMELINE_RENDER_LIMIT),
        [messages, renderEndId]
    );
    const visibleMessages = useMemo(
        () => messages.slice(renderWindow.start, renderWindow.end),
        [messages, renderWindow.start, renderWindow.end]
    );
    /** Messages loaded but not mounted above the window. */
    const hiddenOlder = renderWindow.start;

    /**
     * One day-divider descriptor per VISIBLE message (index-aligned).
     *
     * Computing it over the visible slice — not the whole timeline — keeps the
     * first row of a slid window labelled even when its real predecessor is
     * mounted-out. `dayTick` is a dependency so a page left open across
     * midnight re-labels "Today" without waiting for a message.
     */
    const dayDividers = useMemo(
        () => buildDayDividers(visibleMessages, new Date()),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [visibleMessages, dayTick]
    );

    /**
     * Re-label at local midnight.
     *
     * A chat left open overnight would otherwise keep calling yesterday "Today"
     * until something else re-rendered the list. The timeout targets the NEXT
     * local midnight (+1s of slack) and reschedules itself, so it also survives
     * DST shifts correctly.
     */
    useEffect(() => {
        const now = new Date();
        const midnight = new Date(now);
        midnight.setHours(24, 0, 1, 0);
        const delay = Math.max(1000, midnight.getTime() - now.getTime());
        const timer = setTimeout(() => setDayTick((tick) => tick + 1), delay);
        return () => clearTimeout(timer);
    }, [dayTick]);

    /**
     * Scroll anchor (Task 02-7 step 5).
     *
     * Runs in `useLayoutEffect` — BEFORE the browser paints — so the correction
     * is never visible. Two things move the content under the reader:
     *
     *   1. an older page PREPENDS (scrollTop would stay put, so the whole list
     *      would appear to jump down by the height of the new page);
     *   2. the render window SLIDES (rows leave one edge and enter the other).
     *
     * Both are handled the same way: remember the first and last rendered
     * message with their `offsetTop`, then on the next commit find the same
     * message and apply the delta. Anchoring on TWO messages (not one) is what
     * makes it correct when the anchored message itself leaves the window — the
     * other end still resolves the shift.
     *
     * `restoringAnchorRef` guards the correction from re-entering this effect
     * through the scroll event it fires.
     */
    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const first = visibleMessages[0];
        const last = visibleMessages[visibleMessages.length - 1];

        /**
         * A message's offset INSIDE the scrolled content, in pixels.
         *
         * `offsetTop` is the obvious choice and the wrong one: it is measured
         * from the nearest POSITIONED ancestor, and `.chat-timeline` is not
         * positioned, so the value would jump whenever anything up the tree
         * changed. `rect.top - containerRect.top + scrollTop` is the same number
         * expressed in the scroll container's own coordinate space, which is
         * exactly what `scrollTop` is measured in.
         */
        const findTop = (id) => {
            if (!id) return null;
            const node = el.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
            if (!node) return null;
            return node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
        };

        const previous = anchorRef.current;

        if (!restoringAnchorRef.current && previous.firstId) {
            const prevFirstTop = findTop(previous.firstId);
            const prevLastTop = findTop(previous.lastId);
            let delta = null;
            if (prevFirstTop !== null && previous.firstTop !== null) {
                delta = prevFirstTop - previous.firstTop;
            } else if (prevLastTop !== null && previous.lastTop !== null) {
                delta = prevLastTop - previous.lastTop;
            }
            if (delta) {
                restoringAnchorRef.current = true;
                el.scrollTop += delta;
                restoringAnchorRef.current = false;
            }
        }

        anchorRef.current = {
            firstId: first?.id || '',
            lastId: last?.id || '',
            firstTop: findTop(first?.id),
            lastTop: findTop(last?.id),
            scrollTop: el.scrollTop,
        };
    }, [visibleMessages, renderWindow.start, renderWindow.end]);

    /**
     * Index (within the VISIBLE slice) of the first unread inbound message, for
     * the "new messages" divider. Indices are slice-relative because that is
     * what the render loop iterates — a timeline-relative index would place the
     * divider one screenful off once the window has slid.
     */
    const firstUnreadIndex = useMemo(() => {
        for (let i = 0; i < visibleMessages.length; i += 1) {
            if (isUnreadInbound(visibleMessages[i], ownEntityId)) return i;
        }
        return -1;
    }, [visibleMessages, ownEntityId]);

    const lastOutboundIndex = useMemo(() => {
        for (let i = visibleMessages.length - 1; i >= 0; i -= 1) {
            if (messageDirection(visibleMessages[i], ownEntityId) === 'out') return i;
        }
        return -1;
    }, [visibleMessages, ownEntityId]);

    /**
     * Scroll handler: pagination trigger, window sliding, stickiness and the
     * jump button.
     *
     * `nearBottomRef` is the phone app's `isNearBottom`: updated on EVERY scroll
     * from the same 150 px threshold the auto-scroll effect reads, so "the user
     * is following the tail" cannot drift from "the button is hidden".
     *
     * The render window SLIDES toward older messages when the reader reaches the
     * top of the mounted slice, so a long scrollback stays bounded. It slides
     * back toward the tail on the way down and drops to `null` (follow the live
     * tail) once the tail is inside the window, which is what re-arms the
     * auto-scroll for new messages.
     *
     * Sliding in `TIMELINE_PAGE` steps rather than per pixel matters: a per-pixel
     * slide would unmount and remount rows on every scroll event.
     */
    const handleScroll = () => {
        const el = scrollRef.current;
        if (!el) return;
        if (el.scrollTop < 120 && hasMore && !loadingOlder) {
            loadOlderMessages();
        }
        if (el.scrollTop < 48 && renderWindow.start > 0) {
            setRenderEndId((current) => slideWindowEnd(messages, current, -TIMELINE_PAGE));
        } else {
            const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
            if (distanceToBottom < 48 && renderEndId) {
                setRenderEndId((current) => slideWindowEnd(messages, current, TIMELINE_PAGE));
            }
        }
        const nearBottom = isNearBottom({
            scrollHeight: el.scrollHeight,
            scrollTop: el.scrollTop,
            clientHeight: el.clientHeight,
        }, NEAR_BOTTOM_THRESHOLD_PX);
        nearBottomRef.current = nearBottom;
        setShowJump(!nearBottom);
    };

    /**
     * Auto-scroll on a new message — only when the reader is already at the
     * bottom, and keyed on the MOUNTED length.
     *
     * `visibleMessages.length` rather than `messages.length` is the whole point:
     * prepending an older page changes the second and not the first, so
     * pagination in the background can no longer yank the view to the bottom
     * (which is what made "load older" jump before the anchor existed).
     *
     * `nearBottomRef` is updated by the scroll handler, i.e. it describes the
     * reader's position BEFORE this message grew the content — the same
     * semantics as the phone app's `isNearBottom` ref. Re-measuring here would
     * be wrong for a tall message (an image bubble can push the old bottom out
     * of the 150 px window even though the reader never scrolled).
     *
     * A search jump suspends this: the jump is placing the reader at an OLD
     * message, and a page load that lands at the tail (the newest page) would
     * otherwise fire it and undo the jump. The guard is the explicit target.
     */
    useEffect(() => {
        if (jumpTargetIdRef.current) return;
        if (!nearBottomRef.current) {
            // New content above/at the tail while the reader is back in history:
            // offer the way down instead of taking it for them.
            setShowJump(true);
            return;
        }
        scrollToBottom('smooth');
    }, [visibleMessages.length, scrollToBottom]);

    /**
     * Centre one message in the scroller and flash it (Task 02-9).
     *
     * `scrollIntoView({block: 'center'})` rather than the anchor arithmetic the
     * pagination path uses: the target is a message the reader has never seen,
     * so there is no "keep my place" delta to preserve — we are deliberately
     * moving them. Centring also makes the flash visible even when the bubble
     * sits at the very top or bottom of the viewport.
     *
     * The render window must admit the message FIRST. The window follows the tail
     * by default, so an old hit is loaded but not mounted; `setRenderEndId` to
     * the target id moves the window so the row exists, and the scroll runs on the
     * next frame (after React has committed that mount).
     */
    const scrollToMessage = useCallback((messageId) => {
        if (!messageId) return;
        setRenderEndId(messageId);
        // Two frames: one to commit the window change, one to have layout done.
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                const el = scrollRef.current;
                if (!el) return;
                const node = el.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
                if (!node) return;
                node.scrollIntoView({ block: 'center', behavior: 'auto' });
                setFlashedId(messageId);
            });
        });
    }, []);

    /**
     * Land on a message a search requested.
     *
     * The sequence matters and each step can fail honestly:
     *
     *   1. the request is consumed IMMEDIATELY (before the await), so a
     *      re-render cannot fire it twice;
     *   2. the timeline pages back until the message exists — a hit can be far
     *      older than the newest page, and scrolling to a row that is not loaded
     *      silently does nothing, which is exactly what "search is broken" looks
     *      like from the user's side;
     *   3. only then is it scrolled to and flashed. If the message cannot be
     *      found (deleted between the search and the click), nothing is marked —
     *      a flash on the wrong message would be worse than none.
     */
    useEffect(() => {
        if (!focusMessage?.id) return;
        const target = focusMessage;
        clearFocusMessage();
        let cancelled = false;
        jumpTargetIdRef.current = target.id;
        (async () => {
            const found = await loadUntilMessage(target.id);
            if (cancelled) return;
            if (found) {
                scrollToMessage(target.id);
                return;
            }
            // The message is gone (deleted between the search and the click) or
            // lies beyond the page cap. Disarm the auto-scroll guard — leaving it
            // armed would silently disable scroll-to-newest for the rest of the
            // session — and say so rather than scrolling nowhere.
            jumpTargetIdRef.current = '';
            toast.error(translate('chat:search.jumpUnavailable'));
        })();
        return () => { cancelled = true; };
    }, [focusMessage, clearFocusMessage, loadUntilMessage, scrollToMessage]);

    // ── Playback: rate, autoplay, teardown (Task 04-4) ───────────────────

    /**
     * Push the persisted rate into the shared player.
     *
     * The player holds no storage of its own, so this effect is the ONE seam
     * between `chatPrefsStore` and the element. It also runs before the first
     * note is loaded, which is what makes a saved 1.25× apply to the first play
     * instead of the second.
     */
    useEffect(() => {
        setPlaybackRate(prefs.playbackRate);
    }, [prefs.playbackRate]);

    /**
     * Ids that have already been considered for autoplay in this mount.
     *
     * A ref, not state: it is bookkeeping, and re-rendering on it would re-arm
     * the effect that writes it. It must be per-mount rather than persisted —
     * "already played" for a note the user never heard (because the window had
     * expired) would suppress a legitimate later autoplay.
     */
    const autoplayConsideredRef = useRef(new Set());

    /**
     * Autoplay policy (step 4). Deliberately keyed on the NEWEST inbound audio
     * id, not on `messages.length`: a text reply must not re-run this and revive
     * an older voice note, and a re-render of the same timeline must not fire it
     * again.
     *
     * Never autoplay on load falls out of the policy itself — `getLastUserSendAt`
     * is 0 on a fresh mount (the store resets it in `openConversation`, and it is
     * never persisted), so opening a thread full of voice notes resolves to "not
     * watching" and plays nothing.
     */
    const newestAudio = useMemo(
        () => newestInboundAudioMessage(messages, ownEntityId),
        [messages, ownEntityId]
    );
    const newestAudioId = newestAudio?.id || '';

    useEffect(() => {
        if (!newestAudioId) return;
        if (autoplayConsideredRef.current.has(newestAudioId)) return;

        const allowed = shouldAutoplayAudio({
            message: newestAudio,
            ownEntityId,
            lastUserActionAt: getLastUserSendAt(),
            now: Date.now(),
            alreadyPlayed: autoplayConsideredRef.current,
            documentHidden: typeof document !== 'undefined' && document.hidden,
        });
        // Marked EITHER WAY: a rejected note must not be reconsidered every time
        // any unrelated state changes, or a note sent 29 s ago could start
        // playing minutes later when a stale message list re-renders.
        autoplayConsideredRef.current.add(newestAudioId);
        if (!allowed) return;

        togglePlayback(newestAudioId, () => fetchMessageAudioObjectUrl(newestAudioId), {
            // Phase 4-3: an inbound voice reply is the entity's TTS, the only
            // audio that may drive the avatar's mouth.
            drivesAvatar: true,
        });
    }, [newestAudioId, newestAudio, ownEntityId]);

    /**
     * Stop and unload on unmount.
     *
     * Leaving the thread (or switching to another partner) must not leave a note
     * playing over the chat list — and the unload is what releases the audio
     * object URL, so the blob does not outlive the screen that fetched it.
     */
    useEffect(() => () => { stopPlayback(); }, []);

    /**
     * Retire the flash. `flashedId` is a dependency, so a second jump on the same
     * message re-arms it; `''` is a no-op.
     */
    useEffect(() => {
        if (!flashedId) {
            jumpTargetIdRef.current = '';
            return undefined;
        }
        const timer = setTimeout(() => {
            setFlashedId('');
            jumpTargetIdRef.current = '';
        }, 2200);
        return () => clearTimeout(timer);
    }, [flashedId]);

    const handleSendText = (text) => {
        sendText(ownEntityId, text, { replyToMessageId: replyTo?.id });
        setReplyTo(null);
    };

    /**
     * Send a batched image selection (Task 02-8 step 1).
     *
     * The socket takes ONE image per utterance, so five staged files become five
     * `ENTITY_UTTERANCE` frames. They are sent in ORDER and the composer has
     * already cleared — the batch is planned by `planImageMessages`, which puts
     * the typed text on the FIRST image only (repeating a caption across five
     * bubbles would be five copies of the same sentence).
     *
     * Each frame goes out through the same `sendImage` action a single image
     * used, so the optimistic bubble, the socket guard and the engine path are
     * unchanged; only the loop is new.
     */
    const handleSendImages = (payloads) => {
        const list = Array.isArray(payloads) ? payloads : [];
        for (const payload of list) {
            sendImage(ownEntityId, payload);
        }
        setReplyTo(null);
    };

    /**
     * Send a chosen alternate greeting as the user's opening message.
     *
     * The chosen text goes through the ordinary text path, so the bubble appears
     * optimistically, the engine persists it and the partner answers it like any
     * first message. No engine greeting path is involved — see
     * `chatStore.sendGreetingAlternate` for why the authored alternates cannot be
     * delivered as a `message_type = 'greeting'` row.
     */
    const handleSendGreetingAlternate = (text) => sendGreetingAlternate(ownEntityId, text);

    const handleSendAudio = (audio) => sendAudio(ownEntityId, audio);

    /**
     * Retry a failed transcription (Task 04-3).
     *
     * Goes through the engine's retranscribe route, which re-runs STT on the
     * STORED audio and patches the same row — so the voice note is filled in
     * rather than duplicated. The store owns the optimistic pending state and the
     * error toast; this only forwards the intent.
     */
    const handleRetranscribe = (message) => {
        if (!message?.id) return;
        retranscribeMessage(message.id);
    };

    const handleSendEmojiAction = (action) => {
        // An emoji action is a short substitution text plus its emotion effect.
        const content = action.substitution_text || action.emoji_native;
        sendText(ownEntityId, content, {
            additionalEffects: action.emotion_effect
                ? { emotion_effects: [{ emotion: action.emotion_effect, delta: 0.15 }] }
                : undefined,
        });
    };

    const handleEditSubmit = (value) => {
        if (editing && value) editMessage(ownEntityId, editing.id, value);
        setEditing(null);
    };

    /**
     * Delete a message: confirm, then ask the ENGINE, then drop the row.
     *
     * The store removes the message only after the engine accepted the
     * tombstone, so a failure leaves the timeline exactly as it was (and toasts
     * the reason). The confirm dialog is kept — this is still destructive.
     */
    const handleDelete = (message) => setConfirmDelete(message);
    const confirmDeleteYes = () => {
        if (confirmDelete) deleteMessage(confirmDelete.id);
        setConfirmDelete(null);
    };

    /**
     * Toggle one reaction on a message (menu strip or an existing chip).
     *
     * The emoji is REQUIRED — the old handler was `onReact={() => {}}` and the
     * bubble could not tell which emoji was tapped.
     */
    const handleReact = (message, emoji) => {
        if (!message?.id || !emoji) return;
        toggleReaction(message.id, emoji);
    };

    /** Pin/unpin one message. A pin shows a 📌 marker; the order is unchanged. */
    const handleTogglePin = (message, pinned) => {
        if (!message?.id) return;
        setMessagePinned(message.id, pinned);
    };

    /**
     * Start a forward: the picker lives in ChatView (it needs the partner list
     * and must survive this view unmounting when the target thread opens), so
     * this only records the intent in the store.
     */
    const handleForward = (message) => {
        const content = (message?.content || '').trim();
        if (!content) return;
        requestForward({ content, fromTitle: threadName });
    };

    const prefsClass = `chat-detail chat-detail-font-${prefs.fontSize} chat-detail-spacing-${prefs.spacing}`;

    return (
        <div className={prefsClass}>
            {/* Snapshot probe: read-only, renders nothing, and is what lets the
                dock know the appearance count before any stage exists. */}
            <AvatarStageProbe entityId={partnerId} surface="chat" />

            {/* Header */}
            <div className="chat-detail-header">
                <button type="button" className="chat-detail-back" onClick={onBack}
                    aria-label={t('chat:conversation.back')}>
                    <ChevronRightIcon className="w-5 h-5 chat-detail-back-icon" />
                </button>
                <div className="chat-detail-headline">
                    <span className="chat-detail-title">
                        {threadName}
                        {threadRow.pinned && <span className="chat-detail-flag" role="img" aria-label={t('chat:list.statusPinned')}>📌</span>}
                        {threadRow.muted && <span className="chat-detail-flag" role="img" aria-label={t('chat:list.statusMuted')}>🔇</span>}
                        {aiDisabled && <span className="chat-detail-flag" role="img" aria-label={t('chat:list.statusDisabled')}>🚫</span>}
                    </span>
                    <span className="chat-detail-statusline">
                        <span className={`chat-detail-status-dot state-${connectionStatusKey(connectionState)}`} aria-hidden="true" />
                        <span className={`chat-detail-status chat-detail-status-${connectionState}`}>
                            {t(`chat:conversation.connection.${connectionStatusKey(connectionState)}`)}
                        </span>
                        {connectionState === 'error' && (
                            <span className="chat-detail-status-sub">{t('chat:conversation.errors.summary')}</span>
                        )}
                        {sessionErrors.length > 0 && (
                            <button type="button" className="chat-detail-error-bubble"
                                onClick={() => setShowErrorModal(true)}
                                aria-label={t('chat:conversation.errors.why')}>
                                <WarningIcon className="w-3.5 h-3.5" />
                                <span className="chat-detail-error-count">{sessionErrors.length}</span>
                            </button>
                        )}
                    </span>
                </div>
                {/* Thread actions — the SAME menu the list rows open, so every
                    action works identically from inside a thread. */}
                <Tooltip content={t('chat:menu.open')}>
                    <button
                        type="button"
                        className={`chat-detail-icon-btn ${menuPosition ? 'text-accent-primary' : ''}`}
                        aria-label={t('chat:menu.open')}
                        aria-haspopup="menu"
                        aria-expanded={!!menuPosition}
                        onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            setMenuPosition(
                                menuPosition ? null : { x: rect.right - 4, y: rect.bottom + 4 }
                            );
                        }}
                    >
                        ⋯
                    </button>
                </Tooltip>
                {/* In-conversation message search (Task 02-9). A FIELD, not an
                    icon: inside a thread the user is already looking at one
                    conversation, so search is a direct affordance. It narrows to
                    this thread's participant key. */}
                <MessageSearch
                    variant="inline"
                    scope={{ participantKey: threadRow.participant_key }}
                    entityById={entityById}
                    ownEntityId={ownEntityId}
                    onJump={jumpToSearchHit}
                />
                <ImpersonationSelector personas={personas} value={ownEntityId} onChange={onOwnEntityChange} />
                {showWireInspector && (
                    <Tooltip content={t('chat:wire.toggle')}>
                        <button type="button"
                            className={`chat-detail-icon-btn ${showWire ? 'text-accent-primary' : ''}`}
                            onClick={() => setShowWire((v) => !v)}>
                            <TerminalIcon className="w-5 h-5" />
                        </button>
                    </Tooltip>
                )}
                <Tooltip content={t('chat:preferences.title')}>
                    <button type="button" className="chat-detail-icon-btn"
                        onClick={() => setShowPrefs((v) => !v)}>
                        <SettingsGearIcon className="w-5 h-5" />
                    </button>
                </Tooltip>
            </div>

            {/* Avatar mode dock (phase 3-2). Its own visibility rules decide
                everything: hidden under avatarsOff / in chat-only-locked
                surfaces, disabled (visible) with zero appearances. In fullscreen
                the dock lives in the HUD instead. */}
            {avatarMode !== 'fullscreen' && !avatarAvatarsOff && (
                <div className="chat-detail-avatar-bar">
                    <ModePillDock
                        entityId={partnerId}
                        appearanceCount={avatarAppearanceCount}
                        surface="chat"
                    />
                    {avatarAppearanceCount === 0 && !avatarAvatarsOff && (
                        <AddAppearanceAffordance
                            entityId={partnerId}
                            onNavigate={handleManageAppearances}
                        />
                    )}
                </div>
            )}

            <div className={`chat-detail-body ${showWireInspector && showWire ? 'chat-detail-body-with-wire' : ''} ${avatarMode === 'side-by-side' ? 'chat-detail-body-with-stage' : ''}`.trim()}>
                {/* Developer wire inspector (D7) — Dev mode only. */}
                {showWireInspector && showWire && (
                    <ChatWireInspector
                        frames={wireFrames}
                        onClear={clearWireFrames}
                        onClose={() => setShowWire(false)}
                    />
                )}

                <div className="chat-detail-main">
                {/* Timeline */}
                <div className="chat-timeline" ref={scrollRef} onScroll={handleScroll}>
                    {loadingOlder && (
                        <div className="chat-timeline-loading">
                            <RefreshIcon className="w-4 h-4 animate-spin" />
                            {t('chat:conversation.loadingMessages')}
                        </div>
                    )}
                    {hasMore && !loadingOlder && (
                        <button type="button" className="chat-timeline-load-older" onClick={loadOlderMessages}>
                            {t('chat:conversation.loadOlder')}
                        </button>
                    )}

                    {/* First page in flight: bubble-shaped placeholders. An
                        empty timeline and a not-yet-loaded one are otherwise
                        identical, so the first paint of a busy chat looked
                        like "this conversation has no messages". */}
                    {loadingMessages && messages.length === 0 && (
                        <div className="space-y-2" aria-busy="true">
                            {[62, 44, 74, 52, 38].map((width, index) => (
                                <div
                                    key={index}
                                    className={`flex ${index % 2 === 0 ? 'justify-end' : 'justify-start'}`}
                                >
                                    <Skeleton
                                        className="ui-skeleton-bubble"
                                        width={`${width}%`}
                                        height={index % 3 === 0 ? '3.25rem' : '2.25rem'}
                                    />
                                </div>
                            ))}
                        </div>
                    )}

                    {messages.length === 0 && !loadingOlder && !loadingMessages && (
                        <EmptyState
                            size="compact"
                            icon={MessageIcon}
                            title={t('chat:conversation.noMessages')}
                            description={t('chat:conversation.noMessagesHint')}
                        />
                    )}

                    {/* Loaded but not mounted: the render window has slid back.
                        Reveals another page worth of rows. The scroll anchor keeps
                        the reader's place across the swap, so this does not jump. */}
                    {hiddenOlder > 0 && (
                        <button
                            type="button"
                            className="chat-timeline-load-older chat-timeline-show-older"
                            onClick={() => setRenderEndId((current) => slideWindowEnd(
                                messages, current, -TIMELINE_PAGE
                            ))}
                        >
                            {t('chat:conversation.showOlder', { count: Math.min(TIMELINE_PAGE, hiddenOlder) })}
                        </button>
                    )}

                    {visibleMessages.map((message, index) => (
                        <div
                            key={message.id}
                            data-message-id={message.id}
                            /* The search-jump flash lives on the WRAPPER, not on
                               the bubble: the bubble owns its own hover/menu
                               styling, and an animation class merged into it
                               would fight those transitions. */
                            className={flashedId === message.id ? 'chat-message-flash' : undefined}
                        >
                            {dayDividers[index] && <DayDivider info={dayDividers[index]} />}
                            {index === firstUnreadIndex && <NewMessagesDivider />}
                            <ChatBubble
                                message={message}
                                ownEntityId={ownEntityId}
                                isLast={index === lastOutboundIndex}
                                /* The quote fallback needs the parent's text for
                                   a reply whose server preview has not arrived
                                   yet (a just-sent message). */
                                timeline={messages}
                                onEdit={setEditing}
                                onDelete={handleDelete}
                                onReply={setReplyTo}
                                onReact={handleReact}
                                onForward={handleForward}
                                onTogglePin={handleTogglePin}
                                /* The id rides along so the lightbox can take
                                   its own reference on the shared image URL
                                   (Task 04-4 step 5). */
                                onOpenImage={(msg, url) => setLightbox({
                                    open: true,
                                    url,
                                    messageId: msg?.id || '',
                                })}
                                onRetranscribe={handleRetranscribe}
                            />
                        </div>
                    ))}

                    {/* "Try another greeting" (Task 02-7 step 3). Only while the
                        thread is still opening — the character has greeted and the
                        user has not spoken. It sits below the timeline rather than
                        attached to the bubble because it acts on the OPENING, not
                        on the message: sending one ends the opening for good. */}
                    {showGreetingAlternates && (
                        <GreetingAlternates
                            greetings={alternateGreetings}
                            onSend={handleSendGreetingAlternate}
                            disabled={connectionState !== 'connected'}
                        />
                    )}

                    {(isTyping || isRecording) && (
                        <TypingIndicator name={conversation.title || partnerId} recording={isRecording} />
                    )}
                    <div ref={bottomRef} />
                </div>

                {showJump && (
                    <button
                        type="button"
                        className="chat-jump-latest"
                        onClick={() => scrollToBottom()}
                        aria-label={t('chat:conversation.jumpToLatest')}
                        title={t('chat:conversation.jumpToLatest')}
                    >
                        <ArrowDownIcon className="w-4 h-4" />
                        {t('chat:conversation.jumpToLatest')}
                    </button>
                )}

                {/* Reply banner */}
                {replyTo && (
                    <div className="chat-reply-banner">
                        <span>{t('chat:actions.replyingTo')}: {replyTo.content?.slice(0, 60)}</span>
                        <button type="button" onClick={() => setReplyTo(null)}>
                            {t('chat:actions.cancelReply')}
                        </button>
                    </div>
                )}

                {/* Input — replaced by a banner while the AI partner is
                    disabled (Android parity): a disabled partner cannot reply,
                    so offering a composer would be a lie. Re-enabling is one
                    click, and it is the same entity flag the menu writes. */}
                {aiDisabled ? (
                    <div className="chat-disabled-banner" role="status">
                        <span className="chat-disabled-banner-icon" role="img" aria-label={t('chat:list.statusDisabled')}>🚫</span>
                        <div className="chat-disabled-banner-body">
                            <span className="chat-disabled-banner-title">
                                {t('chat:disabled.title', { name: threadName })}
                            </span>
                            <span className="chat-disabled-banner-hint">
                                {t('chat:disabled.hint')}
                            </span>
                        </div>
                        <button
                            type="button"
                            className="btn-primary chat-disabled-banner-action"
                            onClick={() => setDisabled(partnerId, false)}
                        >
                            {t('chat:disabled.enable')}
                        </button>
                    </div>
                ) : (
                    <ChatInput
                        onSendText={handleSendText}
                        onSendAudio={handleSendAudio}
                        onSendImages={handleSendImages}
                        onSendEmojiAction={handleSendEmojiAction}
                        /*
                         * `disabled` alone cannot explain itself: the composer
                         * needs to say WHICH reason applies (Task 02-8 step 6).
                         * The AI-disabled case normally renders the banner
                         * instead, but passing the reason keeps the placeholder
                         * honest if both ever coexist.
                         */
                        disabled={connectionState !== 'connected'}
                        disabledReason={aiDisabled
                            ? 'aiDisabled'
                            : (connectionState !== 'connected'
                                ? (connectionState === 'error' ? 'degraded' : 'offline')
                                : null)}
                        scenario={scenario}
                        draftKey={draftKey}
                        entityId={partnerId}
                    />
                )}
                </div>

                {/* The stage surface (phase 3-2). ONE surface element serves
                    both stage modes: side-by-side = an in-flow flex sibling
                    with a draggable width, fullscreen = the same node fixed over
                    the viewport. Keeping the node (and the host inside it)
                    stable is what makes side-by-side ↔ fullscreen `none` in the
                    shared transition table — no re-create, no re-seed. */}
                {(avatarMode === 'side-by-side' || avatarMode === 'fullscreen') && (
                    <AvatarStageSurface
                        entityId={partnerId}
                        appearanceCount={avatarAppearanceCount}
                        mode={avatarMode}
                        panelWidth={avatarPanelWidth}
                        onPanelResize={handlePanelResize}
                        title={threadName}
                        messages={messages}
                        ownEntityId={ownEntityId}
                        onExit={() => exitFullscreen(partnerId)}
                        onAddAppearance={handleManageAppearances}
                    />
                )}
            </div>

            {/* Overlays */}
            <ChatErrorModal
                isOpen={showErrorModal}
                onClose={() => setShowErrorModal(false)}
                onRetry={() => {
                    setShowErrorModal(false);
                    if (activeConversation) connectSocket(activeConversation);
                }}
                entityName={threadName}
                errors={sessionErrors}
            />
            <ChatPreferences
                isOpen={showPrefs}
                replyMode={prefs.replyMode}
                onReplyModeChange={(mode) => { setReplyMode(mode); prefs.setReplyMode(mode); }}
                prefs={prefs}
                /* A playback-rate change goes through its own setter so an
                   unsupported value can never be persisted — `updatePrefs`
                   writes whatever it is handed. Everything else is a plain
                   patch. */
                onPrefsChange={(patch) => {
                    const { playbackRate, ...rest } = patch || {};
                    if (Object.keys(rest).length > 0) prefs.updatePrefs(rest);
                    if (playbackRate !== undefined) prefs.setPlaybackRate(playbackRate);
                }}
                onClose={() => setShowPrefs(false)}
            />
            <ImageLightbox
                isOpen={lightbox.open}
                url={lightbox.url}
                messageId={lightbox.messageId || ''}
                onClose={() => setLightbox({ open: false, url: null, messageId: '' })}
            />
            <ConfirmDialog
                isOpen={confirmDelete !== null}
                title={t('chat:actions.deleteConfirmTitle')}
                message={t('chat:actions.deleteConfirmMessage')}
                onConfirm={confirmDeleteYes}
                onCancel={() => setConfirmDelete(null)}
            />
            <InputDialog
                isOpen={editing !== null}
                title={t('chat:actions.editTitle')}
                message={t('chat:actions.editTitle')}
                defaultValue={editing?.content || ''}
                onConfirm={handleEditSubmit}
                onCancel={() => setEditing(null)}
            />
            {/* Thread actions. A successful delete drops the row AND closes the
                detail view — onDeleted is what removes the thread whose own
                header opened the menu. */}
            {menuPosition && (
                <ConversationMenu
                    conversation={threadRow}
                    position={menuPosition}
                    name={threadName}
                    onClose={() => setMenuPosition(null)}
                    onDeleted={() => {
                        setMenuPosition(null);
                        onBack?.();
                    }}
                />
            )}
        </div>
    );
};

export default ChatDetailView;
