// Popup = remote control tipis. SELURUH logika seleksi ada di content.js —
// popup hanya mengirim pesan (versi lama menduplikasi logika seleksi di sini
// dan hasilnya berbeda dari content script, itu salah satu sumber bug v1).
'use strict';

const $ = (id) => document.getElementById(id);
let injectedOnce = false;
let settingsSynced = false;
let pollTimer = null;

function setStatus(text) { $('status').textContent = text; }

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

function readPopupSettings() {
  return {
    batchSize: parseInt($('batchSize').value, 10),
    downloadWaitSec: parseInt($('waitSec').value, 10),
    autoDownload: $('autoDownload').checked,
    skipDone: $('skipDone').checked
  };
}

function applySettings(s) {
  if (!s || settingsSynced) return;
  settingsSynced = true;
  if (s.batchSize != null) $('batchSize').value = s.batchSize;
  if (s.downloadWaitSec != null) $('waitSec').value = s.downloadWaitSec;
  if (s.autoDownload != null) $('autoDownload').checked = !!s.autoDownload;
  if (s.skipDone != null) $('skipDone').checked = !!s.skipDone;
}

// Kirim pesan ke content script. Bila belum terinjeksi (tab dibuka sebelum
// extension dipasang), injeksi content.js lalu coba lagi sekali.
async function send(type, payload) {
  const tab = await activeTab();
  if (!tab || !tab.url || !tab.url.includes('photos.google.com')) {
    setStatus('❌ Buka https://photos.google.com dulu (tab aktif), lalu buka popup ini lagi.');
    return null;
  }
  const message = Object.assign({ type }, payload || {});
  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (e) {
    if (injectedOnce) {
      setStatus('⚠️ Panel extension belum ada di halaman. Reload tab Google Photos (F5), lalu coba lagi.');
      return null;
    }
    injectedOnce = true;
    setStatus('⏳ Menyuntikkan panel ke halaman…');
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      try { await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['styles.css'] }); } catch (e) { /* CSS sudah ada dari content_scripts */ }
    } catch (injectErr) {
      setStatus('❌ Gagal menyuntikkan panel: ' + injectErr.message);
      return null;
    }
    await new Promise((r) => setTimeout(r, 800));
    try {
      return await chrome.tabs.sendMessage(tab.id, message);
    } catch (e2) {
      setStatus('⚠️ Panel belum merespons. Reload tab Google Photos (F5).');
      return null;
    }
  }
}

function showStatusFromResponse(resp) {
  if (!resp || !resp.status) return;
  const s = resp.status;
  applySettings(s.settings);
  const lines = [];
  if (s.status) lines.push(s.status);
  lines.push(
    `Batch ${s.batchCount}/${s.batchSize} • Selesai ${s.doneCount} • Gagal ${s.failedCount}` +
    ` • Di DOM ${s.domPhotoCount} • Terpilih(DOM) ${s.domSelectedCount}`
  );
  if (s.paused) lines.push('⏸ PAUSED' + (s.pauseReason === 'manual-download' ? ' — menunggu download manual + Resume di panel halaman' : ''));
  setStatus(lines.join('\n'));
  $('pauseBtn').textContent = s.paused ? '▶ Resume' : '⏸ Pause';
  $('startBtn').disabled = !!s.running;
}

async function refreshStatus() {
  const resp = await send('GP_GET_STATUS');
  if (resp) showStatusFromResponse(resp);
}

$('startBtn').addEventListener('click', async () => {
  setStatus('⏳ Memulai… — pantau panel di halaman Photos. Popup ini boleh ditutup.');
  const resp = await send('GP_START', { settings: readPopupSettings() });
  if (resp) showStatusFromResponse(resp);
});
$('stopBtn').addEventListener('click', async () => {
  const resp = await send('GP_STOP');
  if (resp) showStatusFromResponse(resp);
});
$('pauseBtn').addEventListener('click', async () => {
  const resp = await send('GP_PAUSE_TOGGLE');
  if (resp) showStatusFromResponse(resp);
});
$('selectVisibleBtn').addEventListener('click', async () => {
  setStatus('⏳ Selecting visible…');
  const resp = await send('GP_SELECT_VISIBLE', { settings: readPopupSettings() });
  if (resp) showStatusFromResponse(resp);
});
$('clearBtn').addEventListener('click', async () => {
  setStatus('⏳ Clearing…');
  const resp = await send('GP_CLEAR');
  if (resp) showStatusFromResponse(resp);
});

// Poll status selama popup terbuka
refreshStatus();
pollTimer = setInterval(refreshStatus, 2000);
window.addEventListener('unload', () => { if (pollTimer) clearInterval(pollTimer); });
