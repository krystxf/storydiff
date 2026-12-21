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
    { id: 'side', label: 'Side by side', tip: 'Compare side by side' },
    { id: 'swipe', label: 'Swipe', tip: 'Swipe between before and after' },
    { id: 'overlay', label: 'Overlay', tip: 'Overlay after on before' },
    { id: 'diff', label: 'Differences', tip: 'Show the differences' },
  ];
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
  const browsable = [...visual, ...unchanged.filter(hasSnapshot)];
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
  const size = (shot) => `${Math.round(shot.w / SCALE)} × ${Math.round(shot.h / SCALE)}`;

  // ---- shapes -------------------------------------------------------------------------
  // Material's shapes as polygons with the same number of points, so that CSS can morph one
  // into another. Each is a radius for every angle around the center.
  const POINTS = 90;
  function polygon(radius) {
    const pts = [];
    for (let n = 0; n < POINTS; n++) {
      const a = (n / POINTS) * Math.PI * 2 - Math.PI / 2;
      const r = radius(a);
      pts.push(`${(50 + 50 * r * Math.cos(a)).toFixed(2)}% ${(50 + 50 * r * Math.sin(a)).toFixed(2)}%`);
    }
    return `polygon(${pts.join(',')})`;
  }
  const scallop = (lobes, depth) => (a) => 1 - depth + depth * Math.cos(lobes * (a + Math.PI / 2));
  const superellipse = (p) => (a) => {
    const r = 1 / (Math.abs(Math.cos(a)) ** p + Math.abs(Math.sin(a)) ** p) ** (1 / p);
    return r / 2 ** (0.5 - 1 / p); // so that the corners touch the edge of the box
  };
  const SHAPES = {
    circle: polygon(() => 1),
    burst: polygon(scallop(8, 0.1)), // a soft 8-pointed burst: something changed
    clover: polygon(scallop(4, 0.17)), // four leaves: something new
    square: polygon(superellipse(4)), // a rounded square: something gone
    cookie: polygon(scallop(6, 0.075)),
    flower: polygon(scallop(12, 0.06)),
  };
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
  // local server keeps the approvals, and `review` holds the state of that conversation.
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
  /** Review mode: the reasons of the rejected stories, by look. */
  let rejectedReasons = /** @type {Record<string, string>} */ ({});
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
    mode: 'side',
    opacity: 50,
    split: 0.5,
    fit: true,
    zoom: 1,
    x: 0,
    y: 0,
    a11y: store.get('a11y') === '1',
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
  const shown = () => browsable.filter((i) => inFilter(i) && matches(i));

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

  const rowSub = (i) => `${isViewed(i) ? (review ? 'Approved · ' : 'Viewed · ') : isRejected(i) ? 'Rejected · ' : ''}${i.theme} · ${fact(i)}`;

  function renderProgress() {
    const done = visual.filter(isViewed).length;
    $('progress').hidden = !visual.length;
    const rejectedCount = review ? visual.filter(isRejected).length : 0;
    $('progress-text').textContent = review
      ? `${number(done + rejectedCount)} of ${number(visual.length)} decided: ${number(done)} approved, ${number(rejectedCount)} rejected`
      : `${number(done)} of ${number(visual.length)} viewed`;
    $('progress-fill').style.width = `${visual.length ? (done / visual.length) * 100 : 0}%`;
    $('progress-fill-rejected').style.width = `${visual.length ? (rejectedCount / visual.length) * 100 : 0}%`;
    $('clear-viewed').hidden = !done || Boolean(review);
    if (review) return renderReview(done);
    $('progress-note').textContent = viewedKept
      ? 'Your marks are saved in this browser only. Nobody else sees them, and they do not approve anything.'
      : 'This browser does not let the page save your marks, so they last until you close it. They do not approve anything.';
  }

  function setViewed(item, on) {
    if (!item || !item.look) return;
    if (review) {
      reviewSend('/decide', { look: item.look, decision: on ? 'approved' : null });
      // Approving moves on to the next change that still needs a decision (the answer comes back a moment later).
      if (on && item.key === state.key) nextUnviewed(item);
      return;
    }
    viewedLooks.delete(item.look);
    if (on) viewedLooks.add(item.look);
    saveViewed();
    renderViewed();
  }

  /** Show the marks on the rows that are already there, without rebuilding the list. */
  function renderViewed() {
    for (const row of document.querySelectorAll('.row')) {
      const i = browsable.find((v) => v.key === row.dataset.key);
      row.toggleAttribute('data-viewed', isViewed(i));
      row.toggleAttribute('data-rejected', isRejected(i));
      row.querySelector('.sub').textContent = rowSub(i);
    }
    const item = current();
    const button = $('viewed');
    button.hidden = !item || item.status === 'unchanged'; // only what changed is reviewed
    if (item && !button.hidden) {
      const on = isViewed(item);
      button.setAttribute('aria-pressed', String(on));
      button.setAttribute('data-tip', review ? (on ? 'Withdraw approval' : 'Approve this change') : on ? 'Mark as not viewed' : 'Mark as viewed');
      if (review) button.disabled = Boolean(review.ended);
    }
    const rejectButton = $('reject-story');
    rejectButton.hidden = !review || button.hidden;
    if (!rejectButton.hidden && item) {
      const on = isRejected(item);
      rejectButton.setAttribute('aria-pressed', String(on));
      rejectButton.setAttribute('data-tip', on ? 'Edit the reason or withdraw the rejection' : 'Reject this change');
      rejectButton.querySelector('span').textContent = on ? 'Rejected' : 'Reject';
      rejectButton.disabled = Boolean(review.ended);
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
  const reviewEndText = () => {
    if (review.ended === 'stopped') return 'The review has ended';
    const approved = visual.filter(isViewed).length;
    const rejected = visual.filter(isRejected).length;
    const open = visual.length - approved - rejected;
    if (review.ended === 'submitted') {
      return `Review submitted: ${number(approved)} approved, ${number(rejected)} rejected${open ? `, ${number(open)} not reviewed` : ''}`;
    }
    return `All ${number(visual.length)} changes approved`;
  };

  /** The review is over: the page gives way to a plain end screen with nothing to press. */
  function showEnd() {
    if (review.over) return;
    review.over = true;
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    app.hidden = true;
    document.body.append(
      h('main', { class: 'review-end', id: 'review-end' }, h('h1', null, 'Storydiff'), h('p', { class: 'review-end-result', id: 'review-end-result' }, reviewEndText()), h('p', null, 'You can close this tab and go back to your terminal.')),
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

  function renderReview(done) {
    const finished = visual.every(isDecided) || Boolean(review.ended);
    const note = $('progress-note');
    note.textContent = review.error
      ? review.error
      : review.ended
        ? reviewEndText()
        : 'Decisions are saved on this computer. When every change is approved the command that opened this report continues. Otherwise press Submit review to send your decisions.';
    note.classList.toggle('error', Boolean(review.error));
    $('review-actions').hidden = false;
    $('approve-all').disabled = finished;
    $('submit-review').disabled = Boolean(review.ended);
    if (review.ended) showEnd();
    $('viewed').querySelector('span').textContent = isViewed(current() || {}) ? 'Approved' : 'Approve';
    $('viewed').removeAttribute('data-tip-note');
  }

  /** Send the decisions. With changes still undecided the reviewer is asked first. */
  function askSubmit() {
    if (!review || review.ended) return;
    const open = visual.filter((i) => !isDecided(i)).length;
    if (!open) return void reviewSend('/submit');
    $('submit-text').textContent = `${number(open)} ${open === 1 ? 'change is' : 'changes are'} not reviewed yet. ${open === 1 ? 'It' : 'They'} will be reported as not reviewed.`;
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

  // The reject dialog: a reason (optional), then the story is rejected and the next one opens.
  const rejectDialog = $('reject-dialog');
  let rejecting = null;
  let rejectOpener = null;
  function rejectStory(item) {
    if (!review || review.ended || !item || !item.look || item.status === 'unchanged') return;
    rejecting = item;
    rejectOpener = document.activeElement;
    $('reject-title').textContent = `Reject ${item.name}`;
    $('reject-story-name').textContent = `${storyName(item)} (${item.theme})`;
    $('reject-reason').value = isRejected(item) ? rejectedReasons[item.look] : '';
    $('reject-withdraw').hidden = !isRejected(item);
    rejectDialog.showModal();
    $('reject-reason').focus();
  }
  function submitReject() {
    const item = rejecting;
    rejectDialog.close();
    if (!item) return;
    reviewSend('/decide', { look: item.look, decision: 'rejected', reason: $('reject-reason').value.trim() });
    if (item.key === state.key) nextUnviewed(item);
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
    if (item) reviewSend('/decide', { look: item.look, decision: null });
  });
  rejectDialog.addEventListener('click', (e) => e.target === rejectDialog && rejectDialog.close()); // the backdrop
  $('reject-story').addEventListener('click', () => rejectStory(current()));

  /** Go to the next story in the list that is not viewed yet (in review: not decided yet), wrapping around. */
  /** `skip`: an item that is being decided right now, so it no longer counts. */
  function nextUnviewed(skip) {
    const list = shown();
    const at = list.findIndex((i) => i.key === state.key);
    const next = [...list.slice(at + 1), ...list.slice(0, Math.max(at, 0))].find((i) => i.status !== 'unchanged' && !isDecided(i) && i !== skip);
    if (next) select(next.key);
  }

  function renderList() {
    const list = $('list');
    const rows = shown();
    const nodes = [];
    let group = null;
    for (const i of rows) {
      if (i.title !== group) nodes.push(h('div', { class: 'group-title' }, (group = i.title)));
      const shot = i.images && (i.images.after || i.images.before);
      nodes.push(
        h(
          'button',
          { type: 'button', class: 'row', 'data-key': i.key, 'data-status': i.status, 'data-viewed': isViewed(i), 'data-rejected': isRejected(i), 'aria-current': String(i.key === state.key), onclick: () => select(i.key, true) },
          // No screenshot is kept for an unchanged story: its preview is the rendered story, scaled down.
          shot ? h('img', { class: 'thumb', src: shot.src, alt: '', loading: 'lazy' }) : thumbFrame(i),
          h('span', null, h('span', { class: 'title-line' }, h('span', { class: 'name' }, i.name), a11yBadge(i)), h('span', { class: 'sub' }, rowSub(i))),
          shape(i.status),
        ),
      );
    }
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
    else if (state.mode === 'single') state.mode = 'side';
    state.fit = true;
    for (const row of document.querySelectorAll('.row')) row.setAttribute('aria-current', String(row.dataset.key === key));
    if (!fromList) revealRow();
    app.classList.remove('list-open');
    renderDetail(true);
  }

  /** Scroll the list, and only the list, until the current row shows. (scrollIntoView would
   *  also scroll a page that embeds the report in a frame.) */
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
    $('story-title').replaceChildren(h('span', { class: 'component' }, `${item.title} › `), item.name);
    const facts = [h('span', { class: 'status', 'data-status': item.status }, shape(item.status), STATUS_LABEL[item.status]), h('span', null, `${item.theme} theme`)];
    if (item.status === 'changed') {
      if (item.diffPixels != null) facts.push(h('span', null, `${number(item.diffPixels)} px differ (${((item.ratio || 0) * 100).toFixed(2)}%)`));
      const { before, after } = item.images;
      facts.push(h('span', null, item.sizeChanged ? `${size(before)} → ${size(after)}` : size(after)));
    } else if (item.images) {
      facts.push(h('span', null, size(item.images.after || item.images.before)));
    } else {
      facts.push(h('span', null, size(snapDims(item.snapshots.after || item.snapshots.before))));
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
    $('blink').hidden = !['swipe', 'overlay', 'diff'].includes(state.mode);
    $('approve').hidden = !(changed && meta.approvals) || Boolean(review); // approving by comment is for CI
    $('approve-text').textContent = `approve changes ${storyName(item)}`;
    // Nothing to put under the stage: give the room to the screenshot.
    $('foot').hidden = $('blend').hidden && $('blink').hidden && $('approve').hidden;
    $('detail').classList.toggle('no-foot', $('foot').hidden);
    renderStage(swap);
    const hash = `#${encodeURIComponent(item.key)}${changed && state.mode !== 'side' ? `:${state.mode}` : ''}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
  }

  function setMode(mode) {
    const item = current();
    if (!item || item.status !== 'changed') return;
    state.mode = mode;
    state.fit = true;
    renderDetail(false);
  }

  // ---- stage --------------------------------------------------------------------------
  let canvasSize = { w: 1, h: 1 };

  /** Which snapshot each layer of the current mode needs: [layer name, 'before' | 'after']. */
  function neededSnapshots(item, mode) {
    if (mode === 'single') return [['only', item.images && !item.images.after ? 'before' : 'after']];
    return [['before', 'before'], ['after', 'after']];
  }
  /** Every layer the mode needs has a snapshot. (The differences view has none: it is a pixel diff.) */
  function hasSnapshots(item, mode) {
    const needed = neededSnapshots(item, mode === 'diff' ? 'side' : mode);
    return needed.every(([, which]) => item.snapshots && item.snapshots[which]);
  }
  /** Stories show rendered wherever there is a snapshot. The differences view is a pixel diff, so
   *  it stays on the screenshots; so does a story whose snapshot failed. */
  const showsRendered = (item) => Boolean(item) && state.mode !== 'diff' && hasSnapshots(item, state.mode);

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
  function fillThumb(box) {
    const snap = thumbItems.get(box);
    if (!snap) return;
    const { w, h: height } = snapSize(snap);
    const scale = Math.max(THUMB / Math.max(w, 1), THUMB / Math.max(height, 1));
    box.replaceChildren(
      h('iframe', {
        sandbox: '', // no scripts; it is never measured, so it needs no same-origin access either
        scrolling: 'no',
        tabindex: '-1',
        srcdoc: srcdoc(snap),
        style: { width: `${w}px`, height: `${height}px`, transform: `scale(${scale})` },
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
  function measureFrame(frame, snap) {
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
    if (!frame.isConnected) return;
    frame.style.width = `${w}px`;
    frame.style.height = `${hh}px`;
    resizeCanvas();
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
      // The story runs in its own origin (another port), so it cannot reach this page or the review API. Its size
      // is the recorded one: a frame from another origin cannot be measured.
      const size = snapSize(snap);
      return h('iframe', {
        class: `layer-${name} live`,
        sandbox: 'allow-scripts allow-same-origin allow-forms',
        scrolling: 'no',
        src: live,
        loading: 'lazy',
        title: 'Interactive story',
        style: { width: `${size.w}px`, height: `${size.h}px` },
      });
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
  const label = (text, shot, end) => h('span', { class: `pane-label${end ? ' end' : ''}` }, text, shot ? h('small', null, size(shot)) : null);
  function pane(layers, ...labels) {
    return h('div', { class: 'pane' }, h('div', { class: 'canvas', style: { width: `${canvasSize.w}px`, height: `${canvasSize.h}px` } }, layers), labels);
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
    if (state.fit) fit();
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
    const { before, after, diff } = item.images || {};
    const rendered = showsRendered(item);
    canvasSize = canvasFor(item, rendered);
    stage.classList.toggle('rendered', rendered);
    const snap = (which) => (rendered ? item.snapshots[which] : undefined);
    const mode = state.mode;
    let panes;
    if (mode === 'side') {
      stage.classList.add('side');
      stage.classList.toggle('stacked', canvasSize.w > canvasSize.h * 2);
      panes = [pane([layer(before, 'before', snap('before'))], label('Before', before)), pane([layer(after, 'after', snap('after'))], label('After', after))];
    } else if (mode === 'swipe') {
      const divider = h('div', { class: 'divider', role: 'slider', tabindex: '0', 'aria-label': 'Where before ends and after begins', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('span', { class: 'shape' }));
      panes = [pane([layer(before, 'before', snap('before')), layer(after, 'after', snap('after'))], label('Before'), label('After', null, true), divider)];
    } else if (mode === 'overlay') {
      panes = [pane([layer(before, 'before', snap('before')), layer(after, 'after', snap('after'))], label('After over before'))];
    } else if (mode === 'diff') {
      panes = [pane([layer(before, 'before'), layer(diff, 'diff')], label('Differences in red'))];
    } else {
      const shot = after || before;
      const which = item.images && !after ? 'before' : 'after';
      panes = item.images
        ? [pane([layer(shot, 'only', snap(which))], label(after ? 'New story' : 'Removed story', shot))]
        : [pane([layer(undefined, 'only', snap(which))], label('Unchanged', snapDims(item.snapshots[which])))];
    }
    stage.replaceChildren(...panes);
    if (swap) {
      stage.classList.add('swap');
      stage.addEventListener('animationend', () => stage.classList.remove('swap'), { once: true });
    }
    setOpacity(state.opacity);
    if (state.fit) fit();
    else applyTransform();
  }

  const firstPane = () => stage.querySelector('.pane');

  function fit() {
    const p = firstPane();
    if (!p) return;
    const pad = Math.min(40, p.clientWidth * 0.06);
    const zoom = Math.min((p.clientWidth - pad * 2) / canvasSize.w, (p.clientHeight - pad * 2) / canvasSize.h, 1);
    state.zoom = Math.max(zoom, 0.02);
    state.x = (p.clientWidth - canvasSize.w * state.zoom) / 2;
    state.y = (p.clientHeight - canvasSize.h * state.zoom) / 2;
    state.fit = true;
    applyTransform();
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
      if (size + pad * 2 <= room) return (room - size) / 2;
      pannable = true;
      return Math.min(Math.max(at, room - size - pad), pad);
    };
    state.x = axis(state.x, canvasSize.w * state.zoom, p.clientWidth);
    state.y = axis(state.y, canvasSize.h * state.zoom, p.clientHeight);
  }

  function applyTransform() {
    if (state.fit) pannable = false; // fit() centres the story
    else clampPosition();
    stage.classList.toggle('pannable', pannable);
    for (const c of stage.querySelectorAll('.canvas')) {
      c.style.transform = `translate(${state.x}px, ${state.y}px) scale(${state.zoom})`;
      c.style.setProperty('--zoom', String(state.zoom));
    }
    stage.classList.toggle('crisp', state.zoom >= 3);
    $('zoom-value').textContent = `${Math.round(state.zoom * 100)}%`;
    $('zoom-value').setAttribute('aria-label', `Zoom ${Math.round(state.zoom * 100)}%. Fit to the window`);
    const divider = stage.querySelector('.divider');
    if (divider) {
      divider.style.left = `${state.x + state.split * canvasSize.w * state.zoom}px`;
      divider.setAttribute('aria-valuenow', String(Math.round(state.split * 100)));
      stage.querySelector('.layer-after').style.clipPath = `inset(0 0 0 ${state.split * canvasSize.w}px)`;
    }
  }

  /** Zoom to `zoom`, keeping the point at (cx, cy) of the pane where it is. */
  function zoomTo(zoom, cx, cy) {
    const p = firstPane();
    if (!p) return;
    if (cx == null) [cx, cy] = [p.clientWidth / 2, p.clientHeight / 2];
    const next = Math.min(Math.max(zoom, 0.05), 32);
    state.x = cx - ((cx - state.x) * next) / state.zoom;
    state.y = cy - ((cy - state.y) * next) / state.zoom;
    state.zoom = next;
    state.fit = false;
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
  /** Fit, or zoom around a point: to actual size when zoomed out, else to 2x. */
  function toggleZoomAt(clientX, clientY) {
    lastToggle = performance.now();
    if (!state.fit) return fit();
    const p = paneAt(clientX, clientY);
    zoomTo(state.zoom < 1 ? 1 : 2, clientX - p.left, clientY - p.top);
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
    if (state.fit) fit();
    else applyTransform();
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
      $('a11y-body').replaceChildren(...body);
      $('a11y-body').scrollTop = 0;
    }
    paintA11y();
  }

  function renderLive() {
    $('live-toggle').hidden = !meta.live;
    $('live-toggle').setAttribute('aria-pressed', String(state.live));
  }
  function setLive(on) {
    if (!meta.live) return;
    state.live = on;
    store.set('live', on ? '1' : '0');
    renderLive();
    renderDetail(false);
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
    if (item) {
      add('View', state.a11y ? 'Hide accessibility issues' : 'Show accessibility issues', () => setA11y(!state.a11y), { hint: 'A', keywords: 'a11y axe panel' });
      add('View', 'Fit to the window', fit, { hint: '0', keywords: 'zoom reset' });
      add('View', 'Actual size', () => zoomTo(1), { keywords: 'zoom 100%' });
      add('View', 'Zoom in', () => zoomTo(state.zoom * 1.5), { hint: '+' });
      add('View', 'Zoom out', () => zoomTo(state.zoom / 1.5), { hint: '−' });
      add('View', 'Next story', () => step(1), { hint: 'J' });
      add('View', 'Previous story', () => step(-1), { hint: 'K' });
      if (item.status !== 'unchanged') {
        const label = review ? (isViewed(item) ? 'Withdraw approval' : 'Approve this change') : isViewed(item) ? 'Mark as not viewed' : 'Mark as viewed';
        add('Review', label, () => setViewed(item, !isViewed(item)), { hint: 'V', keywords: 'seen done check local approve' });
      }
    }
    if (visual.some((i) => !isDecided(i))) add('Review', review ? 'Next undecided story' : 'Next story not viewed', () => nextUnviewed(null), { hint: 'N', keywords: 'unviewed unapproved undecided remaining todo' });
    if (review && !review.ended) {
      if (item && item.status !== 'unchanged') add('Review', isRejected(item) ? 'Edit the rejection' : 'Reject this change', () => rejectStory(item), { hint: 'R', keywords: 'decline wrong fail' });
      if (visual.some((i) => !isDecided(i))) add('Review', 'Approve all undecided changes', () => reviewSend('/approve-all'), { keywords: 'everything' });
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
  $('prev').addEventListener('click', () => step(-1));
  $('next').addEventListener('click', () => step(1));
  $('zoom-in').addEventListener('click', () => zoomTo(state.zoom * 1.5));
  $('zoom-out').addEventListener('click', () => zoomTo(state.zoom / 1.5));
  $('zoom-value').addEventListener('click', fit);
  $('focus').addEventListener('click', toggleFocus);
  $('a11y').addEventListener('click', () => setA11y(!state.a11y));
  $('a11y-close').addEventListener('click', () => setA11y(false));
  $('show-list').addEventListener('click', () => app.classList.toggle('list-open'));
  $('detail').addEventListener('click', (e) => !e.target.closest('#show-list') && app.classList.remove('list-open'));
  $('opacity').addEventListener('input', (e) => setOpacity(Number(e.target.value)));
  $('copy').addEventListener('click', copyApproval);
  $('viewed').addEventListener('click', () => setViewed(current(), !isViewed(current())));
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
    else if (key === '+' || key === '=') zoomTo(state.zoom * 1.5);
    else if (key === '-') zoomTo(state.zoom / 1.5);
    else if (key === '0') fit();
    else if (key === 'f') toggleFocus();
    else if (key === 'a') setA11y(!state.a11y);
    else if (key === 'v') setViewed(current(), !isViewed(current()));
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
  const [hashKey, hashMode] = decodeURIComponent(location.hash.slice(1)).split(':');
  const start = browsable.find((i) => i.key === hashKey) || browsable[0];
  if (start && start.status === 'changed' && MODES.some((m) => m.id === hashMode)) state.mode = hashMode;
  select(start ? start.key : null);
  renderLive();
  if (review) startReview();
})();
