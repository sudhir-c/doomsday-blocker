// Node-side helpers for the image model: embedding prompts and pictures.
// Used by setup.mjs and calibrate.mjs. Downloads are cached in .cache/hf.
import { env, AutoTokenizer, AutoImageProcessor, CLIPTextModelWithProjection, CLIPVisionModelWithProjection, RawImage } from '@huggingface/transformers';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import '../src/core/vision-score.js';
import { readTerms } from './terms.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DSB = globalThis.DSB;
env.cacheDir = path.join(ROOT, '.cache/hf');

// Used only if the encoded term file has no picture descriptions.
const SEED_PROMPTS = {
  pos: [
    'a still from a Marvel superhero movie',
    'a movie poster for an Avengers film',
    'a superhero in a costume',
    'the Marvel Studios logo',
    'a comic book cover with superheroes',
  ],
  neg: [
    'a photo of food',
    'a person talking to the camera',
    'a landscape photo',
    'a screenshot of text',
    'a sports game',
    'a video game screenshot',
    'a pet',
    'a car',
    'a music performance',
    'a selfie',
  ],
  near: [],
};

export function loadPrompts() {
  const data = readTerms();
  const v = data && data.vision;
  if (v && v.pos && v.pos.length && v.neg && v.neg.length) return { pos: v.pos, neg: v.neg, near: v.near || [], seeded: false };
  return { ...SEED_PROMPTS, seeded: true };
}

function rows(tensor) {
  const [n, dim] = tensor.dims;
  const out = [];
  for (let i = 0; i < n; i++) out.push(DSB.normalizeVector(tensor.data.subarray(i * dim, (i + 1) * dim)));
  return out;
}

// -> array of unit-length Float32Array, one per text
export async function embedTexts(modelId, texts) {
  const tokenizer = await AutoTokenizer.from_pretrained(modelId);
  const model = await CLIPTextModelWithProjection.from_pretrained(modelId, { dtype: 'fp32' });
  const out = [];
  for (let i = 0; i < texts.length; i += 16) {
    const inputs = tokenizer(texts.slice(i, i + 16), { padding: 'max_length', truncation: true });
    const { text_embeds } = await model(inputs);
    out.push(...rows(text_embeds));
  }
  await model.dispose();
  return out;
}

export async function loadVision(modelId, dtype) {
  const processor = await AutoImageProcessor.from_pretrained(modelId);
  const model = await CLIPVisionModelWithProjection.from_pretrained(modelId, { dtype: dtype || 'fp32' });
  return { processor, model };
}

// The square the model looks at, in pixels.
export function inputSize(processor) {
  const c = processor.crop_size;
  return Number.isInteger(c) ? c : c.width;
}

// File name of the picture half of a model for a given number format.
export function visionFile(dtype) {
  return 'onnx/vision_model' + ({ fp32: '', fp16: '_fp16', q8: '_quantized' }[dtype] ?? '') + '.onnx';
}

// How a wide or tall picture is fitted into the model's square:
//   crop   - keep the middle, lose the edges (what the model was trained with)
//   squash - keep everything, distorted
export async function fitImage(image, processor, fit) {
  if (fit !== 'squash') return image;
  const s = inputSize(processor);
  return image.resize(s, s);
}

// -> array of unit-length Float32Array (or null where a file could not be read)
export async function embedImages(vision, files, onProgress, fit) {
  const out = new Array(files.length).fill(null);
  const BATCH = 16;
  for (let i = 0; i < files.length; i += BATCH) {
    const idx = [];
    const images = [];
    for (let j = i; j < Math.min(i + BATCH, files.length); j++) {
      try {
        images.push(await fitImage(await RawImage.read(files[j]), vision.processor, fit));
        idx.push(j);
      } catch (e) {
        /* unreadable picture: leave null */
      }
    }
    if (images.length) {
      const inputs = await vision.processor(images);
      const { image_embeds } = await vision.model(inputs);
      const r = rows(image_embeds);
      idx.forEach((j, k) => (out[j] = r[k]));
    }
    if (onProgress) onProgress(Math.min(i + BATCH, files.length), files.length);
  }
  return out;
}

// Packs prompt embeddings the way the extension reads them.
export function packPrompts(modelId, scale, posVecs, otherVecs) {
  const dim = posVecs[0].length;
  const all = [...posVecs, ...otherVecs];
  const data = new Float32Array(all.length * dim);
  all.forEach((v, r) => data.set(v, r * dim));
  return {
    model: modelId,
    dim,
    scale,
    pos: posVecs.length,
    total: all.length,
    vectors: Buffer.from(data.buffer).toString('base64'),
  };
}

export function unpackPrompts(p) {
  return { dim: p.dim, pos: p.pos, total: p.total, scale: p.scale, data: DSB.decodeVectors(p.vectors) };
}
