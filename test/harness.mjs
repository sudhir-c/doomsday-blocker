// Shared helpers for the browser tests: start Chromium with the extension
// loaded, serve the fixture pages under the real site addresses, and a tiny
// test runner that prints one line per check.
import { chromium } from 'playwright';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'test/fixtures');

export function fixture(name) {
  return readFileSync(path.join(FIXTURES, name), 'utf8');
}

// A flat-colour picture served for every image request, so tests never
// download anything real unless they ask to.
export function picture(color) {
  return {
    status: 200,
    contentType: 'image/svg+xml',
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="${color}"/></svg>`,
  };
}

// Hosts the extension downloads pictures from when it checks them.
const PICTURE_HOSTS = ['i.ytimg.com', 'scontent.cdninstagram.com'];

// The hidden extension page that holds the image model fetches pictures
// itself, and Playwright's router does not see those requests. So the picture
// hosts are pointed, at the network level, to a small local server.
// `answer(url)` returns { status, contentType, body } or nothing for a 404.
async function pictureServer(dir, answer) {
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  const server = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    let r = null;
    try {
      r = answer(new URL(req.url, 'https://' + req.headers.host));
    } catch (e) {
      r = { status: 500 };
    }
    r = r || { status: 404 };
    res.writeHead(r.status || 200, { 'content-type': r.contentType || 'text/plain', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
    res.end(r.body || '');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

// opts.extension  folder to load instead of the project (a doctored copy)
// opts.pictures   answer(url) for picture requests made by the extension itself
// opts.context    extra Playwright context options (e.g. deviceScaleFactor)
export async function launch(opts = {}) {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'dsb-profile-'));
  const ext = opts.extension || ROOT;
  const extra = [];
  let server = null;
  if (opts.pictures) {
    server = await pictureServer(profile, opts.pictures);
    const to = '127.0.0.1:' + server.address().port;
    extra.push('--host-resolver-rules=' + PICTURE_HOSTS.map((h) => `MAP ${h} ${to}`).join(', '), '--ignore-certificate-errors');
  }
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: opts.headless !== false,
    viewport: { width: 1280, height: 900 },
    ...(opts.context || {}),
    args: [
      `--disable-extensions-except=${ext}`,
      `--load-extension=${ext}`,
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
      ...extra,
      ...(opts.args || []),
    ],
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extensionId = new URL(worker.url()).host;
  return {
    context,
    worker,
    extensionId,
    async setSettings(patch) {
      await worker.evaluate(async (p) => {
        const r = await chrome.storage.local.get('settings');
        await chrome.storage.local.set({ settings: Object.assign({}, globalThis.DSB.withDefaults(r.settings), p) });
      }, patch);
    },
    // Ask the extension's background worker something, the way a page would.
    async ask(msg) {
      const page = await context.newPage();
      await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);
      const res = await page.evaluate((m) => chrome.runtime.sendMessage(m), msg);
      await page.close();
      return res;
    },
    async close() {
      await context.close();
      if (server) server.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

// Records, frame by frame, whether anything marked data-spoiler in a fixture
// was ever actually visible. Installed before the page's own scripts run.
export const LEAK_MONITOR = `
  window.__leaks = [];
  window.__frames = 0;
  (function watch() {
    window.__frames++;
    for (const item of document.querySelectorAll('[data-spoiler]')) {
      const parts = item.matches('.t') ? [item] : item.querySelectorAll('img:not(.avatar):not(.pfp), video, .t');
      for (const el of parts) {
        const cs = getComputedStyle(el);
        const media = el.localName === 'img' || el.localName === 'video';
        const hasText = media || (el.textContent || '').trim().length > 0;
        const shown = media
          ? cs.opacity !== '0' && cs.visibility !== 'hidden'
          : hasText && cs.visibility !== 'hidden' && cs.color !== 'rgba(0, 0, 0, 0)';
        if (shown) window.__leaks.push((item.id || '?') + ':' + el.localName + '@' + window.__frames);
      }
    }
    requestAnimationFrame(watch);
  })();
`;

const results = [];
export async function check(name, fn) {
  try {
    await fn();
    results.push(true);
    console.log('  ok    ' + name);
  } catch (e) {
    results.push(false);
    console.log('  FAIL  ' + name + '\n        ' + String(e.message || e).split('\n')[0]);
  }
}

export function expect(cond, message) {
  if (!cond) throw new Error(message);
}

export function summary() {
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  return failed;
}

// What the engine decided about an element, and what is actually on screen.
export function look(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    const media = el.querySelector('img:not(.avatar):not(.pfp), video');
    const mcs = media && getComputedStyle(media);
    return {
      state: el.getAttribute('data-dsb-s'),
      kind: el.getAttribute('data-dsb-k'),
      textHidden: cs.color === 'rgba(0, 0, 0, 0)',
      mediaMark: media ? media.getAttribute('data-dsb-m') : null,
      mediaShown: media ? mcs.opacity !== '0' && mcs.visibility !== 'hidden' : null,
    };
  }, selector);
}
