// Shared helpers plus the fallback rules used when a site (or part of a
// site) is not recognised: take a picture or video, work out a sensible
// container around it, and judge that.
(function (g) {
  'use strict';
  const DSB = (g.DSB = g.DSB || {});
  DSB.sites = DSB.sites || [];

  const ATTR_SEL = '[aria-label],[title],img[alt]';
  const MAX_ATTRS = 80;
  const INLINE_URL = /url\(\s*(['"]?)(.*?)\1\s*\)/i;

  // Visible text plus the labels screen readers get (titles, alt text).
  function fullText(el) {
    let t = el.textContent || '';
    const push = (v) => {
      if (v && v.length > 2) t += ' \n ' + v;
    };
    push(el.getAttribute('aria-label'));
    push(el.getAttribute('title'));
    let n = 0;
    for (const a of el.querySelectorAll(ATTR_SEL)) {
      if (++n > MAX_ATTRS) break;
      push(a.getAttribute('aria-label'));
      push(a.getAttribute('title'));
      if (a.localName === 'img') push(a.getAttribute('alt'));
    }
    return t;
  }

  function bgUrl(el) {
    const style = el.getAttribute('style');
    if (!style) return '';
    const m = INLINE_URL.exec(style);
    return m ? m[2] : '';
  }

  function abs(u) {
    try {
      return new URL(u, location.href).href;
    } catch (e) {
      return '';
    }
  }

  function stripQuery(u) {
    const i = u.search(/[?#]/);
    return i < 0 ? u : u.slice(0, i);
  }

  // What to show the picture check for a plain image address.
  function urlInfo(u) {
    if (!u) return null;
    if (u.startsWith('data:')) {
      // Inline placeholders and icons are tiny; anything bigger gets checked.
      if (u.length < 6000) return { skip: true };
      return { key: 'd:' + u.length + ':' + u.slice(-48), urls: [u] };
    }
    if (u.startsWith('blob:')) return { key: 'cap:' + u, capture: true };
    const a = abs(u);
    if (!a) return null;
    if (/\.svg(?:$|[?#])/i.test(a)) return { skip: true };
    return { key: 'u:' + stripQuery(a), urls: [a] };
  }

  function mediaInfo(el) {
    if (el.localName === 'video') {
      if (el.poster) return urlInfo(el.poster);
      const src = el.currentSrc || el.src;
      if (!src && !el.querySelector('source') && !el.srcObject) return null;
      return { key: 'cap:' + (src || 'stream'), capture: true };
    }
    if (el.localName === 'img') return urlInfo(el.currentSrc || el.src || '');
    return urlInfo(bgUrl(el));
  }

  // Climb from a picture to the block that plausibly holds its caption,
  // stopping before the block starts to include other posts.
  function container(el, rect) {
    const area = Math.max(rect.width * rect.height, 1);
    let best = el.parentElement || el;
    let node = best;
    for (let depth = 0; node && depth < 12; depth++, node = node.parentElement) {
      if (node === document.body || node === document.documentElement) break;
      if (node.localName === 'main' || node.localName === 'nav' || node.localName === 'header') break;
      const r = node.getBoundingClientRect();
      if (r.width * r.height > area * 2.4) break;
      let crowded = false;
      for (const m of node.querySelectorAll('img,video')) {
        if (m === el || best.contains(m)) continue;
        if (m.offsetWidth >= 100 && m.offsetHeight >= 100) {
          crowded = true;
          break;
        }
      }
      if (crowded) break;
      best = node;
    }
    return best;
  }

  DSB.util = { fullText, bgUrl, abs, stripQuery, urlInfo, mediaInfo };

  DSB.generic = {
    name: 'generic',
    test: () => true,
    cardSelector: '',
    cardId: () => null,
    cardText: fullText,
    kind: () => 'card',
    isContainer: () => false,
    media: mediaInfo,
    container,
  };
})(globalThis);
