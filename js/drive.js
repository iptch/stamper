const SCOPES = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.install';

export class DriveClient {
  constructor(clientId, onStatusChange) {
    this.clientId = clientId;
    this.onStatus = onStatusChange || (() => {});
    this.accessToken = null;
    this.tokenClient = null;
    this.fileId = this.extractFileIdFromUrl();
    this.fileName = null;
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

  async fetchFileMetadata(fileId = this.fileId) {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType`,
      { headers: { Authorization: `Bearer ${this.accessToken}` } }
    );
    if (!res.ok) throw new Error(`Metadaten konnten nicht geladen werden (${res.status})`);
    const meta = await res.json();
    this.fileName = meta.name;
    return meta;
  }

  async downloadPdfBytes(fileId = this.fileId) {
    const meta = await this.fetchFileMetadata(fileId);
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${this.accessToken}` } }
    );
    if (!res.ok) throw new Error(`PDF konnte nicht von Drive geladen werden (${res.status})`);
    const arrayBuffer = await res.arrayBuffer();
    return { arrayBuffer, fileName: meta.name };
  }

  async uploadNewRevision(pdfBytes, fileId = this.fileId) {
    const res = await fetch(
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
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Drive-Upload fehlgeschlagen (${res.status}): ${errText}`);
    }
    return res.json();
  }
}