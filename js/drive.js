const SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.install',
  'https://www.googleapis.com/auth/cloud-identity.groups.readonly'
].join(' ');

const REDIRECT_URI = `${window.location.origin}${window.location.pathname}`;
const SAVED_FOLDER_KEY = 'ipt_stamper_last_folder';

export class DriveClient {
  // Private in-memory fields (never exposed to sessionStorage, localStorage, or URL hashes)
  #accessToken = null;
  #tokenExpiresAt = 0;
  #tokenClient = null;
  #pendingResolve = null;
  #pendingReject = null;

  constructor(clientId, onStatusChange) {
    this.clientId = clientId;
    this.onStatus = onStatusChange || (() => {});
    this.rawStateParam = null;
    this.fileId = null;
    this.targetFolderId = null;
    this.targetFolderName = null;
    this.fileName = null;
    this.properties = {};
    this.userEmail = '';
    this.userGroups = [];

    this._restoreSavedFolder();
    this._parseLaunchState();
  }

  _restoreSavedFolder() {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVED_FOLDER_KEY) || 'null');
      if (saved && typeof saved.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(saved.id)) {
        this.targetFolderId = saved.id;
        this.targetFolderName = String(saved.name || saved.id);
      }
    } catch {
      // Ignore storage errors
    }
  }

  setTargetFolder(id, name) {
    const cleanId = id && /^[a-zA-Z0-9_-]+$/.test(id) ? id : null;
    this.targetFolderId = cleanId;
    this.targetFolderName = cleanId ? String(name || cleanId) : null;
    try {
      if (cleanId) {
        localStorage.setItem(
          SAVED_FOLDER_KEY,
          JSON.stringify({ id: this.targetFolderId, name: this.targetFolderName })
        );
      } else {
        localStorage.removeItem(SAVED_FOLDER_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }

  parseFolderIdFromInput(rawInput) {
    const trimmed = (rawInput || '').trim();
    if (!trimmed) return null;
    const urlMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
    if (urlMatch) return urlMatch[1];
    const idParamMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (idParamMatch) return idParamMatch[1];
    if (/^[a-zA-Z0-9_-]{10,}$/.test(trimmed)) return trimmed;
    return null;
  }

  _parseLaunchState() {
    const queryParams = new URLSearchParams(window.location.search);
    const stateParam = queryParams.get('state');
    if (stateParam) {
      this.rawStateParam = stateParam;
      try {
        const parsed = JSON.parse(stateParam);
        const rawFileId = parsed.ids?.[0] ?? null;
        this.fileId = rawFileId && /^[a-zA-Z0-9_-]+$/.test(rawFileId) ? rawFileId : null;
        if (parsed.folderId && /^[a-zA-Z0-9_-]+$/.test(parsed.folderId)) {
          this.targetFolderId = parsed.folderId;
        }
      } catch {
        this.fileId = null;
      }
    }

    // Strip any leftover OAuth code/scope parameters from Drive's redirect URL
    if (queryParams.has('code') || queryParams.has('scope') || queryParams.has('iss')) {
      const cleanUrl = this.rawStateParam
        ? `${REDIRECT_URI}?state=${encodeURIComponent(this.rawStateParam)}`
        : REDIRECT_URI;
      window.history.replaceState(null, '', cleanUrl);
    }
  }

  get isDriveLaunch() {
    return Boolean(this.fileId);
  }

  get isAuthenticated() {
    return Boolean(this.#accessToken && Date.now() < this.#tokenExpiresAt);
  }

  init() {
    return new Promise((resolve) => {
      const setup = () => {
        this.#tokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: this.clientId,
          scope: SCOPES,
          callback: (resp) => {
            if (resp.error || !resp.access_token) {
              if (this.#pendingReject) {
                this.#pendingReject(new Error(resp.error || 'token_error'));
              }
              return;
            }
            const expiresIn = Number(resp.expires_in || 3500);
            this.#accessToken = resp.access_token;
            this.#tokenExpiresAt = Date.now() + (expiresIn - 60) * 1000;
            if (this.#pendingResolve) {
              this.#pendingResolve(true);
            }
          },
          error_callback: (err) => {
            if (this.#pendingReject) {
              this.#pendingReject(new Error(err?.type || 'popup_closed'));
            }
          }
        });
        resolve();
      };

      if (window.google?.accounts?.oauth2) {
        setup();
      } else {
        window.addEventListener('load', setup, { once: true });
      }
    });
  }

  requestToken({ silent = false } = {}) {
    if (this.isAuthenticated) {
      return Promise.resolve(true);
    }
    return new Promise((resolve, reject) => {
      this.#pendingResolve = resolve;
      this.#pendingReject = reject;
      this.#tokenClient.requestAccessToken({ prompt: silent ? '' : 'consent' });
    });
  }

  async _authHeaders(extra = {}) {
    if (!this.isAuthenticated) {
      await this.requestToken({ silent: true });
    }
    return {
      Authorization: `Bearer ${this.#accessToken}`,
      ...extra
    };
  }

  async listFolders(parentId = null) {
    const queryParts = [
      "mimeType = 'application/vnd.google-apps.folder'",
      'trashed = false'
    ];
    if (parentId) {
      if (!/^[a-zA-Z0-9_-]+$/.test(parentId)) {
        throw new Error('Ungültige Ordner-ID.');
      }
      queryParts.push(`'${parentId}' in parents`);
    }

    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set('q', queryParts.join(' and '));
    url.searchParams.set('fields', 'files(id, name)');
    url.searchParams.set('orderBy', 'name');
    url.searchParams.set('pageSize', '50');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');

    const res = await fetch(url.toString(), {
      headers: await this._authHeaders()
    });
    if (!res.ok) throw new Error(`Ordner konnten nicht geladen werden (${res.status})`);
    const data = await res.json();
    return data.files || [];
  }

  async createFolder(name, parentId = null) {
    const metadata = {
      name: String(name).trim(),
      mimeType: 'application/vnd.google-apps.folder'
    };
    if (parentId && /^[a-zA-Z0-9_-]+$/.test(parentId)) {
      metadata.parents = [parentId];
    }

    const res = await fetch(
      'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name',
      {
        method: 'POST',
        headers: await this._authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(metadata)
      }
    );
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Ordner konnte nicht erstellt werden (${res.status}): ${errText}`);
    }
    return res.json();
  }

  async ensureUserLoaded() {
    await this.fetchUserEmail();
    await this.fetchUserGroups(this.userEmail);
    return { userEmail: this.userEmail, userGroups: this.userGroups };
  }

  async fetchUserEmail() {
    if (this.userEmail) return this.userEmail;
    const res = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)',
      { headers: await this._authHeaders() }
    );
    if (!res.ok) return '';
    const data = await res.json();
    this.userEmail = data.user?.emailAddress || '';
    return this.userEmail;
  }

  async fetchUserGroups(email = this.userEmail) {
    if (!email) return [];
    const safeEmail = email.replaceAll("'", '');
    const groups = new Set();
    let pageToken = '';

    do {
      const url = new URL('https://cloudidentity.googleapis.com/v1/groups/-/memberships:searchDirectGroups');
      url.searchParams.set('query', `member_key_id == '${safeEmail}'`);
      if (pageToken) url.searchParams.set('pageToken', pageToken);

      const res = await fetch(url.toString(), {
        headers: await this._authHeaders()
      });

      if (!res.ok) {
        console.warn('Gruppenabfrage fehlgeschlagen:', res.status);
        break;
      }

      const data = await res.json();
      for (const m of data.memberships || []) {
        const groupEmail = m.groupKey?.id;
        if (groupEmail) groups.add(groupEmail.trim().toLowerCase());
      }
      pageToken = data.nextPageToken || '';
    } while (pageToken);

    this.userGroups = [...groups];
    return this.userGroups;
  }

  async fetchFileMetadata(fileId = this.fileId) {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,properties&supportsAllDrives=true`,
      { headers: await this._authHeaders() }
    );
    if (!res.ok) throw new Error(`Metadaten konnten nicht geladen werden (${res.status})`);
    const meta = await res.json();
    this.fileName = meta.name;
    this.properties = meta.properties || {};
    return meta;
  }

  async downloadPdfBytes(fileId = this.fileId) {
    await this.ensureUserLoaded();
    const meta = await this.fetchFileMetadata(fileId);
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      { headers: await this._authHeaders() }
    );
    if (!res.ok) throw new Error(`PDF konnte nicht von Drive geladen werden (${res.status})`);
    const arrayBuffer = await res.arrayBuffer();
    return {
      arrayBuffer,
      fileName: meta.name,
      properties: this.properties,
      userEmail: this.userEmail,
      userGroups: this.userGroups
    };
  }

  async createNewPdfInDrive(pdfBytes, fileName, newProperties = {}, folderId = this.targetFolderId) {
    const metadata = {
      name: fileName,
      mimeType: 'application/pdf',
      properties: newProperties
    };
    if (folderId && /^[a-zA-Z0-9_-]+$/.test(folderId)) {
      metadata.parents = [folderId];
    }

    const boundary = 'ipt_stamper_boundary_' + crypto.randomUUID();
    const encoder = new TextEncoder();

    const part1 = encoder.encode(
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: application/pdf\r\n\r\n`
    );
    const part2 = new Uint8Array(pdfBytes);
    const closing = encoder.encode(`\r\n--${boundary}--`);

    const multipartBody = new Uint8Array(part1.length + part2.length + closing.length);
    multipartBody.set(part1, 0);
    multipartBody.set(part2, part1.length);
    multipartBody.set(closing, part1.length + part2.length);

    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,properties',
      {
        method: 'POST',
        headers: await this._authHeaders({
          'Content-Type': `multipart/related; boundary=${boundary}`
        }),
        body: multipartBody
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Drive-Upload fehlgeschlagen (${res.status}): ${errText}`);
    }

    const created = await res.json();
    this.fileId = created.id;
    this.fileName = created.name;
    this.properties = created.properties || newProperties;

    const newState = JSON.stringify({ ids: [this.fileId], action: 'open' });
    window.history.replaceState(null, '', `${REDIRECT_URI}?state=${encodeURIComponent(newState)}`);

    return created;
  }

  async uploadNewRevisionWithMetadata(pdfBytes, newProperties = {}, fileId = this.fileId) {
    const mediaRes = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&supportsAllDrives=true`,
      {
        method: 'PATCH',
        headers: await this._authHeaders({ 'Content-Type': 'application/pdf' }),
        body: pdfBytes
      }
    );
    if (!mediaRes.ok) {
      const errText = await mediaRes.text();
      throw new Error(`Drive-Upload fehlgeschlagen (${mediaRes.status}): ${errText}`);
    }

    if (Object.keys(newProperties).length > 0) {
      const metaRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,properties&supportsAllDrives=true`,
        {
          method: 'PATCH',
          headers: await this._authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ properties: newProperties })
        }
      );
      if (!metaRes.ok) {
        const errText = await metaRes.text();
        throw new Error(`Metadaten-Update fehlgeschlagen (${metaRes.status}): ${errText}`);
      }
      const updated = await metaRes.json();
      this.properties = updated.properties || { ...this.properties, ...newProperties };
    }

    return this.properties;
  }
}