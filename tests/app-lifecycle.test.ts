// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountApp } from '../src/app';
import type { BrowserWindow } from '../src/ui/dom';
import { debounce } from '../src/ui/dom';
import { AUTOSAVE_INTERVAL_MS, SNAPSHOTS_STORAGE_KEY } from '../src/ui/history';
import {
  bindTheme,
  createSettingsStore,
  resolveEffectiveTheme,
} from '../src/ui/shell/settings-store';
import { setupAppDom, teardownAppDom, type MockMql } from './helpers/dom-fixture';

describe('mountApp lifecycle & shell modules', () => {
  let mql: MockMql;

  beforeEach(() => {
    mql = setupAppDom(false);
  });

  afterEach(() => {
    teardownAppDom();
  });

  it('detaches all listeners, timers, and observers on dispose() and allows clean remounting', () => {
    vi.useFakeTimers();
    const app1 = mountApp(document);

    const programInput = document.querySelector<HTMLTextAreaElement>('#input-program')!;
    const settingsBtn = document.querySelector<HTMLButtonElement>('#btn-settings')!;
    const settingsMenu = document.querySelector<HTMLElement>('#settings-menu')!;
    const helpDialog = document.querySelector<HTMLDialogElement>('#help-dialog')!;
    const historyList = document.querySelector<HTMLUListElement>('#history-list')!;

    // Verify mounted app responds to clicks and shortcuts
    settingsBtn.click();
    expect(settingsMenu.hidden).toBe(false);
    settingsBtn.click();
    expect(settingsMenu.hidden).toBe(true);

    // Trigger pending debounced save + autosave timer before disposing
    programInput.value = '0, ,#,0';
    programInput.dispatchEvent(new Event('input', { bubbles: true }));

    // Dispose cleanly (and verify idempotency)
    app1.dispose();
    app1.dispose();

    // matchMedia listener was removed
    expect(mql.removeEventListener).toHaveBeenCalledTimes(1);

    // Debounced draft save & 5-minute autosave timer were cancelled
    vi.advanceTimersByTime(AUTOSAVE_INTERVAL_MS + 1000);
    expect(window.localStorage.getItem(SNAPSHOTS_STORAGE_KEY)).toBeNull();

    // Global shortcuts, clicks, and cross-tab storage events no longer fire
    settingsBtn.click();
    expect(settingsMenu.hidden).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', bubbles: true }));
    expect(helpDialog.open).toBe(false);
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }),
    );
    expect(window.localStorage.getItem(SNAPSHOTS_STORAGE_KEY)).toBeNull();

    window.dispatchEvent(new Event('beforeunload'));
    expect(window.localStorage.getItem(SNAPSHOTS_STORAGE_KEY)).toBeNull();

    window.localStorage.setItem(
      SNAPSHOTS_STORAGE_KEY,
      JSON.stringify([
        {
          id: 'ext-after-dispose',
          kind: 'manual',
          createdAt: 1000,
          customName: 'Ignored after dispose',
          program: '0, ,#,0',
          tape: '',
        },
      ]),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: SNAPSHOTS_STORAGE_KEY }));
    expect(historyList.children).toHaveLength(0);

    // Remounting works cleanly without duplicated handlers (Ctrl+S creates exactly 1 snapshot)
    window.localStorage.clear();
    const app2 = mountApp(document);
    programInput.value = '0, ,>,0';
    programInput.dispatchEvent(new Event('input', { bubbles: true }));
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }),
    );
    expect(historyList.children).toHaveLength(1);

    // Even dynamically rendered snapshot item buttons stop responding after dispose()
    const deleteDialog = document.querySelector<HTMLDialogElement>('#delete-snapshot-dialog')!;
    const itemDeleteBtn = historyList.querySelector<HTMLButtonElement>('.snapshot-action--delete')!;
    app2.dispose();
    itemDeleteBtn.click();
    expect(deleteDialog.open).toBe(false);
  });

  it('scopes DOM and mode state to the document passed to mountApp()', () => {
    const markup = document.body.innerHTML;
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);

    try {
      const frameDoc = iframe.contentDocument;
      const frameWindow = iframe.contentWindow as BrowserWindow | null;
      if (frameDoc === null || frameWindow === null) {
        throw new Error('jsdom iframe did not create a browsing context');
      }
      frameDoc.body.innerHTML = markup;
      // Same-origin iframes share localStorage, so install an isolated fake to
      // prove that the app reads/writes through the frame's `window` object.
      const values = new Map<string, string>();
      const frameStorage: Storage = {
        get length() {
          return values.size;
        },
        clear: () => values.clear(),
        getItem: (key) => values.get(key) ?? null,
        key: (index) => [...values.keys()][index] ?? null,
        removeItem: (key) => {
          values.delete(key);
        },
        setItem: (key, value) => {
          values.set(key, String(value));
        },
      };
      Object.defineProperty(frameWindow, 'localStorage', {
        value: frameStorage,
        configurable: true,
      });
      Object.defineProperty(frameWindow, 'matchMedia', {
        value: (query: string) => window.matchMedia(query),
        configurable: true,
      });
      for (const dialog of frameDoc.querySelectorAll<HTMLDialogElement>('dialog')) {
        dialog.showModal = () => {
          dialog.setAttribute('open', '');
        };
        dialog.close = () => {
          dialog.removeAttribute('open');
          dialog.dispatchEvent(new frameWindow.Event('close'));
        };
      }

      delete document.body.dataset.mode;
      window.localStorage.clear();
      frameWindow.localStorage.clear();

      const app = mountApp(frameDoc);
      const programInput = frameDoc.querySelector<HTMLTextAreaElement>('#input-program')!;
      programInput.value = '0, ,#,0';
      frameDoc.querySelector<HTMLButtonElement>('#btn-start')!.click();

      expect(frameDoc.body.dataset.mode).toBe('run');
      expect(document.body.dataset.mode).toBeUndefined();
      expect(frameStorage.getItem('jstu4:program')).toBe('0, ,#,0');
      // Persistence must use the frame's storage, not the embedder's.
      expect(window.localStorage.getItem('jstu4:program')).toBeNull();
      expect(window.localStorage.getItem(SNAPSHOTS_STORAGE_KEY)).toBeNull();

      // Shell modules must use the frame's window/document as well.
      frameDoc.querySelector<HTMLButtonElement>('#btn-settings')!.click();
      expect(frameDoc.querySelector<HTMLElement>('#settings-menu')!.hidden).toBe(false);
      const initialFrameLang = frameDoc.documentElement.lang;
      frameDoc.querySelector<HTMLButtonElement>('#btn-lang')!.click();
      expect(frameDoc.documentElement.lang).not.toBe(initialFrameLang);
      expect(document.documentElement.lang).toBe('ru');

      frameDoc.querySelector<HTMLButtonElement>('#btn-history')!.click();
      frameDoc.querySelector<HTMLButtonElement>('#btn-save')!.click();
      expect(frameDoc.querySelector('#history-list')!.children).toHaveLength(1);
      expect(frameStorage.getItem(SNAPSHOTS_STORAGE_KEY)).not.toBeNull();
      expect(window.localStorage.getItem(SNAPSHOTS_STORAGE_KEY)).toBeNull();

      frameDoc.querySelector<HTMLButtonElement>('#btn-help')!.click();
      expect(frameDoc.querySelector<HTMLDialogElement>('#help-dialog')!.open).toBe(true);
      frameDoc.querySelector<HTMLButtonElement>('#btn-help-close')!.click();
      expect(frameDoc.querySelector<HTMLDialogElement>('#help-dialog')!.open).toBe(false);

      frameDoc.querySelector<HTMLButtonElement>('#btn-totu4')!.click();
      expect(frameDoc.querySelector<HTMLDialogElement>('#tu4-dialog')!.open).toBe(true);
      frameDoc.querySelector<HTMLButtonElement>('#btn-tu4-close')!.click();

      // Virtualized renderers must also allocate nodes/observers in the frame.
      frameDoc.querySelector<HTMLButtonElement>('#btn-edit')!.click();
      programInput.value = `${'// filler\n'.repeat(401)}0, ,#,0`;
      frameDoc.querySelector<HTMLTextAreaElement>('#input-tape')!.value = 'a'.repeat(501);
      frameDoc.querySelector<HTMLButtonElement>('#btn-start')!.click();
      expect(frameDoc.querySelector('.program-virtual')).not.toBeNull();
      expect(frameDoc.querySelector('.tape-view--virtual')).not.toBeNull();
      expect(frameDoc.querySelector('.cmd')?.ownerDocument).toBe(frameDoc);
      expect(frameDoc.querySelector('.cell')?.ownerDocument).toBe(frameDoc);
      expect(document.querySelector('.program-virtual, .tape-view--virtual')).toBeNull();

      app.dispose();
    } finally {
      iframe.remove();
    }
  });

  it('resolveEffectiveTheme resolves explicit and auto themes purely', () => {
    expect(resolveEffectiveTheme('light', true)).toBe('light');
    expect(resolveEffectiveTheme('dark', false)).toBe('dark');
    expect(resolveEffectiveTheme('auto', false)).toBe('light');
    expect(resolveEffectiveTheme('auto', true)).toBe('dark');
  });

  it('SettingsStore and ThemeController react to updates and OS color-scheme changes until disposed', () => {
    const store = createSettingsStore({
      lang: null,
      theme: 'auto',
      sound: false,
      speed: 1,
      minSpeed: -15,
      maxSpeed: 15,
    });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    const buttons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('#theme-group [data-theme-option]'),
    );
    const theme = bindTheme({
      root: document.documentElement,
      themeButtons: buttons,
      store,
    });

    expect(document.documentElement.dataset.theme).toBe('light');
    mql.fireChange(true);
    expect(document.documentElement.dataset.theme).toBe('dark');

    store.update({ theme: 'light' });
    theme.apply();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.theme).toBe('light');

    // Fixed theme ignores OS scheme changes
    mql.fireChange(false);
    mql.fireChange(true);
    expect(document.documentElement.dataset.theme).toBe('light');

    // Back to auto, then dispose stops listening to OS changes
    store.update({ theme: 'auto' });
    theme.apply();
    expect(document.documentElement.dataset.theme).toBe('dark');

    theme.dispose();
    unsubscribe();
    mql.fireChange(false);
    expect(document.documentElement.dataset.theme).toBe('dark');

    store.update({ sound: true });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('debounce().cancel() prevents pending execution', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounce(fn, 200);

    debounced('first');
    vi.advanceTimersByTime(100);
    debounced.cancel();
    vi.advanceTimersByTime(500);

    expect(fn).not.toHaveBeenCalled();

    debounced('second');
    vi.advanceTimersByTime(200);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith('second');
  });

  it('renders #help-body lazily on open and clears its DOM on close', () => {
    const app = mountApp(document);

    const helpBtn = document.querySelector<HTMLButtonElement>('#btn-help')!;
    const helpClose = document.querySelector<HTMLButtonElement>('#btn-help-close')!;
    const helpDialog = document.querySelector<HTMLDialogElement>('#help-dialog')!;
    const helpBody = document.querySelector<HTMLElement>('#help-body')!;

    // Closed initially → #help-body has no DOM nodes
    expect(helpDialog.open).toBe(false);
    expect(helpBody.children).toHaveLength(0);

    // Opening builds the help DOM
    helpBtn.click();
    expect(helpDialog.open).toBe(true);
    expect(helpBody.children.length).toBeGreaterThan(0);

    // Closing releases #help-body DOM nodes
    helpClose.click();
    expect(helpDialog.open).toBe(false);
    expect(helpBody.children).toHaveLength(0);

    // Reopening rebuilds it cleanly
    helpBtn.click();
    expect(helpDialog.open).toBe(true);
    expect(helpBody.children.length).toBeGreaterThan(0);

    app.dispose();
  });

  it('clears #help hash synchronously on Escape even when native close event is async', () => {
    vi.useFakeTimers();
    const originalPath = location.pathname + location.search + location.hash;
    history.replaceState(null, '', '/#help');
    try {
      const app = mountApp(document);
      const helpDialog = document.querySelector<HTMLDialogElement>('#help-dialog')!;
      const helpBody = document.querySelector<HTMLElement>('#help-body')!;
      const helpBtn = document.querySelector<HTMLButtonElement>('#btn-help')!;

      expect(helpDialog.open).toBe(true);
      expect(location.hash).toBe('#help');

      // Mirror real browser behavior (HTML §4.11.4): close() clears `open`
      // synchronously and queues the `close` event in a later task.
      helpDialog.close = () => {
        helpDialog.removeAttribute('open');
        setTimeout(() => helpDialog.dispatchEvent(new Event('close')), 50);
      };

      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );

      // Immediately after Escape (before the async `close` event runs),
      // both the #help hash and DOM content are already cleaned up.
      expect(helpDialog.open).toBe(false);
      expect(location.hash).toBe('');
      expect(helpBody.children).toHaveLength(0);

      // Reopening before the stale async `close` fires must keep the fresh body intact.
      helpBtn.click();
      expect(helpDialog.open).toBe(true);
      expect(helpBody.children.length).toBeGreaterThan(0);

      vi.advanceTimersByTime(50);
      expect(helpDialog.open).toBe(true);
      expect(helpBody.children.length).toBeGreaterThan(0);

      app.dispose();
    } finally {
      history.replaceState(null, '', originalPath);
      vi.useRealTimers();
    }
  });

  it('Escape closes #help-dialog without leaking through to run-mode Escape shortcut', () => {
    const app = mountApp(document);
    const programInput = document.querySelector<HTMLTextAreaElement>('#input-program')!;
    const startBtn = document.querySelector<HTMLButtonElement>('#btn-start')!;
    const helpBtn = document.querySelector<HTMLButtonElement>('#btn-help')!;
    const helpDialog = document.querySelector<HTMLDialogElement>('#help-dialog')!;

    programInput.value = '0, ,#,0';
    startBtn.click();
    expect(document.body.dataset.mode).toBe('run');

    helpBtn.click();
    expect(helpDialog.open).toBe(true);

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(helpDialog.open).toBe(false);
    expect(document.body.dataset.mode).toBe('run');

    app.dispose();
  });

  it('closes the history drawer on wide-to-narrow resize when both drawers are open', () => {
    const originalInnerWidth = window.innerWidth;
    try {
      Object.defineProperty(window, 'innerWidth', {
        value: 1400,
        configurable: true,
      });

      const app = mountApp(document);
      const appShell = document.querySelector<HTMLElement>('.app-shell')!;
      const sidepanel = document.querySelector<HTMLElement>('#sidepanel')!;
      const sidepanelBackdrop = document.querySelector<HTMLElement>('#sidepanel-backdrop')!;
      const historyPanel = document.querySelector<HTMLElement>('#history-panel')!;
      const historyBackdrop = document.querySelector<HTMLElement>('#history-backdrop')!;
      const btnHistory = document.querySelector<HTMLButtonElement>('#btn-history')!;

      // Desktop default: sidepanel open, history closed
      expect(sidepanel.hidden).toBe(false);
      expect(historyPanel.hidden).toBe(true);
      expect(appShell.dataset.sidepanel).toBe('open');
      expect(appShell.dataset.history).toBe('closed');

      // Open history on wide screen -> both panels are simultaneously open without backdrops
      btnHistory.click();
      expect(sidepanel.hidden).toBe(false);
      expect(historyPanel.hidden).toBe(false);
      expect(sidepanelBackdrop.hidden).toBe(true);
      expect(historyBackdrop.hidden).toBe(true);

      // Shrink viewport below single-drawer breakpoint -> history auto-closes & sidepanel backdrop shows
      Object.defineProperty(window, 'innerWidth', {
        value: 800,
        configurable: true,
      });
      window.dispatchEvent(new Event('resize'));
      expect(sidepanel.hidden).toBe(false);
      expect(historyPanel.hidden).toBe(true);
      expect(appShell.dataset.sidepanel).toBe('open');
      expect(appShell.dataset.history).toBe('closed');
      expect(sidepanelBackdrop.hidden).toBe(false);
      expect(historyBackdrop.hidden).toBe(true);

      app.dispose();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        value: originalInnerWidth,
        configurable: true,
      });
    }
  });
});
