// The image model. Loaded once, on your graphics card when possible, and asked
// one question per picture: how much does this look like the franchise?
// Pictures are fetched here, scored here, and never leave the machine.
import { env, AutoImageProcessor, CLIPVisionModelWithProjection, RawImage } from '../../vendor/transformers/transformers.min.js';

const DSB = globalThis.DSB;
const ROOT = chrome.runtime.getURL('');
const RUNTIME = ROOT + 'vendor/transformers/';

// Everything comes from inside the extension folder.
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = ROOT + 'models/';
env.useBrowserCache = false;
// The cached loader imports the runtime from a blob: address, which extension
// pages are not allowed to run.
env.useWasmCache = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: RUNTIME + 'ort-wasm-simd-threaded.asyncify.mjs',
  wasm: RUNTIME + 'ort-wasm-simd-threaded.asyncify.wasm',
};
env.backends.onnx.wasm.numThreads = 1;

const SELFTEST_MIN = 0.98; // how closely the browser must agree with setup
const status = { state: 'idle', device: null, error: null, scored: 0, ms: 0 };

let info = null;
let prompts = null;
let processor = null;
let model = null;
let loading = null;

async function json(file) {
  const r = await fetch(ROOT + file);
  if (!r.ok) throw new Error(file + ' is missing');
  return r.json();
}

// One pass of the model over a few pictures -> one unit-length vector each.
async function embed(images) {
  if (info.fit === 'squash') images = await Promise.all(images.map((im) => im.resize(info.size, info.size)));
  const inputs = await processor(images);
  const out = await model(inputs);
  const { data, dims } = out.image_embeds;
  const dim = dims[dims.length - 1];
  const vectors = [];
  for (let i = 0; i < images.length; i++) vectors.push(DSB.normalizeVector(data.subarray(i * dim, (i + 1) * dim)));
  return vectors;
}

// Load the model on one device and prove it gives the numbers setup got for
// the self-test picture. A graphics driver that computes garbage fails here
// instead of silently letting everything through.
async function start(device) {
  const m = await CLIPVisionModelWithProjection.from_pretrained(info.model, { device, dtype: info.dtype });
  model = m;
  try {
    const blob = await (await fetch(ROOT + 'models/selftest.png')).blob();
    const picture = await RawImage.fromBlob(blob);
    const [got] = await embed([picture]);
    const want = DSB.decodeVectors(prompts.selftest);
    let agree = 0;
    for (let i = 0; i < want.length; i++) agree += got[i] * want[i];
    if (!(agree >= SELFTEST_MIN)) throw new Error('self-test mismatch (' + agree.toFixed(3) + ')');
    // A card's thumbnail and stills go through together; run that shape once
    // now so the first real card does not pay for setting it up.
    await embed([picture, picture, picture, picture]);
  } catch (e) {
    model = null;
    try {
      await m.dispose();
    } catch (e2) {
      /* nothing to release */
    }
    throw e;
  }
}

async function hasGpu() {
  try {
    return !!(navigator.gpu && (await navigator.gpu.requestAdapter()));
  } catch (e) {
    return false;
  }
}

function load() {
  if (loading) return loading;
  status.state = 'loading';
  loading = (async () => {
    info = await json('models/vision.json');
    const p = await json('models/prompts.json');
    prompts = { dim: p.dim, pos: p.pos, total: p.total, scale: p.scale, data: DSB.decodeVectors(p.vectors), selftest: p.selftest };
    processor = await AutoImageProcessor.from_pretrained(info.model);
    const devices = (await hasGpu()) ? ['webgpu', 'wasm'] : ['wasm'];
    const problems = [];
    for (const device of devices) {
      try {
        await start(device);
        status.device = device;
        status.state = 'ready';
        return;
      } catch (e) {
        problems.push(device + ': ' + String((e && e.message) || e).slice(0, 200));
      }
    }
    throw new Error(problems.join(' | '));
  })().catch((e) => {
    status.state = 'error';
    status.error = String((e && e.message) || e);
    throw e;
  });
  loading.catch(() => {});
  return loading;
}

// ---- one model run at a time ---------------------------------------------------

const queue = [];
let busy = false;

function run(job, urgent) {
  return new Promise((resolve, reject) => {
    const item = { job, resolve, reject };
    if (urgent) queue.unshift(item);
    else queue.push(item);
    pump();
  });
}

async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const item = queue.shift();
    try {
      item.resolve(await item.job());
    } catch (e) {
      item.reject(e);
    }
  }
  busy = false;
}

// ---- scoring ---------------------------------------------------------------------

async function fetchPicture(url) {
  const r = await fetch(url, { credentials: 'omit' });
  if (!r.ok) return null; // e.g. a video without generated stills
  return RawImage.fromBlob(await r.blob());
}

async function pictures(msg) {
  if (msg.dataUrl) return [await fetchPicture(msg.dataUrl)];
  const got = await Promise.all((msg.urls || []).map((u) => fetchPicture(u).catch(() => null)));
  return got.filter(Boolean);
}

// Two kinds of failure. "fatal": the model itself is not working, so nothing
// can be checked. "soft": this one picture could not be fetched or decoded.
async function score(msg) {
  const fetching = pictures(msg).catch(() => []);
  try {
    await load();
  } catch (e) {
    return { error: status.error || String((e && e.message) || e), fatal: true };
  }
  const images = (await fetching).filter(Boolean);
  if (!images.length) return { error: 'no picture could be loaded', soft: true };
  // A playing video is checked ahead of thumbnails waiting further down the page.
  return run(async () => {
    const t0 = performance.now();
    let best = 0;
    for (const vector of await embed(images)) {
      const s = DSB.visionScore(vector, prompts);
      if (s > best) best = s;
    }
    status.scored += images.length;
    status.ms += performance.now() - t0;
    return { score: best, n: images.length };
  }, !!msg.frame);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;
  if (msg.t === 'status') {
    load();
    sendResponse(Object.assign({}, status));
    return false;
  }
  if (msg.t === 'score') {
    score(msg).then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e) }));
    return true;
  }
  return false;
});
