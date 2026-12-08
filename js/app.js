import {
  parseFormattedLine,
  loadPdfDocument,
  readPdfWorkflowTags,
  renderPdfPage,
  burnStampsToPdf
} from './pdf-engine.js';
import { DriveClient } from './drive.js';

// === KONFIGURATION ===
const GOOGLE_CLIENT_ID = '1079315586858-1p2ttmpi89kahuqqr17vrk5dqn1ocsen.apps.googleusercontent.com';
const GOOGLE_API_KEY = 'AIzaSyCvwR1s0RpU6bgMLtpdKXbSo9VdtxKqwAg';

const FALLBACK_PRESETS = [
  {
    id: 'review',
    name: 'Rechnung prüfen',
    color: '#15803d',
    fields: [],
    template: '**Leistung erhalten**\n**Rechnung geprüft**\n**zur Zahlung gegeben**\n{{datum}} {{visum}}'
  },
  {
    id: 'assignment',
    name: 'Konto zuweisen',
    color: '#1d4ed8',
    allowedUsers: ['michael.wachter@ipt.ch'],
    allowedGroups: ['fa@ipt.ch'],
    fields: [
      { key: 'konto', label: 'Kontonummer', type: 'text', placeholder: 'z.B. 4200' }
    ],
    template: '**Kontonummer:**\n{{konto}}\n{{datum}} {{visum}}'
  },
  {
    id: 'approve',
    name: 'Rechnung freigeben',
    color: '#dc2626',
    allowedUsers: ['michael.wachter@ipt.ch'],
    allowedGroups: ['fa@ipt.ch'],
    fields: [],
    template: '**Rechnung formell geprüft**\n**und freigegeben**\n{{datum}} {{visum}}'
  }
];

const PRESET_METADATA_MAP = {
  review: { flagKey: 'reviewed', byKey: 'reviewed_by' },
  assignment: { flagKey: 'assigned', byKey: 'assigned_by' },
  approve: { flagKey: 'approved', byKey: 'approved_by' }
};

let presets = [];
let activePreset = null;
let activeColor = '#15803d';
let originalPdfBytes = null;
let currentFileName = 'rechnung.pdf';
let isExistingDriveFile = false;
let workflowCompleted = false;
let currentWorkflowProperties = {};
let currentUserEmail = '';
let currentUserGroups = [];
let pdfJsDoc = null;
let currentPageNum = 1;

const presetSelect = document.getElementById('preset-select');
const dynamicFieldsEl = document.getElementById('dynamic-fields');
const stampText = document.getElementById('stamp-text');
const stampBox = document.getElementById('stamp-box');
const applySaveBtn = document.getElementById('apply-save-btn');
const pickFolderBtn = document.getElementById('pick-folder-btn');
const driveAuthBtn = document.getElementById('drive-auth-btn');
const driveFileBadge = document.getElementById('drive-file-badge');
const fileInput = document.getElementById('file-input');
const emptyStateMsg = document.getElementById('empty-state-msg');
const statusEl = document.getElementById('status');

