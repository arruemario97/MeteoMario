// Mareen atala: ordutegiak capture.mjs-ek jasotzen ditu eta grafikoa hemen marrazten da, uneko orduarekin.
(() => {
  const root = document.querySelector('#tides');
  if (!root) return;
  const part = (name) => root.querySelector(`[data-tide="${name}"]`);
  const chart = part('chart');
  const scroll = part('scroll');
  const buttons = root.querySelectorAll('[data-tide-day]');
  const zone = 'Europe/Madrid';
  const minute = 60_000;
  const limit = 2.6;
  const levels = { bajo: 'baxua', medio: 'ertaina', alto: 'altua', 'muy alto': 'oso altua' };
  let days = [];
  let extremes = [];
  let waves = [];
  let selected = 0;
  let pointed = null;
  let centred = null;

  // Bainatzeko marea-tarte lehenetsiak, metrotan. Bakoitzak bere gailuan alda ditzake.
  // Koefiziente ertaineko egunetako batezbestekoak dira (2026ko abenduko taula):
  //  - Picoloro: itsasgora baino 4 h eta 2 h lehenago (−0,50 eta +0,63 m); jaistean ere balio berak dira.
  // waves: olatuek gutxienez gainditu behar dutena (Surf-Forecast, Zurriola).
  //  - Tenis: itsasgoraren aurreko eta ondorengo ordu eta erdia (+0,85 m baino gorago).
  const spots = [
    { id: 'tenis', initial: 'T', defaults: [0.85, limit], waves: { height: 1.6, energy: 1000 } },
    { id: 'picoloro', initial: 'P', defaults: [-0.5, 0.6], waves: { height: 2, energy: 1000 } },
  ];
  for (const spot of spots) {
    spot.key = `meteomario-${spot.id}`;
    spot.nodes = {};
    root.querySelectorAll(`[data-spot="${spot.id}"] [data-spot-part]`).forEach((node) => { spot.nodes[node.dataset.spotPart] = node; });
    spot.range = readRange(spot);
  }

  function readRange(spot) {
    try {
      const saved = JSON.parse(localStorage.getItem(spot.key));
      if (Array.isArray(saved) && saved.length === 2 && saved.every(Number.isFinite) && saved[0] <= saved[1]) return saved;
    } catch {
      // Gordetakorik gabe, tarte lehenetsia.
    }
    return [...spot.defaults];
  }

  const clock = new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone });
  const isoDay = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zone });
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23', timeZone: zone,
  });
  const height = (value, digits = 1) => `${Math.abs(value) < 0.05 ? '' : value < 0 ? '−' : '+'}${Math.abs(value).toFixed(digits).replace('.', ',')} m`;

  // Donostiako ordua -> une zehatza, udako ordua kontuan hartuta.
  function toTime(date, minutes) {
    const guess = Date.parse(`${date}T00:00:00Z`) + minutes * minute;
    const p = Object.fromEntries(parts.formatToParts(guess).map(({ type, value }) => [type, Number(value)]));
    return guess - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - guess);
  }

  function shiftDay(date, amount) {
    return new Date(Date.parse(`${date}T12:00:00Z`) + amount * 1_440 * minute).toISOString().slice(0, 10);
  }

  // Itsasgora eta itsasbeheraren artean kosinu-kurba bat erabiltzen da.
  function levelAt(time) {
    const next = extremes.findIndex((extreme) => extreme.time > time);
    if (next < 1) return null;
    const from = extremes[next - 1];
    const to = extremes[next];
    const progress = (time - from.time) / (to.time - from.time);
    return from.height + (to.height - from.height) * (1 - Math.cos(Math.PI * progress)) / 2;
  }

  // Olatuen iragarpena 3 orduz behin dator; tarteko uneetan bi balioen artean kalkulatzen da.
  function wavesAt(time) {
    const next = waves.findIndex((wave) => wave.time >= time);
    if (next < 0) return null;
    const to = waves[next];
    if (to.time === time) return to;
    const from = waves[next - 1];
    if (!from || to.time - from.time > 4 * 60 * minute) return null;
    const progress = (time - from.time) / (to.time - from.time);
    return {
      height: from.height + (to.height - from.height) * progress,
      energy: from.energy + (to.energy - from.energy) * progress,
    };
  }

  // Egunez (eguna argitu eta ilundu bitartean) baldintza betetzen den tarteak.
  function daylightWindows(day, isGood) {
    const windows = [];
    const last = toTime(day.date, day.sunset);
    let open = null;
    for (let time = toTime(day.date, day.sunrise); time <= last; time += minute) {
      const good = isGood(time);
      if (good && open) open[1] = time;
      else if (good) windows.push(open = [time, time]);
      else open = null;
    }
    return windows.filter(([from, to]) => to - from >= 10 * minute);
  }

  function updateSpot(spot, day) {
    const tide = (time) => {
      const level = levelAt(time);
      return level !== null && level >= spot.range[0] && level <= spot.range[1];
    };
    const swell = (time) => {
      const wave = wavesAt(time);
      return wave !== null && wave.height > spot.waves.height && wave.energy > spot.waves.energy;
    };
    spot.tideWindows = daylightWindows(day, tide);
    spot.windows = daylightWindows(day, (time) => tide(time) && swell(time));
    // Marea egokia den bitarteko olatuak: azalpenerako.
    spot.samples = [];
    spot.missing = false;
    for (const [from, to] of spot.tideWindows) {
      for (let time = from; time <= to; time += 10 * minute) {
        const wave = wavesAt(time);
        if (wave) spot.samples.push(wave);
        else spot.missing = true;
      }
    }
  }

  const span = ([from, to]) => `${clock.format(from)}–${clock.format(to)}`;

  function describeRange([low, high]) {
    const exact = (value) => height(value, 2);
    if (high >= limit) return low <= -limit ? 'edozein' : `${exact(low)} edo gehiago`;
    return low <= -limit ? `${exact(high)} edo gutxiago` : `${exact(low)} – ${exact(high)}`;
  }

  function describeWaves({ samples, missing, waves: needed }) {
    const least = `behar dena: > ${String(needed.height).replace('.', ',')} m eta > ${needed.energy} kJ`;
    if (!samples.length) return missing ? `⚠ Olatuen daturik ez: marea bakarrik (${least})` : `Olatuak, ${least}`;
    const between = (key, digits, unit) => {
      const values = samples.map((sample) => sample[key]);
      const text = [Math.min(...values), Math.max(...values)].map((value) => value.toFixed(digits).replace('.', ','));
      return `${text[0] === text[1] ? text[0] : text.join('–')} ${unit}`;
    };
    return `Olatuak marea egokian: ${between('height', 1, 'm')} · ${between('energy', 0, 'kJ')} (${least})`;
  }

  function renderSwim(spot, now) {
    const { nodes, range, windows, tideWindows, samples } = spot;
    nodes.windows.textContent = windows.length ? windows.map(span).join('  ·  ') :
      !tideWindows.length ? 'Egunez ez dago marea egokirik' :
      samples.length ? 'Ez dago olatu nahikorik' : tideWindows.map(span).join('  ·  ');
    nodes.waves.textContent = describeWaves(spot);
    const current = windows.find(([from, to]) => now >= from && now <= to);
    const next = windows.find(([from]) => from > now);
    nodes.now.textContent = windows.length === 0 && samples.length ? `Marea egokia: ${tideWindows.map(span).join(' · ')}` :
      selected !== 0 ? '' :
      current ? `✓ Orain egokia, ${clock.format(current[1])} arte` :
      next ? `Hurrengoa ${duration(next[0] - now)} barru` : windows.length ? 'Gaurkoak amaitu dira' : '';
    nodes.range.textContent = describeRange(range);
    [nodes.min.value, nodes.max.value] = range;
  }

  function svg(name, attributes = {}, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, value));
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function duration(milliseconds) {
    const total = Math.max(0, Math.round(milliseconds / minute));
    const hours = Math.floor(total / 60);
    return hours ? `${hours} h ${total % 60} min` : `${total} min`;
  }

  function renderNow(now) {
    const level = levelAt(now);
    const next = extremes.find(({ time }) => time > now);
    part('level').textContent = level === null ? '–' : height(level);
    part('trend').textContent = !next || level === null ? '' : next.type === 'high' ? '↑ Igotzen' : '↓ Jaisten';
    part('next').textContent = !next ? '' :
      `${next.type === 'high' ? 'Itsasgora' : 'Itsasbehera'} ${clock.format(next.time)} · ${duration(next.time - now)} barru`;
  }

  function renderDay(day, tides) {
    const later = day.coefficientLater && day.coefficientLater !== day.coefficient ? ` → ${day.coefficientLater}` : '';
    part('coefficient').textContent = day.coefficient ? `${day.coefficient}${later}` : '–';
    part('coefficient-level').textContent = levels[day.level] ?? '';
    part('sun').textContent = `${clock.format(toTime(day.date, day.sunrise))} – ${clock.format(toTime(day.date, day.sunset))}`;
    part('list').replaceChildren(...tides.map((tide) => {
      const item = document.createElement('li');
      const name = document.createElement('span');
      const time = document.createElement('strong');
      const value = document.createElement('span');
      name.textContent = tide.type === 'high' ? '▲ Itsasgora' : '▼ Itsasbehera';
      time.textContent = clock.format(tide.time);
      value.textContent = height(tide.height);
      item.append(name, time, value);
      return item;
    }));
  }

  function renderChart(day, tides, now) {
    // Ordu guztiak irakurtzeko adinako zabalera; txikiagoan, alboetara irristatzen da.
    const width = Math.max(24 * 40 + 28, scroll.clientWidth);
    const total = 320;
    const box = { left: 14, right: width - 14, top: 34, bottom: total - 68 };
    const start = toTime(day.date, 0);
    const end = toTime(shiftDay(day.date, 1), 0);
    const x = (time) => box.left + (time - start) / (end - start) * (box.right - box.left);
    const y = (value) => box.top + (limit - value) / (2 * limit) * (box.bottom - box.top);
    const graphic = svg('svg', { viewBox: `0 0 ${width} ${total}`, width, height: total, 'aria-hidden': 'true' });
    const scale = svg('svg', { viewBox: `0 0 26 ${total}`, width: 26, height: total });

    const sunrise = x(toTime(day.date, day.sunrise));
    const sunset = x(toTime(day.date, day.sunset));
    graphic.append(svg('rect', { class: 'tide-daylight', x: sunrise, y: box.top, width: sunset - sunrise, height: box.bottom - box.top }));
    for (const value of [-2, -1, 0, 1, 2]) {
      graphic.append(svg('line', { class: 'tide-grid', x1: box.left, x2: box.right, y1: y(value), y2: y(value) }));
      scale.append(svg('text', { class: 'tide-axis', x: 18, y: y(value) + 4, 'text-anchor': 'end' }, String(value).replace('-', '−')));
    }
    part('scale').replaceChildren(scale);
    spots.forEach(({ id, initial, range, windows, tideWindows }, row) => {
      const top = box.bottom + 2 + row * 20;
      scale.append(svg('text', { class: 'tide-axis', x: 18, y: top + 13, 'text-anchor': 'end' }, initial));
      for (const [from, to] of tideWindows) {
        graphic.append(svg('rect', { class: `tide-window--${id} tide-window--partial`, x: x(from) + 1, y: top + 1, width: x(to) - x(from) - 2, height: 16, rx: 4 }));
      }
      for (const [from, to] of windows) {
        const wide = x(to) - x(from);
        graphic.append(svg('rect', { class: `tide-window tide-window--${id}`, x: x(from), y: box.top, width: wide, height: box.bottom - box.top }));
        graphic.append(svg('rect', { class: `tide-window--${id}`, x: x(from), y: top, width: wide, height: 18, rx: 4 }));
        if (wide > 74) graphic.append(svg('text', { class: 'tide-window-text', x: x(from) + wide / 2, y: top + 13, 'text-anchor': 'middle' }, span([from, to])));
      }
      for (const value of range) {
        if (Math.abs(value) < limit) graphic.append(svg('line', { class: 'tide-limit', x1: box.left, x2: box.right, y1: y(value), y2: y(value) }));
      }
    });
    for (let hour = 0; hour <= 24; hour += 1) {
      const at = hour === 24 ? end : toTime(day.date, hour * 60);
      graphic.append(svg('text', { class: 'tide-axis', x: x(at), y: total - 8, 'text-anchor': 'middle' }, `${hour}h`));
    }

    const points = [];
    for (let time = start; time <= end; time += 10 * minute) {
      const level = levelAt(time);
      if (level !== null) points.push([x(time), y(level)]);
    }
    if (points.length > 1) {
      const line = points.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`).join('');
      graphic.append(svg('path', { class: 'tide-area', d: `${line}L${points.at(-1)[0]} ${box.bottom}L${points[0][0]} ${box.bottom}Z` }));
      graphic.append(svg('path', { class: 'tide-line', d: line }));
    }
    for (const tide of tides) {
      const high = tide.type === 'high';
      const px = x(tide.time);
      const text = Math.min(box.right - 20, Math.max(box.left + 20, px));
      graphic.append(svg('circle', { class: 'tide-dot', cx: px, cy: y(tide.height), r: 5 }));
      graphic.append(svg('text', { class: 'tide-label', x: text, y: y(tide.height) + (high ? -12 : 22), 'text-anchor': 'middle' }, clock.format(tide.time)));
    }

    const time = pointed ?? (now >= start && now < end ? now : null);
    const level = time === null ? null : levelAt(time);
    if (level !== null) {
      const px = x(time);
      graphic.append(svg('line', { class: 'tide-now', x1: px, x2: px, y1: box.top - 6, y2: box.bottom }));
      graphic.append(svg('circle', { class: 'tide-now-dot', cx: px, cy: y(level), r: 6 }));
      const label = `${pointed === null ? 'Orain ' : ''}${clock.format(time)} · ${height(level)}`;
      const half = label.length * 3.7 + 10;
      const centre = Math.min(width - half - 2, Math.max(half + 2, px));
      graphic.append(svg('rect', { class: 'tide-pill', x: centre - half, y: 4, width: half * 2, height: 24, rx: 12 }));
      graphic.append(svg('text', { class: 'tide-pill-text', x: centre, y: 20, 'text-anchor': 'middle' }, label));
    }
    chart.style.width = `${width}px`;
    chart.replaceChildren(graphic);
    // Hasieran (edo eguna aldatzean) uneko ordua erdian agertzen da.
    if (centred !== day.date) {
      centred = day.date;
      const focus = selected === 0 ? now : toTime(day.date, day.sunrise + 180);
      scroll.scrollLeft = x(focus) - scroll.clientWidth / 2;
    }
    chart.reveal = (at) => {
      const px = x(at);
      if (px < scroll.scrollLeft + 40 || px > scroll.scrollLeft + scroll.clientWidth - 40) scroll.scrollLeft = px - scroll.clientWidth / 2;
    };
    chart.setAttribute('aria-label', `Mareen grafikoa. ${tides.map((tide) =>
      `${tide.type === 'high' ? 'Itsasgora' : 'Itsasbehera'} ${clock.format(tide.time)}, ${height(tide.height)}`).join('. ')}`);
    chart.timeAt = (clientX) => {
      const ratio = (clientX - chart.getBoundingClientRect().left - box.left) / (box.right - box.left);
      return start + Math.min(1, Math.max(0, ratio)) * (end - start - minute);
    };
    chart.range = [start, end - minute];
  }

  function render() {
    const now = Date.now();
    const today = isoDay.format(now);
    const find = (offset) => days.find(({ date, partial }) => !partial && date === shiftDay(today, offset));
    if (!find(selected)) selected = 0;
    const day = find(selected);
    const note = part('note');
    note.hidden = Boolean(day);
    note.textContent = '⚠ Ez dago gaurko mareen daturik';
    part('content').hidden = !day;
    buttons.forEach((button) => {
      const offset = Number(button.dataset.tideDay);
      button.disabled = !find(offset);
      button.classList.toggle('is-active', offset === selected);
      button.setAttribute('aria-pressed', String(offset === selected));
    });
    if (!day) return;
    const tides = extremes.filter(({ date }) => date === day.date);
    renderNow(now);
    renderDay(day, tides);
    for (const spot of spots) {
      updateSpot(spot, day);
      renderSwim(spot, now);
    }
    renderChart(day, tides, now);
  }

  async function load() {
    const read = async (file) => {
      const response = await fetch(`assets/captures/${file}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(file);
      return response.json();
    };
    // Huts eginez gero, lehendik kargatutako datuak baliozkoak dira oraindik.
    await Promise.all([
      read('tides.json').then((data) => {
        extremes = data.days.flatMap(({ date, tides }) => tides.map(({ minutes, height: value, type }) =>
          ({ date, type, height: value, time: toTime(date, minutes) }))).sort((a, b) => a.time - b.time);
        days = data.days;
      }).catch(() => {}),
      read('surf.json').then((data) => {
        waves = data.waves.map(({ date, hour, height: value, energy }) =>
          ({ time: toTime(date, hour * 60), height: value, energy })).sort((a, b) => a.time - b.time);
      }).catch(() => {}),
    ]);
    render();
  }

  const point = (time) => { pointed = time; render(); };
  // Saguarekin gainetik pasatuta; ukimen-pantailan sakatuta, irristatzea ez oztopatzeko.
  chart.addEventListener('pointermove', (event) => { if (event.pointerType === 'mouse') point(chart.timeAt?.(event.clientX) ?? null); });
  chart.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') point(null); });
  chart.addEventListener('click', (event) => point(chart.timeAt?.(event.clientX) ?? null));
  chart.addEventListener('blur', () => point(null));
  chart.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { point(null); return; }
    const move = { ArrowLeft: -15, ArrowRight: 15 }[event.key];
    if (!move || !chart.range) return;
    event.preventDefault();
    const [start, end] = chart.range;
    const from = pointed ?? (selected === 0 ? Date.now() : start);
    point(Math.min(end, Math.max(start, from + move * minute)));
    chart.reveal(pointed);
  });
  buttons.forEach((button) => button.addEventListener('click', () => {
    selected = Number(button.dataset.tideDay);
    pointed = null;
    render();
  }));
  function setRange(spot, next) {
    spot.range = next ?? [...spot.defaults];
    try {
      if (next) localStorage.setItem(spot.key, JSON.stringify(next));
      else localStorage.removeItem(spot.key);
    } catch {
      // Gorde ezin bada ere, orri honetan balio du.
    }
    render();
  }
  for (const spot of spots) {
    spot.nodes.min.addEventListener('input', ({ target }) => setRange(spot, [Number(target.value), Math.max(Number(target.value), spot.range[1])]));
    spot.nodes.max.addEventListener('input', ({ target }) => setRange(spot, [Math.min(Number(target.value), spot.range[0]), Number(target.value)]));
    spot.nodes.reset.addEventListener('click', () => setRange(spot, null));
  }
  let width = 0;
  new ResizeObserver(() => {
    if (scroll.clientWidth === width) return;
    width = scroll.clientWidth;
    render();
  }).observe(scroll);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  setInterval(render, 30_000);
  setInterval(load, 30 * minute);
  load();
})();
