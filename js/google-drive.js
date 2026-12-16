/**
 * GoogleDrive - Google Drive API v3 整合
 * 使用 Google Identity Services (GIS) OAuth 2.0
 */

console.log('📄 google-drive.js 已加載');

const GOOGLE_CLIENT_ID = '948223165361-kpkg4fk8a4j4fu1e19110su21auo45nn.apps.googleusercontent.com'; // 在 Google Cloud Console 設定
const SCOPES = 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.profile';
// Financisto（tw.tib.financisto 分支，tiberiusteng/financisto1-holo）上傳備份時使用的 MIME type，
// 即 Export.BACKUP_MIME_TYPE。「Restore from Google Drive」的查詢條件是
//   '<folder>' in parents and trashed = false and mimeType = 'application/x.financisto+gzip'
// 類型不符的檔案不會出現在清單中。上游 dsolonenko 版用的是 application/x-gzip。
const BACKUP_MIME_TYPE = 'application/x.financisto+gzip';

const GoogleDrive = {
  accessToken: null,
  userInfo: null,
  tokenClient: null,

  /**
   * 初始化 GIS library
   */
  init() {
    return new Promise((resolve, reject) => {
      // 若已載入則直接初始化 token client
      if (window.google && window.google.accounts) {
        this._initTokenClient();
        resolve();
        return;
      }

      // 設置 10 秒超時
      const timeout = setTimeout(() => {
        reject(new Error('Google Identity Services 載入逾時'));
      }, 10000);

      // 動態載入 GIS script
      const existing = document.querySelector('script[src*="accounts.google.com/gsi/client"]');
      if (existing) {
        // 如果 script 已存在，檢查是否已加載
        if (existing.readyState === 'complete' || existing.readyState === 'loaded') {
          // Script 已加載
          clearTimeout(timeout);
          this._initTokenClient();
          resolve();
        } else {
          // Script 仍在加載中，添加監聽器
          const onLoadOrError = () => {
            clearTimeout(timeout);
            if (window.google && window.google.accounts) {
              this._initTokenClient();
              resolve();
            } else {
              reject(new Error('Google Identity Services 載入失敗'));
            }
          };
          existing.addEventListener('load', onLoadOrError, { once: true });
          existing.addEventListener('error', onLoadOrError, { once: true });
        }
        return;
      }

      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => {
        clearTimeout(timeout);
        this._initTokenClient();
        resolve();
      };
      script.onerror = () => {
        clearTimeout(timeout);
        reject(new Error('無法載入 Google Identity Services'));
      };
      document.head.appendChild(script);
    });
  },

  _initTokenClient() {
    if (!window.google || !window.google.accounts) return;
    this.tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: SCOPES,
      callback: () => {} // 由 requestToken 動態設定
    });
  },

  /**
   * 登入並取得 Access Token
   */
  signIn() {
    return new Promise((resolve, reject) => {
      if (!this.tokenClient) {
        reject(new Error('Google Identity Services 尚未初始化'));
        return;
      }

      this.tokenClient.callback = async (response) => {
        if (response.error) {
          reject(new Error(response.error_description || response.error));
          return;
        }
        this.accessToken = response.access_token;
        try {
          this.userInfo = await this._getUserInfo();
          resolve(this.userInfo);
        } catch (e) {
          resolve({ name: '使用者', picture: '' });
        }
      };

      this.tokenClient.requestAccessToken({ prompt: 'consent' });
    });
  },

  /**
   * 靜默刷新 Token（若已登入）
   */
  silentSignIn() {
    return new Promise((resolve, reject) => {
      if (!this.tokenClient) {
        reject(new Error('Google Identity Services 尚未初始化'));
        return;
      }

      this.tokenClient.callback = async (response) => {
        if (response.error) {
          reject(new Error(response.error));
          return;
        }
        this.accessToken = response.access_token;
        try {
          this.userInfo = await this._getUserInfo();
          resolve(this.userInfo);
        } catch (e) {
          resolve({ name: '使用者', picture: '' });
        }
      };

      // 不顯示選帳號介面
      this.tokenClient.requestAccessToken({ prompt: '' });
    });
  },

  /**
   * 登出
   */
  signOut() {
    if (this.accessToken) {
      google.accounts.oauth2.revoke(this.accessToken, () => {});
    }
    this.accessToken = null;
    this.userInfo = null;
  },

  /**
   * 取得使用者資訊
   */
  async _getUserInfo() {
    const response = await this._fetch('https://www.googleapis.com/oauth2/v2/userinfo');
    return response;
  },

  /**
   * 列出 .backup 檔案
   */
  async listBackupFiles() {
    const query = encodeURIComponent("name contains '.backup' and trashed=false");
    const fields = encodeURIComponent('files(id,name,mimeType,size,modifiedTime,parents)');
    const url = `https://www.googleapis.com/drive/v3/files?q=${query}&fields=${fields}&orderBy=modifiedTime+desc`;
    console.log('🔍 搜索 .backup 檔案，URL:', url);
    const data = await this._fetch(url);
    console.log(`✓ 找到 ${(data.files || []).length} 個檔案`, data.files);
    return data.files || [];
  },

  /**
   * 下載檔案內容（回傳 ArrayBuffer）
   */
  async downloadFile(fileId) {
    const response = await fetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
      {
        headers: { Authorization: `Bearer ${this.accessToken}` }
      }
    );
    if (!response.ok) {
      throw new Error(`下載失敗：${response.status} ${response.statusText}`);
    }
    return response.arrayBuffer();
  },

  /**
   * 上傳/更新檔案（multipart upload）
   * @param {string} fileName
   * @param {Uint8Array|ArrayBuffer} gzipContent
   * @param {string|null} existingFileId  有值則覆蓋該檔案（PATCH）
   * @param {string|null} parentFolderId  新建檔案時放入的資料夾 ID；null 則放在根目錄
   * @param {string|null} existingMimeType 覆蓋時沿用的原 mimeType；null 則用 BACKUP_MIME_TYPE
   */
  async uploadFile(fileName, gzipContent, existingFileId = null, parentFolderId = null, existingMimeType = null) {
    // Financisto「Restore from Google Drive」只列出 mimeType 為 BACKUP_MIME_TYPE 的檔案。
    // 覆蓋既有檔案時沿用原本的 mimeType，避免 PATCH 把 Financisto 建立的檔案改成其他類型而從清單消失。
    const mimeType = (existingFileId && existingMimeType) ? existingMimeType : BACKUP_MIME_TYPE;
    const metadata = {
      name: fileName,
      mimeType
    };
    // parents 只能在建立時指定；PATCH 時改資料夾要用 addParents/removeParents，這裡不處理
    if (!existingFileId && parentFolderId) {
      metadata.parents = [parentFolderId];
    }

    const boundary = 'financisto_boundary_' + Date.now();
    const delimiter = `\r\n--${boundary}\r\n`;
    const closeDelimiter = `\r\n--${boundary}--`;

    const metadataStr = JSON.stringify(metadata);
    const metadataBytes = new TextEncoder().encode(metadataStr);
    const fileBytes = gzipContent instanceof Uint8Array ? gzipContent : new Uint8Array(gzipContent);

    // 組裝 multipart body
    const headerStr = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataStr}${delimiter}Content-Type: ${mimeType}\r\n\r\n`;
    const headerBytes = new TextEncoder().encode(headerStr);
    const footerBytes = new TextEncoder().encode(closeDelimiter);

    const body = new Uint8Array(headerBytes.length + fileBytes.length + footerBytes.length);
    body.set(headerBytes, 0);
    body.set(fileBytes, headerBytes.length);
    body.set(footerBytes, headerBytes.length + fileBytes.length);

    const url = existingFileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${existingFileId}?uploadType=multipart`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

    const method = existingFileId ? 'PATCH' : 'POST';

    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
        'Content-Length': body.length.toString()
      },
      body
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`上傳失敗：${response.status} ${errText}`);
    }
    return response.json();
  },

  /**
   * 通用 fetch 封裝（自動帶 Authorization）
   */
  async _fetch(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        ...(options.headers || {})
      }
    });
    if (!response.ok) {
      throw new Error(`API 錯誤：${response.status} ${response.statusText}`);
    }
    return response.json();
  },

  /**
   * 是否已登入
   */
  isSignedIn() {
    return !!this.accessToken;
  }
};
