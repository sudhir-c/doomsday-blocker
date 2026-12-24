#!/usr/bin/env node
// Regenerates the pictures the README shows (docs/*.png).
//
// Everything on screen is made up: docs/demo/feed.html is a fake video site,
// its thumbnails are coloured shapes drawn here, and no real site is opened.
// The extension itself is real and fully running, picture check included.
//
//   node scripts/screenshots.mjs
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { launch, ROOT } from '../test/harness.mjs';

const OUT = path.join(ROOT, 'docs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

// ---- made-up thumbnails ------------------------------------------------------------

const LOOKS = {
  demoAAAAAA1: ['#f3d9a4', '#c98a3c', '#7a4a1a'], // bread
  demoAAAAAA2: ['#8fa3b8', '#4d6178', '#22303f'],
  demoAAAAAA3: ['#cfe6d8', '#7fb99a', '#2f6f52'], // stretch
  demoAAAAAA4: ['#dcecc0', '#8fbf5a', '#3f6f2a'], // plant
  demoAAAAAA5: ['#b9a9c9', '#6f5a8a', '#2e2440'],
  demoAAAAAA6: ['#d5dbe6', '#8794ab', '#3a4660'], // piano
};

async function thumbnail(id) {
  const [a, b, c] = LOOKS[id];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>
    <rect width="640" height="360" fill="url(#g)"/>
    <circle cx="470" cy="150" r="110" fill="${c}" opacity="0.22"/>
    <rect x="70" y="210" width="260" height="90" rx="16" fill="${c}" opacity="0.28"/>
    <circle cx="170" cy="120" r="46" fill="#ffffff" opacity="0.35"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

const pictures = {};
for (const id of Object.keys(LOOKS)) pictures[id] = await thumbnail(id);
const UNREADABLE = 'demoAAAAAA4'; // its picture "cannot be downloaded", to show that state

// What the extension gets when it downloads a picture to check it.
function answer(url) {
  const m = /^\/vi\/([\w-]{11})\/(\w+)\.jpg$/.exec(url.pathname);
  if (!m || !pictures[m[1]]) return null;
  if (m[1] === UNREADABLE) return { status: 500 };
  return m[2] === 'mqdefault' ? { contentType: 'image/png', body: pictures[m[1]] } : null;
}

const b = await launch({ pictures: answer, context: { deviceScaleFactor: 2, viewport: { width: 1120, height: 800 } } });
await b.context.route(/^https:\/\/i\.ytimg\.com\//, (route) => {
  const m = /\/vi\/([\w-]{11})\//.exec(new URL(route.request().url()).pathname);
  if (m && pictures[m[1]]) return route.fulfill({ contentType: 'image/png', body: pictures[m[1]] });
  return route.fulfill({ status: 404, body: '' });
});
await b.context.route('https://www.youtube.com/**', (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === '/demo') return route.fulfill({ contentType: 'text/html', body: readFileSync(path.join(OUT, 'demo/feed.html'), 'utf8') });
  if (url.pathname === '/watch') return route.fulfill({ contentType: 'text/html', body: readFileSync(path.join(OUT, 'demo/watch.html'), 'utf8') });
  if (url.pathname === '/oembed') {
    // the extension looks titles up by video id; answer for the made-up ones
    const id = new URL(url.searchParams.get('url')).searchParams.get('v');
    const title = { demoAAAAAA1: 'Easy sourdough bread for beginners', demoAAAAAA2: 'Avengers: Doomsday official trailer' }[id];
    if (!title) return route.fulfill({ status: 404, body: 'Not Found' });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ title, author_name: 'Channel' }) });
  }
  return route.fulfill({ status: 404, body: '' });
});

// ---- the feed ----------------------------------------------------------------------

const page = await b.context.newPage();
await page.goto('https://www.youtube.com/demo');
await sleep(4500);

const states = await page.evaluate(() =>
  Object.fromEntries(Array.from(document.querySelectorAll('yt-lockup-view-model, ytd-comment-view-model')).map((el) => [el.id, el.getAttribute('data-dsb-s')])),
);
const WANT = { c1: 'ok', c2: 'blocked', c3: 'ok', c4: 'unk', c5: 'blocked', c6: 'ok', k1: 'ok', k2: 'blocked', k3: 'ok' };
const wrong = Object.keys(WANT).filter((k) => states[k] !== WANT[k]);
if (wrong.length) {
  console.error('the demo page did not come out as intended: ' + wrong.map((k) => `${k} is ${states[k]}, wanted ${WANT[k]}`).join('; '));
  await b.close();
  process.exit(1);
}

const box = async (sel, pad = 10) => {
  const r = await page.locator(sel).boundingBox();
  return { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.width + pad * 2, height: r.height + pad * 2 };
};

await page.screenshot({ path: path.join(OUT, 'feed.png'), clip: { x: 0, y: 0, width: 1120, height: 640 } });
await page.locator('#comments').scrollIntoViewIfNeeded();
await sleep(300);
await page.screenshot({ path: path.join(OUT, 'comments.png'), clip: await box('#comments', 14) });
await page.evaluate(() => window.scrollTo(0, 0));
await sleep(300);

// press and hold, caught half way
const target = await page.locator('#c2').boundingBox();
await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
await page.mouse.down();
await sleep(800);
await page.screenshot({ path: path.join(OUT, 'hold.png'), clip: await box('#c2') });
await page.mouse.up();

// ---- a hidden video ----------------------------------------------------------------

await page.goto('https://www.youtube.com/watch?v=demoAAAAAA2');
await sleep(3000);
const player = await page.evaluate(() => {
  const p = document.querySelector('#movie_player');
  const v = p.querySelector('video');
  return { state: p.getAttribute('data-dsb-s'), paused: v.paused, muted: v.muted };
});
if (player.state !== 'blocked' || !player.paused || !player.muted) {
  console.error('the demo video was not hidden, paused and muted: ' + JSON.stringify(player));
  await b.close();
  process.exit(1);
}
await page.screenshot({ path: path.join(OUT, 'player.png'), clip: { x: 0, y: 0, width: 816, height: 610 } });
await page.close();

// ---- the popup ---------------------------------------------------------------------

const today = (() => {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
})();
// A day's worth of counts, so the tally has something to draw.
await b.worker.evaluate(async (day) => {
  await chrome.storage.local.set({ stats: { day, text: 31, picture: 9, live: 2, total: 42 } });
}, today);
await b.setSettings({ customTerms: ['sourdough'] });
for (const scheme of ['light', 'dark']) {
  const popup = await b.context.newPage();
  await popup.emulateMedia({ colorScheme: scheme });
  await popup.setViewportSize({ width: 340, height: 600 });
  await popup.goto(`chrome-extension://${b.extensionId}/src/popup/popup.html`);
  await sleep(1200);
  await popup.screenshot({ path: path.join(OUT, scheme === 'light' ? 'popup.png' : 'popup-dark.png'), fullPage: true });
  await popup.close();
}

await b.close();
console.log('wrote docs/feed.png, hold.png, comments.png, player.png, popup.png, popup-dark.png');
