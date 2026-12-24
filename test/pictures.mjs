// Real thumbnails for the picture tests, taken from the calibration cache
// (`npm run calibrate` fills it). They are chosen by score alone and only
// ever served to a headless browser: nobody looks at them.
import { existsSync, readFileSync, mkdtempSync, cpSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './harness.mjs';

const CALIB = path.join(ROOT, '.cache/calib');

// -> null when the picture check or the calibration cache is not installed,
//    else { info, threshold, hi: { body, score }, lo: { body, score } }
export async function pickPictures() {
  const infoFile = path.join(ROOT, 'models/vision.json');
  const ids = path.join(CALIB, 'videos.json');
  if (!existsSync(infoFile) || !existsSync(ids)) return null;
  const info = JSON.parse(readFileSync(infoFile, 'utf8'));
  const { DSB, loadVision, embedImages, unpackPrompts } = await import('../scripts/vision-lib.mjs');
  const prompts = unpackPrompts(JSON.parse(readFileSync(path.join(ROOT, 'models/prompts.json'), 'utf8')));
  const videos = JSON.parse(readFileSync(ids, 'utf8'));
  const files = (set, n) =>
    videos
      .filter((v) => v.set === set)
      .map((v) => path.join(CALIB, 'img', v.id + '.mqdefault.jpg'))
      .filter((f) => existsSync(f) && readFileSync(f).length > 1500)
      .slice(0, n);
  const franchise = files('franchise', 24);
  const neutral = files('neutral', 24);
  if (!franchise.length || !neutral.length) return null;
  const vision = await loadVision(info.model, info.dtype);
  const all = franchise.concat(neutral);
  const vecs = await embedImages(vision, all, null, info.fit);
  await vision.model.dispose();
  const scored = all.map((file, i) => ({ file, score: vecs[i] ? DSB.visionScore(vecs[i], prompts) : NaN }));
  const hi = scored.slice(0, franchise.length).filter((s) => s.score === s.score).sort((a, b) => b.score - a.score)[0];
  const lo = scored.slice(franchise.length).filter((s) => s.score === s.score).sort((a, b) => a.score - b.score)[0];
  const threshold = info.t0;
  // The "high" one must clear even the stricter bar used for playing video.
  if (!hi || !lo || hi.score < 0.995 || lo.score > threshold / 2) return null;
  return {
    info,
    threshold,
    hi: { body: readFileSync(hi.file), score: hi.score },
    lo: { body: readFileSync(lo.file), score: lo.score },
  };
}

// A copy of the extension whose image model cannot be found, to see what
// happens when the checker fails to start.
export function brokenModelCopy() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsb-broken-'));
  cpSync(path.join(ROOT, 'manifest.json'), path.join(dir, 'manifest.json'));
  for (const folder of ['src', 'icons', 'vendor']) cpSync(path.join(ROOT, folder), path.join(dir, folder), { recursive: true });
  mkdirSync(path.join(dir, 'models'));
  for (const f of ['prompts.json', 'selftest.png']) cpSync(path.join(ROOT, 'models', f), path.join(dir, 'models', f));
  const info = JSON.parse(readFileSync(path.join(ROOT, 'models/vision.json'), 'utf8'));
  info.model = 'Xenova/not-installed';
  writeFileSync(path.join(dir, 'models/vision.json'), JSON.stringify(info));
  return dir;
}
