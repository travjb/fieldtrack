// ---- Config -------------------------------------------------------------
// Edit this list to suit your survey. "Other" lets you type a species name.
const SPECIES = [
  'African elephant',
  'Black rhino',
  'White rhino',
  'Lion',
  'Leopard',
  'Giraffe',
  'Zebra',
  'Buffalo',
  'Other',
];

const DEFAULT_CENTER = [54.5, -2.5]; // used until a GPS fix or a sighting exists
const DEFAULT_ZOOM = 5;

// ---- Elements -----------------------------------------------------------
const $ = (id) => document.getElementById(id);
const form = $('sighting-form');
const latEl = $('lat');
const lonEl = $('lon');
const gpsBtn = $('gps-btn');
const gpsStatus = $('gps-status');
const speciesEl = $('species');
const speciesOtherWrap = $('species-other-wrap');
const speciesOtherEl = $('species-other');
const saveMsg = $('save-msg');
const listEl = $('sighting-list');
const emptyMsg = $('empty-msg');
const countBadge = $('count-badge');

let lastAccuracy = null;
let sightings = [];
let map, markerLayer;

// ---- Tabs ---------------------------------------------------------------
document.querySelectorAll('.tabs button').forEach((btn) => {
  btn.addEventListener('click', () => showView(btn.dataset.view));
});

function showView(name) {
  document.querySelectorAll('.tabs button').forEach((b) =>
    b.setAttribute('aria-selected', String(b.dataset.view === name)));
  document.querySelectorAll('.view').forEach((v) =>
    v.classList.toggle('active', v.id === `view-${name}`));
  if (name === 'map') {
    initMap();
    map.invalidateSize();
    fitToSightings();
  }
}

// ---- Online/offline indicator ------------------------------------------
function updateNetStatus() {
  const el = $('net-status');
  el.textContent = navigator.onLine ? 'Online' : 'Offline';
  el.classList.toggle('offline', !navigator.onLine);
}
window.addEventListener('online', updateNetStatus);
window.addEventListener('offline', updateNetStatus);
updateNetStatus();

// ---- Species dropdown ---------------------------------------------------
speciesEl.innerHTML = '<option value="">Select species…</option>' +
  SPECIES.map((s) => `<option>${escapeHtml(s)}</option>`).join('');
speciesEl.addEventListener('change', () => {
  const other = speciesEl.value === 'Other';
  speciesOtherWrap.hidden = !other;
  speciesOtherEl.required = other;
});

// ---- GPS ----------------------------------------------------------------
// The location is tracked continuously and fills the (read-only) lat/lon,
// unless a point has been picked on the map. The retry button only appears
// when GPS has failed.
let myPos = null;        // latest fix: { lat, lon, accuracy }
let pickedPos = null;    // point tapped on the map: { lat, lon }
let watchId = null;
const useGpsBtn = $('use-gps-btn');

function startGps() {
  if (!('geolocation' in navigator)) {
    gpsStatus.textContent = 'GPS not available on this device.';
    return;
  }
  if (watchId !== null) return;
  gpsBtn.hidden = true;
  if (!myPos) gpsStatus.textContent = 'Getting location…';
  watchId = navigator.geolocation.watchPosition(onFix, onGpsError,
    { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 });
}

