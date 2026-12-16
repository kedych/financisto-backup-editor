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
  showSortNum:      false   // 是否在帳本名稱前顯示 sort_order 數字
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
    // 登入 / 登出
    document.getElementById('btnSignIn').addEventListener('click',  () => this.signIn());
    document.getElementById('btnSignOut').addEventListener('click', () => this.signOut());

    // 匯入 / 匯出
    document.getElementById('btnImport').addEventListener('click', () => this.showFilePicker());
    document.getElementById('btnExport').addEventListener('click', () => this.exportToGoogleDrive());

    // 新增帳本
    document.getElementById('btnAddAccount').addEventListener('click', () => {
      UITransaction.openAccountModal(null, this._currencies());
    });

    // 側邊欄：切換排序方向
    document.getElementById('btnSortDir').addEventListener('click', () => {
      AppState.sortDir = AppState.sortDir === 'asc' ? 'desc' : 'asc';
      this._updateSidebarControls();
      this._renderTabBar();
    });

    // 側邊欄：顯示/隱藏排序數字
    document.getElementById('btnToggleSortNum').addEventListener('click', () => {
      AppState.showSortNum = !AppState.showSortNum;
      this._updateSidebarControls();
      this._renderTabBar();
    });

    // 新增交易
    document.getElementById('btnAddTransaction').addEventListener('click', () => {
      this.openAddTransactionModal();
    });
    document.getElementById('btnBatchEdit').addEventListener('click', () => this.toggleBatchEdit());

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
    // Header「📤 上傳 .backup」按鈕 → 觸發隱藏 input
    document.getElementById('btnUploadLocal').addEventListener('click', () => {
      document.getElementById('localUploadInput').click();
    });

    // 隱藏 input change（Header 上傳按鈕觸發）
    document.getElementById('localUploadInput').addEventListener('change', async e => {
      const file = e.target.files[0];
      if (file) {
        await this.importLocalFile(file);
        e.target.value = ''; // 重置，讓相同檔案可再次選取
      }
    });

    // Header「💾 下載 .backup」按鈕
    document.getElementById('btnDownloadLocal').addEventListener('click', () => {
      this.downloadLocalFile();
    });

    // filePickerModal 內的本機選擇（保留既有功能）
    document.getElementById('localFileInput').addEventListener('change', async e => {
      const file = e.target.files[0];
      if (file) await this.importLocalFile(file);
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
    });
    document.getElementById('confirmOk').addEventListener('click', () => {
      UITransaction.closeModal('confirmDialog');
      if (this._confirmResolve) this._confirmResolve(true);
    });

    // 防止離開頁面時遺失未儲存變更
    window.addEventListener('beforeunload', e => {
      if (AppState.isDirty || (UIBatchEdit.active && UIBatchEdit.isDirty())) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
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

  signOut() {
    if (AppState.isDirty) {
      if (!confirm('有未儲存的變更，確定要登出嗎？')) return;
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
    for (const f of files) {
      const size = f.size ? (parseInt(f.size) / 1024).toFixed(1) + ' KB' : '';
      const date = f.modifiedTime ? new Date(f.modifiedTime).toLocaleDateString('zh-TW') : '';
      const item = document.createElement('div');
      item.className = 'file-item';
      item.innerHTML = `
        <div class="file-info">
          <span class="file-name">📁 ${this._esc(f.name)}</span>
          <span class="file-meta">${size}${size && date ? ' · ' : ''}${date}</span>
        </div>
        <button class="btn btn-sm btn-primary">選擇</button>`;
      item.querySelector('button').addEventListener('click', () => {
        UITransaction.closeModal('filePickerModal');
        this.importFromDrive(f.id, f.name, (f.parents && f.parents[0]) || null, f.mimeType || null);
      });
      list.appendChild(item);
    }
  },

  async importFromDrive(fileId, fileName, parentId = null, mimeType = null) {
    if (!(await this._guardBatchLeave())) return;
    UI.loading(`下載 ${fileName}...`);
    try {
      const buf = await GoogleDrive.downloadFile(fileId);
      UI.loading('解析備份中...');
      const data = await BackupParser.parse(buf);
      this._loadData(data, fileId, fileName, parentId, mimeType);
      UI.toast(`✅ 已載入 ${fileName}`, 'success');
    } catch (e) {
      UI.toast('匯入失敗：' + e.message, 'error');
    } finally {
      UI.hideLoading();
    }
  },

  async importLocalFile(file) {
    if (!(await this._guardBatchLeave())) return;
    UITransaction.closeModal('filePickerModal');
    UI.loading(`解析 ${file.name}...`);
    try {
      const buf  = await file.arrayBuffer();
      const data = await BackupParser.parse(buf);
      this._loadData(data, null, file.name);
      UI.toast(`✅ 已載入 ${file.name}`, 'success');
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

    // 確保必要的表格陣列存在
    for (const t of ['account','currency','transactions','category','payee','project']) {
      if (!data.tables[t]) data.tables[t] = [];
    }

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

    // 驗證
    const warns = validateBackupData(AppState.backupData);
    if (warns.length > 0) {
      const proceed = await this._confirm(
        `匯出前發現以下潛在問題：\n\n• ${warns.join('\n• ')}\n\n是否仍要繼續匯出？`
      );
      if (!proceed) return;
    }

    // 匯出前更新 account.total_amount（§3.5：還原後會自動重算，但先寫入正確值）
    this._recalcAllBalances();

    // 決定覆蓋或新建
    let fileId   = AppState.selectedFileId;
    let fileName = AppState.selectedFileName || 'financisto_edited.backup';
    const parentId = AppState.selectedFileParentId;  // 另存新檔時放回原資料夾
    const mimeType = AppState.selectedFileMimeType;  // 覆蓋時沿用原 mimeType

    if (fileId) {
      const overwrite = await this._confirm(`是否覆蓋原檔案「${fileName}」？\n（選「取消」將另存新檔至同一資料夾）`);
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
      this._updateDirty();
      UI.toast(`✅ 已上傳：${fileName}`, 'success');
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

    // 資料驗證（非阻擋性警告）
    const warns = validateBackupData(AppState.backupData);
    if (warns.length > 0) {
      const proceed = await this._confirm(
        `下載前發現以下潛在問題：\n\n• ${warns.join('\n• ')}\n\n是否仍要繼續下載？`
      );
      if (!proceed) return;
    }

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
      this._updateDirty();
      UI.toast(`✅ 已下載：${fileName}`, 'success');
    } catch (e) {
      UI.hideLoading();
      UI.toast('下載失敗：' + e.message, 'error');
    }
  },

  // ── 帳本切換 ──────────────────────────────────────────────────────────────

  async switchAccount(accountId) {
    if (!(await this._guardBatchLeave())) return;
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
    const active = UIBatchEdit.active;
    document.getElementById('transactionList').hidden = active;
    document.getElementById('batchEditContainer').hidden = !active;
    document.getElementById('btnAddTransaction').hidden = active;
    document.getElementById('btnBatchEdit').textContent = active ? '✕ 離開批次編輯' : '⚏ 批次編輯';
  },

  async _guardBatchLeave() {
    if (!UIBatchEdit.active) return true;
    if (UIBatchEdit.isDirty()) {
      const ok = await this._confirm(UIBatchEdit.MSG.leave(UIBatchEdit._dirtyRows().length));
      if (!ok) return false;
    }
    await UIBatchEdit.exit(true);
    document.getElementById('transactionList').hidden = false;
    document.getElementById('batchEditContainer').hidden = true;
    document.getElementById('btnAddTransaction').hidden = false;
    document.getElementById('btnBatchEdit').textContent = '⚏ 批次編輯';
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
    const ok = await this._confirm('確定刪除此筆交易？');
    if (!ok) return;

    const data = AppState.backupData;
    if (!data) return;

    data.tables.transactions = (data.tables.transactions || [])
      .filter(t => t._id !== txId && t.parent_id !== txId);

    this._markDirty();
    this._renderTabBar();
    this._renderAccountPanel();
    UI.toast('交易已刪除', 'success');
  },

  // ── 渲染 ───────────────────────────────────────────────────────────────────

  _refreshUI() {
    console.log('🔄 _refreshUI() 開始');
    const signedIn = GoogleDrive.isSignedIn();
    const hasData  = !!AppState.backupData;
    
    console.log(`  signedIn: ${signedIn}, hasData: ${hasData}`);

    // 確保隱藏 loading overlay（用 style 而非 hidden 屬性）
    const loadingOverlay = document.getElementById('loadingOverlay');
    if (loadingOverlay) {
      loadingOverlay.style.display = 'none';
      console.log('  ✓ Loading overlay 已隱藏');
    }

    // ── 本機操作按鈕 ──
    // 上傳：永遠顯示（HTML 預設 visible，無需另行設定）
    // 下載：有資料才顯示
    document.getElementById('btnDownloadLocal').hidden   = !hasData;
    document.getElementById('btnDownloadLocal').disabled = !hasData;

    // ── Google Drive 按鈕 ──
    document.getElementById('btnSignIn').hidden   = signedIn;
    document.getElementById('btnImport').hidden   = !signedIn;
    document.getElementById('btnExport').hidden   = !signedIn;
    document.getElementById('btnExport').disabled = !hasData;

    // 使用者資訊
    const uiEl = document.getElementById('userInfo');
    if (signedIn && GoogleDrive.userInfo) {
      uiEl.hidden = false;
      document.getElementById('userName').textContent = GoogleDrive.userInfo.name || '使用者';
      const avatar = document.getElementById('userAvatar');
      avatar.src    = GoogleDrive.userInfo.picture || '';
      avatar.hidden = !GoogleDrive.userInfo.picture;
    } else {
      uiEl.hidden = true;
    }

    // 主畫面 vs 歡迎頁
    const showMain = hasData;
    console.log(`  showMain: ${showMain}, 即將設置 welcomeScreen.hidden=${showMain}, mainApp.hidden=${!showMain}`);
    document.getElementById('welcomeScreen').hidden = showMain;
    document.getElementById('mainApp').hidden       = !showMain;

    if (showMain) {
      this._updateSidebarControls();
      this._renderTabBar();
      this._renderAccountPanel();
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
      AppState.showSortNum
    );
  },

  /** 同步側邊欄控制按鈕的外觀與文字 */
  _updateSidebarControls() {
    const btnSort = document.getElementById('btnSortDir');
    if (btnSort) {
      btnSort.textContent = AppState.sortDir === 'asc' ? '⬆ 小→大' : '⬇ 大→小';
      btnSort.title = AppState.sortDir === 'asc'
        ? '目前：由小到大排序，點擊切換為由大到小'
        : '目前：由大到小排序，點擊切換為由小到大';
    }
    const btnNum = document.getElementById('btnToggleSortNum');
    if (btnNum) {
      btnNum.classList.toggle('active', AppState.showSortNum);
      btnNum.title = AppState.showSortNum ? '點擊隱藏排序數字' : '點擊顯示排序數字';
    }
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

    UITabs.renderAccountHeader(account, balance, currency);
    UITransaction.renderTransactionList(
      AppState.currentAccountId,
      txs,
      data.tables.category || [],
      data.tables.account  || []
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

  _confirm(message) {
    return new Promise(resolve => {
      this._confirmResolve = resolve;
      document.getElementById('confirmMessage').textContent = message;
      UITransaction._showModal('confirmDialog');
    });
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
