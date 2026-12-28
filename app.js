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

document.querySelectorAll('.webcam').forEach(initialiseWebcam);

surfButtons.forEach((button) => button.addEventListener('click', () => setSurfForecast(button.dataset.surfMode)));

loadStatus();
setInterval(renderFreshness, 60_000);
setInterval(loadStatus, REFRESH_EVERY);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) loadStatus();
});
