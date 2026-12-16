// The preload of a standalone app's window: the few capabilities its page
// uses, never raw IPC, and none of Timon's own (no folder pickers, no
// uninstall, no updates, no native browser). Its channels are its own
// (`STANDALONE_APP_CHANNELS`, which `standalone-policy.test.ts` compares with
// these): the main process knows the app from the window that asks, and
// checks every request again.
const { contextBridge, ipcRenderer, webFrame } = require('electron') as typeof import('electron');

contextBridge.exposeInMainWorld('timonDesktop', {
  // `useStandaloneApp()`: the count on the app's icon (`0` clears it) and a notification under its name.
  standaloneApp: {
    setBadge: (count: number): Promise<unknown> => ipcRenderer.invoke('timon:standalone-app-badge', { count }),
    notify: (notification: { title: string; body?: string }): Promise<unknown> => ipcRenderer.invoke('timon:standalone-app-notify', notification),
    // The email app of this computer: `set(true)` only asks; the person answers in the shell's dialog.
    mailHandler: {
      get: (): Promise<unknown> => ipcRenderer.invoke('timon:standalone-app-mail-handler-get'),
      set: (enabled: boolean): Promise<unknown> => ipcRenderer.invoke('timon:standalone-app-mail-handler-set', { enabled: enabled === true }),
    },
  },
  // The window's frame (no system title bar), as in Timon's own windows.
  windowFrame: {
    get: (): Promise<unknown> => ipcRenderer.invoke('timon:standalone-window-frame-get'),
    act: (action: 'minimize' | 'toggle-maximize' | 'close'): Promise<unknown> => ipcRenderer.invoke('timon:standalone-window-frame-action', { action }),
    onChange: (listener: (state: unknown) => void): (() => void) => {
      const forward = (_event: unknown, payload: unknown): void => listener(payload);
      ipcRenderer.on('timon:window-frame-changed', forward);
      return () => { ipcRenderer.removeListener('timon:window-frame-changed', forward); };
    },
  },
  // The light/dark mode the page paints: the window's colour behind it follows.
  windowScheme: (request: { scheme: 'light' | 'dark'; machineId?: string }): Promise<{ recorded: boolean }> =>
    ipcRenderer.invoke('timon:standalone-window-scheme', request),
  // The interface size of this screen, shared with Timon's windows.
  zoom: {
    current: (): number => webFrame.getZoomFactor(),
    get: (): Promise<{ factor: number; steps: number[] }> => ipcRenderer.invoke('timon:standalone-ui-zoom-get'),
    set: (factor: number): Promise<{ factor: number }> => ipcRenderer.invoke('timon:standalone-ui-zoom-set', { factor }),
    step: (direction: 'in' | 'out' | 'reset'): Promise<{ factor: number }> => ipcRenderer.invoke('timon:standalone-ui-zoom-step', { direction }),
    onChange: (listener: (factor: number) => void): (() => void) => {
      const forward = (_event: unknown, payload: unknown): void => {
        const factor = (payload as { factor?: unknown } | null)?.factor;
        if (typeof factor === 'number' && Number.isFinite(factor)) listener(factor);
      };
      ipcRenderer.on('timon:ui-zoom-changed', forward);
      return () => { ipcRenderer.removeListener('timon:ui-zoom-changed', forward); };
    },
  },
  // A page of the interface ("Open Timon"): it opens in a Timon window, this one stays on its app. A path, never a URL.
  openWindow: (request: { route: string; machineId?: string }): Promise<{ opened: boolean }> => ipcRenderer.invoke('timon:standalone-open-window', request),
});
