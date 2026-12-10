// Adapted from "Timon in Chrome" (MIT, Florent BL), the extension this one absorbs. See THIRD_PARTY_NOTICES.md.
// Functions injected with chrome.scripting.executeScript. Each one is serialized
// on its own, so it must not reference anything outside its body.

// The text of the page. A feed (a timeline, search results, a list of posts: two or more <article> elements) is rendered
// post by post, each with its author, its date (time[datetime]) and its link when it has them, in the place of its raw
// text, so the agent reads a list and not a wall. `maxItems` keeps the first posts only. `pending` says that the page
// looks like a feed that has not drawn its posts yet (a spinner, an empty timeline): the caller may read again a moment later.
// Everything is inside the function: each page script is serialized on its own.
export function pageText(maxChars, maxItems) {
  const tidy = (t) => (t || '').replace(/\n{3,}/g, '\n\n').trim();
  const one = (t) => (t || '').replace(/\s+/g, ' ').trim();
  // Every <article> of the document, those of open shadow roots included, but not the ones inside another article (a quoted post is part of its post).
  const articles = [];
  const collect = (scope) => {
    for (const el of scope.querySelectorAll('article')) if (!el.parentElement?.closest('article')) articles.push(el);
    for (const host of scope.querySelectorAll('*')) if (host.shadowRoot) collect(host.shadowRoot);
  };
  collect(document);
  const posts = articles.map((el) => ({ el, raw: tidy(el.innerText) })).filter((p) => p.raw);
  const feed = posts.length >= 2;
  let root = document.querySelector('main, article, [role=main]') || document.body;
  // The first <article> is not the page of a feed: its siblings are as much of it.
  if (feed && root.tagName === 'ARTICLE') root = document.body;
  let text = tidy(root?.innerText);
  let omitted = 0;
  if (feed) {
    const extras = [];
    let cursor = 0;
    let kept = 0;
    const render = (p, n) => {
      const body = [...p.el.querySelectorAll('[data-testid=tweetText]')].map((b) => tidy(b.innerText)).filter(Boolean);
      const time = p.el.querySelector('time[datetime]');
      const when = time?.getAttribute('datetime') || '';
      const link = time?.closest('a[href]')?.href || '';
      let who = '';
      const named = p.el.querySelector('[data-testid=User-Name]');
      if (named) {
        // The name, the handle, a dot and the time sit in nested blocks and inline spans alike: read the text pieces, not the lines.
        const bits = [];
        const walker = document.createTreeWalker(named, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const piece = one(n.textContent);
          if (piece && piece !== '·' && !n.parentElement?.closest('time')) bits.push(piece);
        }
        who = bits.join(' ');
      }
      else who = one(p.el.querySelector('[rel=author], [itemprop=author], .author')?.innerText) || one(p.el.querySelector('[data-author]')?.getAttribute('data-author'));
      const head = [who, when].filter(Boolean).join(' · ');
      return `[${n}]${head ? ` ${head}` : ''}${link ? `\n${link}` : ''}\n${body.length ? body.join('\n↳ ') : p.raw}`;
    };
    // Each post goes where its raw text is in the page's text; one that is not there (the page's root is elsewhere, or its text
    // is laid out differently) is added after it: the agent must not lose a post to the way the page is built.
    const parts = [];
    for (const p of posts) {
      const at = text.indexOf(p.raw, cursor);
      const shown = maxItems && kept >= maxItems ? null : render(p, kept + 1);
      if (shown !== null) kept += 1; else omitted += 1;
      if (at < 0) { if (shown !== null) extras.push(shown); continue; }
      parts.push(text.slice(cursor, at), shown ?? '');
      cursor = at + p.raw.length;
    }
    parts.push(text.slice(cursor));
    text = tidy([...parts, ...(extras.length ? ['\n\n', extras.join('\n\n')] : [])].join(''));
  }
  // Not drawn yet: a feed's own markers with no post in them, or the empty root of a script-built page (React, Vue…).
  const pending = posts.length === 0 && (!!document.querySelector('[role=feed], [aria-label^=Timeline], [aria-busy=true], [role=progressbar], [data-testid=primaryColumn]')
    || (!text && [...document.querySelectorAll('#react-root, #root, #app, #__next')].some((el) => !tidy(el.innerText))));
  return { title: document.title, url: location.href, text: text.slice(0, maxChars), total: text.length, posts: feed ? posts.length : 0, omitted, pending };
}

