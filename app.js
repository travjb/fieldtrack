// ---- Config -------------------------------------------------------------
// Animals of Mana Pools / the Zambezi Valley, grouped as they appear in the
// species picker. Edit freely. "Other" lets you type any species name.
const SPECIES = {
  'Large mammals': [
    'Elephant', 'Buffalo', 'Hippo', 'Zebra', 'Eland', 'Greater kudu', 'Waterbuck',
    'Nyala', 'Impala', 'Bushbuck', 'Common duiker', "Sharpe's grysbok",
    'Klipspringer', 'Sable antelope', 'Warthog', 'Bushpig',
  ],
  'Predators': [
    'Lion', 'Leopard', 'Cheetah', 'Painted dog (wild dog)', 'Spotted hyena',
    'Side-striped jackal', 'Serval', 'African wildcat', 'Caracal', 'Honey badger',
    'African civet', 'Large-spotted genet', 'Banded mongoose', 'Slender mongoose',
    'White-tailed mongoose', 'African clawless otter',
  ],
  'Primates': ['Chacma baboon', 'Vervet monkey', 'Lesser bushbaby', 'Thick-tailed bushbaby'],
  'Other mammals': ['Ground pangolin', 'Aardvark', 'Porcupine', 'Scrub hare', 'Bat (any)'],
  'Reptiles': ['Nile crocodile', 'Water monitor', 'African rock python', 'Black mamba', 'Tortoise / terrapin (any)'],
  'Birds of conservation interest': [
    'Southern ground hornbill', 'White-backed vulture', 'Lappet-faced vulture',
    'Hooded vulture', 'White-headed vulture', 'Martial eagle', 'Bateleur',
    'African fish eagle', "Pel's fishing owl", 'Saddle-billed stork',
    'Wattled crane', 'African skimmer', 'Carmine bee-eater (colony)',
  ],
};

// Mana Pools, Zimbabwe — used until there's a GPS fix or a sighting.
const DEFAULT_CENTER = [-15.75, 29.35];
const DEFAULT_ZOOM = 11;

// ---- Elements -----------------------------------------------------------
const $ = (id) => document.getElementById(id);
const form = $('sighting-form');
const speciesEl = $('species');
const speciesOtherWrap = $('species-other-wrap');
const speciesOtherEl = $('species-other');
const countEl = $('count');
const notesEl = $('notes');
const formError = $('form-error');
const locCard = document.querySelector('.loc-card');
const locStatus = $('loc-status');
const locOverlay = $('loc-overlay');
const locOverlayText = $('loc-overlay-text');
const gpsRetryBtn = $('gps-retry');
const listEl = $('sighting-list');
const emptyMsg = $('empty-msg');
const countBadge = $('count-badge');

let sightings = [];
let map, markerLayer;   // the big map on the Map tab
let locMap;             // the small map on the Record screen

// ---- Navigation ---------------------------------------------------------
document.querySelectorAll('.bottom-nav button').forEach((btn) => {
  btn.addEventListener('click', () => showView(btn.dataset.view));
});

function showView(name) {
  document.querySelectorAll('.bottom-nav button').forEach((b) =>
    b.setAttribute('aria-selected', String(b.dataset.view === name)));
  document.querySelectorAll('.view').forEach((v) =>
    v.classList.toggle('active', v.id === `view-${name}`));
  if (name === 'map') {
    initMap();
    map.invalidateSize();
    fitToSightings();
  }
  if (name === 'record' && locMap) {
    locMap.invalidateSize();
    if (locMode === 'here') centreLocMapOnMe();
  }
}

// ---- Online/offline indicator ------------------------------------------
function updateNetStatus() { $('net-status').hidden = navigator.onLine; }
window.addEventListener('online', updateNetStatus);
window.addEventListener('offline', updateNetStatus);
updateNetStatus();

// ---- Toast --------------------------------------------------------------
let toastTimer;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3000);
}

