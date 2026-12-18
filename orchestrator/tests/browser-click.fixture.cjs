// Copied beside the transpiled production engine in an isolated smoke-test home.
const { app, dialog } = require('electron');
const { join } = require('node:path');
const home = process.env.TIMON_HOME;
const fail = error => { console.error(error?.message ?? 'Startup failed'); app.exit(1); };
dialog.showErrorBox = fail;
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
app.setPath('userData', join(home, 'shell'));
app.on('window-all-closed', () => {});

(async () => {
  await app.whenReady();
  const { NativeBrowserEngine } = await import('./native-browser.js');
  const { startNativeBrowserServer } = await import('./native-browser-server.js');
  // Both run on headless Ozone. Only the former shows its host on the virtual screen.
  const visible = new NativeBrowserEngine(home, { headless: true });
  const hidden = new NativeBrowserEngine(home, { headless: false });
  const server = await startNativeBrowserServer(home, (body, signal) =>
    (body.profileId === process.env.HIDDEN_PROFILE ? hidden : visible).command(body, signal));
  process.stdin.once('end', async () => {
    await server.close();
    await Promise.all([visible.close(), hidden.close()]);
    app.exit(0);
  });
  process.stdin.resume();
  console.log('READY', process.versions.electron, process.versions.chrome);
})().catch(fail);
