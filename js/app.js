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
let isDriveDocument = false;
let pdfJsDoc = null;
let currentPageNum = 1;

const presetSelect = document.getElementById('preset-select');
const dynamicFieldsEl = document.getElementById('dynamic-fields');
const stampText = document.getElementById('stamp-text');
const stampBox = document.getElementById('stamp-box');
const applySaveBtn = document.getElementById('apply-save-btn');
const driveAuthBtn = document.getElementById('drive-auth-btn');
const driveFileBadge = document.getElementById('drive-file-badge');
const fileInput = document.getElementById('file-input');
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

// --- PDF RENDERING ---
async function openPdfBuffer(arrayBuffer, fileName, fromDrive = false) {
  originalPdfBytes = arrayBuffer;
  isDriveDocument = fromDrive;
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

  if (fromDrive) {
    driveAuthBtn.hidden = true;
    fileInput.hidden = true;
    driveFileBadge.hidden = false;
    driveFileBadge.textContent = `Drive: ${fileName}`;
    applySaveBtn.disabled = false;
    statusEl.textContent = 'Stempel platzieren & „Stempel in Drive speichern“ klicken.';
  } else {
    driveFileBadge.hidden = true;
    applySaveBtn.disabled = true;
    statusEl.textContent = 'Lokale Vorschau (Speichern nur für Google Drive-Dateien aktiv).';
  }

  await showPage(1);
}

async function showPage(pageNum) {
  currentPageNum = pageNum;
  const canvas = document.getElementById('pdf-canvas');
  await renderPdfPage(pdfJsDoc, pageNum, canvas);
}

// --- GOOGLE DRIVE AUTH & LOAD ---
async function loadDriveDocument({ silent = false } = {}) {
  try {
    driveAuthBtn.disabled = true;
    statusEl.textContent = 'Verbinde mit Google Drive...';
    await drive.requestToken({ silent });
    driveAuthBtn.hidden = true;

    if (drive.isDriveLaunch) {
      statusEl.textContent = 'PDF wird aus Google Drive geladen...';
      const { arrayBuffer, fileName } = await drive.downloadPdfBytes();
      await openPdfBuffer(arrayBuffer, fileName, true);
    } else {
      statusEl.textContent = 'Mit Google Drive verbunden. Öffne eine PDF-Datei in Drive („Öffnen mit“).';
    }
  } catch {
    // Silent login failed (first visit or expired session) -> show manual connect button
    driveAuthBtn.hidden = false;
    driveAuthBtn.disabled = false;
    statusEl.textContent = 'Bitte auf „Mit Google Drive verbinden“ klicken.';
  }
}

driveAuthBtn.addEventListener('click', () => loadDriveDocument({ silent: false }));

// --- APPLY STAMP & SAVE REVISION TO GOOGLE DRIVE ---
applySaveBtn.addEventListener('click', async () => {
  if (!isDriveDocument || !drive.isDriveLaunch || !originalPdfBytes) return;
  if (!(stampText.value || '').trim()) {
    statusEl.textContent = 'Bitte zuerst Stempeltext eingeben.';
    return;
  }

  try {
    applySaveBtn.disabled = true;
    statusEl.textContent = 'Stempel wird angewendet und in Google Drive gespeichert...';

    const canvas = document.getElementById('pdf-canvas');
    const currentStamp = [{
      pageNum: currentPageNum,
      text: stampText.value,
      color: activeColor,
      leftPx: stampBox.offsetLeft,
      topPx: stampBox.offsetTop,
      widthPx: stampBox.offsetWidth,
      heightPx: stampBox.offsetHeight
    }];

    const modifiedPdfBytes = await burnStampsToPdf(
      originalPdfBytes,
      currentStamp,
      canvas.width,
      canvas.height
    );

    await drive.uploadNewRevision(modifiedPdfBytes);

    // Reload the newly stamped PDF onto the canvas so the burned stamp is immediately visible
    originalPdfBytes = modifiedPdfBytes.buffer;
    pdfJsDoc = await loadPdfDocument(originalPdfBytes);
    await showPage(currentPageNum);

    // Nudge the active stamp box down so a second stamp doesn't overlap the saved one
    const container = document.getElementById('page-container');
    const nextTop = Math.min(
      stampBox.offsetTop + stampBox.offsetHeight + 14,
      container.offsetHeight - stampBox.offsetHeight
    );
    stampBox.style.top = `${Math.max(0, nextTop)}px`;

    statusEl.textContent = 'Stempel gespeichert (neue Revision in Google Drive)!';
  } catch (err) {
    statusEl.textContent = err.message || 'Fehler beim Speichern in Google Drive.';
  } finally {
    applySaveBtn.disabled = false;
  }
});

// --- LOCAL FILE PREVIEW FALLBACK ---
async function loadLocalFile(file) {
  if (!file || file.type !== 'application/pdf') {
    statusEl.textContent = 'Bitte eine gültige PDF-Datei auswählen.';
    return;
  }
  const buffer = await file.arrayBuffer();
  await openPdfBuffer(buffer, file.name, false);
}

fileInput.addEventListener('change', (e) => {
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

// --- BOOTSTRAP ---
(async () => {
  await initPresets();
  await drive.init();

  if (drive.isDriveLaunch) {
    emptyStateMsg.innerHTML = '<strong>Google Drive-Dokument wird geladen...</strong>';
    await loadDriveDocument({ silent: true });
  } else {
    driveAuthBtn.hidden = false;
    statusEl.textContent = 'PDF über Google Drive („Öffnen mit“) starten.';
  }
})();