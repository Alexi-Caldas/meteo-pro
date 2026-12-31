'use strict';
/* Météo Pro — tableau de bord météo Europe (tablette / ordinateur).
 * Radar : RainViewer (gratuit, données réelles, animées). Données point & villes : Open-Meteo (consensus multi-modèles).
 * Vigilances : MeteoAlarm / Météo-France via un flux préparé (voir alerts.json). */

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Villes : base dense (cities.js). Seuil de population selon le zoom → plus on zoome, plus il y en a. */
const CITY_DB = (window.CITY_DB || []).map((c) => ({ name: c[0], lat: c[1], lon: c[2], pop: c[3] }));
function popThreshold(z) {
  if (z <= 4) return 1500; if (z === 5) return 600; if (z === 6) return 280;
  if (z === 7) return 130; if (z === 8) return 60; if (z === 9) return 25; return 0;
}

const MODELS = [
  { id: 'meteofrance_seamless', name: 'Météo-France', w: 1.5 },
  { id: 'ecmwf_ifs025', name: 'ECMWF', w: 1.3 },
  { id: 'icon_seamless', name: 'ICON', w: 1.1 },
  { id: 'ukmo_seamless', name: 'Met Office', w: 1.0 },
  { id: 'gfs_seamless', name: 'GFS', w: 0.8 },
];

let map, radarLayer, radarFrames = [], frameIdx = 0, playing = false, playTimer = null, radarTimer = null;
let cityMarkers = [], cityData = [], activeLayer = 'radar';
let alerts = [];

