import { chromium } from 'playwright';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { fetchPublished } from './published.mjs';

const output = 'assets/captures';
const captures = 'assets/captures/.staging';
const sourceTimeout = 120_000;
const retryBudget = 6 * 60_000;
const weatherUrl = 'https://weather.com/es-ES/es/gipuzkoa/city/san-sebastian';
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
// Página de la fuente que se está capturando; cada fuente estrena la suya.
let page;

async function newPage() {
  const created = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  await created.setExtraHTTPHeaders({ 'Accept-Language': 'es-ES,es;q=0.9' });
  await created.route('**://cmp.inmobi.com/**', (route) => route.abort());
  await created.route('**://securityannex.net/**', (route) => route.abort());
  return created;
}

async function open(url) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: 'commit', timeout: 45_000 });
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(attempt * 1_000);
    }
  }
  if (lastError) throw lastError;
  await page.waitForTimeout(5_000);
  await page.waitForTimeout(1_000);
}

async function capture(selector, filename) {
  await captureLocator(page.locator(selector).first(), filename);
}

async function captureLocator(target, filename) {
  await target.waitFor({ state: 'visible', timeout: 20_000 });
  await target.screenshot({ path: `${captures}/${filename}`, animations: 'disabled' });
}

async function captureClip(selector, filename, height) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`No se pudo ver el bloque ${selector}`);
  await page.screenshot({
    path: `${captures}/${filename}`,
    clip: { x: 0, y: Math.max(0, box.y), width: 1440, height },
    animations: 'disabled',
  });
}

async function captureFixed(filename, y, height) {
  await page.screenshot({
    path: `${captures}/${filename}`,
    clip: { x: 0, y, width: 1440, height },
    animations: 'disabled',
  });
}

async function captureFrom(selector, filename, height) {
  const target = page.locator(selector).first();
  await target.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(250);
  const box = await target.boundingBox();
  if (!box) throw new Error(`No se pudo ver el bloque ${selector}`);
  await page.screenshot({
    path: `${captures}/${filename}`,
    clip: { x: 0, y: box.y, width: 1440, height },
    animations: 'disabled',
  });
}

async function captureSurfForecast(url, filename) {
  await open(url);
  const table = page.locator('.forecast-table__table--content').first();
  const unitsButton = table.locator('.switch-units--table');
  await unitsButton.click();
  const metric = page.locator('input[name="units"][value="Metric"]:visible');
  await metric.waitFor({ state: 'visible' });
  if (!(await metric.isChecked())) await metric.locator('xpath=..').click();
  if (await metric.isVisible()) await unitsButton.click();
  await metric.waitFor({ state: 'hidden' });

  // Keep Surf-Forecast's native metre labels and scale in metric mode.
  await table.evaluate((element) => {
    const swellUnit = element.querySelector('.forecast-table__header-container--swell .heightu');
    const tideUnit = element.querySelector('.tide-time__units');
    const wind = element.querySelector('.forecast-table__header-container--wind');
    if (
      swellUnit?.textContent.trim() !== 'm' ||
      (tideUnit && tideUnit.textContent.trim() !== 'm') ||
      !wind?.textContent.includes('km/h')
    ) {
      throw new Error('Surf-Forecast did not render the forecast in metres and km/h');
    }
  });

  const start = table.locator('.forecast-table-days__container').first();
  const lowTideRow = table.locator('.forecast-table__header-container--low-tide').locator('xpath=ancestor::tr');
  await start.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await table.locator('.forecast-table__scale').evaluate((image) => image.decode());
  const startBox = await start.boundingBox();
  const tableBox = await table.boundingBox();
  const tideBox = await lowTideRow.boundingBox();
  if (!startBox || !tableBox || !tideBox) throw new Error('No se pudo localizar la tabla de Surf-Forecast');
  const height = Math.ceil(tideBox.y + tideBox.height + 1 - startBox.y);
  if (startBox.y + height > page.viewportSize().height) {
    throw new Error('La fila de marea baja queda fuera de la captura de Surf-Forecast');
  }
  await page.screenshot({
    path: `${captures}/${filename}`,
    clip: { x: tableBox.x, y: startBox.y, width: tableBox.width, height },
    animations: 'disabled',
  });
}

