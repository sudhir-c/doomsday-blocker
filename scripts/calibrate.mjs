#!/usr/bin/env node
// Measures how well the picture check separates franchise pictures from
// everything else, and picks the default threshold.
//
// It collects video ids from YouTube searches, downloads their thumbnails and
// the three stills YouTube generates from inside each video, scores them, and
// prints NUMBERS ONLY: no titles, no pictures, no terms. Everything it
// downloads stays in .cache/calib and is never opened for viewing.
//
//   node scripts/calibrate.mjs                 use cached data if present
//   node scripts/calibrate.mjs --harvest       collect ids and pictures again
//   node scripts/calibrate.mjs --model <id> --dtype <fp32|fp16|q8> --fit <crop|squash>
//   node scripts/calibrate.mjs --write         save the choice in scripts/vision.config.json
//                                              (then run `npm run setup` to apply it)
import { mkdirSync, existsSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import '../src/core/defaults.js';
import '../src/core/normalize.js';
import '../src/core/text-classifier.js';
import { ROOT, DSB, loadPrompts, embedTexts, loadVision, embedImages } from './vision-lib.mjs';
import { readTerms } from './terms.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes('--' + name);
const opt = (name, def) => (args.includes('--' + name) ? args[args.indexOf('--' + name) + 1] : def);

const CALIB = path.join(ROOT, '.cache/calib');
const IMG = path.join(CALIB, 'img');
const IDS = path.join(CALIB, 'videos.json');
const FRAMES = ['mqdefault', 'mq1', 'mq2', 'mq3'];
const TARGET_FALSE_ALARMS = Number(opt('fp', '0.05'));
const TARGET_CATCH = 0.95;
const MAX_FALSE_ALARMS = 0.1;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const FRANCHISE_QUERIES = [
  'marvel studios official trailer',
  'avengers official trailer',
  'avengers doomsday trailer',
  'marvel official clip scene',
  'marvel studios teaser',
  'avengers movie scene 4k',
  'marvel movie clip',
  'mcu best scenes',
  'avengers doomsday reaction',
  'marvel trailer breakdown',
];
const NEUTRAL_QUERIES = [
  'sourdough bread recipe', 'easy dinner recipes', 'street food tour', 'japan travel vlog', 'new york city walk',
  'premier league highlights', 'nba highlights', 'tennis highlights', 'formula 1 highlights', 'home workout',
  'yoga for beginners', 'python tutorial', 'javascript course', 'phone review', 'laptop review', 'desk setup tour',
  'minecraft lets play', 'fortnite gameplay', 'chess game analysis', 'lofi music', 'live concert performance',
  'guitar lesson', 'piano cover', 'makeup tutorial', 'skincare routine', 'fashion haul', 'house tour', 'diy woodworking',
  'gardening tips', 'funny cat videos', 'dog training', 'wildlife documentary', 'car review', 'motorcycle ride',
  'news today', 'podcast interview', 'stand up comedy', 'study with me', 'math lecture', 'history documentary',
  'wedding film', 'cleaning motivation', 'camping vlog', 'fishing trip', 'drawing tutorial', 'cooking show full episode',
];
const NEAR_QUERIES = [
  'dc official trailer', 'star wars official trailer', 'anime official trailer', 'pixar official trailer',
  'action movie official trailer', 'horror movie official trailer', 'fantasy movie official trailer',
  'video game cinematic trailer', 'sci fi movie official trailer', 'animated movie official trailer',
  'netflix series official trailer', 'romantic comedy official trailer',
];

const curl = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (x) => (100 * x).toFixed(1).padStart(5) + '%';

// ---- 1. collect video ids ---------------------------------------------------------

// Searches go through curl with a cookie jar: after a handful of requests
// YouTube answers with a redirect that sets a cookie and expects it back,
// which Node's own fetch (no cookies) follows in circles until it gives up.
async function search(query) {
  const url = 'https://www.youtube.com/results?hl=en&gl=US&search_query=' + encodeURIComponent(query);
  const jar = path.join(CALIB, 'cookies.txt');
  const { stdout: html } = await curl(
    'curl',
    ['-s', '-L', '--max-redirs', '6', '--compressed', '--max-time', '30', '-A', UA, '-H', 'accept-language: en-US,en;q=0.9', '-b', jar, '-c', jar, url],
    { maxBuffer: 1 << 27 },
  );
  const m = /var ytInitialData\s*=\s*(\{.*?\});\s*<\/script>/s.exec(html);
  if (!m) return [];
  const text = (t) => (t ? t.simpleText || (t.runs || []).map((r) => r.text).join('') : '');
  const out = [];
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    const v = o.videoRenderer;
    if (v && v.videoId) out.push({ id: v.videoId, text: text(v.title) + ' \n ' + text(v.ownerText || v.longBylineText) });
    for (const k in o) walk(o[k]);
  })(JSON.parse(m[1]));
  return out;
}