/* ============================ Catégories & icônes ============================ */
const WET = { drizzle: 1, rain: 1, snow: 1, storm: 1 };
function catOf(c) {
  if (c == null) return null;
  if (c <= 1) return 'clear'; if (c === 2) return 'partly'; if (c === 3) return 'cloudy';
  if (c === 45 || c === 48) return 'fog'; if (c >= 51 && c <= 57) return 'drizzle';
  if ((c >= 61 && c <= 67) || (c >= 80 && c <= 82)) return 'rain';
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'snow'; if (c >= 95) return 'storm';
  return 'cloudy';
}
const LABEL = { partly: 'Partiellement nuageux', cloudy: 'Nuageux', fog: 'Brouillard', drizzle: 'Bruine', rain: 'Pluie', snow: 'Neige', storm: 'Orages' };
const label = (c, day) => (c === 'clear' ? (day ? 'Ensoleillé' : 'Dégagé') : LABEL[c] || '');
const SUN = '<circle cx="16" cy="16" r="6" fill="#FFD23F"/><g stroke="#FFD23F" stroke-width="2.2" stroke-linecap="round"><path d="M16 3.5v3M16 25.5v3M3.5 16h3M25.5 16h3M7.2 7.2l2.1 2.1M22.7 22.7l2.1 2.1M7.2 24.8l2.1-2.1M22.7 9.3l2.1-2.1"/></g>';
const MOON = '<path d="M20.5 4.5a11 11 0 1 0 7 17.6A9 9 0 0 1 20.5 4.5z" fill="#EEF1F7"/>';
const CLOUD = (y, f) => `<g transform="translate(0 ${y})" fill="${f || '#fff'}"><circle cx="12" cy="17" r="5.2"/><circle cx="18.5" cy="14" r="6.8"/><circle cx="24" cy="18" r="4.6"/><rect x="6.8" y="17" width="21.8" height="5.6" rx="2.8"/></g>`;
function icon(cat, day) {
  const s = {
    clear: day ? SUN : MOON,
    partly: `<g transform="translate(-4 -5) scale(.8)">${day ? SUN : MOON}</g>${CLOUD(3)}`,
    cloudy: `<g transform="translate(6 -3) scale(.8)">${CLOUD(0, 'rgba(255,255,255,.6)')}</g><g transform="translate(-2 2)">${CLOUD(0)}</g>`,
    fog: `${CLOUD(-5, 'rgba(255,255,255,.85)')}<g stroke="#fff" stroke-width="2.2" stroke-linecap="round"><path d="M6 23h20M9 27.5h15"/></g>`,
    drizzle: `${CLOUD(-4)}<g fill="#5AC8FA"><circle cx="11" cy="24" r="1.5"/><circle cx="17" cy="26" r="1.5"/><circle cx="23" cy="24" r="1.5"/></g>`,
    rain: `${CLOUD(-4)}<g stroke="#5AC8FA" stroke-width="2.2" stroke-linecap="round"><path d="M11 22.5l-1.5 5M17 22.5l-1.5 5M23 22.5l-1.5 5"/></g>`,
    snow: `${CLOUD(-4)}<g fill="#fff"><circle cx="10.5" cy="24" r="1.7"/><circle cx="16.5" cy="27" r="1.7"/><circle cx="22.5" cy="24" r="1.7"/></g>`,
    storm: `${CLOUD(-4)}<path d="M17.5 20l-4.5 6.5h3.5l-2 5.5 6-7.5h-3.6l2.2-4.5z" fill="#FFD23F"/>`,
  }[cat] || CLOUD(0);
  return `<svg viewBox="0 0 32 32">${s}</svg>`;
}
function windArrow(dir, color) {
  // La flèche pointe dans la direction vers laquelle le vent souffle (dir = provenance)
  return `<svg viewBox="0 0 24 24" style="transform:rotate(${(dir + 180) % 360}deg)"><path d="M12 3v18M12 3l-5 6M12 3l5 6" fill="none" stroke="${color || '#fff'}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

/* ============================ Échelles de couleurs ============================ */
const TEMP_STOPS = [[-15, [63, 94, 180]], [-5, [94, 160, 235]], [3, [120, 200, 230]], [10, [130, 210, 120]], [18, [240, 215, 90]], [26, [240, 150, 70]], [34, [230, 70, 70]], [42, [150, 40, 90]]];
function lerpColor(stops, v) {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i], f = (v - a) / (b - a);
      return ca.map((c, k) => Math.round(c + (cb[k] - c) * f));
    }
  }
  return stops[stops.length - 1][1];
}
const rgb = (a) => `rgb(${a[0]},${a[1]},${a[2]})`;
function windColor(kmh) {
  if (kmh < 20) return [130, 210, 150]; if (kmh < 40) return [240, 215, 90];
  if (kmh < 60) return [240, 150, 70]; if (kmh < 80) return [230, 70, 70]; return [150, 40, 120];
}

/* ============================ Carte ============================ */
function initMap() {
  map = L.map('map', { zoomControl: false, attributionControl: true, minZoom: 3, maxZoom: 11, worldCopyJump: true })
    .setView([48.5, 7], 5);
  L.control.zoom({ position: 'bottomleft' }).addTo(map); // en bas à gauche : ne chevauche plus le logo
  // Fond OpenStreetMap (gratuit, sans clé), assombri par un filtre CSS sur sa propre couche
  map.createPane('basemap');
  map.getPane('basemap').style.zIndex = 150;
  map.getPane('basemap').classList.add('dark-base');
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap', maxZoom: 19, pane: 'basemap',
  }).addTo(map);
  map.createPane('radarPane');
  map.getPane('radarPane').style.zIndex = 400;
  map.on('click', (e) => openPoint(e.latlng.lat, e.latlng.lng));
  map.on('moveend zoomend', () => loadCities()); // densité des repères selon la vue
  map.attributionControl.addAttribution('Radar <a href="https://www.rainviewer.com/" target="_blank">RainViewer</a> · Données <a href="https://open-meteo.com/" target="_blank">Open-Meteo</a>');
}

/* ============================ Radar (RainViewer) ============================ */
async function loadRadar() {
  try {
    const j = await (await fetch('https://api.rainviewer.com/public/weather-maps.json')).json();
    const host = j.host;
    const past = (j.radar && j.radar.past) || [];
    const now = (j.radar && j.radar.nowcast) || [];
    radarFrames = past.concat(now).map((f) => ({
      time: f.time, path: f.path, future: now.includes(f),
      url: `${host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`,
    }));
    if (!radarFrames.length) return;
    const nowcastStart = past.length;
    $('timeRange').max = String(radarFrames.length - 1);
    // On démarre sur la dernière image réelle (fin du passé)
    frameIdx = Math.max(0, nowcastStart - 1);
    $('timeRange').value = String(frameIdx);
    buildTimelineLabels();
    if (activeLayer === 'radar') showFrame(frameIdx);
  } catch (e) {
    $('tlTime').textContent = 'Radar indispo.';
  }
}
function showFrame(i) {
  if (!radarFrames.length) return;
  frameIdx = Math.max(0, Math.min(radarFrames.length - 1, i));
  const f = radarFrames[frameIdx];
  if (activeLayer === 'radar') {
    if (radarLayer) map.removeLayer(radarLayer);
    radarLayer = L.tileLayer(f.url, { opacity: 0.8, maxNativeZoom: 7, maxZoom: 11, tileSize: 256, pane: 'radarPane' }).addTo(map);
  }
  $('timeRange').value = String(frameIdx);
  const d = new Date(f.time * 1000);
  const hh = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const diff = Math.round((f.time * 1000 - Date.now()) / 60000);
  let rel;
  if (Math.abs(diff) <= 2) rel = "à l'instant";
  else if (diff < 0) rel = `il y a ${-diff} min`;
  else rel = `dans ${diff} min`;
  $('tlTime').innerHTML = `${hh}<span class="tl-rel">${rel}</span>`;
  $('tlTime').classList.toggle('future', f.future);
}
function buildTimelineLabels() {
  if (!radarFrames.length) return;
  const first = new Date(radarFrames[0].time * 1000), last = new Date(radarFrames[radarFrames.length - 1].time * 1000);
  const mid = new Date(radarFrames[Math.floor(radarFrames.length / 2)].time * 1000);
  const f = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  $('tlLabels').innerHTML = `<span>${f(first)}</span><span>${f(mid)}</span><span>${f(last)}</span>`;
}
function play() {
  playing = !playing;
  $('playBtn').textContent = playing ? '❚❚' : '▶';
  $('playBtn').classList.toggle('playing', playing);
  if (playing) {
    playTimer = setInterval(() => {
      let n = frameIdx + 1;
      if (n >= radarFrames.length) n = 0;
      showFrame(n);
    }, 700);
  } else clearInterval(playTimer);
}

/* ============================ Villes : densité selon le zoom et la vue ============================ */
let cityReqId = 0, cityDebounce = null;
function visibleCities() {
  if (!map) return [];
  const b = map.getBounds().pad(0.1), z = map.getZoom(), min = popThreshold(z);
  const list = CITY_DB.filter((c) => c.pop >= min && b.contains([c.lat, c.lon]))
    .sort((a, b2) => b2.pop - a.pop);
  return list.slice(0, 70); // plafond : une seule requête groupée, lisible
}
function loadCities() {
  clearTimeout(cityDebounce);
  cityDebounce = setTimeout(doLoadCities, 250);
}
async function doLoadCities() {
  if (!map || activeLayer === 'alerts') { clearCityMarkers(); return; }
  const pick = visibleCities();
  if (!pick.length) { clearCityMarkers(); return; }
  const id = ++cityReqId;
  const lats = pick.map((c) => c.lat.toFixed(3)).join(',');
  const lons = pick.map((c) => c.lon.toFixed(3)).join(',');
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=temperature_2m,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,is_day&timezone=auto&wind_speed_unit=kmh`;
    const res = await (await fetch(url)).json();
    if (id !== cityReqId) return; // une vue plus récente a été demandée
    const arr = Array.isArray(res) ? res : [res];
    cityData = pick.map((c, i) => {
      const cur = (arr[i] || {}).current || {};
      return { name: c.name, lat: c.lat, lon: c.lon, temp: cur.temperature_2m, cat: catOf(cur.weather_code),
        day: cur.is_day !== 0, wind: cur.wind_speed_10m, gust: cur.wind_gusts_10m, dir: cur.wind_direction_10m };
    });
    renderCities();
  } catch (e) { /* silencieux */ }
}
function clearCityMarkers() { cityMarkers.forEach((m) => map.removeLayer(m)); cityMarkers = []; }
function renderCities() {
  clearCityMarkers();
  if (activeLayer === 'alerts') return;
  cityData.forEach((c) => {
    if (c.temp == null) return;
    let html;
    if (activeLayer === 'temp') {
      const bg = rgb(lerpColor(TEMP_STOPS, c.temp)), dark = c.temp >= 9 && c.temp <= 30;
      html = `<div class="city-dot" style="background:${bg};color:${dark ? '#1a1205' : '#fff'}"><b>${Math.round(c.temp)}°</b></div>`;
    } else if (activeLayer === 'wind') {
      // Sur la couche vent, de petites étiquettes sobres par-dessus l'animation
      html = `<div class="city-dot wind-tag"><b>${Math.round(c.gust || c.wind || 0)}</b></div>`;
    } else {
      html = `<div class="city-dot"><span class="cd-ic">${icon(c.cat, c.day)}</span><b>${Math.round(c.temp)}°</b></div>`;
    }
    const m = L.marker([c.lat, c.lon], { icon: L.divIcon({ className: '', html, iconSize: [0, 0] }), interactive: true }).addTo(map);
    m.on('click', (e) => { L.DomEvent.stopPropagation(e); openPoint(c.lat, c.lon, c.name); });
    cityMarkers.push(m);
  });
}

