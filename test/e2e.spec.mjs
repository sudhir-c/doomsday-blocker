// End-to-end checks: real Chromium, the real extension, fake YouTube and
// Instagram pages served under the real addresses.
//
//   npm run e2e
import { rmSync } from 'node:fs';
import { launch, fixture, picture, check, expect, summary, look, LEAK_MONITOR } from './harness.mjs';
import { pickPictures, brokenModelCopy } from './pictures.mjs';

const OEMBED = {
  cleanAAAAA1: 'Easy sourdough bread recipe for beginners',
  cleanAAAAA7: 'Ten minute desk stretch routine',
  spoilAAAAA9: 'Avengers: Doomsday final trailer',
  cleanSSSSS1: 'Pasta in thirty seconds',
  spoilSSSSS2: 'Avengers Doomsday scene in 30 seconds',
  visLOWAAAA1: 'Morning routine',
  cleanSSSSS3: 'Folding a fitted sheet',
};

// Pictures the extension itself downloads when it checks them (see the
// picture section further down). `pics` is null when the picture check or
// the calibration cache is not installed; those checks are then skipped.
const pics = await pickPictures();
let flakyAsked = 0;
function answerPicture(url) {
  const m = /^\/vi\/([\w-]{11})\/(\w+)\.jpg$/.exec(url.pathname);
  if (!m || !pics) return null;
  const [, id, name] = m;
  const jpeg = (p) => ({ contentType: 'image/jpeg', body: p.body });
  if (id === 'visHIGHAAA1') return name === 'mqdefault' ? jpeg(pics.hi) : null;
  if (id === 'visLOWAAAA1') return name === 'mqdefault' || name === 'mq2' ? jpeg(pics.lo) : null;
  if (id === 'visFRAMEAA1') return name === 'mqdefault' ? jpeg(pics.lo) : name === 'mq2' ? jpeg(pics.hi) : null;
  if (id === 'visFAILAAA1') return { status: 500 };
  if (id === 'visFLAKYAA1') {
    if (name !== 'mqdefault') return null;
    return flakyAsked++ === 0 ? { status: 500 } : jpeg(pics.lo);
  }
  return null;
}

async function routes(context) {
  // What the pages themselves display: a flat grey picture, except for the
  // two real ones a fixture draws into its fake video.
  await context.route(/^https:\/\/[^/]*(ytimg\.com|ggpht\.com|cdninstagram\.com)\//, (route) => {
    const m = pics && /\/vi\/(visHIGHAAA1|visLOWAAAA1)\/mqdefault\.jpg$/.exec(new URL(route.request().url()).pathname);
    if (!m) return route.fulfill(picture('#7a8a9a'));
    return route.fulfill({
      contentType: 'image/jpeg',
      headers: { 'access-control-allow-origin': '*' },
      body: (m[1] === 'visHIGHAAA1' ? pics.hi : pics.lo).body,
    });
  });
  await context.route('https://www.youtube.com/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/oembed') {
      const id = new URL(url.searchParams.get('url')).searchParams.get('v');
      if (!OEMBED[id]) return route.fulfill({ status: 404, body: 'Not Found' });
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ title: OEMBED[id], author_name: 'Channel' }) });
    }
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: fixture('youtube-feed.html') });
    if (url.pathname === '/watch') return route.fulfill({ contentType: 'text/html', body: fixture('youtube-watch.html') });
    if (url.pathname.startsWith('/shorts/')) return route.fulfill({ contentType: 'text/html', body: fixture('youtube-shorts.html') });
    if (url.pathname === '/pictures') return route.fulfill({ contentType: 'text/html', body: fixture('youtube-pictures.html') });
    return route.fulfill({ status: 404, body: '' });
  });
  await context.route('https://www.instagram.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: fixture('instagram-feed.html') }),
  );
}

const b = await launch({ pictures: answerPicture });
const { context } = b;
await routes(context);
// The sections up to "Picture check" are about words only.
await b.setSettings({ vision: false });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frames = (page, n = 3) =>
  page.evaluate(
    (count) =>
      new Promise((res) => {
        const step = () => (count-- > 0 ? requestAnimationFrame(step) : res());
        step();
      }),
    n,
  );
const leaks = (page) => page.evaluate(() => window.__leaks.slice(0, 5));
const videoState = (page, sel) =>
  page.evaluate((s) => {
    const v = document.querySelector(s + ' video');
    return { paused: v.paused, muted: v.muted };
  }, sel);
