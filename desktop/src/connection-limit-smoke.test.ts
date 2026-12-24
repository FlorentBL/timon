/**
 * Several windows, each holding pages of several machines, in a real Chromium:
 * every page keeps its event streams open, and the page just entered must still
 * get an answer to a plain request. The server is a throwaway HTTP/1.1 one; the
 * switch is the app's own code (`connection-limit.ts`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { liftConnectionLimit } from './connection-limit.js';
import { smokeArgs, smokeElectron, smokeEnv } from './electron-binary.fixture.js';

type PageReport = { page: string; loaded: boolean; answer: 'answered' | 'hung' };
type Report = { pages: PageReport[]; otherHost: 'answered' | 'hung'; streams: number };

// A page of the interface: the global stream, plus the open conversation's.
const PAGE = `<!doctype html><meta charset="utf-8"><script>
const n=Number(new URL(location).searchParams.get('streams'));
for(let i=0;i<n;i++)new EventSource('/stream?i='+i);
window.ask=()=>fetch('/ping',{signal:AbortSignal.timeout(3000)}).then(r=>r.text()).then(()=>'answered',()=>'hung');
</script>`;

const script = `
import { app, BrowserWindow, WebContentsView, session } from 'electron';
import fs from 'node:fs';
const fail=(e)=>{fs.writeSync(2,(e&&e.stack||String(e))+'\\n');app.exit(1)};
process.on('uncaughtException',fail);process.on('unhandledRejection',fail);
app.on('window-all-closed',()=>{});app.setPath('userData',process.env.TIMON_HOME+'/shell');
// Before ready, at the top level of an ES module, as main.ts does.
if(process.env.SMOKE_SWITCH){const [name,value]=JSON.parse(process.env.SMOKE_SWITCH);app.commandLine.appendSwitch(name,value)}
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
const run=async()=>{
  await app.whenReady();app.dock?.hide();
  const origin=process.env.SMOKE_URL;
  const windows=[0,1,2].map(()=>new BrowserWindow({show:false}));
  const pages=[];const active=new Map();
  const open=async(w,name,streams,url=origin,opts={})=>{
    const view=new WebContentsView(opts);
    windows[w].contentView.addChildView(view);
    active.get(w)?.setVisible(false);active.set(w,view);
    const loaded=await Promise.race([view.webContents.loadURL(url+'/?streams='+streams).then(()=>true,()=>false),sleep(4000).then(()=>false)]);
    await sleep(300);
    pages.push({page:'window '+(w+1)+', '+name,view,loaded});
  };
  // Window 1 has visited three machines; window 2 opens on this one, then switches.
  await open(0,'local',2);await open(0,'mac',1);await open(0,'windows',1);
  await open(1,'local',1);await open(1,'mac',2);
  // A third window on the third machine, and back: nothing frees a stream.
  await open(2,'windows',2);
  const report=[];
  for(const p of pages){
    const answer=p.loaded?await p.view.webContents.executeJavaScript('window.ask()'):'hung';
    report.push({page:p.page,loaded:p.loaded,answer});
  }
  const streams=Number(await (await fetch(origin+'/streams')).text());
  // A profile of the built-in browser, on a host the switch does not name: capped as before.
  await open(2,'browser',6,process.env.SMOKE_OTHER_URL,{webPreferences:{session:session.fromPartition('persist:smoke-profile')}});
  const other=pages.at(-1);
  const otherHost=other.loaded?await other.view.webContents.executeJavaScript('window.ask()'):'hung';
  console.log('CONNECTION_SMOKE '+JSON.stringify({pages:report,otherHost,streams}));
  app.exit(0);
};
run().catch(fail);
`;

async function drive(switchArgs: [string, string] | null): Promise<Report> {
  const home = await mkdtemp(join(tmpdir(), 'timon-connections-smoke-'));
  const held = new Set<http.ServerResponse>();
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/stream?')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(':\n\n');
      held.add(res);
      res.on('close', () => held.delete(res));
      return;
    }
    if (req.url === '/streams') { res.end(String(held.size)); return; }
    if (req.url === '/ping') { res.end('pong'); return; }
    res.setHeader('content-type', 'text/html');
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await writeFile(join(home, 'smoke.mjs'), script);
    const result = await promisify(execFile)(smokeElectron(), smokeArgs(join(home, 'smoke.mjs')), {
      env: smokeEnv({
        ...process.env, ELECTRON_RUN_AS_NODE: '', TIMON_HOME: home,
        SMOKE_URL: `http://127.0.0.1:${port}`, SMOKE_OTHER_URL: `http://localhost:${port}`,
        SMOKE_SWITCH: switchArgs ? JSON.stringify(switchArgs) : '',
      }),
      timeout: 80_000, maxBuffer: 2 * 1024 * 1024,
    }).catch((error) => { throw new Error(`connection smoke failed (${error.code ?? error.signal}): ${error.stdout}\n${error.stderr}`); });
    const line = /CONNECTION_SMOKE (.*)/.exec(result.stdout)?.[1];
    assert.ok(line, result.stdout);
    return JSON.parse(line) as Report;
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(home, { recursive: true, force: true });
  }
}

test('pages of several windows and machines all get answers with their streams open, in Chromium', {
  skip: process.env.TIMON_ELECTRON_SMOKE !== '1', timeout: 180_000,
}, async (t) => {
  const appended: [string, string][] = [];
  const commandLine = { appendSwitch: (name: string, value?: string) => { appended.push([name, value ?? '']); } };
  assert.equal(liftConnectionLimit(commandLine, 'http://127.0.0.1:3100'), '127.0.0.1');

  // The control: without the switch the six connections are all streams.
  const capped = await drive(null);
  t.diagnostic(`without the switch: ${JSON.stringify(capped)}`);
  assert.equal(capped.streams, 6, 'the streams stop at the six connections of the host');
  assert.ok(capped.pages.every((page) => page.answer === 'hung'), 'no page gets an answer any more');

  const lifted = await drive(appended[0]!);
  t.diagnostic(`with the switch: ${JSON.stringify(lifted)}`);
  assert.equal(lifted.streams, 9, 'every stream of every page is open');
  assert.deepEqual(lifted.pages.filter((page) => !page.loaded || page.answer !== 'answered'), []);
  assert.equal(lifted.otherHost, 'hung', 'another host keeps the cap');
});
