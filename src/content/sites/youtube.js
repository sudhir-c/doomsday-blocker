// YouTube rules: which elements are "cards", how to find a card's video id,
// and which pictures to show the picture check.
(function (g) {
  'use strict';
  const DSB = g.DSB;
  const U = DSB.util;

  const CARDS = [
    // feeds, search results, channel pages, sidebars
    'yt-lockup-view-model',
    'ytd-rich-grid-media',
    'ytd-rich-grid-slim-media',
    'ytd-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-playlist-renderer',
    'ytd-grid-playlist-renderer',
    'ytd-compact-playlist-renderer',
    'ytd-radio-renderer',
    'ytd-compact-radio-renderer',
    'ytd-movie-renderer',
    'ytd-compact-movie-renderer',
    'ytd-channel-renderer',
    'ytd-grid-channel-renderer',
    'ytd-playlist-video-renderer',
    'ytd-playlist-panel-video-renderer',
    'ytd-reel-item-renderer',
    'ytm-shorts-lockup-view-model',
    'ytd-universal-watch-card-renderer',
    'ytd-watch-card-compact-video-renderer',
    'ytd-structured-description-video-lockup-renderer',
    'ytd-compact-infocard-renderer',
    'ytd-post-renderer',
    'ytd-backstage-post-renderer',
    'ytd-notification-renderer',
    'ytd-video-preview',
    // adverts
    'ytd-in-feed-ad-layout-renderer',
    'ytd-promoted-video-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-banner-promo-renderer',
    'ytd-statement-banner-renderer',
    'ytd-brand-video-singleton-renderer',
    'ytd-video-masthead-ad-v3-renderer',
    // the watch page and Shorts player
    '#movie_player',
    'ytd-watch-metadata',
    // Each Short lives in its own slot, which carries its thumbnail before
    // you scroll to it. The slot is the card; the one shared player moves
    // from slot to slot.
    '.reel-video-in-sequence-new',
    '.reel-video-in-sequence',
    '.ytp-videowall-still',
    '.ytp-modern-videowall-still',
    '.ytp-ce-element',
    '.ytp-autonav-endscreen-upnext-container',
    // comments and live chat
    'ytd-comment-view-model',
    'ytd-comment-renderer',
    'yt-live-chat-text-message-renderer',
    'yt-live-chat-paid-message-renderer',
    // mobile site
    'ytm-video-with-context-renderer',
    'ytm-compact-video-renderer',
    'ytm-reel-item-renderer',
    'ytm-comment-renderer',
  ].join(',');

  const COMMENT = /^(?:ytd-comment-view-model|ytd-comment-renderer|ytm-comment-renderer|yt-live-chat-.*)$/;
  const LINK_SEL = 'a[href*="watch?v="],a[href*="/shorts/"],a[href*="/live/"]';
  const AVATAR_SEL =
    '#avatar,#avatar-link,#author-thumbnail,#channel-thumbnail,#owner,yt-avatar-shape,' +
    'yt-decorated-avatar-view-model,.yt-spec-avatar-shape,ytd-guide-entry-renderer,' +
    'ytd-topbar-menu-button-renderer,#masthead-container,yt-img-shadow.ytd-channel-name,.emoji,yt-emoji';

  function idFromHref(href) {
    if (!href) return null;
    const m = /[?&]v=([\w-]{11})/.exec(href) || /\/(?:shorts|live|embed|v)\/([\w-]{11})/.exec(href);
    return m ? m[1] : null;
  }

  function idFromImage(src) {
    if (!src) return null;
    const m = /\/(?:vi|vi_webp|an_webp|sb)\/([\w-]{11})\//.exec(src);
    return m ? m[1] : null;
  }

  function pageVideoId() {
    return idFromHref(location.pathname + location.search);
  }

  // The id the player itself says it is showing (only the Shorts and
  // embedded players expose this).
  function ownPlayerId(player) {
    const link = player && player.querySelector('.ytp-title-link[href]');
    return link ? idFromHref(link.getAttribute('href')) : null;
  }

  function playerVideoId(player) {
    const fromPage = pageVideoId();
    if (fromPage) return fromPage;
    const own = ownPlayerId(player);
    if (own) return own;
    const meta = document.querySelector('ytd-watch-metadata[video-id]');
    return meta ? meta.getAttribute('video-id') || null : null;
  }

  function isSlot(card) {
    return card.classList.contains('reel-video-in-sequence-new') || card.classList.contains('reel-video-in-sequence');
  }

  // The custom thumbnail plus the three stills YouTube generates from inside
  // every video, so a misleading thumbnail is not enough to slip through.
  function videoInfo(id) {
    const base = 'https://i.ytimg.com/vi/' + id + '/';
    return { key: 'yt:' + id, urls: [base + 'mqdefault.jpg', base + 'mq1.jpg', base + 'mq2.jpg', base + 'mq3.jpg'] };
  }

  // ---- title lookup by id -----------------------------------------------------
  // The page shows the previous video's title for a moment after you move to
  // a new one. Asking YouTube for the title by id avoids judging stale text.
  const titles = new Map(); // id -> 'pending' | 'fail' | { text }
  let navigating = false;
  let navTimer = 0;

  function lookup(id) {
    let m = titles.get(id);
    if (m !== undefined) return m;
    titles.set(id, 'pending');
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      titles.set(id, v);
      if (DSB.engine) DSB.engine.refresh();
    };
    const url =
      'https://www.youtube.com/oembed?format=json&url=' +
      encodeURIComponent('https://www.youtube.com/watch?v=' + id);
    fetch(url, { credentials: 'omit' })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (j) => done(j ? { text: (j.title || '') + ' \n ' + (j.author_name || '') } : 'fail'),
        () => done('fail'),
      );
    setTimeout(() => done('fail'), 2500);
    return 'pending';
  }

  function isPlayer(card) {
    return card.id === 'movie_player';
  }

  const site = {
    name: 'youtube',
    label: 'YouTube',
    test: (host) => /(^|\.)youtube(?:-nocookie)?\.com$/.test(host),
    cardSelector: CARDS,

    kind(card) {
      if (isPlayer(card) || isSlot(card)) return 'player';
      return COMMENT.test(card.localName) ? 'comment' : 'card';
    },

    // Text inside the player (captions, tooltips) is judged piece by piece
    // instead of as part of the card.
    isContainer: isPlayer,

    cardId(card) {
      if (isPlayer(card)) return playerVideoId(card);
      const tag = card.localName;
      if (tag === 'ytd-watch-metadata') return pageVideoId();
      if (COMMENT.test(tag)) return null;
      if (isSlot(card)) {
        const own = site.thumbId(card);
        if (own) return own;
        return card.querySelector('ytd-reel-video-renderer') ? pageVideoId() : null;
      }
      if (tag === 'a') {
        const direct = idFromHref(card.getAttribute('href'));
        if (direct) return direct;
      }
      const link = card.querySelector(LINK_SEL);
      const fromLink = link && idFromHref(link.getAttribute('href'));
      return fromLink || site.thumbId(card);
    },

    thumbId(card) {
      const img = card.querySelector('img[src*="ytimg.com/"]');
      const fromImg = img && idFromImage(img.getAttribute('src'));
      if (fromImg) return fromImg;
      const bg = card.querySelector('[style*="ytimg.com/"]');
      return bg ? idFromImage(U.bgUrl(bg)) : null;
    },

    cardText(card) {
      if (isPlayer(card)) {
        if (navigating) return null;
        const id = playerVideoId(card);
        if (!id) return '-';
        const m = lookup(id);
        if (m === 'pending') return null;
        let t = m === 'fail' ? '' : m.text;
        // The title block names the video it describes; skip it while it
        // still describes the previous one.
        const meta = document.querySelector('ytd-watch-metadata');
        if (meta && (!meta.hasAttribute('video-id') || meta.getAttribute('video-id') === id)) t += ' \n ' + U.fullText(meta);
        const link = card.querySelector('.ytp-title-link');
        if (link && idFromHref(link.getAttribute('href')) === id) t += ' \n ' + link.textContent;
        return t.trim() ? t : '-';
      }
      let t = U.fullText(card);
      if (isSlot(card)) {
        // Upcoming Shorts have a thumbnail but no words yet: look the title
        // up so they are judged before you reach them.
        const id = site.cardId(card);
        const m = id ? lookup(id) : null;
        if (m === 'pending' && !/[\p{L}\p{N}]{3}/u.test(t)) return null;
        if (m && m.text) t += ' \n ' + m.text;
      }
      return t;
    },

    media(el, card) {
      if (el.localName === 'video') {
        const id = card ? site.cardId(card) : pageVideoId();
        if (card && isSlot(card)) {
          // The shared Shorts player says which video it holds. While that
          // disagrees with the slot it sits in, it is mid-switch: keep it hidden.
          const own = ownPlayerId(el.closest('.html5-video-player'));
          if (own && id && own !== id) return null;
        }
        if (id) return videoInfo(id);
        return U.mediaInfo(el);
      }
      const src = el.localName === 'img' ? el.currentSrc || el.getAttribute('src') || '' : U.bgUrl(el);
      if (!src) return null;
      const id = idFromImage(src);
      if (id) return videoInfo(id);
      if (el.closest(AVATAR_SEL)) return { skip: true };
      return U.urlInfo(src);
    },

    // An advert is playing in the main player.
    isAd(video) {
      const p = video.closest('.html5-video-player');
      return !!p && p.classList.contains('ad-showing');
    },

    // An attribute changed somewhere; return any media that needs another look.
    attrChanged(el, name) {
      if (name !== 'href' || !el.classList || !el.classList.contains('ytp-title-link')) return null;
      const p = el.closest('.html5-video-player');
      const v = p && p.querySelector('video');
      return v ? [v] : null;
    },

    // Cards whose verdict depends on the address bar rather than on the page.
    pageCards() {
      const out = [];
      const p = document.getElementById('movie_player');
      if (p) out.push(p);
      for (const el of document.querySelectorAll('ytd-watch-metadata,.reel-video-in-sequence-new,.reel-video-in-sequence')) out.push(el);
      return out;
    },

    init(engine) {
      const settle = () => {
        clearTimeout(navTimer);
        navigating = false;
        engine.refresh();
      };
      document.addEventListener('yt-navigate-start', () => {
        // Hide the player until the new page's video is known.
        navigating = true;
        clearTimeout(navTimer);
        navTimer = setTimeout(settle, 3000);
        engine.refresh();
      });
      document.addEventListener('yt-navigate-finish', settle);
      document.addEventListener('yt-page-data-updated', settle);
      g.addEventListener('popstate', () => engine.refresh());
    },
  };

  DSB.sites.push(site);
})(globalThis);
