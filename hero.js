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
  const context = canvas.getContext('2d', { alpha: true });
  const downloads = new Map();
  const encoded = new Map();
  const frames = new Map();
  const decoding = new Set();
  const failures = new Set();
  const networkLimit = mobile ? 4 : 6;
  const ahead = mobile ? 8 : 12;
  let ready = false, painted = false, active = true;
  let start = 0, travel = 1, display = 0, last = -1, lastTime = 0;
  let raf = 0, lenis, direction = 1, target = 0, background = 1;

  function measure() {
    start = story.getBoundingClientRect().top + scrollY;
    travel = Math.max(1, story.offsetHeight - stage.offsetHeight);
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

  function wantedFrames() {
    const end = sources.length - 1;
    const current = Math.floor(display * end);
    const destination = Math.floor(target * end);
    const indices = new Set([current, current + 1, destination, destination + 1]);
    for (let offset = 1; offset <= ahead; offset++) {
      indices.add(current + offset * direction);
      if (offset <= 3) indices.add(current - offset * direction);
    }
    return [...indices].filter(index => index >= 0 && index <= end);
  }

  function pump() {
    if (!ready || !active || !context || !sources.length || reduce.matches || document.hidden) return;
    const wanted = wantedFrames();
    for (const [index, frame] of frames) {
      if (index === 0 || wanted.includes(index)) continue;
      frame.close?.();
      frames.delete(index);
    }
    for (const index of wanted) {
      if (frames.has(index) || failures.has(index) || decoding.has(index)) continue;
      if (encoded.has(index) && decoding.size < 2) decode(index);
      if (!encoded.has(index) && !downloads.has(index) && downloads.size < networkLimit) {
        download(index, 'high');
      }
    }
    // Keep one request slot free for a sudden jump to another part of the story.
    while (location.protocol !== 'file:' && downloads.size < networkLimit - 1 && background < sources.length) {
      const index = background++;
      if (!downloads.has(index) && !encoded.has(index) && !failures.has(index)) download(index, 'low');
    }
  }

  function draw(progress) {
    const position = progress * (sources.length - 1);
    let index = Math.floor(position);
    let mix = position - index;
    const next = frames.get(index + 1);
    let frame = frames.get(index);
    if (!frame) {
      if (painted || !next) return;
      frame = next;
      index++;
      mix = 0;
    }
    if (!next || mix <= .001) mix = 0;
    const rendered = index + mix;
    if (rendered === last) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.globalAlpha = 1 - mix;
    context.drawImage(frame, 0, 0);
    if (mix) {
      context.globalAlpha = mix;
      context.globalCompositeOperation = 'lighter';
      context.drawImage(next, 0, 0);
      context.globalCompositeOperation = 'source-over';
    }
    context.globalAlpha = 1;
    canvas.dataset.frame = String(index);
    last = rendered;
    painted = true;
    stage.classList.add('film-ready');
  }

  function schedule() {
    if (ready && !raf && !document.hidden) raf = requestAnimationFrame(tick);
  }

  function tick(time) {
    raf = 0;
    lenis?.raf(time);
    let moving = false;
    if (context && sources.length && active && !reduce.matches) {
      const progress = Math.max(0, Math.min(1, (scrollY - start) / travel));
      if (progress !== target) direction = Math.sign(progress - target);
      target = progress;
      const elapsed = Math.min(50, lastTime ? time - lastTime : 16.7);
      display += (target - display) * (1 - Math.exp(-elapsed / 36));
      if (Math.abs(target - display) < .0001) display = target;
      draw(display);
      pump();
      moving = display !== target;
    }
    lastTime = time;
    if (lenis?.isScrolling === 'smooth' || moving) schedule();
  }

  function setupMotion() {
    lenis?.destroy();
    lenis = !reduce.matches && window.Lenis ? new window.Lenis({
      autoRaf: false, lerp: .11, wheelMultiplier: 1, smoothWheel: true,
      syncTouch: false, anchors: true, allowNestedScroll: true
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
    if (!reduce.matches && frames.has(0)) draw(0);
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
      lastTime = 0;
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
    lastTime = 0;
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
