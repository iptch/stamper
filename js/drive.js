const SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.install',
  'https://www.googleapis.com/auth/cloud-identity.groups.readonly'
].join(' ');

const REDIRECT_URI = `${window.location.origin}${window.location.pathname}`;
const TOKEN_STORAGE_KEY = 'ipt_stamper_oauth_token';
const SAVED_FOLDER_KEY = 'ipt_stamper_last_folder';

export class DriveClient {
  constructor(clientId, onStatusChange) {
    this.clientId = clientId;
    this.onStatus = onStatusChange || (() => {});
    this.accessToken = null;
    this.rawStateParam = null;
    this.fileId = null;
    this.targetFolderId = null;
    this.targetFolderName = null;
    this.fileName = null;
    this.properties = {};
    this.userEmail = '';
    this.userGroups = [];

    this._restoreSavedFolder();
    this._parseUrlAndStorage();
  }

  _restoreSavedFolder() {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVED_FOLDER_KEY) || 'null');
      if (saved && saved.id) {
        this.targetFolderId = saved.id;
        this.targetFolderName = saved.name || saved.id;
      }
    } catch {
      // Ignore storage errors
    }
  }

  setTargetFolder(id, name) {
    this.targetFolderId = id || null;
    this.targetFolderName = id ? (name || id) : null;
    try {
      if (id) {
        localStorage.setItem(SAVED_FOLDER_KEY, JSON.stringify({ id: this.targetFolderId, name: this.targetFolderName }));
      } else {
        localStorage.removeItem(SAVED_FOLDER_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }

  // Accepts either a full Drive folder URL or a raw folder ID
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

  _parseUrlAndStorage() {
    const queryParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));

    const stateParam = queryParams.get('state') || hashParams.get('state');
    if (stateParam) {
      this.rawStateParam = stateParam;
      try {
        const parsed = JSON.parse(stateParam);
        this.fileId = parsed.ids?.[0] ?? null;
        if (parsed.folderId) {
          this.targetFolderId = parsed.folderId;
        }
      } catch {
        this.fileId = null;
      }
    }

    const hashToken = hashParams.get('access_token');
    const expiresIn = Number(hashParams.get('expires_in') || 3500);
    if (hashToken) {
      this.accessToken = hashToken;
      sessionStorage.setItem(
        TOKEN_STORAGE_KEY,
        JSON.stringify({
          token: hashToken,
          expiresAt: Date.now() + (expiresIn - 60) * 1000
        })
      );

      const cleanUrl = this.rawStateParam
        ? `${REDIRECT_URI}?state=${encodeURIComponent(this.rawStateParam)}`
        : REDIRECT_URI;
      window.history.replaceState(null, '', cleanUrl);
      return;
    }

    try {
      const cached = JSON.parse(sessionStorage.getItem(TOKEN_STORAGE_KEY) || 'null');
      if (cached && cached.token && cached.expiresAt > Date.now()) {
        this.accessToken = cached.token;
      }
    } catch {
      // Ignore storage errors
    }
  }

  get isDriveLaunch() {
    return Boolean(this.fileId);
  }

  get isAuthenticated() {
    return Boolean(this.accessToken);
  }

  async init() {}

  requestToken({ silent = false } = {}) {
    if (this.accessToken) {
      return Promise.resolve(this.accessToken);
    }

    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const oauthError = hashParams.get('error');

    if (silent && oauthError) {
      return Promise.reject(new Error(oauthError));
    }

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', this.clientId);
    authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
    authUrl.searchParams.set('response_type', 'token');
    authUrl.searchParams.set('scope', SCOPES);
    authUrl.searchParams.set('include_granted_scopes', 'true');
    authUrl.searchParams.set('prompt', silent ? 'none' : 'consent');

    if (this.rawStateParam) {
      authUrl.searchParams.set('state', this.rawStateParam);
    }

    window.location.replace(authUrl.toString());
    return new Promise(() => {});
  }

  // Lists folders accessible to the app (drive.file scope)
  async listFolders(parentId = null) {
    const queryParts = [
      "mimeType = 'application/vnd.google-apps.folder'",
      'trashed = false'
    ];
    if (parentId) {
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
      headers: { Authorization: `Bearer ${this.accessToken}` }
    });
    if (res.status === 401) {
      this._clearTokenAndReauth();
    }
    if (!res.ok) throw new Error(`Ordner konnten nicht geladen werden (${res.status})`);
    const data = await res.json();
    return data.files || [];
  }

  // Creates a new folder in Drive (automatically granted full drive.file access)
  async createFolder(name, parentId = null) {
    const metadata = {
      name,
      mimeType: 'application/vnd.google-apps.folder'
    };
    if (parentId) {
      metadata.parents = [parentId];
    }

    const res = await fetch(
      'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json'
        },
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
      { headers: { Authorization: `Bearer ${this.accessToken}` } }
    );
    if (res.status === 401) {
      this._clearTokenAndReauth();
    }
    if (!res.ok) return '';
    const data = await res.json();
    this.userEmail = data.user?.emailAddress || '';
    return this.userEmail;
  }

  async fetchUserGroups(email = this.userEmail) {
    if (!email) return [];
    const groups = new Set();
    let pageToken = '';

    do {
      const url = new URL('https://cloudidentity.googleapis.com/v1/groups/-/memberships:searchDirectGroups');
      url.searchParams.set('query', `member_key_id == '${email}'`);
      if (pageToken) url.searchParams.set('pageToken', pageToken);

      const res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${this.accessToken}` }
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
      { headers: { Authorization: `Bearer ${this.accessToken}` } }
    );
    if (res.status === 401) {
      this._clearTokenAndReauth();
    }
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
      { headers: { Authorization: `Bearer ${this.accessToken}` } }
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
    if (folderId) {
      metadata.parents = [folderId];
    }

    const boundary = 'ipt_stamper_boundary_' + Date.now();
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
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`
        },
        body: multipartBody
      }
    );

    if (res.status === 401) {
      this._clearTokenAndReauth();
    }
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
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/pdf'
        },
        body: pdfBytes
      }
    );
    if (mediaRes.status === 401) {
      this._clearTokenAndReauth();
    }
    if (!mediaRes.ok) {
      const errText = await mediaRes.text();
      throw new Error(`Drive-Upload fehlgeschlagen (${mediaRes.status}): ${errText}`);
    }

    if (Object.keys(newProperties).length > 0) {
      const metaRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,properties&supportsAllDrives=true`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
            'Content-Type': 'application/json'
          },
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

  _clearTokenAndReauth() {
    this.accessToken = null;
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    this.requestToken({ silent: true });
  }
}