const drive = new DriveClient(GOOGLE_CLIENT_ID, GOOGLE_API_KEY, (msg) => {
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

function getRequiredPresetIdFromMetadata(properties = {}) {
  const isReviewed = properties.reviewed === 'true';
  const isAssigned = properties.assigned === 'true';
  const isApproved = properties.approved === 'true';

  if (isApproved) return null;
  if (!isReviewed) return 'review';
  if (!isAssigned) return 'assignment';
  return 'approve';
}

function isUserAllowedForPreset(preset, email, groups = []) {
  if (!preset) return false;

  const allowedUsers = Array.isArray(preset.allowedUsers) ? preset.allowedUsers : [];
  const allowedGroups = Array.isArray(preset.allowedGroups) ? preset.allowedGroups : [];

  if (allowedUsers.length === 0 && allowedGroups.length === 0) return true;

  const normalizedEmail = (email || '').trim().toLowerCase();
  if (normalizedEmail && allowedUsers.some(u => u.trim().toLowerCase() === normalizedEmail)) {
    return true;
  }

  const normalizedUserGroups = new Set(groups.map(g => g.trim().toLowerCase()));
  if (allowedGroups.some(g => normalizedUserGroups.has(g.trim().toLowerCase()))) {
    return true;
  }

  return false;
}

function formatWorkflowBadge(fileName, properties = {}, isNewUpload = false) {
  if (isNewUpload) {
    const folderLabel = drive.targetFolderName ? ` → Ordner: ${drive.targetFolderName}` : ' → Meine Ablage';
    return `Neuer Upload: ${fileName}${folderLabel}`;
  }
  const steps = [];
  if (properties.reviewed === 'true') {
    steps.push(`reviewed${properties.reviewed_by ? ` (${properties.reviewed_by})` : ''}`);
  }
  if (properties.assigned === 'true') {
    steps.push(`assigned${properties.assigned_by ? ` (${properties.assigned_by})` : ''}`);
  }
  if (properties.approved === 'true') {
    steps.push(`approved${properties.approved_by ? ` (${properties.approved_by})` : ''}`);
  }
  const suffix = steps.length ? ` [${steps.join(' · ')}]` : ' [neu]';
  return `Drive: ${fileName}${suffix}`;
}

function setStampBoxVisible(visible) {
  stampBox.hidden = !visible;
  stampBox.style.display = visible ? 'block' : 'none';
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

  renderPresetOptions(null);
  selectPreset(presets[0]?.id);
}

function renderPresetOptions(allowedPresetId = null, isCompleted = false) {
  presetSelect.innerHTML = '';

  if (isCompleted) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Alle Stempel abgeschlossen';
    presetSelect.appendChild(opt);
    presetSelect.disabled = true;
    return;
  }

  const visiblePresets = allowedPresetId
    ? presets.filter(p => p.id === allowedPresetId)
    : presets;

  visiblePresets.forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    presetSelect.appendChild(opt);
  });

  presetSelect.disabled = visiblePresets.length <= 1;
}

function clearActiveStampUI() {
  activePreset = null;
  dynamicFieldsEl.innerHTML = '';
  dynamicFieldsEl.hidden = true;
  stampText.value = '';
  setStampBoxVisible(false);
  applySaveBtn.disabled = true;
}

