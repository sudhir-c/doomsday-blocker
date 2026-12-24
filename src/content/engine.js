// The engine: watches the page, groups content into cards, judges each card
// by its text, then judges each picture, and applies the verdicts.
//
// Vocabulary
//   card   an element that is covered or shown as a unit (a video tile, a
//          post, a comment, the player)
//   media  an <img>, <video> or element with an inline background picture.
//          All media are invisible (prepaint.css) until approved here.
//   loose text  text that is not inside any card (chips, suggestions, chat)
//
// Attributes written to the page
//   data-dsb-m="ok"                         on approved media
//   data-dsb-s="ok|blocked|unk|revealed"    on cards
//   data-dsb-s="text"                       on covered loose text
//   data-dsb-k="comment|player|ad"          cover style
//   data-dsb-c                              a container picked by the generic fallback
(function (g) {
  'use strict';
  const DSB = g.DSB;
  if (!DSB || DSB.engine || !DSB.sites) return;

  const root = document.documentElement;
  const generic = DSB.generic;
  const site = DSB.sites.find((s) => s.test(location.hostname)) || generic;
  const CARD_SEL = site.cardSelector ? site.cardSelector + ',[data-dsb-c]' : '[data-dsb-c]';
  const MEDIA_SEL = 'img,video,[style*="url("]';
  const MARKS = ['data-dsb-s', 'data-dsb-m', 'data-dsb-c', 'data-dsb-k', 'data-dsb-h', 'data-dsb-y'];
  const TINY = 100; // px; anything smaller in both directions is an icon or avatar
  const LOOSE_MAX = 600;
  const EMPTY_GRACE_MS = 700;
  const HAS_WORDS = /[\p{L}\p{N}]{3}/u;
  const NO_TEXT = /^(?:script|style|noscript|textarea|template|svg|code|pre)$/;

  let settings = DSB.withDefaults(null);
  let classifier = DSB.createClassifier(DSB.loadTerms(), settings.customTerms);
  let active = true;
  const visionTries = new Map(); // picture key -> failed attempts so far
  const RETRY_AFTER_MS = [4000, 15000];
  let visionState = 'unknown'; // unknown | ready | missing | off | dead
  let baseThreshold = 0.5;
  let lastHref = location.href;
  let pauseTimer = 0;

  let cardState = new WeakMap(); // card -> { id, text, verdict, why, vis, ad, counted }
  let mediaKey = new WeakMap(); // media -> key it was approved under
  let looseText = new WeakMap(); // element -> text last judged
  const pendingInfo = new WeakMap(); // media waiting for a size or a verdict
  const vision = new Map(); // key -> { state: pending|done|error, score, els, at }
  const revealed = new Set(); // things the user chose to see
  const awaitingHello = new Set();

  const dirtyCards = new Set();
  const dirtyMedia = new Set();
  const dirtyRoots = new Set();
  const dirtyLoose = new Set();

  root.setAttribute('data-dsb-site', site.name);

  // ---- small helpers ---------------------------------------------------------

  function api(card) {
    if (!card) return site;
    return site.cardSelector && card.matches(site.cardSelector) ? site : generic;
  }

  function send(msg) {
    return new Promise((resolve, reject) => {
      if (!g.chrome || !chrome.runtime || !chrome.runtime.id) return reject(new Error('orphaned'));
      const timer = setTimeout(() => reject(new Error('timeout')), 20000);
      const done = (fn) => (v) => {
        clearTimeout(timer);
        fn(v);
      };
      try {
        chrome.runtime.sendMessage(msg).then(done(resolve), done(reject));
      } catch (e) {
        done(reject)(e);
      }
    });
  }

  function threshold() {
    return DSB.threshold(settings.sensitivity, baseThreshold);
  }

  function liveThreshold() {
    return DSB.threshold(settings.sensitivity, baseThreshold, DSB.LIVE_MARGIN);
  }

  function setState(el, state, kind) {
    if (state) {
      if (el.getAttribute('data-dsb-s') !== state) el.setAttribute('data-dsb-s', state);
    } else if (el.hasAttribute('data-dsb-s')) {
      el.removeAttribute('data-dsb-s');
    }
    if (kind && kind !== 'card') {
      if (el.getAttribute('data-dsb-k') !== kind) el.setAttribute('data-dsb-k', kind);
    } else if (el.hasAttribute('data-dsb-k')) {
      el.removeAttribute('data-dsb-k');
    }
    if (el.hasAttribute('data-dsb-h')) el.removeAttribute('data-dsb-h');
  }

  function isStandIn(card) {
    return card.hasAttribute('data-dsb-c') && !(site.cardSelector && card.matches(site.cardSelector));
  }

  // A stand-in container picked by the generic fallback is dropped as soon
  // as a real card surrounds it (YouTube builds the Shorts player first and
  // moves it into its slot afterwards).
  function retire(standIn) {
    cardState.delete(standIn);
    for (const m of MARKS) if (m !== 'data-dsb-m') standIn.removeAttribute(m);
  }

  function cardOf(el) {
    let c = el.closest(CARD_SEL);
    while (c && site.cardSelector && isStandIn(c)) {
      if (!(c.parentElement && c.parentElement.closest(site.cardSelector))) break;
      retire(c);
      c = el.closest(CARD_SEL);
    }
    return c;
  }

  function ownMedia(card) {
    const out = [];
    for (const m of card.querySelectorAll(MEDIA_SEL)) if (cardOf(m) === card) out.push(m);
    return out;
  }

  function approve(el, key) {
    pendingInfo.delete(el);
    io.unobserve(el);
    ro.unobserve(el);
    mediaKey.set(el, key);
    if (el.getAttribute('data-dsb-m') !== 'ok') el.setAttribute('data-dsb-m', 'ok');
    if (el.localName === 'video') {
      // It may have been silenced while it sat under a cover (the Shorts
      // player moves from a covered slot into a clean one).
      DSB.cover.release(el);
      if (DSB.frameWatch) DSB.frameWatch.track(el);
    }
  }

  function unapprove(el) {
    mediaKey.delete(el);
    if (el.hasAttribute('data-dsb-m')) el.removeAttribute('data-dsb-m');
  }

  // Hide a card's media again and queue it for a fresh check.
  function regate(card) {
    for (const m of ownMedia(card)) {
      unapprove(m);
      dirtyMedia.add(m);
    }
  }

  function count(st, card) {
    if (st.counted) return;
    st.counted = true;
    // A cover inside another cover is one hidden item, not two.
    if (card.parentElement && card.parentElement.closest('[data-dsb-s="blocked"]')) return;
    send({ t: 'stat', why: st.why || 'T' }).catch(() => {});
  }

  // ---- cards ----------------------------------------------------------------

  function scanCard(card) {
    if (!card.isConnected) return;
    const a = api(card);
    if (a === site && site.cardSelector) {
      for (const inner of card.querySelectorAll('[data-dsb-c]')) if (isStandIn(inner)) retire(inner);
    }
    const text = a.cardText(card);
    const prev = cardState.get(card);
    if (text == null) {
      // Not ready to be judged (e.g. the player while its title is looked up).
      // Its media go back to hidden; they are re-queued when a verdict arrives.
      if (prev) {
        cardState.delete(card);
        setState(card, null);
        for (const m of ownMedia(card)) unapprove(m);
      }
      return;
    }
    const id = a.cardId(card) || null;
    if (prev && prev.id === id && prev.text === text) return;
    const reused = !!prev && prev.id !== id;
    const st = prev && !reused ? prev : { vis: null, seen: Date.now() };
    st.id = id;
    st.text = text;
    // The same element now shows something else: hide its media until rechecked.
    if (reused) regate(card);
    // A card whose picture has arrived before its title: keep the picture
    // hidden for a moment rather than judging it on no words at all.
    if (!st.vis && !HAS_WORDS.test(text)) {
      const left = st.seen + EMPTY_GRACE_MS - Date.now();
      if (left > 0) {
        st.verdict = 'wait';
        cardState.set(card, st);
        setState(card, null);
        for (const m of ownMedia(card)) unapprove(m);
        if (!st.timer) {
          st.timer = setTimeout(() => {
            st.timer = 0;
            if (cardState.get(card) !== st || st.verdict !== 'wait') return;
            st.text = null; // force a fresh look
            dirtyCards.add(card);
            flush();
          }, left + 10);
        }
        return;
      }
    }
    judge(card, st);
  }

  function judge(card, st) {
    if (revealed.has(st.id ? 'i:' + st.id : 't:' + st.text)) {
      st.verdict = 'revealed';
    } else {
      const r = classifier.classify(st.text, settings.mode);
      if (r.blocked) {
        st.verdict = 'blocked';
        st.why = r.why;
      } else if (st.vis === 'block') {
        st.verdict = 'blocked';
      } else if (st.vis === 'unk') {
        st.verdict = 'unk';
      } else {
        st.verdict = 'ok';
      }
    }
    cardState.set(card, st);
    applyCard(card, st);
  }

  function applyCard(card, st) {
    if (st.verdict === 'blocked' || st.verdict === 'unk') {
      setState(card, st.verdict, st.ad ? 'ad' : api(card).kind(card));
      // For troubleshooting only: which check hid it (a tier letter, V for
      // its picture, F for a frame while playing). Never the matched word.
      if (settings.debug) card.setAttribute('data-dsb-y', st.verdict === 'unk' ? '?' : st.why || '?');
      DSB.cover.quiet(card);
      if (st.verdict === 'blocked') count(st, card);
    } else {
      if (card.hasAttribute('data-dsb-y')) card.removeAttribute('data-dsb-y');
      if (card.getAttribute('data-dsb-s') !== st.verdict) {
        setState(card, st.verdict);
        DSB.cover.release(card);
      }
      for (const m of ownMedia(card)) dirtyMedia.add(m);
    }
  }

  // ---- media -------------------------------------------------------------------

  function checkMedia(el) {
    if (!el.isConnected) return;
    const card = cardOf(el);
    if (card) {
      let st = cardState.get(card);
      if (!st) {
        scanCard(card);
        st = cardState.get(card);
      }
      if (!st || st.verdict === 'blocked' || st.verdict === 'unk' || st.verdict === 'wait') {
        unapprove(el);
        return;
      }
      if (st.verdict === 'revealed') {
        approve(el, '*');
        return;
      }
    }
    const info = api(card).media(el, card);
    if (!info) {
      unapprove(el); // no picture loaded yet
      return;
    }
    if (info.skip) {
      approve(el, 'skip');
      return;
    }
    if (mediaKey.get(el) === info.key && el.getAttribute('data-dsb-m') === 'ok') return;
    unapprove(el);
    pendingInfo.set(el, info);
    // Continue in onIntersect once it is near the viewport and has a size.
    io.unobserve(el);
    io.observe(el);
  }

  function onIntersect(entries) {
    for (const e of entries) {
      const el = e.target;
      const info = pendingInfo.get(el);
      if (!info || !el.isConnected) {
        io.unobserve(el);
        continue;
      }
      if (!e.isIntersecting) continue;
      const r = e.boundingClientRect;
      if (r.width < 1 || r.height < 1) {
        ro.observe(el); // not laid out yet; come back when it has a size
        continue;
      }
      io.unobserve(el);
      if (active) decideMedia(el, info, r);
    }
    flush();
  }

  const io = new IntersectionObserver(onIntersect, { rootMargin: '900px 300px' });
  const ro = new ResizeObserver((entries) => {
    for (const e of entries) {
      if (e.contentRect.width < 1 || e.contentRect.height < 1) continue;
      ro.unobserve(e.target);
      if (pendingInfo.has(e.target)) {
        io.unobserve(e.target);
        io.observe(e.target);
      }
    }
  });

  function decideMedia(el, info, rect) {
    if (rect.width < TINY && rect.height < TINY) {
      approve(el, info.key);
      return;
    }
    let card = cardOf(el);
    if (!card) {
      // A sizable picture the site rules don't know: judge it together with
      // whatever surrounds it.
      card = generic.container(el, rect);
      card.setAttribute('data-dsb-c', '');
      scanCard(card);
    }
    const st = cardState.get(card);
    // (a waiting card re-queues its media once it has been judged)
    if (st && (st.verdict === 'blocked' || st.verdict === 'unk' || st.verdict === 'wait')) return;
    if (st && st.verdict === 'revealed') {
      approve(el, '*');
      return;
    }
    if (!settings.vision || visionState === 'off' || visionState === 'missing') {
      approve(el, info.key);
      return;
    }
    if (visionState === 'unknown') {
      awaitingHello.add(el);
      return;
    }
    resolveVision(el, info);
  }

  function resolveVision(el, info) {
    let v = vision.get(info.key);
    if (v && v.state === 'error' && Date.now() - v.at > 20000) v = null; // retry after a while
    if (!v) {
      v = { state: 'pending', score: null, els: new Set(), at: Date.now() };
      vision.set(info.key, v);
      requestVision(el, info, v);
    }
    if (v.state === 'pending') v.els.add(el);
    else applyVision(el, info.key, v);
  }

  function requestVision(el, info, v) {
    // "soft" failures concern this one picture (it could not be downloaded,
    // or the browser will not let us read the video). Anything else means
    // the checker itself is not answering.
    const ask = info.capture
      ? DSB.capture(el).then(
          (dataUrl) => send({ t: 'vision', key: info.key, dataUrl }),
          () => ({ error: 'unreadable', soft: true }),
        )
      : send({ t: 'vision', key: info.key, urls: info.urls });
    ask
      .then(
        (res) => {
          if (res && typeof res.score === 'number') {
            v.state = 'done';
            v.score = res.score;
          } else {
            v.state = 'error';
            v.soft = !!(res && res.soft);
          }
        },
        () => {
          v.state = 'error';
          v.soft = false;
        },
      )
      .then(() => {
        v.at = Date.now();
        const els = v.els;
        v.els = new Set();
        if (!active) return;
        for (const e of els) applyVision(e, info.key, v);
        flush();
        if (v.state === 'done') {
          visionTries.delete(info.key);
          return;
        }
        // A picture that could not be checked stays hidden, but gets two
        // more chances: failed downloads and a model that is still starting
        // usually fix themselves.
        const tries = (visionTries.get(info.key) || 0) + 1;
        visionTries.set(info.key, tries);
        if (tries <= RETRY_AFTER_MS.length) setTimeout(() => retryVision(info.key, v, els), RETRY_AFTER_MS[tries - 1]);
      });
  }

  function retryVision(key, failed, els) {
    if (!active || vision.get(key) !== failed) return;
    vision.delete(key);
    for (const el of els) {
      if (!el.isConnected) continue;
      const card = cardOf(el) || el.parentElement || el;
      const st = cardState.get(card);
      if (!st || st.vis !== 'unk') continue;
      st.vis = null;
      st.text = null; // force a fresh look, which asks for the picture again
      dirtyCards.add(card);
    }
    flush();
  }

  function applyVision(el, key, v) {
    if (!el.isConnected) return;
    const card = cardOf(el);
    // The element may have been reused for something else while we waited.
    const now = api(card).media(el, card);
    if (!now || now.key !== key) {
      dirtyMedia.add(el);
      return;
    }
    // What could not be checked stays hidden. The one exception: in "this
    // film only" mode a single unreadable picture is let through on the
    // strength of its words; a checker that is not working at all never is.
    let verdict = v.state === 'error' ? 'unk' : v.score >= threshold() ? 'block' : 'ok';
    if (verdict === 'unk' && v.soft && settings.mode !== 'strict') verdict = 'ok';
    if (verdict === 'ok') {
      const st = card && cardState.get(card);
      if (st && (st.verdict === 'blocked' || st.verdict === 'unk')) return;
      approve(el, key);
      return;
    }
    coverFor(card || el.parentElement || el, verdict, 'V');
  }

  // Cover a card because of what a picture showed.
  function coverFor(card, verdict, why, ad) {
    let st = cardState.get(card);
    if (!st) {
      const a = api(card);
      st = { id: a.cardId(card) || null, text: a.cardText(card) || '', vis: null };
    }
    if (st.verdict === 'revealed') return;
    if (st.verdict === 'blocked' && verdict !== 'block') return;
    st.vis = verdict;
    st.verdict = verdict === 'block' ? 'blocked' : 'unk';
    st.why = st.why || why;
    st.ad = !!ad;
    cardState.set(card, st);
    applyCard(card, st);
  }

  // ---- loose text --------------------------------------------------------------

  function hasOwnText(el) {
    for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && n.data.trim()) return true;
    return false;
  }

  // Judge one small piece of text. Returns true if it ended up covered.
  function judgeLoose(p) {
    const tag = p.localName;
    if (NO_TEXT.test(tag) || p.isContentEditable) return false;
    const text = p.textContent || '';
    // Too large to cover as one piece; its smaller parts are judged on their own.
    if (text.length > LOOSE_MAX) return false;
    if (looseText.get(p) === text) return p.getAttribute('data-dsb-s') === 'text';
    looseText.set(p, text);
    const blocked =
      text.trim().length >= 3 && !revealed.has('t:' + text) && classifier.classify(text, settings.mode).blocked;
    if (tag === 'title') {
      if (blocked) document.title = site.label || 'Hidden';
      return false;
    }
    if (blocked && !p.querySelector(MEDIA_SEL)) {
      // (never hide pictures through a text cover)
      setState(p, 'text');
      return true;
    }
    if (p.getAttribute('data-dsb-s') === 'text') setState(p, null);
    return false;
  }

  function evalLoose(p) {
    if (!p || !p.isConnected || p === root || p === document.body || p === document.head) return;
    // Only elements that hold text directly: skips the big layout containers.
    if (!hasOwnText(p)) return;
    if (judgeLoose(p)) return;
    // A phrase can be split across sibling spans; look one and two levels up
    // as long as the wrapper is still a small inline group.
    let up = p.parentElement;
    for (let i = 0; i < 2 && up && up !== document.body && up.childElementCount <= 6; i++, up = up.parentElement) {
      if (inRegularCard(up)) return;
      if (judgeLoose(up)) return;
    }
  }

  function inRegularCard(el) {
    const c = el.closest(CARD_SEL);
    return !!c && !api(c).isContainer(c);
  }

  function walkLoose(start) {
    if (!start.isConnected || inRegularCard(start)) return;
    const walker = document.createTreeWalker(start, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
        if (NO_TEXT.test(n.localName)) return NodeFilter.FILTER_REJECT;
        if (n.matches(CARD_SEL) && !api(n).isContainer(n)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;
      },
    });
    const seen = new Set();
    let n;
    while ((n = walker.nextNode())) {
      const p = n.parentElement;
      if (!p || seen.has(p) || n.data.length < 3) continue;
      seen.add(p);
      evalLoose(p);
    }
  }

  // ---- change tracking -----------------------------------------------------------

  // Something inside `el` changed: re-judge whatever it belongs to.
  function touch(el) {
    if (!el || el.nodeType !== 1) return;
    const c = el.closest(CARD_SEL);
    if (c) {
      dirtyCards.add(c);
      if (api(c).isContainer(c)) dirtyLoose.add(el);
    } else {
      dirtyLoose.add(el);
    }
  }

  function addNode(n) {
    if (n.nodeType === 3) {
      touch(n.parentElement);
      return;
    }
    if (n.nodeType !== 1) return;
    const own = n.closest(CARD_SEL);
    if (own) dirtyCards.add(own);
    if (n.matches(MEDIA_SEL)) dirtyMedia.add(n);
    if (!n.firstChild) return;
    for (const m of n.querySelectorAll(MEDIA_SEL)) dirtyMedia.add(m);
    for (const c of n.querySelectorAll(CARD_SEL)) dirtyCards.add(c);
    dirtyRoots.add(n);
  }

  function onMutations(records) {
    if (!active) return;
    for (const r of records) {
      const t = r.target;
      if (r.type === 'childList') {
        for (const n of r.addedNodes) addNode(n);
        touch(t);
      } else if (r.type === 'characterData') {
        touch(t.parentElement);
      } else if (r.attributeName === 'style') {
        if (mediaKey.has(t) || pendingInfo.has(t) || (t.matches && t.matches('[style*="url("]'))) dirtyMedia.add(t);
      } else {
        if (t.matches && t.matches(MEDIA_SEL)) dirtyMedia.add(t);
        const c = t.closest && t.closest(CARD_SEL);
        if (c) dirtyCards.add(c);
        if (r.attributeName === 'video-id' || r.attributeName === 'is-active') queuePageCards();
        const more = site.attrChanged && site.attrChanged(t, r.attributeName);
        if (more) for (const m of more) dirtyMedia.add(m);
      }
    }
    flush();
  }

  function queuePageCards() {
    if (site.pageCards) for (const c of site.pageCards()) dirtyCards.add(c);
  }

  // Runs synchronously at the end of every batch of page changes, which is
  // before the browser paints them.
  // With the "debug" setting on, timing totals are written to <html> so a
  // test (or you, in DevTools) can see what the engine costs on a page.
  const perf = { flushes: 0, ms: 0, max: 0, at: 0 };

  function flush() {
    if (!active) return;
    if (!settings.debug) return runFlush();
    const t0 = performance.now();
    runFlush();
    const dt = performance.now() - t0;
    perf.flushes++;
    perf.ms += dt;
    if (dt > perf.max) perf.max = dt;
    if (t0 - perf.at > 500) {
      perf.at = t0;
      root.setAttribute('data-dsb-perf', perf.flushes + ' flushes, ' + perf.ms.toFixed(0) + 'ms total, ' + perf.max.toFixed(1) + 'ms max');
    }
  }

  function runFlush() {
    if (location.href !== lastHref) {
      lastHref = location.href;
      queuePageCards();
    }
    for (let pass = 0; pass < 8; pass++) {
      if (!dirtyCards.size && !dirtyMedia.size && !dirtyRoots.size && !dirtyLoose.size) return;
      if (dirtyCards.size) {
        const list = Array.from(dirtyCards);
        dirtyCards.clear();
        for (const c of list) scanCard(c);
      }
      if (dirtyMedia.size) {
        const list = Array.from(dirtyMedia);
        dirtyMedia.clear();
        for (const m of list) checkMedia(m);
      }
      if (dirtyRoots.size) {
        const list = Array.from(dirtyRoots);
        dirtyRoots.clear();
        for (const r of list) walkLoose(r);
      }
      if (dirtyLoose.size) {
        const list = Array.from(dirtyLoose);
        dirtyLoose.clear();
        for (const l of list) if (!inRegularCard(l)) evalLoose(l);
      }
    }
  }

  // ---- settings, start-up ---------------------------------------------------------

  function clearMarks() {
    for (const el of root.querySelectorAll(MARKS.map((m) => '[' + m + ']').join(','))) {
      if (DSB.cover.COVERED && el.matches(DSB.cover.COVERED)) DSB.cover.release(el);
      for (const m of MARKS) el.removeAttribute(m);
    }
    cardState = new WeakMap();
    mediaKey = new WeakMap();
    looseText = new WeakMap();
    dirtyCards.clear();
    dirtyMedia.clear();
    dirtyRoots.clear();
    dirtyLoose.clear();
  }

  function rescanAll() {
    clearMarks();
    addNode(root);
    flush();
  }

  function detectTheme() {
    const el = document.body || root;
    let dark = g.matchMedia('(prefers-color-scheme: dark)').matches;
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(getComputedStyle(el).backgroundColor);
    if (m && (m[4] === undefined || Number(m[4]) > 0.5)) dark = 0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3] < 110;
    root.setAttribute('data-dsb-theme', dark ? 'dark' : 'light');
  }

  function hello(attempt) {
    send({ t: 'hello' }).then(
      (r) => {
        visionState = (r && r.vision) || 'missing';
        if (r && r.t0) baseThreshold = r.t0;
        drainHello();
      },
      () => {
        const alive = g.chrome && chrome.runtime && chrome.runtime.id;
        if (alive && attempt < 3) setTimeout(() => hello(attempt + 1), 400 * (attempt + 1));
        else {
          // The extension was reloaded or removed under this page. Text
          // checks keep working; pictures can no longer be checked.
          visionState = 'dead';
          drainHello();
        }
      },
    );
  }

  function drainHello() {
    for (const el of awaitingHello) dirtyMedia.add(el);
    awaitingHello.clear();
    flush();
  }

  function applySettings(next) {
    const prev = settings;
    settings = next;
    active = !!settings.enabled && Date.now() >= (settings.pausedUntil || 0);
    root.toggleAttribute('data-dsb-off', !active);
    root.toggleAttribute('data-dsb-nocomments', !!settings.hideComments);
    clearTimeout(pauseTimer);
    if (settings.enabled && settings.pausedUntil > Date.now()) {
      pauseTimer = setTimeout(() => applySettings(settings), settings.pausedUntil - Date.now() + 50);
    }
    if (String(prev.customTerms) !== String(settings.customTerms)) {
      classifier = DSB.createClassifier(DSB.loadTerms(), settings.customTerms);
    }
    if (!active) {
      clearMarks();
      return;
    }
    if (prev.vision !== settings.vision || visionState === 'dead') {
      visionState = 'unknown';
      hello(0);
    }
    rescanAll();
  }

  DSB.engine = {
    // Re-judge the cards that depend on the address bar (the player).
    refresh() {
      if (!active) return;
      lastHref = location.href;
      queuePageCards();
      flush();
    },

    // The user pressed and held a cover.
    reveal(el) {
      if (el.getAttribute('data-dsb-s') === 'text') {
        revealed.add('t:' + (looseText.get(el) || el.textContent || ''));
        setState(el, null);
        return;
      }
      const st = cardState.get(el) || { id: null, text: '', vis: null };
      revealed.add(st.id ? 'i:' + st.id : 't:' + st.text);
      st.verdict = 'revealed';
      st.ad = false;
      cardState.set(el, st);
      setState(el, 'revealed');
      DSB.cover.release(el);
      for (const m of ownMedia(el)) approve(m, '*');
    },

    threshold,
    liveThreshold,

    frameWatchOn() {
      return active && settings.frameWatch && settings.vision && visionState === 'ready';
    },

    scoreFrame(dataUrl) {
      return send({ t: 'vision', frame: true, dataUrl }).then(
        (r) => (r && typeof r.score === 'number' ? r.score : null),
        () => null,
      );
    },

    // The live watch saw something in a playing video.
    blockLive(video) {
      const card = cardOf(video) || video.parentElement;
      if (!card) return;
      const ad = !!(site.isAd && site.isAd(video));
      const st = cardState.get(card);
      if (st) st.why = null;
      coverFor(card, 'block', 'F', ad);
      if (!ad) return;
      // An advert: keep it hidden and silent, and lift the cover when it ends.
      const timer = setInterval(() => {
        if (video.isConnected && site.isAd(video)) return;
        clearInterval(timer);
        const cur = cardState.get(card);
        if (!cur || !cur.ad) return;
        cardState.delete(card);
        setState(card, null);
        DSB.cover.release(card);
        dirtyCards.add(card);
        flush();
      }, 500);
    },
  };

  // Media can change what it shows without any change to the page markup
  // (a stream attached from script, a picture chosen from srcset). These
  // events don't bubble, hence the capture phase.
  for (const type of ['loadstart', 'loadedmetadata', 'loadeddata', 'playing', 'load']) {
    g.addEventListener(
      type,
      (e) => {
        const el = e.target;
        if (!active || !el || (el.localName !== 'video' && el.localName !== 'img')) return;
        if (type === 'loadstart') {
          // A new source on the same element: a verdict from a captured
          // frame of the old one no longer applies.
          const key = mediaKey.get(el);
          if (!key || !key.startsWith('cap:')) return;
          vision.delete(key);
          unapprove(el);
        } else if (el.getAttribute('data-dsb-m') === 'ok') {
          return;
        }
        dirtyMedia.add(el);
        flush();
      },
      true,
    );
  }

  new MutationObserver(onMutations).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['src', 'srcset', 'poster', 'href', 'style', 'video-id', 'is-active'],
  });

  addNode(root);
  flush();

  if (site.init) site.init(DSB.engine);
  hello(0);

  if (g.chrome && chrome.storage) {
    chrome.storage.local.get('settings').then(
      (r) => applySettings(DSB.withDefaults(r && r.settings)),
      () => {},
    );
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings) applySettings(DSB.withDefaults(changes.settings.newValue));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', detectTheme);
  else detectTheme();
  g.addEventListener('load', detectTheme);
})(globalThis);