/* ============================ Vent animé façon Windy (canvas de particules) ============================ */
const WindField = (() => {
  let canvas, ctx, grid = null, parts = [], anim = null, running = false, reqId = 0, rebuildTimer = null;
  function ensureCanvas() {
    if (canvas) return;
    canvas = document.createElement('canvas');
    canvas.className = 'wind-canvas';
    map.getPanes().overlayPane.appendChild(canvas);
    ctx = canvas.getContext('2d');
  }
  function resize() {
    const s = map.getSize();
    canvas.width = s.x; canvas.height = s.y;
    canvas.style.width = s.x + 'px'; canvas.style.height = s.y + 'px';
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
  }
  async function buildGrid() {
    const id = ++reqId;
    const b = map.getBounds(), z = map.getZoom();
    const nx = 14, ny = 10;
    const n = b.getNorth(), s = b.getSouth(), w = b.getWest(), e = b.getEast();
    const lats = [], lons = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      lats.push((n - (n - s) * (j / (ny - 1))).toFixed(3));
      lons.push((w + (e - w) * (i / (nx - 1))).toFixed(3));
    }
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats.join(',')}&longitude=${lons.join(',')}&current=wind_speed_10m,wind_direction_10m&timezone=auto&wind_speed_unit=ms`;
      const res = await (await fetch(url)).json();
      if (id !== reqId) return;
      const arr = Array.isArray(res) ? res : [res];
      const u = [], v = [], spd = [];
      arr.forEach((r) => {
        const c = r.current || {}; const sp = c.wind_speed_10m || 0; const dir = (c.wind_direction_10m || 0) * Math.PI / 180;
        u.push(-sp * Math.sin(dir)); v.push(-sp * Math.cos(dir)); spd.push(sp); // vecteur « vers où va le vent »
      });
      grid = { nx, ny, n, s, w, e, u, v, spd };
      seedParticles();
    } catch (err) { /* silencieux */ }
  }
  function sample(lat, lon) {
    if (!grid) return null;
    const { nx, ny, n, s, w, e } = grid;
    if (lat > n || lat < s || lon < w || lon > e) return null;
    const fx = (lon - w) / (e - w) * (nx - 1), fy = (n - lat) / (n - s) * (ny - 1);
    const x0 = Math.max(0, Math.min(nx - 2, Math.floor(fx))), y0 = Math.max(0, Math.min(ny - 2, Math.floor(fy)));
    const tx = fx - x0, ty = fy - y0;
    const idx = (xx, yy) => yy * nx + xx;
    const bl = (a) => a[idx(x0, y0)] * (1 - tx) * (1 - ty) + a[idx(x0 + 1, y0)] * tx * (1 - ty) + a[idx(x0, y0 + 1)] * (1 - tx) * ty + a[idx(x0 + 1, y0 + 1)] * tx * ty;
    return { u: bl(grid.u), v: bl(grid.v), spd: bl(grid.spd) };
  }
  function seedParticles() {
    const area = canvas.width * canvas.height;
    const count = Math.max(300, Math.min(1100, Math.round(area / 1600)));
    parts = [];
    for (let i = 0; i < count; i++) parts.push(newPart());
  }
  function newPart() { return { x: Math.random() * canvas.width, y: Math.random() * canvas.height, age: Math.random() * 100 | 0 }; }
  function speedColor(sp) {
    const kmh = sp * 3.6;
    if (kmh < 20) return 'rgba(150,220,180,'; if (kmh < 40) return 'rgba(240,220,120,';
    if (kmh < 60) return 'rgba(245,160,90,'; if (kmh < 80) return 'rgba(240,90,90,'; return 'rgba(200,110,210,';
  }
  function frame() {
    if (!running) return;
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = 'rgba(0,0,0,0.92)'; // estompe les traces précédentes
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineWidth = 1.4;
    for (const p of parts) {
      const ll = map.containerPointToLatLng([p.x, p.y]);
      const wnd = sample(ll.lat, ll.lng);
      if (!wnd || p.age > 90) { Object.assign(p, newPart()); continue; }
      const k = 0.35 + map.getZoom() * 0.06; // vitesse à l'écran
      const nxp = p.x + wnd.u * k, nyp = p.y - wnd.v * k;
      ctx.strokeStyle = speedColor(wnd.spd) + '0.85)';
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(nxp, nyp); ctx.stroke();
      p.x = nxp; p.y = nyp; p.age++;
      if (p.x < 0 || p.x > canvas.width || p.y < 0 || p.y > canvas.height) Object.assign(p, newPart());
    }
    anim = requestAnimationFrame(frame);
  }
  return {
    start() {
      ensureCanvas(); resize(); running = true;
      canvas.style.display = 'block';
      buildGrid();
      if (!anim) anim = requestAnimationFrame(frame);
      map.on('move zoom', onMove); map.on('moveend zoomend', onMoveEnd); map.on('resize', onResize);
    },
    stop() {
      running = false; if (anim) { cancelAnimationFrame(anim); anim = null; }
      if (canvas) canvas.style.display = 'none';
      map.off('move zoom', onMove); map.off('moveend zoomend', onMoveEnd); map.off('resize', onResize);
    },
  };
  function onMove() { if (canvas) { resize(); if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height); } }
  function onResize() { if (canvas) { resize(); seedParticles(); } }
  function onMoveEnd() { clearTimeout(rebuildTimer); rebuildTimer = setTimeout(buildGrid, 350); }
})();

/* ============================ Consensus multi-modèles (point) ============================ */
function wmean(pairs) { let s = 0, w = 0; pairs.forEach(([v, k]) => { if (v != null && !isNaN(v)) { s += v * k; w += k; } }); return w ? s / w : null; }
const K = (o, v, m) => (o[`${v}_${m}`] || o[v] || []);
function pickCat(votes, prob) {
  const sorted = Object.entries(votes).sort((a, b) => b[1] - a[1]);
  if (!sorted.length) return 'cloudy';
  let best = sorted[0][0];
  if (WET[best] && prob < 35) { const d = sorted.find(([k]) => !WET[k]); best = d ? d[0] : 'cloudy'; }
  else if (!WET[best] && prob >= 55) { const x = sorted.find(([k]) => WET[k]); best = x ? x[0] : 'rain'; }
  return best;
}

async function fetchPoint(lat, lon) {
  const base = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&timezone=auto&forecast_days=7&wind_speed_unit=kmh`;
  const curVars = 'temperature_2m,apparent_temperature,relative_humidity_2m,dew_point_2m,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m,visibility,cloud_cover,weather_code,is_day,cape';
  const hourly = 'temperature_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m';
  const daily = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,uv_index_max';
  const ids = MODELS.map((m) => m.id).join(',');
  // Conditions actuelles : un appel sans « models » (bloc current propre et fiable).
  // Consensus horaire/quotidien : un appel avec les 5 modèles. Les deux en parallèle.
  const [curJson, conJson] = await Promise.all([
    fetch(`${base}&current=${curVars}`).then((r) => r.json()),
    fetch(`${base}&hourly=${hourly}&daily=${daily}&models=${ids}`).then((r) => r.json()),
  ]);
  return parsePoint(conJson, curJson, lat, lon);
}
function parsePoint(j, curJson, lat, lon) {
  const c = (curJson && curJson.current) || {};
  const cur = {
    temp: c.temperature_2m, feels: c.apparent_temperature, hum: c.relative_humidity_2m, dew: c.dew_point_2m,
    pres: c.surface_pressure, wind: c.wind_speed_10m, gust: c.wind_gusts_10m, dir: c.wind_direction_10m,
    vis: c.visibility, cloud: c.cloud_cover, cape: c.cape, day: c.is_day !== 0, cat: catOf(c.weather_code) || 'cloudy',
  };
  // horaire : 24 prochaines heures
  const h = j.hourly || {};
  const htimes = (h.time_meteofrance_seamless || h.time || []);
  const nowIso = new Date(Date.now() + (j.utc_offset_seconds || 0) * 1000).toISOString().slice(0, 13);
  let ci = htimes.findIndex((t) => t.slice(0, 13) === nowIso); if (ci < 0) ci = 0;
  const hours = [];
  for (let i = ci; i < Math.min(ci + 24, htimes.length); i += 2) {
    const votesH = {}; MODELS.forEach((m) => { const cat = catOf(K(h, 'weather_code', m.id)[i]); if (cat) votesH[cat] = (votesH[cat] || 0) + m.w; });
    const prob = wmean(MODELS.map((m) => [K(h, 'precipitation_probability', m.id)[i], m.w])) || 0;
    hours.push({
      t: htimes[i], temp: wmean(MODELS.map((m) => [K(h, 'temperature_2m', m.id)[i], m.w])),
      wind: wmean(MODELS.map((m) => [K(h, 'wind_speed_10m', m.id)[i], m.w])), prob, cat: pickCat(votesH, prob),
      day: (+htimes[i].slice(11, 13) >= 7 && +htimes[i].slice(11, 13) < 19),
    });
  }
  // quotidien : 7 jours
  const d = j.daily || {};
  const dtimes = (d.time_meteofrance_seamless || d.time || []);
  const days = dtimes.map((dt, idx) => {
    const votesD = {}; MODELS.forEach((m) => { const cat = catOf(K(d, 'weather_code', m.id)[idx]); if (cat) votesD[cat] = (votesD[cat] || 0) + m.w; });
    const prob = wmean(MODELS.map((m) => [K(d, 'precipitation_probability_max', m.id)[idx], m.w])) || 0;
    return {
      date: dt, max: wmean(MODELS.map((m) => [K(d, 'temperature_2m_max', m.id)[idx], m.w])),
      min: wmean(MODELS.map((m) => [K(d, 'temperature_2m_min', m.id)[idx], m.w])), prob, cat: pickCat(votesD, prob),
    };
  });
  const uv = wmean(MODELS.map((m) => [K(d, 'uv_index_max', m.id)[0], m.w]));
  const nModels = MODELS.filter((m) => (d[`temperature_2m_max_${m.id}`] || []).length).length;
  return { lat, lon, cur, hours, days, uv, nModels };
}