// Accessibility-like outline. Refs persist in the extension's isolated world
// for the life of the document, so read_page/find refs stay valid for clicks.
export function snapshot(filter, maxChars, query) {
  const w = window;
  w.__timonIds ||= new WeakMap(); w.__timonRefs ||= new Map(); w.__timonNext ||= 1;
  const refOf = el => {
    let r = w.__timonIds.get(el);
    if (!r) { r = 'ref_' + w.__timonNext++; w.__timonIds.set(el, r); w.__timonRefs.set(r, new WeakRef(el)); }
    return r;
  };
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'svg', 'HEAD', 'IFRAME']);
  const INPUT_ROLES = { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', image: 'button', range: 'slider', search: 'searchbox', file: 'button' };
  const TAG_ROLES = { A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', SUMMARY: 'button', IMG: 'img', NAV: 'navigation', MAIN: 'main', HEADER: 'banner', FOOTER: 'contentinfo', FORM: 'form', DIALOG: 'dialog', TABLE: 'table', UL: 'list', OL: 'list', LI: 'listitem', H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading' };
  const INTERACTIVE = new Set(['link', 'button', 'checkbox', 'radio', 'textbox', 'searchbox', 'combobox', 'slider', 'tab', 'menuitem', 'option', 'switch', 'spinbutton', 'listbox']);
  const roleOf = el => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit.split(' ')[0];
    if (el.tagName === 'INPUT') return INPUT_ROLES[el.type] || (el.type === 'hidden' ? null : 'textbox');
    if (el.tagName === 'A' && !el.hasAttribute('href')) return null;
    if (el.isContentEditable && el.getAttribute('contenteditable') !== null) return 'textbox';
    return TAG_ROLES[el.tagName] || dropZone(el);
  };
  // A drop zone has no role: a clickable div (dropzone.js, a custom uploader) that says "drag", "drop" or the French "d\u00e9poser", or that holds
  // a file input of its own (hidden, so read_page skips it). It is shown as a button so that upload_file can be given its ref.
  const dropZone = el => {
    if (['BODY', 'HTML', 'MAIN', 'A', 'INPUT'].includes(el.tagName)) return null;
    if (!(getComputedStyle(el).cursor === 'pointer' || el.hasAttribute('onclick') || el.hasAttribute('tabindex'))) return null;
    if (el.querySelector('input[type=file]')) return 'button';
    const words = (el.innerText || '').slice(0, 200);
    return words.length < 200 && /drag|drop|d\u00e9poser|glisser/i.test(words) ? 'button' : null; // french-ok: the words a French site writes on its drop zones
  };
  const clean = s => (s || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const nameOf = el => {
    const label = el.getAttribute('aria-label');
    if (label) return clean(label);
    const by = el.getAttribute('aria-labelledby');
    if (by) return clean(by.split(' ').map(id => document.getElementById(id)?.innerText || '').join(' '));
    if (el.labels?.length) return clean([...el.labels].map(l => l.innerText).join(' '));
    return clean(el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder') || (el.tagName === 'INPUT' ? '' : el.innerText));
  };
  const hidden = el => {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || el.getAttribute('aria-hidden') === 'true') return true;
    const r = el.getBoundingClientRect();
    return r.width === 0 && r.height === 0 && s.overflow !== 'visible';
  };
  const lines = [];
  let size = 0, truncated = false;
  const push = line => {
    if (size + line.length > maxChars) { truncated = true; return false; }
    lines.push(line); size += line.length + 1; return true;
  };
  const walk = (el, depth) => {
    if (truncated || SKIP.has(el.tagName) || hidden(el)) return;
    const role = roleOf(el);
    const interactive = (role && INTERACTIVE.has(role)) || el.hasAttribute('onclick') || (el.tabIndex >= 0 && el.hasAttribute('tabindex'));
    let shown = false;
    if (role && (interactive || filter === 'all')) {
      let line = `${'  '.repeat(depth)}${role === 'heading' ? 'heading' + el.tagName[1] : role} "${nameOf(el)}"`;
      if (interactive || role === 'img') line += ` [${refOf(el)}]`;
      if (el.tagName === 'A' && el.href) line += ' href=' + el.getAttribute('href').slice(0, 120);
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) {
        if (el.type === 'checkbox' || el.type === 'radio') line += el.checked ? ' (checked)' : ' (unchecked)';
        else if (el.type === 'password') line += el.value ? ' value=•••' : '';
        else if (el.value) line += ' value="' + clean(el.value) + '"';
      }
      if (el.disabled) line += ' (disabled)';
      if (!query || line.toLowerCase().includes(query)) { if (!push(line)) return; }
      shown = true;
      if (interactive && role !== 'listbox' && role !== 'combobox') return; // name already carries the text
    }
    if (filter === 'all' && !shown) {
      const own = clean([...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' '));
      if (own && (!query || own.toLowerCase().includes(query)) && !push(`${'  '.repeat(depth)}text "${own}"`)) return;
    }
    for (const child of el.children) walk(child, depth + (shown ? 1 : 0));
    if (el.shadowRoot) for (const child of el.shadowRoot.children) walk(child, depth + 1);
  };
  if (document.body) walk(document.body, 0);
  return { title: document.title, url: location.href, viewport: `${innerWidth}x${innerHeight}`, scroll: `${Math.round(scrollX)},${Math.round(scrollY)}`, lines, truncated };
}