async function setWeatherMetric(metricReading) {
  const consent = page.locator('iframe[title="SP Consent Message"]');
  await consent.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => {});
  if (await consent.isVisible()) {
    await consent.contentFrame().getByRole('button', { name: 'Rechazar todo', exact: true }).click();
  }

  const settings = page.getByTestId('header-settings-button');
  const metric = page.getByRole('radio', { name: '°C', exact: true });
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      if (!(await metric.isVisible())) await settings.click({ timeout: 8_000 });
      if ((await metric.getAttribute('aria-checked', { timeout: 5_000 })) !== 'true') {
        await metric.dispatchEvent('click', {}, { timeout: 5_000 });
      }
      await metricReading.waitFor({ state: 'visible', timeout: 12_000 });
      if (await metric.isVisible()) await settings.click({ timeout: 5_000 });
      await metric.waitFor({ state: 'hidden', timeout: 5_000 });
      return;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

async function captureWeatherHourly() {
  await page.setViewportSize({ width: 3800, height: 1250 });
  await open(`${weatherUrl}/today`);

  const scroller = page.locator('main [data-scroll-container="true"]').filter({
    has: page.getByText('Ahora', { exact: true }),
  }).first();
  const chart = scroller.locator('..');
  await chart.waitFor({ state: 'visible' });
  await setWeatherMetric(page.locator('main').getByText(/\d+\s*km\/h/).first());
  await chart.evaluate((element) => {
    const scroll = element.querySelector('[data-scroll-container="true"]');
    const style = getComputedStyle(scroll);
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const contentWidth = scroll.firstElementChild.offsetWidth + padding;
    // Expand the carousel to its native content width for a single panoramic capture.
    element.style.width = `${contentWidth + element.offsetWidth - element.clientWidth}px`;
    element.querySelectorAll(':scope > button').forEach((button) => { button.style.display = 'none'; });
    scroll.scrollLeft = 0;
  });
  if (await scroller.evaluate((element) => element.scrollWidth > element.clientWidth + 1)) {
    throw new Error('Parte de la previsión horaria queda fuera de la captura');
  }
  await captureLocator(chart, 'weather-hourly.png');
}

async function captureWeatherDaily() {
  await page.setViewportSize({ width: 1400, height: 1250 });
  await open(`${weatherUrl}/tenday`);

  const forecast = page.getByTestId('daily-forecast');
  const header = forecast.getByText('Día', { exact: true }).locator('xpath=../..');
  const days = forecast.locator('h3 > button[aria-expanded]');
  await days.first().waitFor({ state: 'visible' });
  await setWeatherMetric(days.first().getByText(/\d+\s*km\/h/));

  const lastDay = days.last().locator('xpath=../..');
  const headerBox = await header.boundingBox();
  const lastBox = await lastDay.boundingBox();
  if (!headerBox || !lastBox) throw new Error('No se encontró la tabla de previsión diaria');
  const scrollY = await page.evaluate(() => window.scrollY);
  await page.screenshot({
    path: `${captures}/weather-ten-day.png`,
    fullPage: true,
    clip: {
      x: headerBox.x,
      y: headerBox.y + scrollY,
      width: headerBox.width,
      height: lastBox.y + lastBox.height - headerBox.y,
    },
    animations: 'disabled',
  });
  console.log(`Weather.com: ${await days.count()} días capturados.`);
}

async function captureCroppedElement(selector, filename, height) {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded();
  const originalStyle = await target.getAttribute('style');
  await target.evaluate((element, cropHeight) => {
    element.style.height = `${cropHeight}px`;
    element.style.overflow = 'hidden';
  }, height);
  try {
    await captureLocator(target, filename);
  } finally {
    if (originalStyle === null) await target.evaluate((element) => element.removeAttribute('style'));
    else await target.setAttribute('style', originalStyle);
  }
}