function stopGps() {
  if (watchId === null) return;
  navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

function onFix(pos) {
  myPos = {
    lat: pos.coords.latitude,
    lon: pos.coords.longitude,
    accuracy: Math.round(pos.coords.accuracy),
  };
  gpsBtn.hidden = true;
  if (!pickedPos) fillFormFromGps();
  renderMyLocation();
}

function onGpsError(err) {
  if (err.code === err.TIMEOUT && myPos) return; // keep the last fix, keep watching
  gpsBtn.hidden = false;
  stopGps();
  if (pickedPos) return; // the picked point is in use; don't overwrite its status
  gpsStatus.textContent = err.code === err.PERMISSION_DENIED
    ? 'Location permission denied — allow it in your browser settings, then retry.'
    : `Location failed: ${err.message}`;
}

function fillFormFromGps() {
  if (!myPos) {
    latEl.value = lonEl.value = '';
    lastAccuracy = null;
    gpsStatus.textContent = 'Getting location…';
    return;
  }
  latEl.value = myPos.lat.toFixed(6);
  lonEl.value = myPos.lon.toFixed(6);
  lastAccuracy = myPos.accuracy;
  gpsStatus.textContent = `Live GPS · ±${lastAccuracy} m`;
}

gpsBtn.addEventListener('click', () => {
  stopGps();
  startGps();
});

function usePickedPoint(lat, lon) {
  pickedPos = { lat, lon };
  latEl.value = lat.toFixed(6);
  lonEl.value = lon.toFixed(6);
  lastAccuracy = null;
  gpsStatus.textContent = 'Picked on map';
  useGpsBtn.hidden = false;
}

function useGps() {
  pickedPos = null;
  useGpsBtn.hidden = true;
  clearPickMarker();
  fillFormFromGps();
}
useGpsBtn.addEventListener('click', useGps);

// Save battery: stop GPS while the app is in the background, resume on return.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') startGps();
  else stopGps();
});

// ---- Save ---------------------------------------------------------------
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const pos = pickedPos || myPos;
  if (!pos) return flash('No GPS location yet — wait for a fix, or pick a point on the map.', true);
  const { lat, lon } = pos;
  const species = speciesEl.value === 'Other' ? speciesOtherEl.value.trim() : speciesEl.value;
  if (!species) return flash('Choose a species.', true);

  const now = new Date().toISOString();
  const sighting = {
    uuid: crypto.randomUUID(),
    synced: false,
    deleted: false,
    updatedAt: now,
    timestamp: now,
    lat,
    lon,
    accuracy: lastAccuracy,
    species,
    tag: $('tag').value.trim(),
    count: Math.max(1, parseInt($('count').value, 10) || 1),
    notes: $('notes').value.trim(),
  };

  try {
    await DB.add(sighting);
    flash(`Saved: ${sighting.count} × ${species}`);
    // Keep location (likely recording more at the same spot); clear the rest.
    $('tag').value = '';
    $('count').value = 1;
    $('notes').value = '';
    speciesEl.value = '';
    speciesOtherEl.value = '';
    speciesEl.dispatchEvent(new Event('change'));
    await refresh();
    Sync.run();
  } catch (err) {
    flash(`Could not save: ${err.message}`, true);
  }
});

let flashTimer;
function flash(text, isError = false) {
  saveMsg.textContent = text;
  saveMsg.classList.toggle('error', isError);
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (saveMsg.textContent = ''), 4000);
}

// ---- List ---------------------------------------------------------------
let pendingCount = 0;

async function refresh() {
  const all = await DB.all();
  pendingCount = all.filter((s) => !s.synced).length;
  sightings = all.filter((s) => !s.deleted).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  renderList();
  renderMarkers();
  renderSync();
}

function renderList() {
  countBadge.textContent = sightings.length || '';
  emptyMsg.hidden = sightings.length > 0;
  listEl.innerHTML = sightings.map((s) => `
    <li data-id="${s.id}">
      <div class="item-head">
        <strong>${escapeHtml(s.species)} × ${s.count}</strong>
        <span class="muted small">${formatDate(s.timestamp)}</span>
      </div>
      <div class="item-meta">
        ${s.tag ? `Tag: ${escapeHtml(s.tag)} · ` : ''}${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}${s.accuracy != null ? ` (±${s.accuracy} m)` : ''}${s.synced ? '' : ' · <span class="unsynced">Not synced</span>'}
      </div>
      ${s.notes ? `<p class="item-notes">${escapeHtml(s.notes)}</p>` : ''}
      <div class="item-actions">
        <button class="link" data-action="show">Show on map</button>
        <button class="danger" data-action="delete">Delete</button>
      </div>
    </li>`).join('');
}

listEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = Number(btn.closest('li').dataset.id);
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

