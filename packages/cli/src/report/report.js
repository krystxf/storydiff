// The standalone Storydiff report: a story list, a compare stage and a command menu.
// Plain browser JavaScript with no dependencies; html-report.mts inlines it into report.html
// together with the report data.
(() => {
  'use strict';

  /** @typedef {{ src: string, w: number, h: number }} Shot */
  /** @typedef {{ css: string[], html: string, htmlAttrs: Record<string, string>, bodyAttrs: Record<string, string>, w: number, h: number }} Snapshot (css lists keys of data.styles) */
  /** @typedef {{ key: string, look?: string, title: string, name: string, theme: string, status: string, diffPixels?: number, ratio?: number, sizeChanged?: boolean, images?: { before?: Shot, after?: Shot, diff?: Shot }, snapshots?: { before?: Snapshot, after?: Snapshot }, a11y?: A11y | null }} Item */

  /** @typedef {{ id: string, impact: string | null, help: string, helpUrl: string, nodes: { target: (string | string[])[], html: string, failureSummary: string }[] }} A11yRule */
  /** @typedef {{ violations: A11yRule[], incomplete: A11yRule[], newViolations: string[], newNodes: number }} A11y */

  const data = JSON.parse(document.getElementById('report-data').textContent);
  /** @type {Item[]} */
  const items = data.items;
  const meta = data.meta;
  const SCALE = meta.scale || 2; // screenshots are taken at 2x

  const STATUSES = ['changed', 'added', 'removed', 'unchanged'];
  const STATUS_LABEL = { changed: 'Changed', added: 'Added', removed: 'Removed', unchanged: 'Unchanged' };
  const MODES = [
    { id: '2up', label: '2 up', tip: 'Before and after side by side' },
    { id: '1up', label: '1 up', tip: 'Only the new version' },
    { id: 'swipe', label: 'Swipe', tip: 'Swipe between before and after' },
    { id: 'overlay', label: 'Overlay', tip: 'Overlay after on before' },
  ];
  // Modes of older reports' links and saved state.
  const OLD_MODES = { side: '2up', diff: '2up' };
  // The changed pixels are painted in this color (Chromatic's green) over the new version.
  const HIGHLIGHT = [92, 240, 79];
  const FLASH = [180, 77, 255]; // Flash alternates the highlight between green and this purple
  const FOCUS_CELL = 16; // css px: the grid that Focus cuts its clear areas from
  const FOCUS_DIM = 'rgba(14, 15, 22, 0.6)';
  const SEEDS = [
    { label: 'Violet', hue: 275 },
    { label: 'Ocean', hue: 235 },
    { label: 'Forest', hue: 150 },
    { label: 'Sunset', hue: 45 },
    { label: 'Rose', hue: 355 },
  ];
  const order = (status) => STATUSES.indexOf(status);
  // `visual`: what a reviewer looks at (changed, added, removed). `browsable`: every story that can be
  // opened, which adds the unchanged ones that kept a rendered snapshot. The unchanged without one
  // (older captures, a failed snapshot) stay a plain text list.
  const visual = items.filter((i) => i.status !== 'unchanged').sort((a, b) => order(a.status) - order(b.status));
  const unchanged = items.filter((i) => i.status === 'unchanged');
  const hasSnapshot = (i) => Boolean(i.snapshots && (i.snapshots.after || i.snapshots.before));
  // Stories are filed as in Storybook: the title "UI/Forms/Input" is the Input component in the Forms
  // folder inside UI. The list, J/K and the position counter all follow that tree. Folders and
  // components keep the order in which they first appear in the status order, so changes come first.
  function folders(title) {
    const parts = String(title || '').split('/').map((part) => part.trim()).filter(Boolean);
    return parts.length ? parts : ['Stories'];
  }
  function treeOf(list) {
    const root = { kids: new Map() };
    for (const i of list) {
      const parts = folders(i.title);
      let node = root;
      parts.forEach((name, n) => {
        if (!node.kids.has(name)) node.kids.set(name, { name, path: parts.slice(0, n + 1).join('/'), kids: new Map(), items: [] });
        node = node.kids.get(name);
      });
      node.items.push(i);
    }
    return root;
  }
  function flattenTree(node, out = []) {
    for (const kid of node.kids.values()) {
      out.push(...kid.items);
      flattenTree(kid, out);
    }
    return out;
  }
  const countIn = (node) => node.items.length + [...node.kids.values()].reduce((n, kid) => n + countIn(kid), 0);
  const browsable = flattenTree(treeOf([...visual, ...unchanged.filter(hasSnapshot)]));
  // A story is captured once per theme. As in Storybook, the list shows the story once and the theme
  // is a switch: `variants` holds a story's captures, one per theme.
  const storyOf = (i) => (i.key.endsWith(`__${i.theme}`) ? i.key.slice(0, -(i.theme.length + 2)) : i.key);
  const variants = new Map();
  for (const i of browsable) variants.set(storyOf(i), [...(variants.get(storyOf(i)) || []), i]);
  const variantsOf = (i) => variants.get(storyOf(i)) || [i];
  const THEMES = [...new Set(browsable.map((i) => i.theme))];
  /** The capture with the most to look at: changed before added, removed, unchanged. */
  const worstOf = (i) => variantsOf(i).reduce((a, v) => (order(v.status) < order(a.status) ? v : a));
  const textOnly = unchanged.filter((i) => !hasSnapshot(i));
  const count = (status) => items.filter((i) => i.status === status).length;

  const $ = (id) => document.getElementById(id);
  /** Create an element: h('button', { class: 'row', onclick }, child, 'text'). */
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === false || v == null) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'style') Object.assign(el.style, v);
      else if (k === 'vars') for (const [name, value] of Object.entries(v)) el.style.setProperty(name, value);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) el.append(c);
    return el;
  }
  const shape = (status) => h('span', { class: 'shape', 'data-status': status, 'aria-hidden': 'true' });
  const number = (n) => n.toLocaleString('en-US');
  const storyName = (i) => `${i.title} › ${i.name}`;
  /** A title as it is shown: "UI/Forms/Input" reads "UI / Forms / Input". (Approving uses the title as it is.) */
  const shownTitle = (title) => folders(title).join(' / ');
  const size = (shot) => `${Math.round(shot.w / SCALE)} × ${Math.round(shot.h / SCALE)}`;

  // ---- shapes -------------------------------------------------------------------------
  // SHAPES (Material's shapes as polygons with the same number of points, so that CSS can morph
  // one into another) comes from packages/ui/shapes.js, which html-report.mts inlines ahead of this file.
  for (const [name, value] of Object.entries(SHAPES)) document.documentElement.style.setProperty(`--shape-${name}`, value);
  document.head.append(
    h(
      'style',
      null,
      `[data-status="changed"]{--shape:var(--shape-burst)}[data-status="added"]{--shape:var(--shape-clover)}` +
        `[data-status="removed"]{--shape:var(--shape-square)}[data-status="unchanged"]{--shape:var(--shape-circle)}` +
        `.divider .shape{--shape:var(--shape-cookie)}.divider.dragging .shape{--shape:var(--shape-circle)}` +
        `.stage-empty .shape{--shape:var(--shape-cookie)}` +
        `@media (prefers-reduced-motion:no-preference){.stage-empty .shape{animation:turn 24s linear infinite,morph 12s var(--fade) infinite}}` +
        `@keyframes morph{0%,100%{clip-path:var(--shape-cookie)}25%{clip-path:var(--shape-clover)}50%{clip-path:var(--shape-flower)}75%{clip-path:var(--shape-burst)}}`,
    ),
  );

  // ---- state --------------------------------------------------------------------------
  const store = {
    get(key) {
      try {
        return localStorage.getItem(`storydiff-${key}`);
      } catch {
        return null; // storage can be blocked for local files
      }
    },
    set(key, value) {
      try {
        localStorage.setItem(`storydiff-${key}`, value);
        return true;
      } catch {
        return false;
      }
    },
  };

  // Which stories the reader has marked as viewed. It is a note for this reader only: it lives
  // in this browser's storage, is sent nowhere and approves nothing. A story is remembered by
  // how it looks, so the mark carries over to the next report until the story changes again.
  // When the CLI opened the report (`storydiff --review`), "viewed" is "approved": the CLI's
  // local server keeps the approvals, and `review` holds the state of that conversation. There a
  // story is decided as a whole, in all its themes at once (see storyState); here, in a file, a
  // mark is per capture (story and theme).
  const review = meta.review ? { ended: /** @type {string | null} */ (null), error: '' } : null;
  const viewedLooks = (() => {
    if (review) return new Set();
    try {
      return new Set(JSON.parse(store.get('viewed') || '[]'));
    } catch {
      return new Set();
    }
  })();
  let viewedKept = true;
  const isViewed = (i) => viewedLooks.has(i.look);
  /** Review mode: the reasons of the rejected captures, by look (a rejected story's reason is on each of its themes). */
  let rejectedReasons = /** @type {Record<string, string>} */ ({});
  /** Review mode: captures approved before at other pixels, by look: their story changed since it was approved. */
  let changedLooks = new Set();
  const isRejected = (i) => Boolean(review) && Object.hasOwn(rejectedReasons, i.look);
  const isDecided = (i) => isViewed(i) || isRejected(i);
  function saveViewed() {
    if (review) return;
    // Newest last; old reports' marks drop off the front.
    viewedKept = store.set('viewed', JSON.stringify([...viewedLooks].slice(-3000)));
  }
  const state = {
    filter: 'all',
    query: '',
    key: /** @type {string | null} */ (null),
    theme: store.get('theme') || THEMES[0] || '',
    mode: '2up',
    opacity: 50,
    split: 0.5,
    fit: true,
    zoom: 1,
    atFit: false, // the zoom is the Fit stop
    x: 0,
    y: 0,
    a11y: store.get('a11y') === '1',
    diff: store.get('diff') !== '0', // the changed pixels in green over the new version
    focusDiff: false, // dim all but the changed areas
    flash: false, // blink the highlight
    live: Boolean(meta.live) && store.get('live') !== '0', // stories served by the CLI (--review) run for real
  };
  const app = $('app');
  const stage = $('stage');
  const current = () => browsable.find((i) => i.key === state.key) || null;
  const matches = (i) => !state.query || `${storyName(i)} ${i.theme}`.toLowerCase().includes(state.query);
  /** Violating elements axe found in a story (the list is cut at 20 per rule). */
  const issueCount = (i) => (i.a11y ? i.a11y.violations.reduce((n, r) => n + r.nodes.length, 0) : 0);
  const newIssueCount = (i) => (i.a11y ? i.a11y.newNodes || 0 : 0);
  const withIssues = browsable.filter((i) => issueCount(i) > 0);
  const inFilter = (i) => (state.filter === 'all' ? true : state.filter === 'a11y' ? issueCount(i) > 0 : i.status === state.filter);
  /** One capture per story that passes the filter and the search: the open one, else the one in the
   *  current theme, else the first that passes. */
  function shown() {
    const out = [];
    const seen = new Set();
    for (const i of browsable) {
      const story = storyOf(i);
      if (seen.has(story)) continue;
      seen.add(story);
      const all = variantsOf(i);
      const ok = all.filter((v) => inFilter(v) && matches(v));
      if (ok.length) out.push(all.find((v) => v.key === state.key) || ok.find((v) => v.theme === state.theme) || ok[0]);
    }
    return out;
  }

  // ---- header and tally -----------------------------------------------------------------
  function renderMeta() {
    const parts = [];
    if (meta.prUrl) parts.push(h('span', null, h('a', { href: meta.prUrl }, meta.prLabel)));
    if (meta.label) parts.push(h('span', null, meta.label));
    if (meta.sha) parts.push(h('span', null, meta.sha));
    parts.push(h('span', null, meta.generated));
    $('meta').replaceChildren(...parts);
  }

  function renderTally() {
    const tally = $('tally');
    tally.classList.toggle('filtered', state.filter !== 'all');
    // Later calls only update the buttons that are there: new elements would not animate.
    if (tally.children.length) {
      for (const b of tally.children) {
        const on = state.filter === b.dataset.status;
        b.setAttribute('aria-pressed', String(on));
        b.dataset.tip = on ? 'Show all stories' : `Show only ${STATUS_LABEL[b.dataset.status].toLowerCase()} stories`;
      }
      return;
    }
    tally.replaceChildren(
      ...STATUSES.filter((s) => count(s) > 0).map((s) =>
        h(
          'button',
          {
            type: 'button',
            'data-status': s,
            'aria-pressed': String(state.filter === s),
            'data-tip': state.filter === s ? 'Show all stories' : `Show only ${STATUS_LABEL[s].toLowerCase()} stories`,
            vars: { '--share': String(Math.max(count(s) / items.length, 0.12)) },
            onclick: () => setFilter(state.filter === s ? 'all' : s),
          },
          shape(s),
          h('span', { class: 'count' }, number(count(s))),
          h('span', { class: 'name' }, STATUS_LABEL[s]),
        ),
      ),
    );
  }

  function setFilter(filter) {
    state.filter = filter;
    renderTally();
    renderList();
    const list = shown();
    if (!list.some((i) => i.key === state.key)) select(list[0] ? list[0].key : null);
    else renderPosition();
  }

  // ---- list ---------------------------------------------------------------------------
  function fact(i) {
    if (i.status === 'changed') {
      const parts = [];
      if (i.diffPixels != null) parts.push(`${number(i.diffPixels)} px`);
      if (i.sizeChanged) parts.push('resized');
      return parts.join(', ');
    }
    if (i.status === 'unchanged') return 'no changes';
    return i.status === 'added' ? 'new story' : 'removed';
  }

  const issues = (n) => `${number(n)} accessibility issue${n === 1 ? '' : 's'}`;
  const issuesText = (i) => `${issues(issueCount(i))}${newIssueCount(i) ? ` (${number(newIssueCount(i))} new)` : ''}`;
  /** A warning sign and a count after a story's name, in the error tone when some of it is new. */
  function a11yBadge(i) {
    const n = issueCount(i);
    if (!n) return null;
    const badge = h('span', { class: 'a11y-badge', role: 'img', 'aria-label': issuesText(i), 'data-tip': issuesText(i), 'data-new': newIssueCount(i) > 0 });
    badge.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2 14.3 13H1.7L8 2.2ZM8 6.4v3.2M8 11.4v.2"/></svg>';
    badge.append(String(n));
    return badge;
  }

  /** A story's captures that need a look: the themes it changed in. */
  const toReview = (i) => variantsOf(i).filter((v) => v.status !== 'unchanged');
  /** A story's row is viewed (in review: approved) when every capture of it that needs a look is, and rejected when any is. */
  const storyViewed = (i) => toReview(i).length > 0 && toReview(i).every(isViewed);
  const storyRejected = (i) => toReview(i).some(isRejected);
  /** Review mode: what was decided about a story, in all its themes. 'open' also when one theme changed again
   *  after the story was approved (its approval was for other pixels). null: nothing of it changed. */
  const storyState = (i) => (!i || !toReview(i).length ? null : storyRejected(i) ? 'rejected' : storyViewed(i) ? 'approved' : 'open');
  /** One capture per story that needs a decision, in the order of the list. */
  const reviewStories = [...new Map(visual.map((i) => [storyOf(i), i])).values()];
  const themeList = (themes) => (themes.length > 1 ? `${themes.slice(0, -1).join(', ')} and ${themes[themes.length - 1]}` : themes[0] || '');
  /** Review mode, an undecided story that was (partly) approved before: which themes are asked about again, and why. */
  function reopened(i) {
    const open = toReview(i).filter((v) => !isDecided(v));
    if (!open.length || open.length === toReview(i).length && !open.some((v) => changedLooks.has(v.look))) return '';
    const themes = THEMES.length > 1 ? `${open.map((v) => v.theme).join(' + ')} ` : '';
    return open.some((v) => changedLooks.has(v.look)) ? `${themes}changed since you approved` : `${themes}not approved yet`;
  }
  /** The themes that need a look (when there are several themes), then what changed in the shown one. */
  function rowSub(i) {
    const shownOne = i.status === 'unchanged' ? worstOf(i) : i;
    const themes = THEMES.length > 1 && toReview(i).length ? `${toReview(i).map((v) => v.theme).join(' + ')} · ` : '';
    if (review && storyState(i) === 'open' && reopened(i)) return `${reopened(i)} · ${fact(worstOf(i))}`;
    const mark = storyViewed(i) ? (review ? 'Approved · ' : 'Viewed · ') : storyRejected(i) ? 'Rejected · ' : '';
    return `${mark}${themes}${fact(shownOne)}`;
  }

  function renderProgress() {
    // In a review the stories are counted, each with all its themes; in a file, the captures (story and theme).
    const units = review ? reviewStories : visual;
    const done = review ? units.filter((i) => storyState(i) === 'approved').length : units.filter(isViewed).length;
    $('progress').hidden = !visual.length;
    const rejectedCount = review ? units.filter((i) => storyState(i) === 'rejected').length : 0;
    $('progress-text').textContent = review
      ? `${number(done + rejectedCount)} of ${number(units.length)} decided: ${number(done)} approved, ${number(rejectedCount)} rejected`
      : `${number(done)} of ${number(units.length)} viewed`;
    $('progress-fill').style.width = `${units.length ? (done / units.length) * 100 : 0}%`;
    $('progress-fill-rejected').style.width = `${units.length ? (rejectedCount / units.length) * 100 : 0}%`;
    $('clear-viewed').hidden = !done || Boolean(review);
    if (review) return renderReview();
    $('progress-note').textContent = viewedKept
      ? 'Your marks are saved in this browser only. Nobody else sees them, and they do not approve anything.'
      : 'This browser does not let the page save your marks, so they last until you close it. They do not approve anything.';
  }

  /** The captures a decision about this story covers: every theme it changed in. */
  const storyLooks = (i) => toReview(i).map((v) => v.look).filter(Boolean);
  function setViewed(item, on) {
    if (!item) return;
    if (review) {
      // The whole story, in every theme it changed in.
      if (!storyLooks(item).length) return;
      reviewSend('/decide', { looks: storyLooks(item), decision: on ? 'approved' : null });
      // Approving moves on to the next story that still needs a decision (the answer comes back a moment later).
      if (on && current() && storyOf(item) === storyOf(current())) nextUnviewed(item);
      return;
    }
    if (!item.look) return;
    viewedLooks.delete(item.look);
    if (on) viewedLooks.add(item.look);
    saveViewed();
    renderViewed();
  }
  /** V: approve the open story or withdraw its approval (in a review); mark the capture on screen (in a file). */
  const toggleViewed = () => {
    const item = current();
    setViewed(item, review ? storyState(item) !== 'approved' : !isViewed(item));
  };

  /** Show the marks on the rows that are already there, without rebuilding the list. */
  function renderViewed() {
    for (const row of document.querySelectorAll('.row')) {
      const i = browsable.find((v) => v.key === row.dataset.key);
      row.toggleAttribute('data-viewed', storyViewed(i));
      row.toggleAttribute('data-rejected', storyRejected(i));
      row.querySelector('.sub').textContent = rowSub(i);
    }
    const item = current();
    const button = $('viewed');
    // Only what changed is reviewed. In a review the buttons decide the story, so they are there on a theme
    // it did not change in too.
    button.hidden = !item || (review ? !toReview(item).length : item.status === 'unchanged');
    if (item && !button.hidden) {
      const on = review ? storyState(item) === 'approved' : isViewed(item);
      button.setAttribute('aria-pressed', String(on));
      button.setAttribute('data-tip', review ? (on ? 'Withdraw approval' : 'Approve this story') : on ? 'Mark as not viewed' : 'Mark as viewed');
      if (review) button.disabled = Boolean(review.ended);
    }
    const rejectButton = $('reject-story');
    rejectButton.hidden = !review || button.hidden;
    if (!rejectButton.hidden && item) {
      const on = storyState(item) === 'rejected';
      rejectButton.setAttribute('aria-pressed', String(on));
      rejectButton.setAttribute('data-tip', on ? 'Edit the reason or withdraw the rejection' : 'Reject this story');
      rejectButton.querySelector('span').textContent = on ? 'Rejected' : 'Reject';
      rejectButton.disabled = Boolean(review.ended);
    }
    // A decision covers every theme the story changed in: the buttons say so when there are several.
    if (review) {
      const themes = item ? toReview(item).map((v) => v.theme) : [];
      for (const b of [button, rejectButton]) {
        if (themes.length > 1) b.setAttribute('data-tip-note', `For the ${themeList(themes)} themes`);
        else b.removeAttribute('data-tip-note');
      }
    }
    renderProgress();
  }

  function clearViewed() {
    for (const i of visual) viewedLooks.delete(i.look);
    saveViewed();
    renderViewed();
  }

  // ---- review mode: approvals live in the CLI that opened the report ----
  const reviewHeaders = () => ({ 'content-type': 'application/json', 'x-storydiff-token': review ? meta.review.token : '' });
  const stories = (n) => `${number(n)} ${n === 1 ? 'story' : 'stories'}`;
  const reviewEndText = () => {
    if (review.ended === 'stopped') return 'The review has ended';
    const approved = reviewStories.filter((i) => storyState(i) === 'approved').length;
    const rejected = reviewStories.filter((i) => storyState(i) === 'rejected').length;
    const open = reviewStories.length - approved - rejected;
    if (review.ended === 'submitted') {
      return `Review submitted: ${number(approved)} approved, ${number(rejected)} rejected${open ? `, ${number(open)} not reviewed` : ''}`;
    }
    return `All ${stories(reviewStories.length)} approved`;
  };

  /** The review is over: the page gives way to a plain end screen with nothing to press. */
  function showEnd() {
    if (review.over) return;
    review.over = true;
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    app.hidden = true;
    document.body.append(
      h(
        'main',
        { class: 'review-end', id: 'review-end' },
        h(
          'div',
          { class: 'review-end-card' },
          h('span', { class: 'shape', 'aria-hidden': 'true' }),
          h('h1', null, 'storydiff'),
          h('p', { class: 'review-end-result', id: 'review-end-result' }, reviewEndText()),
          h('p', null, 'You can close this tab and go back to your terminal.'),
        ),
      ),
    );
    document.title = 'Storydiff review finished';
    try {
      window.close(); // browsers only allow it for windows a script opened; the screen stays when it does nothing
    } catch {
      // ignore
    }
  }

  function applyReviewState(s) {
    viewedLooks.clear();
    for (const look of s.approved) viewedLooks.add(look);
    rejectedReasons = { ...s.rejected };
    changedLooks = new Set(s.changedSince || []);
    if (s.ended) review.ended = s.ended;
    review.error = '';
    renderViewed();
  }

  /** Ask the CLI's server to change something. On failure the old state stays and the error is shown. */
  async function reviewSend(endpoint, body = {}) {
    if (review.ended) return;
    try {
      const res = await fetch(meta.review.api + endpoint, { method: 'POST', headers: reviewHeaders(), body: JSON.stringify(body) });
      const reply = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(reply.error || `The server answered ${res.status}`);
      applyReviewState(reply);
    } catch (e) {
      review.error = `Could not save: ${e instanceof Error ? e.message : e}`;
      if (review.ended) review.error = '';
      renderViewed();
    }
  }

  function renderReview() {
    const finished = reviewStories.every((i) => storyState(i) !== 'open') || Boolean(review.ended);
    const note = $('progress-note');
    note.textContent = review.error
      ? review.error
      : review.ended
        ? reviewEndText()
        : 'Decisions are saved on this computer. A decision is for the whole story, in every theme. When every story is approved the command that opened this report continues. Otherwise press Submit review to send your decisions.';
    note.classList.toggle('error', Boolean(review.error));
    $('review-actions').hidden = false;
    $('approve-all').disabled = finished;
    $('submit-review').disabled = Boolean(review.ended);
    if (review.ended) showEnd();
    $('viewed').querySelector('span').textContent = storyState(current()) === 'approved' ? 'Approved' : 'Approve';
  }

  /** Send the decisions. With stories still undecided the reviewer is asked first. */
  function askSubmit() {
    if (!review || review.ended) return;
    const open = reviewStories.filter((i) => storyState(i) === 'open').length;
    if (!open) return void reviewSend('/submit');
    $('submit-text').textContent = `${stories(open)} ${open === 1 ? 'is' : 'are'} not reviewed yet. ${open === 1 ? 'It' : 'They'} will be reported as not reviewed.`;
    submitOpener = document.activeElement;
    submitDialog.showModal();
    $('submit-keep').focus();
  }
  const submitDialog = $('submit-dialog');
  let submitOpener = null;
  submitDialog.addEventListener('close', () => {
    if (submitDialog.open) return;
    // Back to the button that asked (or the page, when the command menu did).
    const back = submitOpener && submitOpener.isConnected && submitOpener !== document.body ? submitOpener : $('submit-review');
    submitOpener = null;
    if (!back.disabled) back.focus();
  });
  submitDialog.addEventListener('click', (e) => e.target === submitDialog && submitDialog.close()); // the backdrop

  function startReview() {
    const get = () => fetch(`${meta.review.api}/state`).then((r) => r.json());
    get().then(applyReviewState, () => {
      review.error = 'Could not reach the command that opened this report.';
      renderViewed();
    });
    const events = new EventSource(`${meta.review.api}/events`);
    events.addEventListener('state', (e) => {
      const s = JSON.parse(e.data);
      applyReviewState(s);
      if (s.ended) events.close();
    });
    events.onerror = () => {
      // The CLI is gone (finished, stopped or crashed): nothing more can be approved.
      events.close();
      review.ended = review.ended || 'stopped';
      renderViewed();
    };
  }

  // The reject dialog: a reason (optional), then the story is rejected in all its themes and the next one opens.
  const rejectDialog = $('reject-dialog');
  let rejecting = null;
  let rejectOpener = null;
  function rejectStory(item) {
    if (!review || review.ended || !item || !storyLooks(item).length) return;
    rejecting = item;
    rejectOpener = document.activeElement;
    const themes = toReview(item).map((v) => v.theme);
    $('reject-title').textContent = `Reject ${item.name}`;
    $('reject-story-name').textContent = `${shownTitle(item.title)} › ${item.name}${THEMES.length > 1 ? ` · ${capital(themeList(themes))} theme${themes.length > 1 ? 's' : ''}` : ''}`;
    const rejectedOne = toReview(item).find(isRejected);
    $('reject-reason').value = rejectedOne ? rejectedReasons[rejectedOne.look] : '';
    $('reject-withdraw').hidden = !rejectedOne;
    rejectDialog.showModal();
    $('reject-reason').focus();
  }
  function submitReject() {
    const item = rejecting;
    rejectDialog.close();
    if (!item) return;
    // The reason is kept on each of the story's captures.
    reviewSend('/decide', { looks: storyLooks(item), decision: 'rejected', reason: $('reject-reason').value.trim() });
    if (current() && storyOf(item) === storyOf(current())) nextUnviewed(item);
  }
  rejectDialog.addEventListener('close', () => {
    if (rejectDialog.open) return; // the dialog was opened again before this event came
    rejecting = null;
    if (rejectOpener && rejectOpener.isConnected && !rejectOpener.disabled) rejectOpener.focus();
    rejectOpener = null;
  });
  $('reject-form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitReject();
  });
  $('reject-reason').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submitReject();
    }
  });
  $('reject-cancel').addEventListener('click', () => rejectDialog.close());
  $('reject-withdraw').addEventListener('click', () => {
    const item = rejecting;
    rejectDialog.close();
    if (item) reviewSend('/decide', { looks: storyLooks(item), decision: null });
  });
  rejectDialog.addEventListener('click', (e) => e.target === rejectDialog && rejectDialog.close()); // the backdrop
  $('reject-story').addEventListener('click', () => rejectStory(current()));

  /** Go to the next story not decided yet (in a review), or the next capture not viewed yet (in a file),
   *  wrapping around. */
  function nextUnviewed(skip) {
    if (review) return nextUndecidedStory();
    const item = current();
    const open = (v) => v.status !== 'unchanged' && !isDecided(v) && v !== skip && v !== item && inFilter(v) && matches(v);
    const byTheme = (story) => [...variantsOf(story)].sort((a, b) => THEMES.indexOf(a.theme) - THEMES.indexOf(b.theme));
    const all = shown().flatMap(byTheme);
    const at = item ? all.indexOf(item) : -1;
    let order = [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0))];
    if (skip && item) order = [...order.filter((v) => storyOf(v) === storyOf(item)), ...order];
    const next = order.find(open);
    if (next) select(next.key);
  }
  /** Review mode: the next story in the list's order that still needs a decision, after the open one (which
   *  is skipped: it was just decided, and its new state comes back from the server a moment later). It opens
   *  in a theme that needs the decision, the current theme when that is one. */
  function nextUndecidedStory() {
    const item = current();
    const list = shown();
    const at = item ? list.findIndex((i) => storyOf(i) === storyOf(item)) : -1;
    const order = [...list.slice(at + 1), ...list.slice(0, Math.max(at, 0))];
    const next = order.find((i) => storyState(i) === 'open');
    if (!next) return;
    const open = toReview(next).filter((v) => !isDecided(v));
    const pick = open.find((v) => v.theme === state.theme) || [...open].sort((a, b) => THEMES.indexOf(a.theme) - THEMES.indexOf(b.theme))[0] || next;
    select(pick.key);
  }

  const TREE_ICONS = {
    folder: '<path d="M1.75 4.5c0-.83.67-1.5 1.5-1.5h2.7l1.5 1.5h5.3c.83 0 1.5.67 1.5 1.5v6c0 .83-.67 1.5-1.5 1.5h-9.5c-.83 0-1.5-.67-1.5-1.5z"/>',
    component: '<rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2.5"/><path d="M8 2.25v11.5M2.25 8h11.5"/>',
  };
  function treeIcon(component) {
    const span = h('span', { class: 'tree-icon', 'aria-hidden': 'true' });
    span.innerHTML = `<svg viewBox="0 0 16 16">${TREE_ICONS[component ? 'component' : 'folder']}</svg>`; // a constant, not data
    return span;
  }
  /** A story in the tree: its result's shape where Storybook has the bookmark, then the name, the theme and a small preview. */
  function rowFor(i, depth) {
    return h(
      'button',
      { type: 'button', class: 'row', 'data-key': i.key, 'data-story': storyOf(i), 'data-status': worstOf(i).status, 'data-viewed': storyViewed(i), 'data-rejected': storyRejected(i), 'aria-current': String(Boolean(current()) && storyOf(current()) === storyOf(i)), vars: { '--depth': String(depth) }, onclick: () => select(i.key, true) },
      shape(worstOf(i).status),
      h('span', { class: 'title-line' }, h('span', { class: 'name' }, i.name), h('span', { class: 'sub' }, rowSub(i)), a11yBadge(i)),
    );
  }

  function renderList() {
    const list = $('list');
    const rows = shown();
    const nodes = [];
    const walk = (node, depth) => {
      for (const kid of node.kids.values()) {
        const component = kid.items.length > 0;
        const open = !isCollapsed(kid.path);
        nodes.push(
          h(
            'button',
            {
              type: 'button',
              class: `group-title group-toggle ${component ? 'tree-component' : 'tree-folder'}`,
              'data-title': kid.path,
              'aria-expanded': String(open),
              vars: { '--depth': String(depth) },
              onclick: () => toggleGroup(kid.path),
            },
            h('span', { class: 'chevron', 'aria-hidden': 'true' }),
            treeIcon(component),
            h('span', { class: 'group-name' }, kid.name),
            h('span', { class: 'group-count' }, number(countIn(kid))),
          ),
        );
        if (!open) continue;
        for (const i of kid.items) nodes.push(rowFor(i, depth + 1));
        walk(kid, depth + 1);
      }
    };
    const tree = treeOf(rows);
    walk(tree, 0);
    const same = state.filter === 'all' || state.filter === 'unchanged' ? textOnly.filter(matches) : [];
    if (same.length) {
      nodes.push(
        h(
          'details',
          { open: state.filter === 'unchanged' || !rows.length },
          h('summary', { class: 'group-title' }, `${number(same.length)} unchanged${rows.some((i) => i.status === 'unchanged') ? ', not shown' : ''}`),
          h('ul', { class: 'unchanged-list' }, same.map((i) => h('li', null, `${storyName(i)} (${i.theme})`))),
        ),
      );
    }
    if (!nodes.length) {
      nodes.push(
        h('p', { class: 'list-empty' }, 'No story matches. ', h('button', { type: 'button', onclick: clearFilters }, 'Show all stories')),
      );
    }
    list.replaceChildren(...nodes);
  }

  function clearFilters() {
    state.query = '';
    $('search').value = '';
    setFilter('all');
  }

  // ---- detail -------------------------------------------------------------------------
  function select(key, fromList) {
    state.key = key;
    a11yHover = [];
    a11yPinned = null;
    const item = current();
    if (item && item.status !== 'changed') state.mode = 'single';
    else if (state.mode === 'single') state.mode = '2up';
    // A story opens at 100%, or at Fit when it is larger than its pane (see baseView).
    state.fit = true;
    state.atFit = true;
    // Moving to a story in a collapsed section opens the section, so the current row always shows.
    if (item && !fromList) {
      const parts = folders(item.title);
      const closed = parts.map((_, n) => parts.slice(0, n + 1).join('/')).filter((path) => collapsed.has(path));
      for (const path of closed) setCollapsed(path, false);
      if (closed.length) renderList();
    }
    if (item && item.theme !== state.theme) {
      state.theme = item.theme;
      store.set('theme', item.theme);
      // The rows were built for the other theme (a row opens the capture it was built with): build them again.
      const focused = document.activeElement && document.activeElement.closest('.row') ? storyOf(item) : null;
      renderList();
      if (focused) document.querySelector(`.row[data-story="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
    for (const row of document.querySelectorAll('.row')) row.setAttribute('aria-current', String(Boolean(item) && row.dataset.story === storyOf(item)));
    renderThemes();
    if (!fromList) revealRow();
    app.classList.remove('list-open');
    renderDetail(true);
  }

  /** Scroll the list, and only the list, until the current row shows. (scrollIntoView would
   *  also scroll a page that embeds the report in a frame.) */
  /** Scroll the list to the first story filed under a folder path, with its heading at the top. */
  function revealFolder(path) {
    const inside = (title) => {
      const own = folders(title);
      return path.every((name, n) => own[n] === name);
    };
    const find = () => [...document.querySelectorAll('#list .group-title[data-title]')].find((el) => inside(el.dataset.title));
    const closed = path.map((_, n) => path.slice(0, n + 1).join('/')).filter((p) => collapsed.has(p));
    for (const p of closed) setCollapsed(p, false);
    if (closed.length) renderList();
    let heading = find();
    if (!heading) {
      clearFilters(); // the folder is filtered out
      heading = find();
    }
    if (!heading) return;
    app.classList.add('list-open'); // the list is a drawer on a phone
    const list = $('list');
    list.scrollTo({ top: list.scrollTop + heading.getBoundingClientRect().top - list.getBoundingClientRect().top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    heading.nextElementSibling?.focus({ preventScroll: true });
  }

  // Sections of the list the reader collapsed, kept in this browser. A search shows every match.
  const collapsed = (() => {
    try {
      return new Set(JSON.parse(store.get('collapsed') || '[]'));
    } catch {
      return new Set();
    }
  })();
  const isCollapsed = (title) => !state.query && collapsed.has(title);
  function setCollapsed(title, on) {
    if (on) collapsed.add(title);
    else collapsed.delete(title);
    store.set('collapsed', JSON.stringify([...collapsed]));
  }
  function toggleGroup(title) {
    const list = $('list');
    const top = list.scrollTop;
    setCollapsed(title, !collapsed.has(title));
    renderList();
    list.scrollTop = top;
    [...list.querySelectorAll('.group-toggle')].find((el) => el.dataset.title === title)?.focus({ preventScroll: true });
  }

  // ---- theme ------------------------------------------------------------------------------
  /** The theme switch: one option per theme the open story was captured in. It is for looking: a review decides
   *  the story in all its themes at once. */
  const capital = (t) => `${t[0].toUpperCase()}${t.slice(1)}`;
  function renderThemes() {
    const item = current();
    const all = item ? variantsOf(item) : [];
    $('theme-field').hidden = all.length < 2;
    if (all.length < 2) openThemes(false);
    $('themes').dataset.value = item ? item.theme : '';
    $('theme-label').textContent = item ? capital(item.theme) : '';
    $('theme-menu').replaceChildren(
      ...all.map((v) =>
        h(
          'div',
          { class: 'menu-item', role: 'option', id: `theme-option-${v.theme}`, 'data-value': v.theme, 'aria-selected': String(v === item), onclick: () => chooseTheme(v.theme) },
          h('span', { class: 'menu-check', 'aria-hidden': 'true' }),
          capital(v.theme),
        ),
      ),
    );
  }
  /** The theme menu: a listbox under its button, moved through with the arrow keys. */
  function openThemes(on) {
    const menu = $('theme-menu');
    if (menu.hidden === !on) return;
    menu.hidden = !on;
    $('themes').setAttribute('aria-expanded', String(on));
    if (on) {
      hideTip();
      markTheme(menu.querySelector('[aria-selected="true"]') || menu.firstElementChild);
      menu.focus();
    }
  }
  function markTheme(option) {
    const menu = $('theme-menu');
    for (const o of menu.children) o.toggleAttribute('data-active', o === option);
    if (option) menu.setAttribute('aria-activedescendant', option.id);
  }
  function chooseTheme(theme) {
    openThemes(false);
    $('themes').focus();
    setTheme(theme);
  }
  /** Show the open story in another theme. With no theme given, the next one. */
  function setTheme(theme) {
    const item = current();
    if (!item) return;
    const all = variantsOf(item);
    const next = theme ? all.find((v) => v.theme === theme) : all[(all.indexOf(item) + 1) % all.length];
    if (!next || next.key === item.key) return;
    select(next.key, true);
    renderList(); // the row shows this theme's preview
    renderPosition();
  }

  function revealRow() {
    const row = document.querySelector('.row[aria-current="true"]');
    if (!row) return;
    const list = $('list');
    const [r, l] = [row.getBoundingClientRect(), list.getBoundingClientRect()];
    if (r.top < l.top) list.scrollTop -= l.top - r.top + 8;
    else if (r.bottom > l.bottom) list.scrollTop += r.bottom - l.bottom + 8;
  }

    function step(by) {
    const list = shown();
    const at = list.findIndex((i) => i.key === state.key);
    const next = list[at + by];
    if (next) select(next.key);
  }

  function renderPosition() {
    const list = shown();
    const at = list.findIndex((i) => i.key === state.key);
    $('position').textContent = at < 0 ? '' : `${at + 1} of ${list.length}`;
    $('prev').disabled = at <= 0;
    $('next').disabled = at < 0 || at >= list.length - 1;
  }

  function renderDetail(swap) {
    const item = current();
    renderPosition();
    renderViewed();
    $('toolbar').hidden = !item;
    $('foot').hidden = !item;
    $('detail').classList.toggle('no-foot', !item);
    if (!item) {
      $('story-title').textContent = browsable.length ? 'No story selected' : 'No visual changes';
      $('story-facts').replaceChildren();
      renderA11y(true);
      renderStage(false);
      return;
    }
    // Each folder of the title is a button: it scrolls the list to the first story inside it.
    const parts = folders(item.title);
    $('story-title').replaceChildren(
      h(
        'span',
        { class: 'component' },
        parts.flatMap((name, n) => [
          n ? ' / ' : null,
          h('button', { type: 'button', class: 'crumb', 'data-tip': `Show ${parts.slice(0, n + 1).join(' / ')} in the list`, onclick: () => revealFolder(parts.slice(0, n + 1)) }, name),
        ]),
        ' › ',
      ),
      item.name,
    );
    // The theme is in the theme select, and sizes are not shown: the result, and how much changed.
    const facts = [h('span', { class: 'status', 'data-status': item.status }, shape(item.status), STATUS_LABEL[item.status])];
    if (THEMES.length < 2 && item.theme) facts.push(h('span', null, `${item.theme} theme`)); // no select to say it
    if (item.status === 'changed' && item.diffPixels != null) {
      facts.push(h('span', null, `${number(item.diffPixels)} px differ (${((item.ratio || 0) * 100).toFixed(2)}%)`));
    }
    if (issueCount(item)) {
      facts.push(h('button', { type: 'button', class: 'a11y-fact', 'data-new': newIssueCount(item) > 0, 'data-tip': 'Show the accessibility issues', onclick: () => setA11y(true) }, issuesText(item)));
    }
    if (!visual.length) facts.push(h('span', null, 'No visual changes'));
    $('story-facts').replaceChildren(...facts);
    renderA11y(Boolean(swap));

    const changed = item.status === 'changed';
    $('modes').hidden = !changed;
    for (const b of $('modes').children) b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode));
    $('blend').hidden = state.mode !== 'overlay';
    $('blink').hidden = !['1up', 'swipe', 'overlay'].includes(state.mode);
    renderDiffControls();
    renderLive();
    $('approve').hidden = !(changed && meta.approvals) || Boolean(review); // approving by comment is for CI
    $('approve-text').textContent = `approve changes ${storyName(item)}`;
    // Nothing to put under the stage: give the room to the screenshot.
    $('foot').hidden = $('blend').hidden && $('blink').hidden && $('approve').hidden;
    $('detail').classList.toggle('no-foot', $('foot').hidden);
    renderStage(swap);
    const hash = `#${encodeURIComponent(item.key)}${changed && state.mode !== '2up' ? `:${state.mode}` : ''}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
  }


  function setMode(mode) {
    const item = current();
    if (!item || item.status !== 'changed') return;
    state.mode = mode;
    state.fit = true;
    state.atFit = true;
    renderDetail(false);
  }

  // ---- stage --------------------------------------------------------------------------
  let canvasSize = { w: 1, h: 1 };

  /** Which snapshot each layer of the current mode needs: [layer name, 'before' | 'after']. */
  function neededSnapshots(item, mode) {
    if (mode === 'single') return [['only', item.images && !item.images.after ? 'before' : 'after']];
    return [['before', 'before'], ['after', 'after']];
  }
  /** Every layer the mode needs has a snapshot. */
  function hasSnapshots(item, mode) {
    const needed = neededSnapshots(item, mode);
    return needed.every(([, which]) => item.snapshots && item.snapshots[which]);
  }
  /** Stories show rendered wherever there is a snapshot; one whose snapshot failed stays on the screenshots. */
  const showsRendered = (item) => Boolean(item) && hasSnapshots(item, state.mode);

  const attrEscape = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const attrList = (o) =>
    Object.entries(o || {})
      .filter(([k]) => /^[^\s"'<>\/=]+$/.test(k))
      .map(([k, v]) => ` ${k}="${attrEscape(v)}"`)
      .join('');
  // ---- rendered previews in the list --------------------------------------------------
  // A frame per row would be heavy with hundreds of stories, so a row gets its frame only when it
  // scrolls into view. The frame is scaled to cover the thumbnail from the top left, like the
  // screenshot thumbnails, and shows nothing it could run: no scripts, no pointer.
  const THUMB = 56;
  const thumbObserver =
    'IntersectionObserver' in window
      ? new IntersectionObserver(
          (entries) => {
            for (const e of entries) {
              if (!e.isIntersecting) continue;
              thumbObserver.unobserve(e.target);
              fillThumb(e.target);
            }
          },
          { root: $('list'), rootMargin: '200px 0px' },
        )
      : null;
  const thumbItems = new WeakMap();
  function thumbFrame(item) {
    const box = h('span', { class: 'thumb thumb-frame', 'aria-hidden': 'true' }, shape(item.status));
    const snap = item.snapshots && (item.snapshots.after || item.snapshots.before);
    if (!snap) return box;
    thumbItems.set(box, snap);
    if (thumbObserver) thumbObserver.observe(box);
    else fillThumb(box);
    return box;
  }
  /** How a story of w x h sits in the square thumbnail: whole and centred, unless it is so long or
   *  tall that it would be a sliver; then it fills the square from its start (left, or top). */
  function thumbFit(w, height) {
    w = Math.max(w, 1);
    height = Math.max(height, 1);
    const whole = Math.max(w, height) / Math.min(w, height) <= 3;
    const room = THUMB - (whole ? 8 : 0);
    const scale = whole ? Math.min(room / w, room / height, 1) : Math.max(THUMB / w, THUMB / height);
    const centre = (size) => (THUMB - size * scale) / 2;
    return { whole, scale, x: whole || height > w ? centre(w) : 0, y: whole || w > height ? centre(height) : 0 };
  }
  function fillThumb(box) {
    const snap = thumbItems.get(box);
    if (!snap) return;
    const { w, h: height } = snapSize(snap);
    const { scale, x, y } = thumbFit(w, height);
    box.replaceChildren(
      h('iframe', {
        sandbox: '', // no scripts; it is never measured, so it needs no same-origin access either
        scrolling: 'no',
        tabindex: '-1',
        srcdoc: srcdoc(snap),
        style: { width: `${w}px`, height: `${height}px`, transform: `translate(${x}px, ${y}px) scale(${scale})` },
      }),
    );
  }

  const srcdocs = new WeakMap();
  /** The page a snapshot is shown as: its HTML and the CSS blocks it uses, with no script in it. */
  function srcdoc(snap) {
    let doc = srcdocs.get(snap);
    if (doc == null) {
      const css = snap.css.map((id) => (data.styles[id] || '').replace(/<\/style/gi, '<\\/style')).join('\n');
      // The screenshot is of the story's root alone, so the body's own margin and padding (Storybook's "padded" layout) stay out.
      doc =
        `<!doctype html><html${attrList(snap.htmlAttrs)}><head><meta charset="utf-8"><style>${css}</style>` +
        // No scrollbars: the frame is sized to the whole story. Only the root element is hidden; a hidden body
        // would clip what sticks out of it, such as an absolutely positioned child.
        `<style>html,body{margin:0!important;padding:0!important}html{overflow:hidden!important}body{overflow:visible!important}</style></head><body${attrList(snap.bodyAttrs)}>${snap.html}</body></html>`;
      srcdocs.set(snap, doc);
    }
    return doc;
  }

  // The size of a snapshot's frame: what capture recorded, or larger once the frame was measured.
  const measured = new WeakMap();
  const snapSize = (snap) => measured.get(snap) || snap;
  const snapDims = (snap) => ({ w: snap.w * SCALE, h: snap.h * SCALE }); // in the units size() expects

  /** Grow a frame to the whole of its story, so that it needs no scrollbar and clips nothing. */
  /** The pane takes the story's own page background, so a theme changes the whole canvas as in Storybook. */
  function adoptBackground(frame) {
    const colour = backgroundOf(frame);
    if (colour) frame.closest('.pane')?.style.setProperty('--story-bg', colour);
  }
  /** The page background a frame's story is on (white when it sets none); null when the frame cannot be read. */
  function backgroundOf(frame) {
    let doc;
    try {
      doc = frame.contentDocument;
    } catch {
      return null;
    }
    if (!doc || !doc.body) return null;
    const clear = (c) => !c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)';
    return [doc.body, doc.documentElement].map((el) => getComputedStyle(el).backgroundColor).find((c) => !clear(c)) || '#fff';
  }
  /** @param {boolean} [probe] the frame is a hidden copy: only remember the size */
  function measureFrame(frame, snap, probe) {
    let doc;
    try {
      doc = frame.contentDocument;
    } catch {
      return;
    }
    if (!doc || !doc.documentElement || !doc.body) return;
    const root = doc.getElementById('storybook-root');
    const box = root ? root.getBoundingClientRect() : null;
    const known = snapSize(snap);
    const w = Math.ceil(Math.max(known.w, doc.documentElement.scrollWidth, doc.body.scrollWidth, box ? box.right : 0));
    const hh = Math.ceil(Math.max(known.h, doc.documentElement.scrollHeight, doc.body.scrollHeight, box ? box.bottom : 0));
    if (w <= known.w && hh <= known.h) return;
    measured.set(snap, { w, h: hh });
    if (!frame.isConnected || probe) return;
    frame.style.width = `${w}px`;
    frame.style.height = `${hh}px`;
    resizeCanvas();
  }

  // What a live frame takes from the story's snapshot, read once from a hidden copy of the snapshot: the
  // page background for its pane (white when there is none), and the snapshot's size, grown to the whole
  // story as measureFrame() does for a snapshot on the stage.
  const snapBackgrounds = new WeakMap();
  function liveFromSnapshot(frame, snap) {
    const apply = () => {
      if (!frame.isConnected) return;
      frame.closest('.pane')?.style.setProperty('--story-bg', snapBackgrounds.get(snap) || '#fff');
      const size = snapSize(snap);
      frame.style.width = `${size.w}px`;
      frame.style.height = `${size.h}px`;
      resizeCanvas();
    };
    if (snapBackgrounds.has(snap) || !frame.isConnected) return apply();
    const known = snapSize(snap);
    const probe = h('iframe', {
      class: 'snapshot-probe',
      sandbox: 'allow-same-origin', // no scripts, as on the stage: only read
      srcdoc: srcdoc(snap),
      tabindex: '-1',
      'aria-hidden': 'true',
      style: { width: `${known.w}px`, height: `${known.h}px` },
      onload: () => {
        snapBackgrounds.set(snap, backgroundOf(probe) || '#fff');
        measureFrame(probe, snap, true);
        probe.remove();
        apply();
      },
    });
    document.body.append(probe);
  }

  /** Where the CLI serves this layer's story from, when Live is on. The frame is another origin than this page. */
  function liveUrl(name) {
    const item = current();
    if (!state.live || !item || !item.id) return null;
    const which = name === 'only' ? (item.images && !item.images.after ? 'before' : 'after') : name;
    const root = which === 'before' ? meta.live.base : which === 'after' ? meta.live.head : null;
    // The URL capture.mts opens a story with.
    return root ? `${root}/iframe.html?id=${encodeURIComponent(item.id)}&viewMode=story&globals=theme:${item.theme}` : null;
  }

  function layer(shot, name, snap) {
    const live = snap && liveUrl(name);
    if (live) {
      // The story runs in its own origin (another port), so it cannot reach this page or the review API. Nor
      // can this page reach into it: the frame is not measured and lends the pane no background. Both come
      // from the story's snapshot instead (see liveFromSnapshot).
      const size = snapSize(snap);
      const frame = h('iframe', {
        class: `layer-${name} live`,
        sandbox: 'allow-scripts allow-same-origin allow-forms',
        scrolling: 'no',
        src: live,
        loading: 'lazy',
        title: name === 'before' ? 'Interactive story, before' : 'Interactive story',
        style: { width: `${size.w}px`, height: `${size.h}px` },
      });
      queueMicrotask(() => liveFromSnapshot(frame, snap)); // once the frame is in its pane
      return frame;
    }
    if (snap) {
      // sandbox="allow-same-origin" and no allow-scripts: nothing in the frame can run (no script, no
      // event handler), and it still has no forms or navigation. The same-origin permission is
      // only so that the page can read the frame's document to measure how big the story is. With
      // scripts allowed it would let the frame escape its sandbox; without them it cannot.
      const size = snapSize(snap);
      const frame = h('iframe', {
        class: `layer-${name}`,
        sandbox: 'allow-same-origin',
        scrolling: 'no',
        srcdoc: srcdoc(snap),
        loading: 'lazy',
        tabindex: '-1',
        'aria-hidden': 'true',
        style: { width: `${size.w}px`, height: `${size.h}px` },
        onload: () => {
          adoptBackground(frame);
          measureFrame(frame, snap);
          paintA11y();
          // Web fonts (data URIs) can change the layout a moment after the load event.
          frame.contentDocument?.fonts?.ready.then(() => measureFrame(frame, snap));
        },
      });
      return frame;
    }
    return h('img', {
      class: `layer-${name}`,
      src: shot.src,
      alt: '',
      draggable: 'false',
      style: { width: `${shot.w / SCALE}px`, height: `${shot.h / SCALE}px` },
    });
  }
  function pane(layers, ...labels) {
    return h('div', { class: 'pane' }, h('div', { class: 'canvas', style: { width: `${canvasSize.w}px`, height: `${canvasSize.h}px` } }, layers), scrollbar('x'), scrollbar('y'), labels);
  }

  // ---- scrollbars ----------------------------------------------------------------------
  // Drawn over each pane while the story is zoomed in beyond the pane on an axis. The story still moves by
  // its transform; the thumb stands for where it is within the range clampPosition() allows.
  /** How far the story can move along an axis of a pane: size + both margins - room. */
  function scrollGeometry(p, axis) {
    const pad = Math.min(40, p.clientWidth * 0.06);
    const room = axis === 'x' ? p.clientWidth : p.clientHeight;
    const size = (axis === 'x' ? canvasSize.w : canvasSize.h) * state.zoom;
    return { pad, room, size, range: size + pad * 2 - room };
  }
  const barParts = (bar) => {
    const axis = bar.classList.contains('x') ? 'x' : 'y';
    const thumb = bar.firstElementChild;
    const track = axis === 'x' ? bar.clientWidth : bar.clientHeight;
    const len = parseFloat(axis === 'x' ? thumb.style.width : thumb.style.height) || 0;
    return { axis, thumb, track, len, g: scrollGeometry(bar.closest('.pane'), axis) };
  };
  function scrollbar(axis) {
    const bar = h('div', { class: `scrollbar ${axis}`, 'aria-hidden': 'true', hidden: true }, h('span', { class: 'thumb' }));
    const thumb = bar.firstElementChild;
    const horizontal = axis === 'x';
    const key = horizontal ? 'clientX' : 'clientY';
    let drag = null;
    thumb.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation(); // the stage must not start a pan
      e.preventDefault();
      thumb.setPointerCapture(e.pointerId);
      const { g } = barParts(bar);
      drag = { from: e[key], at: horizontal ? state.x : state.y, g };
      thumb.classList.add('dragging');
    });
    thumb.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const { track, len } = barParts(bar);
      const moved = ((e[key] - drag.from) / Math.max(track - len, 1)) * drag.g.range;
      state[axis] = drag.at - moved;
      state.fit = false;
      applyTransform();
    });
    const end = () => {
      drag = null;
      thumb.classList.remove('dragging');
    };
    thumb.addEventListener('pointerup', end);
    thumb.addEventListener('pointercancel', end);
    bar.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (e.target !== bar) return;
      // A click on the track moves a page toward it.
      const { thumb: t, g } = barParts(bar);
      const r = t.getBoundingClientRect();
      const before = horizontal ? e.clientX < r.left : e.clientY < r.top;
      state[axis] += (before ? 1 : -1) * g.room * 0.9;
      state.fit = false;
      applyTransform();
    });
    bar.addEventListener('dblclick', (e) => e.stopPropagation());
    return bar;
  }
  function updateScrollbars() {
    for (const p of stage.querySelectorAll('.pane')) {
      for (const axis of ['x', 'y']) {
        const bar = p.querySelector(`.scrollbar.${axis}`);
        const g = scrollGeometry(p, axis);
        bar.hidden = g.range <= 0.5;
        if (bar.hidden) continue;
        const track = axis === 'x' ? bar.clientWidth : bar.clientHeight;
        const len = Math.min(track, Math.max(28, (track * g.room) / (g.size + g.pad * 2)));
        const t = Math.min(Math.max((g.pad - (axis === 'x' ? state.x : state.y)) / g.range, 0), 1);
        const thumb = bar.firstElementChild;
        thumb.style[axis === 'x' ? 'width' : 'height'] = `${len}px`;
        thumb.style.transform = axis === 'x' ? `translateX(${t * (track - len)}px)` : `translateY(${t * (track - len)}px)`;
      }
    }
  }

  /** The size of the canvas: the largest layer of the view, screenshots included. */
  function canvasFor(item, rendered) {
    const { before, after, diff } = item.images || {};
    const all = [before, after, diff].filter(Boolean);
    const snaps = rendered ? Object.values(item.snapshots).filter(Boolean).map(snapSize) : [];
    return {
      w: Math.max(1, ...all.map((s) => s.w / SCALE), ...snaps.map((s) => s.w)),
      h: Math.max(1, ...all.map((s) => s.h / SCALE), ...snaps.map((s) => s.h)),
    };
  }

  /** A frame turned out bigger than its snapshot said: resize the canvas, keeping the fit or the zoom. */
  function resizeCanvas() {
    const item = current();
    if (!item) return;
    canvasSize = canvasFor(item, stage.classList.contains('rendered'));
    for (const c of stage.querySelectorAll('.canvas')) {
      c.style.width = `${canvasSize.w}px`;
      c.style.height = `${canvasSize.h}px`;
    }
    if (stage.classList.contains('side')) stage.classList.toggle('stacked', canvasSize.w > canvasSize.h * 2);
    syncOverlays(true);
    if (state.fit) baseView();
    else applyTransform(); // the swipe's clip-path follows canvasSize there
  }

  function renderStage(swap) {
    const item = current();
    stage.className = 'stage';
    if (!item) {
      stage.classList.add('stage-empty');
      stage.replaceChildren(
        h('span', { class: 'shape', 'aria-hidden': 'true' }),
        h('strong', null, !browsable.length ? 'No visual changes' : state.filter === 'unchanged' ? 'Nothing changed here' : 'No story matches'),
        h(
          'span',
          null,
          !browsable.length
            ? `All ${number(unchanged.length)} stories look the same as on the base branch.`
            : state.filter === 'unchanged'
              ? 'Unchanged stories look the same as on the base branch, so there is nothing to compare.'
              : 'No story with screenshots matches. Pick another group on the left.',
        ),
      );
      return;
    }
    const { before, after } = item.images || {};
    const rendered = showsRendered(item);
    canvasSize = canvasFor(item, rendered);
    stage.classList.toggle('rendered', rendered);
    const snap = (which) => (rendered ? item.snapshots[which] : undefined);
    const mode = state.mode;
    let panes;
    if (mode === '2up') {
      stage.classList.add('side');
      stage.classList.toggle('stacked', canvasSize.w > canvasSize.h * 2);
      panes = [pane([layer(before, 'before', snap('before'))]), pane([layer(after, 'after', snap('after'))])];
    } else if (mode === '1up') {
      // Both versions are there, so that holding B can show the old one; only the new one is visible.
      stage.classList.add('one');
      panes = [pane([layer(before, 'before', snap('before')), layer(after, 'after', snap('after'))])];
    } else if (mode === 'swipe') {
      const divider = h('div', { class: 'divider', role: 'slider', tabindex: '0', 'aria-label': 'Where before ends and after begins', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('span', { class: 'shape' }));
      panes = [pane([layer(before, 'before', snap('before')), layer(after, 'after', snap('after'))], divider)];
    } else if (mode === 'overlay') {
      panes = [pane([layer(before, 'before', snap('before')), layer(after, 'after', snap('after'))])];
    } else {
      const shot = after || before;
      const which = item.images && !after ? 'before' : 'after';
      panes = item.images
        ? [pane([layer(shot, 'only', snap(which))])] // the header already says added or removed, and the size
        : [pane([layer(undefined, 'only', snap(which))])];
    }
    stage.replaceChildren(...panes);
    if (swap) {
      stage.classList.add('swap');
      stage.addEventListener('animationend', () => stage.classList.remove('swap'), { once: true });
    }
    setOpacity(state.opacity);
    syncOverlays();
    if (state.fit) baseView();
    else applyTransform();
  }

  // ---- diff overlays --------------------------------------------------------------------
  // Over the new version, in the pane that shows it: a layer with only the changed pixels, in one
  // vivid color (the mask), and a layer that dims all but the changed areas (the focus). Both are
  // built in the browser from the diff image, which pixelmatch paints red where a pixel changed
  // and yellow where it only differs by anti-aliasing, and are sized and clipped like the screenshots.
  const diffAvailable = (item) => Boolean(item && item.status === 'changed' && item.images && item.images.diff);
  // The overlays are drawn from the screenshots' diff. A live story is another origin, so this page cannot
  // measure where its content sits, and it can render differently from its screenshot (fonts, data, motion):
  // nothing guarantees that the highlight would line up, so it is not drawn over a live story.
  const diffShown = (item) => diffAvailable(item) && !isLive(item);

  const masks = new Map(); // item key -> Promise<{ canvas, blocks, bw, bh } | null>
  const BLOCK = 8; // image px per block of the changed-pixel map that Focus reads
  /** The diff image reduced to the changed pixels: a canvas at image scale that is the highlight color where a
   *  pixel changed (and fainter where it is anti-aliased) and transparent elsewhere, and a coarse map of where. */
  function maskFor(item) {
    let found = masks.get(item.key);
    if (!found) {
      const shot = item.images.diff;
      found = new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = shot.w;
          canvas.height = shot.h;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0);
          const pixels = ctx.getImageData(0, 0, shot.w, shot.h);
          const d = pixels.data;
          const bw = Math.ceil(shot.w / BLOCK);
          const blocks = new Uint8Array(bw * Math.ceil(shot.h / BLOCK));
          for (let y = 0, at = 0; y < shot.h; y++) {
            for (let x = 0; x < shot.w; x++, at += 4) {
              const [r, g, b] = [d[at], d[at + 1], d[at + 2]];
              let alpha = 0;
              if (r > 200 && g < 60 && b < 60) {
                alpha = 255;
                blocks[Math.floor(y / BLOCK) * bw + Math.floor(x / BLOCK)] = 1;
              } else if (r > 200 && g > 200 && b < 60) alpha = 110;
              d[at] = HIGHLIGHT[0];
              d[at + 1] = HIGHLIGHT[1];
              d[at + 2] = HIGHLIGHT[2];
              d[at + 3] = alpha;
            }
          }
          ctx.putImageData(pixels, 0, 0);
          resolve({ canvas, blocks, bw, bh: Math.ceil(shot.h / BLOCK) });
        };
        img.onerror = () => resolve(null);
        img.src = shot.src;
      });
      masks.set(item.key, found);
    }
    return found;
  }

  /** The dim layer: a small canvas with a pixel per cell of a grid of about FOCUS_CELL css px over the whole
   *  canvas, stretched to the canvas (so the browser smooths its edges). A cell with changes, and the eight
   *  around it, is clear; the others are dim. */
  function paintFocus(el, item) {
    maskFor(item).then((mask) => {
      if (!mask || !el.isConnected) return;
      const gw = Math.max(1, Math.round(canvasSize.w / FOCUS_CELL));
      const gh = Math.max(1, Math.round(canvasSize.h / FOCUS_CELL));
      const [cw, ch] = [canvasSize.w / gw, canvasSize.h / gh];
      const changed = new Uint8Array(gw * gh);
      const blockCss = BLOCK / SCALE;
      for (let by = 0; by < mask.bh; by++) {
        for (let bx = 0; bx < mask.bw; bx++) {
          if (!mask.blocks[by * mask.bw + bx]) continue;
          const cx = Math.min(gw - 1, Math.floor(((bx + 0.5) * blockCss) / cw));
          const cy = Math.min(gh - 1, Math.floor(((by + 0.5) * blockCss) / ch));
          for (let y = Math.max(cy - 1, 0); y <= Math.min(cy + 1, gh - 1); y++) {
            for (let x = Math.max(cx - 1, 0); x <= Math.min(cx + 1, gw - 1); x++) changed[y * gw + x] = 1;
          }
        }
      }
      el.width = gw;
      el.height = gh;
      const ctx = el.getContext('2d');
      ctx.clearRect(0, 0, gw, gh);
      if (!changed.includes(1)) return; // nothing to focus on
      ctx.fillStyle = FOCUS_DIM;
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (!changed[y * gw + x]) ctx.fillRect(x, y, 1, 1);
      el.setAttribute('data-ready', '');
    });
  }

  /** Put the diff layers in, or take them out, to match the state. @param {boolean} [repaint] the canvas was resized */
  function syncOverlays(repaint) {
    const item = current();
    const target = stage.querySelector('.layer-after');
    const canvas = target && target.parentElement;
    const usable = Boolean(canvas) && diffShown(item) && ['2up', '1up', 'swipe', 'overlay'].includes(state.mode);
    const want = { diff: usable && state.diff, focus: usable && state.focusDiff, alt: usable && state.diff && state.flash };
    stage.classList.toggle('flashing', want.alt);
    for (const kind of ['diff', 'alt', 'focus']) {
      let el = stage.querySelector(`.layer-${kind}`);
      if (!want[kind]) {
        el?.remove();
        continue;
      }
      if (el && !repaint) continue;
      if (!el) {
        const shot = item.images.diff;
        el = h('canvas', { class: `layer-${kind}`, 'aria-hidden': 'true', ...(kind !== 'focus' ? { width: shot.w, height: shot.h, style: { width: `${shot.w / SCALE}px`, height: `${shot.h / SCALE}px` } } : {}) });
        canvas.append(el);
        if (kind !== 'focus') {
          const own = el;
          maskFor(item).then((mask) => {
            if (!mask) return;
            const ctx = own.getContext('2d');
            ctx.drawImage(mask.canvas, 0, 0);
            if (kind === 'alt') {
              // The same mask in the other color, pixel for pixel: keep the alpha, swap the color.
              ctx.globalCompositeOperation = 'source-in';
              ctx.fillStyle = `rgb(${FLASH.join(',')})`;
              ctx.fillRect(0, 0, own.width, own.height);
            }
            own.setAttribute('data-ready', '');
          });
        }
      }
      if (kind === 'focus') paintFocus(el, item);
    }
    applyClip();
  }

  /** The swipe shows the new version, and with it the overlays, from the divider on. */
  function applyClip() {
    const divider = stage.querySelector('.divider');
    const clip = divider ? `inset(0 0 0 ${state.split * canvasSize.w}px)` : '';
    for (const el of stage.querySelectorAll('.layer-after, .layer-diff, .layer-alt, .layer-focus')) el.style.clipPath = clip;
  }

  const LIVE_DIFF_NOTE = 'A live story can sit or render a little differently from its screenshot, so the highlight would not line up. Press L for the snapshots.';
  function renderDiffControls() {
    const item = current();
    const on = diffAvailable(item);
    const live = on && !diffShown(item);
    $('diff-toggle').parentElement.hidden = !on; // nothing to compare: an added, removed or unchanged story
    const buttons = { 'diff-toggle': state.diff, 'diff-focus': state.focusDiff, 'diff-flash': state.flash };
    for (const [id, pressed] of Object.entries(buttons)) {
      const b = $(id);
      b.disabled = !on;
      b.setAttribute('aria-pressed', String(on && !live && pressed));
      // Off while the stories are live, and the tooltip says why. (aria-disabled: a disabled button gets no hover for its tooltip.)
      b.dataset.tipOwn ??= b.getAttribute('data-tip');
      if (live) b.setAttribute('aria-disabled', 'true');
      else b.removeAttribute('aria-disabled');
      b.setAttribute('data-tip', live ? `${b.dataset.tipOwn}: off for live stories` : b.dataset.tipOwn);
      if (live) b.setAttribute('data-tip-note', LIVE_DIFF_NOTE);
      else b.removeAttribute('data-tip-note');
    }
  }

  function setDiff(on) {
    if (!diffShown(current())) return;
    state.diff = on;
    if (!on) state.flash = false; // there is nothing to blink
    store.set('diff', on ? '1' : '0');
    renderDiffControls();
    syncOverlays();
  }
  function setFocusDiff(on) {
    if (!diffShown(current())) return;
    state.focusDiff = on;
    renderDiffControls();
    syncOverlays();
  }
  function setFlash(on) {
    if (!diffShown(current())) return;
    state.flash = on;
    if (on && !state.diff) setDiff(true);
    renderDiffControls();
    syncOverlays();
  }

  const firstPane = () => stage.querySelector('.pane');

  // The zoom stops: Fit (only when the story is larger than the pane at 100%), 100%, 200% and 400%.
  // Nothing is zoomed out further than Fit, or than 100% where the story fits.
  const MAX_ZOOM = 4;
  const EPS = 0.002;
  /** The zoom at which the whole story fits the pane with its margin; 1 when it already does at 100%. */
  function fitZoom() {
    const p = firstPane();
    if (!p) return 1;
    const pad = Math.min(40, p.clientWidth * 0.06);
    return Math.min(Math.max(Math.min((p.clientWidth - pad * 2) / canvasSize.w, (p.clientHeight - pad * 2) / canvasSize.h, 1), 0.02), 1);
  }
  const fitOffered = () => fitZoom() < 1 - EPS;
  const minZoom = () => (fitOffered() ? fitZoom() : 1);
  const stops = () => [...(fitOffered() ? [fitZoom()] : []), 1, 2, 4];

  /** Show the whole story, scaled down. */
  function fit() {
    const p = firstPane();
    if (!p) return;
    state.zoom = fitZoom();
    state.x = (p.clientWidth - canvasSize.w * state.zoom) / 2;
    state.y = (p.clientHeight - canvasSize.h * state.zoom) / 2;
    state.fit = true;
    state.atFit = true;
    applyTransform();
  }

  /** Show the story at actual size: centred along an axis where it fits the pane, from the top left where it does not. */
  function showActual() {
    actualSize();
    state.atFit = false; // asked for: it stays at 100% when the pane gets smaller
  }
  function actualSize() {
    state.zoom = 1;
    state.x = state.y = Infinity; // clampPosition(): centred where it fits, at its margin where it does not
    state.fit = true;
    applyTransform();
  }
  /** The view a story opens in, and the one the window's size changes keep: Fit when the story is larger than
   *  its pane at 100% (it would show a cropped corner), else 100%. `atFit` stays on at 100%, so that the story
   *  goes to Fit when the pane gets too small for it. */
  const baseView = () => (state.atFit && fitOffered() ? fit() : actualSize());

  /** The next zoom stop up or down from where the zoom is. */
  function zoomStep(dir) {
    const z = state.zoom;
    const next = dir > 0 ? stops().find((v) => v > z + EPS) : [...stops()].reverse().find((v) => v < z - EPS);
    if (next == null) return;
    if (dir < 0 && fitOffered() && next === fitZoom()) return fit();
    zoomTo(next);
  }

  /** No free roaming: along each axis where the story fits in the pane it stays centred; where it is
   *  larger (zoomed in), it moves only as far as its edge plus the margin fit() leaves. */
  let pannable = false;
  function clampPosition() {
    const p = firstPane();
    if (!p) return;
    const pad = Math.min(40, p.clientWidth * 0.06);
    pannable = false;
    const axis = (at, size, room) => {
      if (size + pad * 2 <= room + 0.5) return (room - size) / 2;
      pannable = true;
      return Math.min(Math.max(at, room - size - pad), pad);
    };
    state.x = axis(state.x, canvasSize.w * state.zoom, p.clientWidth);
    state.y = axis(state.y, canvasSize.h * state.zoom, p.clientHeight);
  }

  function applyTransform() {
    clampPosition();
    stage.classList.toggle('pannable', pannable);
    for (const c of stage.querySelectorAll('.canvas')) {
      // On whole pixels: a story on a half pixel gets blurred edges.
      c.style.transform = `translate(${Math.round(state.x)}px, ${Math.round(state.y)}px) scale(${state.zoom})`;
      c.style.setProperty('--zoom', String(state.zoom));
    }
    stage.classList.toggle('crisp', state.zoom >= 3);
    updateScrollbars();
    const atFit = fitOffered() && Math.abs(state.zoom - fitZoom()) < 0.005;
    const percent = atFit ? 'Fit' : `${Math.round(state.zoom * 100)}%`;
    $('zoom-value').textContent = percent;
    $('zoom-value').setAttribute('aria-label', `Zoom ${percent}. Actual size`);
    $('zoom-out').disabled = state.zoom <= minZoom() + EPS;
    $('zoom-in').disabled = state.zoom >= MAX_ZOOM - EPS;
    const divider = stage.querySelector('.divider');
    if (divider) {
      divider.style.left = `${state.x + state.split * canvasSize.w * state.zoom}px`;
      divider.setAttribute('aria-valuenow', String(Math.round(state.split * 100)));
      applyClip();
    }
  }

  /** Zoom to `zoom`, keeping the point at (cx, cy) of the pane where it is. */
  function zoomTo(zoom, cx, cy) {
    const p = firstPane();
    if (!p) return;
    if (cx == null) [cx, cy] = [p.clientWidth / 2, p.clientHeight / 2];
    const next = Math.min(Math.max(zoom, minZoom()), MAX_ZOOM);
    state.x = cx - ((cx - state.x) * next) / state.zoom;
    state.y = cy - ((cy - state.y) * next) / state.zoom;
    state.zoom = next;
    state.fit = false;
    state.atFit = fitOffered() && Math.abs(next - fitZoom()) < EPS;
    applyTransform();
  }

  function setOpacity(value) {
    state.opacity = value;
    const input = $('opacity');
    input.value = String(value);
    input.style.setProperty('--value', String(value));
    $('opacity-value').textContent = `${value}%`;
    const after = stage.querySelector('.layer-after');
    if (after) after.style.opacity = state.mode === 'overlay' ? String(value / 100) : '';
  }

  function setSplit(clientX) {
    const p = firstPane().getBoundingClientRect();
    state.split = Math.min(Math.max((clientX - p.left - state.x) / (canvasSize.w * state.zoom), 0), 1);
    applyTransform();
  }

  function showBefore(on) {
    stage.classList.toggle('showing-before', on);
    $('blink').classList.toggle('held', on);
  }

  function toggleFocus() {
    const on = app.classList.toggle('focused');
    $('focus').setAttribute('aria-pressed', String(on));
    $('focus').setAttribute('aria-label', on ? 'Show the story list' : 'Hide the story list');
    $('focus').setAttribute('data-tip', on ? 'Show the story list' : 'Hide the story list');
  }

  // Drag to move, drag the divider to swipe, pinch or Ctrl-scroll to zoom, scroll to move.
  //
  // A rendered story lives in an iframe, and an iframe takes the pointer events that land on
  // it, so :hover works and text can be selected there, but the stage never sees a drag or a
  // wheel that starts on the frame. The rule is simple: the stage moves when the pointer is
  // outside a frame (the pane around the story, which is most of a zoomed-out stage), or at
  // any point while the Space bar is held (the frames then let every event through).
  // Keys typed while a frame has the focus stay in the frame until you click outside it.
  let drag = null;
  let spaceHeld = false;
  const setSpace = (on) => {
    spaceHeld = on;
    stage.classList.toggle('panning', on);
  };
  // Pointers on the stage. One pointer pans (or drags the divider); two pinch, zooming around
  // their midpoint and panning with it; lifting one finger goes on as a pan with the other,
  // from where it is, so nothing jumps. Two quick taps in the same place toggle fit and zoom.
  const pointers = new Map(); // pointerId -> { x, y }
  let pinch = null; // { dist, mid }
  let lastTap = null; // { t, x, y }
  /** The pane under a point (a captured pointer's target is always the stage), else the first. */
  const paneAt = (x, y) => {
    const boxes = [...stage.querySelectorAll('.pane')].map((el) => el.getBoundingClientRect());
    return boxes.find((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) || boxes[0];
  };
  let lastToggle = 0; // a touch double tap may be followed by a dblclick of its own
  const twoPointers = () => {
    const [a, b] = [...pointers.values()];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };
  const startPan = () => {
    const [p] = [...pointers.values()];
    drag = { x: p.x - state.x, y: p.y - state.y };
  };
  stage.addEventListener('pointerdown', (e) => {
    if (!current() || e.button !== 0) return;
    if (e.pointerType === 'touch') stage.classList.add('touching');
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    stage.setPointerCapture(e.pointerId);
    if (pointers.size === 2) {
      drag?.divider?.classList.remove('dragging');
      stage.classList.remove('dragging');
      drag = null;
      pinch = twoPointers();
      return;
    }
    if (pointers.size > 2) return;
    const divider = e.target.closest('.divider');
    if (divider) drag = { divider };
    else startPan();
    if (divider) divider.classList.add('dragging');
    else stage.classList.add('dragging');
  });
  stage.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (pinch && pointers.size === 2) {
      const now = twoPointers();
      const box = paneAt(now.mid.x, now.mid.y);
      zoomTo(state.zoom * (now.dist / pinch.dist), now.mid.x - box.left, now.mid.y - box.top);
      state.x += now.mid.x - pinch.mid.x; // the midpoint's own movement pans
      state.y += now.mid.y - pinch.mid.y;
      pinch = now;
      applyTransform();
      return;
    }
    if (!drag) return;
    if (drag.divider) return setSplit(e.clientX);
    state.x = e.clientX - drag.x;
    state.y = e.clientY - drag.y;
    state.fit = false;
    applyTransform();
  });
  const endDrag = (e) => {
    const was = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (pinch) {
      pinch = null;
      if (pointers.size === 1) startPan(); // go on as a pan with the finger that is left
      return;
    }
    drag?.divider?.classList.remove('dragging');
    stage.classList.remove('dragging');
    drag = null;
    if (!pointers.size) stage.classList.remove('touching');
    // A double tap: touch screens send no dblclick.
    if (e.type === 'pointerup' && e.pointerType === 'touch' && was && current() && !e.target.closest('.divider')) {
      const now = performance.now();
      if (lastTap && now - lastTap.t < 300 && Math.hypot(was.x - lastTap.x, was.y - lastTap.y) < 24) {
        lastTap = null;
        toggleZoomAt(e.clientX, e.clientY);
      } else lastTap = { t: now, x: was.x, y: was.y };
    }
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener(
    'wheel',
    (e) => {
      if (!current()) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const p = (e.target.closest('.pane') || firstPane()).getBoundingClientRect();
        zoomTo(state.zoom * Math.exp(-e.deltaY * 0.01), e.clientX - p.left, e.clientY - p.top);
      } else if (pannable) {
        state.x -= e.deltaX;
        state.y -= e.deltaY;
        state.fit = false;
        applyTransform();
      }
    },
    { passive: false },
  );
  /** Between 100% and 200% around a point: back to actual size when zoomed in, else in to 2x. */
  function toggleZoomAt(clientX, clientY) {
    lastToggle = performance.now();
    if (state.zoom > 1 + EPS) return showActual();
    const p = paneAt(clientX, clientY);
    zoomTo(2, clientX - p.left, clientY - p.top);
  }
  stage.addEventListener('dblclick', (e) => {
    if (!current() || e.target.closest('.divider') || performance.now() - lastToggle < 500) return;
    toggleZoomAt(e.clientX, e.clientY);
  });
  stage.addEventListener('keydown', (e) => {
    if (!e.target.closest('.divider') || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    state.split = Math.min(Math.max(state.split + (e.key === 'ArrowLeft' ? -0.02 : 0.02), 0), 1);
    applyTransform();
  });
  new ResizeObserver(() => {
    if (state.fit || state.atFit) baseView(); // the window changed: keep the stop, or refit
    else {
      state.zoom = Math.min(Math.max(state.zoom, minZoom()), MAX_ZOOM);
      applyTransform();
    }
  }).observe(stage);

  // ---- accessibility -------------------------------------------------------------------
  // axe's results for the story, in a panel next to the stage (a sheet over it on a small screen).
  // Pointing at an issue outlines the element in the rendered frame that shows the head version.
  // A frame is same-origin and has no script, so this page can reach into it: it gets a style
  // once, and the elements get a data-storydiff-a11y attribute ("all" faint, "active" strong).
  const A11Y_ATTR = 'data-storydiff-a11y';
  const A11Y_CSS =
    `[${A11Y_ATTR}="all"]{outline:1px dashed rgba(229,72,77,.75)!important;outline-offset:2px!important}` +
    `[${A11Y_ATTR}="active"]{outline:2px solid #e5484d!important;outline-offset:2px!important;background-color:rgba(229,72,77,.15)!important}`;
  const IMPACTS = ['critical', 'serious', 'moderate', 'minor'];
  let a11yHover = []; // nodes under the pointer or the focus
  let a11yPinned = null; // the node that was clicked

  /** The frames that show the version the issues were found in: the head's, or the base's for a removed story. */
  function a11yFrames() {
    const item = current();
    if (!item) return [];
    const which = item.status === 'removed' ? 'before' : 'after';
    return [...stage.querySelectorAll(`iframe.layer-${which}, iframe.layer-only`)];
  }

  /** Split a selector at its top-level combinators: [{ before: ' > ', text: '.card' }, ...]. */
  function selectorParts(sel) {
    const parts = [];
    let depth = 0;
    let quote = '';
    let text = '';
    let before = '';
    for (let n = 0; n < sel.length; n++) {
      const c = sel[n];
      if (quote) {
        text += c;
        if (c === '\\') text += sel[++n] ?? '';
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") {
        quote = c;
        text += c;
      } else if (c === '\\') {
        text += c + (sel[++n] ?? '');
      } else if (c === '(' || c === '[') {
        depth++;
        text += c;
      } else if (c === ')' || c === ']') {
        depth--;
        text += c;
      } else if (!depth && (/\s/.test(c) || c === '>' || c === '+' || c === '~')) {
        if (text) {
          parts.push({ before, text });
          text = '';
          before = '';
        }
        before += c;
      } else text += c;
    }
    if (text) parts.push({ before, text });
    return parts;
  }

  /** The element an axe target names, inside a frame's document. The target is as the page had it;
   *  a snapshot keeps the story's root only, so a leading part that does not match is dropped. */
  function findTarget(doc, target) {
    let sel = target;
    while (Array.isArray(sel)) sel = sel[sel.length - 1]; // an iframe or shadow root: the innermost one
    if (typeof sel !== 'string') return null;
    const attempt = (s) => {
      try {
        return doc.querySelector(s);
      } catch {
        return null;
      }
    };
    const whole = attempt(sel);
    if (whole) return whole;
    const parts = selectorParts(sel);
    for (let from = 1; from < parts.length; from++) {
      const found = attempt(parts.slice(from).map((p, n) => (n ? p.before : '') + p.text).join(''));
      if (found) return found;
    }
    return null;
  }

  function paintA11y() {
    const item = current();
    const rules = item && item.a11y ? item.a11y.violations : [];
    const active = new Set([...a11yHover, ...(a11yPinned ? [a11yPinned] : [])]);
    for (const frame of a11yFrames()) {
      let doc;
      try {
        doc = frame.contentDocument;
      } catch {
        continue;
      }
      if (!doc || !doc.body) continue;
      for (const el of doc.querySelectorAll(`[${A11Y_ATTR}]`)) el.removeAttribute(A11Y_ATTR);
      if (!state.a11y || !item) continue;
      if (!doc.getElementById('storydiff-a11y-style')) {
        const style = doc.createElement('style');
        style.id = 'storydiff-a11y-style';
        style.textContent = A11Y_CSS;
        doc.head.append(style);
      }
      for (const rule of rules) for (const node of rule.nodes) findTarget(doc, node.target)?.setAttribute(A11Y_ATTR, 'all');
      for (const node of active) findTarget(doc, node.target)?.setAttribute(A11Y_ATTR, 'active');
    }
  }

  function hoverNodes(nodes) {
    a11yHover = nodes;
    paintA11y();
  }

  /** Pointing or focusing at `el` highlights `nodes`. */
  function watchNodes(el, nodes) {
    el.addEventListener('pointerenter', () => hoverNodes(nodes));
    el.addEventListener('pointerleave', () => hoverNodes([]));
    el.addEventListener('focusin', () => hoverNodes(nodes));
    el.addEventListener('focusout', () => hoverNodes([]));
  }

  const targetText = (node) => {
    let t = node.target;
    while (Array.isArray(t) && t.length === 1) t = t[0];
    return (Array.isArray(t) ? t.flat() : [t]).join(' ');
  };

  function a11yRule(rule, isNew) {
    const nodes = rule.nodes.map((node) => {
      const el = h(
        'details',
        { class: 'a11y-node' },
        h('summary', null, h('code', { class: 'a11y-target' }, targetText(node))),
        h('div', { class: 'a11y-node-body' }, h('p', { class: 'a11y-summary' }, node.failureSummary || 'No details.'), node.html ? h('code', { class: 'a11y-html' }, node.html) : null),
      );
      watchNodes(el, [node]);
      el.querySelector('summary').addEventListener('click', () => {
        a11yPinned = a11yPinned === node ? null : node;
        el.toggleAttribute('data-pinned', a11yPinned === node);
        for (const other of $('a11y-body').querySelectorAll('.a11y-node[data-pinned]')) if (other !== el) other.removeAttribute('data-pinned');
        paintA11y();
      });
      return el;
    });
    const head = h(
      'div',
      { class: 'a11y-rule-head' },
      h(
        'div',
        { class: 'a11y-chips' },
        rule.impact ? h('span', { class: 'a11y-impact', 'data-impact': rule.impact }, rule.impact) : null,
        isNew ? h('span', { class: 'a11y-new' }, 'New') : null,
        h('span', { class: 'a11y-count' }, `${rule.nodes.length} element${rule.nodes.length === 1 ? '' : 's'}`),
      ),
      h('h4', { class: 'a11y-rule-title' }, rule.help),
      h('a', { class: 'a11y-learn', href: rule.helpUrl, target: '_blank', rel: 'noopener' }, 'Learn more'),
    );
    watchNodes(head, rule.nodes);
    return h('section', { class: 'a11y-rule', 'data-rule': rule.id }, head, ...nodes);
  }

  /** @param {boolean} [reset] the story changed, or the panel was just rebuilt for it */
  function renderA11y(reset) {
    const item = current();
    const open = state.a11y && Boolean(item);
    $('a11y').hidden = !item;
    $('a11y').setAttribute('aria-pressed', String(state.a11y));
    $('a11y').setAttribute('data-tip', state.a11y ? 'Hide accessibility issues' : 'Show accessibility issues');
    $('a11y-panel').hidden = !open;
    $('detail').classList.toggle('with-a11y', open);
    if (open && reset) {
      const a = item.a11y;
      const body = [];
      if (!a) {
        body.push(h('p', { class: 'a11y-empty' }, 'Accessibility was not checked for this story'));
        $('a11y-sub').textContent = '';
      } else {
        $('a11y-sub').textContent = issueCount(item) ? issuesText(item) : 'axe found no issues';
        if (!a.violations.length) {
          body.push(h('div', { class: 'a11y-empty' }, h('strong', null, 'No accessibility issues found by axe'), h('p', null, 'Automated checks catch only some issues, so a manual check is still worth it.')));
        }
        const rank = (r) => (IMPACTS.includes(r.impact) ? IMPACTS.indexOf(r.impact) : IMPACTS.length);
        for (const rule of [...a.violations].sort((x, y) => rank(x) - rank(y))) body.push(a11yRule(rule, a.newViolations.includes(rule.id)));
        if (a.incomplete.length) {
          const n = a.incomplete.reduce((sum, r) => sum + r.nodes.length, 0);
          body.push(h('details', { class: 'a11y-review' }, h('summary', null, `Needs review (${n})`), h('p', { class: 'a11y-note' }, 'axe could not decide these automatically.'), ...a.incomplete.map((r) => a11yRule(r, false))));
        }
      }
      // A live story is another site: this page cannot outline its elements.
      if (isLive(item)) body.unshift(h('p', { class: 'a11y-note a11y-live-note' }, 'Elements are outlined on the snapshots only. Press L to leave the interactive stories.'));
      $('a11y-body').replaceChildren(...body);
      $('a11y-body').scrollTop = 0;
    }
    paintA11y();
  }

  /** A story runs live where it has an id to open it by and a snapshot to size it by (most stories). */
  const canGoLive = (item) => Boolean(meta.live && item && item.id && showsRendered(item) && (item.status !== 'removed' || meta.live.base));
  const isLive = (item) => state.live && canGoLive(item);
  function renderLive() {
    const button = $('live-toggle');
    const item = current();
    button.hidden = !meta.live || !item;
    button.disabled = !canGoLive(item);
    button.setAttribute('aria-pressed', String(isLive(item)));
    button.setAttribute('data-tip', canGoLive(item) ? 'Interactive stories from your Storybook build' : 'Only a story with a snapshot can be interactive');
  }
  function setLive(on) {
    if (!meta.live) return;
    state.live = on;
    store.set('live', on ? '1' : '0');
    renderLive();
    renderDetail(false);
    renderA11y(true);
  }

  function setA11y(on) {
    state.a11y = on;
    store.set('a11y', on ? '1' : '0');
    a11yHover = [];
    a11yPinned = null;
    renderA11y(true);
  }

  // ---- command menu -----------------------------------------------------------------
  const palette = $('palette');
  const paletteInput = $('palette-input');
  let commands = [];
  let active = 0;

  function allCommands() {
    const item = current();
    const list = [];
    const add = (group, label, run, extra) => list.push({ group, label, run, ...extra });
    add('Show', 'All stories', () => setFilter('all'), { hint: number(items.length), keywords: 'filter everything reset' });
    if (withIssues.length) add('Show', 'Stories with accessibility issues', () => setFilter('a11y'), { hint: number(withIssues.length), keywords: 'filter a11y axe violations' });
    for (const s of STATUSES) {
      if (count(s)) add('Show', `${STATUS_LABEL[s]} stories`, () => setFilter(s), { hint: number(count(s)), status: s, keywords: `filter only ${s}` });
    }
    if (item && item.status === 'changed') {
      MODES.forEach((m, n) => add('Compare', m.label, () => setMode(m.id), { hint: String(n + 1), keywords: 'view mode' }));
    }
    if (diffShown(item)) {
      add('Compare', state.diff ? 'Hide the changed pixels' : 'Show the changed pixels', () => setDiff(!state.diff), { hint: 'D', keywords: 'diff differences highlight green overlay' });
      add('Compare', state.focusDiff ? 'Stop focusing on the changes' : 'Focus on the changes', () => setFocusDiff(!state.focusDiff), { hint: 'X', keywords: 'diff differences dim crosshair' });
      add('Compare', state.flash ? 'Stop flashing the changes' : 'Flash the changes', () => setFlash(!state.flash), { hint: 'S', keywords: 'diff differences blink strobe lightning' });
    }
    if (item) {
      add('View', state.a11y ? 'Hide accessibility issues' : 'Show accessibility issues', () => setA11y(!state.a11y), { hint: 'A', keywords: 'a11y axe panel' });
      add('View', 'Actual size', showActual, { hint: '0', keywords: 'zoom reset 100%' });
      if (fitOffered()) add('View', 'Fit to the window', fit, { keywords: 'zoom whole' });
      for (const v of variantsOf(item)) if (v.key !== item.key) add('View', `${v.theme[0].toUpperCase()}${v.theme.slice(1)} theme`, () => setTheme(v.theme), { hint: 'T', status: v.status, keywords: 'theme mode appearance' });
      add('View', 'Zoom in', () => zoomStep(1), { hint: '+' });
      add('View', 'Zoom out', () => zoomStep(-1), { hint: '−' });
      add('View', 'Next story', () => step(1), { hint: 'J' });
      add('View', 'Previous story', () => step(-1), { hint: 'K' });
      if (review ? toReview(item).length : item.status !== 'unchanged') {
        const on = review ? storyState(item) === 'approved' : isViewed(item);
        const label = review ? (on ? 'Withdraw approval' : 'Approve this story') : on ? 'Mark as not viewed' : 'Mark as viewed';
        add('Review', label, toggleViewed, { hint: 'V', keywords: 'seen done check local approve' });
      }
    }
    const undecided = review ? reviewStories.some((i) => storyState(i) === 'open') : visual.some((i) => !isDecided(i));
    if (undecided) add('Review', review ? 'Next undecided story' : 'Next story not viewed', () => nextUnviewed(null), { hint: 'N', keywords: 'unviewed unapproved undecided remaining todo' });
    if (review && !review.ended) {
      if (item && toReview(item).length) add('Review', storyState(item) === 'rejected' ? 'Edit the rejection' : 'Reject this story', () => rejectStory(item), { hint: 'R', keywords: 'decline wrong fail' });
      if (undecided) add('Review', 'Approve all undecided stories', () => reviewSend('/approve-all'), { keywords: 'everything' });
      add('Review', 'Submit review', askSubmit, { keywords: 'send finish done decisions' });
    }
    if (!review && visual.some(isViewed)) add('Review', 'Clear my viewed marks', clearViewed, { keywords: 'reset unview' });
    if (meta.live) add('View', state.live ? 'Show static snapshots' : 'Make stories interactive', () => setLive(!state.live), { hint: 'L', keywords: 'live interactive storybook snapshot' });
    add('View', app.classList.contains('focused') ? 'Show the story list' : 'Hide the story list', toggleFocus, { hint: 'F', keywords: 'focus fullscreen big sidebar' });
    if (item && item.status !== 'unchanged' && hasSnapshots(item, state.mode)) {
    }
    if (item && item.status === 'changed' && meta.approvals && !review) add('View', 'Copy the approval comment', copyApproval, { keywords: 'approve' });
    for (const s of SEEDS) add('Color', s.label, () => setSeed(s.hue), { keywords: 'theme palette seed', tone: `oklch(60% 0.17 ${s.hue})` });
    for (const i of browsable) {
      add('Stories', storyName(i), () => openStory(i.key), { hint: `${i.theme}, ${STATUS_LABEL[i.status].toLowerCase()}`, status: i.status, keywords: i.theme });
    }
    return list;
  }

  function openStory(key) {
    if (!shown().some((i) => i.key === key)) clearFilters();
    select(key);
  }

  function applySeed(hue) {
    document.documentElement.style.setProperty('--hue', String(hue));
    // The browser's own bar follows the accent.
    for (const m of document.querySelectorAll('meta[name="theme-color"]')) {
      m.content = m.media.includes('dark') ? `oklch(30% 0.07 ${hue})` : `oklch(88% 0.05 ${hue})`;
    }
  }

  function setSeed(hue) {
    applySeed(hue);
    store.set('hue', String(hue));
  }

  function renderPalette() {
    const words = paletteInput.value.toLowerCase().split(/\s+/).filter(Boolean);
    const text = (c) => `${c.label} ${c.group} ${c.keywords || ''} ${c.hint || ''}`.toLowerCase();
    let found = allCommands().filter((c) => words.every((w) => text(c).includes(w)));
    // Without a query the stories would bury the commands, so show only the first few.
    const stories = found.filter((c) => c.group === 'Stories');
    found = found.filter((c) => c.group !== 'Stories').concat(stories.slice(0, words.length ? 50 : 6));
    commands = found;
    active = Math.min(active, Math.max(found.length - 1, 0));
    const nodes = [];
    let group = null;
    found.forEach((c, n) => {
      if (c.group !== group) nodes.push(h('div', { class: 'palette-group' }, (group = c.group)));
      nodes.push(
        h(
          'div',
          {
            class: 'palette-item',
            role: 'option',
            id: `command-${n}`,
            'aria-selected': String(n === active),
            vars: c.tone ? { '--item-tone': c.tone } : c.status ? { '--item-tone': `var(--${c.status})` } : {},
            'data-status': c.status,
            onpointermove: () => n !== active && moveActive(n),
            onclick: () => runCommand(n),
          },
          h('span', { class: 'shape', 'aria-hidden': 'true' }),
          h('span', { class: 'label' }, c.label),
          c.hint ? h('span', { class: 'hint' }, c.hint) : null,
        ),
      );
    });
    if (!found.length) nodes.push(h('p', { class: 'palette-empty' }, 'No command or story matches.'));
    $('palette-list').replaceChildren(...nodes);
    paletteInput.setAttribute('aria-activedescendant', found.length ? `command-${active}` : '');
  }

  function moveActive(n) {
    if (!commands.length) return;
    active = (n + commands.length) % commands.length;
    for (const [at, el] of [...$('palette-list').querySelectorAll('.palette-item')].entries()) {
      el.setAttribute('aria-selected', String(at === active));
      if (at === active) el.scrollIntoView({ block: 'nearest' });
    }
    paletteInput.setAttribute('aria-activedescendant', `command-${active}`);
  }

  function runCommand(n) {
    const command = commands[n];
    if (!command) return;
    palette.close();
    command.run();
  }

  function openPalette() {
    if (review && review.over) return;
    if (palette.open) return palette.close();
    paletteInput.value = '';
    active = 0;
    renderPalette();
    palette.showModal();
  }

  paletteInput.addEventListener('input', () => {
    active = 0;
    renderPalette();
  });
  paletteInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') moveActive(active + 1);
    else if (e.key === 'ArrowUp') moveActive(active - 1);
    else if (e.key === 'Enter') runCommand(active);
    else return;
    e.preventDefault();
  });
  palette.addEventListener('click', (e) => e.target === palette && palette.close()); // the backdrop

  // ---- controls -------------------------------------------------------------------------
  async function copyApproval() {
    const text = $('approve-text').textContent;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = h('textarea', { style: { position: 'fixed', opacity: '0' } }, text);
      document.body.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    $('copy').textContent = 'Copied';
    setTimeout(() => ($('copy').textContent = 'Copy'), 1600);
  }

  $('modes').replaceChildren(...MODES.map((m, n) => h('button', { type: 'button', 'data-mode': m.id, 'aria-pressed': 'false', 'data-tip': m.tip, 'data-keys': String(n + 1), onclick: () => setMode(m.id) }, m.label)));
  $('themes').addEventListener('click', () => openThemes($('theme-menu').hidden));
  $('themes').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    e.stopPropagation();
    openThemes(true);
  });
  $('theme-menu').addEventListener('keydown', (e) => {
    const menu = $('theme-menu');
    const options = [...menu.children];
    const at = options.findIndex((o) => o.hasAttribute('data-active'));
    e.stopPropagation(); // the page's shortcuts wait while the menu is open
    if (e.key === 'ArrowDown') markTheme(options[(at + 1) % options.length]);
    else if (e.key === 'ArrowUp') markTheme(options[(at - 1 + options.length) % options.length]);
    else if (e.key === 'Home') markTheme(options[0]);
    else if (e.key === 'End') markTheme(options[options.length - 1]);
    else if (e.key === 'Enter' || e.key === ' ') chooseTheme(options[at].dataset.value);
    else if (e.key === 'Escape') {
      openThemes(false);
      $('themes').focus();
    } else if (e.key === 'Tab') openThemes(false);
    else return;
    if (e.key !== 'Tab') e.preventDefault();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!$('theme-field').contains(e.target)) openThemes(false);
  });
  $('prev').addEventListener('click', () => step(-1));
  $('next').addEventListener('click', () => step(1));
  $('zoom-in').addEventListener('click', () => zoomStep(1));
  $('zoom-out').addEventListener('click', () => zoomStep(-1));
  $('zoom-value').addEventListener('click', () => showActual());
  $('focus').addEventListener('click', toggleFocus);
  $('diff-toggle').addEventListener('click', () => setDiff(!state.diff));
  $('diff-focus').addEventListener('click', () => setFocusDiff(!state.focusDiff));
  $('diff-flash').addEventListener('click', () => setFlash(!state.flash));
  $('a11y').addEventListener('click', () => setA11y(!state.a11y));
  $('a11y-close').addEventListener('click', () => setA11y(false));
  $('show-list').addEventListener('click', () => app.classList.toggle('list-open'));
  $('detail').addEventListener('click', (e) => !e.target.closest('#show-list') && app.classList.remove('list-open'));
  $('opacity').addEventListener('input', (e) => setOpacity(Number(e.target.value)));
  $('copy').addEventListener('click', copyApproval);
  $('viewed').addEventListener('click', toggleViewed);
  $('clear-viewed').addEventListener('click', clearViewed);
  $('live-toggle').addEventListener('click', () => setLive(!state.live));
  $('approve-all').addEventListener('click', () => reviewSend('/approve-all'));
  $('submit-review').addEventListener('click', askSubmit);
  $('submit-keep').addEventListener('click', () => submitDialog.close());
  $('submit-yes').addEventListener('click', () => {
    submitDialog.close();
    reviewSend('/submit');
  });
  $('open-palette').addEventListener('click', openPalette);
  $('search').addEventListener('input', (e) => {
    state.query = e.target.value.trim().toLowerCase();
    setFilter(state.filter);
  });
  const blink = $('blink');
  blink.addEventListener('pointerdown', () => showBefore(true));
  for (const type of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) blink.addEventListener(type, () => showBefore(false));
  blink.addEventListener('keydown', (e) => (e.key === ' ' || e.key === 'Enter') && showBefore(true));
  blink.addEventListener('keyup', () => showBefore(false));

  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  $('palette-key').textContent = mac ? '⌘K' : 'Ctrl K';
  $('open-palette').setAttribute('data-keys', mac ? '⌘ K' : 'Ctrl K');

  // ---- tooltips: one element, filled from the data-tip attributes at the moment it shows ----
  const tip = h('div', { class: 'tooltip', role: 'tooltip' });
  document.body.append(tip);
  let tipTarget = null;
  let tipTimer = 0;
  const tipObserver = new MutationObserver(() => tipTarget && fillTip());
  function fillTip() {
    const keys = (tipTarget.getAttribute('data-keys') || '').split(/\s+/).filter(Boolean);
    const note = tipTarget.getAttribute('data-tip-note');
    tip.replaceChildren(
      h('div', { class: 'tooltip-line' }, h('span', null, tipTarget.getAttribute('data-tip')), keys.map((k) => h('kbd', null, k))),
      ...(note ? [h('div', { class: 'tooltip-note' }, note)] : []),
    );
    placeTip();
  }
  function placeTip() {
    const r = tipTarget.getBoundingClientRect();
    const w = tip.offsetWidth;
    const hh = tip.offsetHeight;
    const gap = 8;
    const max = (a, b) => Math.max(a, b);
    let top = r.bottom + gap;
    if (top + hh > innerHeight - gap && r.top - gap - hh >= gap) top = r.top - gap - hh;
    const left = Math.min(max(r.left + r.width / 2 - w / 2, gap), max(innerWidth - w - gap, gap));
    tip.style.left = `${left}px`;
    tip.style.top = `${max(top, gap)}px`;
  }
  function showTip(el) {
    clearTimeout(tipTimer);
    tipTarget = el;
    tipObserver.disconnect();
    tipObserver.observe(el, { attributes: true, attributeFilter: ['data-tip', 'data-keys', 'data-tip-note'] });
    fillTip();
    tip.classList.add('show');
  }
  function hideTip() {
    clearTimeout(tipTimer);
    tipObserver.disconnect();
    tipTarget = null;
    tip.classList.remove('show');
  }
  const tipOwner = (e) => (e.target instanceof Element ? e.target.closest('[data-tip]') : null);
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const el = tipOwner(e);
    if (!el || el === tipTarget) return;
    hideTip();
    tipTimer = setTimeout(() => showTip(el), 350);
  });
  document.addEventListener('pointerout', (e) => {
    const el = tipOwner(e);
    if (el && !el.contains(e.relatedTarget)) hideTip();
  });
  document.addEventListener('pointerdown', hideTip, true);
  document.addEventListener('focusin', (e) => {
    const el = tipOwner(e);
    // Not for the search field: it counts as focus-visible on a click too, and would be covered while typing.
    if (el && el.matches(':focus-visible') && !el.matches('input')) showTip(el);
  });
  document.addEventListener('focusout', hideTip);
  document.addEventListener('keydown', (e) => e.key === 'Escape' && hideTip(), true);
  document.addEventListener('scroll', hideTip, true);


  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      return openPalette();
    }
    if ((review && review.over) || palette.open || rejectDialog.open || submitDialog.open || e.metaKey || e.ctrlKey || e.altKey) return;
    const typing = e.target.matches('input:not([type="range"]), textarea'); // the slider is not text
    if (e.key === 'Escape') {
      if (typing) e.target.blur();
      else if (app.classList.contains('list-open')) app.classList.remove('list-open');
      else if (app.classList.contains('focused')) toggleFocus();
      return;
    }
    if (typing) return;
    if (e.key === ' ' && stage.classList.contains('rendered') && !e.target.closest('button, a, [role="slider"]')) {
      setSpace(true); // see the stage's pointer handling
      return e.preventDefault();
    }
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const mode = MODES[Number(key) - 1];
    if (key === 'j' || key === 'ArrowDown') step(1);
    else if (key === 'k' || key === 'ArrowUp') step(-1);
    else if (mode) setMode(mode.id);
    else if (key === '+' || key === '=') zoomStep(1);
    else if (key === '-') zoomStep(-1);
    else if (key === '0') showActual();
    else if (key === 'd') setDiff(!state.diff);
    else if (key === 'x') setFocusDiff(!state.focusDiff);
    else if (key === 's') setFlash(!state.flash);
    else if (key === 'f') toggleFocus();
    else if (key === 'a') setA11y(!state.a11y);
    else if (key === 'v') toggleViewed();
    else if (key === 't') setTheme();
    else if (key === 'n') nextUnviewed(null);
    else if (key === 'r' && review) rejectStory(current());
    else if (key === 'l' && meta.live) setLive(!state.live);
    else if (key === 'b') showBefore(true);
    else if (key === '/') $('search').focus();
    else return;
    e.preventDefault();
  });
  document.addEventListener('keyup', (e) => {
    if (e.key.toLowerCase() === 'b') showBefore(false);
    if (e.key === ' ') setSpace(false);
  });
  addEventListener('blur', () => setSpace(false));

  // ---- start ----------------------------------------------------------------------------
  const savedHue = store.get('hue');
  if (savedHue) applySeed(savedHue);
  renderMeta();
  renderTally();
  renderList();
  const [hashKey, hashAsked] = decodeURIComponent(location.hash.slice(1)).split(':');
  const hashMode = OLD_MODES[hashAsked] || hashAsked;
  const start = browsable.find((i) => i.key === hashKey) || browsable[0];
  if (start && start.status === 'changed' && MODES.some((m) => m.id === hashMode)) state.mode = hashMode;
  if (hashAsked === 'diff') state.diff = true; // the old Differences view
  select(start ? start.key : null);
  renderLive();
  if (review) startReview();
})();
