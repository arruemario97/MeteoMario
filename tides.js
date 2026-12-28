// Mareen atala: ordutegiak capture.mjs-ek jasotzen ditu eta grafikoa hemen marrazten da, uneko orduarekin.
(() => {
  const root = document.querySelector('#tides');
  if (!root) return;
  const part = (name) => root.querySelector(`[data-tide="${name}"]`);
  const chart = part('chart');
  const buttons = root.querySelectorAll('[data-tide-day]');
  const zone = 'Europe/Madrid';
  const minute = 60_000;
  const limit = 2.6;
  const levels = { bajo: 'baxua', medio: 'ertaina', alto: 'altua', 'muy alto': 'oso altua' };
  let days = [];
  let extremes = [];
  let selected = 0;
  let pointed = null;

  const clock = new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone });
  const isoDay = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zone });
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23', timeZone: zone,
  });
  const height = (value) => `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(1).replace('.', ',')} m`;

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
    const width = Math.max(280, chart.clientWidth);
    const total = width < 600 ? 250 : 290;
    const box = { left: 30, right: width - 12, top: 34, bottom: total - 26 };
    const start = toTime(day.date, 0);
    const end = toTime(shiftDay(day.date, 1), 0);
    const x = (time) => box.left + (time - start) / (end - start) * (box.right - box.left);
    const y = (value) => box.top + (limit - value) / (2 * limit) * (box.bottom - box.top);
    const graphic = svg('svg', { viewBox: `0 0 ${width} ${total}`, width, height: total, 'aria-hidden': 'true' });

    const sunrise = x(toTime(day.date, day.sunrise));
    const sunset = x(toTime(day.date, day.sunset));
    graphic.append(svg('rect', { class: 'tide-daylight', x: sunrise, y: box.top, width: sunset - sunrise, height: box.bottom - box.top }));
    for (const value of [-2, -1, 0, 1, 2]) {
      graphic.append(svg('line', { class: 'tide-grid', x1: box.left, x2: box.right, y1: y(value), y2: y(value) }));
      graphic.append(svg('text', { class: 'tide-axis', x: box.left - 8, y: y(value) + 4, 'text-anchor': 'end' }, String(value).replace('-', '−')));
    }
    const step = width < 600 ? 4 : 2;
    for (let hour = 0; hour <= 24; hour += step) {
      const at = hour === 24 ? end : toTime(day.date, hour * 60);
      graphic.append(svg('text', { class: 'tide-axis', x: x(at), y: total - 8, 'text-anchor': hour === 24 ? 'end' : 'middle' }, `${hour}h`));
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
    chart.replaceChildren(graphic);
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
    renderChart(day, tides, now);
  }

  async function load() {
    try {
      const response = await fetch('assets/captures/tides.json', { cache: 'no-store' });
      if (!response.ok) throw new Error();
      days = (await response.json()).days;
      extremes = days.flatMap(({ date, tides }) => tides.map(({ minutes, height: value, type }) =>
        ({ date, type, height: value, time: toTime(date, minutes) }))).sort((a, b) => a.time - b.time);
    } catch {
      // Lehendik kargatutako ordutegiak baliozkoak dira oraindik.
    }
    render();
  }

  const point = (time) => { pointed = time; render(); };
  chart.addEventListener('pointermove', (event) => point(chart.timeAt?.(event.clientX) ?? null));
  chart.addEventListener('pointerdown', (event) => point(chart.timeAt?.(event.clientX) ?? null));
  chart.addEventListener('pointerleave', () => point(null));
  chart.addEventListener('blur', () => point(null));
  chart.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { point(null); return; }
    const move = { ArrowLeft: -15, ArrowRight: 15 }[event.key];
    if (!move || !chart.range) return;
    event.preventDefault();
    const [start, end] = chart.range;
    const from = pointed ?? (selected === 0 ? Date.now() : start);
    point(Math.min(end, Math.max(start, from + move * minute)));
  });
  buttons.forEach((button) => button.addEventListener('click', () => {
    selected = Number(button.dataset.tideDay);
    pointed = null;
    render();
  }));
  let width = 0;
  new ResizeObserver(() => {
    if (chart.clientWidth === width) return;
    width = chart.clientWidth;
    render();
  }).observe(chart);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  setInterval(render, 30_000);
  setInterval(load, 30 * minute);
  load();
})();