// ---- Map ----------------------------------------------------------------
function initMap() {
  if (map) return;
  map = L.map('map', { maxZoom: 19 }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
  const layers = {};
  for (const [name, b] of Object.entries(BASEMAPS)) {
    layers[name] = L.tileLayer(b.url, {
      maxZoom: 19, maxNativeZoom: b.maxNativeZoom, attribution: b.attribution, crossOrigin: true,
    });
  }
  const saved = localStorage.getItem('basemap');
  currentBasemap = BASEMAPS[saved] ? saved : 'Satellite';
  layers[currentBasemap].addTo(map);
  L.control.layers(layers, null, { position: 'topright' }).addTo(map);
  map.on('baselayerchange', (e) => {
    currentBasemap = e.name;
    localStorage.setItem('basemap', e.name);
    updateOfflineUi();
  });
  markerLayer = L.layerGroup().addTo(map);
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

// ---- Base maps & offline areas ------------------------------------------
// Tiles you look at are cached automatically (see sw.js). "Save this area"
// also downloads every tile in the current view, down to street level, into
// a separate cache that is never trimmed — for working with no signal.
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
const OFFLINE_CACHE = 'fieldtrack-offline-tiles';
const OFFLINE_MAX_ZOOM = 18;
const OFFLINE_MAX_TILES = 8000;
let currentBasemap = 'Satellite';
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
    offlineStatus.textContent = 'That area is too big to save in one go — zoom in a bit and try again.';
    return;
  }
  const estMb = Math.round(urls.length * 0.025);
  if (!confirm(`Download ${urls.length} satellite tiles (about ${estMb} MB) for this area?`)) return;

  downloading = true;
  saveAreaBtn.textContent = 'Cancel download';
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
      offlineStatus.textContent = `Downloading… ${done} / ${urls.length}`;
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  const cancelled = !downloading;
  downloading = false;
  saveAreaBtn.textContent = 'Save this area for offline';
  offlineStatus.textContent = cancelled
    ? `Stopped. ${done - failed} tiles saved.`
    : `Saved ${done - failed} tiles` + (failed ? ` (${failed} failed — try again with signal)` : '') + '.';
  updateOfflineUi(false);
});

clearAreasBtn.addEventListener('click', async () => {
  if (!confirm('Delete all saved offline map areas?')) return;
  await caches.delete(OFFLINE_CACHE);
  offlineStatus.textContent = 'Offline areas deleted.';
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
    : count ? `${count} tiles saved for offline use.` : 'Nothing saved for offline use yet.';
}

// ---- Picking a point on the map -----------------------------------------
let pickMarker = null;
let popupClosedAt = 0;
const pickIcon = L.divIcon({ className: 'pick-pin', iconSize: [22, 22], iconAnchor: [11, 11], popupAnchor: [0, -12] });

function showPickMarker(latlng) {
  clearPickMarker();
  const box = document.createElement('div');
  box.innerHTML = `<strong>${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}</strong><br>` +
    '<button type="button" class="pick-record">Record sighting here</button> ' +
    '<button type="button" class="link pick-cancel">Cancel</button>';
  box.querySelector('.pick-record').addEventListener('click', () => {
    usePickedPoint(latlng.lat, latlng.lng);
    map.closePopup();
    showView('record');
    speciesEl.focus();
  });
  box.querySelector('.pick-cancel').addEventListener('click', () => {
    if (pickedPos) useGps(); else clearPickMarker();
  });
  pickMarker = L.marker(latlng, { icon: pickIcon }).bindPopup(box).addTo(map);
  pickMarker.openPopup();
}

function clearPickMarker() {
  if (pickMarker) { pickMarker.remove(); pickMarker = null; }
}

// ---- "You are here" on the map ------------------------------------------
let mapFollows = true;
let myDot, myAccuracyCircle;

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
    else { gpsStatus.textContent = 'Getting location…'; startGps(); }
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
  const ll = [myPos.lat, myPos.lon];
  if (!myDot) {
    myAccuracyCircle = L.circle(ll, {
      radius: myPos.accuracy, color: '#1a73e8', weight: 1, fillOpacity: 0.12, interactive: false,
    }).addTo(map);
    myDot = L.circleMarker(ll, {
      radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1,
      bubblingMouseEvents: false,
    }).bindPopup('You are here').addTo(map);
  } else {
    myDot.setLatLng(ll);
    myAccuracyCircle.setLatLng(ll).setRadius(myPos.accuracy);
  }
  if (mapFollows && isMapVisible()) {
    map.setView(ll, Math.max(map.getZoom(), 15), { animate: true });
  }
}

