/**
 * A link in the chat, the Files tree or the Git panel opens the file as an
 * island of the workspace — a popup, or a tab of the island holding files —
 * and a refused read says so instead of failing silently.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

async function withFetch(files: Record<string, string>, run: (urls: string[]) => Promise<void>): Promise<void> {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const install = (key: string, value: unknown) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); };
  for (const key of ['window', 'document', 'navigator'] as const) install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  const realFetch = globalThis.fetch;
  const urls: string[] = [];
  install('fetch', async (input: string | URL | Request) => {
    urls.push(String(input));
    const path = new URL(String(input), 'http://localhost/').searchParams.get('path') ?? '';
    const content = files[path];
    return content === undefined
      ? new Response(JSON.stringify({ error: 'nope' }), { status: 404 })
      : new Response(JSON.stringify({ kind: 'file', path, size: content.length, modified: 0, binary: false, truncated: false, content }), { status: 200 });
  });
  try {
    await run(urls);
  } finally {
    install('fetch', realFetch);
    dom.window.close();
  }
}

test('openAgentFile hands a text file to the workspace as an editable popup of the agent\'s files', async () => {
  const bus = await import('./island-bus');
  const opened: { content: unknown; edge: unknown }[] = [];
  const announce = bus.announceIslandWorkspace({
    open: (content, edge) => { opened.push({ content, edge }); return true; },
    activate() {},
    close() {},
  });
  try {
    await withFetch({ 'out/b.txt': 'beta text' }, async () => {
      const { openAgentFile } = await import('./open-agent-file');
      await openAgentFile('agent', 'out/b.txt');
    });
    assert.deepEqual(opened, [{
      content: { type: '@timon/files-widget:file', params: { agentId: 'agent', path: 'out/b.txt', mode: 'edit', external: false } },
      edge: 'float',
    }]);
  } finally {
    announce();
  }
});

test('a file outside the folder goes through the external route and stays marked external', async () => {
  const bus = await import('./island-bus');
  const opened: { content: { params: Record<string, unknown> } }[] = [];
  const announce = bus.announceIslandWorkspace({
    open: (content) => { opened.push({ content: content as never }); return true; },
    activate() {},
    close() {},
  });
  try {
    await withFetch({ '/tmp/ext.txt': 'outside text' }, async (urls) => {
      const { openAgentFile } = await import('./open-agent-file');
      await openAgentFile('agent', '/tmp/ext.txt', true);
      assert.ok(urls.some((u) => u.startsWith('/api/ui/agents/agent/files/external?path=')));
    });
    assert.equal(opened[0]?.content.params.external, true);
  } finally {
    announce();
  }
});

test('a picture opened from the tree remembers its folder for the gallery', async () => {
  const bus = await import('./island-bus');
  const announce = bus.announceIslandWorkspace({ open: () => true, activate() {}, close() {} });
  try {
    const { fileViewer, galleryOf } = await import('./file-viewer');
    fileViewer.openPreview('agent', { path: 'img/a.png', kind: 'image', images: ['img/a.png', 'img/b.png'] });
    assert.deepEqual(galleryOf('agent', 'img/b.png'), ['img/a.png', 'img/b.png']);
    assert.equal(galleryOf('other', 'img/b.png'), undefined);
    fileViewer.openPreview('agent', { path: 'solo.png', kind: 'image', images: ['solo.png'] });
    assert.equal(galleryOf('agent', 'solo.png'), undefined, 'one picture is no gallery');
  } finally {
    announce();
  }
});

test('two galleries open side by side keep their own pictures; a folder deleted or moved forgets its own', async () => {
  const bus = await import('./island-bus');
  const announce = bus.announceIslandWorkspace({ open: () => true, activate() {}, close() {} });
  try {
    const { fileViewer, galleryOf } = await import('./file-viewer');
    fileViewer.openPreview('agent', { path: 'trip/a.png', kind: 'image', images: ['trip/a.png', 'trip/b.png'] });
    fileViewer.openPreview('agent', { path: 'logos/x.png', kind: 'image', images: ['logos/x.png', 'logos/y.png'] });
    fileViewer.openPreview('other', { path: 'trip/a.png', kind: 'image', images: ['trip/a.png', 'trip/c.png'] });
    assert.deepEqual(galleryOf('agent', 'trip/b.png'), ['trip/a.png', 'trip/b.png']);
    assert.deepEqual(galleryOf('agent', 'logos/y.png'), ['logos/x.png', 'logos/y.png']);

    fileViewer.closeUnder('trip', 'agent');
    assert.equal(galleryOf('agent', 'trip/b.png'), undefined, 'the deleted folder\'s pictures are forgotten');
    assert.deepEqual(galleryOf('agent', 'logos/y.png'), ['logos/x.png', 'logos/y.png'], 'the other gallery stays');
    assert.deepEqual(galleryOf('other', 'trip/c.png'), ['trip/a.png', 'trip/c.png'], 'another agent\'s folder is not this one');
    fileViewer.closeUnder('logos/x.png', 'agent');
    assert.equal(galleryOf('agent', 'logos/x.png'), undefined);
    assert.deepEqual(galleryOf('agent', 'logos/y.png'), ['logos/x.png', 'logos/y.png'], 'its neighbour keeps its gallery');
  } finally {
    announce();
  }
});

test('folder after folder of pictures, the galleries keep a bounded number, the latest opened', async () => {
  const bus = await import('./island-bus');
  const announce = bus.announceIslandWorkspace({ open: () => true, activate() {}, close() {} });
  try {
    const { fileViewer, galleryOf, galleryPictureCount, MAX_GALLERY_PICTURES } = await import('./file-viewer');
    const folder = (i: number) => Array.from({ length: 50 }, (_, k) => `shots-${i}/${k}.png`);
    fileViewer.openPreview('agent', { path: 'first/1.png', kind: 'image', images: ['first/1.png', 'first/2.png'] });
    for (let i = 0; i < 100; i += 1) {
      fileViewer.openPreview('agent', { path: folder(i)[0]!, kind: 'image', images: folder(i) });
      // The first gallery is looked at again now and then: it stays among the latest.
      if (i % 10 === 0) fileViewer.openPreview('agent', { path: 'first/1.png', kind: 'image', images: ['first/1.png', 'first/2.png'] });
    }
    assert.ok(galleryPictureCount() <= MAX_GALLERY_PICTURES, `${galleryPictureCount()} pictures`);
    assert.deepEqual(galleryOf('agent', 'shots-99/49.png'), folder(99), 'the latest gallery is whole');
    assert.equal(galleryOf('agent', 'shots-0/0.png'), undefined, 'the oldest is forgotten');
    assert.deepEqual(galleryOf('agent', 'first/2.png'), ['first/1.png', 'first/2.png'], 'one opened again lately stays');
  } finally {
    announce();
  }
});

/** A tab of the workspace on screen showing `path` of `agentId`'s folder. */
function pictureTab(id: string, agentId: string, path: string) {
  return { id, content: { type: '@timon/files-widget:file', params: { agentId, path, mode: 'preview', external: false } } };
}