// ---- Species & count ----------------------------------------------------
speciesEl.innerHTML = '<option value="">Choose species…</option>' +
  Object.entries(SPECIES).map(([group, names]) =>
    `<optgroup label="${escapeHtml(group)}">` +
    names.map((s) => `<option>${escapeHtml(s)}</option>`).join('') + '</optgroup>').join('') +
  '<option value="Other">Other (type it in)</option>';
speciesEl.addEventListener('change', () => {
  speciesOtherWrap.hidden = speciesEl.value !== 'Other';
  if (!speciesOtherWrap.hidden) speciesOtherEl.focus();
  formError.textContent = '';
});

function setCount(n) { countEl.value = Math.max(1, Math.min(9999, n || 1)); }
$('count-minus').addEventListener('click', () => setCount((parseInt(countEl.value, 10) || 1) - 1));
$('count-plus').addEventListener('click', () => setCount((parseInt(countEl.value, 10) || 0) + 1));
countEl.addEventListener('blur', () => setCount(parseInt(countEl.value, 10)));

// ---- Base maps ----------------------------------------------------------
// Tiles you look at are cached automatically (see sw.js). "Save this area"
// also downloads every tile in the current view, down to close-up detail,
// into a separate cache that is never trimmed — for working with no signal.
const BASEMAPS = {
  Satellite: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics',
    maxNativeZoom: 18,
    downloadable: true,
  },
  Street: {
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap contributors',
    maxNativeZoom: 19,
    downloadable: false, // OpenStreetMap's tile policy forbids bulk downloading
  },
};
let currentBasemap = BASEMAPS[localStorage.getItem('basemap')] ? localStorage.getItem('basemap') : 'Satellite';

function baseLayer(name) {
  const b = BASEMAPS[name];
  return L.tileLayer(b.url, { maxZoom: 19, maxNativeZoom: b.maxNativeZoom, attribution: b.attribution, crossOrigin: true });
}

// "You are here": a blue dot with a faint accuracy circle, one per map.
function meMarker(targetMap) {
  const circle = L.circle([0, 0], {
    radius: 1, color: '#1a73e8', weight: 1, fillOpacity: 0.12, interactive: false,
  });
  const dot = L.circleMarker([0, 0], {
    radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1,
    bubblingMouseEvents: false, interactive: targetMap === map,
  });
  let shown = false;
  return {
    update() {
      if (!myPos) return;
      const ll = [myPos.lat, myPos.lon];
      circle.setLatLng(ll).setRadius(myPos.accuracy);
      dot.setLatLng(ll);
      if (!shown) { circle.addTo(targetMap); dot.addTo(targetMap); shown = true; }
    },
  };
}

// ---- Location: "My location" or "Mark on map" ---------------------------
// GPS is tracked continuously. On the Record screen a small map shows either
// your position, or a fixed pin you drag the map under to mark where the
// animal is (e.g. across the river).
let myPos = null;        // latest GPS fix: { lat, lon, accuracy }
let gpsState = 'waiting'; // waiting | ok | denied | failed | unsupported
let watchId = null;
let locMode = 'here';    // here | mark
let locMe;

function startGps() {
  if (!('geolocation' in navigator)) { gpsState = 'unsupported'; renderLoc(); return; }
  if (watchId !== null) return;
  if (!myPos) gpsState = 'waiting';
  renderLoc();
  watchId = navigator.geolocation.watchPosition(onFix, onGpsError,
    { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 });
}