const centre = async (page, sel) => {
  const box = await page.locator(sel).boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

// ---------------------------------------------------------------- YouTube feed
console.log('\nYouTube feed');
{
  const page = await context.newPage();
  await page.addInitScript(LEAK_MONITOR);
  await page.goto('https://www.youtube.com/');
  await sleep(1200);

  await check('clean card is shown', async () => {
    const s = await look(page, '#clean');
    expect(s.state === 'ok' && s.mediaShown, JSON.stringify(s));
  });
  for (const id of ['spoiler', 'disguised', 'labelonly', 'late', 'filled']) {
    await check(`card #${id} is covered`, async () => {
      const s = await look(page, '#' + id);
      expect(s.state === 'blocked' && s.mediaShown === false, JSON.stringify(s));
    });
  }
  await check('nothing marked as a spoiler was visible in any frame', async () => {
    const l = await leaks(page);
    expect(l.length === 0, 'visible: ' + l.join(', '));
  });
  await check('small avatar pictures are let through', async () => {
    const ok = await page.evaluate(() => document.querySelector('#clean .avatar').getAttribute('data-dsb-m') === 'ok');
    expect(ok, 'avatar not approved');
  });
  await check('loose text outside any card is covered', async () => {
    const s = await look(page, '#chip-spoiler');
    const c = await look(page, '#chip-clean');
    expect(s.state === 'text' && s.textHidden && c.state === null, JSON.stringify([s, c]));
  });
  await check('spoiler comment is covered, clean comment is not', async () => {
    const s = await look(page, '#c-spoiler');
    const c = await look(page, '#c-clean');
    expect(s.state === 'blocked' && s.kind === 'comment' && c.state === 'ok', JSON.stringify([s, c]));
  });
  await check('the tab title is replaced', async () => {
    const t = await page.title();
    expect(t === 'YouTube', 'title is "' + t + '"');
  });
  await check('video in a covered card is paused and muted, and stays that way', async () => {
    await page.evaluate(() => document.querySelector('#withvideo video').play().catch(() => {}));
    await sleep(300);
    const v = await videoState(page, '#withvideo');
    expect(v.paused && v.muted, JSON.stringify(v));
  });
  await check('video in a clean card keeps playing', async () => {
    const v = await videoState(page, '#cleanvideo');
    const s = await look(page, '#cleanvideo');
    expect(!v.paused && s.mediaShown, JSON.stringify([v, s]));
  });

  await check('a reused card is re-judged before it is painted', async () => {
    await page.evaluate(() => {
      const card = document.getElementById('recycle');
      card.setAttribute('data-spoiler', '');
      for (const a of card.querySelectorAll('a')) a.setAttribute('href', '/watch?v=spoilAAAAA7');
      card.querySelector('img').setAttribute('src', 'https://i.ytimg.com/vi/spoilAAAAA7/mqdefault.jpg');
      card.querySelector('.t').textContent = 'Avengers Doomsday post credit scene';
    });
    await frames(page);
    const s = await look(page, '#recycle');
    const l = await leaks(page);
    expect(s.state === 'blocked' && s.mediaShown === false && l.length === 0, JSON.stringify([s, l]));
  });
  await check('and uncovered again when it is reused for something clean', async () => {
    await page.evaluate(() => {
      const card = document.getElementById('recycle');
      card.removeAttribute('data-spoiler');
      for (const a of card.querySelectorAll('a')) a.setAttribute('href', '/watch?v=cleanAAAAA9');
      card.querySelector('img').setAttribute('src', 'https://i.ytimg.com/vi/cleanAAAAA9/mqdefault.jpg');
      card.querySelector('.t').textContent = 'Ten minute desk stretch routine';
    });
    await sleep(300);
    const s = await look(page, '#recycle');
    expect(s.state === 'ok' && s.mediaShown, JSON.stringify(s));
  });

  await check('clicking a covered card does nothing', async () => {
    const p = await centre(page, '#spoiler');
    await page.mouse.click(p.x, p.y);
    await sleep(300);
    const s = await look(page, '#spoiler');
    expect(page.url() === 'https://www.youtube.com/' && s.state === 'blocked', page.url() + ' ' + JSON.stringify(s));
  });
  await check('pressing and holding for 1.5s reveals it', async () => {
    const p = await centre(page, '#spoiler');
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await sleep(700);
    const mid = await look(page, '#spoiler');
    await sleep(1100);
    await page.mouse.up();
    const s = await look(page, '#spoiler');
    expect(mid.state === 'blocked' && s.state === 'revealed' && s.mediaShown, JSON.stringify([mid, s]));
  });

  await check('a custom word is applied to open pages straight away', async () => {
    await b.setSettings({ customTerms: ['sourdough'] });
    await sleep(400);
    const s = await look(page, '#clean');
    await b.setSettings({ customTerms: [] });
    await sleep(400);
    const back = await look(page, '#clean');
    expect(s.state === 'blocked' && back.state === 'ok' && back.mediaShown, JSON.stringify([s, back]));
  });
  await check('"this film only" mode still joins a title split across elements', async () => {
    await b.setSettings({ mode: 'focused' });
    await sleep(400);
    const split = await look(page, '#chip-split');
    const card = await look(page, '#disguised');
    await b.setSettings({ mode: 'strict' });
    await sleep(400);
    expect(split.state === 'text' && card.state !== null, JSON.stringify([split, card]));
  });
  await check('turning the shield off shows everything; on hides it again', async () => {
    await b.setSettings({ enabled: false });
    await sleep(400);
    const off = await look(page, '#disguised');
    await b.setSettings({ enabled: true });
    await sleep(500);
    const on = await look(page, '#disguised');
    expect(off.state === null && off.mediaShown && on.state === 'blocked' && !on.mediaShown, JSON.stringify([off, on]));
  });
  await page.close();
}

// ------------------------------------------------------------ YouTube watch page
console.log('\nYouTube watch page');
{
  const page = await context.newPage();
  await page.goto('https://www.youtube.com/watch?v=cleanAAAAA1');
  await sleep(900);
  await check('a clean video plays and is visible', async () => {
    const s = await look(page, '#movie_player');
    const v = await videoState(page, '#movie_player');
    expect(s.state === 'ok' && s.mediaShown && !v.paused, JSON.stringify([s, v]));
  });
  await check('moving to a spoiler video covers the player before any frame shows', async () => {
    await page.evaluate(() => window.navigateTo('spoilAAAAA9'));
    await sleep(1200);
    const s = await look(page, '#movie_player');
    const v = await videoState(page, '#movie_player');
    const meta = await look(page, 'ytd-watch-metadata');
    const l = await leaks(page);
    expect(
      s.state === 'blocked' && s.kind === 'player' && v.paused && v.muted && meta.state === 'blocked' && l.length === 0,
      JSON.stringify([s, v, meta, l]),
    );
  });
  await check('moving on to a clean video uncovers the player and restores sound', async () => {
    await page.evaluate(() => window.navigateTo('cleanAAAAA7'));
    await sleep(1200);
    const s = await look(page, '#movie_player');
    const v = await videoState(page, '#movie_player');
    expect(s.state === 'ok' && s.mediaShown && !v.muted, JSON.stringify([s, v]));
  });
  await check('opening a spoiler video directly never shows it', async () => {
    await page.goto('https://www.youtube.com/watch?v=spoilAAAAA9');
    await sleep(900);
    const s = await look(page, '#movie_player');
    const l = await leaks(page);
    expect(s.state === 'blocked' && l.length === 0, JSON.stringify([s, l]));
  });
  await page.close();
}

// --------------------------------------------------------------- YouTube Shorts
console.log('\nYouTube Shorts');
{
  const page = await context.newPage();
  await page.goto('https://www.youtube.com/shorts/cleanSSSSS1');
  await sleep(1200);
  const slot = (n) => look(page, '[id="' + n + '"]');
  const thumbShown = (n) =>
    page.evaluate((i) => getComputedStyle(document.getElementById(String(i)).querySelector('.thumb')).opacity !== '0', n);
  await check('the current clean Short plays', async () => {
    const s = await slot(0);
    const v = await videoState(page, '#shorts-player');
    expect(s.state === 'ok' && s.mediaShown && !v.paused, JSON.stringify([s, v]));
  });
  await check('an upcoming Short is judged by its looked-up title before you reach it', async () => {
    const s = await slot(1);
    const clean = await slot(2);
    expect(s.state === 'blocked' && s.kind === 'player' && clean.state === 'ok' && (await thumbShown(2)), JSON.stringify([s, clean]));
  });
  await check('scrolling onto it never shows a frame, and the player is silenced', async () => {
    await page.evaluate(() => window.next());
    await sleep(900);
    const s = await slot(1);
    const v = await videoState(page, '#shorts-player');
    const l = await leaks(page);
    expect(s.state === 'blocked' && v.paused && v.muted && l.length === 0, JSON.stringify([s, v, l]));
  });
  await check('scrolling past it to a clean Short brings picture and sound back', async () => {
    await page.evaluate(() => window.next());
    await sleep(900);
    const s = await slot(2);
    const v = await videoState(page, '#shorts-player');
    const l = await leaks(page);
    expect(s.state === 'ok' && s.mediaShown && !v.muted && l.length === 0, JSON.stringify([s, v, l]));
  });
  await page.close();
}

// ------------------------------------------------------------------- Instagram
console.log('\nInstagram');
{
  const page = await context.newPage();
  await page.addInitScript(LEAK_MONITOR);
  await page.goto('https://www.instagram.com/');
  await sleep(1000);
  await check('clean post is shown', async () => {
    const s = await look(page, '#ig-clean');
    expect(s.state === 'ok' && s.mediaShown, JSON.stringify(s));
  });
  await check('post with a spoiler hashtag in the caption is covered', async () => {
    const s = await look(page, '#ig-caption');
    expect(s.state === 'blocked' && !s.mediaShown, JSON.stringify(s));
  });
  await check('post whose only clue is the automatic image description is covered', async () => {
    const s = await look(page, '#ig-alt');
    expect(s.state === 'blocked' && !s.mediaShown, JSON.stringify(s));
  });
  await check('grid tiles are judged one by one', async () => {
    const s = await look(page, '#tile-spoiler');
    const c = await look(page, '#tile-clean');
    const c2 = await look(page, '#tile-clean2');
    expect(s.state === 'blocked' && c.state === 'ok' && c.mediaShown && c2.mediaShown, JSON.stringify([s, c, c2]));
  });
  await check('a reel with no recognised markup is covered through its caption', async () => {
    // Pictures are only judged as they come near the screen.
    await page.evaluate(() => document.getElementById('reels').scrollIntoView());
    await sleep(1200);
    const s = await look(page, '#reel-spoiler');
    const v = await videoState(page, '#reel-spoiler');
    expect(s.state === 'blocked' && v.paused && v.muted, JSON.stringify([s, v]));
  });
  await check('a clean reel plays', async () => {
    const s = await look(page, '#reel-clean');
    const v = await videoState(page, '#reel-clean');
    expect(s.mediaShown && !v.paused, JSON.stringify([s, v]));
  });
  await check('spoiler comment text is covered', async () => {
    const s = await look(page, '#igc-spoiler');
    const c = await look(page, '#igc-clean');
    expect(s.state === 'text' && c.state === null, JSON.stringify([s, c]));
  });
  await check('nothing marked as a spoiler was visible in any frame', async () => {
    const l = await leaks(page);
    expect(l.length === 0, 'visible: ' + l.join(', '));
  });
  await check('dark page gets the dark cover', async () => {
    const theme = await page.evaluate(() => document.documentElement.getAttribute('data-dsb-theme'));
    expect(theme === 'dark', 'theme is ' + theme);
  });
  await page.close();
}

// ------------------------------------------------------------- Picture check
console.log('\nPicture check');
if (!pics) {
  console.log('  skipped: needs `npm run setup` and `npm run calibrate` (which provide the model and test pictures)');
} else {
  await b.setSettings({ vision: true });
  const page = await context.newPage();
  await page.goto('https://www.youtube.com/pictures');
  await sleep(4000);
  await check('harmless words, franchise picture: covered', async () => {
    const s = await look(page, '#pic-high');
    expect(s.state === 'blocked' && s.mediaShown === false, JSON.stringify(s));
  });
  await check('harmless words, everyday picture: shown', async () => {
    const s = await look(page, '#pic-low');
    expect(s.state === 'ok' && s.mediaShown, JSON.stringify(s));
  });
  await check('a harmless thumbnail does not save a video whose own stills give it away', async () => {
    const s = await look(page, '#pic-frames');
    expect(s.state === 'blocked' && s.mediaShown === false, JSON.stringify(s));
  });
  await check('a picture that cannot be downloaded stays hidden', async () => {
    const s = await look(page, '#pic-fail');
    expect(s.state === 'unk' && s.mediaShown === false, JSON.stringify(s));
  });
  await check('a picture that failed once is checked again, then shown', async () => {
    const before = await look(page, '#pic-flaky');
    await sleep(5000);
    const after = await look(page, '#pic-flaky');
    expect(before.mediaShown === false && after.state === 'ok' && after.mediaShown, JSON.stringify([before, after]));
  });
  await check('no hidden picture was on screen in any frame', async () => {
    const l = await leaks(page);
    expect(l.length === 0, JSON.stringify(l));
  });
  await check('the browser gives pictures the same scores as the calibration', async () => {
    const hi = await b.ask({ t: 'vision', key: 'test:hi', urls: ['https://i.ytimg.com/vi/visHIGHAAA1/mqdefault.jpg'] });
    const lo = await b.ask({ t: 'vision', key: 'test:lo', urls: ['https://i.ytimg.com/vi/visLOWAAAA1/mqdefault.jpg'] });
    const near = (a, want) => typeof a === 'number' && Math.abs(a - want) <= Math.max(0.08, want * 0.35);
    expect(near(hi.score, pics.hi.score) && near(lo.score, pics.lo.score), `browser ${JSON.stringify([hi, lo])} vs setup ${pics.hi.score.toFixed(3)}, ${pics.lo.score.toFixed(3)}`);
  });
  await check('press and hold shows a picture-hidden card', async () => {
    const p = await centre(page, '#pic-high');
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await sleep(1800);
    await page.mouse.up();
    await frames(page);
    const s = await look(page, '#pic-high');
    expect(s.state !== 'blocked' && s.mediaShown, JSON.stringify(s));
  });
  await check('a playing video that cuts to franchise footage is covered and silenced', async () => {
    const watch = await context.newPage();
    await watch.goto('https://www.youtube.com/watch?v=visLOWAAAA1&pic=' + encodeURIComponent('https://i.ytimg.com/vi/visLOWAAAA1/mqdefault.jpg'));
    await sleep(3500);
    const before = await look(watch, '#movie_player');
    const playing = await videoState(watch, '#movie_player');
    await watch.evaluate(() => window.showPicture('https://i.ytimg.com/vi/visHIGHAAA1/mqdefault.jpg'));
    let took = null;
    for (let i = 0; i < 40 && took == null; i++) {
      await sleep(100);
      took = await watch.evaluate(() =>
        document.querySelector('#movie_player').getAttribute('data-dsb-s') === 'blocked' ? Math.round(performance.now() - window.__shownAt) : null,
      );
    }
    const after = await look(watch, '#movie_player');
    const v = await videoState(watch, '#movie_player');
    await watch.close();
    expect(
      before.state === 'ok' && before.mediaShown && !playing.paused && after.state === 'blocked' && v.paused && v.muted,
      JSON.stringify([before, playing, after, v]),
    );
    console.log(`        (covered ${took}ms after the cut)`);
  });
  await check('"this film only" lets one unreadable picture through on its words', async () => {
    await b.setSettings({ mode: 'focused' });
    await sleep(1500);
    const s = await look(page, '#pic-fail');
    await b.setSettings({ mode: 'strict' });
    expect(s.state === 'ok' && s.mediaShown, JSON.stringify(s));
  });
  await check('switching the picture check off shows what only it was hiding', async () => {
    await b.setSettings({ vision: false });
    await sleep(800);
    const s = await look(page, '#pic-frames');
    expect(s.state === 'ok' && s.mediaShown, JSON.stringify(s));
  });
  await check('the model ran on a real device', async () => {
    const h = await b.ask({ t: 'health' });
    expect(h.model && h.model.state === 'ready' && h.model.scored > 0, JSON.stringify(h.model));
    console.log(`        (${h.model.device}, ${(h.model.ms / h.model.scored).toFixed(0)}ms per picture)`);
  });
  await page.close();
}

const failedSoFar = summary;
await b.close();

// ------------------------------------------------- When the model cannot start
if (pics) {
  console.log('\nWhen the image model cannot start');
  const dir = brokenModelCopy();
  const broken = await launch({ extension: dir, pictures: answerPicture });
  await routes(broken.context);
  const page = await broken.context.newPage();
  await page.goto('https://www.youtube.com/pictures');
  await sleep(3500);
  await check('every picture stays hidden', async () => {
    const all = await Promise.all(['#pic-high', '#pic-low', '#pic-frames', '#pic-flaky'].map((s) => look(page, s)));
    expect(all.every((s) => s.state === 'unk' && s.mediaShown === false), JSON.stringify(all));
  });
  await check('"this film only" does not open them either', async () => {
    await broken.setSettings({ mode: 'focused' });
    await sleep(2500);
    const s = await look(page, '#pic-low');
    expect(s.mediaShown === false, JSON.stringify(s));
  });
  await check('the popup can tell what is wrong', async () => {
    const h = await broken.ask({ t: 'health' });
    expect(h.model && h.model.state === 'error' && !!h.model.error, JSON.stringify(h.model));
  });
  await broken.close();
  rmSync(dir, { recursive: true, force: true });
}

const failed = failedSoFar();
process.exit(failed ? 1 : 0);