function isMapVisible() {
  return document.getElementById('view-map').classList.contains('active');
}

function renderMarkers() {
  if (!map) return;
  markerLayer.clearLayers();
  sightings.forEach((s) => {
    L.marker([s.lat, s.lon], { sightingId: s.id })
      .bindPopup(`<strong>${escapeHtml(s.species)} × ${s.count}</strong><br>` +
        `${formatDate(s.timestamp)}` +
        (s.tag ? `<br>Tag: ${escapeHtml(s.tag)}` : '') +
        (s.notes ? `<br>${escapeHtml(s.notes)}` : ''))
      .addTo(markerLayer);
  });
}

function fitToSightings() {
  if (mapFollows && myPos) {
    map.setView([myPos.lat, myPos.lon], Math.max(map.getZoom(), 15));
    return;
  }
  if (!sightings.length) {
    const lat = parseFloat(latEl.value), lon = parseFloat(lonEl.value);
    if (!isNaN(lat) && !isNaN(lon)) map.setView([lat, lon], 14);
    return;
  }
  const bounds = L.latLngBounds(sightings.map((s) => [s.lat, s.lon]));
  map.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
}

// ---- CSV export ---------------------------------------------------------
$('export-btn').addEventListener('click', () => {
  if (!sightings.length) return alert('No sightings to export.');
  const cols = ['id', 'timestamp', 'latitude', 'longitude', 'accuracy_m', 'species', 'tag', 'count', 'notes'];
  const rows = [...sightings].reverse().map((s) => [
    s.uuid, s.timestamp, s.lat, s.lon, s.accuracy ?? '', s.species, s.tag, s.count, s.notes,
  ]);
  const csv = [cols, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  // BOM so Excel opens UTF-8 (accents, symbols) correctly.
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `sightings-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ---- Sync UI ------------------------------------------------------------
const syncPill = $('sync-pill');
syncPill.addEventListener('click', () => showView('sync'));

function renderSync() {
  // Header pill
  let text, cls = '';
  if (!Sync.configured()) text = 'Sync off';
  else if (!Sync.signedIn) { text = 'Not signed in'; cls = 'error'; }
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
    (pendingCount ? `${pendingCount} change(s) waiting to upload. ` : 'Everything is uploaded. ') +
    (Sync.lastSync ? `Last synced ${formatDate(new Date(Sync.lastSync).toISOString())}.` : 'Not synced yet.');
  $('sync-error').textContent = Sync.lastError || '';
  $('sync-now').disabled = Sync.busy;
}

// After each sync attempt, re-read records (their synced flags may have changed).
Sync.onChange(() => refresh());

$('signin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('signin-msg');
  msg.textContent = 'Signing in…';
  try {
    await Sync.signIn($('signin-email').value.trim(), $('signin-password').value);
    $('signin-password').value = '';
    msg.textContent = '';
  } catch (err) {
    msg.textContent = err instanceof TypeError ? "Couldn't reach the server. Are you online?" : err.message;
  }
});

$('sync-now').addEventListener('click', () => Sync.run());

$('signout-btn').addEventListener('click', () => {
  const warn = pendingCount
    ? `${pendingCount} change(s) haven't uploaded yet. They stay on this phone and will upload after you sign in again. Sign out?`
    : 'Sign out? Your sightings stay on this phone.';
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

// ---- Startup ------------------------------------------------------------
refresh().then(() => Sync.run());
startGps();

// Ask the browser not to evict stored data under storage pressure.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW registration failed', err));
}