// Scrolls the element into view and returns its centre in CSS pixels.
export function refCenter(ref) {
  const el = window.__timonRefs?.get(ref)?.deref();
  if (!el || !el.isConnected) return { error: `Reference ${ref} not found: read the page again with read_page or find.` };
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

// The address behind a ref, for download_file: the link the element is in (its href, already absolute), else the source of a
// file-like element (an image, a video, an audio, an embedded document).
export function refLink(ref) {
  const el = window.__timonRefs?.get(ref)?.deref();
  if (!el || !el.isConnected) return { error: `Reference ${ref} not found: read the page again with read_page or find.` };
  const href = el.closest?.('a[href], area[href]')?.href || el.currentSrc || el.src || el.data || '';
  if (!href) return { error: `${ref} is not a link and has no address to download: give the ref of a link, or the url itself.` };
  return { href };
}

export function setValue(ref, value) {
  const el = window.__timonRefs?.get(ref)?.deref();
  if (!el || !el.isConnected) return { error: `Reference ${ref} not found: read the page again with read_page or find.` };
  if (el.tagName === 'INPUT' && el.type === 'password') return { error: 'Password fields are off limits: ask the user to type the password themselves.' };
  const fire = () => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  el.scrollIntoView({ block: 'center', behavior: 'instant' });
  if (el.tagName === 'SELECT') {
    const option = [...el.options].find(o => o.value === String(value)) || [...el.options].find(o => o.text.trim() === String(value).trim());
    if (!option) return { error: 'Option not found. Options: ' + [...el.options].map(o => o.text.trim()).slice(0, 30).join(' | ') };
    el.value = option.value; fire(); return { ok: `Selected option "${option.text.trim()}"` };
  }
  if (el.type === 'checkbox' || el.type === 'radio') {
    const want = value === true || value === 'true' || value === 1 || value === '1';
    if (el.checked !== want) el.click();
    return { ok: el.checked ? 'Checked' : 'Unchecked' };
  }
  if (el.isContentEditable) { el.focus(); el.textContent = String(value); el.dispatchEvent(new InputEvent('input', { bubbles: true })); return { ok: 'Text replaced' }; }
  if (!('value' in el)) return { error: 'This element has no value: use computer with left_click then type.' };
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  el.focus();
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(value)); // works with React-controlled inputs
  fire();
  return { ok: 'Value set' };
}

// Whether a password field is on the page (or in one of its open shadow trees): what a form sends then may be a credential.
export function hasPasswordField() {
  const seek = (root) => {
    if (root.querySelector('input[type="password" i]')) return true;
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot && seek(el.shadowRoot)) return true;
    return false;
  };
  return seek(document);
}

