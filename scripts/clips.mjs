// Graba una vuelta de la cámara de Ondarreta, recorta un fragmento de cada extremo
// y lo une a los anteriores para formar los vídeos Tenis (izquierda) y Picoloro (derecha).
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fetchPublished } from './published.mjs';

const run = promisify(execFile);
const ffmpeg = process.env.FFMPEG ?? 'ffmpeg';
const stream = 'https://58f14c0895a20.streamlock.net/camaramar/GIP_ondarreta_169.stream/';
const output = 'assets/clips';
// La vuelta dura unos 211 s; el margen asegura ver enteros los dos extremos.
const recordFor = 245_000;
const clipSeconds = 10;
const settleSeconds = 2;
const maxClips = 5;
const maxClipAge = 2 * 3_600_000;
const width = 96;
const height = 54;
const minScore = 0.35;
const views = {
  tenis: ['tenis-1.png', 'tenis-2.png'],
  picoloro: ['picoloro-1.png'],
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

const entries = (playlist) => playlist.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));

// El servidor caduca las sesiones a menudo: al fallar se pide una lista nueva y se sigue.
async function record(directory) {
  const segments = [];
  const seen = new Set();
  const end = Date.now() + recordFor;
  let list = null;
  while (Date.now() < end) {
    try {
      if (!list) {
        const master = new URL('playlist.m3u8', stream);
        list = new URL(entries(await (await get(master)).text())[0], master);
      }
      for (const entry of entries(await (await get(list)).text())) {
        const number = Number(entry.match(/_(\d+)\.ts/)?.[1]);
        if (seen.has(number)) continue;
        const data = Buffer.from(await (await get(new URL(entry, list))).arrayBuffer());
        seen.add(number);
        segments.push({ number, data, at: Date.now() });
      }
    } catch (error) {
      console.log(`Reconectando con la cámara (${error.message}).`);
      list = null;
    }
    await wait(3_000);
  }
  // Un salto en la numeración es un corte: cada tramo seguido se analiza por separado.
  const stretches = [];
  for (const segment of segments) {
    const last = stretches.at(-1);
    if (last && segment.number === last.at(-1).number + 1) last.push(segment);
    else stretches.push([segment]);
  }
  return Promise.all(stretches.map(async (stretch, index) => {
    const file = join(directory, `tramo-${index}.ts`);
    await writeFile(file, Buffer.concat(stretch.map(({ data }) => data)));
    return { file, endedAt: stretch.at(-1).at };
  }));
}

// Fotogramas en gris y muy reducidos: uno por segundo en los vídeos.
async function frames(file, rate = 'fps=1,') {
  const { stdout } = await run(ffmpeg, [
    '-loglevel', 'error', '-i', file, '-vf', `${rate}scale=${width}:${height},format=gray`, '-f', 'rawvideo', '-',
  ], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  const size = width * height;
  return Array.from({ length: Math.floor(stdout.length / size) }, (_, i) => outline(stdout.subarray(i * size, (i + 1) * size)));
}

// Compara contornos y no brillo, para depender menos de la luz. Se ignoran los rótulos.
function outline(pixels) {
  const values = [];
  for (let y = 7; y < height - 6; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const dx = pixels[i + 1] - pixels[i - 1];
      const dy = pixels[i + width] - pixels[i - width];
      values.push(Math.sqrt(Math.hypot(dx, dy)));
    }
  }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const centred = values.map((value) => value - mean);
  const norm = Math.hypot(...centred) || 1;
  return centred.map((value) => value / norm);
}

const similarity = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

// Busca el último tramo en que la cámara está quieta en ese encuadre el tiempo suficiente.
function findStay(sequence, references) {
  const needed = settleSeconds + clipSeconds + 1;
  let best = null;
  for (const reference of references) {
    let start = null;
    for (let i = 0; i <= sequence.length; i += 1) {
      const matches = i < sequence.length && similarity(sequence[i], reference) >= minScore;
      if (matches && start === null) start = i;
      if (!matches && start !== null) {
        if (i - start >= needed && (!best || start > best.start)) best = { start, length: i - start };
        start = null;
      }
    }
  }
  return best;
}

async function newClips(directory) {
  const stretches = await record(directory);
  const found = {};
  const references = {};
  for (const [view, files] of Object.entries(views)) {
    references[view] = (await Promise.all(files.map((file) => frames(join(import.meta.dirname, 'views', file), '')))).flat();
  }
  if (Object.values(references).some((list) => !list.length)) throw new Error('Faltan imágenes de referencia');
  for (const { file, endedAt } of stretches) {
    const sequence = await frames(file);
    if (process.env.DEBUG_CLIPS) {
      for (const view of Object.keys(views)) {
        console.log(view, sequence.map((frame) => Math.max(...references[view].map((r) => similarity(frame, r))).toFixed(2)).join(' '));
      }
    }
    for (const view of Object.keys(views)) {
      const stay = findStay(sequence, references[view]);
      if (!stay) continue;
      const at = new Date(endedAt - (sequence.length - stay.start) * 1_000);
      const name = `${view}-${at.getTime()}.mp4`;
      await run(ffmpeg, [
        '-loglevel', 'error', '-y', '-i', file, '-ss', String(stay.start + settleSeconds), '-t', String(clipSeconds),
        '-an', '-vf', 'fps=15,scale=1280:720,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '27',
        '-profile:v', 'high', '-g', '30', '-video_track_timescale', '15360', '-movflags', '+faststart', `${output}/${name}`,
      ]);
      found[view] = { file: name, at: at.toISOString() };
    }
  }
  return found;
}

const directory = await mkdtemp(join(tmpdir(), 'ondarreta-'));
let fresh = {};
try {
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  try {
    fresh = await newClips(directory);
  } catch (error) {
    console.log(`::warning title=Ondarreta::${error.message.split('\n')[0]}`);
  }

  const published = await fetchPublished(`${output}/clips.json`);
  const previous = published ? JSON.parse(published.toString('utf8')) : {};
  const manifest = {};
  for (const view of Object.keys(views)) {
    let clips = previous[view]?.clips ?? [];
    if (fresh[view]) {
      clips = clips.filter(({ at }) => Date.now() - new Date(at) < maxClipAge).slice(1 - maxClips);
    } else {
      console.log(`::warning title=${view}::Sin fragmento nuevo; se mantienen los anteriores.`);
    }
    const kept = [];
    for (const clip of clips) {
      const data = await fetchPublished(`${output}/${clip.file}`);
      if (!data) continue;
      await writeFile(`${output}/${clip.file}`, data);
      kept.push(clip);
    }
    if (fresh[view]) kept.push(fresh[view]);
    if (!kept.length) continue;

    const list = join(directory, `${view}.txt`);
    const base = process.cwd().replaceAll('\\', '/');
    await writeFile(list, kept.map(({ file }) => `file '${base}/${output}/${file}'`).join('\n'));
    try {
      await run(ffmpeg, [
        '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list,
        '-c', 'copy', '-movflags', '+faststart', `${output}/${view}.mp4`,
      ]);
    } catch (error) {
      console.log(`::warning title=${view}::${error.message.split('\n')[0]}`);
      continue;
    }
    manifest[view] = { video: `${view}.mp4`, clips: kept };
    console.log(`${view}: ${kept.length} fragmentos.`);
  }
  await writeFile(`${output}/clips.json`, JSON.stringify(manifest));
} finally {
  await rm(directory, { recursive: true, force: true });
}
