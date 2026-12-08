import {
  parseFormattedLine,
  loadPdfDocument,
  renderPdfPage,
  burnStampsToPdf
} from './pdf-engine.js';
import { DriveClient } from './drive.js';

// === KONFIGURATION ===
const GOOGLE_CLIENT_ID = '1079315586858-1p2ttmpi89kahuqqr17vrk5dqn1ocsen.apps.googleusercontent.com';

const FALLBACK_PRESETS = [
  {
    id: 'kontonummer',
    name: 'Kontonummer',
    color: '#1d4ed8',
    fields: [{ key: 'konto', label: 'Kontonummer', type: 'text', placeholder: 'z.B. 4200' }],
    template: '**Konto:** {{konto}}'
  },
  {
    id: 'zur-zahlung',
    name: 'Zur Zahlung geben',
    color: '#15803d',
    fields: [
      { key: 'datum', label: 'Datum', type: 'date', default: 'TODAY' },
      { key: 'visum', label: 'Visum', type: 'text', placeholder: 'Kürzel' }
    ],
    template: '**Zur Zahlung geben**\nDatum: {{datum}} | Visum: {{visum}}'
  },
  {
    id: 'freigegeben',
    name: 'Freigegeben',
    color: '#dc2626',
    fields: [
      { key: 'datum', label: 'Datum', type: 'date', default: 'TODAY' },
      { key: 'visum', label: 'Visum', type: 'text', placeholder: 'Kürzel' }
    ],
    template: '**Freigegeben**\nDatum: {{datum}} | Visum: {{visum}}'
  }
];

let presets = [];
let activePreset = null;
let activeColor = '#1d4ed8';
let originalPdfBytes = null;
let originalFileName = 'dokument.pdf';
let pdfJsDoc = null;
let currentPageNum = 1;
let placedStamps = [];

const presetSelect = document.getElementById('preset-select');
const dynamicFieldsEl = document.getElementById('dynamic-fields');
const stampText = document.getElementById('stamp-text');
const stampBox = document.getElementById('stamp-box');
const placedLayer = document.getElementById('placed-stamps-layer');
const applyStampBtn = document.getElementById('apply-stamp-btn');
const saveDriveBtn = document.getElementById('save-drive-btn');
const downloadBtn = document.getElementById('download-btn');
const driveAuthBtn = document.getElementById('drive-auth-btn');
const driveFileBadge = document.getElementById('drive-file-badge');
const emptyStateMsg = document.getElementById('empty-state-msg');
const statusEl = document.getElementById('status');

const drive = new DriveClient(GOOGLE_CLIENT_ID, (msg) => {
  statusEl.textContent = msg;
});

function getTodayIso() {
  return new Date().toISOString().split('T')[0];
}

function formatDateSwiss(isoDate) {
  if (!isoDate || !isoDate.includes('-')) return isoDate;
  const [year, month, day] = isoDate.split('-');
  return `${day}.${month}.${year}`;
}

function renderFormattedHtml(text) {
  const lines = (text || ' ').split('\n');
  return lines.map(line => {
    const segments = parseFormattedLine(line);
    return segments.map(seg => {
      const escaped = seg.text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
      return seg.bold ? `<strong>${escaped}</strong>` : escaped;
    }).join('');
  }).join('\n');
}

// --- PRESETS & DYNAMIC FIELDS ---
async function initPresets() {
  try {
    const res = await fetch('./presets.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    presets = await res.json();
  } catch {
    presets = FALLBACK_PRESETS;
  }

  presetSelect.innerHTML = '';
  presets.forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    presetSelect.appendChild(opt);
  });

  selectPreset(presets[0]?.id);
}

function selectPreset(presetId) {
  activePreset = presets.find(p => p.id === presetId) || presets[0];
  if (!activePreset) return;

  activeColor = activePreset.color || '#1d4ed8';
  dynamicFieldsEl.innerHTML = '';

  (activePreset.fields || []).forEach(field => {
    const wrapper = document.createElement('div');
    wrapper.className = 'field-pair';

    const label = document.createElement('label');
    const inputId = `dyn-field-${field.key}`;
    label.setAttribute('for', inputId);
    label.textContent = `${field.label}:`;

    const input = document.createElement('input');
    input.id = inputId;
    input.type = field.type || 'text';
    input.dataset.key = field.key;

    if (field.type === 'date') {
      input.value = field.default === 'TODAY' ? getTodayIso() : (field.default || '');
    } else {
      input.value = field.default || '';
      if (field.placeholder) input.placeholder = field.placeholder;
    }

    input.addEventListener('input', rebuildTemplateFromFields);

    wrapper.appendChild(label);
    wrapper.appendChild(input);
    dynamicFieldsEl.appendChild(wrapper);
  });

  rebuildTemplateFromFields();
}