function stopGps() {
  if (watchId === null) return;
  navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

function onFix(pos) {
  const first = !myPos;
  myPos = {
    lat: pos.coords.latitude,
    lon: pos.coords.longitude,
    accuracy: Math.round(pos.coords.accuracy),
  };
  gpsState = 'ok';
  locMe.update();
  if (locMode === 'here') centreLocMapOnMe();
  else if (first) renderLoc();
  renderLoc();
  renderMyLocation();
}

function onGpsError(err) {
  if (err.code === err.TIMEOUT && myPos) return; // keep the last fix, keep watching
  stopGps();
  gpsState = err.code === err.PERMISSION_DENIED ? 'denied' : 'failed';
  renderLoc();
}

gpsRetryBtn.addEventListener('click', () => { stopGps(); gpsState = 'waiting'; startGps(); });
$('gps-to-mark').addEventListener('click', () => setLocMode('mark'));
document.querySelectorAll('.segmented button').forEach((b) =>
  b.addEventListener('click', () => setLocMode(b.dataset.mode)));

// Save battery: stop GPS while the app is in the background, resume on return.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') startGps();
  else stopGps();
});

function initLocMap() {
  locMap = L.map('loc-map', {
    zoomControl: false, attributionControl: true, maxZoom: 19,
  }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
  locMap.attributionControl.setPrefix(false);
  locMap._base = baseLayer(currentBasemap).addTo(locMap);
  locMe = meMarker(locMap);
  locMap.on('move', () => { if (locMode === 'mark') renderLoc(); });
  setInteractive(false);
}

function setInteractive(on) {
  ['dragging', 'touchZoom', 'doubleClickZoom', 'scrollWheelZoom', 'boxZoom', 'keyboard']
    .forEach((h) => locMap[h] && (on ? locMap[h].enable() : locMap[h].disable()));
}

function centreLocMapOnMe() {
  if (myPos) locMap.setView([myPos.lat, myPos.lon], Math.max(locMap.getZoom(), 16), { animate: false });
}

// mode: 'here' or 'mark'. `at` (optional) is where to start the pin.
function setLocMode(mode, at) {
  locMode = mode;
  document.querySelectorAll('.segmented button').forEach((b) =>
    b.setAttribute('aria-checked', String(b.dataset.mode === mode)));
  locCard.classList.toggle('mark', mode === 'mark');
  setInteractive(mode === 'mark');
  if (mode === 'mark') {
    if (at) locMap.setView(at, Math.max(locMap.getZoom(), 16), { animate: false });
    else if (myPos) locMap.setView([myPos.lat, myPos.lon], Math.max(locMap.getZoom(), 17), { animate: false });
  } else {
    centreLocMapOnMe();
  }
  formError.textContent = '';
  renderLoc();
  // The map box changes height; let Leaflet re-measure once the transition ends.
  setTimeout(() => {
    const c = locMap.getCenter();
    locMap.invalidateSize();
    if (locMode === 'mark') locMap.setView(c, locMap.getZoom(), { animate: false });
    else centreLocMapOnMe();
  }, 230);
}

function renderLoc() {
  if (locMode === 'mark') {
    locOverlay.hidden = true;
    const d = myPos ? L.latLng(myPos.lat, myPos.lon).distanceTo(locMap.getCenter()) : null;
    locStatus.innerHTML = '<strong>Drag the map</strong> to put the pin where the animal is' +
      (d != null ? ` · ${formatDistance(d)} from you` : '');
    return;
  }
  // "My location"
  const overlay = {
    waiting: 'Finding your location…',
    denied: 'Location access is blocked. Allow location for this app in your phone settings, then try again.',
    failed: "Can't get a GPS fix. Check location is turned on.",
    unsupported: "This device can't provide a GPS location.",
  }[gpsState];
  locOverlay.hidden = !overlay;
  if (overlay) {
    locOverlayText.textContent = overlay;
    gpsRetryBtn.hidden = !(gpsState === 'denied' || gpsState === 'failed');
    locStatus.textContent = '';
    return;
  }
  locStatus.innerHTML = myPos.accuracy <= 50
    ? `<strong>At your location</strong> · GPS accurate to ${myPos.accuracy} m`
    : `<strong>At your location</strong> · <span class="warn">GPS is weak (±${myPos.accuracy} m).</span> Use Mark on map if you know the spot.`;
}

function formatDistance(m) {
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
}

// ---- Save ---------------------------------------------------------------
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  formError.textContent = '';
  const species = speciesEl.value === 'Other' ? speciesOtherEl.value.trim() : speciesEl.value;
  if (!species) {
    formError.textContent = speciesEl.value === 'Other' ? 'Type the species name.' : 'Choose a species.';
    (speciesEl.value === 'Other' ? speciesOtherEl : speciesEl).focus();
    return;
  }
  let lat, lon, accuracy = null;
  if (locMode === 'mark') {
    ({ lat, lng: lon } = locMap.getCenter());
  } else if (myPos) {
    ({ lat, lon, accuracy } = myPos);
  } else {
    formError.textContent = 'No GPS location yet. Wait a moment, or use Mark on map.';
    return;
  }

  const now = new Date().toISOString();
  const sighting = {
    uuid: crypto.randomUUID(),
    synced: false,
    deleted: false,
    updatedAt: now,
    timestamp: now,
    lat,
    lon,
    accuracy,
    species,
    tag: '',
    count: Math.max(1, parseInt(countEl.value, 10) || 1),
    notes: notesEl.value.trim(),
  };

  try {
    await DB.add(sighting);
    toast(`Saved: ${sighting.count} × ${species}`);
    speciesEl.value = '';
    speciesOtherEl.value = '';
    speciesOtherWrap.hidden = true;
    setCount(1);
    notesEl.value = '';
    clearPickMarker();
    if (locMode === 'mark') setLocMode('here');
    document.querySelector('main').scrollTo({ top: 0, behavior: 'smooth' });
    await refresh();
    Sync.run();
  } catch (err) {
    formError.textContent = "Sorry, that didn't save. Please try again.";
    console.error(err);
  }
});