function selectPreset(presetId) {
  if (!presetId) {
    clearActiveStampUI();
    return;
  }

  activePreset = presets.find(p => p.id === presetId) || presets[0];
  if (!activePreset) return;

  activeColor = activePreset.color || '#15803d';
  dynamicFieldsEl.innerHTML = '';

  const fields = activePreset.fields || [];
  dynamicFieldsEl.hidden = fields.length === 0;

  fields.forEach(field => {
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
    input.value = field.default || '';
    if (field.placeholder) input.placeholder = field.placeholder;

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

  text = text.replaceAll('{{datum}}', formatDateSwiss(getTodayIso()));
  text = text.replaceAll('{{visum}}', currentUserEmail || '');

  const inputs = dynamicFieldsEl.querySelectorAll('input[data-key]');
  inputs.forEach(input => {
    const key = input.dataset.key;
    text = text.replaceAll(`{{${key}}}`, input.value);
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

function applyWorkflowState(properties = {}, isNewLocalUpload = false) {
  currentWorkflowProperties = { ...properties };
  const requiredId = getRequiredPresetIdFromMetadata(currentWorkflowProperties);

  if (!requiredId) {
    workflowCompleted = true;
    renderPresetOptions(null, true);
    clearActiveStampUI();
    pickFolderBtn.hidden = true;
    statusEl.textContent = 'Workflow abgeschlossen: Rechnung ist bereits freigegeben.';
    return;
  }

  workflowCompleted = false;
  renderPresetOptions(requiredId, false);
  selectPreset(requiredId);

  if (!drive.isAuthenticated) {
    setStampBoxVisible(true);
    pickFolderBtn.hidden = true;
    applySaveBtn.disabled = true;
    applySaveBtn.textContent = 'Zuerst mit Google Drive verbinden';
    statusEl.textContent = 'Bitte zuerst oben auf „Mit Google Drive verbinden“ klicken.';
    return;
  }

  pickFolderBtn.hidden = !isNewLocalUpload;

  if (isUserAllowedForPreset(activePreset, currentUserEmail, currentUserGroups)) {
    setStampBoxVisible(true);
    applySaveBtn.disabled = false;
    applySaveBtn.textContent = isNewLocalUpload
      ? 'In Drive hochladen & speichern'
      : 'Stempel in Drive speichern';
    statusEl.textContent = isNewLocalUpload
      ? `Zielordner wählen (optional), Stempel „${activePreset.name}“ platzieren & hochladen.`
      : `Nächster Schritt: „${activePreset.name}“ platzieren & speichern.`;
  } else {
    setStampBoxVisible(false);
    applySaveBtn.disabled = true;
    dynamicFieldsEl.querySelectorAll('input').forEach(el => { el.disabled = true; });
    statusEl.textContent = `Keine Berechtigung für „${activePreset.name}“ (angemeldet als ${currentUserEmail}).`;
  }
}

// --- GOOGLE PICKER FOLDER SELECTION ---
pickFolderBtn.addEventListener('click', async () => {
  if (!drive.isAuthenticated) return;
  try {
    pickFolderBtn.disabled = true;
    const picked = await drive.openFolderPicker();
    if (picked) {
      pickFolderBtn.textContent = `Ordner: ${picked.name}`;
      driveFileBadge.textContent = formatWorkflowBadge(currentFileName, currentWorkflowProperties, true);
      statusEl.textContent = `Zielordner „${picked.name}“ ausgewählt.`;
    }
  } catch (err) {
    statusEl.textContent = err.message || 'Ordnerauswahl fehlgeschlagen.';
  } finally {
    pickFolderBtn.disabled = false;
  }
});

// --- PDF RENDERING ---
async function openPdfBuffer(arrayBuffer, fileName, existingDriveFile = false, properties = {}) {
  originalPdfBytes = arrayBuffer;
  currentFileName = fileName;
  isExistingDriveFile = existingDriveFile;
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

  const pdfTags = await readPdfWorkflowTags(originalPdfBytes);
  const mergedProps = { ...pdfTags, ...properties };

  if (existingDriveFile) {
    driveAuthBtn.hidden = true;
    fileInput.hidden = true;
    pickFolderBtn.hidden = true;
    driveFileBadge.hidden = false;
    driveFileBadge.textContent = formatWorkflowBadge(fileName, mergedProps, false);
    applyWorkflowState(mergedProps, false);
  } else {
    driveFileBadge.hidden = false;
    driveFileBadge.textContent = formatWorkflowBadge(fileName, mergedProps, true);
    applyWorkflowState(mergedProps, true);
  }

  await showPage(1);
}

async function showPage(pageNum) {
  currentPageNum = pageNum;
  const canvas = document.getElementById('pdf-canvas');
  await renderPdfPage(pdfJsDoc, pageNum, canvas);
}

// --- GOOGLE DRIVE AUTH & LOAD ---
async function initDriveSession({ silent = false } = {}) {
  try {
    driveAuthBtn.disabled = true;
    statusEl.textContent = 'Verbinde mit Google Drive...';
    await drive.requestToken({ silent });
    driveAuthBtn.hidden = true;

    const userInfo = await drive.ensureUserLoaded();
    currentUserEmail = userInfo.userEmail;
    currentUserGroups = userInfo.userGroups;

    if (drive.isDriveLaunch) {
      statusEl.textContent = 'PDF und Metadaten werden aus Google Drive geladen...';
      const { arrayBuffer, fileName, properties } = await drive.downloadPdfBytes();
      await openPdfBuffer(arrayBuffer, fileName, true, properties);
    } else if (originalPdfBytes) {
      applyWorkflowState(currentWorkflowProperties, !isExistingDriveFile);
    } else {
      rebuildTemplateFromFields();
      statusEl.textContent = `Verbunden als ${currentUserEmail}. PDF hierhin ziehen oder oben auswählen.`;
    }
  } catch {
    driveAuthBtn.hidden = false;
    driveAuthBtn.disabled = false;
    statusEl.textContent = 'Bitte auf „Mit Google Drive verbinden“ klicken.';
  }
}

driveAuthBtn.addEventListener('click', () => initDriveSession({ silent: false }));

// --- APPLY STAMP & SAVE (NEW FILE UPLOAD OR EXISTING FILE REVISION) ---
applySaveBtn.addEventListener('click', async () => {
  if (workflowCompleted || currentWorkflowProperties.approved === 'true') {
    statusEl.textContent = 'Workflow bereits abgeschlossen.';
    applySaveBtn.disabled = true;
    setStampBoxVisible(false);
    return;
  }
  if (!drive.isAuthenticated || !originalPdfBytes || !activePreset) return;
  if (!isUserAllowedForPreset(activePreset, currentUserEmail, currentUserGroups)) {
    statusEl.textContent = `Keine Berechtigung für „${activePreset.name}“.`;
    return;
  }
  if (!(stampText.value || '').trim()) {
    statusEl.textContent = 'Bitte zuerst Stempeltext eingeben.';
    return;
  }

  try {
    // If uploading a new local file and no folder was chosen yet, prompt Google Picker automatically
    if (!isExistingDriveFile && !drive.targetFolderId) {
      statusEl.textContent = 'Bitte Zielordner in Google Drive auswählen...';
      const picked = await drive.openFolderPicker();
      if (!picked) {
        statusEl.textContent = 'Upload abgebrochen (kein Zielordner ausgewählt).';
        return;
      }
      pickFolderBtn.textContent = `Ordner: ${picked.name}`;
    }

    applySaveBtn.disabled = true;
    statusEl.textContent = isExistingDriveFile
      ? 'Stempel und Metadaten werden in Google Drive gespeichert...'
      : 'Gestempeltes PDF wird in Google Drive hochgeladen...';

    const metaConfig = PRESET_METADATA_MAP[activePreset.id];
    const metaTag = metaConfig?.flagKey || '';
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
      canvas.height,
      metaTag
    );

    const newProps = metaConfig
      ? {
          [metaConfig.flagKey]: 'true',
          [metaConfig.byKey]: currentUserEmail || 'unknown'
        }
      : {};

    let updatedProperties;
    if (isExistingDriveFile) {
      updatedProperties = await drive.uploadNewRevisionWithMetadata(modifiedPdfBytes, newProps);
    } else {
      const created = await drive.createNewPdfInDrive(
        modifiedPdfBytes,
        currentFileName,
        newProps,
        drive.targetFolderId
      );
      isExistingDriveFile = true;
      fileInput.hidden = true;
      pickFolderBtn.hidden = true;
      updatedProperties = created.properties || newProps;
    }

    const mergedProps = { ...currentWorkflowProperties, ...newProps, ...updatedProperties };

    originalPdfBytes = modifiedPdfBytes.buffer;
    pdfJsDoc = await loadPdfDocument(originalPdfBytes);
    await showPage(currentPageNum);

    const container = document.getElementById('page-container');
    const nextTop = Math.min(
      stampBox.offsetTop + stampBox.offsetHeight + 14,
      container.offsetHeight - stampBox.offsetHeight
    );
    stampBox.style.top = `${Math.max(0, nextTop)}px`;

    driveFileBadge.textContent = formatWorkflowBadge(drive.fileName || currentFileName, mergedProps, false);
    applyWorkflowState(mergedProps, false);
  } catch (err) {
    if (!workflowCompleted) applySaveBtn.disabled = false;
    statusEl.textContent = err.message || 'Fehler beim Speichern in Google Drive.';
  }
});

// --- DIRECT LOCAL PDF UPLOAD & DRAG-AND-DROP SHORTCUT ---
async function handleLocalFileSelection(file) {
  if (!file || file.type !== 'application/pdf') {
    statusEl.textContent = 'Bitte eine gültige PDF-Datei auswählen.';
    return;
  }
  const buffer = await file.arrayBuffer();
  await openPdfBuffer(buffer, file.name, false, {});
}

fileInput.addEventListener('change', (e) => {
  if (e.target.files[0]) handleLocalFileSelection(e.target.files[0]);
});

const workspace = document.getElementById('workspace');
workspace.addEventListener('dragover', (e) => e.preventDefault());
workspace.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer.files[0]) handleLocalFileSelection(e.dataTransfer.files[0]);
});

// --- DRAGGABLE ACTIVE STAMP ---
let isDragging = false, offsetX = 0, offsetY = 0;
stampBox.addEventListener('mousedown', (e) => {
  if (workflowCompleted) return;
  isDragging = true;
  offsetX = e.clientX - stampBox.offsetLeft;
  offsetY = e.clientY - stampBox.offsetTop;
});
window.addEventListener('mousemove', (e) => {
  if (!isDragging || workflowCompleted) return;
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
  }
  await initDriveSession({ silent: true });
})();