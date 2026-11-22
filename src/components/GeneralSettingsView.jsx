import { useEffect, useState, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import SettingsTooltip from "./settings/SettingsTooltip.jsx";
import { LogDebug, LogPrint } from "../utils/logger.js";
import { useTheme } from '../contexts/ThemeContext';
import { useI18nContext } from '../contexts/I18nContext.jsx';
import { listThemes } from '../services/management/themeService';
import { getConfig, updateConfig } from '../services/management/configService';
import { openSystemUrl } from '../services/management/systemService';
import { listBackupTargets, getBackupDataVersion, createBackupArtifact, restoreBackupArtifact, probeBackupTarget, getBackupSyncGroupFingerprint } from '../services/management/backupService';
import ConfirmDialog from './modals/ConfirmDialog.jsx';
import { toast } from '../store/toastStore.js';
import ErrorDialog from './modals/ErrorDialog.jsx';
import DeviceManagementModal from './modals/DeviceManagementModal.jsx';
import LocalAISetupCard from './chat/LocalAISetupCard.jsx';
import BackupConflictModal from './modals/BackupConflictModal.jsx';
import CloudAccountCard from './settings/CloudAccountCard.jsx';
import VoiceInputSettings from './settings/VoiceInputSettings.jsx';
import DirectoryBrowserModal from './integrations/DirectoryBrowserModal.jsx';
import useCloudAccount from '../hooks/useCloudAccount.js';
import useDynamicBackgroundStore, { BACKGROUND_VARIANTS, AURA_STYLES } from '../store/dynamicBackgroundStore';
import useUIModeStore, { UI_MODES, isModeAllowed } from '../store/uiModeStore';
import useAvatarStageStore from '../store/avatarStageStore';
import Toggle from './ui/Toggle.jsx';
import Tooltip from './ui/Tooltip.jsx';
import PageHeader from './ui/PageHeader.jsx';
import NumberStepper from './ui/NumberStepper.jsx';
import ThemedSelect from './widgets/ThemedSelect.jsx';
import { FONT_SCALE_OPTIONS, applyFontScale, getStoredFontScale, isKnownFontScale, DEFAULT_FONT_SCALE } from '../utils/fontScale.js';

const NUMBER_FORMAT_OPTIONS = [
    { value: 'en', labelKey: 'generalSettings:fields.numberFormat.options.en' },
    { value: 'de', labelKey: 'generalSettings:fields.numberFormat.options.de' },
    { value: 'fr', labelKey: 'generalSettings:fields.numberFormat.options.fr' },
];

const AUTO_UPDATE_OPTIONS = [
    { value: 'auto', labelKey: 'generalSettings:fields.autoUpdate.options.auto' },
    { value: 'notify', labelKey: 'generalSettings:fields.autoUpdate.options.notify' },
    { value: 'disabled', labelKey: 'generalSettings:fields.autoUpdate.options.disabled' },
];

const OFFICIAL_THEME_IDS = ['soulbits-dark', 'soulbits-light'];

// General Settings is split into sub-tabs so the page is scannable instead of
// one long scroll. Purely presentational — every section's state still lives in
// this component, so Save/Reset keep covering all sub-tabs at once.
const SUB_TABS = [
    { id: 'general', labelKey: 'generalSettings:tabs.general' },
    { id: 'appearance', labelKey: 'generalSettings:tabs.appearance' },
    { id: 'voice', labelKey: 'generalSettings:tabs.voice' },
    { id: 'notifications', labelKey: 'generalSettings:tabs.notifications' },
    { id: 'dataSupport', labelKey: 'generalSettings:tabs.dataSupport' },
];

// Small inline spinner for the backup action buttons + running status line.
const BackupSpinner = ({ className = 'w-3.5 h-3.5' }) => (
    <span className={`block rounded-full border-2 border-current border-t-transparent animate-spin ${className}`} />
);

// localStorage key for the persisted backup UI config (never the WebDAV password).
const BACKUP_CONFIG_STORAGE_KEY = 'soulbitsBackupTarget';

const GeneralSettingsView = ({ generalSettings, saveGeneralSettings }) => {
    const { t } = useTranslation();
    const { currentTheme, switchTheme } = useTheme();
    const { changeLanguage } = useI18nContext();
    const [themes, setThemes] = useState([]);
    const [tooltipVisible, setTooltipVisible] = useState(0);

    // Modal dialog values
    const [modalMessage, setModalMessage] = useState('');
    const [isModalVisible, setIsModalVisible] = useState(false);

    const [confirmModalVisible, setConfirmModalVisible] = useState(false);
    const [confirmModalMessage, setConfirmModalMessage] = useState('');
    const [confirmModalYes, setConfirmModalYes] = useState(() => { });
    const [confirmModalNo, setConfirmModalNo] = useState(() => { });

    // Zustand store — single source of truth for dynamic background toggle + variant
    const dynamicBackground = useDynamicBackgroundStore((s) => s.enabled);
    const setBgEnabled = useDynamicBackgroundStore((s) => s.setEnabled);
    const bgVariant = useDynamicBackgroundStore((s) => s.variant);
    const setBgVariant = useDynamicBackgroundStore((s) => s.setVariant);
    const bgAura = useDynamicBackgroundStore((s) => s.auraEnabled);
    const setBgAura = useDynamicBackgroundStore((s) => s.setAuraEnabled);
    const bgAuraStyle = useDynamicBackgroundStore((s) => s.auraStyle);
    const setBgAuraStyle = useDynamicBackgroundStore((s) => s.setAuraStyle);

    // UI mode — progressive disclosure (simple / pro / dev). The store is the
    // single source of truth for the navigation filter; here we also expose the
    // switch and persist the choice into config.general.uimode.
    const uiMode = useUIModeStore((s) => s.mode);
    const setStoreMode = useUIModeStore((s) => s.setMode);

    // Avatar view modes (avatar feature phase 3-2): the user-level global
    // opt-out. It is a per-install preference persisted by avatarStageStore,
    // NOT engine config — the engine never stores view-mode state.
    const avatarsOff = useAvatarStageStore((s) => s.avatarsOff);
    const setAvatarsOff = useAvatarStageStore((s) => s.setAvatarsOff);
    const [modeConfirmVisible, setModeConfirmVisible] = useState(false);
    const [pendingMode, setPendingMode] = useState(null);

    // Active General Settings sub-tab (see SUB_TABS). Defaults to General.
    const [activeSection, setActiveSection] = useState('general');

    // Device Management modal state
    const [showDeviceManagementModal, setShowDeviceManagementModal] = useState(false);

    // Failure feedback for export/import. Successes go to the global toast
    // queue; only failures stay inline so the user can still read them.
    const [feedbackMessage, setFeedbackMessage] = useState('');
    const [feedbackType, setFeedbackType] = useState(''); // 'success' or 'error'

    // Show Modal Functions
    const showModal = (message) => {
        setModalMessage(message);
        setIsModalVisible(true);
    };
    const showConfirmModal = (message) => {
        setConfirmModalMessage(message);
        setConfirmModalVisible(true);
    };

    // Feedback toast
    const showFeedback = (message, type) => {
        setFeedbackMessage(message);
        setFeedbackType(type);
        setTimeout(() => {
            setFeedbackMessage('');
            setFeedbackType('');
        }, 4000);
    };

    // Hidden file input ref for import
    const importFileRef = useRef(null);

    // Fields — existing
    const [workingDir, setWorkingDir] = useState("");
    const [dataDir, setDataDir] = useState("");
    const [databaseFileName, setDatabaseFileName] = useState("");
    const [confirmEvents, setConfirmEvents] = useState(false);
    const [logFile, setLogFile] = useState(false);
    const [port, setPort] = useState(28080);
    const [clientConnectionBuffer, setClientConnectionBuffer] = useState(8192);
    const [singlePort, setSinglePort] = useState(false);
    const [wssPort, setWssPort] = useState(28443);

    // Fields — new UI
    // Font scale is a locally-persisted preference (localStorage) applied
    // globally at boot. Resolve the initial value from the stored choice first,
    // then the saved config, so the very first render already holds the right
    // value. Previously the state started as "default", and the apply effect
    // below ran with that default on mount — flashing the font back to default
    // AND overwriting the stored preference before it could be read.
    const [fontScale, setFontScale] = useState(() => {
        const stored = getStoredFontScale();
        if (stored) return stored;
        if (isKnownFontScale(generalSettings.fontscale)) return generalSettings.fontscale;
        return DEFAULT_FONT_SCALE;
    });
    const [appLanguage, setAppLanguage] = useState("en");
    const [numberFormat, setNumberFormat] = useState("en");
    // dynamicBackground is now read from Zustand store (see line ~52)
    const [autoUpdate, setAutoUpdate] = useState("notify");
    const [desktopNotifications, setDesktopNotifications] = useState(true);
    const [notificationBadges, setNotificationBadges] = useState(true);
    const [notificationSounds, setNotificationSounds] = useState(true);
    const [notifySystemUpdates, setNotifySystemUpdates] = useState(true);
    const [notifyConnectionAlerts, setNotifyConnectionAlerts] = useState(true);
    const [notifyTaskCompletion, setNotifyTaskCompletion] = useState(true);
    const [soundEffects, setSoundEffects] = useState(true);
    const [soundVolume, setSoundVolume] = useState(0.7);

    // Validation Functions
    const validateWorkingDir = (value) => {
        if (value.trim() === "") {
            showModal(t('common:validation.required', { field: 'Working Directory' }));
            setWorkingDir(generalSettings.workingdir);
            return false;
        }
        return true;
    };
    const validateDataDir = (value) => {
        if (value.trim() === "") {
            showModal(t('common:validation.required', { field: 'Data Directory' }));
            setDataDir(generalSettings.datadir);
            return false;
        }
        return true;
    };
    const validateDatabaseFileName = (value) => {
        if (value.trim() === "") {
            showModal(t('common:validation.required', { field: 'Database File Name' }));
            setDatabaseFileName(generalSettings.databasefilename);
            return false;
        }
        return true;
    };
    const validatePort = (value) => {
        if (isNaN(value) || value < 1024 || value > 65535) {
            showModal(t('common:validation.portRange', { min: 1024, max: 65535 }));
            setPort(generalSettings.port);
            return false;
        }
        return true;
    };
    const validateWssPort = (value) => {
        if (isNaN(value) || value < 1 || value > 65535) {
            showModal(t('common:validation.portRange', { min: 1, max: 65535 }));
            setWssPort(generalSettings.wssport);
            return false;
        }
        return true;
    };
    const validateClientConnectionBuffer = (value) => {
        if (isNaN(value) || value <= 0) {
            showModal(t('common:validation.mustBePositive', { field: 'Client Connection Buffer' }));
            setClientConnectionBuffer(generalSettings.clientconnectionbuffer);
            return false;
        }
        return true;
    };

    const setInitialValues = () => {
        setStoreMode(generalSettings.uimode);
        setWorkingDir(generalSettings.workingdir);
        setDataDir(generalSettings.datadir);
        setDatabaseFileName(generalSettings.databasefilename);
        setConfirmEvents(generalSettings.confirmevents);
        setLogFile(generalSettings.logfile);
        setPort(generalSettings.port);
        setClientConnectionBuffer(generalSettings.clientconnectionbuffer);
        setSinglePort(generalSettings.singleport || false);
        setWssPort(generalSettings.wssport || 28443);
        // New fields — prefer the locally-persisted scale so re-entering the
        // view (or clicking Reset) doesn't undo a choice the user already applied.
        setFontScale(getStoredFontScale() || (isKnownFontScale(generalSettings.fontscale) ? generalSettings.fontscale : DEFAULT_FONT_SCALE));
        setAppLanguage(generalSettings.applanguage || "en");
        setNumberFormat(generalSettings.numberformat || "en");
        // dynamicBackground + variant are managed via Zustand store — skip resetting
        // on mount so unsaved toggles survive tab navigation. Store was seeded on app load.
        setAutoUpdate(generalSettings.autoupdate || "notify");
        setDesktopNotifications(generalSettings.desktopnotifications !== false);
        setNotificationBadges(generalSettings.notificationbadges !== false);
        setNotificationSounds(generalSettings.notificationsounds !== false);
        setNotifySystemUpdates(generalSettings.notifysystemupdates !== false);
        setNotifyConnectionAlerts(generalSettings.notifyconnectionalerts !== false);
        setNotifyTaskCompletion(generalSettings.notifytaskcompletion !== false);
        setSoundEffects(generalSettings.soundeffects !== false);
        setSoundVolume(generalSettings.soundvolume ?? 0.7);
    };

    const saveSettingsWithBackup = () => {
        saveGeneralSettings(generalSettings, true);
    }
    const saveSettingsWithoutBackup = () => {
        saveGeneralSettings(generalSettings, false);
    }

    const updateSettingValues = () => {
        generalSettings.workingdir = workingDir;
        generalSettings.datadir = dataDir;
        generalSettings.databasefilename = databaseFileName;
        generalSettings.confirmevents = confirmEvents;
        generalSettings.logfile = logFile;
        generalSettings.port = port;
        generalSettings.clientconnectionbuffer = clientConnectionBuffer;
        generalSettings.singleport = singlePort;
        generalSettings.wssport = wssPort;
        generalSettings.currenttheme = currentTheme;
        // New fields
        generalSettings.fontscale = fontScale;
        generalSettings.applanguage = appLanguage;
        generalSettings.numberformat = numberFormat;
        generalSettings.animatedbackground = dynamicBackground;
        generalSettings.dynamicbackgroundvariant = bgVariant;
        generalSettings.cursoraura = bgAura;
        generalSettings.cursoraurastyle = bgAuraStyle;
        generalSettings.autoupdate = autoUpdate;
        generalSettings.desktopnotifications = desktopNotifications;
        generalSettings.notificationbadges = notificationBadges;
        generalSettings.notificationsounds = notificationSounds;
        generalSettings.notifysystemupdates = notifySystemUpdates;
        generalSettings.notifyconnectionalerts = notifyConnectionAlerts;
        generalSettings.notifytaskcompletion = notifyTaskCompletion;
        generalSettings.soundeffects = soundEffects;
        generalSettings.soundvolume = soundVolume;
        generalSettings.uimode = uiMode;
        // Configure Modal Dialog whether a backup should be made
        setConfirmModalYes(() => saveSettingsWithBackup);
        setConfirmModalNo(() => saveSettingsWithoutBackup);
        showConfirmModal("Saving will overwrite the existing config.json file. Do you want to backup the existing file?");
    };

    // Handle language change — switch i18n immediately
    const handleAppLanguageChange = (lang) => {
        setAppLanguage(lang);
        changeLanguage(lang);
    };

    // Apply a UI mode: update the store (instant menu change) and stage the
    // value on generalSettings so the next Save persists it.
    const applyMode = (mode) => {
        setStoreMode(mode);
        generalSettings.uimode = mode;
    };

    // Selecting a mode: downgrades are safe and instant; upgrades confirm
    // because additional screens become visible in the navigation.
    const handleModeSelect = (mode) => {
        if (mode === uiMode) return;
        if (mode === 'simple') {
            applyMode(mode);
            return;
        }
        setPendingMode(mode);
        setModeConfirmVisible(true);
    };

    // Export settings to JSON file
    const handleExportSettings = async () => {
        try {
            const config = await getConfig();
            const jsonStr = JSON.stringify(config, null, 2);
            const blob = new Blob([jsonStr], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'harmony-link-settings-backup.json';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            toast.success(t('common:notifications.exportSuccess'));
        } catch (err) {
            LogPrint('Export failed: ' + err.message);
            showFeedback(t('common:notifications.exportFailed', { message: err.message }), 'error');
        }
    };

    // Import settings from JSON file
    const handleImportClick = () => {
        importFileRef.current?.click();
    };

    const handleImportFile = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;

        try {
            const text = await file.text();
            const importedConfig = JSON.parse(text);

            if (!importedConfig.general) {
                showFeedback(t('common:notifications.invalidSettingsFile'), 'error');
                return;
            }

            // Merge imported general settings on top of current ones to preserve any missing keys
            const mergedGeneral = {
                ...generalSettings,
                ...importedConfig.general,
            };

            setConfirmModalYes(() => async () => {
                await updateConfig({ ...importedConfig, general: mergedGeneral }, true);
                toast.success(t('common:notifications.importSuccess'));
                // Refresh from server
                setTimeout(async () => {
                    try {
                        const fresh = await getConfig();
                        saveGeneralSettings(fresh.general, false);
                    } catch (err) {
                        LogPrint('Reload after import failed: ' + err.message);
                    }
                }, 500);
            });
            setConfirmModalNo(() => () => {});
            showConfirmModal("Importing will overwrite current settings. A backup of the current config will be created. Continue?");
        } catch (err) {
            LogPrint('Import failed: ' + err.message);
            showFeedback(t('common:notifications.importFailed', { message: err.message }), 'error');
        }

        e.target.value = '';
    };

    // Report a bug
    const handleReportBug = async () => {
        try {
            await openSystemUrl('https://project-harmony.youtrack.cloud/issues');
        } catch (err) {
            LogPrint('Failed to open bug tracker: ' + err.message);
            showFeedback(t('common:notifications.bugTrackerFailed'), 'error');
        }
    };

    // ── Backup & Restore (plan 2-6) ────────────────────────────────────────
    // Minimal hook driving the engine's user-owned-storage backup routes. The
    // engine produces + uploads the encrypted artifact; this UI only configures
    // the target and triggers the run.
    const [backupTargets, setBackupTargets] = useState([]);
    const [backupTargetType, setBackupTargetType] = useState('local-folder');
    const [backupDestDir, setBackupDestDir] = useState('');
    const [backupBaseUrl, setBackupBaseUrl] = useState('');
    const [backupUsername, setBackupUsername] = useState('');
    const [backupPassword, setBackupPassword] = useState('');
    const [backupRecoveryCode, setBackupRecoveryCode] = useState('');
    const [backupDataVersion, setBackupDataVersion] = useState('');
    // Which backup action is in flight (null = idle). Drives the per-button
    // spinner/label swap and the ticking elapsed-time status line.
    const [backupBusyMode, setBackupBusyMode] = useState(null);
    const [backupElapsed, setBackupElapsed] = useState(0);
    const backupBusy = backupBusyMode !== null;
    const backupStartedAtRef = useRef(0);
    const [backupStatus, setBackupStatus] = useState('');
    const [backupBrowseOpen, setBackupBrowseOpen] = useState(false);
    const [backupConfigHydrated, setBackupConfigHydrated] = useState(false);
    // Held-push conflict (owner ruling 2026-10-17): when the cloud backup was
    // written by another device with different data, the engine HOLDS the push
    // and returns the remote metadata; the modal lets the user decide.
    const [backupConflict, setBackupConflict] = useState(null);
    const [localSyncFingerprint, setLocalSyncFingerprint] = useState('');

    // Soulbits Cloud identity — lets the soulbits-cloud target surface sign-in
    // state and gate its buttons. No polling here; the CloudAccountCard on this
    // same screen owns the live polling surface.
    const { account: cloudAccount } = useCloudAccount({ poll: false });

    useEffect(() => {
        listBackupTargets().then(setBackupTargets).catch(err => {
            LogPrint('Failed to load backup targets: ' + err.message);
        });
        getBackupDataVersion().then(setBackupDataVersion).catch(err => {
            LogPrint('Failed to load backup data version: ' + err.message);
        });
        getBackupSyncGroupFingerprint().then(setLocalSyncFingerprint).catch(err => {
            LogPrint('Failed to load sync-group fingerprint: ' + err.message);
        });
    }, []);

    // Hydrate the persisted backup UI config on mount. The WebDAV password is
    // deliberately never persisted — it lives in component state only.
    useEffect(() => {
        try {
            const raw = localStorage.getItem(BACKUP_CONFIG_STORAGE_KEY);
            if (raw) {
                const saved = JSON.parse(raw);
                if (saved && typeof saved === 'object') {
                    if (typeof saved.targetType === 'string' && saved.targetType) setBackupTargetType(saved.targetType);
                    if (typeof saved.destDir === 'string') setBackupDestDir(saved.destDir);
                    if (typeof saved.webdavBaseUrl === 'string') setBackupBaseUrl(saved.webdavBaseUrl);
                    if (typeof saved.webdavUsername === 'string') setBackupUsername(saved.webdavUsername);
                }
            }
        } catch (err) {
            LogPrint('Failed to restore backup config: ' + err.message);
        } finally {
            setBackupConfigHydrated(true);
        }
    }, []);

    // Persist the backup UI config on change (after hydration completes).
    useEffect(() => {
        if (!backupConfigHydrated) return;
        try {
            localStorage.setItem(BACKUP_CONFIG_STORAGE_KEY, JSON.stringify({
                targetType: backupTargetType,
                destDir: backupDestDir,
                webdavBaseUrl: backupBaseUrl,
                webdavUsername: backupUsername,
            }));
        } catch (err) {
            LogPrint('Failed to persist backup config: ' + err.message);
        }
    }, [backupConfigHydrated, backupTargetType, backupDestDir, backupBaseUrl, backupUsername]);

    // Tick a 1s elapsed counter while any backup action is running; resets on
    // each new action and cleans up when it finishes or the view unmounts.
    useEffect(() => {
        if (!backupBusyMode) return undefined;
        setBackupElapsed(0);
        const id = setInterval(() => { setBackupElapsed((n) => n + 1); }, 1000);
        return () => clearInterval(id);
    }, [backupBusyMode]);

    // Elapsed whole seconds since the current action started (for result copy).
    const backupElapsedSeconds = () => Math.max(0, Math.round((Date.now() - backupStartedAtRef.current) / 1000));

    // Append "(Ns)" to a result line where it's cheap to show how long it took.
    function withBackupDuration(text, seconds) {
        return tgs('backup.tookSeconds', { text, seconds });
    }

    // Build the target descriptor the engine routes accept. For soulbits-cloud
    // the engine self-fills the service URL + PASETO from the desktop's signed-in
    // cloud session, so we send the bare type (no destDir/credentials).
    const buildBackupTarget = () => {
        if (backupTargetType === 'soulbits-cloud') {
            return { type: 'soulbits-cloud' };
        }
        if (backupTargetType === 'webdav') {
            return { type: 'webdav', baseUrl: backupBaseUrl, username: backupUsername, password: backupPassword };
        }
        return { type: 'local-folder', destDir: backupDestDir };
    };

    // A local-folder target with no folder makes the engine write into its own
    // process working directory; block that, and block soulbits-cloud when the
    // desktop is not signed in (the engine's 400 is the backstop).
    const localFolderMissing = backupTargetType === 'local-folder' && !backupDestDir.trim();
    const cloudSignedIn = cloudAccount?.signed_in === true;
    const soulbitsCloudSignedOut = backupTargetType === 'soulbits-cloud' && !cloudSignedIn;
    const backupActionsDisabled = backupBusy || localFolderMissing || soulbitsCloudSignedOut;

    // runBackup drives one backup run. onConflict (hosted soulbits-cloud only)
    // is undefined/"hold" for a normal run and "overwrite" when the user chose
    // "Push mine" on the conflict modal.
    const runBackup = async (onConflict) => {
        setBackupBusyMode('backup');
        backupStartedAtRef.current = Date.now();
        setBackupStatus('');
        try {
            const payload = { target: buildBackupTarget(), deviceLabel: tgs('backup.deviceLabel') };
            if (onConflict) payload.onConflict = onConflict;
            const res = await createBackupArtifact(payload);
            const seconds = backupElapsedSeconds();
            if (res.held) {
                // Another device wrote the cloud backup with different data — the
                // engine held the push. Surface the conflict modal; upload nothing.
                setBackupConflict(res.held);
                setBackupStatus(tgs('backup.heldStatus', { device: res.held.remoteDeviceLabel || '—' }));
            } else if (res.skipped) {
                setBackupStatus(tgs('backup.upToDate'));
            } else {
                setBackupStatus(withBackupDuration(tgs('backup.backupSuccess', {
                    objects: res.uploadedObjects ?? 0,
                    bytes: res.totalBytes ?? 0
                }), seconds));
                showFeedback(tgs('backup.backupSuccess', {
                    objects: res.uploadedObjects ?? 0,
                    bytes: res.totalBytes ?? 0
                }), 'success');
            }
            if (res.dataVersion) setBackupDataVersion(res.dataVersion);
        } catch (err) {
            setBackupStatus(err.message);
            showFeedback(tgs('backup.backupFailed', { message: err.message }), 'error');
        } finally {
            setBackupBusyMode(null);
        }
    };

    const handleBackupNow = () => runBackup(undefined);

    // Conflict-modal actions (owner ruling 2026-10-17).
    const handleConflictPushMine = () => {
        setBackupConflict(null);
        runBackup('overwrite');
    };
    const handleConflictPullTheirs = () => {
        setBackupConflict(null);
        handleRestoreBackup();
    };
    const handleConflictCancel = () => setBackupConflict(null);

    const handleProbeBackup = async () => {
        setBackupBusyMode('probe');
        backupStartedAtRef.current = Date.now();
        setBackupStatus('');
        try {
            const st = await probeBackupTarget(buildBackupTarget());
            if (st?.available) {
                setBackupStatus(tgs('backup.probeOk', { detail: st.account || st.detail || tgs('backup.probeDetailOk') }));
            } else {
                setBackupStatus(tgs('backup.probeFailed', { message: st?.detail || tgs('backup.probeDetailUnavailable') }));
            }
        } catch (err) {
            setBackupStatus(tgs('backup.probeFailed', { message: err.message }));
        } finally {
            setBackupBusyMode(null);
        }
    };

    const handleRestoreBackup = async () => {
        if (!backupRecoveryCode.trim()) {
            showModal(tgs('backup.recoveryCodeRequired'));
            return;
        }
        setBackupBusyMode('restore');
        backupStartedAtRef.current = Date.now();
        setBackupStatus('');
        try {
            const res = await restoreBackupArtifact({ target: buildBackupTarget(), recoveryCode: backupRecoveryCode.trim() });
            const seconds = backupElapsedSeconds();
            setBackupStatus(withBackupDuration(tgs('backup.restoreSuccess', { rows: res.dbRows ?? 0, dir: res.dataDir || '' }), seconds));
            showFeedback(tgs('backup.restoreSuccess', { rows: res.dbRows ?? 0, dir: res.dataDir || '' }), 'success');
        } catch (err) {
            setBackupStatus(err.message);
            showFeedback(tgs('backup.restoreFailed', { message: err.message }), 'error');
        } finally {
            setBackupBusyMode(null);
        }
    };

    // Split themes
    const officialThemes = useMemo(() => themes.filter(t => OFFICIAL_THEME_IDS.includes(t.id)), [themes]);
    const otherThemes = useMemo(() => themes.filter(t => !OFFICIAL_THEME_IDS.includes(t.id)), [themes]);

    useEffect(() => {
        LogDebug(JSON.stringify(generalSettings));
        setInitialValues();
        listThemes().then(setThemes).catch(err => {
            console.error("Failed to load themes:", err);
        });
    }, []);

    // Apply the font scale to the whole document whenever the choice changes.
    // The initial value is already resolved from storage/config above, so this
    // only ever persists a real user choice — it can no longer clobber the
    // stored preference on mount.
    useEffect(() => {
        applyFontScale(fontScale);
    }, [fontScale]);

    // --- Helpers for t() keys using namespace ---
    const tgs = (key, opts) => t(`generalSettings:${key}`, opts);
    const tc = (key, opts) => t(`common:${key}`, opts);

    return (
        <div className="flex flex-col min-h-full">
            {/* View Header */}
            <PageHeader
                title={tgs('header.title')}
                subtitle={tgs('header.subtitle')}
                actions={(
                    <button
                        onClick={() => setShowDeviceManagementModal(true)}
                        className="btn-primary flex items-center gap-2 flex-shrink-0">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
                        </svg>
                        {tgs('buttons.manageDevices')}
                    </button>
                )}
            />

            {/* Feedback Toast */}
            {feedbackMessage && (
                <div className={`mx-6 mt-4 px-4 py-3 rounded-xl text-sm font-medium flex items-center gap-2 ${
                    feedbackType === 'success'
                        ? 'bg-green-500/10 border border-green-500/30 text-green-400'
                        : 'bg-red-500/10 border border-red-500/30 text-red-400'
                }`}>
                    {feedbackType === 'success' ? (
                        <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                        </svg>
                    ) : (
                        <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                    )}
                    {feedbackMessage}
                </div>
            )}

            <div className="flex-1 p-6 pb-24 space-y-8 max-w-7xl">
                {/* Sub-tab bar — splits the former single long scroll into
                    scannable groups. Save/Reset (sticky, bottom) still persist
                    every sub-tab at once. */}
                <div className="flex flex-wrap gap-6 border-b border-white/5">
                    {SUB_TABS.map((tab) => {
                        const active = activeSection === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => setActiveSection(tab.id)}
                                style={active ? { color: 'var(--color-accent-primary)' } : undefined}
                                className={`-mb-px px-1 py-2 text-sm transition-all whitespace-nowrap border-b-2 ${
                                    active
                                        ? 'font-semibold border-[var(--color-accent-primary)]'
                                        : 'text-text-muted border-transparent hover:text-text-primary'
                                }`}
                            >
                                {t(tab.labelKey)}
                            </button>
                        );
                    })}
                </div>

                {/* ── Sub-tab: General ─────────────────────────────────── */}
                {/* Interface Mode Section — progressive disclosure switch */}
                {activeSection === 'general' && (
                <section className="animate-in fade-in slide-in-from-bottom-2 duration-500">
                    <h2 className="text-lg font-bold text-text-primary pb-2 mb-6 flex items-center gap-3">
                        <span className="text-gradient-primary">{t('uiMode:sectionTitle')}</span>
                    </h2>
                    <div className="card p-5" data-tutorial-id="ui-mode-switch">
                        <p className="text-[11px] text-text-muted mb-4">{t('uiMode:sectionDescription')}</p>
                        {/* Compact switch — each mode's explanation lives in a
                            themed tooltip so the row itself stays clean. */}
                        <div className="flex flex-wrap gap-1">
                            {UI_MODES.map((m) => {
                                const active = uiMode === m.id;
                                return (
                                    <Tooltip key={m.id} content={t(m.descriptionKey)}>
                                        <button
                                            type="button"
                                            onClick={() => handleModeSelect(m.id)}
                                            style={active ? { color: 'var(--color-accent-primary)' } : undefined}
                                            className={`settings-option-chip px-3 py-1.5 rounded-md text-xs whitespace-nowrap ${
                                                active
                                                    ? 'settings-option-chip-active font-bold'
                                                    : 'text-text-muted hover:text-text-primary'
                                            }`}
                                        >
                                            {t(m.labelKey)}
                                        </button>
                                    </Tooltip>
                                );
                            })}
                        </div>
                    </div>
                </section>
                )}

                {/* Application & Cloud Section */}
                {activeSection === 'general' && (
                <section className="animate-in fade-in slide-in-from-bottom-2 duration-500">
                    <h2 className="text-lg font-bold text-text-primary pb-2 mb-6 flex items-center gap-3">
                        <span className="text-gradient-primary">{tgs('sections.appAndCloud')}</span>
                    </h2>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-10 gap-y-4">
                        {/* Left Column: Input Fields — filesystem paths are a
                            power-user concern, hidden in Simple mode. */}
                        {isModeAllowed(uiMode, 'pro') && (
                        <div className="space-y-4">
                            <div className="flex items-center w-full">
                                <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                    {tgs('fields.workingDir.label')}
                                    <SettingsTooltip tooltipIndex={1} tooltipVisible={() => tooltipVisible}
                                        setTooltipVisible={setTooltipVisible}>
                                        {tgs('fields.workingDir.tooltip')}
                                    </SettingsTooltip>
                                </label>
                                <div className="w-2/3 px-3">
                                    <input type="text" name="workingDir" className="input-field w-full"
                                        placeholder="Path to working directory" value={workingDir}
                                        onChange={(e) => setWorkingDir(e.target.value)}
                                        onBlur={(e) => validateWorkingDir(e.target.value)} />
                                </div>
                            </div>
                            <div className="flex items-center w-full">
                                <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                    {tgs('fields.dataDir.label')}
                                    <SettingsTooltip tooltipIndex={101} tooltipVisible={() => tooltipVisible}
                                        setTooltipVisible={setTooltipVisible}>
                                        {tgs('fields.dataDir.tooltip')}
                                    </SettingsTooltip>
                                </label>
                                <div className="w-2/3 px-3">
                                    <input type="text" name="dataDir" className="input-field w-full"
                                        placeholder="Path to data directory" value={dataDir}
                                        onChange={(e) => setDataDir(e.target.value)}
                                        onBlur={(e) => validateDataDir(e.target.value)} />
                                </div>
                            </div>
                            <div className="flex items-center w-full">
                                <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                    {tgs('fields.databaseFile.label')}
                                    <SettingsTooltip tooltipIndex={102} tooltipVisible={() => tooltipVisible}
                                        setTooltipVisible={setTooltipVisible}>
                                        {tgs('fields.databaseFile.tooltip')}
                                    </SettingsTooltip>
                                </label>
                                <div className="w-2/3 px-3">
                                    <input type="text" name="databaseFileName" className="input-field w-full"
                                        placeholder="e.g. data.sqlite" value={databaseFileName}
                                        onChange={(e) => setDatabaseFileName(e.target.value)}
                                        onBlur={(e) => validateDatabaseFileName(e.target.value)} />
                                </div>
                            </div>
                        </div>
                        )}

                        {/* Right Column: Toggles */}
                        <div className="space-y-4">
                            <div className="flex items-center gap-3 px-3 cursor-pointer group" onClick={() => setConfirmEvents(!confirmEvents)}>
                                <Toggle checked={confirmEvents} onChange={(e) => setConfirmEvents(e.target.checked)} />
                                <div className="flex flex-col">
                                    <div className="flex items-center gap-2">
                                        <span className="text-sm font-medium text-text-primary group-hover:text-accent-primary transition-colors">{tgs('fields.confirmEvents.label')}</span>
                                        <SettingsTooltip tooltipIndex={5} tooltipVisible={() => tooltipVisible} setTooltipVisible={setTooltipVisible}>
                                            {tgs('fields.confirmEvents.tooltip')}
                                            <br /><span className="opacity-70 mt-1 block italic font-normal text-[11px]">{tgs('fields.confirmEvents.tooltipDebug')}</span>
                                        </SettingsTooltip>
                                    </div>
                                    <span className="text-xs text-text-muted">{tgs('fields.confirmEvents.description')}</span>
                                </div>
                            </div>
                            <div className="flex items-center gap-3 px-3 cursor-pointer group" onClick={() => setLogFile(!logFile)}>
                                <Toggle checked={logFile} onChange={(e) => setLogFile(e.target.checked)} />
                                <div className="flex flex-col">
                                    <div className="flex items-center gap-2">
                                        <span className="text-sm font-medium text-text-primary group-hover:text-accent-primary transition-colors">{tgs('fields.logFile.label')}</span>
                                        <SettingsTooltip tooltipIndex={6} tooltipVisible={() => tooltipVisible} setTooltipVisible={setTooltipVisible}>
                                            {tgs('fields.logFile.tooltip')}
                                            <br /><span className="opacity-70 mt-1 block italic font-normal text-[11px]">{tgs('fields.logFile.tooltipRestart')}</span>
                                        </SettingsTooltip>
                                    </div>
                                    <span className="text-xs text-text-muted">{tgs('fields.logFile.description')}</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Local AI (Docker) — status + one-click start for the
                        local inference service, plus optional response-style
                        presets. Lives here rather than in Chat so the chat
                        screen stays clean. */}
                    <div className="card p-5 mt-4">
                        <h3 className="text-sm font-bold text-text-primary mb-3">
                            {t('chat:localAI.title')}
                        </h3>
                        <LocalAISetupCard />
                    </div>
                </section>
                )}

                {/* Soulbits Cloud Account Section (plan 7-15) */}
                {activeSection === 'general' && <CloudAccountCard />}

                {/* Network & Infrastructure Section — ports and buffer tuning
                    are hidden in Simple mode. */}
                {activeSection === 'general' && isModeAllowed(uiMode, 'pro') && (
                <section className="animate-in fade-in slide-in-from-bottom-2 duration-500 delay-75">
                    <h2 className="text-lg font-bold text-text-primary pb-2 mb-6 flex items-center gap-3">
                        <span className="text-gradient-primary">{tgs('sections.network')}</span>
                    </h2>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-10 gap-y-4">
                        <div className="flex items-center w-full">
                            <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                {tgs('fields.connectionPort.label')}
                                <SettingsTooltip tooltipIndex={7} tooltipVisible={() => tooltipVisible} setTooltipVisible={setTooltipVisible}>
                                    {tgs('fields.connectionPort.tooltip')}
                                </SettingsTooltip>
                            </label>
                            <div className="w-2/3 px-3">
                                <NumberStepper name="port" className="w-full"
                                    placeholder="Enter port number" value={port}
                                    onChange={(e) => setPort(parseInt(e.target.value) || -1)}
                                    onBlur={(e) => validatePort(parseInt(e.target.value) || -1)} />
                            </div>
                        </div>
                        <div className="flex items-center w-full">
                            <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                {tgs('fields.websocketBuffer.label')}
                                <SettingsTooltip tooltipIndex={8} tooltipVisible={() => tooltipVisible} setTooltipVisible={setTooltipVisible}>
                                    {tgs('fields.websocketBuffer.tooltip')}
                                    <br /><span className="opacity-70 mt-1 block italic font-normal text-[11px]">{tgs('fields.websocketBuffer.tooltipFix')}</span>
                                </SettingsTooltip>
                            </label>
                            <div className="w-2/3 px-3">
                                <NumberStepper name="clientConnectionBuffer" className="w-full"
                                    placeholder="Buffer size" value={clientConnectionBuffer}
                                    onChange={(e) => setClientConnectionBuffer(parseInt(e.target.value) || -1)}
                                    onBlur={(e) => validateClientConnectionBuffer(parseInt(e.target.value) || -1)} />
                            </div>
                        </div>
                        <div className="flex items-center w-full">
                            <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                {tgs('fields.wssPort.label')}
                                <SettingsTooltip tooltipIndex={9} tooltipVisible={() => tooltipVisible} setTooltipVisible={setTooltipVisible}>
                                    {tgs('fields.wssPort.tooltip')}
                                </SettingsTooltip>
                            </label>
                            <div className="w-2/3 px-3">
                                <NumberStepper name="wssPort" className="w-full"
                                    placeholder="Enter WSS port number" value={wssPort}
                                    disabled={singlePort}
                                    onChange={(e) => setWssPort(parseInt(e.target.value) || -1)}
                                    onBlur={(e) => validateWssPort(parseInt(e.target.value) || -1)} />
                            </div>
                        </div>
                        <div className="flex items-center gap-3 px-3 cursor-pointer group" onClick={() => setSinglePort(!singlePort)}>
                            <Toggle checked={singlePort} onChange={(e) => setSinglePort(e.target.checked)} />
                            <div className="flex flex-col">
                                <div className="flex items-center gap-2">
                                    <span className="text-sm font-medium text-text-primary group-hover:text-accent-primary transition-colors">{tgs('fields.singlePort.label')}</span>
                                    <SettingsTooltip tooltipIndex={10} tooltipVisible={() => tooltipVisible} setTooltipVisible={setTooltipVisible}>
                                        {tgs('fields.singlePort.tooltip')}
                                        <br /><span className="opacity-70 mt-1 block italic font-normal text-[11px]">{tgs('fields.singlePort.tooltipTunnel')}</span>
                                    </SettingsTooltip>
                                </div>
                                <span className="text-xs text-text-muted">{tgs('fields.singlePort.description')}</span>
                            </div>
                        </div>
                    </div>
                </section>
                )}

                {/* Theme Selector Section */}
                {activeSection === 'appearance' && (
                <section className="animate-in fade-in slide-in-from-bottom-2 duration-500 delay-150">
                    <h2 className="text-lg font-bold text-text-primary pb-2 mb-6 flex items-center gap-3">
                        <span className="text-gradient-primary">{tgs('sections.appearance')}</span>
                    </h2>
                    <div className="mb-6">
                        <h3 className="text-sm font-semibold text-text-secondary uppercase tracking-wider mb-3 flex items-center gap-2">
                            <svg className="w-3.5 h-3.5 text-accent-primary" fill="currentColor" viewBox="0 0 20 20">
                                <path fillRule="evenodd" d="M6.267 3.455a3.066 3.066 0 001.745-.723 3.066 3.066 0 013.976 0 3.066 3.066 0 001.745.723 3.066 3.066 0 012.812 2.812c.051.643.304 1.254.723 1.745a3.066 3.066 0 010 3.976 3.066 3.066 0 00-.723 1.745 3.066 3.066 0 01-2.812 2.812 3.066 3.066 0 00-1.745.723 3.066 3.066 0 01-3.976 0 3.066 3.066 0 00-1.745-.723 3.066 3.066 0 01-2.812-2.812 3.066 3.066 0 00-.723-1.745 3.066 3.066 0 010-3.976 3.066 3.066 0 00.723-1.745 3.066 3.066 0 012.812-2.812zm7.44 5.252a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                            </svg>
                            {tgs('themes.official')}
                        </h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                            {officialThemes.map((theme) => (
                                <div key={theme.id} onClick={() => switchTheme(theme.id)}
                                    className={`card p-3 min-h-[4.5rem] cursor-pointer transition-all duration-200 group relative ${currentTheme === theme.id
                                        ? 'border-accent-primary ring-1 ring-accent-primary bg-background-elevated shadow-lg shadow-accent-primary/10'
                                        : 'hover:border-white/10 hover:bg-background-hover'}`}>
                                    <div className="flex items-center gap-3">
                                        <div className="w-8 h-8 rounded-full border border-white/10 flex items-center justify-center overflow-hidden flex-shrink-0"
                                            style={{ background: theme.colors.background.base }}>
                                            <div className="w-full h-1/2 mt-auto" style={{ background: theme.colors.accent.primary }} />
                                        </div>
                                        <div className="flex-1 overflow-hidden">
                                            <h4 className={`font-bold text-sm truncate ${currentTheme === theme.id ? 'text-accent-primary' : 'text-text-primary group-hover:text-accent-primary transition-colors'}`}>
                                                {theme.name}
                                            </h4>
                                            <p className="text-[11px] font-medium text-text-muted truncate">{theme.description}</p>
                                        </div>
                                        {currentTheme === theme.id && (
                                            <div className="text-accent-primary flex-shrink-0">
                                                <svg className="w-5 h-5 drop-shadow-sm" fill="currentColor" viewBox="0 0 20 20">
                                                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                                                </svg>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                    {otherThemes.length > 0 && (
                        <div>
                            <h3 className="text-sm font-semibold text-text-secondary uppercase tracking-wider mb-3 flex items-center gap-2">
                                <svg className="w-3.5 h-3.5 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21a4 4 0 01-4-4V5a2 2 0 012-2h4a2 2 0 012 2v12a4 4 0 01-4 4zm0 0h12a2 2 0 002-2v-4a2 2 0 00-2-2h-2.343M11 7.343l1.657-1.657a2 2 0 012.828 0l2.829 2.829a2 2 0 010 2.828l-8.486 8.485M7 17h.01" />
                                </svg>
                                {tgs('themes.more')}
                            </h3>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                                {otherThemes.map((theme) => (
                                    <div key={theme.id} onClick={() => switchTheme(theme.id)}
                                        className={`card p-3 min-h-[4.5rem] cursor-pointer transition-all duration-200 group relative ${currentTheme === theme.id
                                            ? 'border-accent-primary ring-1 ring-accent-primary bg-background-elevated shadow-lg shadow-accent-primary/10'
                                            : 'hover:border-white/10 hover:bg-background-hover'}`}>
                                        <div className="flex items-center gap-3">
                                            <div className="w-8 h-8 rounded-full border border-white/10 flex items-center justify-center overflow-hidden flex-shrink-0"
                                                style={{ background: theme.colors.background.base }}>
                                                <div className="w-full h-1/2 mt-auto" style={{ background: theme.colors.accent.primary }} />
                                            </div>
                                            <div className="flex-1 overflow-hidden">
                                                <h4 className={`font-bold text-sm truncate ${currentTheme === theme.id ? 'text-accent-primary' : 'text-text-primary group-hover:text-accent-primary transition-colors'}`}>
                                                    {theme.name}
                                                </h4>
                                                <p className="text-[11px] font-medium text-text-muted truncate">{theme.description}</p>
                                            </div>
                                            {currentTheme === theme.id && (
                                                <div className="text-accent-primary flex-shrink-0">
                                                    <svg className="w-5 h-5 drop-shadow-sm" fill="currentColor" viewBox="0 0 20 20">
                                                        <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                                                    </svg>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </section>
                )}

                {/* UI Personalization Section */}
                {activeSection === 'appearance' && (
                <section className="animate-in fade-in slide-in-from-bottom-2 duration-500 delay-175">
                    <h2 className="text-lg font-bold text-text-primary pb-2 mb-6 flex items-center gap-3">
                        <span className="text-gradient-primary">{tgs('sections.uiPersonalization')}</span>
                    </h2>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-10 gap-y-4">
                        <div className="flex items-center w-full">
                            <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                {tgs('fields.fontScale.label')}
                                <SettingsTooltip tooltipIndex={20} tooltipVisible={() => tooltipVisible} setTooltipVisible={setTooltipVisible}>
                                    {tgs('fields.fontScale.tooltip')}
                                </SettingsTooltip>
                            </label>
                            <div className="w-2/3 px-3">
                                <ThemedSelect value={fontScale} onChange={setFontScale}
                                    options={FONT_SCALE_OPTIONS.map((opt) => ({ value: opt.value, label: t(opt.labelKey) }))} />
                            </div>
                        </div>
                        <div className="flex items-center w-full">
                            <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                {tgs('fields.appLanguage.label')}
                                <SettingsTooltip tooltipIndex={21} tooltipVisible={() => tooltipVisible} setTooltipVisible={setTooltipVisible}>
                                    {tgs('fields.appLanguage.tooltip')}
                                </SettingsTooltip>
                            </label>
                            <div className="w-2/3 px-3">
                                <ThemedSelect value={appLanguage} onChange={handleAppLanguageChange}
                                    options={[{ value: 'en', label: t('generalSettings:fields.appLanguage.options.en') }]} />
                            </div>
                        </div>
                        <div className="flex items-center w-full">
                            <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                {tgs('fields.numberFormat.label')}
                                <SettingsTooltip tooltipIndex={22} tooltipVisible={() => tooltipVisible} setTooltipVisible={setTooltipVisible}>
                                    {tgs('fields.numberFormat.tooltip')}
                                </SettingsTooltip>
                            </label>
                            <div className="w-2/3 px-3">
                                <ThemedSelect value={numberFormat} onChange={setNumberFormat}
                                    options={NUMBER_FORMAT_OPTIONS.map((opt) => ({ value: opt.value, label: t(opt.labelKey) }))} />
                            </div>
                        </div>
                    </div>
                    <div className="card p-4 mt-4">
                        <div className="flex items-center justify-between cursor-pointer group" onClick={() => setBgEnabled(!dynamicBackground)}>
                            <div className="flex items-center gap-4">
                                <svg className="w-5 h-5 text-accent-primary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                                </svg>
                                <div>
                                    <h3 className="text-sm font-bold text-text-primary group-hover:text-accent-primary transition-colors">{tgs('fields.dynamicBackground.label')}</h3>
                                    <p className="text-[11px] text-text-muted">{tgs('fields.dynamicBackground.description')}</p>
                                </div>
                            </div>
                            <Toggle checked={dynamicBackground} onChange={(e) => setBgEnabled(e.target.checked)} />
                        </div>

                        {/* Variant picker — horizontal segmented control, text only */}
                        {dynamicBackground && (
                            <div className="mt-4 pt-4 border-t border-white/5">
                                <p className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider mb-3">
                                    {tgs('fields.dynamicBackground.variantsLabel')}
                                </p>
                                <div className="flex flex-wrap gap-1">
                                    {BACKGROUND_VARIANTS.map((v) => {
                                        const active = bgVariant === v.id;
                                        return (
                                            <button
                                                key={v.id}
                                                type="button"
                                                onClick={() => setBgVariant(v.id)}
                                                style={active ? { color: 'var(--color-accent-primary)' } : undefined}
                                                className={`settings-option-chip px-3 py-1.5 rounded-md text-xs whitespace-nowrap ${
                                                    active
                                                        ? 'settings-option-chip-active font-bold'
                                                        : 'text-text-muted hover:text-text-primary'
                                                }`}
                                            >
                                                {t(v.labelKey)}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* Mouse Aura — standalone cursor-following glow, works on every variant */}
                        <div className="mt-4 pt-4 border-t border-white/5">
                            <div className="flex items-center justify-between cursor-pointer group" onClick={() => setBgAura(!bgAura)}>
                                <div className="flex items-center gap-3">
                                    <div className="flex items-center gap-4">
                                        <svg className="w-5 h-5 text-accent-primary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 15l-2 5L9 9l11 4-5 2zm0 0l5 5M7.188 2.239l.777 2.897M5.136 7.965l-2.898-.777M13.95 4.05l-2.122 2.122m-5.657 5.656l-2.12 2.122" />
                                        </svg>
                                        <div>
                                            <h3 className="text-sm font-bold text-text-primary group-hover:text-accent-primary transition-colors">{tgs('fields.dynamicBackground.auraLabel')}</h3>
                                            <p className="text-[11px] text-text-muted">{tgs('fields.dynamicBackground.auraDescription')}</p>
                                        </div>
                                    </div>
                                </div>
                                <Toggle checked={bgAura} onChange={(e) => setBgAura(e.target.checked)} />
                            </div>

                            {/* Aura style picker — horizontal segmented control, text only */}
                            {bgAura && (
                                <div className="mt-4 pt-4 border-t border-white/5">
                                    <p className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider mb-3">
                                        {tgs('fields.dynamicBackground.auraStylesLabel')}
                                    </p>
                                    <div className="flex flex-wrap gap-1">
                                        {AURA_STYLES.map((s) => {
                                            const active = bgAuraStyle === s.id;
                                            return (
                                                <button
                                                    key={s.id}
                                                    type="button"
                                                    onClick={() => setBgAuraStyle(s.id)}
                                                    style={active ? { color: 'var(--color-accent-primary)' } : undefined}
                                                    className={`settings-option-chip px-3 py-1.5 rounded-md text-xs whitespace-nowrap ${
                                                        active
                                                            ? 'settings-option-chip-active font-bold'
                                                            : 'text-text-muted hover:text-text-primary'
                                                    }`}
                                                >
                                                    {t(s.labelKey)}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </section>
                )}

                {/* Avatars Section — user-level "avatars off" (avatar feature
                    phase 3-2). It is the documented way back when the mode pill
                    is hidden, which is why it lives in settings rather than in
                    the chat surface. */}
                {activeSection === 'appearance' && (
                <section className="animate-in fade-in slide-in-from-bottom-2 duration-500 delay-200">
                    <h2 className="text-lg font-bold text-text-primary pb-2 mb-6 flex items-center gap-3">
                        <span className="text-gradient-primary">{t('avatar:settings.sectionTitle')}</span>
                    </h2>
                    <div className="card p-4 cursor-pointer group" onClick={() => setAvatarsOff(!avatarsOff)}>
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-4">
                                <svg className="w-5 h-5 text-accent-primary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                                </svg>
                                <div>
                                    <h3 className="text-sm font-bold text-text-primary group-hover:text-accent-primary transition-colors">
                                        {t('avatar:settings.avatarsOff.label')}
                                    </h3>
                                    <p className="text-[11px] text-text-muted">
                                        {t('avatar:settings.avatarsOff.description')}
                                    </p>
                                </div>
                            </div>
                            <Toggle checked={avatarsOff} onChange={(e) => setAvatarsOff(e.target.checked)} />
                        </div>
                    </div>
                </section>
                )}

                {/* Updates Section — auto-update internals are hidden in Simple mode. */}
                {activeSection === 'general' && isModeAllowed(uiMode, 'pro') && (
                <section className="animate-in fade-in slide-in-from-bottom-2 duration-500 delay-200">
                    <h2 className="text-lg font-bold text-text-primary pb-2 mb-6 flex items-center gap-3">
                        <span className="text-gradient-primary">{tgs('sections.updates')}</span>
                    </h2>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-10 gap-y-4">
                        <div className="flex items-center w-full">
                            <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                {tgs('fields.autoUpdate.label')}
                                <SettingsTooltip tooltipIndex={24} tooltipVisible={() => tooltipVisible} setTooltipVisible={setTooltipVisible}>
                                    {tgs('fields.autoUpdate.tooltip')}
                                    <br /><span className="opacity-70 mt-1 block italic font-normal text-[11px]">{tgs('fields.autoUpdate.tooltipNotify')}</span>
                                </SettingsTooltip>
                            </label>
                            <div className="w-2/3 px-3">
                                <ThemedSelect value={autoUpdate} onChange={setAutoUpdate}
                                    options={AUTO_UPDATE_OPTIONS.map((opt) => ({ value: opt.value, label: t(opt.labelKey) }))} />
                            </div>
                        </div>
                    </div>
                </section>
                )}

                {/* Notifications Section */}
                {activeSection === 'notifications' && (
                <section className="animate-in fade-in slide-in-from-bottom-2 duration-500 delay-225">
                    <h2 className="text-lg font-bold text-text-primary pb-2 mb-6 flex items-center gap-3">
                        <span className="text-gradient-primary">{tgs('sections.notifications')}</span>
                    </h2>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
                        <div className="card p-4 cursor-pointer group" onClick={() => setDesktopNotifications(!desktopNotifications)}>
                            <div className="flex items-start justify-between mb-2">
                                <svg className="w-4 h-4 text-accent-primary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                                </svg>
                                <Toggle checked={desktopNotifications} onChange={(e) => setDesktopNotifications(e.target.checked)} />
                            </div>
                            <h3 className="text-sm font-bold text-text-primary group-hover:text-accent-primary transition-colors">{tgs('fields.desktopNotifications.label')}</h3>
                            <p className="text-[11px] text-text-muted mt-0.5 leading-relaxed">{tgs('fields.desktopNotifications.description')}</p>
                        </div>
                        <div className="card p-4 cursor-pointer group" onClick={() => setNotificationBadges(!notificationBadges)}>
                            <div className="flex items-start justify-between mb-2">
                                <svg className="w-4 h-4 text-accent-primary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
                                </svg>
                                <Toggle checked={notificationBadges} onChange={(e) => setNotificationBadges(e.target.checked)} />
                            </div>
                            <h3 className="text-sm font-bold text-text-primary group-hover:text-accent-primary transition-colors">{tgs('fields.notificationBadges.label')}</h3>
                            <p className="text-[11px] text-text-muted mt-0.5 leading-relaxed">{tgs('fields.notificationBadges.description')}</p>
                        </div>
                        <div className="card p-4 cursor-pointer group" onClick={() => setNotificationSounds(!notificationSounds)}>
                            <div className="flex items-start justify-between mb-2">
                                <svg className="w-4 h-4 text-accent-primary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
                                </svg>
                                <Toggle checked={notificationSounds} onChange={(e) => setNotificationSounds(e.target.checked)} />
                            </div>
                            <h3 className="text-sm font-bold text-text-primary group-hover:text-accent-primary transition-colors">{tgs('fields.notificationSounds.label')}</h3>
                            <p className="text-[11px] text-text-muted mt-0.5 leading-relaxed">{tgs('fields.notificationSounds.description')}</p>
                        </div>
                    </div>
                    <div className="card p-5">
                        <div className="flex items-center gap-2 mb-4">
                            <svg className="w-4 h-4 text-accent-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
                            </svg>
                            <h3 className="text-sm font-bold text-text-secondary uppercase tracking-wider">{tgs('notify.about')}</h3>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            {[
                                { key: 'notifySystemUpdates', state: notifySystemUpdates, setter: setNotifySystemUpdates, iconD: 'M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15' },
                                { key: 'notifyConnectionAlerts', state: notifyConnectionAlerts, setter: setNotifyConnectionAlerts, iconD: 'M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.141 0M1.394 9.393c5.857-5.858 15.355-5.858 21.213 0' },
                                { key: 'notifyTaskCompletion', state: notifyTaskCompletion, setter: setNotifyTaskCompletion, iconD: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4' },
                            ].map(({ key, state, setter, iconD }) => (
                                <div key={key} className="card p-4 cursor-pointer group" onClick={() => setter(!state)}>
                                    <div className="flex items-start justify-between mb-2">
                                        <svg className="w-4 h-4 text-accent-primary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={iconD} />
                                        </svg>
                                        <Toggle checked={state} onChange={(e) => setter(e.target.checked)} />
                                    </div>
                                    <h3 className="text-sm font-bold text-text-primary group-hover:text-accent-primary transition-colors">{tgs(`fields.${key}.label`)}</h3>
                                    <p className="text-[11px] text-text-muted mt-0.5 leading-relaxed">{tgs(`fields.${key}.description`)}</p>
                                </div>
                            ))}
                        </div>
                    </div>
                </section>
                )}

                {/* Voice Input Section (Task 04-2). Runs a non-prompting
                    microphone check on open, so a user whose recording never
                    worked can find out why without touching the composer. */}
                {activeSection === 'voice' && <VoiceInputSettings />}

                {/* Sound & Audio Section */}
                {activeSection === 'appearance' && (
                <section className="animate-in fade-in slide-in-from-bottom-2 duration-500 delay-250">
                    <h2 className="text-lg font-bold text-text-primary pb-2 mb-6 flex items-center gap-3">
                        <span className="text-gradient-primary">{tgs('sections.soundAudio')}</span>
                    </h2>
                    <div className="card p-4 cursor-pointer group mb-4" onClick={() => setSoundEffects(!soundEffects)}>
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-4">
                                <svg className="w-5 h-5 text-accent-primary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
                                </svg>
                                <div>
                                    <h3 className="text-sm font-bold text-text-primary group-hover:text-accent-primary transition-colors">{tgs('fields.soundEffects.label')}</h3>
                                    <p className="text-[11px] text-text-muted">{tgs('fields.soundEffects.description')}</p>
                                </div>
                            </div>
                            <Toggle checked={soundEffects} onChange={(e) => setSoundEffects(e.target.checked)} />
                        </div>
                    </div>
                    <div className="card p-5">
                        <div className="flex items-center gap-4 mb-3">
                            <svg className="w-4 h-4 text-accent-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
                            </svg>
                            <span className="text-xs font-semibold text-text-secondary uppercase tracking-wider">{tgs('fields.volume.label')}</span>
                            <span className="ml-auto text-sm font-bold text-accent-primary tabular-nums">{tgs('fields.volume.value', { value: Math.round(soundVolume * 100) })}</span>
                        </div>
                        <div className="flex items-center gap-3">
                            <svg className="w-3.5 h-3.5 text-text-muted flex-shrink-0" fill="currentColor" viewBox="0 0 24 24">
                                <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0014 8.5v7a4.47 4.47 0 002.5-3.5z" />
                            </svg>
                            <div className="relative flex-1 h-6 flex items-center group/slider">
                                <div className="absolute inset-0 h-1.5 top-1/2 -translate-y-1/2 rounded-full bg-background-surface-translucent border border-border-glass" />
                                <div className="absolute inset-y-0 left-0 h-1.5 top-1/2 -translate-y-1/2 rounded-full bg-gradient-primary transition-all duration-150"
                                    style={{ width: `${soundVolume * 100}%` }} />
                                <input type="range" name="soundVolume" min="0" max="1" step="0.01" value={soundVolume}
                                    onChange={(e) => setSoundVolume(parseFloat(e.target.value))} className="volume-slider" />
                            </div>
                            <svg className="w-4 h-4 text-text-muted flex-shrink-0" fill="currentColor" viewBox="0 0 24 24">
                                <path d="M14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77zm-2 2.27v13l-5-4H3V9h4l5-3.5z" />
                            </svg>
                        </div>
                    </div>
                </section>
                )}

                {/* Data & Support Section */}
                {activeSection === 'dataSupport' && (
                <section className="animate-in fade-in slide-in-from-bottom-2 duration-500 delay-300">
                    <h2 className="text-lg font-bold text-text-primary pb-2 mb-6 flex items-center gap-3">
                        <span className="text-gradient-primary">{tgs('sections.dataSupport')}</span>
                    </h2>
                    <div className="flex flex-wrap items-center gap-3">
                        <button onClick={handleExportSettings} className="btn-secondary flex items-center gap-2">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                            </svg>
                            {tc('buttons.export')}
                        </button>
                        <button onClick={handleImportClick} className="btn-secondary flex items-center gap-2">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                            </svg>
                            {tc('buttons.import')}
                        </button>
                        <input ref={importFileRef} type="file" accept="application/json,.json" onChange={handleImportFile} className="hidden" />
                        <button onClick={handleReportBug} className="btn-secondary flex items-center gap-2">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4.5c-.77-.833-2.694-.833-3.464 0L3.34 16.5c-.77.833.192 2.5 1.732 2.5z" />
                            </svg>
                            {tc('buttons.reportBug')}
                        </button>
                    </div>
                </section>
                )}

                {/* Backup & Restore Section */}
                {activeSection === 'dataSupport' && (
                <section className="animate-in fade-in slide-in-from-bottom-2 duration-500 delay-275">
                    <h2 className="text-lg font-bold text-text-primary pb-2 mb-6 flex items-center gap-3">
                        <span className="text-gradient-primary">{tgs('sections.backupRestore')}</span>
                    </h2>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-10 gap-y-4">
                        {/* Left Column: Target picker + target fields */}
                        <div className="space-y-4">
                            <div className="flex items-center w-full">
                                <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                    {tgs('backup.targetLabel')}
                                </label>
                                <div className="w-2/3 px-3">
                                    <select className="input-field w-full" value={backupTargetType}
                                        onChange={(e) => setBackupTargetType(e.target.value)}>
                                        {backupTargets.filter(bt => bt.v1).map((bt) => (
                                            <option key={bt.type} value={bt.type}>{bt.label}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                            {backupTargetType === 'local-folder' && (
                                <>
                                    <div className="flex items-center w-full">
                                        <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                            {tgs('backup.destDirLabel')}
                                        </label>
                                        <div className="w-2/3 px-3 flex items-center gap-2">
                                            <input type="text" className="input-field flex-1" placeholder={tgs('backup.destDirPlaceholder')}
                                                value={backupDestDir} onChange={(e) => setBackupDestDir(e.target.value)} />
                                            <button type="button" onClick={() => setBackupBrowseOpen(true)}
                                                className="btn-secondary whitespace-nowrap flex-shrink-0">
                                                {tgs('backup.browse')}
                                            </button>
                                        </div>
                                    </div>
                                    {localFolderMissing && (
                                        <div className="flex w-full">
                                            <div className="w-1/3" />
                                            <div className="w-2/3 px-3 text-xs text-yellow-400">{tgs('backup.destDirRequired')}</div>
                                        </div>
                                    )}
                                </>
                            )}
                            {backupTargetType === 'webdav' && (
                                <>
                                    <div className="flex items-center w-full">
                                        <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                            {tgs('backup.baseUrlLabel')}
                                        </label>
                                        <div className="w-2/3 px-3">
                                            <input type="text" className="input-field w-full" placeholder={tgs('backup.baseUrlPlaceholder')}
                                                value={backupBaseUrl} onChange={(e) => setBackupBaseUrl(e.target.value)} />
                                        </div>
                                    </div>
                                    <div className="flex items-center w-full">
                                        <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                            {tgs('backup.usernameLabel')}
                                        </label>
                                        <div className="w-2/3 px-3">
                                            <input type="text" className="input-field w-full"
                                                value={backupUsername} onChange={(e) => setBackupUsername(e.target.value)} />
                                        </div>
                                    </div>
                                    <div className="flex items-center w-full">
                                        <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                            {tgs('backup.passwordLabel')}
                                        </label>
                                        <div className="w-2/3 px-3">
                                            <input type="password" className="input-field w-full"
                                                value={backupPassword} onChange={(e) => setBackupPassword(e.target.value)} />
                                        </div>
                                    </div>
                                </>
                            )}
                            {backupTargetType === 'soulbits-cloud' && (
                                <div className="px-3 text-xs space-y-1">
                                    {cloudSignedIn ? (
                                        <>
                                            <div className="text-text-secondary">
                                                {tgs('backup.cloudSignedInAs', { account: cloudAccount.email || cloudAccount.account_hint || '—' })}
                                            </div>
                                            <div className="text-text-muted">{tgs('backup.cloudQuotaNote')}</div>
                                        </>
                                    ) : (
                                        <div className="text-yellow-400">{tgs('backup.cloudSignInFirst')}</div>
                                    )}
                                </div>
                            )}
                            {backupTargetType !== 'local-folder' && backupTargetType !== 'webdav' && backupTargetType !== 'soulbits-cloud' && (
                                <div className="px-3 text-xs text-text-muted">{tgs('backup.otherTargetNote')}</div>
                            )}
                        </div>

                        {/* Right Column: Actions + recovery code + status */}
                        <div className="space-y-4">
                            <div className="flex flex-wrap items-center gap-3 px-3">
                                <button onClick={handleBackupNow} disabled={backupActionsDisabled} className="btn-primary flex items-center gap-2 disabled:opacity-50">
                                    {backupBusyMode === 'backup' && <BackupSpinner />}
                                    {backupBusyMode === 'backup' ? tgs('backup.busyBackup') : tgs('backup.backupNow')}
                                </button>
                                <button onClick={handleProbeBackup} disabled={backupActionsDisabled} className="btn-secondary flex items-center gap-2 disabled:opacity-50">
                                    {backupBusyMode === 'probe' && <BackupSpinner />}
                                    {backupBusyMode === 'probe' ? tgs('backup.busyProbe') : tgs('backup.probe')}
                                </button>
                            </div>
                            <div className="flex items-center w-full">
                                <label className="block text-sm font-medium text-text-secondary w-1/3 px-3">
                                    {tgs('backup.recoveryCodeLabel')}
                                </label>
                                <div className="w-2/3 px-3">
                                    <input type="text" className="input-field w-full"
                                        value={backupRecoveryCode} onChange={(e) => setBackupRecoveryCode(e.target.value)} />
                                </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-3 px-3">
                                <button onClick={handleRestoreBackup} disabled={backupActionsDisabled} className="btn-secondary flex items-center gap-2 disabled:opacity-50">
                                    {backupBusyMode === 'restore' && <BackupSpinner />}
                                    {backupBusyMode === 'restore' ? tgs('backup.busyRestore') : tgs('backup.restore')}
                                </button>
                            </div>
                            {backupBusyMode && (
                                <div className="px-3 text-xs text-text-secondary flex items-center gap-2">
                                    <BackupSpinner className="w-3 h-3" />
                                    <span>{tgs('backup.running', { seconds: backupElapsed })}</span>
                                </div>
                            )}
                            <div className="px-3 text-xs text-text-muted">
                                {tgs('backup.dataVersion')}: <span className="text-text-secondary">{backupDataVersion || '—'}</span>
                            </div>
                            {backupStatus && (
                                <div className="px-3 text-xs text-text-secondary">{backupStatus}</div>
                            )}
                        </div>
                    </div>
                </section>
                )}

                {/* Action Buttons — scroll with the page at the end of the settings form */}
                <div className="flex items-center justify-end gap-3 pt-4 pb-3 mt-2 border-t border-white/5">
                    <button onClick={setInitialValues} className="btn-secondary">
                        {tc('buttons.resetChanges')}
                    </button>
                    <button onClick={updateSettingValues} className="btn-primary">
                        {tc('buttons.saveSettings')}
                    </button>
                </div>
            </div>

            <ErrorDialog isOpen={isModalVisible} title="Invalid Input" message={modalMessage} onClose={() => setIsModalVisible(false)} />
            <ConfirmDialog isOpen={confirmModalVisible} title="Confirmation Required" message={confirmModalMessage}
                onConfirm={() => { setConfirmModalVisible(false); confirmModalYes(); }}
                onCancel={() => { setConfirmModalVisible(false); confirmModalNo(); }} />
            <ConfirmDialog
                isOpen={modeConfirmVisible}
                title={t('uiMode:confirm.title', { mode: t(UI_MODES.find((m) => m.id === pendingMode)?.labelKey || 'uiMode:modes.pro.label') })}
                message={t('uiMode:confirm.message')}
                confirmText={t('uiMode:confirm.confirmText')}
                cancelText={t('uiMode:confirm.cancelText')}
                onConfirm={() => { setModeConfirmVisible(false); applyMode(pendingMode); setPendingMode(null); }}
                onCancel={() => { setModeConfirmVisible(false); setPendingMode(null); }} />
            <DeviceManagementModal show={showDeviceManagementModal} onClose={() => setShowDeviceManagementModal(false)} />
            <BackupConflictModal
                isOpen={!!backupConflict}
                conflict={backupConflict}
                localFingerprint={localSyncFingerprint}
                busy={backupBusy}
                onPushMine={handleConflictPushMine}
                onPullTheirs={handleConflictPullTheirs}
                onCancel={handleConflictCancel}
            />
            <DirectoryBrowserModal
                isOpen={backupBrowseOpen}
                onClose={() => setBackupBrowseOpen(false)}
                onPathSelected={(selected) => setBackupDestDir(selected)}
                initialPath={backupDestDir}
            />
        </div>
    );
}

export default GeneralSettingsView;