// ---- Sightings list -----------------------------------------------------
let pendingCount = 0;

async function refresh() {
  const all = await DB.all();
  pendingCount = all.filter((s) => !s.synced).length;
  sightings = all.filter((s) => !s.deleted).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  renderList();
  renderMarkers();
  renderSync();
}

function dayLabel(iso) {
  const d = new Date(iso), today = new Date();
  const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function renderList() {
  countBadge.textContent = sightings.length || '';
  emptyMsg.hidden = sightings.length > 0;
  let html = '', lastDay = '';
  for (const s of sightings) {
    const day = dayLabel(s.timestamp);
    if (day !== lastDay) { html += `<h3 class="day-head">${day}</h3>`; lastDay = day; }
    html += `
      <div class="sighting" data-id="${s.id}">
        <div class="sighting-count">${s.count}</div>
        <div class="sighting-body">
          <div class="sighting-title">${escapeHtml(s.species)}</div>
          <div class="sighting-meta">${formatTime(s.timestamp)}${s.synced ? '' : '<span class="chip-unsent">Not synced</span>'}</div>
          ${s.notes ? `<p class="sighting-notes">${escapeHtml(s.notes)}</p>` : ''}
          <div class="sighting-actions">
            <button type="button" class="show" data-action="show">Show on map</button>
            <button type="button" class="delete" data-action="delete">Delete</button>
          </div>
        </div>
      </div>`;
  }
  listEl.innerHTML = html;
}

listEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = Number(btn.closest('.sighting').dataset.id);
  const s = sightings.find((x) => x.id === id);
  if (btn.dataset.action === 'delete') {
    if (confirm(`Delete this sighting of ${s.species}?`)) {
      if (!s.synced && !Sync.busy) {
        // Never uploaded, so nothing to tell the server: just remove it.
        await DB.remove(id);
      } else {
        // Uploaded (or uploading now): keep it as a deletion to sync.
        await DB.put({ ...s, deleted: true, synced: false, updatedAt: new Date().toISOString() });
      }
      await refresh();
      Sync.run();
    }
  } else if (btn.dataset.action === 'show') {
    setFollow(false);
    showView('map');
    map.setView([s.lat, s.lon], 16);
    const m = markerLayer.getLayers().find((l) => l.options.sightingId === id);
    if (m) m.openPopup();
  }
});

