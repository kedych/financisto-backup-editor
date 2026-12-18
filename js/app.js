/**
 * app.js - 主程式入口
 *
 * 依據：
 *  - financisto-webapp-prompt.md §F1–F8
 *  - backup-file-editing-guide.md §3（帳本操作流程）、§4（備份格式）
 */

console.log('📄 app.js 已加載');

// ── 全域狀態 ──────────────────────────────────────────────────────────────────
const AppState = {
  backupData:       null,   // { header, tables, tableOrder }
  currentAccountId: null,
  isDirty:          false,
  selectedFileId:   null,
  selectedFileName: null,
  selectedFileParentId: null,  // 匯入檔案所在的 Drive 資料夾 ID（另存新檔時沿用）
  selectedFileMimeType: null,  // 匯入檔案在 Drive 上的 mimeType（覆蓋時沿用，避免被 Financisto 過濾）
  sortDir:          'asc',  // 'asc' | 'desc'：側邊欄帳本排序方向
  showSortNum:      false,  // 是否在帳本名稱前顯示 sort_order 數字
  hideZero:         false,  // 側邊欄隱藏餘額為 0 的帳本
  accountQuery:     '',     // 側邊欄搜尋字
  collapsedGroups:  new Set(),
  txFilters:        { query: '', period: 'all', kind: 'all' },
  view:             'ledger', // 'ledger' 帳本 | 'blotter' 交易 | 'reports' 報表
  sidebarW:         null,     // 使用者拖曳設定的帳本側欄寬度（px）
  baseline:         null    // 載入時的交易快照（_id → JSON），用於計算未匯出的變更
};

// 偏好設定（存在瀏覽器）
const Prefs = {
  KEY: 'fbe.prefs',
  load() {
    try {
      const p = JSON.parse(localStorage.getItem(this.KEY) || '{}');
      if (p.sortDir) AppState.sortDir = p.sortDir;
      AppState.showSortNum = !!p.showSortNum;
      AppState.hideZero = !!p.hideZero;
      AppState.collapsedGroups = new Set(p.collapsedGroups || []);
      if (p.sidebarW) App._setSidebarWidth(p.sidebarW, false);
    } catch (_) { /* ignore */ }
  },
  save() {
    try {
      localStorage.setItem(this.KEY, JSON.stringify({
        sortDir: AppState.sortDir, showSortNum: AppState.showSortNum,
        hideZero: AppState.hideZero, collapsedGroups: [...AppState.collapsedGroups],
        sidebarW: AppState.sidebarW
      }));
    } catch (_) { /* ignore */ }
  },
  recent() {
    try { return JSON.parse(localStorage.getItem('fbe.recent') || '[]'); } catch (_) { return []; }
  },
  addRecent(entry) {
    const list = this.recent().filter(item => item.id !== entry.id);
    list.unshift({ ...entry, at: Date.now() });
    try { localStorage.setItem('fbe.recent', JSON.stringify(list.slice(0, 5))); } catch (_) { /* ignore */ }
  }
};