/* ============================ Panneau de détails ============================ */
const DAYS = ['Dim.', 'Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.'];
const DEG = (d) => { const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO']; return dirs[Math.round((d || 0) / 45) % 8]; };
const r0 = (n) => (n == null ? '–' : Math.round(n));
async function openPoint(lat, lon, name) {
  const p = $('panel'); p.hidden = false;
  $('pPlace').textContent = name || 'Chargement…';
  $('pTemp').textContent = '--°'; $('pCond').textContent = ''; $('pFeels').textContent = '';
  $('pGrid').innerHTML = ''; $('pHours').innerHTML = ''; $('pDays').innerHTML = ''; $('pTrust').textContent = '';
  reflow();
  if (!name) {
    try { const g = await (await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=fr`)).json(); name = g.city || g.locality || `${lat.toFixed(2)}, ${lon.toFixed(2)}`; }
    catch (e) { name = `${lat.toFixed(2)}, ${lon.toFixed(2)}`; }
  }
  $('pPlace').textContent = name;
  let d;
  try { d = await fetchPoint(lat, lon); } catch (e) { $('pCond').textContent = 'Données indisponibles.'; return; }
  renderPanel(d, name);
}
function cell(lab, icon, val, unit, sub) {
  return `<div class="p-cell"><div class="lab">${icon || ''}${lab}</div><div class="val">${val}${unit ? ` <small>${unit}</small>` : ''}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
}
function uvText(uv) { if (uv == null) return ''; if (uv < 3) return 'Faible'; if (uv < 6) return 'Modéré'; if (uv < 8) return 'Élevé'; if (uv < 11) return 'Très élevé'; return 'Extrême'; }
function renderPanel(d, name) {
  const c = d.cur;
  $('pTemp').textContent = `${r0(c.temp)}°`;
  $('pIc').innerHTML = icon(c.cat, c.day);
  $('pCond').textContent = label(c.cat, c.day);
  $('pCond').classList.toggle('rain', !!WET[c.cat]);
  $('pFeels').textContent = `Ressenti ${r0(c.feels)}°`;
  const I = (p) => `<svg viewBox="0 0 24 24"><path d="${p}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  $('pGrid').innerHTML = [
    cell('Vent', I('M3 8h11a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h8'), `${r0(c.wind)}`, 'km/h', `Rafales ${r0(c.gust)} km/h`),
    cell('Direction', '', DEG(c.dir), '', `${r0(c.dir)}°`),
    cell('Humidité', I('M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z'), `${r0(c.hum)}`, '%', `Point de rosée ${r0(c.dew)}°`),
    cell('Pression', '', `${r0(c.pres)}`, 'hPa', c.pres >= 1018 ? 'Anticyclone' : c.pres <= 1005 ? 'Dépression' : 'Normale'),
    cell('Visibilité', '', c.vis != null ? (c.vis / 1000).toFixed(0) : '–', 'km', c.vis != null && c.vis < 2000 ? 'Réduite' : ''),
    cell('Nuages', '', `${r0(c.cloud)}`, '%'),
    cell('Orages (CAPE)', '', `${r0(c.cape)}`, 'J/kg', c.cape >= 1500 ? 'Fort risque' : c.cape >= 800 ? 'Risque modéré' : 'Faible'),
    cell('UV', '', r0(d.uv), '', uvText(d.uv)),
  ].join('');
  $('pHours').innerHTML = d.hours.map((h, k) => `<div class="p-hour"><div class="h">${k === 0 ? 'Maint.' : +h.t.slice(11, 13) + 'h'}</div><div class="hic">${icon(h.cat, h.day)}</div><div class="hp">${h.prob >= 20 && WET[h.cat] ? Math.round(h.prob / 10) * 10 + '%' : ''}</div><div class="ht">${r0(h.temp)}°</div><div class="hw">${r0(h.wind)}</div></div>`).join('');
  const lo = Math.min(...d.days.map((x) => x.min)), hi = Math.max(...d.days.map((x) => x.max)), span = Math.max(1, hi - lo);
  $('pDays').innerHTML = d.days.map((x, i) => {
    const l = ((x.min - lo) / span) * 100, w = Math.max(6, ((x.max - x.min) / span) * 100);
    return `<div class="p-day"><span class="dn">${i === 0 ? "Auj." : DAYS[new Date(x.date).getDay()]}</span><span class="dic">${icon(x.cat, true)}</span><span class="dp">${x.prob >= 20 && WET[x.cat] ? Math.round(x.prob / 10) * 10 + '%' : ''}</span><span class="dbar"><i style="left:${l}%;width:${w}%;background:linear-gradient(90deg,${rgb(lerpColor(TEMP_STOPS, x.min))},${rgb(lerpColor(TEMP_STOPS, x.max))})"></i></span><span class="dlo">${r0(x.min)}°</span><span class="dhi">${r0(x.max)}°</span></div>`;
  }).join('');
  $('pTrust').textContent = `Consensus de ${d.nModels} modèles météo (Météo-France, ECMWF, ICON, Met Office, GFS). Les valeurs sont une moyenne pondérée.`;
}
function reflow() {
  const open = !$('panel').hidden;
  $('legend').style.right = open ? '376px' : '16px';
  $('timeline').style.transform = open ? 'translateX(calc(-50% - 180px))' : 'translateX(-50%)';
}

/* ============================ Couches & légende ============================ */
function setLayer(name) {
  activeLayer = name;
  document.querySelectorAll('.layer').forEach((b) => b.classList.toggle('on', b.dataset.layer === name));
  if (radarLayer) { map.removeLayer(radarLayer); radarLayer = null; }
  $('timeline').style.display = name === 'radar' ? 'flex' : 'none';
  $('alertBar').hidden = name !== 'alerts' || !alerts.length;
  if (name === 'wind') WindField.start(); else WindField.stop();
  if (name === 'radar') showFrame(frameIdx);
  if (name === 'alerts') { clearCityMarkers(); renderAlerts(); } else loadCities();
  renderLegend();
}
function renderLegend() {
  const L = $('legend');
  if (activeLayer === 'temp') {
    const grad = TEMP_STOPS.map((s) => rgb(s[1])).join(',');
    L.innerHTML = `<h4>Température</h4><div class="legend-bar" style="background:linear-gradient(90deg,${grad})"></div><div class="legend-scale"><span>-15°</span><span>10°</span><span>34°+</span></div>`;
  } else if (activeLayer === 'wind') {
    L.innerHTML = `<h4>Rafales (km/h)</h4><div class="legend-rows">
      <div class="legend-row"><span class="legend-sw" style="background:${rgb([130, 210, 150])}"></span>&lt; 20 — calme</div>
      <div class="legend-row"><span class="legend-sw" style="background:${rgb([240, 215, 90])}"></span>20–40 — modéré</div>
      <div class="legend-row"><span class="legend-sw" style="background:${rgb([240, 150, 70])}"></span>40–60 — fort</div>
      <div class="legend-row"><span class="legend-sw" style="background:${rgb([230, 70, 70])}"></span>60–80 — très fort</div>
      <div class="legend-row"><span class="legend-sw" style="background:${rgb([150, 40, 120])}"></span>&gt; 80 — tempête</div></div>`;
  } else if (activeLayer === 'radar') {
    L.innerHTML = `<h4>Intensité de la pluie</h4><div class="legend-bar" style="background:linear-gradient(90deg,#9cf,#4cf,#28f,#06c,#049,#60a)"></div><div class="legend-scale"><span>faible</span><span>forte</span></div>`;
  } else {
    L.innerHTML = `<h4>Vigilances</h4><div class="legend-rows">
      <div class="legend-row"><span class="legend-sw" style="background:#ffd23f"></span>Jaune — soyez attentif</div>
      <div class="legend-row"><span class="legend-sw" style="background:#ff9f43"></span>Orange — soyez vigilant</div>
      <div class="legend-row"><span class="legend-sw" style="background:#ff5e5e"></span>Rouge — danger</div></div>`;
  }
}

/* ============================ Vigilances ============================ */
async function loadAlerts() {
  // alerts.json est produit toutes les 15 min par une tâche GitHub (clé Météo-France gardée secrète).
  try {
    const j = await (await fetch('alerts.json?_=' + Date.now())).json();
    alerts = (j.alerts || []).map((a) => ({
      place: a.place, type: a.type, level: a.level, lat: a.lat, lon: a.lon, desc: a.desc || '',
    }));
  } catch (e) { alerts = []; }
}
let alertMarkers = [];
function renderAlerts() {
  alertMarkers.forEach((m) => map.removeLayer(m)); alertMarkers = [];
  if (activeLayer !== 'alerts') return;
  const col = { moderate: '#ffd23f', severe: '#ff9f43', extreme: '#ff5e5e' };
  alerts.forEach((a) => {
    if (a.lat == null) return;
    const m = L.marker([a.lat, a.lon], { icon: L.divIcon({ className: '', html: `<div class="city-dot" style="background:${col[a.level] || '#ffd23f'};color:#161018"><b>⚠ ${esc(a.type)}</b></div>`, iconSize: [0, 0] }) }).addTo(map);
    alertMarkers.push(m);
  });
  renderAlertBar();
}
function renderAlertBar() {
  const bar = $('alertBar');
  if (!alerts.length) { bar.hidden = true; bar.innerHTML = '<div class="alert-item"><span class="a-ic">✓</span><div><div class="a-tt">Aucune vigilance active</div><div class="a-ds">Pas de phénomène dangereux signalé pour le moment.</div></div></div>'; bar.hidden = activeLayer !== 'alerts'; return; }
  bar.hidden = activeLayer !== 'alerts';
  bar.innerHTML = alerts.slice(0, 5).map((a) => `<div class="alert-item alert-${a.level}"><span class="a-ic">⚠</span><div><div class="a-tt">${esc(a.place)} — ${esc(a.type)}</div><div class="a-ds">${esc(a.desc)}</div></div></div>`).join('');
}

/* ============================ Recherche ============================ */
let searchTimer = null;
function onSearch() {
  clearTimeout(searchTimer);
  const q = $('searchInput').value.trim();
  if (q.length < 2) { $('searchRes').hidden = true; return; }
  searchTimer = setTimeout(async () => {
    try {
      const j = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=fr`)).json();
      const list = (j.results || []);
      if (!list.length) { $('searchRes').hidden = true; return; }
      $('searchRes').innerHTML = list.map((r, i) => `<button data-i="${i}">${esc(r.name)}<small>${esc([r.admin1, r.country].filter(Boolean).join(', '))}</small></button>`).join('');
      $('searchRes').hidden = false;
      $('searchRes').querySelectorAll('button').forEach((b) => {
        b.onclick = () => {
          const r = list[+b.dataset.i];
          $('searchRes').hidden = true; $('searchInput').value = r.name;
          map.flyTo([r.latitude, r.longitude], 8, { duration: 0.8 });
          openPoint(r.latitude, r.longitude, r.name);
        };
      });
    } catch (e) { $('searchRes').hidden = true; }
  }, 250);
}

