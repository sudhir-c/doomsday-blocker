// Frame capture, and the live watch that keeps scoring frames while a video
// plays. The live watch is what catches trailer adverts and unrelated videos
// that cut to film footage: it can only react after a frame has been shown.
(function (g) {
  'use strict';
  const DSB = (g.DSB = g.DSB || {});

  const MAX_SIDE = 320;
  const PERIOD_MS = 500;
  let canvas = null;

  // Returns a JPEG data URL of what the element is showing right now, or
  // null if it has no picture yet. Throws if the browser refuses to let us
  // read it (media served from another origin without permission).
  function captureNow(el) {
    const isVideo = el.localName === 'video';
    const w = isVideo ? el.videoWidth : el.naturalWidth;
    const h = isVideo ? el.videoHeight : el.naturalHeight;
    if (!w || !h) return null;
    const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
    if (!canvas) canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    try {
      canvas.getContext('2d').drawImage(el, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.82);
    } catch (e) {
      canvas = null; // a canvas that has drawn protected media stays unreadable
      throw e;
    }
  }

  // Same, but waits (briefly) for the first frame to arrive.
  function capture(el, timeoutMs) {
    return new Promise((resolve, reject) => {
      const attempt = () => {
        try {
          const d = captureNow(el);
          if (d) resolve(d);
          return !!d;
        } catch (e) {
          reject(e);
          return true;
        }
      };
      if (attempt()) return;
      const events = el.localName === 'video' ? ['loadeddata', 'playing'] : ['load'];
      const stop = () => {
        clearTimeout(timer);
        for (const ev of events) el.removeEventListener(ev, on);
      };
      const on = () => {
        if (attempt()) stop();
      };
      const timer = setTimeout(() => {
        stop();
        reject(new Error('no frame'));
      }, timeoutMs || 6000);
      for (const ev of events) el.addEventListener(ev, on);
    });
  }

  DSB.captureNow = captureNow;
  DSB.capture = capture;

  // ---- live watch -----------------------------------------------------------

  const CONFIRM_MS = 150;
  const tracked = new Set();
  const unreadable = new WeakSet();
  let timer = 0;
  let busy = false;

  function onScreen(v) {
    if (document.visibilityState !== 'visible') return false;
    const r = v.getBoundingClientRect();
    return r.width >= 120 && r.height >= 90 && r.bottom > 0 && r.top < g.innerHeight;
  }

  function watchable(v) {
    return (
      !v.paused &&
      !v.ended &&
      v.readyState >= 2 &&
      v.getAttribute('data-dsb-m') === 'ok' &&
      !unreadable.has(v) &&
      !DSB.cover.covered(v) &&
      !v.closest('[data-dsb-s="revealed"]') &&
      onScreen(v)
    );
  }

  async function tick() {
    const engine = DSB.engine;
    if (busy || !engine || !engine.frameWatchOn()) return;
    busy = true;
    try {
      for (const v of Array.from(tracked)) {
        if (!v.isConnected) {
          tracked.delete(v);
          continue;
        }
        if (!watchable(v)) continue;
        let frame;
        try {
          frame = captureNow(v);
        } catch (e) {
          unreadable.add(v);
          continue;
        }
        if (!frame) continue;
        const score = await engine.scoreFrame(frame);
        if (score == null || score < engine.liveThreshold()) continue;
        // One frame over the bar is a suspicion; a second one a moment
        // later is a verdict. Looking again straight away, instead of on
        // the next round, keeps the reaction fast without acting on a
        // single odd frame.
        await new Promise((r) => setTimeout(r, CONFIRM_MS));
        if (!watchable(v)) continue;
        let again;
        try {
          again = captureNow(v);
        } catch (e) {
          unreadable.add(v);
          continue;
        }
        if (!again) continue;
        const second = await engine.scoreFrame(again);
        if (second != null && second >= engine.liveThreshold() && watchable(v)) engine.blockLive(v);
      }
    } finally {
      busy = false;
    }
  }

  DSB.frameWatch = {
    track(v) {
      unreadable.delete(v); // it may have a new source since we last tried
      tracked.add(v);
      if (!timer) timer = setInterval(tick, PERIOD_MS);
    },
  };
})(globalThis);