// ── 主應用程式物件 ─────────────────────────────────────────────────────────────
const App = {

  // ── 初始化 ─────────────────────────────────────────────────────────────────

  async init() {
    console.log('✅ App.init() 開始');
    try {
      console.log('⏳ 初始化 Google Drive...');
      await GoogleDrive.init();
      console.log('✅ Google Drive 初始化完成');
    } catch (e) {
      console.warn('⚠️ Google Drive 初始化失敗：', e.message);
    }
    console.log('🔗 綁定事件...');
    this._bindEvents();
    console.log('🎨 刷新 UI...');
    this._refreshUI();
    console.log('✅ App.init() 完成');
  },

  // ── 事件綁定 ───────────────────────────────────────────────────────────────

  _bindEvents() {
    Prefs.load();
    const $ = id => document.getElementById(id);

    // 登入 / 登出
    $('btnSignIn').addEventListener('click', () => this.signIn());
    $('btnSignOut').addEventListener('click', () => { this._closeMenus(); this.signOut(); });

    // 下拉選單（開啟其他備份 / 匯出 / 帳號）
    this._bindMenu('btnOpenMenu', 'openMenu');
    this._bindMenu('btnExportMenu', 'exportMenu');
    this._bindMenu('btnUserMenu', 'userMenu');
    document.querySelectorAll('[data-open]').forEach(btn => btn.addEventListener('click', () => {
      this._closeMenus();
      if (btn.dataset.open === 'drive') this.openFromDrive();
      else $('localUploadInput').click();
    }));
    document.addEventListener('mousedown', e => { if (!e.target.closest('.menu-wrap')) this._closeMenus(); });

    // 匯出
    $('btnExportPrimary').addEventListener('click', () => {
      if (GoogleDrive.isSignedIn()) this.exportToGoogleDrive(); else this.downloadLocalFile();
    });
    $('btnExport').addEventListener('click', () => { this._closeMenus(); this.exportToGoogleDrive(); });
    $('btnDownloadLocal').addEventListener('click', () => { this._closeMenus(); this.downloadLocalFile(); });

    // 開始頁
    $('btnWelcomeDrive').addEventListener('click', () => this.openFromDrive());
    $('btnWelcomeLocal').addEventListener('click', () => $('localUploadInput').click());
    this._bindDragDrop();

    // 新增帳本
    $('btnAddAccount').addEventListener('click', () => {
      UITransaction.openAccountModal(null, this._currencies());
    });

    // 側邊欄：搜尋 / 隱藏餘額 0 / 排序 / 排序數字
    $('accountSearch').addEventListener('input', e => {
      AppState.accountQuery = e.target.value;
      this._renderTabBar();
    });
    $('accountSearch').addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        const first = document.querySelector('#tabBar .tab');
        if (first) this.switchAccount(first.dataset.accountId);
      } else if (e.key === 'Escape') {
        e.target.value = ''; AppState.accountQuery = ''; this._renderTabBar();
      }
    });
    $('chipHideZero').addEventListener('click', () => {
      AppState.hideZero = !AppState.hideZero;
      Prefs.save();
      this._updateSidebarControls();
      this._renderTabBar();
    });
    $('btnSortDir').addEventListener('click', () => {
      AppState.sortDir = AppState.sortDir === 'asc' ? 'desc' : 'asc';
      Prefs.save();
      this._updateSidebarControls();
      this._renderTabBar();
    });
    $('btnToggleSortNum').addEventListener('click', () => {
      AppState.showSortNum = !AppState.showSortNum;
      Prefs.save();
      this._updateSidebarControls();
      this._renderTabBar();
    });

    // 交易篩選
    let searchTimer = null;
    $('txSearch').addEventListener('input', e => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { AppState.txFilters.query = e.target.value; this._renderTransactions(); }, 150);
    });
    $('txSearch').addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.target.value = ''; AppState.txFilters.query = ''; this._renderTransactions(); }
    });
    $('txPeriod').addEventListener('change', e => { AppState.txFilters.period = e.target.value; this._renderTransactions(); });
    $('txKind').addEventListener('change', e => { AppState.txFilters.kind = e.target.value; this._renderTransactions(); });

    // 新增交易 / 檢視模式
    $('btnAddTransaction').addEventListener('click', () => this.openAddTransactionModal());
    $('btnBatchEdit').addEventListener('click', () => { if (!UIBatchEdit.active) this.toggleBatchEdit(); });
    $('btnModeBrowse').addEventListener('click', () => { if (UIBatchEdit.active) this.toggleBatchEdit(); });

    // 帳本 / 報表 切換
    document.querySelectorAll('#viewSwitch [data-view]').forEach(btn =>
      btn.addEventListener('click', () => this.setView(btn.dataset.view)));

    // 帳本側欄寬度拖曳
    this._bindSidebarResizer();

    // 刪除交易（面板內）
    $('btnDeleteTransaction').addEventListener('click', async () => {
      const id = UITransaction.editingId;
      if (!id) return;
      const deleted = await this.deleteTransaction(id);
      if (deleted) UITransaction.closeModal('transactionModal');
    });

    // 快捷鍵：Ctrl+K 搜尋帳本、Esc 關閉面板
    document.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && AppState.backupData) {
        e.preventDefault();
        $('accountSearch').focus();
        $('accountSearch').select();
      } else if (e.key === 'Escape' && !$('transactionModal').hidden && !document.querySelector('.modal:not([hidden])')) {
        if (e.target.closest && e.target.closest('#batchGridWrap')) return;
        UITransaction.closeModal('transactionModal');
      }
    });

    // 儲存交易
    document.getElementById('btnSaveTransaction').addEventListener('click', () => {
      this.saveTransaction();
    });

    // 儲存帳本
    document.getElementById('btnSaveAccount').addEventListener('click', () => {
      this.saveAccount();
    });

    // 交易類型 Radio 切換 → 顯示/隱藏轉帳目標
    document.querySelectorAll('input[name="txType"]').forEach(r => {
      r.addEventListener('change', () => {
        document.getElementById('transferGroup').hidden =
          document.querySelector('input[name="txType"]:checked').value !== 'transfer';
      });
    });

    // ── 本機檔案操作 ──────────────────────────────────────────
    // 隱藏 input change（Header 上傳按鈕觸發）
    document.getElementById('localUploadInput').addEventListener('change', async e => {
      const file = e.target.files[0];
      if (file) {
        await this.importLocalFile(file);
        e.target.value = ''; // 重置，讓相同檔案可再次選取
      }
    });

    // Modal 關閉按鈕（data-dismiss）
    document.querySelectorAll('[data-dismiss]').forEach(btn => {
      btn.addEventListener('click', () => UITransaction.closeModal(btn.dataset.dismiss));
    });

    // 點擊 Modal backdrop 關閉
    document.querySelectorAll('.modal-backdrop').forEach(bd => {
      bd.addEventListener('click', () => {
        const modal = bd.closest('.modal');
        if (modal) UITransaction.closeModal(modal.id);
      });
    });

    // 確認對話框
    document.getElementById('confirmCancel').addEventListener('click', () => {
      UITransaction.closeModal('confirmDialog');
      if (this._confirmResolve) this._confirmResolve(false);
      this._confirmResolve = null;
    });
    document.getElementById('confirmOk').addEventListener('click', () => {
      UITransaction.closeModal('confirmDialog');
      if (this._confirmResolve) this._confirmResolve(true);
      this._confirmResolve = null;
    });

    // 防止離開頁面時遺失未儲存變更
    window.addEventListener('beforeunload', e => {
      if (AppState.isDirty || (UIBatchEdit.active && UIBatchEdit.isDirty())) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  },

  _bindMenu(buttonId, menuId) {
    const button = document.getElementById(buttonId);
    const menu = document.getElementById(menuId);
    button.addEventListener('click', e => {
      e.stopPropagation();
      const open = menu.hidden;
      this._closeMenus();
      if (open) {
        menu.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        menu.querySelector('.menu-item:not(:disabled)')?.focus();
      }
    });
    menu.addEventListener('keydown', e => {
      const items = [...menu.querySelectorAll('.menu-item:not(:disabled):not([hidden])')];
      const index = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { this._closeMenus(); button.focus(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); items[(index + 1) % items.length]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(index - 1 + items.length) % items.length]?.focus(); }
    });
  },

  _closeMenus() {
    document.querySelectorAll('.header-actions .menu').forEach(menu => { menu.hidden = true; });
    document.querySelectorAll('[aria-haspopup="menu"]').forEach(btn => btn.setAttribute('aria-expanded', 'false'));
  },

  _bindDragDrop() {
    let depth = 0;
    const hasFile = e => [...(e.dataTransfer?.types || [])].includes('Files');
    window.addEventListener('dragenter', e => {
      if (!hasFile(e)) return;
      e.preventDefault();
      depth++;
      document.body.classList.add('is-dragging');
    });
    window.addEventListener('dragover', e => { if (hasFile(e)) e.preventDefault(); });
    window.addEventListener('dragleave', e => {
      if (!hasFile(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) document.body.classList.remove('is-dragging');
    });
    window.addEventListener('drop', async e => {
      if (!hasFile(e)) return;
      e.preventDefault();
      depth = 0;
      document.body.classList.remove('is-dragging');
      const file = e.dataTransfer.files[0];
      if (!file) return;
      if (!/\.backup$/i.test(file.name)) { UI.toast('請拖曳 Financisto 的 .backup 檔案', 'error'); return; }
      await this.importLocalFile(file);
    });
  },

  /** 從 Google Drive 開啟：未登入時先登入 */
  async openFromDrive() {
    if (!GoogleDrive.isSignedIn()) {
      await this.signIn();
      if (!GoogleDrive.isSignedIn()) return;
    }
    this.showFilePicker();
  },

  _renderRecent() {
    const wrap = document.getElementById('recentFiles');
    const list = document.getElementById('recentList');
    const items = Prefs.recent();
    wrap.hidden = items.length === 0;
    list.innerHTML = '';
    for (const item of items) {
      const button = document.createElement('button');
      button.className = 'recent-item';
      button.innerHTML = `${Icons.svg('file')}<span class="recent-name">${this._esc(item.name)}</span><span class="recent-meta">${this._ago(item.at)}</span>`;
      button.addEventListener('click', async () => {
        if (!GoogleDrive.isSignedIn()) {
          await this.signIn();
          if (!GoogleDrive.isSignedIn()) return;
        }
        this.importFromDrive(item.id, item.name, item.parentId || null, item.mimeType || null);
      });
      list.appendChild(button);
    }
  },

  _ago(ms) {
    const min = Math.round((Date.now() - ms) / 60000);
    if (min < 1) return '剛剛';
    if (min < 60) return `${min} 分鐘前`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr} 小時前`;
    return `${Math.round(hr / 24)} 天前`;
  },

  toggleGroup(key) {
    if (AppState.collapsedGroups.has(key)) AppState.collapsedGroups.delete(key);
    else AppState.collapsedGroups.add(key);
    Prefs.save();
    this._renderTabBar();
  },

  // ── Google 帳號 ────────────────────────────────────────────────────────────

  async signIn() {
    if (GOOGLE_CLIENT_ID === 'YOUR_CLIENT_ID') {
      UI.toast('請先在 google-drive.js 設定 Google Client ID！詳見 README.md', 'error');
      return;
    }
    UI.loading('正在連線至 Google...');
    try {
      await GoogleDrive.signIn();
      this._refreshUI();
      UI.toast('登入成功！', 'success');
    } catch (e) {
      UI.toast('登入失敗：' + e.message, 'error');
    } finally {
      UI.hideLoading();
    }
  },

  async signOut() {
    if (AppState.isDirty) {
      if (!(await this._confirm('有未匯出的變更，登出會一併關閉目前的備份，確定要登出嗎？', { okText: '登出' }))) return;
    }
    if (UIBatchEdit.active) UIBatchEdit.exit(true);
    GoogleDrive.signOut();
    Object.assign(AppState, { backupData: null, currentAccountId: null, isDirty: false, selectedFileId: null, selectedFileName: null, selectedFileParentId: null, selectedFileMimeType: null });
    this._refreshUI();
    UI.toast('已登出', 'success');
  },

  // ── 匯入 ───────────────────────────────────────────────────────────────────

  async showFilePicker() {
    UI.loading('載入 Google Drive 備份檔案清單...');
    try {
      const files = await GoogleDrive.listBackupFiles();
      UI.hideLoading();
      this._renderFilePicker(files);
      UITransaction._showModal('filePickerModal');
    } catch (e) {
      UI.hideLoading();
      UI.toast('無法取得檔案清單：' + e.message, 'error');
    }
  },

  _renderFilePicker(files) {
    const list = document.getElementById('fileList');
    if (files.length === 0) {
      list.innerHTML = '<p class="empty-text">Google Drive 中找不到 .backup 檔案</p>';
      return;
    }
    list.innerHTML = '';
    const sorted = [...files].sort((a, b) => String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || '')));
    for (const f of sorted) {
      const size = f.size ? (parseInt(f.size) / 1024).toFixed(1) + ' KB' : '';
      const date = f.modifiedTime ? new Date(f.modifiedTime).toLocaleString('zh-TW', { dateStyle: 'medium', timeStyle: 'short' }) : '';
      const item = document.createElement('button');
      item.className = 'file-item';
      item.innerHTML = `
        ${Icons.svg('file', 18)}
        <span class="file-info">
          <span class="file-name">${this._esc(f.name)}</span>
          <span class="file-meta">${date}${size && date ? ' · ' : ''}${size}</span>
        </span>
        <span class="btn btn-sm btn-outline">開啟</span>`;
      item.addEventListener('click', () => {
        UITransaction.closeModal('filePickerModal');
        this.importFromDrive(f.id, f.name, (f.parents && f.parents[0]) || null, f.mimeType || null);
      });
      list.appendChild(item);
    }
  },

  async _guardDirtyOpen() {
    if (!AppState.isDirty) return true;
    return this._confirm('目前的備份有未匯出的變更，開啟其他檔案會捨棄這些變更。', { title: '捨棄變更？', okText: '捨棄並開啟', danger: true });
  },

  async importFromDrive(fileId, fileName, parentId = null, mimeType = null) {
    if (!(await this._guardDirtyOpen())) return;
    if (!(await this._guardBatchLeave())) return;
    UI.loading(`下載 ${fileName}...`);
    try {
      const buf = await GoogleDrive.downloadFile(fileId);
      UI.loading('解析備份中...');
      const data = await BackupParser.parse(buf);
      this._loadData(data, fileId, fileName, parentId, mimeType);
      Prefs.addRecent({ id: fileId, name: fileName, parentId, mimeType });
      UI.toast(`已開啟 ${fileName}`, 'success');
    } catch (e) {
      UI.toast('匯入失敗：' + e.message, 'error');
    } finally {
      UI.hideLoading();
    }
  },

  async importLocalFile(file) {
    if (!(await this._guardDirtyOpen())) return;
    if (!(await this._guardBatchLeave())) return;
    UITransaction.closeModal('filePickerModal');
    UI.loading(`解析 ${file.name}...`);
    try {
      const buf  = await file.arrayBuffer();
      const data = await BackupParser.parse(buf);
      this._loadData(data, null, file.name);
      UI.toast(`已開啟 ${file.name}`, 'success');
    } catch (e) {
      UI.toast('解析失敗：' + e.message, 'error');
    } finally {
      UI.hideLoading();
    }
  },

  _loadData(data, fileId, fileName, parentId = null, mimeType = null) {
    if (UIBatchEdit.active) UIBatchEdit.exit(true);
    AppState.backupData     = data;
    AppState.selectedFileId  = fileId;
    AppState.selectedFileName = fileName;
    AppState.selectedFileParentId = parentId;
    AppState.selectedFileMimeType = mimeType;
    AppState.isDirty         = false;
    AppState.txFilters       = { query: '', period: 'all', kind: 'all' };
    UITransaction.closeModal('transactionModal');

    // 確保必要的表格陣列存在
    for (const t of ['account','currency','transactions','category','payee','project']) {
      if (!data.tables[t]) data.tables[t] = [];
    }
    this._takeBaseline();

    // 切換到排序後的第一個帳本
    const accounts = data.tables.account || [];
    const activeAccounts = accounts.filter(a => a.is_active !== '0');
    const sortedFirst = [...activeAccounts].sort(
      (a, b) => parseInt(a.sort_order || '0') - parseInt(b.sort_order || '0')
    );
    const first = sortedFirst[0] || accounts[0];
    AppState.currentAccountId = first ? first._id : null;

    this._refreshUI();
  },

  // ── 匯出 ───────────────────────────────────────────────────────────────────

  async exportToGoogleDrive() {
    if (!AppState.backupData) return;
    if (!(await this._guardBatchExport())) return;

    if (!(await this._confirmExport('匯出到 Google Drive'))) return;

    // 匯出前更新 account.total_amount（§3.5：還原後會自動重算，但先寫入正確值）
    this._recalcAllBalances();

    // 決定覆蓋或新建
    let fileId   = AppState.selectedFileId;
    let fileName = AppState.selectedFileName || 'financisto_edited.backup';
    const parentId = AppState.selectedFileParentId;  // 另存新檔時放回原資料夾
    const mimeType = AppState.selectedFileMimeType;  // 覆蓋時沿用原 mimeType

    if (fileId) {
      const overwrite = await this._confirm(
        `要覆蓋 Drive 上的原檔案「${fileName}」，還是另存一份新檔到同一個資料夾？`,
        { title: '儲存方式', okText: '覆蓋原檔', cancelText: '另存新檔' });
      if (!overwrite) {
        fileId   = null;
        fileName = fileName.replace(/\.backup$/, '') + '_edited.backup';
      }
    }

    UI.loading('序列化備份...');
    try {
      const { compressed } = BackupSerializer.serialize(AppState.backupData);
      UI.loading('上傳至 Google Drive...');
      await GoogleDrive.uploadFile(fileName, compressed, fileId, parentId, mimeType);
      AppState.isDirty = false;
      this._takeBaseline();
      this._updateDirty();
      UI.toast(`已上傳到 Google Drive：${fileName}`, 'success');
    } catch (e) {
      UI.toast('匯出失敗：' + e.message, 'error');
    } finally {
      UI.hideLoading();
    }
  },

  // ── 本機下載 ──────────────────────────────────────────────────────────────

  /**
   * 將目前編輯的備份序列化後下載到本機
   * 不需要 Google Drive 登入
   */
  async downloadLocalFile() {
    if (!AppState.backupData) return;
    if (!(await this._guardBatchExport())) return;

    if (!(await this._confirmExport('下載 .backup'))) return;

    // 更新帳本餘額
    this._recalcAllBalances();

    // 組合下載檔名：原檔名加 _edited（避免直接覆蓋）
    const baseName = (AppState.selectedFileName || 'financisto.backup')
      .replace(/\.backup$/i, '');
    const fileName = `${baseName}_edited.backup`;

    try {
      UI.loading('序列化備份...');
      const { compressed } = BackupSerializer.serialize(AppState.backupData);
      UI.hideLoading();

      // 利用 <a download> 觸發瀏覽器下載
      const blob = new Blob([compressed], { type: 'application/octet-stream' });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href     = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);

      AppState.isDirty = false;
      this._takeBaseline();
      this._updateDirty();
      UI.toast(`已下載：${fileName}`, 'success');
    } catch (e) {
      UI.hideLoading();
      UI.toast('下載失敗：' + e.message, 'error');
    }
  },

  // ── 帳本切換 ──────────────────────────────────────────────────────────────

  async switchAccount(accountId) {
    if (accountId === AppState.currentAccountId && !UIBatchEdit.active) return;
    if (!(await this._guardBatchLeave())) return;
    UITransaction.closeModal('transactionModal');
    AppState.currentAccountId = accountId;
    this._renderTabBar();
    this._renderAccountPanel();
  },

  async toggleBatchEdit() {
    if (UIBatchEdit.active) {
      const exited = await UIBatchEdit.exit();
      if (!exited) return;
    } else {
      UIBatchEdit.enter(AppState.currentAccountId);
    }
    this._applyModeUI();
    if (!UIBatchEdit.active) this._renderAccountPanel();
  },

  // ── 帳本 / 報表 切換 ───────────────────────────────────────────────────────

  async setView(view) {
    if (view === AppState.view) return;
    if (view !== 'ledger' && !(await this._guardBatchLeave())) return;
    if (view !== 'ledger') UITransaction.closeModal('transactionModal');
    AppState.view = view;
    this._applyView();
  },

  _applyView() {
    const reports = AppState.view === 'reports';
    const blotter = AppState.view === 'blotter';
    const ledger = !reports && !blotter;
    document.querySelector('.sidebar').hidden = !ledger;
    document.getElementById('sidebarResizer').hidden = !ledger;
    document.querySelector('.account-panel').hidden = !ledger;
    document.getElementById('reportsView').hidden = !reports;
    document.getElementById('blotterView').hidden = !blotter;
    document.querySelectorAll('#viewSwitch [data-view]').forEach(btn => {
      const on = btn.dataset.view === AppState.view;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    if (reports) UIReports.render();
    else if (blotter) UIBlotter.render();
    else { this._renderTabBar(); this._renderAccountPanel(); }
  },

  /** 從報表明細開啟交易：切回帳本、選到該交易所在帳本、開啟編輯面板 */
  async openTransactionFromReport(txId) {
    const txs = AppState.backupData.tables.transactions || [];
    let tx = txs.find(t => t._id === txId);
    if (!tx) return;
    if (tx.parent_id && tx.parent_id !== '0') tx = txs.find(t => t._id === tx.parent_id) || tx;
    AppState.view = 'ledger';
    this._applyView();
    AppState.txFilters = { query: '', period: 'all', kind: 'all' };
    await this.switchAccount(tx.from_account_id);
    this._renderAccountPanel();
    this.editTransaction(tx._id);
    const row = document.querySelector(`#transactionList [data-tx-id="${CSS.escape(tx._id)}"]`);
    if (row) row.scrollIntoView({ block: 'center' });
  },

  // ── 帳本側欄寬度 ───────────────────────────────────────────────────────────

  SIDEBAR_DEFAULT: 280,
  _sidebarBounds() { return [200, Math.max(240, Math.min(560, Math.round(window.innerWidth * 0.5)))]; },

  _setSidebarWidth(px, save = true) {
    const [min, max] = this._sidebarBounds();
    const w = Math.round(Math.min(max, Math.max(min, px)));
    AppState.sidebarW = w === this.SIDEBAR_DEFAULT ? null : w;
    document.documentElement.style.setProperty('--sidebar-w', w + 'px');
    const handle = document.getElementById('sidebarResizer');
    if (handle) {
      handle.setAttribute('aria-valuenow', String(w));
      handle.setAttribute('aria-valuemin', String(min));
      handle.setAttribute('aria-valuemax', String(max));
    }
    if (save) Prefs.save();
  },

  _bindSidebarResizer() {
    const handle = document.getElementById('sidebarResizer');
    const sidebar = document.querySelector('.sidebar');
    let dragging = false;
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      handle.setPointerCapture(e.pointerId);
      document.body.classList.add('is-resizing');
    });
    handle.addEventListener('pointermove', e => {
      if (!dragging) return;
      this._setSidebarWidth(e.clientX - sidebar.getBoundingClientRect().left, false);
    });
    const end = e => {
      if (!dragging) return;
      dragging = false;
      try { handle.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      document.body.classList.remove('is-resizing');
      Prefs.save();
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('dblclick', () => this._setSidebarWidth(this.SIDEBAR_DEFAULT));
    handle.addEventListener('keydown', e => {
      const cur = sidebar.getBoundingClientRect().width;
      const step = e.shiftKey ? 64 : 16;
      if (e.key === 'ArrowLeft') this._setSidebarWidth(cur - step);
      else if (e.key === 'ArrowRight') this._setSidebarWidth(cur + step);
      else if (e.key === 'Home') this._setSidebarWidth(this.SIDEBAR_DEFAULT);
      else return;
      e.preventDefault();
    });
    window.addEventListener('resize', () => {
      if (AppState.sidebarW) this._setSidebarWidth(AppState.sidebarW, false);
    });
    this._setSidebarWidth(AppState.sidebarW || this.SIDEBAR_DEFAULT, false);
  },

  /** 依是否在表格編輯模式切換畫面元素 */
  _applyModeUI() {
    const active = UIBatchEdit.active;
    if (active) UITransaction.closeModal('transactionModal');
    document.getElementById('transactionList').hidden = active;
    document.getElementById('batchEditContainer').hidden = !active;
    document.getElementById('btnAddTransaction').hidden = active;
    document.getElementById('filterGroup').hidden = active;
    const grid = document.getElementById('btnBatchEdit');
    const browse = document.getElementById('btnModeBrowse');
    grid.classList.toggle('is-active', active);
    browse.classList.toggle('is-active', !active);
    grid.setAttribute('aria-pressed', String(active));
    browse.setAttribute('aria-pressed', String(!active));
  },

  async _guardBatchLeave() {
    if (!UIBatchEdit.active) return true;
    if (UIBatchEdit.isDirty()) {
      const ok = await this._confirm(UIBatchEdit.MSG.leave(UIBatchEdit._dirtyRows().length));
      if (!ok) return false;
    }
    await UIBatchEdit.exit(true);
    this._applyModeUI();
    return true;
  },

  async _guardBatchExport() {
    if (!UIBatchEdit.active || !UIBatchEdit.isDirty()) return true;
    return this._confirm(UIBatchEdit.MSG.export);
  },

  // ── 帳本 CRUD ─────────────────────────────────────────────────────────────

  openEditAccountModal(accountId) {
    const data    = AppState.backupData;
    if (!data) return;
    const account = (data.tables.account || []).find(a => a._id === accountId);
    if (!account) return;
    UITransaction.openAccountModal(account, this._currencies());
  },

  saveAccount() {
    const data = AppState.backupData;
    if (!data) return;

    const fd = UITransaction.getAccountFormData();
    if (!fd.title) { UI.toast('請填寫帳本名稱', 'error'); return; }

    const accounts = data.tables.account || [];

    if (UITransaction.editingAccountId) {
      // 編輯現有帳本
      const idx = accounts.findIndex(a => a._id === UITransaction.editingAccountId);
      if (idx >= 0) accounts[idx] = { ...accounts[idx], ...fd };
    } else {
      // 新增帳本（§3.1）
      const maxId = accounts.reduce((m, a) => Math.max(m, parseInt(a._id || '0')), 0);
      const currencies = this._currencies();
      const defCur = currencies.find(c => c.is_default === '1') || currencies[0];

      const maxSortOrder = accounts.reduce((m, a) => Math.max(m, parseInt(a.sort_order || '0')), 0);
      const newAcc = {
        _id:                    String(maxId + 1),
        title:                  fd.title,
        creation_date:          String(Date.now()),
        currency_id:            fd.currency_id || (defCur ? defCur._id : '1'),
        total_amount:           '0',
        type:                   fd.type || 'CASH',
        is_include_into_totals: '1',
        is_active:              '1',
        sort_order:             fd.sort_order || String(maxSortOrder + 10)
      };
      accounts.push(newAcc);

      if (!data.tables.account) data.tables.account = [];
      if (!data.tableOrder.includes('account')) data.tableOrder.unshift('account');

      AppState.currentAccountId = newAcc._id;
    }

    data.tables.account = accounts;
    this._markDirty();
    UITransaction.closeModal('accountModal');
    this._renderTabBar();
    this._renderAccountPanel();
    UI.toast('帳本已儲存', 'success');
  },

  /**
   * 刪除帳本（§3.6）：
   *   1. 指向此帳本的轉帳 → to_account_id=0, to_amount=0
   *   2. 從此帳本出發的轉帳 → 改為目標帳本的普通交易
   *   3. 刪除此帳本的所有剩餘交易
   *   4. 刪除帳本記錄
   */
  async deleteAccount(accountId) {
    const data = AppState.backupData;
    if (!data) return;

    const acct = (data.tables.account || []).find(a => a._id === accountId);
    const name = acct ? acct.title : accountId;

    const ok = await this._confirm(`確定刪除帳本「${name}」？\n相關轉帳交易將依規則處理，此帳本所有一般交易將被刪除。`);
    if (!ok) return;

    const txs = data.tables.transactions || [];
    const newTxs = [];

    for (const tx of txs) {
      if (tx.to_account_id === accountId) {
        // 1. 移除轉帳目標
        newTxs.push({ ...tx, to_account_id: '0', to_amount: '0' });
      } else if (tx.from_account_id === accountId &&
                 tx.to_account_id && tx.to_account_id !== '0') {
        // 2. 重新歸屬：改為目標帳本的普通交易
        newTxs.push({
          ...tx,
          from_account_id: tx.to_account_id,
          from_amount:     tx.to_amount,
          to_account_id:   '0',
          to_amount:       '0',
          parent_id:       '0'
        });
      } else if (tx.from_account_id === accountId) {
        // 3. 刪除此帳本的一般交易（含對應的分拆子交易由後面過濾）
        // 同時刪除以此交易為父的子交易
        continue;
      } else {
        newTxs.push(tx);
      }
    }

    // 再過濾掉 parent_id 指向已刪除交易的孤立子交易
    const deletedIds = new Set(
      txs.filter(tx => tx.from_account_id === accountId &&
                       (!tx.to_account_id || tx.to_account_id === '0'))
         .map(tx => tx._id)
    );
    const cleanTxs = newTxs.filter(tx => !deletedIds.has(tx.parent_id));

    data.tables.transactions = cleanTxs;
    data.tables.account      = (data.tables.account || []).filter(a => a._id !== accountId);

    // 切換到其他帳本
    const remaining = (data.tables.account || []).filter(a => a.is_active !== '0');
    AppState.currentAccountId = remaining.length > 0 ? remaining[0]._id : null;

    this._markDirty();
    this._refreshUI();
    UI.toast(`帳本「${name}」已刪除`, 'success');
  },

  // ── 交易 CRUD ─────────────────────────────────────────────────────────────

  openAddTransactionModal() {
    const data = AppState.backupData;
    if (!data || !AppState.currentAccountId) return;
    UITransaction.openAddModal(
      AppState.currentAccountId,
      data.tables.account      || [],
      data.tables.category     || [],
      data.tables.payee        || []
    );
    setTimeout(() => document.getElementById('txAmount').focus(), 50);
  },

  editTransaction(txId) {
    const data = AppState.backupData;
    if (!data) return;
    const tx = (data.tables.transactions || []).find(t => t._id === txId);
    if (!tx) return;
    UITransaction.openEditModal(
      tx,
      data.tables.account  || [],
      data.tables.category || [],
      data.tables.payee    || []
    );
  },

  saveTransaction() {
    const data = AppState.backupData;
    if (!data || !AppState.currentAccountId) return;

    const transactionAccountId = UITransaction.editingId
      ? (UITransaction.editingSourceAccountId || AppState.currentAccountId)
      : AppState.currentAccountId;
    const fd = UITransaction.getTransactionFormData(transactionAccountId);

    // 基本驗證
    if (!fd.datetime || isNaN(parseInt(fd.datetime))) {
      UI.toast('請填寫正確的日期', 'error'); return;
    }
    if (parseInt(fd.from_amount) === 0) {
      UI.toast('金額不能為 0', 'error'); return;
    }

    const txs = data.tables.transactions || [];

    if (UITransaction.editingId) {
      // 編輯：保留 _id 和其他未異動的欄位
      const idx = txs.findIndex(t => t._id === UITransaction.editingId);
      if (idx >= 0) txs[idx] = { ...txs[idx], ...fd };
    } else {
      // 新增：分配新 _id（目前最大 _id + 1）
      const maxId = txs.reduce((m, t) => Math.max(m, parseInt(t._id || '0')), 0);
      fd._id = String(maxId + 1);
      txs.push(fd);
    }

    data.tables.transactions = txs;
    this._markDirty();
    UITransaction.closeModal('transactionModal');
    this._renderTabBar();
    if (UIBatchEdit.active && UITransaction.editingId) {
      UIBatchEdit.refreshBaseline(UITransaction.editingId);
    } else {
      this._renderAccountPanel();
    }
    UI.toast(UITransaction.editingId ? '交易已更新' : '交易已新增', 'success');
  },

  /**
   * 刪除交易（§F7）
   * 若為分拆父交易，一併刪除所有 parent_id 指向此 _id 的子交易
   */
  async deleteTransaction(txId) {
    const ok = await this._confirm('確定刪除此筆交易？\n（匯出前都還可以重新開啟原檔取消）', { title: '刪除交易', okText: '刪除', danger: true });
    if (!ok) return false;

    const data = AppState.backupData;
    if (!data) return;

    data.tables.transactions = (data.tables.transactions || [])
      .filter(t => t._id !== txId && t.parent_id !== txId);

    this._markDirty();
    this._renderTabBar();
    this._renderAccountPanel();
    UI.toast('交易已刪除', 'success');
    return true;
  },

  // ── 渲染 ───────────────────────────────────────────────────────────────────

  _refreshUI() {
    console.log('🔄 _refreshUI() 開始');
    const signedIn = GoogleDrive.isSignedIn();
    const hasData  = !!AppState.backupData;
    
    console.log(`  signedIn: ${signedIn}, hasData: ${hasData}`);

    document.getElementById('loadingOverlay').hidden = true;

    // ── 頂部列 ──
    document.getElementById('openMenuWrap').hidden = !hasData;
    document.getElementById('exportWrap').hidden = !hasData;
    document.getElementById('btnExportPrimary').textContent = signedIn ? '匯出到 Google Drive' : '下載 .backup';
    document.getElementById('btnExport').disabled = !signedIn;
    document.getElementById('btnExport').title = signedIn ? '' : '請先以 Google 帳號登入';
    document.getElementById('btnSignIn').hidden = signedIn;
    const meta = document.getElementById('fileMeta');
    meta.hidden = !hasData;
    meta.textContent = hasData ? `${AppState.selectedFileName || ''} · ${AppState.selectedFileId ? '來自 Google Drive' : '來自這台電腦'}` : '';

    // 使用者資訊
    const uiEl = document.getElementById('userInfo');
    if (signedIn && GoogleDrive.userInfo) {
      uiEl.hidden = false;
      const name = GoogleDrive.userInfo.name || '使用者';
      document.getElementById('userName').textContent = name;
      document.getElementById('userInitial').textContent = name.trim().charAt(0).toUpperCase();
      const avatar = document.getElementById('userAvatar');
      avatar.src    = GoogleDrive.userInfo.picture || '';
      avatar.hidden = !GoogleDrive.userInfo.picture;
      document.getElementById('userInitial').hidden = !!GoogleDrive.userInfo.picture;
    } else {
      uiEl.hidden = true;
    }

    // 主畫面 vs 歡迎頁
    const showMain = hasData;
    console.log(`  showMain: ${showMain}, 即將設置 welcomeScreen.hidden=${showMain}, mainApp.hidden=${!showMain}`);
    document.getElementById('welcomeScreen').hidden = showMain;
    document.getElementById('mainApp').hidden       = !showMain;

    document.getElementById('viewSwitch').hidden = !showMain;
    if (showMain) {
      this._updateSidebarControls();
      this._applyView();
    } else {
      this._renderRecent();
    }

    this._updateDirty();
    console.log('✅ _refreshUI() 完成');
  },

  _renderTabBar() {
    const data = AppState.backupData;
    if (!data) return;
    UITabs.render(
      data.tables.account      || [],
      AppState.currentAccountId,
      data.tables.transactions || [],
      data.tables.currency     || [],
      AppState.sortDir,
      AppState.showSortNum,
      { query: AppState.accountQuery, hideZero: AppState.hideZero, collapsed: AppState.collapsedGroups }
    );
  },

  /** 同步側邊欄控制按鈕的外觀與文字 */
  _updateSidebarControls() {
    const btnSort = document.getElementById('btnSortDir');
    btnSort.textContent = AppState.sortDir === 'asc' ? '排序：小→大' : '排序：大→小';
    const btnNum = document.getElementById('btnToggleSortNum');
    btnNum.setAttribute('aria-pressed', String(AppState.showSortNum));
    btnNum.title = AppState.showSortNum ? '隱藏排序數字' : '顯示排序數字';
    document.getElementById('chipHideZero').setAttribute('aria-pressed', String(AppState.hideZero));
  },

  _renderAccountPanel() {
    const data = AppState.backupData;
    if (!data || !AppState.currentAccountId) {
      UITabs.renderAccountHeader(null, 0, null);
      document.getElementById('transactionList').innerHTML = '';
      return;
    }

    const account  = (data.tables.account   || []).find(a => a._id === AppState.currentAccountId);
    const txs      = data.tables.transactions || [];
    const currency = (data.tables.currency  || []).find(c => c._id === (account ? account.currency_id : null));
    const balance  = calculateAccountBalance(AppState.currentAccountId, txs);

    UITabs.renderAccountHeader(account, balance, currency, UITransaction.monthStats(AppState.currentAccountId, txs));
    this._syncFilterControls();
    this._renderTransactions();
  },

  _syncFilterControls() {
    const f = AppState.txFilters;
    const search = document.getElementById('txSearch');
    if (search.value !== f.query) search.value = f.query;
    const period = document.getElementById('txPeriod');
    const kind = document.getElementById('txKind');
    period.value = f.period;
    kind.value = f.kind;
    period.classList.toggle('is-set', f.period !== 'all');
    kind.classList.toggle('is-set', f.kind !== 'all');
  },

  _renderTransactions() {
    const data = AppState.backupData;
    if (!data || !AppState.currentAccountId || UIBatchEdit.active) return;
    const account  = (data.tables.account || []).find(a => a._id === AppState.currentAccountId);
    const currency = (data.tables.currency || []).find(c => c._id === (account ? account.currency_id : null));
    this._syncFilterControls();
    UITransaction.renderTransactionList(
      AppState.currentAccountId,
      data.tables.transactions || [],
      data.tables.category || [],
      data.tables.account  || [],
      data.tables.payee    || [],
      currency,
      AppState.txFilters
    );
  },

  // ── 餘額重算 ──────────────────────────────────────────────────────────────

  /** 匯出前更新所有帳本的 total_amount（§3.5 注意） */
  _recalcAllBalances() {
    const data = AppState.backupData;
    if (!data) return;
    const txs = data.tables.transactions || [];
    for (const acc of (data.tables.account || [])) {
      acc.total_amount = String(calculateAccountBalance(acc._id, txs));
    }
  },

  // ── 確認對話框 ─────────────────────────────────────────────────────────────

  /**
   * 確認對話框
   * @param {string} message
   * @param {Object} opts - { title, okText, cancelText, danger }
   */
  _confirm(message, opts = {}) {
    if (this._confirmResolve) this._confirmResolve(false);
    return new Promise(resolve => {
      this._confirmResolve = resolve;
      document.getElementById('confirmTitle').textContent = opts.title || '確認';
      document.getElementById('confirmMessage').textContent = message;
      const ok = document.getElementById('confirmOk');
      ok.textContent = opts.okText || '確定';
      ok.className = 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary');
      document.getElementById('confirmCancel').textContent = opts.cancelText || '取消';
      UITransaction._showModal('confirmDialog');
      setTimeout(() => ok.focus(), 30);
    });
  },

  // ── 變更追蹤（相對於開啟時的檔案） ──────────────────────────────────────

  _takeBaseline() {
    const data = AppState.backupData;
    if (!data) { AppState.baseline = null; return; }
    AppState.baseline = {
      tx: new Map((data.tables.transactions || []).map(tx => [tx._id, JSON.stringify(tx)])),
      accounts: JSON.stringify((data.tables.account || []).map(a => [a._id, a.title, a.type, a.currency_id, a.sort_order, a.is_active])),
      payees: (data.tables.payee || []).length
    };
  },

  /** 與開啟時相比的交易變更數 */
  _changeSummary() {
    const data = AppState.backupData;
    const base = AppState.baseline;
    if (!data || !base) return { adds: 0, mods: 0, dels: 0, accounts: false, payees: 0, total: 0 };
    let adds = 0, mods = 0;
    const seen = new Set();
    for (const tx of data.tables.transactions || []) {
      seen.add(tx._id);
      const before = base.tx.get(tx._id);
      if (before === undefined) adds++;
      else if (before !== JSON.stringify(tx)) mods++;
    }
    let dels = 0;
    for (const id of base.tx.keys()) if (!seen.has(id)) dels++;
    const accounts = base.accounts !== JSON.stringify((data.tables.account || []).map(a => [a._id, a.title, a.type, a.currency_id, a.sort_order, a.is_active]));
    const payees = Math.max(0, (data.tables.payee || []).length - base.payees);
    return { adds, mods, dels, accounts, payees, total: adds + mods + dels + (accounts ? 1 : 0) + payees };
  },

  /** 匯出前摘要 + 資料檢查 */
  async _confirmExport(actionLabel) {
    const sum = this._changeSummary();
    const warns = validateBackupData(AppState.backupData);
    const lines = [];
    if (sum.total === 0) lines.push('與開啟時相比沒有任何變更。');
    else {
      lines.push(`交易：新增 ${sum.adds} 筆、修改 ${sum.mods} 筆、刪除 ${sum.dels} 筆`);
      if (sum.payees) lines.push(`新收款人：${sum.payees} 位`);
      if (sum.accounts) lines.push('帳本設定有變更');
    }
    if (warns.length) lines.push('', '資料檢查發現：', ...warns.map(w => '• ' + w));
    return this._confirm(lines.join('\n'), { title: '匯出前確認', okText: actionLabel });
  },

  // ── 工具 ───────────────────────────────────────────────────────────────────

  _currencies() {
    return (AppState.backupData?.tables?.currency) || [];
  },

  _markDirty() {
    AppState.isDirty = true;
    this._updateDirty();
  },

  _updateDirty() {
    const dirty = AppState.isDirty;
    document.getElementById('dirtyIndicator').hidden = !dirty;
    if (dirty) {
      const n = this._changeSummary().total;
      document.getElementById('dirtyText').textContent = n > 0 ? `${n} 項未匯出的變更` : '有未匯出的變更';
    }
    document.title = (dirty ? '• ' : '') + 'Financisto Backup Editor';
  },

  _esc(str) {
    if (str == null) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
};

// ── UI 工具函式（Toast / Loading） ────────────────────────────────────────────
const UI = {
  loading(text = '載入中...') {
    const ov = document.getElementById('loadingOverlay');
    document.getElementById('loadingText').textContent = text;
    ov.hidden = false;
  },

  hideLoading() {
    document.getElementById('loadingOverlay').hidden = true;
  },

  toast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    container.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => el.remove(), 350);
    }, 3200);
  }
};

// ── 啟動 ──────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => App.init());
