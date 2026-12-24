// Decides whether a piece of text is about the film or its franchise.
//
// Terms come in tiers:
//   A   film-specific phrases            -> block on their own, in every mode
//   B   franchise-wide words             -> block on their own in strict mode
//   C   characters, cast, creators       -> block on their own in strict mode
//   Cx  lexicon terms that are also everyday words -> only count with a second signal
//   D   context words ("spoiler", "ending", "leak") -> never block alone
//   S   everyday words that merely contain a term ("marvelous") -> never matched
//
// The verdict never includes the term that matched, only the tier letter,
// so nothing downstream can accidentally show it.
(function (g) {
  'use strict';
  const DSB = (g.DSB = g.DSB || {});

  // Used only when the encoded term file is missing or unreadable.
  const SEED = {
    A: ['avengers doomsday'],
    B: ['avengers', 'doomsday', 'marvel', 'mcu'],
    C: [],
    Cx: [],
    D: ['spoiler', 'leak', 'leaked', 'ending', 'ending explained', 'post credit', 'reaction', 'trailer'],
    S: ['marvelous', 'marvellous', 'marvelously', 'marvellously'],
  };
  const RANK = { A: 5, B: 4, C: 3, Cx: 2, D: 1 };
  const TIER_OF = [null, 'D', 'Cx', 'C', 'B', 'A'];
  const MAX_NGRAM = 6;
  const CACHE_LIMIT = 4000;

  DSB.decodeTerms = function decodeTerms(b64) {
    if (!b64) return null;
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const data = JSON.parse(new TextDecoder().decode(bytes));
      return data && Array.isArray(data.A) ? data : null;
    } catch (e) {
      return null;
    }
  };

  DSB.loadTerms = function loadTerms() {
    return DSB.decodeTerms(g.DSB_TERMS) || SEED;
  };

  DSB.createClassifier = function createClassifier(data, customTerms) {
    data = data || SEED;
    const exact = new Map(); // "tok tok" -> { tier, id }
    const inside = []; // matched inside long single tokens such as hashtags
    const across = []; // matched against the whole text with spaces removed
    const safe = new Set();
    const ids = new Map(); // squashed spelling -> id ("zorb verse" and "zorbverse" are one thing)
    let maxN = 1;
    let nextId = 0;

    function add(term, tier) {
      const toks = DSB.normalize(term).views[0];
      if (!toks.length || toks.length > MAX_NGRAM) return;
      const key = toks.join(' ');
      const had = exact.get(key);
      if (had && RANK[had.tier] >= RANK[tier]) return;
      const sq = toks.join('');
      let id = ids.get(sq);
      if (id === undefined) ids.set(sq, (id = nextId++));
      const entry = { tier, id };
      exact.set(key, entry);
      if (toks.length > maxN) maxN = toks.length;
      if (tier === 'Cx') return;
      if (tier === 'D') {
        // Context words only matter inside hashtags ("#...spoilers").
        if (/^[a-z]+$/.test(sq) && sq.length >= 5) inside.push({ s: sq, entry });
        return;
      }
      if (/^[a-z0-9]+$/.test(sq)) {
        if (sq.length >= (tier === 'C' ? 7 : 5)) inside.push({ s: sq, entry });
        const minAcross = toks.length > 1 ? 9 : tier === 'C' ? 10 : 8;
        if (sq.length >= minAcross) across.push({ s: sq, entry, edges: true });
      } else if (Array.from(sq).length >= 2) {
        // Scripts written without spaces: look for the term anywhere.
        across.push({ s: sq, entry, edges: false });
      }
    }

    for (const w of data.S || []) for (const t of DSB.normalize(w).views[0]) safe.add(t);
    for (const tier of ['D', 'Cx', 'C', 'B', 'A']) for (const t of data[tier] || []) add(t, tier);
    for (const t of customTerms || []) add(t, 'A');
    inside.sort((a, b) => b.s.length - a.s.length);

    const cache = new Map();

    function collect(text) {
      const n = DSB.normalize(text);
      // id -> strongest tier it was found in. One thing mentioned once is
      // one signal, however many spellings of it are on the list.
      const best = new Map();
      const hit = (e) => {
        if ((best.get(e.id) || 0) < RANK[e.tier]) best.set(e.id, RANK[e.tier]);
      };
      for (const toks of n.views) {
        // 1. Whole-token matches. Where two overlap ("first last" and
        //    "last"), only one counts, so one name is one signal: the
        //    stronger tier wins, then the longer match. A weak phrase can
        //    therefore never hide a strong term that sits inside it.
        const found = [];
        for (let i = 0; i < toks.length; i++) {
          if (safe.has(toks[i])) continue;
          let key = '';
          for (let k = 0; k < maxN && i + k < toks.length; k++) {
            const t = toks[i + k];
            key = k ? key + ' ' + t : t;
            let e = exact.get(key);
            // Plurals and possessives: "avengers" vs "avenger", "marvel s".
            if (!e && t.length > 3 && t.charCodeAt(t.length - 1) === 115 && !safe.has(t)) e = exact.get(key.slice(0, -1));
            if (e) found.push({ e, i, k });
          }
        }
        found.sort((a, b) => RANK[b.e.tier] - RANK[a.e.tier] || b.k - a.k);
        const used = new Uint8Array(toks.length);
        for (const f of found) {
          let free = true;
          for (let j = f.i; j <= f.i + f.k; j++) if (used[j]) free = false;
          if (!free) continue;
          for (let j = f.i; j <= f.i + f.k; j++) used[j] = 1;
          hit(f.e);
        }
        // 2. Terms buried inside a longer token (hashtags, usernames),
        //    longest first, again without overlaps.
        for (let i = 0; i < toks.length; i++) {
          const t = toks[i];
          if (used[i] || t.length < 7 || safe.has(t)) continue;
          let spans = null;
          for (const c of inside) {
            if (t.length < c.s.length + 2) continue;
            const at = t.indexOf(c.s);
            if (at < 0) continue;
            const stop = at + c.s.length;
            if (spans && spans.some((sp) => at < sp[1] && stop > sp[0])) continue;
            (spans || (spans = [])).push([at, stop]);
            hit(c.entry);
          }
        }
      }
      // 3. The whole text with spaces removed, so a term split by spacing
      //    or punctuation ("zor-bl ax") is still found. A split term must
      //    still begin where a word begins and end where a word ends:
      //    otherwise ordinary neighbouring words spell terms by accident.
      //    Safe words are cut out so nothing is "found" inside one.
      const base = n.views[0];
      let joined = '';
      const starts = [];
      for (const t of base) {
        starts.push(joined.length);
        joined += safe.has(t) ? '\u0001' : t;
      }
      if (joined.length >= 2) {
        const edge = new Uint8Array(joined.length + 2);
        for (const at of starts) edge[at] = 1;
        edge[joined.length] = 1;
        for (const c of across) {
          let at = joined.indexOf(c.s);
          if (at < 0) continue;
          if (!c.edges) {
            hit(c.entry);
            continue;
          }
          for (; at >= 0; at = joined.indexOf(c.s, at + 1)) {
            const end = at + c.s.length;
            if (edge[at] && (edge[end] || (joined.charCodeAt(end) === 115 && edge[end + 1]))) {
              hit(c.entry);
              break;
            }
          }
        }
      }
      const n2 = { A: 0, B: 0, C: 0, Cx: 0, D: 0 };
      for (const r of best.values()) n2[TIER_OF[r]]++;
      return n2;
    }

    function decide(h, mode) {
      if (h.A) return 'A';
      if (mode === 'focused') {
        const strong = h.B + h.C;
        if (strong >= 1 && strong + h.Cx + h.D >= 2) return 'combo';
        return null;
      }
      if (h.B) return 'B';
      if (h.C) return 'C';
      if (h.Cx && h.Cx + h.D >= 2) return 'combo';
      return null;
    }

    return {
      size: exact.size,
      // -> { blocked: boolean, why: 'A' | 'B' | 'C' | 'combo' | null }
      classify(text, mode) {
        if (!text) return { blocked: false, why: null };
        const key = (mode === 'focused' ? 'f' : 's') + text;
        let r = cache.get(key);
        if (r) return r;
        const why = decide(collect(text), mode);
        r = { blocked: !!why, why };
        if (cache.size >= CACHE_LIMIT) cache.clear();
        cache.set(key, r);
        return r;
      },
    };
  };
})(globalThis);
