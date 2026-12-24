// Headless run against the real YouTube. Prints COUNTS ONLY: no titles, no
// thumbnails, nothing that could spoil anything. Nothing is shown on screen.
//
//   node test/live-youtube.mjs
import { launch } from './harness.mjs';

const SPOILER_QUERIES = ['avengers doomsday', 'avengers doomsday trailer reaction', 'marvel mcu news'];
const NEUTRAL_QUERIES = [
  'sourdough bread recipe',
  'lofi hip hop radio',
  'premier league highlights',
  'python tutorial for beginners',
  'nba highlights',
  'minecraft survival lets play',
  'japan travel vlog',
  'phone camera review',
  'funny cat videos',
  'home workout no equipment',
  'how to tie a tie',
  'guitar lesson beginners',
];

const b = await launch();
await b.setSettings({ debug: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs in the page. Returns numbers and element tag names only.
function collect() {
  const WORDS = /doomsday|avengers|marvel|\bmcu\b/i;
  const out = { cards: {}, total: 0, blocked: 0, unk: 0, why: {}, okWithWords: 0, looseCovered: 0, media: { ok: 0, covered: 0, undecided: 0 }, adhoc: {}, perf: '' };
  for (const el of document.querySelectorAll('[data-dsb-s]')) {
    const s = el.getAttribute('data-dsb-s');
    if (s === 'text') {
      out.looseCovered++;
      continue;
    }
    const adhoc = el.hasAttribute('data-dsb-c');
    const tag = adhoc ? '(generic)' : el.id === 'movie_player' ? '#movie_player' : el.localName;
    const row = (out.cards[tag] = out.cards[tag] || {});
    row[s] = (row[s] || 0) + 1;
    out.total++;
    if (s === 'blocked') {
      out.blocked++;
      // which check hid it: a tier letter for words, V for its picture, F for a playing frame
      const y = el.getAttribute('data-dsb-y') || '?';
      const k = y === 'V' ? 'picture' : y === 'F' ? 'frame' : 'words';
      out.why[k] = (out.why[k] || 0) + 1;
    }
    if (s === 'unk') out.unk++;
    if (s === 'ok' && WORDS.test(el.textContent)) out.okWithWords++;
    if (adhoc) {
      let p = el;
      while (p && !p.localName.includes('-')) p = p.parentElement;
      const name = p ? p.localName : '(none)';
      out.adhoc[name] = (out.adhoc[name] || 0) + 1;
    }
  }
  for (const m of document.querySelectorAll('img,video')) {
    const r = m.getBoundingClientRect();
    if ((r.width < 100 && r.height < 100) || r.bottom < 0 || r.top > innerHeight || !r.width) continue;
    if (m.getAttribute('data-dsb-m') === 'ok') out.media.ok++;
    else if (m.closest('[data-dsb-s="blocked"],[data-dsb-s="unk"]')) out.media.covered++;
    else out.media.undecided++;
  }
  out.perf = document.documentElement.getAttribute('data-dsb-perf') || '';
  return out;
}

async function visit(url, scrolls = 2) {
  const page = await b.context.newPage();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await sleep(3500);
    for (let i = 0; i < scrolls; i++) {
      await page.mouse.wheel(0, 1600);
      await sleep(1500);
    }
    const r = await page.evaluate(collect);
    r.path = new URL(page.url()).pathname;
    return r;
  } finally {
    await page.close();
  }
}

function line(label, r) {
  const tags = Object.entries(r.cards)
    .map(([tag, row]) => `${tag} ${Object.entries(row).map(([k, v]) => k + ':' + v).join(' ')}`)
    .join(' | ');
  console.log(`\n${label}  [${r.path}]`);
  console.log(`  cards ${r.total}, covered ${r.blocked} ${JSON.stringify(r.why)}, could not check ${r.unk}, shown-but-contain-franchise-words ${r.okWithWords}, loose text covered ${r.looseCovered}`);
  console.log(`  pictures in view: shown ${r.media.ok}, under a cover ${r.media.covered}, undecided ${r.media.undecided}`);
  console.log(`  by element: ${tags || '(none)'}`);
  if (Object.keys(r.adhoc).length) console.log(`  generic fallback used inside: ${JSON.stringify(r.adhoc)}`);
  console.log(`  engine cost: ${r.perf}`);
}

const q = (s) => 'https://www.youtube.com/results?search_query=' + encodeURIComponent(s);

console.log('== searches that should be mostly covered ==');
for (const s of SPOILER_QUERIES) line('"' + s + '"', await visit(q(s)));

console.log('\n== unrelated searches: covered items here are false alarms ==');
let cards = 0;
let covered = 0;
let unchecked = 0;
const reasons = {};
for (const s of NEUTRAL_QUERIES) {
  const r = await visit(q(s));
  cards += r.total;
  covered += r.blocked;
  unchecked += r.unk;
  for (const [k, v] of Object.entries(r.why)) reasons[k] = (reasons[k] || 0) + v;
  line('"' + s + '"', r);
}
console.log(`\nfalse-alarm rate on unrelated searches: ${covered}/${cards} cards (${cards ? ((100 * covered) / cards).toFixed(1) : '0'}%) ${JSON.stringify(reasons)}; could not check: ${unchecked}`);

console.log('\n== a watch page and the Shorts player (unrelated videos) ==');
line('watch page', await visit('https://www.youtube.com/watch?v=jNQXAC9IVRw', 1));
line('shorts', await visit('https://www.youtube.com/shorts/', 0));
line('home', await visit('https://www.youtube.com/', 1));

const health = await b.ask({ t: 'health' });
if (health && health.model && health.model.scored) {
  console.log(`\npicture model: ${health.model.device}, ${health.model.scored} pictures scored, ${(health.model.ms / health.model.scored).toFixed(0)}ms each`);
} else {
  console.log('\npicture model: ' + JSON.stringify(health && (health.model || { installed: health.installed })));
}
await b.close();