function rebuildTemplateFromFields() {
  if (!activePreset) return;
  let text = activePreset.template;

  const inputs = dynamicFieldsEl.querySelectorAll('input[data-key]');
  inputs.forEach(input => {
    const key = input.dataset.key;
    const val = input.type === 'date' ? formatDateSwiss(input.value) : input.value;
    text = text.replaceAll(`{{${key}}}`, val);
  });

  stampText.value = text;
  syncPreview();
}

function syncPreview() {
  stampBox.innerHTML = renderFormattedHtml(stampText.value);
  stampBox.style.borderColor = activeColor;
  stampBox.style.color = activeColor;
}

presetSelect.addEventListener('change', (e) => selectPreset(e.target.value));
stampText.addEventListener('input', syncPreview);

// --- MULTI-STAMP PLACEMENT ---
function renderPlacedStampsForCurrentPage() {
  placedLayer.innerHTML = '';
  const pageStamps = placedStamps.filter(s => s.pageNum === currentPageNum);

  pageStamps.forEach(stamp => {
    const el = document.createElement('div');
    el.className = 'stamp-visual placed-stamp';
    el.style.left = `${stamp.leftPx}px`;
    el.style.top = `${stamp.topPx}px`;
    el.style.borderColor = stamp.color;
    el.style.color = stamp.color;
    el.innerHTML = renderFormattedHtml(stamp.text);

    const removeBtn = document.createElement('button');
    removeBtn.className = 'remove-stamp-btn';
    removeBtn.type = 'button';
    removeBtn.textContent = '×';
    removeBtn.title = 'Stempel entfernen';
    removeBtn.onclick = () => {
      placedStamps = placedStamps.filter(s => s.id !== stamp.id);
      renderPlacedStampsForCurrentPage();
      updateStatusCount();
    };

    el.appendChild(removeBtn);
    placedLayer.appendChild(el);
  });
}

function updateStatusCount() {
  const count = placedStamps.length;
  statusEl.textContent = count > 0
    ? `${count} Stempel übernommen (+ aktueller aktiver Stempel)`
    : 'Stempel platzieren & übernehmen oder direkt speichern.';
}

applyStampBtn.addEventListener('click', () => {
  placedStamps.push({
    id: 'stamp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    pageNum: currentPageNum,
    text: stampText.value || '',
    color: activeColor,
    leftPx: stampBox.offsetLeft,
    topPx: stampBox.offsetTop,
    widthPx: stampBox.offsetWidth,
    heightPx: stampBox.offsetHeight
  });

  renderPlacedStampsForCurrentPage();

  const container = document.getElementById('page-container');
  const nextTop = Math.min(
    stampBox.offsetTop + stampBox.offsetHeight + 12,
    container.offsetHeight - stampBox.offsetHeight
  );
  stampBox.style.top = `${Math.max(0, nextTop)}px`;

  updateStatusCount();
});

// --- PDF INITIALIZATION (SHARED BY DRIVE & LOCAL UPLOAD) ---
async function openPdfBuffer(arrayBuffer, fileName, isFromDrive = false) {
  originalPdfBytes = arrayBuffer;
  originalFileName = fileName;
  placedStamps = [];
  placedLayer.innerHTML = '';

  pdfJsDoc = await loadPdfDocument(originalPdfBytes);

  const pageSelect = document.getElementById('page-select');
  pageSelect.innerHTML = '';
  for (let i = 1; i <= pdfJsDoc.numPages; i++) {
    const opt = document.createElement('option');
    opt.value = i;
    opt.textContent = `Seite ${i} von ${pdfJsDoc.numPages}`;
    pageSelect.appendChild(opt);
  }
  pageSelect.disabled = false;
  pageSelect.onchange = (e) => showPage(Number(e.target.value));

  document.getElementById('empty-state').style.display = 'none';
  document.getElementById('page-container').style.display = 'block';
  applyStampBtn.disabled = false;
  downloadBtn.disabled = false;

  if (isFromDrive) {
    saveDriveBtn.hidden = false;
    saveDriveBtn.disabled = false;
    driveFileBadge.hidden = false;
    driveFileBadge.textContent = `Drive: ${fileName}`;
  } else {
    saveDriveBtn.hidden = true;
    driveFileBadge.hidden = true;
  }

  await showPage(1);
  updateStatusCount();
}

async function showPage(pageNum) {
  currentPageNum = pageNum;
  const canvas = document.getElementById('pdf-canvas');
  await renderPdfPage(pdfJsDoc, pageNum, canvas);
  renderPlacedStampsForCurrentPage();
}

function collectAllStamps() {
  const allStamps = [...placedStamps];
  if ((stampText.value || '').trim()) {
    allStamps.push({
      pageNum: currentPageNum,
      text: stampText.value,
      color: activeColor,
      leftPx: stampBox.offsetLeft,
      topPx: stampBox.offsetTop,
      widthPx: stampBox.offsetWidth,
      heightPx: stampBox.offsetHeight
    });
  }
  return allStamps;
}

