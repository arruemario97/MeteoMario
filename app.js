const status = document.querySelector('#dashboard-updated');
const surfImage = document.querySelector('#surf-forecast-image');
const surfButtons = document.querySelectorAll('[data-surf-mode]');
const surfSection = surfImage?.closest('[data-source]');
const staleBanner = document.querySelector('#stale-banner');
// Hiru eguneratze huts egin ondoren jotzen da datua zaharkitutzat (15 minutuan behin eguneratzen da).
const STALE_AFTER = 45 * 60_000;
const REFRESH_EVERY = 5 * 60_000;
let captureStatus = null;
let captureVersion = null;

function versionedUrl(path) {
  const url = new URL(path, window.location.href);
  if (captureVersion) url.searchParams.set('updated', captureVersion);
  return url.toString();
}

function setImage(image, path) {
  const next = versionedUrl(path);
  if (image.src !== next) image.src = next;
}

function sourceDate(id) {
  const value = captureStatus?.sources ? captureStatus.sources[id]?.updatedAt : captureStatus?.updatedAt;
  const date = new Date(value ?? NaN);
  return Number.isFinite(date.getTime()) ? date : null;
}

function formatAge(milliseconds) {
  const minutes = Math.max(0, Math.floor(milliseconds / 60_000));
  if (minutes < 60) return `duela ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `duela ${hours} h` : `duela ${Math.floor(hours / 24)} egun`;
}

function renderFreshness() {
  if (!captureStatus) return;
  const stale = [];
  document.querySelectorAll('[data-source]').forEach((section) => {
    const note = section.querySelector('.source-status');
    const date = sourceDate(section.dataset.source);
    const age = date ? Date.now() - date.getTime() : Infinity;
    const isStale = age > STALE_AFTER;
    if (isStale) stale.push(section.dataset.name);
    section.classList.toggle('is-stale', isStale);
    note.hidden = false;
    if (!date) note.textContent = '⚠ Ez dago daturik';
    else note.textContent = isStale ? `⚠ Datu zaharkituak · ${formatAge(age)}` : `Eguneratuta ${formatAge(age)}`;
  });
  staleBanner.hidden = stale.length === 0;
  const message = `⚠ Kontuz, datu zaharkituak: ${stale.join(', ')}`;
  if (stale.length && staleBanner.textContent !== message) staleBanner.textContent = message;
}

function setSurfForecast(mode) {
  if (!surfImage) return;
  const source = mode === 'sixDay' ? surfImage.dataset.sixDay : surfImage.dataset.hourly;
  setImage(surfImage, source);
  surfSection.dataset.source = mode === 'sixDay' ? 'surfSixDay' : 'surfHourly';
  surfImage.alt = mode === 'sixDay' ? 'Zurriolako 16 eguneko surf-iragarpena' : 'Zurriolako orduz orduko surf-iragarpena';
  surfButtons.forEach((button) => {
    const active = button.dataset.surfMode === mode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  renderFreshness();
}

async function loadStatus() {
  try {
    const response = await fetch('assets/captures/status.json', { cache: 'no-store' });
    const data = await response.json();
    const { updatedAt } = data;
    const date = new Date(updatedAt);
    if (!response.ok || !updatedAt || !Number.isFinite(date.getTime())) throw new Error();
    captureStatus = data;
    captureVersion = date.getTime();
    const formatted = new Intl.DateTimeFormat('eu-ES', {
      dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Madrid',
    }).format(date);
    status.textContent = `Azken eguneratzea: ${formatted}`;
    document.querySelectorAll('.capture-card img').forEach((image) => {
      if (image !== surfImage) setImage(image, image.getAttribute('src'));
    });
    setSurfForecast(document.querySelector('[data-surf-mode].is-active')?.dataset.surfMode ?? 'hourly');
  } catch {
    if (captureStatus) renderFreshness();
    else status.textContent = 'Ezin izan da eguneratze-egoera kargatu';
  }
}

function playWebcam(video) {
  if (video.hidden) return;
  video.play().catch(() => {});
}

function initialiseWebcam(video) {
  const source = video.dataset.stream;
  video.addEventListener('canplay', () => playWebcam(video));

  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = source;
    video.load();
    playWebcam(video);
  } else if (window.Hls?.isSupported()) {
    const hls = new Hls({ lowLatencyMode: true });
    hls.loadSource(source);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => playWebcam(video));
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
      else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
      else {
        hls.destroy();
        setTimeout(() => initialiseWebcam(video), 2_000);
      }
    });
  }
}

document.querySelectorAll('.webcam[data-stream]').forEach(initialiseWebcam);

const ondarreta = {
  live: document.querySelector('#ondarreta-live'),
  clip: document.querySelector('#ondarreta-clip'),
  caption: document.querySelector('#ondarreta-caption'),
  toggle: document.querySelector('#ondarreta-switch'),
  view: 'live',
  clips: {},
};

function renderOndarreta() {
  const selected = ondarreta.clips[ondarreta.view];
  if (!selected) ondarreta.view = 'live';
  const live = ondarreta.view === 'live';
  ondarreta.toggle.querySelectorAll('button').forEach((button) => {
    const active = button.dataset.view === ondarreta.view;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
    button.disabled = button.dataset.view !== 'live' && !ondarreta.clips[button.dataset.view];
  });
  const changed = ondarreta.live.hidden === live;
  ondarreta.live.hidden = !live;
  ondarreta.clip.hidden = live;
  ondarreta.caption.hidden = live;
  if (live) {
    ondarreta.clip.pause();
    if (changed) playWebcam(ondarreta.live);
    return;
  }
  ondarreta.live.pause();
  const last = new Date(selected.clips.at(-1).at);
  const url = new URL(`assets/clips/${selected.video}`, window.location.href);
  url.searchParams.set('updated', last.getTime());
  const switched = ondarreta.shown !== ondarreta.view;
  // Ikusten ari den bideoa ez da eteten: bertsio berria amaitzean kargatzen da.
  if (ondarreta.clip.src !== url.href && (changed || switched || ondarreta.clip.ended)) {
    ondarreta.clip.src = url.href;
    ondarreta.shown = ondarreta.view;
    ondarreta.playing = selected.clips;
    playWebcam(ondarreta.clip);
  } else if (changed || ondarreta.clip.ended) playWebcam(ondarreta.clip);
  const time = new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
  const age = Date.now() - new Date(ondarreta.playing.at(-1).at).getTime();
  ondarreta.caption.textContent = `Grabatutako zatiak: ${ondarreta.playing.map(({ at }) => time.format(new Date(at))).join(' · ')} (azkena ${formatAge(age)})`;
  ondarreta.caption.classList.toggle('is-old', age > STALE_AFTER);
}

async function loadClips() {
  try {
    const response = await fetch('assets/clips/clips.json', { cache: 'no-store' });
    if (!response.ok) return;
    ondarreta.clips = await response.json();
    ondarreta.toggle.hidden = Object.keys(ondarreta.clips).length === 0;
    renderOndarreta();
  } catch {
    // Bideorik gabe, zuzeneko kamerak berdin jarraitzen du.
  }
}

ondarreta.clip.addEventListener('ended', renderOndarreta);
ondarreta.toggle.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-view]');
  if (!button) return;
  ondarreta.view = button.dataset.view;
  renderOndarreta();
});

surfButtons.forEach((button) => button.addEventListener('click', () => setSurfForecast(button.dataset.surfMode)));

// Zuzeneko sarbidetik irekitzean nabigatzaileak ez du birkargatzeko botoirik.
// Lehenik konexioa egiaztatzen da: konexiorik gabe birkargatuz gero, aplikazioa hutsik geratuko litzateke.
const reloadButton = document.querySelector('#reload');
const reloadLabel = reloadButton.querySelector('span');
reloadButton.addEventListener('click', async () => {
  reloadButton.disabled = true;
  reloadButton.classList.add('is-loading');
  reloadLabel.textContent = 'Eguneratzen…';
  try {
    const response = await fetch(window.location.href, { cache: 'reload', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error();
    window.location.reload();
  } catch {
    reloadLabel.textContent = 'Konexiorik ez';
    setTimeout(() => { reloadLabel.textContent = 'Eguneratu'; }, 4_000);
    reloadButton.disabled = false;
    reloadButton.classList.remove('is-loading');
  }
});

loadStatus();
loadClips();
setInterval(renderFreshness, 60_000);
setInterval(loadStatus, REFRESH_EVERY);
setInterval(loadClips, REFRESH_EVERY);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  loadStatus();
  loadClips();
});
