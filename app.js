'use strict';
/* Météo Pro — tableau de bord météo Europe (tablette / ordinateur).
 * Radar : RainViewer (gratuit, données réelles, animées). Données point & villes : Open-Meteo (consensus multi-modèles).
 * Vigilances : carte officielle Météo-France (alerts.json mis à jour par la tâche GitHub). */

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Villes : base dense (cities.js). Seuil de population selon le zoom → plus on zoome, plus il y en a. */
const CITY_DB = (window.CITY_DB || []).map((c) => ({ name: c[0], lat: c[1], lon: c[2], pop: c[3] }));

const MODELS = [
  { id: 'meteofrance_seamless', name: 'Météo-France', w: 1.5 },
  { id: 'ecmwf_ifs025', name: 'ECMWF', w: 1.3 },
  { id: 'icon_seamless', name: 'ICON', w: 1.1 },
  { id: 'ukmo_seamless', name: 'Met Office', w: 1.0 },
  { id: 'gfs_seamless', name: 'GFS', w: 0.8 },
];

let map, radarFrames = [], playing = false, radarTimer = null;
let cityMarkers = [], cityData = [], activeLayer = 'radar';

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
// Échelle de température façon cartes météo pro : violet/bleu (froid) -> vert -> jaune -> orange -> rouge (chaud)
const TEMP_STOPS = [
  [-30, [110, 40, 150]], [-20, [130, 70, 200]], [-12, [80, 80, 220]], [-5, [50, 120, 230]],
  [0, [60, 170, 235]], [4, [70, 200, 210]], [8, [80, 200, 150]], [12, [120, 205, 90]],
  [16, [190, 215, 70]], [20, [245, 215, 65]], [24, [245, 170, 55]], [28, [240, 120, 45]],
  [32, [225, 70, 45]], [36, [190, 35, 50]], [42, [130, 20, 60]],
];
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
  const near = () => map.getContainer().classList.toggle('near', map.getZoom() >= 8); // l'étiquette passe au-dessus du nom
  map.on('zoomend', near); near();
  map.on('moveend zoomend', () => loadCities()); // densité des repères selon la vue
  map.attributionControl.addAttribution('Radar <a href="https://www.rainviewer.com/" target="_blank">RainViewer</a> · Données <a href="https://open-meteo.com/" target="_blank">Open-Meteo</a> · Villes <a href="https://www.geonames.org/" target="_blank">GeoNames</a>');
}

/* ============================ Radar (RainViewer) : fluide, rafraîchi, économe ============================ */
// RainViewer gratuit : 100 images par minute et par connexion. Donc :
//  - grandes tuiles (512 px) : 4 à 16 fois moins d'images pour la même carte ;
//  - chaque image déjà reçue est gardée en mémoire et jamais redemandée ;
//  - un compteur partagé entre les onglets empêche de dépasser la limite.
const RADAR_OPACITY = 0.8, RADAR_STEP_MS = 1100, RADAR_END_PAUSE_MS = 1400;
const radarLayers = new Map(); // « heure:qualité » -> couche Leaflet
let radarPos = 0, lastRadarKey = '', playRaf = null, lastTs = 0, endPause = 0, radarStalled = false;
const pad2 = (n) => String(n).padStart(2, '0');
const hhmm = (ms) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

const RadarTiles = (() => {
  const MAX_PER_MIN = 90, PARALLEL = 6, KEEP = 400, STORE = 'meteopro-radar-hits';
  const images = new Map(); // url -> Image reçue
  const queue = new Map();  // url -> { time, cbs, tries, busy }
  let active = 0, pauseUntil = 0, fails = 0, timer = null, memHits = [];
  function hits() {
    let h = memHits;
    try { h = JSON.parse(localStorage.getItem(STORE) || '[]'); } catch (e) { /* stockage bloqué */ }
    const t = Date.now();
    return h.filter((x) => t - x < 60500 && x <= t);
  }
  function addHit() {
    memHits = hits(); memHits.push(Date.now());
    try { localStorage.setItem(STORE, JSON.stringify(memHits)); } catch (e) { /* stockage bloqué */ }
  }
  // Millisecondes à attendre avant la prochaine demande autorisée (0 = tout de suite)
  function waitMs() {
    const t = Date.now(), h = hits();
    const quota = h.length >= MAX_PER_MIN ? h[h.length - MAX_PER_MIN] + 60500 - t : 0;
    return Math.max(0, quota, pauseUntil - t);
  }
  // L'image affichée passe d'abord, puis les suivantes dans l'ordre de lecture
  function rank(q) {
    const n = radarFrames.length, i = radarFrames.findIndex((f) => f.time === q.time);
    return i < 0 ? 999 : (i - Math.floor(radarPos) + n) % n;
  }
  function pump() {
    clearTimeout(timer);
    while (active < PARALLEL) {
      const next = [...queue.entries()].filter(([, q]) => !q.busy).sort((a, b) => rank(a[1]) - rank(b[1]))[0];
      if (!next) return;
      const w = waitMs();
      if (w > 0) { timer = setTimeout(pump, Math.min(w + 50, 5000)); return; }
      send(next[0], next[1]);
    }
  }
  function send(url, q) {
    q.busy = true; active++; addHit();
    const img = new Image();
    img.onload = () => {
      active--; fails = 0; images.set(url, img);
      if (images.size > KEEP) images.delete(images.keys().next().value);
      queue.delete(url); q.cbs.forEach((cb) => cb(img)); pump();
    };
    img.onerror = () => {
      active--; q.busy = false; q.tries++;
      if (Date.now() >= pauseUntil) { fails++; pauseUntil = Date.now() + Math.min(60, 15 * fails) * 1000; } // refus : on attend
      if (!q.cbs.size) queue.delete(url);
      else if (q.tries >= 5) { queue.delete(url); q.cbs.forEach((cb) => cb(null)); }
      pump();
    };
    img.src = url;
  }
  return {
    get(url, time, cb) {
      const img = images.get(url);
      if (img) { images.delete(url); images.set(url, img); cb(img); return; }
      let q = queue.get(url);
      if (!q) { q = { time, cbs: new Set(), tries: 0, busy: false }; queue.set(url, q); }
      q.cbs.add(cb);
      clearTimeout(timer); timer = setTimeout(pump, 0);
    },
    cancel(url, cb) {
      const q = queue.get(url); if (!q) return;
      q.cbs.delete(cb); if (!q.cbs.size && !q.busy) queue.delete(url);
    },
    waitMs,
  };
})();

