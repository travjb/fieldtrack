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
function getLocation() {
  if (!('geolocation' in navigator)) {
    gpsStatus.textContent = 'GPS not available — enter coordinates manually.';
    return;
  }
  gpsStatus.textContent = 'Getting location…';
  gpsBtn.disabled = true;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      latEl.value = pos.coords.latitude.toFixed(6);
      lonEl.value = pos.coords.longitude.toFixed(6);
      lastAccuracy = Math.round(pos.coords.accuracy);
      gpsStatus.textContent = `±${lastAccuracy} m`;
      gpsBtn.disabled = false;
    },
    (err) => {
      gpsStatus.textContent = `Location failed: ${err.message}. Enter manually or retry.`;
      gpsBtn.disabled = false;
    },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
  );
}
gpsBtn.addEventListener('click', getLocation);
// Typing coordinates by hand means the GPS accuracy no longer applies.
[latEl, lonEl].forEach((el) => el.addEventListener('input', () => {
  lastAccuracy = null;
  gpsStatus.textContent = 'Manual entry';
}));

// ---- Save ---------------------------------------------------------------
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const lat = parseFloat(latEl.value);
  const lon = parseFloat(lonEl.value);
  if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) {
    return flash('Latitude/longitude out of range.', true);
  }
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
    showView('map');
    map.setView([s.lat, s.lon], 16);
    const m = markerLayer.getLayers().find((l) => l.options.sightingId === id);
    if (m) m.openPopup();
  }
});

// ---- Map ----------------------------------------------------------------
function initMap() {
  if (map) return;
  map = L.map('map').setView(DEFAULT_CENTER, DEFAULT_ZOOM);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
  markerLayer = L.layerGroup().addTo(map);
  renderMarkers();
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
getLocation();

// Ask the browser not to evict stored data under storage pressure.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW registration failed', err));
}