// No se captura ninguna imagen: tides.js dibuja la gráfica con estos horarios.
async function captureTides() {
  await open('https://tablademareas.com/es/guipuzcoa/san-sebastian');
  const days = await page.evaluate(() => {
    const minutes = (text) => {
      const match = text?.match(/(\d{1,2}):(\d{2})/);
      return match ? Number(match[1]) * 60 + Number(match[2]) : null;
    };
    const found = new Map();
    for (const row of document.querySelectorAll('tr.tabla_mareas_fila[onclick*="Day("]')) {
      const date = row.getAttribute('onclick').match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
      const tides = [...row.querySelectorAll('.tabla_mareas_marea')].flatMap((cell) => {
        const at = minutes(cell.querySelector('.tabla_mareas_marea_hora')?.textContent);
        const height = parseFloat(cell.querySelector('.tabla_mareas_marea_altura_numero')?.textContent.replace(',', '.'));
        if (at === null || !Number.isFinite(height)) return [];
        return [{ minutes: at, height, type: cell.querySelector('.tabla_mareas_marea_pleamar') ? 'high' : 'low' }];
      });
      if (!date || !tides.length) continue;
      const [, year, month, day] = date;
      found.set(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`, {
        sunrise: minutes(row.querySelector('.tabla_mareas_salida_puesta_sol_salida')?.textContent),
        sunset: minutes(row.querySelector('.tabla_mareas_salida_puesta_sol_puesta')?.textContent),
        coefficient: parseInt(row.querySelector('.tabla_mareas_coeficiente_numero')?.textContent, 10) || null,
        level: row.querySelector('.tabla_mareas_coeficiente_altura')?.textContent.trim() ?? null,
        tides,
      });
    }
    // La gráfica de hoy añade la última marea de ayer y la primera de mañana, útiles a fin de mes.
    const today = typeof JS_FECHA_ACTUAL === 'string' ? decodeURIComponent(JS_FECHA_ACTUAL).slice(0, 10) : null;
    if (today && typeof gm !== 'undefined' && gm.mareas_x?.length > 2) {
      const shift = (amount) => new Date(Date.parse(`${today}T12:00:00Z`) + amount * 86_400_000).toISOString().slice(0, 10);
      const last = gm.mareas_x.length - 1;
      for (const [index, date] of [[0, shift(-1)], [last, shift(1)]]) {
        if (found.has(date)) continue;
        const height = gm.mareas_y[index];
        found.set(date, { partial: true, tides: [{ minutes: gm.mareas_x[index], height, type: height > gm.mareas_y[index ? index - 1 : 1] ? 'high' : 'low' }] });
      }
      if (found.has(today)) found.get(today).coefficientLater = gm.coef_medio || null;
    }
    return [...found].map(([date, day]) => ({ date, ...day })).sort((a, b) => a.date.localeCompare(b.date));
  });

  const madridDay = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Madrid' });
  const today = madridDay.format(new Date());
  const current = days.find(({ date }) => date === today);
  if (!current || current.partial || current.tides.length < 3 || !current.sunrise || !current.sunset) {
    throw new Error('La tabla de mareas no trae los horarios de hoy');
  }
  const from = madridDay.format(Date.now() - 2 * 86_400_000);
  await writeFile(`${captures}/tides.json`, JSON.stringify({ days: days.filter(({ date }) => date >= from).slice(0, 12) }));
}

async function captureWindguru() {
  await page.setViewportSize({ width: 3300, height: 1200 });
  await open('https://www.windguru.cz/48687');
  await capture('#tabid_0_content_div', 'windguru.png');
}

const surfForecast = 'https://es.surf-forecast.com/breaks/Zurriola-hondartza/forecasts/latest';

async function captureSurf(url, filename) {
  await page.setViewportSize({ width: 1600, height: 1280 });
  await captureSurfForecast(url, filename);
}

// Altura (m) y energía (kJ) cada 3 horas, para las franjas de Tenis y Picoloro.
async function captureSurfHourly() {
  await captureSurf(surfForecast, 'surf-hourly.png');
  const waves = await page.locator('.forecast-table__table--content').first().evaluate((table) => {
    const cells = (row) => [...table.querySelectorAll(`tr[data-row="${row}"] td`)];
    const dates = cells('days').flatMap((cell) => Array(cell.colSpan).fill(cell.dataset.date));
    const heights = cells('swell').map((cell) => parseFloat(cell.querySelector('.swell-icon__val')?.textContent));
    const energies = cells('wave-energy').map((cell) => parseFloat(cell.textContent));
    return cells('time').map((cell, i) => ({ date: dates[i], hour: Number(cell.dataset.hour), height: heights[i], energy: energies[i] }));
  });
  const valid = waves.filter(({ date, hour, height, energy }) =>
    /^\d{4}-\d{2}-\d{2}$/.test(date) && [hour, height, energy].every(Number.isFinite));
  if (valid.length < 8) throw new Error('Surf-Forecast no trae la altura y la energía por horas');
  await writeFile(`${captures}/surf.json`, JSON.stringify({ waves: valid }));
}

// Los identificadores coinciden con los atributos data-source de index.html.
const sources = [
  { id: 'tides', files: ['tides.json'], run: captureTides },
  { id: 'windguru', files: ['windguru.png'], run: captureWindguru },
  { id: 'surfHourly', files: ['surf-hourly.png', 'surf.json'], run: captureSurfHourly },
  { id: 'surfSixDay', files: ['surf-six-day.png'], run: () => captureSurf(`${surfForecast}/six_day`, 'surf-six-day.png') },
  { id: 'weatherHourly', files: ['weather-hourly.png'], run: captureWeatherHourly },
  { id: 'weatherDaily', files: ['weather-ten-day.png'], run: captureWeatherDaily },
];

async function attempt(source) {
  page = await newPage();
  const current = page;
  let timedOut = false;
  // Cerrar la página interrumpe cualquier espera pendiente de esta fuente.
  const timer = setTimeout(() => { timedOut = true; current.close().catch(() => {}); }, sourceTimeout);
  try {
    await source.run();
  } catch (error) {
    throw timedOut ? new Error(`Superados ${sourceTimeout / 1000} s`) : error;
  } finally {
    clearTimeout(timer);
    await current.close().catch(() => {});
  }
  // Solo se sustituyen las imágenes cuando la fuente se ha capturado completa.
  for (const file of source.files) await rename(`${captures}/${file}`, `${output}/${file}`);
}

// Las capturas no se guardan en git: si una fuente falla se reutiliza lo ya publicado.
// Un error de red aquí detiene la publicación, para no sustituir la web por otra incompleta.
async function restorePublished(source, previous) {
  const images = await Promise.all(source.files.map((file) => fetchPublished(`${output}/${file}`)));
  if (images.every((image) => image === null)) return null;
  await Promise.all(source.files.map((file, index) => images[index] && writeFile(`${output}/${file}`, images[index])));
  return previous?.sources?.[source.id]?.updatedAt ?? previous?.updatedAt ?? null;
}

const startedAt = Date.now();
const results = {};
const failed = [];

try {
  await rm(captures, { recursive: true, force: true });
  await mkdir(captures, { recursive: true });

  for (const source of sources) {
    for (let tries = 1; tries <= 2; tries += 1) {
      try {
        await attempt(source);
        results[source.id] = { updatedAt: new Date().toISOString(), ok: true };
        console.log(`${source.id}: capturada.`);
        break;
      } catch (error) {
        const retry = tries === 1 && Date.now() - startedAt < retryBudget;
        console.log(`::warning title=${source.id}::${error.message.split('\n')[0]}${retry ? ' (se reintenta)' : ''}`);
        if (!retry) { failed.push(source); break; }
      }
    }
  }
} finally {
  await browser.close();
  await rm(captures, { recursive: true, force: true });
}

if (failed.length) {
  const published = await fetchPublished(`${output}/status.json`);
  const previous = published && JSON.parse(published.toString('utf8'));
  for (const source of failed) {
    results[source.id] = { updatedAt: await restorePublished(source, previous), ok: false };
    console.log(`${source.id}: se mantiene la captura de ${results[source.id].updatedAt ?? '(ninguna)'}.`);
  }
}

await writeFile(`${output}/status.json`, JSON.stringify({ updatedAt: new Date().toISOString(), sources: results }));