const RadarLayer = L.GridLayer.extend({
  createTile(coords, done) {
    const c = document.createElement('canvas'); c.width = c.height = 512;
    c._url = `${this.options.base}/512/${coords.z + this.options.zoomOffset}/${coords.x}/${coords.y}/2/1_1.png`;
    c._cb = (img) => { if (img) c.getContext('2d').drawImage(img, 0, 0, 512, 512); done(null, c); };
    // différé : Leaflet doit d'abord enregistrer la tuile avant qu'on la déclare prête
    setTimeout(() => { if (!c._gone) RadarTiles.get(c._url, this.options.time, c._cb); }, 0);
    return c;
  },
});

async function loadRadar() {
  if (document.hidden || window.innerWidth < 768) return; // page pas visible : inutile de consommer
  try {
    const r = await fetch('https://api.rainviewer.com/public/weather-maps.json?_=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json(), host = j.host;
    const past = (j.radar && j.radar.past) || [], now = (j.radar && j.radar.nowcast) || [];
    const frames = past.map((f) => ({ ...f, future: false })).concat(now.map((f) => ({ ...f, future: true })))
      .map((f) => ({ time: f.time, future: f.future, base: host + f.path }));
    if (!frames.length) return;
    const key = frames.map((f) => f.base).join(',');
    if (key === lastRadarKey) { updateRadarLabel(); return; } // rien de neuf
    const wasAtEnd = !radarFrames.length || radarPos >= radarFrames.length - 1.01;
    const oldTime = radarFrames.length ? radarTimeAt(radarPos) / 1000 : 0;
    radarFrames = frames; lastRadarKey = key;
    // on garde les images encore valables, on ne retire que celles sorties de la fenêtre de 2 h
    const bases = new Set(frames.map((f) => f.base));
    radarLayers.forEach((l, k) => { if (!bases.has(l.options.base)) { map.removeLayer(l); radarLayers.delete(k); } });
    $('timeRange').max = String(frames.length - 1);
    if (wasAtEnd) radarPos = past.length - 1; // on se cale sur la dernière image réelle
    else { // on reste à la même heure
      const k = frames.findIndex((f) => f.time > oldTime);
      radarPos = k <= 0 ? 0 : k - 1 + (oldTime - frames[k - 1].time) / (frames[k].time - frames[k - 1].time);
    }
    buildTimelineLabels();
    if (activeLayer === 'radar') renderRadar();
  } catch (e) {
    if (!radarFrames.length) $('tlTime').textContent = 'Radar indispo.';
  }
}
// Dernière image : pleine finesse. Images de l'animation : plus grandes tuiles, 4 fois moins de demandes.
function radarLayer_(i) {
  const fr = radarFrames[i], fine = i === radarFrames.length - 1, key = `${fr.time}:${fine ? 'f' : 'c'}`;
  let l = radarLayers.get(key);
  if (!l) {
    l = new RadarLayer({
      base: fr.base, time: fr.time, opacity: 0, pane: 'radarPane', maxZoom: 11, keepBuffer: 1,
      tileSize: fine ? 512 : 1024, zoomOffset: fine ? -1 : -2, maxNativeZoom: fine ? 8 : 9, // = zoom 7 côté RainViewer
      updateWhenIdle: true, updateWhenZooming: false,
    });
    l.ready = false;
    l.on('loading', () => { l.ready = false; });
    l.on('load', () => { l.ready = true; if (!playing) updateRadarLabel(); });
    l.on('tileunload', (e) => { e.tile._gone = true; RadarTiles.cancel(e.tile._url, e.tile._cb); });
    radarLayers.set(key, l);
  }
  if (!map.hasLayer(l)) l.addTo(map);
  l.setZIndex(i + 1);
  return l;
}
function renderRadar() {
  if (!radarFrames.length) return;
  const n = radarFrames.length;
  radarPos = Math.max(0, Math.min(n - 1, radarPos));
  const i = Math.floor(radarPos), f = radarPos - i;
  const t = f * f * (3 - 2 * f); // adoucissement (smoothstep)
  if (activeLayer === 'radar') {
    // en lecture : toutes les images sont préparées (invisibles) ; à l'arrêt : seulement celles affichées
    const keep = new Set();
    for (let k = 0; k < n; k++) {
      if (!playing && k !== i && !(k === i + 1 && f > 0)) continue;
      const l = radarLayer_(k), o = k === i ? RADAR_OPACITY : (k === i + 1 ? RADAR_OPACITY * t : 0);
      if (l.options.opacity !== o) l.setOpacity(o);
      keep.add(l);
    }
    radarLayers.forEach((l) => { if (!keep.has(l) && map.hasLayer(l)) map.removeLayer(l); });
  }
  $('timeRange').value = String(radarPos);
  updateRadarLabel();
}
function radarReady(pos) {
  const i = Math.floor(pos);
  return radarLayer_(i).ready && (i + 1 >= radarFrames.length || radarLayer_(i + 1).ready);
}
function radarTimeAt(pos) {
  const i = Math.floor(pos), f = pos - i, a = radarFrames[i], b = radarFrames[Math.min(i + 1, radarFrames.length - 1)];
  return (a.time + (b.time - a.time) * f) * 1000;
}
function updateRadarLabel() {
  if (!radarFrames.length) return;
  const ms = radarTimeAt(radarPos);
  const diff = Math.round((ms - Date.now()) / 60000);
  let rel = Math.abs(diff) <= 2 ? "à l'instant" : diff < 0 ? `il y a ${-diff} min` : `dans ${diff} min`;
  const cur = activeLayer === 'radar' ? radarLayer_(Math.floor(radarPos)) : null;
  if (cur && (playing ? radarStalled : !cur.ready)) {
    const s = Math.ceil(RadarTiles.waitMs() / 1000);
    rel = s > 1 ? `chargement… ${s} s` : 'chargement…';
  }
  const html = `${hhmm(ms)}<span class="tl-rel">${rel}</span>`, el = $('tlTime');
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
  el.classList.toggle('future', radarFrames[Math.round(radarPos)].future);
}
function buildTimelineLabels() {
  if (!radarFrames.length) return;
  const n = radarFrames.length;
  $('tlLabels').innerHTML = `<span>${hhmm(radarFrames[0].time * 1000)}</span><span>${hhmm(radarFrames[Math.floor(n / 2)].time * 1000)}</span><span>${hhmm(radarFrames[n - 1].time * 1000)}</span>`;
}
function stepPlay(ts) {
  if (!playing) return;
  const dt = lastTs ? Math.min(100, ts - lastTs) : 16; lastTs = ts;
  radarStalled = !radarReady(radarPos);
  if (!radarStalled) { // sinon on attend l'image au lieu de montrer un trou
    if (endPause > 0) {
      endPause -= dt;
      if (endPause <= 0) radarPos = 0;
    } else {
      radarPos += dt / RADAR_STEP_MS;
      if (radarPos >= radarFrames.length - 1) { radarPos = radarFrames.length - 1; endPause = RADAR_END_PAUSE_MS; }
    }
  }
  renderRadar();
  playRaf = requestAnimationFrame(stepPlay);
}
function play() {
  if (!radarFrames.length) return;
  playing = !playing;
  $('playBtn').textContent = playing ? '❚❚' : '▶';
  $('playBtn').classList.toggle('playing', playing);
  if (playing) {
    if (radarPos >= radarFrames.length - 1) radarPos = 0;
    lastTs = 0; endPause = 0; playRaf = requestAnimationFrame(stepPlay);
  } else {
    radarStalled = false;
    if (playRaf) { cancelAnimationFrame(playRaf); playRaf = null; }
    renderRadar(); // retire les images préparées pour la lecture
  }
}
function hideRadar() { radarLayers.forEach((l) => { if (map.hasLayer(l)) map.removeLayer(l); }); }

/* ============================ Villes : densité selon le zoom et la vue ============================ */
/* ============================ Accès Open-Meteo économe ============================
 * Open-Meteo gratuit : ~600 appels/min, 5 000/h, 10 000/jour, et CHAQUE lieu d'une requête compte.
 * Donc : une seule requête à la fois, cache mémorisé même après rechargement,
 * et pause automatique si le serveur répond 429 (trop de demandes). */
const OM = (() => {
  let cooldownUntil = 0, kind = 'minute', strikes = 0, queue = Promise.resolve();
  // La pause survit au rechargement de la page (sinon chaque rechargement relance des demandes refusées)
  try { const c = JSON.parse(localStorage.getItem('meteopro-om-pause') || '{}'); if (c.until > Date.now()) { cooldownUntil = c.until; kind = c.kind; } } catch (e) {}
  const STORE = 'meteopro-om-cache-v1';
  let disk = {};
  try { disk = JSON.parse(localStorage.getItem(STORE) || '{}'); } catch (e) { disk = {}; }
  let saveT = null;
  function save() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      const now = Date.now();
      Object.keys(disk).forEach((k) => { if (now - disk[k].t > 60 * 60 * 1000) delete disk[k]; });
      const keys = Object.keys(disk);
      if (keys.length > 4000) keys.sort((a, b) => disk[a].t - disk[b].t).slice(0, keys.length - 4000).forEach((k) => delete disk[k]);
      try { localStorage.setItem(STORE, JSON.stringify(disk)); } catch (e) { /* stockage plein ou bloqué */ }
    }, 800);
  }
  const get = (k, ttl) => { const e = disk[k]; return e && Date.now() - e.t < ttl ? e.v : null; };
  const put = (k, v) => { disk[k] = { t: Date.now(), v }; save(); };
  function notice() {
    let el = document.getElementById('omNotice');
    if (!el) { el = document.createElement('div'); el.id = 'omNotice'; el.className = 'om-notice'; document.body.appendChild(el); }
    const left = Math.ceil((cooldownUntil - Date.now()) / 1000);
    if (left <= 0) {
      if (!el.hidden) window.dispatchEvent(new Event('om-ready')); // fin de pause : on recharge les couches
      el.hidden = true; return;
    }
    el.hidden = false;
    const at = new Date(cooldownUntil).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    el.textContent = kind === 'day' ? `Limite du jour Open-Meteo atteinte — températures et vent de retour vers ${at}`
      : kind === 'hour' ? `Limite horaire Open-Meteo atteinte — retour des données vers ${at}`
      : `Open-Meteo limite les demandes — nouvel essai dans ${left} s`;
    setTimeout(notice, 1000);
  }
  const blocked = () => Date.now() < cooldownUntil;
  setTimeout(notice, 0); // pause encore active après rechargement : on l'affiche
  // Budget : on compte les lieux demandés (jour UTC + dernière minute), partagé entre les onglets
  const USE = 'meteopro-om-use';
  function use() {
    const day = new Date().toISOString().slice(0, 10);
    let u = null;
    try { u = JSON.parse(localStorage.getItem(USE) || 'null'); } catch (e) { /* stockage bloqué */ }
    if (!u || u.day !== day) u = { day, n: 0, last: [] };
    u.last = u.last.filter((x) => Date.now() - x[0] < 60000);
    return u;
  }
  function count(n) {
    const u = use(); u.n += n; u.last.push([Date.now(), n]);
    try { localStorage.setItem(USE, JSON.stringify(u)); } catch (e) { /* stockage bloqué */ }
  }
  // Combien de communes on peut encore interroger précisément pour cette vue
  function room() {
    const u = use(), minute = u.last.reduce((s, x) => s + x[1], 0);
    const perView = u.n < 3500 ? 110 : u.n < 6000 ? 40 : u.n < 7500 ? 15 : 0;
    return Math.max(0, Math.min(perView, 380 - minute));
  }
  // Toutes les requêtes passent ici, l'une après l'autre
  function json(url) {
    const run = async () => {
      if (blocked()) throw new Error('pause');
      count((new URL(url).searchParams.get('latitude') || '').split(',').length);
      const r = await fetch(url);
      if (r.status === 429) {
        // Open-Meteo dit quelle limite est dépassée : minute, heure ou jour
        let reason = '';
        try { reason = ((await r.json()).reason || '').toLowerCase(); } catch (e) {}
        const now = new Date();
        if (reason.includes('daily')) {
          kind = 'day'; // remise à zéro à minuit UTC
          cooldownUntil = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 2);
        } else if (reason.includes('hour')) {
          kind = 'hour';
          cooldownUntil = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours() + 1, 2);
        } else {
          kind = 'minute'; strikes++;
          cooldownUntil = Date.now() + Math.min(10 * 60, 65 * Math.pow(2, strikes - 1)) * 1000;
        }
        try { localStorage.setItem('meteopro-om-pause', JSON.stringify({ until: cooldownUntil, kind })); } catch (e) {}
        notice();
        throw new Error('429');
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      strikes = 0;
      return r.json();
    };
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  }
  return { json, get, put, blocked, room, count };
})();