// ---- Big map ------------------------------------------------------------
let bigMe;

function initMap() {
  if (map) return;
  map = L.map('map', { maxZoom: 19 }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
  map._base = baseLayer(currentBasemap).addTo(map);
  // One plain button that flips between satellite and street map.
  const toggle = L.control({ position: 'topright' });
  toggle.onAdd = () => {
    const btn = L.DomUtil.create('button', 'basemap-btn leaflet-bar');
    btn.type = 'button';
    const label = () => { btn.textContent = currentBasemap === 'Satellite' ? 'Street map' : 'Satellite'; };
    label();
    L.DomEvent.disableClickPropagation(btn);
    L.DomEvent.on(btn, 'click', () => {
      currentBasemap = currentBasemap === 'Satellite' ? 'Street' : 'Satellite';
      localStorage.setItem('basemap', currentBasemap);
      for (const m of [map, locMap]) {
        m.removeLayer(m._base);
        m._base = baseLayer(currentBasemap).addTo(m);
      }
      label();
      updateOfflineUi();
    });
    return btn;
  };
  toggle.addTo(map);
  markerLayer = L.layerGroup().addTo(map);
  bigMe = meMarker(map);
  // Dragging the map stops it following you; the locate button turns it back on.
  map.on('dragstart', () => setFollow(false));
  // Tapping the map drops a pin you can record a sighting at. A tap that just
  // closes an open popup doesn't count.
  map.on('popupclose', () => { popupClosedAt = Date.now(); });
  map.on('click', (e) => {
    if (Date.now() - popupClosedAt < 400) return;
    showPickMarker(e.latlng);
  });
  locateControl.addTo(map);
  renderMarkers();
  renderMyLocation();
  updateOfflineUi();
}

// ---- Offline map areas --------------------------------------------------
const OFFLINE_CACHE = 'fieldtrack-offline-tiles';
const OFFLINE_MAX_ZOOM = 18;
const OFFLINE_MAX_TILES = 8000;
let downloading = false;

const saveAreaBtn = $('save-area-btn');
const clearAreasBtn = $('clear-areas-btn');
const offlineStatus = $('offline-status');

function tilesForView() {
  const b = map.getBounds();
  const urls = [];
  const from = Math.max(map.getZoom() - 3, 1);
  for (let z = from; z <= OFFLINE_MAX_ZOOM; z++) {
    const n = 2 ** z;
    const x0 = lon2tile(b.getWest(), n), x1 = lon2tile(b.getEast(), n);
    const y0 = lat2tile(b.getNorth(), n), y1 = lat2tile(b.getSouth(), n);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      urls.push(BASEMAPS[currentBasemap].url
        .replace('{s}', 'a').replace('{z}', z).replace('{x}', x).replace('{y}', y));
    }
    if (urls.length > OFFLINE_MAX_TILES) break;
  }
  return urls;
}
function lon2tile(lon, n) { return Math.min(n - 1, Math.max(0, Math.floor((lon + 180) / 360 * n))); }
function lat2tile(lat, n) {
  const r = lat * Math.PI / 180;
  return Math.min(n - 1, Math.max(0, Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n)));
}