/* ============================ Horloge & démarrage ============================ */
function tickClock() {
  const d = new Date();
  $('headClock').textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  setTimeout(tickClock, 1000 - (Date.now() % 1000));
}
function start() {
  $('tsSize').textContent = `Ton écran : ${window.innerWidth} px de large.`;
  if (window.innerWidth < 768) return; // la barrière CSS prend le relais
  initMap();
  tickClock();
  renderLegend();
  loadRadar();
  loadCities();
  loadAlerts().then(renderAlertBar);

  $('playBtn').onclick = play;
  $('timeRange').oninput = (e) => { if (playing) play(); showFrame(+e.target.value); };
  document.querySelectorAll('.layer').forEach((b) => { b.onclick = () => setLayer(b.dataset.layer); });
  $('panelClose').onclick = () => { $('panel').hidden = true; reflow(); };
  $('searchInput').oninput = onSearch;
  $('searchForm').onsubmit = (e) => e.preventDefault();
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) $('searchRes').hidden = true; });

  // Rafraîchissement automatique du radar toutes les 5 min
  radarTimer = setInterval(loadRadar, 5 * 60 * 1000);
  setInterval(loadCities, 15 * 60 * 1000);
  setInterval(() => loadAlerts().then(renderAlerts), 15 * 60 * 1000);
}
start();