let cityRetry = null, cityReqId = 0, cityDebounce = null;
// Remplit l'écran régulièrement : les plus grandes villes d'abord, puis les communes plus petites
// dans les espaces encore libres. Aucune étiquette ne se chevauche, et chaque zoom en révèle de nouvelles.
function visibleCities() {
  if (!map) return [];
  const b = map.getBounds(), size = map.getSize(), radar = activeLayer === 'radar';
  const sx = radar ? 140 : 100, sy = radar ? 90 : 64, max = radar ? 45 : 110; // écarts en pixels
  const out = [], pts = [];
  for (const c of CITY_DB) { // déjà triées par population
    if (c.lat > b.getNorth() || c.lat < b.getSouth() || c.lon > b.getEast() || c.lon < b.getWest()) continue;
    const p = map.latLngToContainerPoint([c.lat, c.lon]);
    if (p.x < 22 || p.y < 22 || p.x > size.x - 22 || p.y > size.y - 10) continue;
    if (pts.some((q) => Math.abs(q.x - p.x) < sx && Math.abs(q.y - p.y) < sy)) continue;
    pts.push(p); out.push(c);
    if (out.length >= max) break;
  }
  return out;
}
function loadCities() {
  clearTimeout(cityDebounce);
  cityDebounce = setTimeout(doLoadCities, 600);
}
async function doLoadCities() {
  if (!map || activeLayer === 'alerts') { clearCityMarkers(); return; }
  const pick = visibleCities(), id = ++cityReqId, TTL = 30 * 60 * 1000, bounds = map.getBounds();
  if (!pick.length) { clearCityMarkers(); return; }
  const keyOf = (c) => `c:${c.lat.toFixed(2)},${c.lon.toFixed(2)}`;
  let grid = null;
  const build = () => {
    if (id !== cityReqId) return; // une vue plus récente a été demandée
    cityData = pick.map((c) => {
      const cur = OM.get(keyOf(c), TTL);
      if (cur) return { name: c.name, lat: c.lat, lon: c.lon, temp: cur.temperature_2m, cat: catOf(cur.weather_code),
        day: cur.is_day !== 0, wind: cur.wind_speed_10m, gust: cur.wind_gusts_10m, dir: cur.wind_direction_10m };
      // pas encore de relevé propre à cette commune : estimation tirée de la grille déjà chargée (aucune demande)
      if (!grid || !(GridData.sample(grid, grid.known, c.lat, c.lon) > 0.99)) return { name: c.name, temp: null };
      return { name: c.name, lat: c.lat, lon: c.lon, est: true, temp: GridData.sample(grid, grid.temp, c.lat, c.lon),
        gust: GridData.sample(grid, grid.gust, c.lat, c.lon) };
    });
    renderCities();
  };
  build(); // affiche tout de suite ce qui est déjà en cache
  if (activeLayer === 'temp' || activeLayer === 'wind') GridData.get(bounds).then((g) => { grid = g; build(); });
  // Relevés propres à chaque commune, dans la limite du budget Open-Meteo ; le reste garde l'estimation
  const missing = pick.filter((c) => !OM.get(keyOf(c), TTL)).slice(0, OM.room());
  clearTimeout(cityRetry);
  if (!missing.length || OM.blocked()) return;
  try {
    const lats = missing.map((c) => c.lat.toFixed(3)).join(',');
    const lons = missing.map((c) => c.lon.toFixed(3)).join(',');
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=temperature_2m,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,is_day&timezone=auto&wind_speed_unit=kmh`;
    const res = await OM.json(url);
    const arr = Array.isArray(res) ? res : [res];
    missing.forEach((c, i) => { const cur = (arr[i] || {}).current; if (cur) OM.put(keyOf(c), cur); });
    build();
    // limite par minute atteinte : on complète les estimations un peu plus tard
    clearTimeout(cityRetry);
    if (id === cityReqId && cityData.some((c) => c.est) && !document.hidden) cityRetry = setTimeout(loadCities, 45000);
  } catch (e) { /* pause ou réseau : on garde ce qu'on a */ }
}
function clearCityMarkers() { cityMarkers.forEach((m) => map.removeLayer(m)); cityMarkers = []; }
function renderCities() {
  clearCityMarkers();
  if (activeLayer === 'alerts') return;
  cityData.forEach((c) => {
    if (c.temp == null) return;
    let html;
    if (activeLayer === 'temp') {
      // étiquettes sombres, lisibles par-dessus le dégradé de couleurs
      html = `<div class="city-dot temp-tag"><b>${Math.round(c.temp)}°</b></div>`;
    } else if (activeLayer === 'wind') {
      // Sur la couche vent, de petites étiquettes sobres par-dessus l'animation
      html = `<div class="city-dot wind-tag"><b>${Math.round(c.gust || c.wind || 0)}</b></div>`;
    } else {
      html = `<div class="city-dot"><span class="cd-ic">${icon(c.cat, c.day)}</span><b>${Math.round(c.temp)}°</b></div>`;
    }
    const m = L.marker([c.lat, c.lon], { icon: L.divIcon({ className: '', html, iconSize: [0, 0] }), interactive: true, title: c.est ? `${c.name} (estimation)` : c.name }).addTo(map);
    m.on('click', (e) => { L.DomEvent.stopPropagation(e); openPoint(c.lat, c.lon, c.name); });
    cityMarkers.push(m);
  });
}

/* ============================ Grille météo partagée (vent + température) ============================ */
// Points sur un quadrillage fixe en lat/lon dont l'écart dépend du zoom : environ le même nombre de points
// à l'écran quel que soit le zoom. Chaque point est mis en cache 15 min : en se déplaçant, seuls les
// nouveaux points sont demandés à Open-Meteo (économe en requêtes).
const GridData = (() => {
  const TTL = 30 * 60 * 1000; // les modèles ne changent pas plus vite que ça
  const clampLat = (v) => Math.max(-84, Math.min(84, v));
  const wrapLon = (v) => ((((v + 180) % 360) + 360) % 360) - 180;
  const pending = new Map(); // points déjà demandés : la couche vent et la couche température partagent
  // Pas de grille en degrés, calé sur des valeurs « rondes » (0,125° × 2^k) pour être réutilisé entre les zooms.
  // Environ 7 colonnes visibles : ~100 points par écran au lieu de ~500.
  function spacingFor(bounds) {
    const span = Math.min(360, bounds.getEast() - bounds.getWest());
    const target = span / 7;
    let sp = 0.125;
    while (sp * 2 <= target) sp *= 2;
    return Math.min(sp, 16);
  }
  function lattice(bounds) {
    const sp = spacingFor(bounds);
    const n = clampLat(bounds.getNorth()), s = clampLat(bounds.getSouth());
    let w = bounds.getWest(), e = bounds.getEast();
    if (e - w > 360) { w = -180; e = 180; }
    const lat0 = Math.ceil(n / sp) * sp + sp, lat1 = Math.floor(s / sp) * sp - sp; // une rangée de marge
    const lon0 = Math.floor(w / sp) * sp - sp, lon1 = Math.ceil(e / sp) * sp + sp;
    const ny = Math.min(13, Math.round((lat0 - lat1) / sp) + 1), nx = Math.min(18, Math.round((lon1 - lon0) / sp) + 1);
    return { sp, lat0, lon0, nx, ny };
  }
  const keyOf = (lat, lon) => `g2:${clampLat(lat).toFixed(3)},${wrapLon(lon).toFixed(3)}`;
  async function fetchMissing(pts) {
    for (let i = 0; i < pts.length; i += 60) {
      const ch = pts.slice(i, i + 60);
      const lats = ch.map((p) => clampLat(p.lat).toFixed(3)).join(',');
      const lons = ch.map((p) => wrapLon(p.lon).toFixed(3)).join(',');
      const job = OM.json(`https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=ms`)
        .then((res) => {
          const arr = Array.isArray(res) ? res : [res];
          ch.forEach((p, k) => {
            const c = (arr[k] || {}).current || {};
            if (c.temperature_2m == null && c.wind_speed_10m == null) return;
            const sp = c.wind_speed_10m || 0, dir = (c.wind_direction_10m || 0) * Math.PI / 180;
            OM.put(p.key, { temp: c.temperature_2m, u: +(-sp * Math.sin(dir)).toFixed(2), v: +(-sp * Math.cos(dir)).toFixed(2), spd: sp, gust: Math.round((c.wind_gusts_10m || sp) * 3.6) });
          });
        })
        .catch(() => {})
        .finally(() => ch.forEach((p) => pending.delete(p.key)));
      ch.forEach((p) => pending.set(p.key, job));
      await job;
    }
  }
  // Renvoie une grille régulière remplie (valeurs manquantes complétées par les voisins)
  async function get(bounds) {
    const L_ = lattice(bounds), missing = [], waits = new Set();
    for (let j = 0; j < L_.ny; j++) for (let i = 0; i < L_.nx; i++) {
      const lat = L_.lat0 - j * L_.sp, lon = L_.lon0 + i * L_.sp, key = keyOf(lat, lon);
      if (OM.get(key, TTL)) continue;
      if (pending.has(key)) waits.add(pending.get(key));
      else if (!OM.blocked()) missing.push({ lat, lon, key });
    }
    if (missing.length) waits.add(fetchMissing(missing));
    if (waits.size) await Promise.all(waits);
    const temp = [], u = [], v = [], spd = [], gust = [], known = [];
    for (let j = 0; j < L_.ny; j++) for (let i = 0; i < L_.nx; i++) {
      const c = OM.get(keyOf(L_.lat0 - j * L_.sp, L_.lon0 + i * L_.sp), TTL);
      temp.push(c ? c.temp : null); u.push(c ? c.u : 0); v.push(c ? c.v : 0); spd.push(c ? c.spd : 0);
      gust.push(c ? c.gust : 0); known.push(c && c.temp != null ? 1 : 0);
    }
    fillGaps(temp, L_.nx, L_.ny);
    return { ...L_, temp, u, v, spd, gust, known };
  }
  function fillGaps(a, nx, ny) {
    for (let pass = 0; pass < 6; pass++) {
      let left = 0;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const k = j * nx + i; if (a[k] != null) continue;
        let s = 0, c = 0;
        [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dx, dy]) => {
          const x = i + dx, y = j + dy; if (x < 0 || y < 0 || x >= nx || y >= ny) return;
          const vv = a[y * nx + x]; if (vv != null) { s += vv; c++; }
        });
        if (c) a[k] = s / c; else left++;
      }
      if (!left) break;
    }
  }
  // Valeur interpolée (bilinéaire) en un point
  function sample(g, arr, lat, lon) {
    const fx = (lon - g.lon0) / g.sp, fy = (g.lat0 - lat) / g.sp;
    if (fx < 0 || fy < 0 || fx > g.nx - 1 || fy > g.ny - 1) return null;
    const x0 = Math.min(g.nx - 2, Math.floor(fx)), y0 = Math.min(g.ny - 2, Math.floor(fy)), tx = fx - x0, ty = fy - y0;
    const at = (x, y) => { const vv = arr[y * g.nx + x]; return vv == null ? 0 : vv; };
    return at(x0, y0) * (1 - tx) * (1 - ty) + at(x0 + 1, y0) * tx * (1 - ty) + at(x0, y0 + 1) * (1 - tx) * ty + at(x0 + 1, y0 + 1) * tx * ty;
  }
  return { get, sample };
})();

/* Canvas posé sur la carte, recalé à chaque fin de déplacement, masqué pendant l'animation de zoom */
function makeMapCanvas(cls, z) {
  const c = document.createElement('canvas');
  c.className = 'map-canvas ' + cls;
  c.style.zIndex = z;
  map.getPanes().overlayPane.appendChild(c);
  return c;
}
function fitCanvas(c) {
  const s = map.getSize();
  if (c.width !== s.x || c.height !== s.y) { c.width = s.x; c.height = s.y; }
  c.style.width = s.x + 'px'; c.style.height = s.y + 'px';
  L.DomUtil.setPosition(c, map.containerPointToLayerPoint([0, 0]));
}

/* ============================ Carte de température (dégradé météo) ============================ */
const TempField = (() => {
  let canvas, running = false, req = 0, timer = null;
  async function draw() {
    if (!running) return;
    const id = ++req;
    const g = await GridData.get(map.getBounds(), map.getZoom());
    if (id !== req || !running) return;
    if (g.temp.every((v) => v == null)) { // pas encore de données (pause Open-Meteo) : on réessaie plus tard
      canvas.style.opacity = '0'; clearTimeout(timer); timer = setTimeout(draw, 30000); return;
    }
    fitCanvas(canvas);
    const W = canvas.width, H = canvas.height, STEP = 5; // calcul tous les 5 px puis lissage
    const w = Math.ceil(W / STEP), h = Math.ceil(H / STEP);
    const off = document.createElement('canvas'); off.width = w; off.height = h;
    const octx = off.getContext('2d'), img = octx.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const ll = map.containerPointToLatLng([x * STEP + STEP / 2, y * STEP + STEP / 2]);
      const t = GridData.sample(g, g.temp, ll.lat, ll.lng);
      const k = (y * w + x) * 4;
      if (t == null) { img.data[k + 3] = 0; continue; }
      const c = lerpColor(TEMP_STOPS, t);
      img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2]; img.data[k + 3] = 255;
    }
    octx.putImageData(img, 0, 0);
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(off, 0, 0, w * STEP, h * STEP);
    canvas.style.opacity = '0.6'; // la carte reste lisible dessous
  }
  const onZoomStart = () => { if (canvas) canvas.style.opacity = '0'; };
  const onMoveEnd = () => { clearTimeout(timer); timer = setTimeout(draw, 400); };
  return {
    start() {
      if (!canvas) canvas = makeMapCanvas('temp-canvas', 300);
      running = true; canvas.style.display = 'block';
      map.on('zoomstart', onZoomStart); map.on('moveend', onMoveEnd);
      draw();
    },
    stop() {
      running = false; req++;
      if (canvas) canvas.style.display = 'none';
      map.off('zoomstart', onZoomStart); map.off('moveend', onMoveEnd);
    },
  };
})();

/* ============================ Vent animé façon Windy (particules) ============================ */
const WindField = (() => {
  let canvas, ctx, grid = null, parts = [], anim = null, running = false, req = 0, timer = null, zooming = false;
  async function rebuild() {
    if (!running) return;
    const id = ++req;
    const g = await GridData.get(map.getBounds(), map.getZoom());
    if (id !== req || !running) return;
    grid = g; fitCanvas(canvas); ctx.clearRect(0, 0, canvas.width, canvas.height);
    seed(); zooming = false; canvas.style.opacity = '1';
    if (!anim) anim = requestAnimationFrame(frame);
  }
  function seed() {
    const count = Math.max(350, Math.min(1400, Math.round((canvas.width * canvas.height) / 1400)));
    parts = Array.from({ length: count }, fresh);
  }
  function fresh() { return { x: Math.random() * canvas.width, y: Math.random() * canvas.height, age: (Math.random() * 80) | 0 }; }
  function color(sp) {
    const kmh = sp * 3.6;
    if (kmh < 15) return 'rgba(170,225,200,'; if (kmh < 30) return 'rgba(150,220,160,'; if (kmh < 45) return 'rgba(240,220,120,';
    if (kmh < 60) return 'rgba(245,160,90,'; if (kmh < 80) return 'rgba(240,90,90,'; return 'rgba(210,120,230,';
  }
  function frame() {
    anim = null;
    if (!running) return;
    if (!zooming && grid) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = 'rgba(0,0,0,0.93)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = 'source-over';
      ctx.lineWidth = 1.3;
      // vitesse à l'écran : pixels par seconde de vent, indépendante du zoom (le champ reste lisible)
      const k = 0.55;
      for (const p of parts) {
        const ll = map.containerPointToLatLng([p.x, p.y]);
        const u = GridData.sample(grid, grid.u, ll.lat, ll.lng);
        if (u == null || p.age > 85) { Object.assign(p, fresh()); continue; }
        const v = GridData.sample(grid, grid.v, ll.lat, ll.lng), sp = GridData.sample(grid, grid.spd, ll.lat, ll.lng);
        const nx = p.x + u * k, ny = p.y - v * k;
        ctx.strokeStyle = color(sp) + '0.85)';
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(nx, ny); ctx.stroke();
        p.x = nx; p.y = ny; p.age++;
        if (p.x < 0 || p.x > canvas.width || p.y < 0 || p.y > canvas.height) Object.assign(p, fresh());
      }
    }
    anim = requestAnimationFrame(frame);
  }
  // Pendant un déplacement : on recale le canvas et on efface les traînées (elles ne suivraient pas la carte)
  const onMove = () => { if (canvas && !zooming) { fitCanvas(canvas); ctx.clearRect(0, 0, canvas.width, canvas.height); } };
  const onZoomStart = () => { zooming = true; if (canvas) canvas.style.opacity = '0'; };
  const onMoveEnd = () => { clearTimeout(timer); timer = setTimeout(rebuild, 400); };
  return {
    start() {
      if (!canvas) { canvas = makeMapCanvas('wind-canvas', 350); ctx = canvas.getContext('2d'); }
      running = true; canvas.style.display = 'block';
      map.on('move', onMove); map.on('zoomstart', onZoomStart); map.on('moveend', onMoveEnd);
      rebuild();
    },
    stop() {
      running = false; req++;
      if (anim) { cancelAnimationFrame(anim); anim = null; }
      if (canvas) canvas.style.display = 'none';
      map.off('move', onMove); map.off('zoomstart', onZoomStart); map.off('moveend', onMoveEnd);
    },
  };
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
  OM.count(6); // ce panneau pèse plusieurs demandes (5 modèles)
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
  $('timeline').style.display = name === 'radar' ? 'flex' : 'none';
  if (name !== 'radar') { if (playing) play(); hideRadar(); }
  if (name === 'wind') WindField.start(); else WindField.stop();
  if (name === 'temp') TempField.start(); else TempField.stop();
  if (name === 'radar') renderRadar();
  if (name === 'alerts') { clearCityMarkers(); renderAlerts(); } else { renderAlerts(); loadCities(); }
  renderAlertBar();
  renderLegend();
}
function renderLegend() {
  const L = $('legend');
  if (activeLayer === 'temp') {
    const lo = -30, hi = 42;
    const grad = TEMP_STOPS.map((st) => `${rgb(st[1])} ${((st[0] - lo) / (hi - lo) * 100).toFixed(1)}%`).join(',');
    L.innerHTML = `<h4>Température (°C)</h4><div class="legend-bar" style="background:linear-gradient(90deg,${grad})"></div><div class="legend-scale"><span>-30</span><span>-10</span><span>0</span><span>10</span><span>20</span><span>30</span><span>40</span></div>`;
  } else if (activeLayer === 'wind') {
    const row = (c, t) => `<div class="legend-row"><span class="legend-sw" style="background:rgb(${c})"></span>${t}</div>`;
    L.innerHTML = `<h4>Vent moyen (km/h)</h4><div class="legend-rows">
      ${row('170,225,200', '&lt; 15 — faible')}${row('150,220,160', '15–30 — modéré')}${row('240,220,120', '30–45 — assez fort')}
      ${row('245,160,90', '45–60 — fort')}${row('240,90,90', '60–80 — très fort')}${row('210,120,230', '&gt; 80 — tempête')}</div>
      <div class="legend-note">Étiquettes : rafales sur les villes</div>`;
  } else if (activeLayer === 'radar') {
    L.innerHTML = `<h4>Intensité de la pluie</h4><div class="legend-bar" style="background:linear-gradient(90deg,#9cf,#4cf,#28f,#06c,#049,#60a)"></div><div class="legend-scale"><span>faible</span><span>forte</span></div>`;
  } else {
    L.innerHTML = `<h4>Vigilance Météo-France</h4><div class="legend-rows">
      <div class="legend-row"><span class="legend-sw" style="background:${VIG_COLORS[2]}"></span>Jaune — soyez attentif</div>
      <div class="legend-row"><span class="legend-sw" style="background:${VIG_COLORS[3]}"></span>Orange — soyez très vigilant</div>
      <div class="legend-row"><span class="legend-sw" style="background:${VIG_COLORS[4]}"></span>Rouge — vigilance absolue</div></div>`;
  }
}

/* ============================ Vigilances Météo-France ============================ */
// alerts.json est écrit toutes les 15 min par la tâche GitHub (.github/workflows/vigilance.yml),
// à partir de l'API officielle Météo-France. La page n'a jamais besoin de la clé.
const VIG_COLORS = { 1: '#31aa35', 2: '#ffe83d', 3: '#ff9a1f', 4: '#e8202c' };
const VIG_NAMES = { 1: 'Vert', 2: 'Jaune', 3: 'Orange', 4: 'Rouge' };
const PHENO = { 1: 'Vent violent', 2: 'Pluie-inondation', 3: 'Orages', 4: 'Crues', 5: 'Neige-verglas',
  6: 'Canicule', 7: 'Grand froid', 8: 'Avalanches', 9: 'Vagues-submersion' };
let vig = null, vigDay = 'today', deptGeo = null, deptLayer = null;

async function loadAlerts() {
  try { vig = await (await fetch('alerts.json?_=' + Date.now(), { cache: 'no-store' })).json(); }
  catch (e) { vig = null; }
}
async function loadDeptGeo() {
  if (deptGeo) return deptGeo;
  try { deptGeo = await (await fetch('departements.geojson')).json(); } catch (e) { deptGeo = null; }
  return deptGeo;
}
function deptInfo(code) {
  const d = vig && vig[vigDay] && vig[vigDay].depts ? vig[vigDay].depts[code] : null;
  return d || { color: 1, phenomena: [] };
}
async function renderAlerts() {
  if (deptLayer) { map.removeLayer(deptLayer); deptLayer = null; }
  if (activeLayer !== 'alerts') return;
  const geo = await loadDeptGeo();
  if (!geo || activeLayer !== 'alerts') { renderAlertBar(); return; }
  deptLayer = L.geoJSON(geo, {
    style: (f) => {
      const c = deptInfo(f.properties.code).color;
      return { color: 'rgba(10,14,22,.85)', weight: 0.8, fillColor: VIG_COLORS[c] || VIG_COLORS[1], fillOpacity: c >= 2 ? 0.62 : 0.28 };
    },
    onEachFeature: (f, layer) => {
      const info = deptInfo(f.properties.code);
      const list = info.phenomena.filter((p) => p.color >= 2)
        .map((p) => `<div class="vt-row"><span class="vt-dot" style="background:${VIG_COLORS[p.color]}"></span>${esc(PHENO[p.id] || 'Phénomène')} — ${VIG_NAMES[p.color]}</div>`).join('');
      layer.bindTooltip(`<div class="vt-title">${esc(f.properties.nom)} (${esc(f.properties.code)})</div>${list || '<div class="vt-row">Pas de vigilance particulière</div>'}`,
        { sticky: true, className: 'vig-tip', direction: 'top' });
      layer.on('click', (e) => { L.DomEvent.stopPropagation(e); });
    },
  }).addTo(map);
  renderAlertBar();
}
function renderAlertBar() {
  const bar = $('alertBar');
  bar.hidden = activeLayer !== 'alerts';
  if (bar.hidden) return;
  const dayBtns = `<div class="vig-days"><button data-d="today" class="${vigDay === 'today' ? 'on' : ''}">Aujourd'hui</button><button data-d="tomorrow" class="${vigDay === 'tomorrow' ? 'on' : ''}">Demain</button></div>`;
  let body;
  if (!vig || !vig[vigDay]) {
    body = `<div class="alert-item"><span class="a-ic">ℹ</span><div><div class="a-tt">Vigilances pas encore branchées</div><div class="a-ds">Active la tâche automatique GitHub avec ta clé Météo-France pour afficher la carte officielle.</div></div></div>`;
  } else {
    const names = {};
    (deptGeo ? deptGeo.features : []).forEach((f) => { names[f.properties.code] = f.properties.nom; });
    const hot = Object.entries(vig[vigDay].depts || {}).filter(([, d]) => d.color >= 3)
      .sort((a, b) => b[1].color - a[1].color);
    const lvl = { 3: 'severe', 4: 'extreme' };
    body = hot.length
      ? hot.slice(0, 6).map(([code, d]) => {
          const ph = d.phenomena.filter((p) => p.color >= 3).map((p) => PHENO[p.id]).join(', ');
          return `<div class="alert-item alert-${lvl[d.color]}"><span class="a-ic">⚠</span><div><div class="a-tt">${esc(names[code] || code)} — ${VIG_NAMES[d.color]}</div><div class="a-ds">${esc(ph)}</div></div></div>`;
        }).join('') + (hot.length > 6 ? `<div class="a-more">+ ${hot.length - 6} autres départements</div>` : '')
      : `<div class="alert-item"><span class="a-ic">✓</span><div><div class="a-tt">Pas de vigilance orange ou rouge</div><div class="a-ds">Survole un département pour le détail.</div></div></div>`;
    const upd = vig.updated ? new Date(vig.updated) : null;
    if (upd) body += `<div class="a-more">Météo-France · mis à jour à ${hhmm(upd.getTime())}</div>`;
  }
  bar.innerHTML = dayBtns + body;
  bar.querySelectorAll('.vig-days button').forEach((b) => {
    b.onclick = () => { vigDay = b.dataset.d; renderAlerts(); };
  });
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
let started = false;
function start() {
  $('tsSize').textContent = `Ton écran : ${window.innerWidth} px de large.`;
  if (started || window.innerWidth < 768) return; // la barrière CSS prend le relais
  started = true;
  initMap();
  tickClock();
  renderLegend();
  loadRadar();
  loadCities();
  loadAlerts();

  $('playBtn').onclick = play;
  $('timeRange').oninput = (e) => { if (playing) play(); radarPos = +e.target.value; renderRadar(); };
  document.querySelectorAll('.layer').forEach((b) => { b.onclick = () => setLayer(b.dataset.layer); });
  $('panelClose').onclick = () => { $('panel').hidden = true; reflow(); };
  $('searchInput').oninput = onSearch;
  $('searchForm').onsubmit = (e) => e.preventDefault();
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) $('searchRes').hidden = true; });

  // Radar : vérifie les nouvelles images toutes les 2 min (RainViewer publie toutes les 10 min)
  radarTimer = setInterval(loadRadar, 2 * 60 * 1000);
  setInterval(() => { if (!playing) updateRadarLabel(); }, 1000); // « il y a X min » toujours juste
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadRadar(); });
  setInterval(loadCities, 15 * 60 * 1000);
  window.addEventListener('om-ready', () => {
    loadCities();
    if (activeLayer === 'temp') { TempField.stop(); TempField.start(); }
    if (activeLayer === 'wind') { WindField.stop(); WindField.start(); }
  });
  setInterval(() => loadAlerts().then(() => { renderAlerts(); renderAlertBar(); }), 10 * 60 * 1000);
}
window.addEventListener('resize', () => { if (!started) start(); else $('tsSize').textContent = `Ton écran : ${window.innerWidth} px de large.`; });
start();
