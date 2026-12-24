// Text clean-up shared by the content scripts and the Node tooling.
// Turns arbitrary page text into comparable tokens so that disguised
// spellings ("D O O M S D A Y", "d00msday", fancy Unicode fonts, joined
// hashtags) end up looking the same as the plain word.
(function (g) {
  'use strict';
  const DSB = (g.DSB = g.DSB || {});

  const MAX_CHARS = 12000;
  // Zero-width and directional characters people use to break up words.
  const INVISIBLE = /[­͏؜᠋-᠎​-‏‪-‮⁠-⁯︀-️﻿]/g;
  // Squared / circled / flag letters that NFKD does not fold to ASCII.
  const ENCLOSED = /[\u{1F130}-\u{1F149}\u{1F150}-\u{1F169}\u{1F170}-\u{1F189}\u{1F1E6}-\u{1F1FF}]/gu;
  const MARKS = /\p{M}+/gu;
  const TOKEN = /[\p{L}\p{N}]+(?:[@$][\p{L}\p{N}]+)*/gu;
  const LATIN = /[a-z]/;
  const SINGLE = /[a-z0-9]/;
  const LEETABLE = /[0134578@$]/;
  const LEET_ALL = /[0134578@$]/g;
  const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's' };
  const FOREIGN = /[Ͱ-ϿЀ-ԯ]/;
  const FOREIGN_ALL = /[Ͱ-ϿЀ-ԯ]/g;
  // Greek and Cyrillic letters that look like Latin ones. Only applied to
  // tokens that mix scripts, which is the signature of a disguised word.
  const CONFUSABLE = {
    а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
    і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w',
    α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x',
  };
  const REPEAT = /(\p{L})\1{2,}/u;
  const REPEAT_ALL = /(\p{L})\1{2,}/gu;

  function foldEnclosed(ch) {
    const cp = ch.codePointAt(0);
    const base = cp >= 0x1f1e6 ? 0x1f1e6 : cp >= 0x1f170 ? 0x1f170 : cp >= 0x1f150 ? 0x1f150 : 0x1f130;
    return String.fromCharCode(97 + cp - base) + ' ';
  }

  function baseTokens(text) {
    let s = text == null ? '' : String(text);
    if (s.length > MAX_CHARS) s = s.slice(0, MAX_CHARS);
    s = s.replace(INVISIBLE, '').replace(ENCLOSED, foldEnclosed);
    s = s.normalize('NFKD').replace(MARKS, '').toLowerCase();
    const raw = s.match(TOKEN) || [];
    const out = [];
    let run = '';
    const flushRun = () => {
      if (!run) return;
      // "d o o m s d a y" and "d 0 0 m s d 4 y" -> one token; a stray "a",
      // "i" or a run of plain numbers stays as it was.
      if (run.length >= 3 && LATIN.test(run)) out.push(run);
      else for (const c of run) out.push(c);
      run = '';
    };
    for (let t of raw) {
      if (FOREIGN.test(t) && LATIN.test(t)) t = t.replace(FOREIGN_ALL, (c) => CONFUSABLE[c] || c);
      if (t.length === 1 && SINGLE.test(t)) {
        run += t;
        continue;
      }
      flushRun();
      out.push(t);
    }
    flushRun();
    return out;
  }

  // Returns the token list plus alternative "views" of it: one with digits
  // read as letters, one with stretched letters collapsed. A term matches
  // if it matches in any view.
  DSB.normalize = function normalize(text) {
    const base = baseTokens(text);
    const views = [base];
    let leetI = null;
    let leetL = null;
    let two = null;
    let one = null;
    for (let i = 0; i < base.length; i++) {
      const t = base[i];
      if (LEETABLE.test(t) && LATIN.test(t)) {
        (leetI || (leetI = base.slice()))[i] = t.replace(LEET_ALL, (c) => LEET[c]);
        if (t.includes('1')) {
          (leetL || (leetL = base.slice()))[i] = t.replace(LEET_ALL, (c) => (c === '1' ? 'l' : LEET[c]));
        }
      }
      if (REPEAT.test(t)) {
        (two || (two = base.slice()))[i] = t.replace(REPEAT_ALL, '$1$1');
        (one || (one = base.slice()))[i] = t.replace(REPEAT_ALL, '$1');
      }
    }
    if (leetI) views.push(leetI);
    if (leetL) {
      // Keep the other leet substitutions in the "1 means l" view too.
      if (leetI) for (let i = 0; i < base.length; i++) if (leetL[i] === base[i]) leetL[i] = leetI[i];
      views.push(leetL);
    }
    if (two) views.push(two, one);
    return { views, joined: base.join('') };
  };
})(globalThis);