export function isPasswordFocused() {
  const el = document.activeElement;
  return !!el && el.tagName === 'INPUT' && el.type === 'password';
}

// What upload_file attaches files to. `ref` names an element read_page/find gave; with no ref, the page must hold
// exactly one file input. The two functions share their lookup by copy: each one is serialized on its own.
export function inspectFileTarget(ref) {
  let el;
  if (ref) {
    el = window.__timonRefs?.get(ref)?.deref();
    if (!el || !el.isConnected) return { error: `Reference ${ref} not found: read the page again with read_page or find.` };
  } else {
    const inputs = [...document.querySelectorAll('input[type=file]')];
    if (inputs.length === 0) return { error: 'No file input on this page. Open the dialog or section that holds the upload button, then give upload_file the ref of that button (from read_page or find).' };
    if (inputs.length > 1) return { error: `${inputs.length} file inputs on this page: give upload_file the ref of the one (or of its button) from read_page or find.` };
    el = inputs[0];
  }
  if (el.tagName === 'INPUT' && el.type === 'file') {
    if (el.disabled) return { error: 'This file input is disabled.' };
    return { kind: 'input', multiple: el.multiple };
  }
  return { kind: 'other' };
}

// upload_file given a CSS selector or a point instead of a ref: the element is found and given a ref (the same one read_page
// would give it), then everything goes as for a ref. Each page script is serialized on its own, so the numbering is copied.
export function refForSelector(selector) {
  const w = window;
  w.__timonIds ||= new WeakMap(); w.__timonRefs ||= new Map(); w.__timonNext ||= 1;
  let found = [];
  const seek = (root) => {
    found.push(...root.querySelectorAll(selector));
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) seek(el.shadowRoot);
  };
  try { seek(document); } catch { return { error: `Invalid CSS selector: ${selector}` }; }
  if (!found.length) return { none: true };
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const el = found.find(shown) || found[0];
  let r = w.__timonIds.get(el);
  if (!r) { r = 'ref_' + w.__timonNext++; w.__timonIds.set(el, r); w.__timonRefs.set(r, new WeakRef(el)); }
  return { ref: r, count: found.length };
}

export function refAtPoint(x, y) {
  const w = window;
  w.__timonIds ||= new WeakMap(); w.__timonRefs ||= new Map(); w.__timonNext ||= 1;
  let el = document.elementFromPoint(x, y);
  while (el?.shadowRoot?.elementFromPoint(x, y) && el.shadowRoot.elementFromPoint(x, y) !== el) el = el.shadowRoot.elementFromPoint(x, y);
  if (!el) return { none: true };
  let r = w.__timonIds.get(el);
  if (!r) { r = 'ref_' + w.__timonNext++; w.__timonIds.set(el, r); w.__timonRefs.set(r, new WeakRef(el)); }
  return { ref: r, tag: el.tagName.toLowerCase() };
}

export function fileTargetElement(ref) {
  if (ref) return window.__timonRefs?.get(ref)?.deref() || null;
  return document.querySelector('input[type=file]');
}

// What wait_for looks at, once per frame and per poll. `spec` is { text, selector, ref } (each optional); the answer says,
// for each one given, whether it is visible now. Visible means in the layout and not hidden: the text is the one the page
// shows (innerText), compared without regard to case or spacing. A ref no longer in the document is "not visible".
export function waitProbe(spec) {
  const shown = (el) => {
    if (!el || !el.isConnected) return false;
    const s = getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
  };
  const out = {};
  if (typeof spec.text === 'string') {
    const squash = (t) => t.replace(/\s+/g, ' ').trim().toLowerCase();
    out.text = squash(document.body?.innerText || '').includes(squash(spec.text));
  }
  if (typeof spec.selector === 'string') {
    try { out.selector = [...document.querySelectorAll(spec.selector)].some(shown); } catch { return { error: `Invalid CSS selector: ${spec.selector}` }; }
  }
  if (typeof spec.ref === 'string') {
    const el = window.__timonRefs?.get(spec.ref)?.deref();
    out.ref = shown(el);
    out.refKnown = !!window.__timonRefs?.has(spec.ref);
  }
  return out;
}
