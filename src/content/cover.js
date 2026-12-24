// Everything about a covered item's behaviour: swallowing clicks so you can't
// fall into a hidden video, press-and-hold to reveal, and keeping hidden
// videos paused and silent.
(function (g) {
  'use strict';
  const DSB = (g.DSB = g.DSB || {});

  const COVERED = '[data-dsb-s="blocked"],[data-dsb-s="unk"],[data-dsb-s="text"]';
  const HOLD_MS = 1500;
  const muteMemo = new WeakMap(); // video -> muted state before we touched it
  const pausedByUs = new WeakSet(); // videos that were playing when we stopped them

  function covered(node) {
    const el = node && node.nodeType === 1 ? node : node && node.parentElement;
    return el && el.closest ? el.closest(COVERED) : null;
  }

  function off() {
    return document.documentElement.hasAttribute('data-dsb-off');
  }

  // ---- pointer handling ---------------------------------------------------

  let hold = null; // { el, timer }

  function cancelHold() {
    if (!hold) return;
    clearTimeout(hold.timer);
    hold.el.removeAttribute('data-dsb-h');
    hold = null;
  }

  function startHold(el) {
    cancelHold();
    el.setAttribute('data-dsb-h', '');
    hold = {
      el,
      timer: setTimeout(() => {
        const target = hold && hold.el;
        cancelHold();
        if (target && target.isConnected && DSB.engine) DSB.engine.reveal(target);
      }, HOLD_MS),
    };
  }

  function swallow(e) {
    e.stopImmediatePropagation();
    if (e.cancelable) e.preventDefault();
  }

  // Registered on window in the capture phase so they run before the page's
  // own handlers.
  g.addEventListener(
    'pointerdown',
    (e) => {
      if (off()) return;
      const c = covered(e.target);
      if (!c) return;
      swallow(e);
      // An ad cover clears itself; holding it would only show the ad.
      if (e.button === 0 && c.getAttribute('data-dsb-k') !== 'ad') startHold(c);
    },
    true,
  );

  for (const type of ['pointerup', 'pointercancel', 'blur', 'scroll']) {
    g.addEventListener(
      type,
      (e) => {
        cancelHold();
        if (type === 'pointerup' && !off() && covered(e.target)) swallow(e);
      },
      true,
    );
  }

  g.addEventListener(
    'pointerout',
    (e) => {
      if (hold && !hold.el.contains(e.relatedTarget)) cancelHold();
    },
    true,
  );

  const SWALLOWED = [
    'click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'contextmenu', 'dragstart',
    'mouseover', 'mouseenter', 'mousemove', 'pointerover', 'pointerenter', 'pointermove',
    'touchstart', 'touchend',
  ];
  for (const type of SWALLOWED) {
    g.addEventListener(
      type,
      (e) => {
        if (!off() && covered(e.target)) swallow(e);
      },
      true,
    );
  }

  g.addEventListener(
    'keydown',
    (e) => {
      if (off() || (e.key !== 'Enter' && e.key !== ' ')) return;
      if (covered(document.activeElement)) swallow(e);
    },
    true,
  );

  // ---- keeping hidden video quiet -------------------------------------------

  function hush(video, pause) {
    if (!muteMemo.has(video)) muteMemo.set(video, video.muted);
    if (!video.muted) video.muted = true;
    if (pause && !video.paused) {
      pausedByUs.add(video);
      video.pause();
    }
  }

  function isAdCover(el) {
    return el.getAttribute('data-dsb-k') === 'ad';
  }

  function onMedia(e) {
    const v = e.target;
    if (off() || !v || v.localName !== 'video') return;
    const c = covered(v);
    if (c) hush(v, !isAdCover(c));
  }
  for (const type of ['play', 'playing', 'volumechange', 'loadeddata']) g.addEventListener(type, onMedia, true);

  DSB.cover = {
    COVERED,
    covered,
    // Silence every video inside a newly covered element.
    quiet(el) {
      const pause = !isAdCover(el);
      if (el.localName === 'video') hush(el, pause);
      for (const v of el.querySelectorAll('video')) hush(v, pause);
    },
    // Give videos back the sound they had before they were covered, and
    // start again the ones that were playing when we stopped them.
    release(el) {
      const vids = el.localName === 'video' ? [el] : el.querySelectorAll('video');
      for (const v of vids) {
        if (muteMemo.has(v)) {
          v.muted = muteMemo.get(v);
          muteMemo.delete(v);
        }
        if (pausedByUs.has(v)) {
          pausedByUs.delete(v);
          if (v.isConnected) v.play().catch(() => {});
        }
      }
    },
  };
})(globalThis);