async function harvest() {
  const data = readTerms();
  const classifier = DSB.createClassifier(data, []);
  const franchise = FRANCHISE_QUERIES.slice();
  if (data) {
    // A spread of the encoded terms, turned into searches without ever being printed.
    const pick = (list, n) => list.filter((_, i) => i % Math.max(1, Math.floor(list.length / n)) === 0).slice(0, n);
    for (const t of pick(data.A || [], 6)) franchise.push(t);
    for (const t of pick(data.B || [], 14)) franchise.push(t + ' scene');
    for (const t of pick(data.C || [], 20)) franchise.push(t + ' marvel');
  }
  const videos = new Map();
  const tally = {};
  const run = async (queries, set, keep) => {
    const t = (tally[set] = { searches: queries.length, empty: 0, results: 0, kept: 0 });
    for (const q of queries) {
      let found = [];
      // YouTube answers with an empty page when asked too quickly: slow down and retry.
      for (let attempt = 0; attempt < 4 && !found.length; attempt++) {
        if (attempt) await sleep(4000 * attempt);
        try {
          found = await search(q);
        } catch (e) {
          /* try again */
        }
      }
      if (!found.length) t.empty++;
      t.results += found.length;
      for (const v of found) {
        if (videos.has(v.id)) continue;
        const blocked = classifier.classify(v.text, 'strict').blocked;
        if (keep(blocked)) {
          videos.set(v.id, { id: v.id, set });
          t.kept++;
        }
      }
      process.stdout.write(found.length ? '.' : 'x');
      await sleep(1200);
    }
  };
  // Label by the words in the title: franchise searches keep only titles the
  // text check would hide; the other searches keep only titles it would not.
  await run(franchise, 'franchise', (blocked) => blocked);
  await run(NEUTRAL_QUERIES, 'neutral', (blocked) => !blocked);
  await run(NEAR_QUERIES, 'near', (blocked) => !blocked);
  console.log('');
  for (const [set, t] of Object.entries(tally)) console.log(`  ${set}: ${t.searches} searches (${t.empty} came back empty), ${t.results} results, ${t.kept} kept`);
  const list = Array.from(videos.values());
  writeFileSync(IDS, JSON.stringify(list));
  return list;
}

// ---- 2. download pictures -----------------------------------------------------------

