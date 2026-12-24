// How often does the live frame watch cover an unrelated video by mistake?
// Plays real, unrelated YouTube videos in a headless browser and counts. Prints COUNTS ONLY: no titles, nothing on screen. The video
// ids come from the calibration cache's "everyday" set (`npm run calibrate`).
//
//   node test/live-watch.mjs [how many videos] [seconds each]
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { launch, ROOT } from './harness.mjs';

const HOW_MANY = Number(process.argv[2]) || 10;
const SECONDS = Number(process.argv[3]) || 45;
const ids = path.join(ROOT, '.cache/calib/videos.json');
if (!existsSync(ids)) {
  console.log('needs `npm run calibrate` first (it collects the video ids)');
  process.exit(0);
}
const everyday = JSON.parse(readFileSync(ids, 'utf8')).filter((v) => v.set === 'neutral');
// a fixed spread across the list, so runs are comparable
const picks = Array.from({ length: HOW_MANY }, (_, i) => everyday[Math.floor(((i + 0.5) * everyday.length) / HOW_MANY)].id);

const b = await launch();
await b.setSettings({ debug: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sample() {
  const player = document.querySelector('#movie_player');
  const v = player && player.querySelector('video');
  return {
    state: player ? player.getAttribute('data-dsb-s') : null,
    why: player ? player.getAttribute('data-dsb-y') : null,
    ad: !!(player && player.classList.contains('ad-showing')),
    shown: !!v && v.getAttribute('data-dsb-m') === 'ok',
    time: v ? v.currentTime : 0,
    paused: v ? v.paused : true,
    ready: v ? v.readyState : -1,
    hidden: document.visibilityState,
    unstarted: !!(player && player.classList.contains('unstarted-mode')),
    buffering: !!(player && player.classList.contains('buffering-mode')),
  };
}

const total = { played: 0, trips: 0, tripsInAds: 0, hiddenAtStart: 0, neverPlayed: 0 };
let n = 0;
for (const id of picks) {
  n++;
  const page = await b.context.newPage();
  const row = { start: null, played: 0, trip: null, ad: false };
  try {
    await page.goto('https://www.youtube.com/watch?v=' + id, { waitUntil: 'domcontentloaded', timeout: 45000 });
    // wait for the player to be judged and to start
    let s = null;
    for (let i = 0; i < 24; i++) {
      await sleep(500);
      s = await page.evaluate(sample);
      if (s.state === 'blocked' || s.state === 'unk' || (s.shown && s.time > 0.2)) break;
    }
    row.start = s.state === 'blocked' ? 'hidden(' + (s.why === 'V' ? 'picture' : 'words') + ')' : s.state === 'unk' ? 'unchecked' : s.shown && s.time > 0.2 ? 'playing' : 'did not start';
    if (row.start === 'playing') {
      // Footage watched = the sum of forward steps of the clock, which
      // survives the clock restarting when an advert begins or ends.
      let last = s.time;
      for (let sec = 0; sec < SECONDS; sec++) {
        await sleep(1000);
        s = await page.evaluate(sample);
        if (s.ad) row.ad = true;
        if (s.state === 'blocked' || s.state === 'unk') {
          row.trip = { after: Math.round(row.played), inAd: s.ad, why: s.state === 'unk' ? '?' : s.why };
          break;
        }
        if (s.time > last && s.time - last < 3) row.played += s.time - last;
        last = s.time;
      }
      if (process.env.DSB_VERBOSE || (row.played < SECONDS / 3 && !row.trip)) console.log('   end state: ' + JSON.stringify(s));
    }
  } catch (e) {
    row.start = 'error';
  }
  await page.close();
  total.played += row.played;
  if (row.start !== 'playing') {
    if (row.start && row.start.startsWith('hidden')) total.hiddenAtStart++;
    else total.neverPlayed++;
  }
  if (row.trip) {
    if (row.trip.inAd) total.tripsInAds++;
    else total.trips++;
  }
  console.log(
    `video ${String(n).padStart(2)}: ${row.start}` +
      (row.start === 'playing' ? `, watched ${Math.round(row.played)}s of footage` : '') +
      (row.ad ? ', an advert played' : '') +
      (row.trip ? `, COVERED after ${row.trip.after}s${row.trip.inAd ? ' (during an advert)' : ''}${row.trip.why === '?' ? ' (could not check)' : ''}` : ''),
  );
}

const minutes = total.played / 60;
console.log(
  `\n${picks.length} videos: ${minutes.toFixed(1)} minutes of footage watched, ${total.trips} covered by mistake while playing` +
    (minutes ? ` (${(total.trips / minutes).toFixed(2)} per minute)` : '') +
    `, ${total.tripsInAds} covered during adverts, ${total.hiddenAtStart} hidden before playing, ${total.neverPlayed} did not start`,
);
const health = await b.ask({ t: 'health' });
if (health && health.model && health.model.scored) console.log(`picture model: ${health.model.device}, ${health.model.scored} pictures scored, ${(health.model.ms / health.model.scored).toFixed(0)}ms each`);
await b.close();
