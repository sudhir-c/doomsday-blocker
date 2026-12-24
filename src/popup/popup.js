(function () {
  'use strict';
  const DSB = globalThis.DSB;
  const $ = (id) => document.getElementById(id);
  const MAX_BARS = 44;
  const PAUSE_MS = 10 * 60 * 1000;

  let settings = DSB.withDefaults(null);
  let stats = null;
  let health = null;

  function save(patch) {
    settings = Object.assign({}, settings, patch);
    render();
    return chrome.storage.local.set({ settings });
  }

  function today() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function isPaused() {
    return settings.enabled && settings.pausedUntil > Date.now();
  }

  // One bar per hidden item. Widths follow a fixed pattern so the block looks
  // like a redacted paragraph and does not jump around between openings.
  function renderBars(n) {
    const box = $('bars');
    box.textContent = '';
    const shown = Math.min(n, MAX_BARS);
    let seed = 7;
    for (let i = 0; i < shown; i++) {
      seed = (seed * 73 + 31) % 101;
      const bar = document.createElement('i');
      bar.style.width = 14 + (seed % 9) * 6 + 'px';
      box.appendChild(bar);
    }
  }

  function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }

  function renderTally() {
    const s = stats && stats.day === today() ? stats : { text: 0, picture: 0, live: 0 };
    const n = s.text + s.picture + s.live;
    renderBars(n);
    if (!settings.enabled) {
      $('count').textContent = 'The shield is off';
      $('split').textContent = 'Nothing is being hidden.';
    } else if (isPaused()) {
      const mins = Math.max(1, Math.ceil((settings.pausedUntil - Date.now()) / 60000));
      $('count').textContent = 'Paused for ' + plural(mins, 'more minute', 'more minutes');
      $('split').textContent = 'Nothing is being hidden until then.';
    } else if (!n) {
      $('count').textContent = 'Nothing hidden yet today';
      $('split').textContent = 'Hidden items show up here as you scroll.';
    } else {
      $('count').textContent = plural(n, 'item', 'items') + ' hidden today';
      const parts = [];
      if (s.text) parts.push(s.text + ' by their words');
      if (s.picture) parts.push(s.picture + ' by their picture');
      if (s.live) parts.push(s.live + ' while playing');
      $('split').textContent = parts.join(', ');
    }
  }

  function renderHealth() {
    const el = $('health');
    let text = '';
    let warn = false;
    if (!health) {
      text = '';
    } else if (!health.installed) {
      warn = true;
      el.textContent = '';
      el.append('Pictures are not being checked yet. Run ');
      const code = document.createElement('code');
      code.textContent = 'npm run setup';
      el.append(code, ' in the project folder, then reload the extension.');
      el.className = 'hint warn';
      return;
    } else if (!settings.vision) {
      text = 'Only words are checked. A clip with a vague caption can get through.';
    } else if (!health.model || health.model.state === 'idle') {
      text = 'The picture model loads the first time a page needs it.';
    } else if (health.model.state === 'loading') {
      text = 'Loading the picture model.';
    } else if (health.model.state === 'ready') {
      text = 'Picture model running on ' + (health.model.device === 'webgpu' ? 'the graphics chip' : 'the processor') + '.';
    } else {
      warn = true;
      text = 'The picture model failed to start, so unchecked pictures stay hidden. Reload the extension to retry.';
    }
    el.textContent = text;
    el.className = warn ? 'hint warn' : 'hint';
  }

  function renderTerms() {
    const list = $('terms');
    list.textContent = '';
    for (const term of settings.customTerms) {
      const li = document.createElement('li');
      li.append(term);
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.setAttribute('aria-label', 'Remove ' + term);
      rm.addEventListener('click', () => save({ customTerms: settings.customTerms.filter((t) => t !== term) }));
      li.appendChild(rm);
      list.appendChild(li);
    }
  }

  function render() {
    document.body.classList.toggle('is-off', !settings.enabled || isPaused());
    $('enabled').checked = settings.enabled;
    for (const r of document.querySelectorAll('input[name="mode"]')) r.checked = r.value === settings.mode;
    $('mode-hint').textContent =
      settings.mode === 'strict'
        ? 'Hides anything from the wider franchise. Safest, and it will over-hide.'
        : 'Hides only what is clearly about Avengers: Doomsday. Fewer false alarms, more risk.';
    $('vision').checked = settings.vision;
    $('frameWatch').checked = settings.frameWatch;
    $('frameWatch').disabled = !settings.vision;
    $('hideComments').checked = settings.hideComments;
    $('sensitivity').value = settings.sensitivity;
    $('sensitivity').disabled = !settings.vision;
    $('sens-wrap').classList.toggle('is-disabled', !settings.vision);
    $('pause').textContent = isPaused() ? 'Resume now' : 'Pause for 10 minutes';
    $('pause').disabled = !settings.enabled;
    renderTally();
    renderTerms();
    renderHealth();
  }

  $('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked, pausedUntil: 0 }));
  for (const r of document.querySelectorAll('input[name="mode"]')) {
    r.addEventListener('change', () => r.checked && save({ mode: r.value }));
  }
  for (const id of ['vision', 'frameWatch', 'hideComments']) {
    $(id).addEventListener('change', (e) => save({ [id]: e.target.checked }));
  }
  $('sensitivity').addEventListener('change', (e) => save({ sensitivity: Number(e.target.value) }));
  $('pause').addEventListener('click', () => save({ pausedUntil: isPaused() ? 0 : Date.now() + PAUSE_MS }));
  $('add-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const term = $('term').value.replace(/\s+/g, ' ').trim();
    if (term.length < 2) return;
    const has = settings.customTerms.some((t) => t.toLowerCase() === term.toLowerCase());
    $('term').value = '';
    if (!has) save({ customTerms: settings.customTerms.concat(term) });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.stats) {
      stats = changes.stats.newValue;
      renderTally();
    }
  });

  chrome.storage.local.get(['settings', 'stats']).then((r) => {
    settings = DSB.withDefaults(r.settings);
    stats = r.stats || null;
    render();
  });
  chrome.runtime.sendMessage({ t: 'health' }).then(
    (h) => {
      health = h || null;
      renderHealth();
    },
    () => {},
  );
  setInterval(render, 20000);
})();