async function download(videos) {
  const jobs = [];
  for (const v of videos) for (const f of FRAMES) jobs.push({ v, f, file: path.join(IMG, v.id + '.' + f + '.jpg') });
  const todo = jobs.filter((j) => !existsSync(j.file));
  let done = 0;
  const worker = async () => {
    while (todo.length) {
      const j = todo.pop();
      try {
        const r = await fetch('https://i.ytimg.com/vi/' + j.v.id + '/' + j.f + '.jpg', { signal: AbortSignal.timeout(20000) });
        const buf = r.ok ? Buffer.from(await r.arrayBuffer()) : Buffer.alloc(0);
        writeFileSync(j.file, buf); // an empty file marks "not available"
      } catch (e) {
        /* leave it for the next run */
      }
      if (++done % 200 === 0) process.stdout.write('.');
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  if (done) console.log('');
  return jobs.filter((j) => existsSync(j.file) && statSync(j.file).size > 1500);
}

// ---- 3. score -------------------------------------------------------------------------

function auc(pos, neg) {
  // Probability that a random franchise item scores above a random other item.
  const all = pos.map((s) => [s, 1]).concat(neg.map((s) => [s, 0])).sort((a, b) => a[0] - b[0]);
  let rank = 0;
  let sum = 0;
  for (let i = 0; i < all.length; i++) {
    rank = i + 1;
    if (all[i][1]) sum += rank;
  }
  return (sum - (pos.length * (pos.length + 1)) / 2) / (pos.length * neg.length);
}

const share = (scores, t) => scores.filter((s) => s >= t).length / Math.max(1, scores.length);

function thresholdFor(scores, target) {
  // Smallest threshold that keeps the share of `scores` at or above it within `target`.
  const sorted = scores.slice().sort((a, b) => b - a);
  const allowed = Math.floor(target * sorted.length);
  if (allowed >= sorted.length) return 0;
  return (sorted[allowed] + (allowed > 0 ? sorted[allowed - 1] : Math.min(1, sorted[allowed] * 1.2))) / 2;
}

async function main() {
  mkdirSync(IMG, { recursive: true });
  const config = JSON.parse(readFileSync(path.join(ROOT, 'scripts/vision.config.json'), 'utf8'));
  const modelId = opt('model', config.model);
  const dtype = opt('dtype', config.dtype);
  const fit = opt('fit', config.fit);

  let videos = !flag('harvest') && existsSync(IDS) ? JSON.parse(readFileSync(IDS, 'utf8')) : null;
  if (!videos) {
    console.log('collecting video ids from searches');
    videos = await harvest();
  }
  const count = (set) => videos.filter((v) => v.set === set).length;
  console.log(`videos: franchise ${count('franchise')}, neutral ${count('neutral')}, near-miss ${count('near')}`);

  const jobs = await download(videos);
  console.log(`pictures available: ${jobs.length}`);

  const tag = modelId.replace(/\W+/g, '_') + '__' + dtype + (fit === 'crop' ? '' : '__' + fit);
  const embFile = path.join(CALIB, 'emb__' + tag + '.json');
  let cache = existsSync(embFile) ? JSON.parse(readFileSync(embFile, 'utf8')) : {};
  const missing = jobs.filter((j) => !cache[path.basename(j.file)]);
  if (missing.length) {
    console.log(`embedding ${missing.length} pictures with ${modelId} (${dtype}, ${fit})`);
    const vision = await loadVision(modelId, dtype);
    const t0 = Date.now();
    const vecs = await embedImages(vision, missing.map((j) => j.file), (d, n) => d % 1600 === 0 && process.stdout.write(` ${d}/${n}`), fit);
    console.log(`\n${((Date.now() - t0) / missing.length).toFixed(0)}ms per picture on this machine's processor`);
    missing.forEach((j, i) => {
      if (vecs[i]) cache[path.basename(j.file)] = Buffer.from(vecs[i].buffer).toString('base64');
    });
    writeFileSync(embFile, JSON.stringify(cache));
  }

  const prompts = loadPrompts();
  if (prompts.seeded) console.log('note: using the built-in picture descriptions (no encoded term list yet)');
  const texts = [...prompts.pos, ...prompts.neg, ...prompts.near];
  const vecs = await embedTexts(modelId, texts);
  const scale = /siglip/i.test(modelId) ? 1 : 100;
  const variants = {
    'with near-miss descriptions': { nPos: prompts.pos.length, vecs },
    'without near-miss descriptions': { nPos: prompts.pos.length, vecs: vecs.slice(0, prompts.pos.length + prompts.neg.length) },
  };

  console.log(`\nmodel ${modelId} (${dtype}, ${fit}); descriptions: ${prompts.pos.length} to hide, ${prompts.neg.length} everyday, ${prompts.near.length} near-miss`);
  let best = null;
  for (const [name, v] of Object.entries(variants)) {
    const dim = v.vecs[0].length;
    const data = new Float32Array(v.vecs.length * dim);
    v.vecs.forEach((x, r) => data.set(x, r * dim));
    const P = { dim, pos: v.nPos, total: v.vecs.length, scale, data };
    const perVideo = new Map();
    for (const j of jobs) {
      const b64 = cache[path.basename(j.file)];
      if (!b64) continue;
      const s = DSB.visionScore(DSB.decodeVectors(b64), P);
      let e = perVideo.get(j.v.id);
      if (!e) perVideo.set(j.v.id, (e = { set: j.v.set, thumb: 0, max: 0 }));
      if (j.f === 'mqdefault') e.thumb = s;
      if (s > e.max) e.max = s;
    }
    const of = (set, key) => Array.from(perVideo.values()).filter((e) => e.set === set).map((e) => e[key]);
    const fr = of('franchise', 'max');
    const ne = of('neutral', 'max');
    const nr = of('near', 'max');
    // Aim: catch at least 95% of franchise videos by picture alone. If that
    // would hide more than 1 everyday video in 10, settle for the threshold
    // that keeps mistakes at the target instead.
    const tCatch = fr.slice().sort((a, b) => b - a)[Math.floor(TARGET_CATCH * fr.length) - 1];
    const tMistakes = thresholdFor(ne, TARGET_FALSE_ALARMS);
    const t = share(ne, tCatch) <= MAX_FALSE_ALARMS ? tCatch : tMistakes;
    console.log(`\n-- ${name}`);
    console.log(`   separation (1.0 = perfect): franchise vs everyday ${auc(fr, ne).toFixed(3)}, thumbnail alone ${auc(of('franchise', 'thumb'), of('neutral', 'thumb')).toFixed(3)}, franchise vs near-miss ${auc(fr, nr).toFixed(3)}`);
    console.log(`   catching ${pct(TARGET_CATCH).trim()} needs threshold ${tCatch.toFixed(4)} and hides ${pct(share(ne, tCatch)).trim()} of everyday videos; keeping mistakes at ${pct(TARGET_FALSE_ALARMS).trim()} needs ${tMistakes.toFixed(4)} and catches ${pct(share(fr, tMistakes)).trim()}`);
    console.log('   slider   threshold   franchise caught   everyday hidden by mistake   near-miss hidden');
    for (const pos of [0, 25, 50, 75, 100]) {
      const x = DSB.threshold(pos, t);
      console.log(`   ${String(pos).padStart(5)}${pos === 50 ? '*' : ' '}   ${x.toFixed(4)}        ${pct(share(fr, x))}              ${pct(share(ne, x))}                 ${pct(share(nr, x))}`);
    }
    const caught = share(fr, t);
    const mistakes = share(ne, t);
    // Between the two sets of descriptions, prefer fewer mistakes at the same catch rate.
    const better = !best || caught - mistakes > best.caught - best.mistakes;
    if (better) best = { name, t, caught, mistakes, near: share(nr, t), withNear: name.startsWith('with ') };
  }

  console.log(`\nchosen: "${best.name}", threshold ${best.t.toFixed(4)} -> catches ${pct(best.caught).trim()} of franchise videos by picture alone, hides ${pct(best.mistakes).trim()} of everyday videos by mistake, ${pct(best.near).trim()} of near-miss videos`);

  if (flag('write')) {
    const next = {
      model: modelId,
      dtype,
      fit,
      useNear: best.withNear,
      t0: Number(best.t.toFixed(4)),
      calibrated: {
        caught: Number(best.caught.toFixed(3)),
        mistakes: Number(best.mistakes.toFixed(3)),
        nearMiss: Number(best.near.toFixed(3)),
        videos: videos.length,
      },
    };
    writeFileSync(path.join(ROOT, 'scripts/vision.config.json'), JSON.stringify(next, null, 2) + '\n');
    console.log('saved to scripts/vision.config.json; run `npm run setup` to apply it');
  }
}

await main();
