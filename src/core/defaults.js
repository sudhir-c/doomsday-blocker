// Settings shared by the content scripts, the service worker and the popup.
(function (g) {
  'use strict';
  const DSB = (g.DSB = g.DSB || {});

  DSB.DEFAULT_SETTINGS = {
    enabled: true,
    mode: 'strict', // 'strict' = anything from the franchise, 'focused' = this film only
    vision: true, // picture check
    frameWatch: true, // keep checking frames while a video plays
    sensitivity: 50, // 0..100, higher hides more
    hideComments: false, // hide all YouTube comments
    customTerms: [],
    pausedUntil: 0, // epoch ms; the shield is off until then
    debug: false, // write engine timing to <html data-dsb-perf>
  };

  DSB.withDefaults = function withDefaults(stored) {
    const out = Object.assign({}, DSB.DEFAULT_SETTINGS, stored || {});
    if (!Array.isArray(out.customTerms)) out.customTerms = [];
    return out;
  };

  // Maps the sensitivity slider onto a score threshold around the calibrated
  // base value. Scores are probabilities, so the slider moves the threshold
  // in log-odds: 50 -> base, and every 10 points towards "hides more" asks
  // for roughly half the odds (towards "hides less", double).
  // `stricter` raises the bar by that many log-odds (see LIVE_MARGIN).
  DSB.threshold = function threshold(sensitivity, base, stricter) {
    const s = Math.max(0, Math.min(100, Number(sensitivity)));
    const b = Math.max(0.001, Math.min(0.999, Number(base)));
    const z = Math.log(b / (1 - b)) + (50 - s) * 0.06 + (stricter || 0);
    return 1 / (1 + Math.exp(-z));
  };

  // A playing video is checked about twice a second, so every frame is
  // another chance of a false alarm. Frames must therefore clear a much
  // higher bar than a thumbnail, which is only judged once. Measured on
  // stills from inside videos: about 1 everyday still in 70 clears the
  // thumbnail bar and fewer than 1 in 2000 clears this one, while a quarter
  // of franchise stills still do. Played against real unrelated videos, a
  // lower bar (2.5) covered one by mistake about every 9 minutes of footage.
  DSB.LIVE_MARGIN = 3.5;
})(globalThis);
