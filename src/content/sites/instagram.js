// Instagram rules. Instagram's class names are machine-generated and change
// often, so this only relies on stable things: <article> for feed posts,
// links to /p/ and /reel/ for grid tiles. Everything else (Reels viewer,
// Stories) goes through the generic "find a container around the picture"
// fallback.
(function (g) {
  'use strict';
  const DSB = g.DSB;
  const U = DSB.util;

  const POST_LINK = 'a[href*="/p/"],a[href*="/reel/"],a[href*="/reels/"],a[href*="/tv/"]';
  const CARDS =
    'article,' +
    'a[href*="/p/"]:has(img,video),' +
    'a[href*="/reel/"]:has(img,video),' +
    'a[href*="/reels/"]:has(img,video),' +
    'a[href*="/tv/"]:has(img,video)';

  function shortcode(href) {
    if (!href) return null;
    const m = /\/(?:p|reel|reels|tv)\/([\w-]{5,})/.exec(href);
    return m ? m[1] : null;
  }

  const site = {
    name: 'instagram',
    label: 'Instagram',
    test: (host) => /(^|\.)instagram\.com$/.test(host),
    cardSelector: CARDS,
    kind: () => 'card',
    isContainer: () => false,

    cardId(card) {
      if (card.localName === 'a') {
        const own = shortcode(card.getAttribute('href'));
        if (own) return own;
      }
      const link = card.querySelector(POST_LINK);
      return link ? shortcode(link.getAttribute('href')) : null;
    },

    cardText: U.fullText,

    media(el, card) {
      if (el.localName === 'img') {
        const alt = el.getAttribute('alt') || '';
        if (/profile (?:picture|photo)/i.test(alt)) return { skip: true };
        if (el.closest('nav,[role="navigation"]')) return { skip: true };
      }
      const info = U.mediaInfo(el);
      // A playing video has no stable address; key it on the post instead so
      // the verdict survives the player being rebuilt.
      if (info && info.capture && card) {
        const id = site.cardId(card);
        if (id) info.key = 'cap:ig:' + id;
      }
      return info;
    },
  };

  DSB.sites.push(site);
})(globalThis);