test('a folder of more than the bound keeps the whole gallery of the picture just opened', async () => {
  const bus = await import('./island-bus');
  const workspace = { open: () => true, activate() {}, close() {} };
  const announce = bus.announceIslandWorkspace(workspace);
  try {
    const { fileViewer, galleryOf, galleryPictureCount, MAX_GALLERY_PICTURES } = await import('./file-viewer');
    const images = Array.from({ length: MAX_GALLERY_PICTURES + 500 }, (_, k) => `big/${k}.png`);
    fileViewer.openPreview('agent', { path: images[0]!, kind: 'image', images });
    bus.publishIslandTabs(workspace, [pictureTab('t1', 'agent', images[0]!)], false);
    assert.equal(galleryOf('agent', images[0]!), images, 'the picture the person just opened has its gallery');
    assert.equal(galleryOf('agent', images.at(-1)!), images, 'and so has its last picture');

    bus.publishIslandTabs(workspace, [], false);
    assert.ok(galleryPictureCount() <= MAX_GALLERY_PICTURES, `${galleryPictureCount()} pictures once its tab closed`);
  } finally {
    announce();
  }
});

test('opening a second big folder keeps the gallery of a picture still open, and trims it once closed', async () => {
  const bus = await import('./island-bus');
  const workspace = { open: () => true, activate() {}, close() {} };
  const announce = bus.announceIslandWorkspace(workspace);
  try {
    const { fileViewer, galleryOf, galleryPictureCount, MAX_GALLERY_PICTURES } = await import('./file-viewer');
    const folder = (name: string) => Array.from({ length: 1500 }, (_, k) => `${name}/${k}.png`);
    const first = folder('first-big');
    const second = folder('second-big');
    fileViewer.openPreview('agent', { path: first[0]!, kind: 'image', images: first });
    // The person turned through it with the arrows: the tab now shows another of its pictures.
    bus.publishIslandTabs(workspace, [pictureTab('t1', 'agent', first[7]!)], false);
    fileViewer.openPreview('agent', { path: second[0]!, kind: 'image', images: second });
    bus.publishIslandTabs(workspace, [pictureTab('t1', 'agent', first[7]!), pictureTab('t2', 'agent', second[0]!)], false);
    assert.equal(galleryOf('agent', first[0]!), first, 'the gallery still shown is whole');
    assert.equal(galleryOf('agent', second[0]!), second);

    bus.publishIslandTabs(workspace, [pictureTab('t2', 'agent', second[0]!)], false);
    assert.ok(galleryPictureCount() <= MAX_GALLERY_PICTURES, `${galleryPictureCount()} pictures once the first tab closed`);
    assert.equal(galleryOf('agent', second.at(-1)!), second, 'the gallery still shown stays');
    assert.equal(galleryOf('agent', first[0]!), undefined, 'the closed one goes first');
  } finally {
    announce();
  }
});

test('a markdown file opens on its preview, as the Git panel and the tree open it; a mode given wins (TIM-0127)', async () => {
  const bus = await import('./island-bus');
  const modes: unknown[] = [];
  const announce = bus.announceIslandWorkspace({
    open: (content) => { modes.push((content as { params: Record<string, unknown> }).params.mode); return true; },
    activate() {},
    close() {},
  });
  try {
    const { fileViewer } = await import('./file-viewer');
    const body = (path: string) => ({ kind: 'file' as const, path, size: 0, modified: 0, binary: false, truncated: false, content: '' });
    fileViewer.openText('agent', body('docs/README.md'));
    fileViewer.openText('agent', body('docs\\notes.MDX'));
    fileViewer.openText('agent', body('src/a.ts'));
    fileViewer.openText('agent', body('docs/new.md'), 'edit');
    assert.deepEqual(modes, ['preview', 'preview', 'edit', 'edit']);
  } finally {
    announce();
  }
});