saveAreaBtn.addEventListener('click', async () => {
  if (downloading) { downloading = false; return; } // second press cancels
  const urls = tilesForView();
  if (urls.length > OFFLINE_MAX_TILES) {
    offlineStatus.textContent = 'That area is too big. Zoom in closer, then try again.';
    return;
  }
  const estMb = Math.max(1, Math.round(urls.length * 0.025));
  if (!confirm(`Save the area you can see for offline use?\n\nThis uses about ${estMb} MB. Best done on Wi-Fi.`)) return;

  downloading = true;
  saveAreaBtn.textContent = 'Stop download';
  const cache = await caches.open(OFFLINE_CACHE);
  let done = 0, failed = 0, next = 0;
  async function worker() {
    while (downloading && next < urls.length) {
      const url = urls[next++];
      try {
        if (!(await cache.match(url, { ignoreVary: true }))) {
          const res = await fetch(url, { mode: 'cors' });
          if (res.ok) await cache.put(url, res); else failed++;
        }
      } catch { failed++; }
      done++;
      offlineStatus.textContent = `Downloading… ${Math.floor(done / urls.length * 100)}%`;
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  const cancelled = !downloading;
  downloading = false;
  saveAreaBtn.textContent = 'Save this area for offline use';
  offlineStatus.textContent = cancelled
    ? 'Stopped. Part of the area was saved.'
    : failed ? "Part of the map didn't download. Try again with a better connection."
             : 'Done. This area of the map now works offline.';
  updateOfflineUi(false);
});

clearAreasBtn.addEventListener('click', async () => {
  if (!confirm('Remove all offline maps from this device? You can save them again later.')) return;
  await caches.delete(OFFLINE_CACHE);
  offlineStatus.textContent = 'Offline maps removed.';
  updateOfflineUi(false);
});

async function updateOfflineUi(setStatus = true) {
  const ok = BASEMAPS[currentBasemap].downloadable;
  saveAreaBtn.disabled = !ok && !downloading;
  const cache = await caches.open(OFFLINE_CACHE);
  const count = (await cache.keys()).length;
  clearAreasBtn.hidden = count === 0;
  if (!setStatus || downloading) return;
  offlineStatus.textContent = !ok
    ? 'Switch to Satellite to save an area for offline use.'
    : count ? 'Offline maps are saved on this device.' : '';
}

// ---- Tapping the big map to record there --------------------------------
let pickMarker = null;
let popupClosedAt = 0;
const pickIcon = L.divIcon({ className: 'pick-pin', iconSize: [22, 22], iconAnchor: [11, 11], popupAnchor: [0, -12] });

function showPickMarker(latlng) {
  clearPickMarker();
  const box = document.createElement('div');
  box.className = 'pick-popup';
  box.innerHTML = '<button type="button" class="primary pick-record">Record sighting here</button>' +
    '<button type="button" class="secondary pick-cancel">Cancel</button>';
  box.querySelector('.pick-record').addEventListener('click', () => {
    map.closePopup();
    showView('record');
    setLocMode('mark', latlng);
  });
  box.querySelector('.pick-cancel').addEventListener('click', clearPickMarker);
  pickMarker = L.marker(latlng, { icon: pickIcon }).bindPopup(box).addTo(map);
  pickMarker.openPopup();
}

function clearPickMarker() {
  if (pickMarker) { pickMarker.remove(); pickMarker = null; }
}

// ---- Following your position on the big map -----------------------------
let mapFollows = true;

const locateControl = L.control({ position: 'topleft' });
locateControl.onAdd = () => {
  const btn = L.DomUtil.create('button', 'locate-btn leaflet-bar');
  btn.type = 'button';
  btn.title = 'Centre on my location';
  btn.setAttribute('aria-label', 'Centre on my location');
  btn.innerHTML = '&#9678;';
  if (mapFollows) btn.classList.add('active');
  L.DomEvent.disableClickPropagation(btn);
  L.DomEvent.on(btn, 'click', () => {
    setFollow(true);
    if (myPos) map.setView([myPos.lat, myPos.lon], Math.max(map.getZoom(), 16));
    else startGps();
  });
  return btn;
};

function setFollow(on) {
  mapFollows = on;
  const btn = document.querySelector('.locate-btn');
  if (btn) btn.classList.toggle('active', on);
}

function renderMyLocation() {
  if (!map || !myPos) return;
  bigMe.update();
  if (mapFollows && isMapVisible()) {
    map.setView([myPos.lat, myPos.lon], Math.max(map.getZoom(), 15), { animate: true });
  }
}

function isMapVisible() {
  return $('view-map').classList.contains('active');
}

function renderMarkers() {
  if (!map) return;
  markerLayer.clearLayers();
  sightings.forEach((s) => {
    L.marker([s.lat, s.lon], { sightingId: s.id })
      .bindPopup(`<strong>${escapeHtml(s.species)} × ${s.count}</strong><br>` +
        `${dayLabel(s.timestamp)}, ${formatTime(s.timestamp)}` +
        (s.notes ? `<br>${escapeHtml(s.notes)}` : ''))
      .addTo(markerLayer);
  });
}

function fitToSightings() {
  if (mapFollows && myPos) {
    map.setView([myPos.lat, myPos.lon], Math.max(map.getZoom(), 15));
    return;
  }
  if (!sightings.length) return;
  const bounds = L.latLngBounds(sightings.map((s) => [s.lat, s.lon]));
  map.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
}

// ---- Sync UI ------------------------------------------------------------
const syncPill = $('sync-pill');
syncPill.addEventListener('click', () => showView('sync'));

function renderSync() {
  // Header pill
  let text, cls = '';
  if (!Sync.configured()) text = 'Saved on phone';
  else if (!Sync.signedIn) { text = 'Please log in'; cls = 'error'; }
  else if (Sync.busy) text = 'Syncing…';
  else if (pendingCount) { text = `${pendingCount} to sync`; cls = 'pending'; }
  else text = 'All synced';
  syncPill.textContent = text;
  syncPill.className = `pill ${cls}`;

  // Sync tab
  $('sync-unconfigured').hidden = Sync.configured();
  $('signin-form').hidden = !Sync.configured() || Sync.signedIn;
  $('signed-in').hidden = !Sync.configured() || !Sync.signedIn;
  if (!Sync.signedIn) return;
  $('user-email').textContent = Sync.email || '';
  $('sync-detail').textContent =
    (pendingCount ? `${pendingCount} sighting(s) waiting to sync — they'll sync when you have signal. ` : 'Everything is synced. ') +
    (Sync.lastSync ? `Last synced ${formatDate(new Date(Sync.lastSync).toISOString())}.` : '');
  $('sync-error').textContent = Sync.lastError || '';
  $('sync-now').disabled = Sync.busy;
}

// After each sync attempt, re-read records (their synced flags may have changed).
Sync.onChange(() => refresh());

$('signin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('signin-msg');
  msg.textContent = 'Logging in…';
  try {
    await Sync.signIn($('signin-email').value.trim(), $('signin-password').value);
    $('signin-password').value = '';
    msg.textContent = '';
  } catch (err) {
    msg.textContent = err instanceof TypeError ? "Can't log in without signal. Try again when you have signal." : err.message;
  }
});

$('sync-now').addEventListener('click', () => Sync.run());

$('signout-btn').addEventListener('click', () => {
  const warn = pendingCount
    ? `${pendingCount} sighting(s) haven't synced yet. They'll stay on this phone and sync after you log in again. Log out?`
    : 'Log out? Your sightings stay on this phone.';
  if (confirm(warn)) Sync.signOut();
});

// Sync whenever there's a chance: coming back online, reopening the app, and every minute while open.
window.addEventListener('online', () => Sync.run());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') Sync.run();
});
setInterval(() => { if (pendingCount) Sync.run(); }, 60_000);

// ---- Helpers ------------------------------------------------------------
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function formatDate(iso) {
  return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}
function formatTime(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// ---- Startup ------------------------------------------------------------
initLocMap();
refresh().then(() => Sync.run());
startGps();

// Ask the browser not to evict stored data under storage pressure.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW registration failed', err));
  // When an update has installed, reload once so it shows straight away
  // (not only the next time the app is opened). Skipped on first install.
  if (navigator.serviceWorker.controller) {
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      location.reload();
    });
  }
}
