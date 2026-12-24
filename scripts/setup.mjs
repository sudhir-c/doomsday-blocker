#!/usr/bin/env node
// One-time install of the picture check:
//   1. copies the model runtime into vendor/
//   2. puts the image model into models/ (a download the first time)
//   3. turns the picture descriptions into number vectors
//   4. makes a small self-test picture the extension uses to prove the model
//      works in your browser before trusting it
// Nothing is downloaded while you browse; everything the extension needs is
// inside this folder afterwards.
//
//   npm run setup
import { mkdirSync, existsSync, copyFileSync, readFileSync, writeFileSync, statSync, createWriteStream, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { RawImage } from '@huggingface/transformers';
import { ROOT, loadPrompts, embedTexts, loadVision, embedImages, inputSize, visionFile, packPrompts } from './vision-lib.mjs';

const config = JSON.parse(readFileSync(path.join(ROOT, 'scripts/vision.config.json'), 'utf8'));
const mb = (n) => (n / 1048576).toFixed(0) + ' MB';

function copy(from, to) {
  mkdirSync(path.dirname(to), { recursive: true });
  copyFileSync(from, to);
}

// ---- 1. runtime ------------------------------------------------------------------

function installRuntime() {
  const tf = path.join(ROOT, 'node_modules/@huggingface/transformers');
  if (!existsSync(tf)) throw new Error('run `npm install` first');
  const ort = [path.join(tf, 'node_modules/onnxruntime-web/dist'), path.join(ROOT, 'node_modules/onnxruntime-web/dist')].find(existsSync);
  if (!ort) throw new Error('onnxruntime-web is missing; run `npm install`');
  const dest = path.join(ROOT, 'vendor/transformers');
  copy(path.join(tf, 'dist/transformers.min.js'), path.join(dest, 'transformers.min.js'));
  let bytes = statSync(path.join(dest, 'transformers.min.js')).size;
  for (const f of ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) {
    copy(path.join(ort, f), path.join(dest, f));
    bytes += statSync(path.join(dest, f)).size;
  }
  console.log(`runtime copied to vendor/transformers (${mb(bytes)})`);
}

// ---- 2. model --------------------------------------------------------------------

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed (${res.status}) for ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  let got = 0;
  let shown = -1;
  const meter = new TransformStream({
    transform(chunk, ctl) {
      got += chunk.length;
      const tenth = total ? Math.floor((10 * got) / total) : -1;
      if (tenth !== shown) {
        shown = tenth;
        process.stdout.write(total ? ` ${tenth * 10}%` : '.');
      }
      ctl.enqueue(chunk);
    },
  });
  const tmp = dest + '.part';
  await pipeline(Readable.fromWeb(res.body.pipeThrough(meter)), createWriteStream(tmp));
  renameSync(tmp, dest);
  process.stdout.write('\n');
}

async function installModel() {
  const files = ['config.json', 'preprocessor_config.json', visionFile(config.dtype)];
  let bytes = 0;
  for (const f of files) {
    const dest = path.join(ROOT, 'models', config.model, f);
    if (!existsSync(dest)) {
      mkdirSync(path.dirname(dest), { recursive: true });
      const cached = path.join(ROOT, '.cache/hf', config.model, f);
      if (existsSync(cached)) copyFileSync(cached, dest);
      else {
        process.stdout.write(`downloading ${config.model}/${f}`);
        await download(`https://huggingface.co/${config.model}/resolve/main/${f}`, dest);
      }
    }
    bytes += statSync(dest).size;
  }
  console.log(`image model in models/${config.model} (${mb(bytes)})`);
}

// ---- 3 + 4. descriptions and self-test --------------------------------------------

// A fixed, made-up picture: coloured blocks and stripes at exactly the size
// the model reads, so no resizing is involved and every browser must produce
// the same numbers for it.
function selfTestPicture(size) {
  const data = new Uint8ClampedArray(size * size * 3);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const blocks = Array.from({ length: 14 }, () => ({
    x: Math.floor(rnd() * size),
    y: Math.floor(rnd() * size),
    w: 10 + Math.floor(rnd() * size * 0.5),
    h: 10 + Math.floor(rnd() * size * 0.5),
    c: [Math.floor(rnd() * 256), Math.floor(rnd() * 256), Math.floor(rnd() * 256)],
  }));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let c = [Math.floor((255 * x) / size), Math.floor((255 * y) / size), (x + y) % 32 < 16 ? 200 : 60];
      for (const b of blocks) if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) c = b.c;
      data.set(c, (y * size + x) * 3);
    }
  }
  return new RawImage(data, size, size, 3);
}

async function buildVectors() {
  const prompts = loadPrompts();
  if (prompts.seeded) console.log('note: no encoded term list found, using the built-in picture descriptions');
  const others = prompts.neg.concat(config.useNear ? prompts.near : []);
  const vecs = await embedTexts(config.model, prompts.pos.concat(others));
  const packed = packPrompts(config.model, 100, vecs.slice(0, prompts.pos.length), vecs.slice(prompts.pos.length));

  const vision = await loadVision(config.model, config.dtype);
  const size = inputSize(vision.processor);
  const picture = path.join(ROOT, 'models/selftest.png');
  await selfTestPicture(size).save(picture);
  const [ref] = await embedImages(vision, [picture]);
  await vision.model.dispose();
  if (!ref) throw new Error('could not read back the self-test picture');
  packed.selftest = Buffer.from(ref.buffer).toString('base64');

  writeFileSync(path.join(ROOT, 'models/prompts.json'), JSON.stringify(packed));
  console.log(`picture descriptions turned into ${packed.total} vectors (${packed.pos} to hide, ${packed.total - packed.pos} others)`);
  return size;
}

// ---- go ----------------------------------------------------------------------------

try {
  installRuntime();
  await installModel();
  const size = await buildVectors();
  // Written last: the extension treats this file as "the picture check is installed".
  const info = { model: config.model, dtype: config.dtype, fit: config.fit, size, t0: config.t0, built: new Date().toISOString() };
  writeFileSync(path.join(ROOT, 'models/vision.json'), JSON.stringify(info, null, 2) + '\n');
  console.log(`\npicture check installed: ${config.model} (${config.dtype}, ${config.fit}), base threshold ${config.t0}`);
  console.log('Reload the extension in chrome://extensions to start using it.');
} catch (e) {
  rmSync(path.join(ROOT, 'models/vision.json'), { force: true });
  console.error('\nsetup failed: ' + (e && e.message ? e.message : e));
  console.error('The extension still works without the picture check (text only).');
  process.exit(1);
}