// --- GOOGLE DRIVE FLOW ---
async function connectAndLoadDriveFile() {
  try {
    driveAuthBtn.disabled = true;
    statusEl.textContent = 'Verbinde mit Google Drive...';
    await drive.requestToken();
    driveAuthBtn.hidden = true;

    if (drive.isDriveLaunch) {
      statusEl.textContent = 'PDF wird aus Google Drive geladen...';
      const { arrayBuffer, fileName } = await drive.downloadPdfBytes();
      await openPdfBuffer(arrayBuffer, fileName, true);
    } else {
      statusEl.textContent = 'Mit Google Drive verbunden. Öffne eine PDF-Datei direkt in Drive („Öffnen mit“).';
    }
  } catch (err) {
    driveAuthBtn.disabled = false;
    statusEl.textContent = err.message || 'Google Drive-Verbindung fehlgeschlagen.';
  }
}

driveAuthBtn.addEventListener('click', connectAndLoadDriveFile);

saveDriveBtn.addEventListener('click', async () => {
  if (!drive.isDriveLaunch || !originalPdfBytes) return;

  try {
    saveDriveBtn.disabled = true;
    statusEl.textContent = 'Stempel werden erstellt und als neue Revision gespeichert...';

    const canvas = document.getElementById('pdf-canvas');
    const allStamps = collectAllStamps();
    const modifiedPdfBytes = await burnStampsToPdf(
      originalPdfBytes,
      allStamps,
      canvas.width,
      canvas.height
    );

    await drive.uploadNewRevision(modifiedPdfBytes);

    // Update local state so user can continue stamping or see updated state
    originalPdfBytes = modifiedPdfBytes.buffer;
    placedStamps = [];
    renderPlacedStampsForCurrentPage();
    await showPage(currentPageNum);

    statusEl.textContent = `${allStamps.length} Stempel als neue Revision in Google Drive gespeichert!`;
  } catch (err) {
    statusEl.textContent = err.message || 'Fehler beim Speichern in Google Drive.';
  } finally {
    saveDriveBtn.disabled = false;
  }
});

// --- LOCAL FILE UPLOAD & DRAG-AND-DROP FALLBACK ---
async function loadLocalFile(file) {
  if (!file || file.type !== 'application/pdf') {
    statusEl.textContent = 'Bitte eine gültige PDF-Datei auswählen.';
    return;
  }
  const outName = file.name.replace(/\.pdf$/i, '') + '_gestempelt.pdf';
  statusEl.textContent = 'Lokales PDF wird geladen...';
  const buffer = await file.arrayBuffer();
  await openPdfBuffer(buffer, outName, false);
}

document.getElementById('file-input').addEventListener('change', (e) => {
  if (e.target.files[0]) loadLocalFile(e.target.files[0]);
});

const workspace = document.getElementById('workspace');
workspace.addEventListener('dragover', (e) => e.preventDefault());
workspace.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer.files[0]) loadLocalFile(e.dataTransfer.files[0]);
});

// --- DRAGGABLE ACTIVE STAMP ---
let isDragging = false, offsetX = 0, offsetY = 0;
stampBox.addEventListener('mousedown', (e) => {
  isDragging = true;
  offsetX = e.clientX - stampBox.offsetLeft;
  offsetY = e.clientY - stampBox.offsetTop;
});
window.addEventListener('mousemove', (e) => {
  if (!isDragging) return;
  const container = document.getElementById('page-container');
  const maxX = container.offsetWidth - stampBox.offsetWidth;
  const maxY = container.offsetHeight - stampBox.offsetHeight;
  stampBox.style.left = `${Math.max(0, Math.min(e.clientX - offsetX, maxX))}px`;
  stampBox.style.top = `${Math.max(0, Math.min(e.clientY - offsetY, maxY))}px`;
});
window.addEventListener('mouseup', () => { isDragging = false; });

// --- LOCAL DOWNLOAD ---
downloadBtn.addEventListener('click', async () => {
  statusEl.textContent = 'Stempel werden ins PDF geschrieben...';
  const canvas = document.getElementById('pdf-canvas');
  const allStamps = collectAllStamps();

  const modifiedPdfBytes = await burnStampsToPdf(
    originalPdfBytes,
    allStamps,
    canvas.width,
    canvas.height
  );

  const blob = new Blob([modifiedPdfBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = originalFileName.endsWith('_gestempelt.pdf')
    ? originalFileName
    : originalFileName.replace(/\.pdf$/i, '') + '_gestempelt.pdf';
  a.click();
  URL.revokeObjectURL(url);

  statusEl.textContent = `${allStamps.length} Stempel ins PDF geschrieben!`;
});

// --- BOOTSTRAP ---
(async () => {
  await initPresets();
  await drive.init();

  if (drive.isDriveLaunch) {
    emptyStateMsg.innerHTML = '<strong>Google Drive-Dokument erkannt.</strong> Bitte oben auf <em>„Mit Google Drive verbinden“</em> klicken, um das PDF zu laden.';
    statusEl.textContent = 'Bereit zur Google Drive-Anmeldung.';
  } else {
    statusEl.textContent = 'PDF über Google Drive („Öffnen mit“) starten oder lokal auswählen.';
  }
})();