(() => {
  'use strict';

  const story = document.querySelector('.film-story');
  const stage = story.querySelector('.film-stage');
  const canvas = story.querySelector('#comfort-frames');
  const poster = story.querySelector('.film-poster');
  const loader = document.querySelector('.site-loader');
  const status = loader.querySelector('.loader-status');
  const main = document.querySelector('main');
  const footer = document.querySelector('footer');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const mobile = matchMedia('(max-width:700px)').matches;
  const sources = window.BEYONDMEDS_HERO_FRAMES || [];
  const packs = location.protocol === 'file:' ? [] : window.BEYONDMEDS_HERO_PACKS || [];
  const packFor = new Map();
  for (const pack of packs) {
    for (const [index] of pack.entries) packFor.set(index, pack);
  }
  const anchors = new Set([0, sources.length - 1]);
  for (let index = 12; index < sources.length - 1; index += 12) anchors.add(index);
  const context = canvas.getContext('2d', { alpha: true });
  const downloads = new Map();
  const encoded = new Map();
  const frames = new Map();
  const decoding = new Set();
  const failures = new Set();
  const networkLimit = 5;
  const finishedPacks = new Set();
  const packDownloads = new Set();
  const ahead = mobile ? 8 : 12;
  let ready = false, painted = false, active = true;
  let start = 0, travel = 1, heroEnd = 0, last = -1;
  let raf = 0, lenis, direction = 1, target = 0, jump = false;

  function measure() {
    start = story.getBoundingClientRect().top + scrollY;
    travel = Math.max(1, story.offsetHeight - stage.offsetHeight);
    heroEnd = start + story.offsetHeight;
    schedule();
  }

  function download(index, priority) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    downloads.set(index, controller);
    const request = location.protocol === 'file:'
      ? preloadLocalImage(index, priority, controller.signal)
      : fetch(sources[index], { signal: controller.signal, priority }).then(response => {
        if (!response.ok) throw new Error('Hero frame unavailable');
        return response.blob();
      });
    request.then(data => encoded.set(index, data))
      .catch(() => failures.add(index))
      .finally(() => {
        clearTimeout(timeout);
        downloads.delete(index);
        pump();
        schedule();
      });
  }

  async function preloadLocalImage(index, priority, signal) {
    const image = new Image();
    image.fetchPriority = priority;
    signal.addEventListener('abort', () => image.removeAttribute('src'), { once: true });
    image.src = sources[index];
    await image.decode();
    return image;
  }

  async function decode(index) {
    decoding.add(index);
    try {
      const blob = encoded.get(index);
      let frame;
      if (blob instanceof HTMLImageElement) frame = blob;
      if (!frame && typeof createImageBitmap === 'function') {
        frame = await createImageBitmap(blob).catch(() => null);
      }
      if (!frame) {
        const url = URL.createObjectURL(blob);
        try {
          frame = new Image();
          frame.src = url;
          await frame.decode();
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      if (location.protocol === 'file:') encoded.delete(index);
      if (wantedFrames().includes(index)) frames.set(index, frame);
      else frame.close?.();
    } catch {
      failures.add(index);
    } finally {
      decoding.delete(index);
      pump();
      schedule();
    }
  }

  async function downloadPack(pack, priority) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    packDownloads.add(pack);
    try {
      const response = await fetch(pack.url, { signal: controller.signal, priority });
      if (!response.ok) throw new Error('Hero pack unavailable');
      const blob = await response.blob();
      if (blob.size !== pack.entries.reduce((size, [, length]) => size + length, 0)) {
        throw new Error('Incomplete hero pack');
      }
      let offset = 0;
      for (const [index, length] of pack.entries) {
        encoded.set(index, blob.slice(offset, offset + length, 'image/webp'));
        offset += length;
      }
    } catch {
      // A missing pack falls back to its original individual WebP files.
      for (const [index] of pack.entries) packFor.delete(index);
    } finally {
      clearTimeout(timeout);
      packDownloads.delete(pack);
      finishedPacks.add(pack);
      pump();
      schedule();
    }
  }

  function wantedFrames() {
    const indices = new Set([target, sources.length - 1]);
    for (let offset = 1; offset <= ahead; offset++) {
      indices.add(target + offset * direction);
      if (offset <= 4) indices.add(target - offset * direction);
    }
    for (const index of anchors) indices.add(index);
    return [...indices].filter(index => index >= 0 && index < sources.length);
  }

  function pump() {
    if (!ready || !context || !sources.length || reduce.matches || document.hidden) return;
    const wanted = wantedFrames();
    for (const [index, frame] of frames) {
      if (wanted.includes(index)) continue;
      frame.close?.();
      frames.delete(index);
    }

    if (jump && !frames.has(target) && !encoded.has(target) && !downloads.has(target) &&
        !failures.has(target) && downloads.size + packDownloads.size < networkLimit) {
      download(target, 'high');
    }

    const priorityPacks = new Set();
    for (const index of wanted) {
      if (frames.has(index) || decoding.has(index) || failures.has(index)) continue;
      if (encoded.has(index)) {
        if (decoding.size < 3) decode(index);
      } else if (packFor.has(index)) {
        priorityPacks.add(packFor.get(index));
      } else if (!downloads.has(index) && downloads.size + packDownloads.size < networkLimit) {
        download(index, 'high');
      }
    }
    for (const pack of priorityPacks) {
      if (downloads.size + packDownloads.size >= networkLimit - 1) break;
      if (!finishedPacks.has(pack) && !packDownloads.has(pack)) downloadPack(pack, 'high');
    }
    for (const pack of packs) {
      if (downloads.size + packDownloads.size >= networkLimit - 1) break;
      if (!finishedPacks.has(pack) && !packDownloads.has(pack)) downloadPack(pack, 'low');
    }
  }

  function draw() {
    let index = target;
    if (!frames.has(index)) {
      // Show the closest available frame now, then replace it when the exact frame decodes.
      index = last;
      for (const candidate of frames.keys()) {
        if (index < 0 || Math.abs(candidate - target) < Math.abs(index - target)) index = candidate;
      }
    }
    if (index < 0 || index === last) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(frames.get(index), 0, 0);
    canvas.dataset.frame = String(index);
    last = index;
    if (!painted) {
      painted = true;
      stage.classList.add('film-ready');
    }
  }

  function schedule() {
    if (ready && !raf && !document.hidden) raf = requestAnimationFrame(tick);
  }

  function tick(time) {
    raf = 0;
    lenis?.raf(time);
    if (context && sources.length && !reduce.matches) {
      const progress = Math.max(0, Math.min(1, (scrollY - start) / travel));
      const next = Math.round(progress * (sources.length - 1));
      if (next !== target) {
        direction = Math.sign(next - target);
        jump = Math.abs(next - target) >= 12;
      }
      target = next;
      if (active) draw();
      pump();
    }
    if (lenis?.isScrolling === 'smooth') schedule();
  }

  function setupMotion() {
    lenis?.destroy();
    lenis = !reduce.matches && window.Lenis ? new window.Lenis({
      autoRaf: false, lerp: .11, wheelMultiplier: 1, smoothWheel: true,
      syncTouch: false, anchors: true, allowNestedScroll: true,
      virtualScroll: ({ deltaY }) => scrollY >= heroEnd && scrollY + deltaY >= heroEnd
    }) : null;
    window.beyondMedsLenis = lenis;
    stage.classList.toggle('film-ready', painted && !reduce.matches);
    schedule();
  }

  async function reveal() {
    let timeout;
    const posterReady = poster.decode().then(() => {
      if (!reduce.matches && context && sources.length && (poster.currentSrc || poster.src) === sources[0]) {
        const openingFrame = document.createElement('canvas');
        openingFrame.width = canvas.width;
        openingFrame.height = canvas.height;
        openingFrame.getContext('2d').drawImage(poster, 0, 0);
        frames.set(0, openingFrame);
        schedule();
      }
    }).catch(() => {});
    await Promise.race([posterReady, new Promise(resolve => { timeout = setTimeout(resolve, 1000); })]);
    clearTimeout(timeout);
    if (!reduce.matches && frames.has(0)) draw();
    ready = true;
    document.documentElement.classList.remove('hero-loading');
    main.inert = false;
    footer.inert = false;
    document.querySelector('.whatsapp-float-container')?.removeAttribute('inert');
    setupMotion();
    measure();
    loader.style.setProperty('--loaded', 1);
    status.textContent = '100%';
    loader.classList.add('is-ready');
    window.dispatchEvent(new Event('beyondmeds:hero-ready'));
    setTimeout(() => loader.remove(), 700);
  }

  canvas.width = mobile ? 622 : 910;
  canvas.height = mobile ? 525 : 768;
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      active = entry.isIntersecting;
      schedule();
    }, { rootMargin: '150px' }).observe(story);
  }
  addEventListener('scroll', schedule, { passive: true });
  addEventListener('wheel', schedule, { passive: true });
  addEventListener('touchmove', schedule, { passive: true });
  document.addEventListener('click', event => {
    if (event.target instanceof Element && event.target.closest('a[href^="#"], .comfort-nav button')) schedule();
  }, true);
  addEventListener('resize', measure, { passive: true });
  reduce.addEventListener('change', () => { if (ready) setupMotion(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else schedule();
  });
  document.documentElement.classList.add('hero-loading');
  main.inert = true;
  footer.inert = true;
  document.querySelector('.whatsapp-float-container')?.setAttribute('inert', '');
  reveal();
})();
