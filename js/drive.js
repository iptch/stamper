const SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.install',
  'https://www.googleapis.com/auth/cloud-identity.groups.readonly'
].join(' ');

const REDIRECT_URI = `${window.location.origin}${window.location.pathname}`;
const TOKEN_STORAGE_KEY = 'ipt_stamper_oauth_token';

export class DriveClient {
  constructor(clientId, onStatusChange) {
    this.clientId = clientId;
    this.onStatus = onStatusChange || (() => {});
    this.accessToken = null;
    this.rawStateParam = null;
    this.fileId = null;
    this.fileName = null;
    this.properties = {};
    this.userEmail = '';
    this.userGroups = [];

    this._parseUrlAndStorage();
  }

  _parseUrlAndStorage() {
    const queryParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));

    // 1. Extract state from either query (?state=...) or OAuth hash (#state=...)
    const stateParam = queryParams.get('state') || hashParams.get('state');
    if (stateParam) {
      this.rawStateParam = stateParam;
      try {
        const parsed = JSON.parse(stateParam);
        this.fileId = parsed.ids?.[0] ?? null;
      } catch {
        this.fileId = null;
      }
    }

    // 2. Check if Google just redirected back with #access_token=...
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

      // Remove sensitive token fragment from the browser address bar
      const cleanUrl = this.rawStateParam
        ? `${REDIRECT_URI}?state=${encodeURIComponent(this.rawStateParam)}`
        : REDIRECT_URI;
      window.history.replaceState(null, '', cleanUrl);
      return;
    }

    // 3. Otherwise check sessionStorage for a still-valid token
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

  async init() {
    // No external script initialization required for direct OAuth redirect
  }

  requestToken({ silent = false } = {}) {
    if (this.accessToken) {
      return Promise.resolve(this.accessToken);
    }

    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const oauthError = hashParams.get('error');

    // If silent redirect already returned an error (first-time user needs consent), stop loop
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
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,properties`,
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
    await this.fetchUserEmail();
    await this.fetchUserGroups(this.userEmail);
    const meta = await this.fetchFileMetadata(fileId);
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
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

  async uploadNewRevisionWithMetadata(pdfBytes, newProperties = {}, fileId = this.fileId) {
    const mediaRes = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`,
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
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,properties`,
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