const SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.install',
  'https://www.googleapis.com/auth/cloud-identity.groups.readonly'
].join(' ');

export class DriveClient {
  constructor(clientId, onStatusChange) {
    this.clientId = clientId;
    this.onStatus = onStatusChange || (() => {});
    this.accessToken = null;
    this.tokenClient = null;
    this.fileId = this.extractFileIdFromUrl();
    this.fileName = null;
    this.properties = {};
    this.userEmail = '';
    this.userGroups = [];
  }

  extractFileIdFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const stateParam = params.get('state');
    if (!stateParam) return null;
    try {
      const state = JSON.parse(stateParam);
      return state.ids?.[0] ?? null;
    } catch {
      return null;
    }
  }

  get isDriveLaunch() {
    return Boolean(this.fileId);
  }

  init() {
    return new Promise((resolve) => {
      const setup = () => {
        this.tokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: this.clientId,
          scope: SCOPES,
          callback: (resp) => {
            if (resp.error) {
              if (this._pendingReject) this._pendingReject(new Error(resp.error));
              return;
            }
            this.accessToken = resp.access_token;
            if (this._pendingResolve) this._pendingResolve(this.accessToken);
          },
          error_callback: (err) => {
            if (this._pendingReject) this._pendingReject(new Error(err?.type || 'popup_closed'));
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
    return new Promise((resolve, reject) => {
      this._pendingResolve = resolve;
      this._pendingReject = reject;
      this.tokenClient.requestAccessToken({ prompt: silent ? '' : 'consent' });
    });
  }

  async fetchUserEmail() {
    if (this.userEmail) return this.userEmail;
    const res = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)',
      { headers: { Authorization: `Bearer ${this.accessToken}` } }
    );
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
}