// Background worker: answers the content scripts, keeps the offscreen page
// (which holds the image model) alive, caches picture verdicts, and counts
// what was blocked.
import '../core/defaults.js';

const DSB = globalThis.DSB;
const OFFSCREEN_URL = 'src/offscreen/offscreen.html';
const MODEL_INFO_URL = 'models/vision.json'; // written by `npm run setup`

// ---- settings ----------------------------------------------------------------

async function getSettings() {
  const r = await chrome.storage.local.get('settings');
  return DSB.withDefaults(r.settings);
}

chrome.runtime.onInstalled.addListener(async () => {
  const r = await chrome.storage.local.get('settings');
  if (!r.settings) await chrome.storage.local.set({ settings: DSB.DEFAULT_SETTINGS });
});

// ---- the image model -----------------------------------------------------------

let modelInfo; // undefined = not looked up yet, null = not installed
async function getModelInfo() {
  if (modelInfo !== undefined) return modelInfo;
  try {
    const r = await fetch(chrome.runtime.getURL(MODEL_INFO_URL));
    modelInfo = r.ok ? await r.json() : null;
  } catch (e) {
    modelInfo = null;
  }
  return modelInfo;
}

let creating = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_URL,
        reasons: ['WORKERS'],
        justification: 'Runs the on-device image model that checks thumbnails and video frames.',
      })
      .finally(() => {
        creating = null;
      });
  }
  await creating;
}

async function askOffscreen(msg) {
  await ensureOffscreen();
  let lastError;
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const res = await chrome.runtime.sendMessage(Object.assign({ target: 'offscreen' }, msg));
      if (res !== undefined) return res;
    } catch (e) {
      lastError = e;
    }
    // The page exists but its script has not finished starting.
    await new Promise((r) => setTimeout(r, 120));
  }
  throw lastError || new Error('offscreen page did not answer');
}

// ---- picture verdict cache -------------------------------------------------------
// Scores are kept for the browser session so a thumbnail is only ever scored once.

const memory = new Map();
const inflight = new Map();
const MEMORY_LIMIT = 6000;

async function cacheGet(key) {
  if (memory.has(key)) return memory.get(key);
  const k = 'v:' + key;
  const r = await chrome.storage.session.get(k);
  if (typeof r[k] === 'number') {
    memory.set(key, r[k]);
    return r[k];
  }
  return null;
}

function cachePut(key, score) {
  if (memory.size >= MEMORY_LIMIT) memory.clear();
  memory.set(key, score);
  chrome.storage.session.set({ ['v:' + key]: score }).catch(() => {});
}

async function scoreVision(msg) {
  if (!(await getModelInfo())) return { error: 'missing' };
  const keyed = !!msg.key && !msg.frame;
  if (keyed) {
    const hit = await cacheGet(msg.key);
    if (hit != null) return { score: hit };
    if (inflight.has(msg.key)) return inflight.get(msg.key);
  }
  const job = askOffscreen({ t: 'score', urls: msg.urls, dataUrl: msg.dataUrl }).then(
    (res) => {
      if (res && typeof res.score === 'number') {
        if (keyed) cachePut(msg.key, res.score);
        return { score: res.score };
      }
      return { error: (res && res.error) || 'failed', soft: !!(res && res.soft), fatal: !(res && res.soft) };
    },
    (e) => ({ error: String((e && e.message) || e), fatal: true }),
  );
  if (keyed) {
    inflight.set(msg.key, job);
    job.finally(() => inflight.delete(msg.key));
  }
  return job;
}

// ---- counters ------------------------------------------------------------------

let statChain = Promise.resolve();
function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function recordBlock(why, tabId) {
  statChain = statChain
    .then(async () => {
      const r = await chrome.storage.local.get('stats');
      let s = r.stats;
      if (!s || s.day !== today()) s = { day: today(), text: 0, picture: 0, live: 0, total: (s && s.total) || 0 };
      const bucket = why === 'V' ? 'picture' : why === 'F' ? 'live' : 'text';
      s[bucket]++;
      s.total++;
      await chrome.storage.local.set({ stats: s });
      if (tabId != null) {
        const cur = Number(await chrome.action.getBadgeText({ tabId })) || 0;
        await chrome.action.setBadgeBackgroundColor({ tabId, color: '#3f3f46' });
        await chrome.action.setBadgeText({ tabId, text: String(Math.min(cur + 1, 999)) });
      }
    })
    .catch(() => {});
}

// ---- messages -------------------------------------------------------------------

async function handle(msg, sender) {
  switch (msg.t) {
    case 'hello': {
      const [settings, info] = await Promise.all([getSettings(), getModelInfo()]);
      // Start loading the model now, so it is ready by the time pictures are asked about.
      if (settings.vision && info) askOffscreen({ t: 'status' }).catch(() => {});
      return { vision: !settings.vision ? 'off' : info ? 'ready' : 'missing', t0: info ? info.t0 : null };
    }
    case 'vision':
      return scoreVision(msg);
    case 'stat':
      recordBlock(msg.why, sender.tab && sender.tab.id);
      return { ok: true };
    case 'health': {
      const info = await getModelInfo();
      let model = null;
      if (info && (await chrome.offscreen.hasDocument())) {
        model = await askOffscreen({ t: 'status' }).catch((e) => ({ state: 'error', error: String(e.message || e) }));
      }
      return { installed: !!info, info, model };
    }
    case 'warm':
      if (await getModelInfo()) await askOffscreen({ t: 'status' }).catch(() => {});
      return { ok: true };
    default:
      return undefined;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen' || !msg.t) return false;
  handle(msg, sender).then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e) }));
  return true;
});
