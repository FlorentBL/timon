import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { smokeArgs, smokeElectron, smokeEnv } from './electron-binary.fixture.js';
import { writeEngine } from './native-browser-smoke.fixture.js';

const fixture = String.raw`
const { app, dialog } = require('electron');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { join } = require('node:path');
const home = process.env.TIMON_HOME;
const fail = error => { console.error(error); app.exit(1); };
dialog.showErrorBox = fail;
app.setPath('userData', join(home, 'shell'));
app.on('window-all-closed', () => {});

(async () => {
  await app.whenReady();
  const { NativeBrowserEngine } = await import('./native-browser.js');
  const engine = new NativeBrowserEngine(home, { headless: true });
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    if (req.url.startsWith('/frame')) return res.end('<button onclick="parent.count++">Inside</button>');
    res.end('<!doctype html><title>Fixture</title><h1>Account</h1>' +
      '<form aria-label="Profile"><label for="field">Full name</label><input id="field" required>' +
      '<select aria-label="City"><option>London</option><option>Paris</option></select>' +
      '<input type="password" value="must-stay-private"></form>' +
      '<button id="save" onclick="count++">Save</button><button disabled>Disabled</button>' +
      '<dialog aria-label="Confirm"><button>Dismiss</button></dialog>' +
      '<iframe name="child" src="/frame"></iframe><script>window.count=0</script>');
  });
  const cmd = (action, params = {}) => engine.command({ profileId:'p', snapshotOwner:'mission', action, ...params });
  const evaluate = async expression => (await cmd('evaluate', {expression})).result;
  const wait = async expression => {
    for(let i=0;i<80;i++){
      if (await evaluate(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error('Did not load ' + expression);
  };
  const read = async (args = {}) => (await cmd('snapshot', args)).result;
  const act = (uid, operation='click', extra={}) => cmd('target', {uid, operation, ...extra});
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port;
    const main = await cmd('start');
    await cmd('navigate', {url:url+'/one'});
    await wait('location.pathname==="/one" && document.readyState==="complete"');
    const before = await evaluate('document.body.outerHTML');
    const start = performance.now();
    const page = await read();
    console.log('snapshot ms', (performance.now()-start).toFixed(1), 'bytes', Buffer.byteLength(JSON.stringify(page)));
    assert.equal(await evaluate('document.body.outerHTML'), before);
    assert.ok(!JSON.stringify(page).includes('must-stay-private'));
    assert.match(page.text,/Account/);
    const get = name => {
      const match = page.elements.find(e => e.label===name);
      assert.ok(match, name+' missing '+JSON.stringify(page));
      return match;
    };
    const save = get('Save').uid;
    assert.ok(save);
    assert.ok(get('Full name').required);
    assert.ok(get('Full name').context.includes('form Profile'));
    await act(get('Full name').uid,'fill',{value:'Ada'});
    await act(get('City').uid,'fill',{value:'Paris'});
    assert.deepEqual(await evaluate('[field.value,document.querySelector("select").value]'), ['Ada','Paris']);
    assert.ok(!JSON.stringify(await read()).includes('Ada'));
    await assert.rejects(act(save,'click',{snapshotOwner:'other'}),/Stale/);
    await assert.rejects(act(get('Disabled').uid),/disabled/);
    await evaluate('document.body.prepend(save);true');
    const filtered = await read({role:'button',name:'SAV',limit:1});
    assert.deepEqual(filtered.elements.map(e=>e.uid),[save]);
    await act(save);
    assert.equal(await evaluate('count'),1);
    const inside = get('Inside');
    assert.equal(inside.frame,1);
    await act(inside.uid);
    assert.equal(await evaluate('count'),2);
    await evaluate('document.querySelector("iframe").src="/frame2"');
    await wait('frames[0].location.pathname==="/frame2" && frames[0].document.readyState==="complete"');
    await assert.rejects(act(inside.uid),/Stale/);
    await evaluate('document.querySelector("dialog").showModal()');
    const modal = await read();
    assert.ok(modal.elements.some(e => e.role==='dialog' && e.modal));
    assert.ok(modal.elements.find(e=>e.label==='Dismiss').context.includes('dialog Confirm'));
    await assert.rejects(act(save),/hidden|covered/);
    await evaluate('document.querySelector("dialog").close();save.replaceWith(save.cloneNode(true));true');
    await assert.rejects(act(save),/Stale/);
    const next = (await read({name:'Save'})).elements[0].uid;
    assert.notEqual(next,save);
    await evaluate('history.pushState({}, "", "/spa")');
    await assert.rejects(act(next),/Stale/);
    const spa = (await read({name:'Save'})).elements[0].uid;
    await cmd('newTab',{url:url+'/two'});
    await wait('location.pathname==="/two" && document.readyState==="complete"');
    await assert.rejects(act(spa),/Stale/);
    await cmd('activateTab',{tabId:main.activeTabId});
    assert.equal((await read({name:'Save'})).elements[0].uid,spa);
    await cmd('navigate',{url:url+'/three'});
    await wait('location.pathname==="/three" && document.readyState==="complete"');
    await assert.rejects(act(spa),/Stale/);
    assert.equal(await evaluate('count'),0);
    await evaluate('document.body.innerHTML="<button id=source>Start</button><button id=end style=margin-left:300px>End</button>";' +
      'window.events=[]; for (const type of ["mousemove","mousedown","mouseup","click"]) document.addEventListener(type,e=>{' +
      'if(e.isTrusted) events.push([type,e.target.id,e.buttons])}); true');
    const buttons = (await read({role:'button'})).elements;
    const source = buttons.find(b => b.label === 'Start').uid;
    const end = buttons.find(b => b.label === 'End').uid;
    for (const pointerMode of ['instant','fast','natural']) {
      await evaluate('events.length=0');
      await act(source,'hover',{pointerMode});
      assert.deepEqual(await evaluate('events.at(-1)'),['mousemove','source',0]);
      await evaluate('events.length=0');
      await act(end,'click',{pointerMode});
      assert.deepEqual(await evaluate('events.slice(-4)'),[
        ['mousemove','end',0],['mousedown','end',1],['mouseup','end',0],['click','end',0]]);
      if (pointerMode==='instant') assert.equal(await evaluate('events.length'),4);
      await evaluate('events.length=0');
      await act(source,'drag',{toUid:end,pointerMode});
      assert.deepEqual(await evaluate('events.filter(e=>e[0]==="mousedown"||e[0]==="mouseup")'),
        [['mousedown','source',1],['mouseup','end',0]]);
      assert.equal(await evaluate('events.some(e=>e.join()==="mousemove,end,1")'),true);
    }
    await evaluate('events.length=0');
    await cmd('input',{commandActor:'human',pointerMode:'natural',event:{type:'move',natural:true,x:80,y:90}});
    assert.equal(await evaluate('events.length'),1);
    await evaluate('source.onmouseenter=()=>source.remove();events.length=0');
    await assert.rejects(act(source,'click',{pointerMode:'instant'}),/Stale/);
    assert.equal(await evaluate('events.some(e=>e[0]==="mousedown")'),false);
    console.log('ACCESSIBILITY_OK');
  } finally { await engine.close(); server.close(); }
  app.exit(0);
})().catch(fail);
`;

test('headless accessibility snapshots and actions follow the document, frame and mission', {
  skip: process.env.TIMON_ELECTRON_SMOKE !== '1' || process.platform !== 'linux', timeout: 35_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'timon-ax-'));
  try {
    await writeEngine(root);
    const script = join(root, 'accessibility.cjs');
    await writeFile(script, fixture);
    const env = smokeEnv({ ...process.env, TIMON_HOME: root }, true);
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.TIMON_BROWSER_POINTER_MODE;
    delete env.TIMON_BROWSER_NATURAL_POINTER;
    const { stdout } = await promisify(execFile)(smokeElectron(), smokeArgs(script, true), { env, timeout: 25_000, killSignal: 'SIGKILL' })
      .catch(error => { throw new Error(`Electron accessibility smoke failed: ${error.stdout}\n${error.stderr}`); });
    console.log(stdout);
    assert.match(stdout, /ACCESSIBILITY_OK/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
