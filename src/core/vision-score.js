// The arithmetic that turns an image embedding into a 0..1 "looks like the
// franchise" score. Shared by the offscreen page and the Node calibration
// script so both compute exactly the same number.
(function (g) {
  'use strict';
  const DSB = (g.DSB = g.DSB || {});

  DSB.decodeVectors = function decodeVectors(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Float32Array(bytes.buffer);
  };

  DSB.normalizeVector = function normalizeVector(v) {
    let n = 0;
    for (let i = 0; i < v.length; i++) n += v[i] * v[i];
    n = Math.sqrt(n) || 1;
    const out = new Float32Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
    return out;
  };

  // prompts: { dim, pos, total, scale, data: Float32Array(total * dim) }
  // The first `pos` rows describe things to hide, the rest everything else.
  // Returns the share of the softmax that lands on the "hide" descriptions.
  DSB.visionScore = function visionScore(embed, prompts) {
    const { dim, pos, total, scale, data } = prompts;
    const logits = new Float64Array(total);
    let max = -Infinity;
    for (let r = 0; r < total; r++) {
      let dot = 0;
      const off = r * dim;
      for (let i = 0; i < dim; i++) dot += embed[i] * data[off + i];
      const l = dot * scale;
      logits[r] = l;
      if (l > max) max = l;
    }
    let sum = 0;
    let hide = 0;
    for (let r = 0; r < total; r++) {
      const e = Math.exp(logits[r] - max);
      sum += e;
      if (r < pos) hide += e;
    }
    return hide / sum;
  };
})(globalThis);
