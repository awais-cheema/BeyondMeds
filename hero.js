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
  const context = canvas.getContext('2d', { alpha: true });
  const downloads = new Map();
  const encoded = new Map();
  const frames = new Map();
  const decoding = new Set();
  const failures = new Set();
  const connection = navigator.connection;
  const networkLimit = connection?.saveData || /2g|3g/.test(connection?.effectiveType || '') ? 2 : 4;
  const finishedPacks = new Set();
  const packDownloads = new Set();
  const openingCount = Math.min(sources.length, mobile ? 9 : 12);
  const bufferGoal = Math.ceil(sources.length * .7);
  const maxLoaderWait = 4500;
  const ahead = mobile ? 16 : 22;
  let ready = false, active = true, still = false;
  let start = 0, travel = 1, last = -1, target = 0, nextFrame = 0, raf = 0, lastTime = 0;
  let loaderTimer, openingImagePending = true;

  function measure() {
    start = story.getBoundingClientRect().top + scrollY;
    travel = Math.max(1, story.offsetHeight - stage.offsetHeight);
    updateTarget();
    schedule();
  }

  function updateTarget() {
    const progress = Math.max(0, Math.min(1, (scrollY - start) / travel));
    target = Math.round(progress * (sources.length - 1));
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
        encoded.set(index, blob.slice(offset, offset + length, 'image/avif'));
        offset += length;
      }
    } catch {
      // A missing pack falls back to its original individual AVIF files.
      for (const [index] of pack.entries) packFor.delete(index);
    } finally {
      clearTimeout(timeout);
      packDownloads.delete(pack);
      finishedPacks.add(pack);
      pump();
      schedule();
    }
  }

  function openingFrames() {
    const first = Math.max(0, Math.min(target, sources.length - openingCount));
    return Array.from({ length: openingCount }, (_, offset) => first + offset);
  }

  function wantedFrames() {
    if (!ready) return openingFrames();
    const current = last < 0 ? target : last;
    const direction = Math.sign(target - current) || 1;
    const indices = new Set([nextFrame, current, 0]);
    for (let offset = 1; offset <= ahead; offset++) {
      indices.add(current + offset * direction);
      if (offset <= 5) indices.add(current - offset * direction);
    }
    indices.add(target);
    indices.add(sources.length - 1);
    return [...indices].filter(index => index >= 0 && index < sources.length);
  }

  function updateLoader() {
    if (ready) return;
    const opening = wantedFrames();
    const warmed = opening.filter(index => frames.has(index)).length;
    let buffered = 0;
    while (buffered < sources.length && (encoded.has(buffered) || frames.has(buffered))) buffered++;
    const progress = Math.min(buffered / bufferGoal, warmed / opening.length);
    status.textContent = `${Math.min(100, Math.floor(progress * 100))}%`;
    loader.style.setProperty('--loaded', progress);
    if (buffered >= bufferGoal && warmed === opening.length) reveal();
  }

  function pump() {
    if (still || !context || !sources.length || reduce.matches || (ready && !active)) return;
    const wanted = wantedFrames();
    for (const [index, frame] of frames) {
      if (wanted.includes(index)) continue;
      frame.close?.();
      frames.delete(index);
    }
    const preferred = new Set();
    const limit = networkLimit;
    const candidates = ready ? wanted : new Set([
      ...wanted, ...Array.from({ length: bufferGoal }, (_, index) => index)
    ]);
    for (const index of candidates) {
      if (frames.has(index) || decoding.has(index) || failures.has(index)) continue;
      if (encoded.has(index)) {
        if (wanted.includes(index) && decoding.size < 3) decode(index);
      } else if (packFor.has(index)) {
        preferred.add(packFor.get(index));
      } else if (index === 0 && openingImagePending) {
        continue;
      } else if (!downloads.has(index) && downloads.size + packDownloads.size < limit) {
        download(index, 'high');
      }
    }

    // Read around the currently displayed frame first, then fill the remaining sequence.
    const queue = ready ? new Set([...preferred, ...packs]) : preferred;
    for (const pack of queue) {
      if (downloads.size + packDownloads.size >= limit) break;
      if (!finishedPacks.has(pack) && !packDownloads.has(pack)) {
        downloadPack(pack, preferred.has(pack) ? 'high' : 'low');
      }
    }
    updateLoader();
  }

  function draw(index) {
    if (index === last || !frames.has(index)) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(frames.get(index), 0, 0);
    canvas.dataset.frame = String(index);
    stage.classList.add('film-ready');
    last = index;
  }

  function schedule() {
    if (ready && !still && !reduce.matches && !raf && !document.hidden) {
      raf = requestAnimationFrame(tick);
    }
  }

  function tick(time) {
    raf = 0;
    updateTarget();
    if (!active) {
      lastTime = 0;
      return;
    }
    // Bring the frame sequence toward the scroll position without slowing the page itself.
    const elapsed = Math.min(34, lastTime ? time - lastTime : 16.7);
    lastTime = time;
    if (last < 0) {
      draw(target);
      if (last < 0) draw(0);
    }
    const distance = target - last;
    if (last < 0 || !distance) {
      lastTime = 0;
      nextFrame = target;
      pump();
      return;
    }
    const direction = Math.sign(distance);
    const step = Math.min(Math.abs(distance),
      Math.max(1, Math.round(Math.min(3, Math.abs(distance) * .2) * elapsed / 16.7)));
    const previous = last;
    nextFrame = previous + direction * step;
    while (nextFrame !== target && failures.has(nextFrame)) nextFrame += direction;
    for (let index = nextFrame; index !== previous; index -= direction) {
      if (!frames.has(index)) continue;
      draw(index);
      break;
    }
    pump();
    if (last !== target && last !== previous) schedule();
  }

  function reveal() {
    if (ready) return;
    ready = true;
    clearTimeout(loaderTimer);
    document.documentElement.classList.remove('hero-loading');
    main.inert = false;
    footer.inert = false;
    document.querySelector('.whatsapp-float-container')?.removeAttribute('inert');
    measure();
    draw(target);
    if (last < 0) draw(0);
    nextFrame = target;
    pump();
    loader.style.setProperty('--loaded', 1);
    status.textContent = '100%';
    loader.classList.add('is-ready');
    window.dispatchEvent(new Event('beyondmeds:hero-ready'));
    setTimeout(() => loader.remove(), 700);
  }

  function initialize() {
    measure();
    if (reduce.matches || !context || !sources.length) {
      still = true;
      reveal();
      return;
    }
    poster.decode().then(() => {
      if (still || reduce.matches || (poster.currentSrc || poster.src) !== sources[0]) return;
      const opening = document.createElement('canvas');
      opening.width = canvas.width;
      opening.height = canvas.height;
      opening.getContext('2d').drawImage(poster, 0, 0);
      if (!frames.has(0)) frames.set(0, opening);
    }).catch(() => {}).finally(() => {
      openingImagePending = false;
      pump();
      schedule();
    });
    loaderTimer = setTimeout(reveal, maxLoaderWait);
    pump();
  }

  canvas.width = mobile ? 622 : 910;
  canvas.height = mobile ? 525 : 768;
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      active = entry.isIntersecting;
      if (!active && ready && !still && !reduce.matches && entry.boundingClientRect.bottom <= 0) {
        draw(sources.length - 1);
      }
      if (active) {
        pump();
        schedule();
      }
    }, { rootMargin: '150px' }).observe(story);
  }
  addEventListener('scroll', schedule, { passive: true });
  addEventListener('resize', measure, { passive: true });
  reduce.addEventListener('change', () => {
    if (reduce.matches && !ready) {
      still = true;
      reveal();
    }
    stage.classList.toggle('film-ready', last >= 0 && !reduce.matches);
    schedule();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else {
      pump();
      schedule();
    }
  });
  document.documentElement.classList.add('hero-loading');
  main.inert = true;
  footer.inert = true;
  document.querySelector('.whatsapp-float-container')?.setAttribute('inert', '');
  initialize();
})();
