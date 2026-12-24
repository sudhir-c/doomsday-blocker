// Unit tests for the text clean-up and the tier logic. They use made-up
// terms, so this file contains nothing about the real film.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/core/defaults.js';
import '../src/core/normalize.js';
import '../src/core/text-classifier.js';

const { DSB } = globalThis;

const DATA = {
  A: ['zorblax returns', 'ゾーブラックス'],
  B: ['zorbverse', 'zorb verse', 'quuxcorp', 'zorblax'],
  C: ['mira vantell', 'thraxonius', 'vantell'],
  Cx: ['flash', 'robin', 'the vantell house'],
  D: ['spoiler', 'ending explained', 'leak'],
  S: ['zorbversely'],
};
const c = DSB.createClassifier(DATA, ['sourdough']);
const strict = (t) => c.classify(t, 'strict');
const focused = (t) => c.classify(t, 'focused');

test('normalize: plain text becomes lower-case tokens', () => {
  assert.deepEqual(DSB.normalize('Hello, World! 2026').views[0], ['hello', 'world', '2026']);
});

test('normalize: spaced-out letters are joined, stray letters are not', () => {
  assert.deepEqual(DSB.normalize('z o r b l a x is a thing').views[0], ['zorblax', 'is', 'a', 'thing']);
  assert.deepEqual(DSB.normalize('plan a or b').views[0], ['plan', 'a', 'or', 'b']);
  assert.deepEqual(DSB.normalize('dial 1 2 3 4').views[0], ['dial', '1', '2', '3', '4']);
});

test('normalize: accents, fancy fonts and invisible characters are folded away', () => {
  assert.deepEqual(DSB.normalize('Zörb​lax').views[0], ['zorblax']);
  assert.deepEqual(DSB.normalize('𝒵𝑜𝓇𝒷𝓁𝒶𝓍').views[0], ['zorblax']);
  assert.deepEqual(DSB.normalize('ＺＯＲＢＬＡＸ').views[0], ['zorblax']);
});

test('tier A blocks alone in both modes', () => {
  assert.deepEqual(strict('Zorblax Returns - official teaser'), { blocked: true, why: 'A' });
  assert.deepEqual(focused('zorblax: returns'), { blocked: true, why: 'A' });
});

test('tier B and C block alone in strict mode only', () => {
  assert.equal(strict('welcome to the Zorbverse').why, 'B');
  assert.equal(strict('an interview with Mira Vantell').why, 'C');
  assert.equal(focused('welcome to the Zorbverse').blocked, false);
  assert.equal(focused('an interview with Mira Vantell').blocked, false);
});

test('focused mode needs a second signal', () => {
  assert.equal(focused('zorbverse spoiler').why, 'combo');
  assert.equal(focused('Mira Vantell joins Quuxcorp').why, 'combo');
  assert.equal(focused('spoiler: the ending explained').blocked, false);
});

test('ambiguous words never block alone, in either mode', () => {
  assert.equal(strict('camera flash settings for beginners').blocked, false);
  assert.equal(strict('robin spotted in my garden').blocked, false);
  assert.equal(strict('flash and robin together').why, 'combo');
  assert.equal(strict('flash spoiler').why, 'combo');
  assert.equal(focused('flash spoiler').blocked, false);
});

test('context words never block alone', () => {
  assert.equal(strict('spoiler alert: the ending explained, huge leak').blocked, false);
});

test('disguised spellings are caught', () => {
  for (const t of [
    'Z O R B L A X',
    'z.o.r.b.l.a.x',
    'z0rbl4x',
    'Z 0 R B L 4 X',
    'zorblaaaax',
    '#ZorblaxReturns',
    '#zorblaxreturnsspoilers',
    'zorblax-returns',
    'ZORBLAX​RETURNS',
    'zоrblax', // Cyrillic "о"
  ]) {
    assert.equal(strict(t).blocked, true, t);
  }
});

test('plurals and possessives match', () => {
  assert.equal(strict("Thraxonius's plan").blocked, true);
  assert.equal(strict('the zorbverses collide').blocked, true);
  assert.equal(strict('quuxcorps everywhere').blocked, true);
});

test('terms are found inside hashtags and usernames', () => {
  assert.equal(strict('follow @thraxoniusfanpage').blocked, true);
  assert.equal(strict('#teamquuxcorp').blocked, true);
});

test('a split-up term must still begin and end on word edges', () => {
  // split by spaces or punctuation: found
  assert.equal(strict('zorb verse news').blocked, true);
  assert.equal(strict('thraxo-nius and friends').blocked, true);
  assert.equal(strict('zor bla x re turns tonight').why, 'A');
  // spelled by accident across ordinary words: not found
  assert.equal(strict('a jazzorb versed in theory').blocked, false);
  assert.equal(strict('the zorb versed poet').blocked, false);
  assert.equal(strict('prizorb verse').blocked, false);
});

test('two spellings of one term are one signal', () => {
  // "zorb verse" and "zorbverse" are both on the list
  assert.equal(focused('zorb verse').blocked, false);
  assert.equal(focused('the zorbverse').blocked, false);
  assert.equal(focused('zorb verse spoiler').blocked, true);
  assert.equal(strict('zorb verse').why, 'B');
});

test('a weak phrase cannot hide a strong term inside it', () => {
  assert.deepEqual(strict('visiting the vantell house'), { blocked: true, why: 'C' });
  assert.equal(focused('visiting the vantell house').blocked, false);
});

test('safe words are never matched', () => {
  assert.equal(strict('a zorbversely good cake').blocked, false);
});

test('unrelated text stays clean', () => {
  for (const t of ['easy bread recipe for beginners', 'top 10 goals of the season', '', '   ', '12345']) {
    assert.equal(strict(t).blocked, false, t);
  }
});

test('scripts without spaces are matched anywhere in the text', () => {
  assert.equal(strict('最新のゾーブラックス予告編').why, 'A');
});

test('custom terms block alone', () => {
  assert.deepEqual(strict('Sourdough starter day 3'), { blocked: true, why: 'A' });
});

test('a verdict never carries the matched term', () => {
  assert.deepEqual(Object.keys(strict('zorblax returns')).sort(), ['blocked', 'why']);
});

test('missing term data falls back to the built-in seed list', () => {
  const seed = DSB.createClassifier(DSB.decodeTerms('not base64 json'), []);
  assert.equal(seed.classify('Avengers: Doomsday', 'focused').why, 'A');
  assert.equal(seed.classify('a marvelous day', 'strict').blocked, false);
});

test('sensitivity maps onto the threshold around the calibrated base', () => {
  assert.ok(Math.abs(DSB.threshold(50, 0.2) - 0.2) < 1e-9);
  assert.ok(Math.abs(DSB.threshold(50, 0.86) - 0.86) < 1e-9);
  assert.ok(DSB.threshold(100, 0.86) < 0.3);
  assert.ok(DSB.threshold(0, 0.86) > 0.98 && DSB.threshold(0, 0.86) < 1);
  assert.ok(DSB.threshold(100, 0.2) > 0);
});
