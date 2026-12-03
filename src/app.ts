import { TM_VERSION } from './core/version';
import { bindDomI18n, createI18n, detectLang } from './i18n';
import { createStepSound } from './ui/audio';
import { windowFor } from './ui/dom';
import { createAppController } from './ui/controller';
import { createNotificationLog } from './ui/notifications';
import { createHelpDialog, createTu4Dialog } from './ui/shell/dialogs';
import { queryAppDom } from './ui/shell/dom';
import { bindHistoryPanel } from './ui/shell/history-panel';
import { bindSettingsMenu, type SettingsMenu } from './ui/shell/settings-menu';
import { bindTheme, createSettingsStore } from './ui/shell/settings-store';
import { bindShortcuts } from './ui/shell/shortcuts';
import { bindSidePanels } from './ui/shell/sidepanels';
import { bindToolbar, type ToolbarView } from './ui/shell/toolbar';
import { loadState, saveProgram, saveTape } from './ui/storage';

export interface MountedApp {
  /** Detach all listeners, timers, observers, and storage subscriptions. */
  dispose(): void;
}

/**
 * Mount the full Turing machine emulator UI onto `doc` and return a handle
 * with a clean `dispose()` lifecycle.
 *
 * The document's own browsing context (`doc.defaultView`) supplies storage,
 * location, timers, observers, and global listeners, so mounting into an
 * iframe does not mutate the embedder's document or state. Documents without
 * a browsing context fall back to the ambient `window` (see `windowFor`).
 */
export function mountApp(doc: Document = document): MountedApp {
  const view = windowFor(doc);
  const saved = loadState(view);
  const settings = createSettingsStore(saved.settings, view);
  const i18n = createI18n(
    detectLang(
      view.location.search,
      settings.get().lang,
      view.navigator.languages ?? [view.navigator.language],
    ),
  );

  const dom = queryAppDom(doc);
  dom.version.textContent = `v${TM_VERSION}`;

  const abortController = new view.AbortController();
  const { signal } = abortController;

  const theme = bindTheme({
    root: doc.documentElement,
    themeButtons: dom.themeButtons,
    store: settings,
  });
  const sound = createStepSound(settings.get().sound, view);

  let toolbar: ToolbarView | null = null;
  let settingsMenu: SettingsMenu | null = null;

  const sidepanels = bindSidePanels({
    dom,
    settings,
    onLayoutChange: () => toolbar?.scheduleProgramOverflow(),
    signal,
  });

  const notifications = createNotificationLog({
    element: dom.log,
    i18n,
    onChange: (kind) => sidepanels.handleLogChange(kind),
  });

  const helpDialog = createHelpDialog({
    dom,
    onBeforeOpen: () => settingsMenu?.close(false),
    signal,
  });

  const tu4Dialog = createTu4Dialog({
    dom,
    i18n,
    onBeforeOpen: () => {
      settingsMenu?.close(false);
      helpDialog.close();
    },
    signal,
  });

  const initialSettings = settings.get();
  const controller = createAppController({
    i18n,
    notifications,
    initialSpeed: initialSettings.speed,
    initialMinSpeed: initialSettings.minSpeed,
    initialMaxSpeed: initialSettings.maxSpeed,
    elements: {
      programInput: dom.programInput,
      tapeInput: dom.tapeInput,
      programView: dom.programView,
      tapeView: dom.tapeView,
      log: dom.log,
      stats: dom.stats,
      controls: dom.controls,
    },
    onModeChange: (mode) => toolbar?.applyMode(mode),
    onRunStateChange: (state) => toolbar?.syncRunState(state),
    onProgramChange: (text) => saveProgram(text, view),
    onTapeChange: (text) => saveTape(text, view),
    onTu4Converted: (converted) => tu4Dialog.open(converted),
    onStepSound: () => sound.tick(),
  });

  toolbar = bindToolbar({
    doc,
    dom,
    i18n,
    controller,
    sound,
    settings,
    onSpeedChanged: () => settingsMenu?.syncSpeedControls(),
    signal,
  });

  const historyPanel = bindHistoryPanel({
    dom,
    i18n,
    controller,
    notifications,
    settings,
    onCloseSettings: () => settingsMenu?.close(false),
    onCloseHistoryDrawer: () => sidepanels.setHistoryOpen(false, false),
    onConfirmDeleteSettingChanged: () => settingsMenu?.syncConfirmDeleteControl(),
    signal,
  });

  settingsMenu = bindSettingsMenu({
    doc,
    dom,
    i18n,
    controller,
    sound,
    settings,
    theme,
    onToggleConfirmDelete: () => historyPanel.toggleConfirmDelete(),
    isConfirmDeleteEnabled: () => historyPanel.isConfirmDeleteEnabled,
    signal,
  });

  const activeToolbar = toolbar;
  const activeSettingsMenu = settingsMenu;

  bindShortcuts({
    doc,
    dom,
    controller,
    sound,
    isHelpOpen: () => helpDialog.isOpen,
    isBlockingDialogOpen: () => tu4Dialog.isOpen || historyPanel.isDeleteDialogOpen,
    isSettingsOpen: () => activeSettingsMenu.isOpen,
    isHistoryOpen: () => sidepanels.isHistoryOpen,
    isSidepanelOpen: () => sidepanels.isSidepanelOpen,
    openHelp: () => helpDialog.open(),
    closeSettings: (restoreFocus) => activeSettingsMenu.close(restoreFocus),
    closeHistoryDrawer: () => sidepanels.setHistoryOpen(false, false),
    closeSidepanelDrawer: () => sidepanels.setSidepanelOpen(false, false),
    saveSnapshot: () => historyPanel.createManualSnapshot(),
    signal,
  });

  const syncDynamicI18n = (): void => {
    activeSettingsMenu.syncSoundControl();
    activeSettingsMenu.syncConfirmDeleteControl();
    activeSettingsMenu.syncLangAria();
    helpDialog.render(i18n.help);
    historyPanel.syncLocalized();
    activeToolbar.syncRunToggleLabel();
    activeSettingsMenu.syncSpeedControls();
    activeToolbar.syncHint();
  };

  const unbindDomI18n = bindDomI18n(doc, i18n);
  syncDynamicI18n();
  const unsubscribeI18n = i18n.subscribe(syncDynamicI18n);

  // Hydrate saved draft and initialize toolbar state.
  controller.hydrate(saved.program, saved.tape);
  historyPanel.resetBaseline(dom.programInput.value, dom.tapeInput.value);
  activeToolbar.syncRunState({
    isRunning: false,
    isAutoRunning: false,
    canStepForward: false,
    canStepBack: false,
    canAutoRun: false,
    canRestart: false,
    speed: controller.currentSpeed,
  });

  // Bookmarks landing on `#help` open the in-app help dialog.
  if (view.location.hash === '#help') helpDialog.open();

  let disposed = false;
  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      abortController.abort();
      unsubscribeI18n();
      unbindDomI18n();
      controller.dispose();
      notifications.dispose();
      historyPanel.dispose();
      tu4Dialog.dispose();
      sound.dispose();
      theme.dispose();
    },
  };
}
