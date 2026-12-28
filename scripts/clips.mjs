// Graba la cámara de Ondarreta entre una actualización y la siguiente, recorta cada pase
// por los extremos y forma los vídeos Tenis (izquierda) y Picoloro (derecha).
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
const recording = 'grabacion';
// La cámara tarda unos 211 s en dar una vuelta. Se graba hasta GRABAR_HASTA (segundos Unix).
const recordUntil = process.env.GRABAR_HASTA ? Number(process.env.GRABAR_HASTA) * 1_000 : Date.now() + 245_000;
const clipSeconds = 12;
const settleSeconds = 2;
const maxClips = 5;
const maxClipAge = 45 * 60_000;
const width = 96;
const height = 54;
const minScore = 0.35;
const views = {
  tenis: ['tenis-1.png', 'tenis-2.png'],
  picoloro: ['picoloro-1.png'],
};
// Zona que se amplía en cada vista (ancho:alto:x:y, sobre los 1280x720 de la cámara).
const crops = { picoloro: '256:144:724:234' };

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
  let list = null;
  while (Date.now() < recordUntil) {
    try {
      if (!list) {
        const master = new URL('playlist.m3u8', stream);
        list = new URL(entries(await (await get(master)).text())[0], master);
      }
      for (const entry of entries(await (await get(list)).text())) {
        const number = Number(entry.match(/_(\d+)\.ts/)?.[1]);
        // Si la emisión se reinicia, la numeración vuelve a empezar.
        if (number < (segments.at(-1)?.number ?? 0) - 10) seen.clear();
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

// Tramos en que la cámara está quieta en ese encuadre el tiempo suficiente.
function findStays(sequence, references) {
  const needed = settleSeconds + clipSeconds + 1;
  const matches = sequence.map((frame) => references.some((reference) => similarity(frame, reference) >= minScore));
  const stays = [];
  let start = null;
  for (let i = 0; i <= matches.length; i += 1) {
    if (matches[i] && start === null) start = i;
    if (!matches[i] && start !== null) {
      if (i - start >= needed) stays.push({ start });
      start = null;
    }
  }
  return stays;
}

// "grabar": recorta todos los pases vistos y los deja en la carpeta grabacion/.
async function recordClips(directory) {
  const references = {};
  for (const [view, files] of Object.entries(views)) {
    references[view] = (await Promise.all(files.map((file) => frames(join(import.meta.dirname, 'views', file), '')))).flat();
    if (!references[view].length) throw new Error('Faltan imágenes de referencia');
  }
  await rm(recording, { recursive: true, force: true });
  await mkdir(recording, { recursive: true });
  const found = Object.fromEntries(Object.keys(views).map((view) => [view, []]));
  for (const { file, endedAt } of await record(directory)) {
    const sequence = await frames(file);
    // Todos los recortes salen de una sola lectura: saltar dentro del .ts no es exacto.
    const cuts = [];
    for (const view of Object.keys(views)) {
      const crop = crops[view] ? `crop=${crops[view]},` : '';
      for (const stay of findStays(sequence, references[view]).slice(-maxClips)) {
        const at = new Date(endedAt - (sequence.length - stay.start) * 1_000);
        const name = `${view}-${at.getTime()}.mp4`;
        cuts.push(
          '-ss', String(stay.start + settleSeconds), '-t', String(clipSeconds),
          '-an', '-vf', `fps=15,${crop}scale=1280:720:flags=lanczos,format=yuv420p`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '27',
          '-profile:v', 'high', '-g', '30', '-video_track_timescale', '15360', '-movflags', '+faststart', `${recording}/${name}`,
        );
        found[view].push({ file: name, at: at.toISOString() });
      }
    }
    if (cuts.length) await run(ffmpeg, ['-loglevel', 'error', '-y', '-i', file, ...cuts]);
  }
  await writeFile(`${recording}/clips.json`, JSON.stringify(found));
  for (const view of Object.keys(views)) console.log(`${view}: ${found[view].length} pases grabados.`);
}

// "publicar": une los pases nuevos a los ya publicados y conserva los últimos.
async function publishClips(directory) {
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  const fresh = await readFile(`${recording}/clips.json`, 'utf8').then(JSON.parse).catch(() => ({}));
  const published = await fetchPublished(`${output}/clips.json`);
  const previous = published ? JSON.parse(published.toString('utf8')) : {};
  const manifest = {};
  for (const view of Object.keys(views)) {
    const added = fresh[view] ?? [];
    let old = previous[view]?.clips ?? [];
    if (added.length) old = old.filter(({ at }) => Date.now() - new Date(at) < maxClipAge);
    else console.log(`::warning title=${view}::Sin pases nuevos; se mantienen los anteriores.`);
    const names = new Set(added.map(({ file }) => file));
    const selected = [...old.filter(({ file }) => !names.has(file)), ...added]
      .sort((a, b) => a.at.localeCompare(b.at)).slice(-maxClips);
    const kept = [];
    for (const clip of selected) {
      const data = names.has(clip.file)
        ? await readFile(`${recording}/${clip.file}`)
        : await fetchPublished(`${output}/${clip.file}`);
      if (!data) continue;
      await writeFile(`${output}/${clip.file}`, data);
      kept.push(clip);
    }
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
}

const modes = { grabar: recordClips, publicar: publishClips };
const mode = modes[process.argv[2]];
if (!mode) throw new Error('Uso: node scripts/clips.mjs grabar|publicar');
const directory = await mkdtemp(join(tmpdir(), 'ondarreta-'));
try {
  await mode(directory);
} finally {
  await rm(directory, { recursive: true, force: true });
}
