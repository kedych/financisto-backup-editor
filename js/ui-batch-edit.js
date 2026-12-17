/**
 * UIBatchEdit - 暫存式交易批次編輯網格
 */

console.log('📄 ui-batch-edit.js 已加載');

const UIBatchEdit = {
  active: false,
  accountId: null,
  rows: [],
  undoStack: [],
  redoStack: [],
  sel: null,
  editing: null,
  _editorOriginal: '',
  _bound: false,
  _maps: null,
  _renderToken: 0,

  MSG: {
    leave: n => `批次編輯有 ${n} 筆未套用的變更，離開將全部捨棄，確定？`,
    export: '批次編輯有未套用的變更，將不會包含在匯出檔中，仍要繼續？',
    errors: n => `仍有 ${n} 個錯誤`,
    categoryMissing: title => `分類「${title}」不存在`,
    categoryDuplicate: title => `分類「${title}」有多筆同名，無法識別`,
    payeeDuplicate: title => `收款人「${title}」有多筆同名`,
    accountMissing: title => `帳本「${title}」不存在`,
    accountDuplicate: title => `帳本「${title}」有多筆同名，無法識別`,
    sameAccount: '轉帳目標不可為本帳本',
    crossCurrency: '跨幣別轉帳請用單筆編輯',
    dateRequired: '日期不可空白',
    dateInvalid: '日期格式無效',
    amountRequired: '金額不可空白',
    amountInvalid: '金額格式無效，最多 2 位小數且不可為 0',
    statusInvalid: '狀態必須是 UR、PN、CL、RC 或 RS',
    applied: (adds, mods, dels) => `已套用：新增 ${adds}、修改 ${mods}、刪除 ${dels}`
  },

  COLUMNS: [
    { key: 'rowFlag', title: '', width: '44px' },
    { key: 'date', title: '日期時間', width: '150px' },
    { key: 'amount', title: '金額', width: '110px' },
    { key: 'note', title: '備註', width: '' },
    { key: 'category', title: '分類', width: '140px', combo: 'strict' },
    { key: 'payee', title: '收款人', width: '120px', combo: 'create' },
    { key: 'transfer', title: '轉帳帳本', width: '150px', combo: 'strict' },
    { key: 'status', title: '狀態', width: '80px', combo: 'strict' }
  ],

  STATUS_LABELS: { UR: '未核對', PN: '待處理', CL: '已清算', RC: '已核對', RS: '已還原' },
  COMBO_FREQUENT: 5,

  enter(accountId) {
    if (!AppState.backupData || !accountId) return;
    this.active = true;
    this.accountId = String(accountId);
    this.undoStack = [];
    this.redoStack = [];
    this.sel = { r1: 0, c1: 1, r2: 0, c2: 1 };
    this.editing = null;
    this._buildMaps();
    this._buildRows();
    this._buildComboOptions();
    this._bindEvents();
    this._renderGrid();
    this._updateToolbar();
    document.getElementById('batchGridWrap').focus();
  },

  async exit(force = false) {
    if (!this.active) return true;
    if (!force && this.isDirty()) {
      const ok = await App._confirm(this.MSG.leave(this._dirtyRows().length));
      if (!ok) return false;
    }
    this._cancelEditor();
    this._comboClose();
    this.active = false;
    this.accountId = null;
    this.rows = [];
    this.undoStack = [];
    this.redoStack = [];
    this.sel = null;
    document.getElementById('batchGrid').innerHTML = '';
    return true;
  },

  isDirty() {
    return this._dirtyRows().length > 0;
  },

  refreshBaseline(txId) {
    if (!this.active) return;
    const tx = (AppState.backupData.tables.transactions || []).find(item => item._id === txId);
    const index = this.rows.findIndex(row => row.txId === txId);
    if (!tx || index < 0) return;
    this._buildMaps();
    this.rows[index] = this._rowFromTx(tx);
    this._renderGrid();
    this._updateToolbar();
  },

  _buildMaps() {
    const tables = AppState.backupData.tables;
    this._maps = {
      categories: this._titleMap((tables.category || []).filter(item => parseInt(item._id || '0') > 0)),
      payees: this._titleMap((tables.payee || []).filter(item => parseInt(item._id || '0') > 0)),
      accounts: this._titleMap(tables.account || []),
      accountById: new Map((tables.account || []).map(item => [String(item._id), item])),
      categoryById: new Map((tables.category || []).map(item => [String(item._id), item])),
      payeeById: new Map((tables.payee || []).map(item => [String(item._id), item]))
    };
  },

  _titleMap(items) {
    const map = new Map();
    for (const item of items) {
      const title = String(item.title || '');
      if (!map.has(title)) map.set(title, []);
      map.get(title).push(item);
    }
    return map;
  },

  _buildRows() {
    const txs = (AppState.backupData.tables.transactions || []).filter(tx => {
      const template = tx.is_template;
      const parent = tx.parent_id;
      return (template == null || template === '' || String(template) === '0') &&
        (parent == null || parent === '' || String(parent) === '0') &&
        (tx.from_account_id === this.accountId || tx.to_account_id === this.accountId);
    }).sort((a, b) => parseInt(b.datetime || '0') - parseInt(a.datetime || '0'));
    this.rows = txs.map(tx => this._rowFromTx(tx));
    this.rows.push(this._emptyRow());
  },

  _rowFromTx(tx) {
    const transfer = tx.to_account_id && String(tx.to_account_id) !== '0';
    const incoming = transfer && tx.to_account_id === this.accountId;
    const otherId = transfer ? (incoming ? tx.from_account_id : tx.to_account_id) : '0';
    const other = this._maps.accountById.get(String(otherId));
    const category = this._maps.categoryById.get(String(tx.category_id || '0'));
    const payee = this._maps.payeeById.get(String(tx.payee_id || '0'));
    const fromAccount = this._maps.accountById.get(String(tx.from_account_id));
    const toAccount = this._maps.accountById.get(String(tx.to_account_id));
    const asymmetric = transfer && Math.abs(parseInt(tx.from_amount || '0')) !== parseInt(tx.to_amount || '0');
    const crossCurrency = transfer && (!fromAccount || !toAccount || String(fromAccount.currency_id) !== String(toAccount.currency_id));
    const originalCurrency = tx.original_currency_id && String(tx.original_currency_id) !== '0';
    const readonly = String(tx.category_id) === '-1' || crossCurrency || asymmetric || originalCurrency;
    const amount = incoming ? Math.abs(parseInt(tx.to_amount || '0')) : parseInt(tx.from_amount || '0');
    const cells = {
      date: this._formatDate(tx.datetime),
      amount: this._formatAmount(amount),
      note: tx.note || '',
      category: String(tx.category_id) === '-1' ? '（分拆）' : (category ? category.title : ''),
      payee: payee ? payee.title : '',
      transfer: other ? other.title : '',
      status: tx.status || 'UR'
    };
    return {
      txId: tx._id,
      readonly,
      deleted: false,
      cells,
      original: { ...cells },
      errors: {},
      pendingNewPayee: false,
      originalDatetime: String(tx.datetime || ''),
      source: tx
    };
  },

  _emptyRow() {
    const cells = { date: '', amount: '', note: '', category: '', payee: '', transfer: '', status: '' };
    return {
      txId: null,
      readonly: false,
      deleted: false,
      cells: { ...cells },
      original: { ...cells },
      errors: {},
      pendingNewPayee: false,
      originalDatetime: '',
      source: null
    };
  },

  _isEmptyNew(row) {
    return row.txId === null && Object.values(row.cells).every(value => String(value).trim() === '');
  },

  _isDirtyRow(row) {
    if (row.readonly) return false;
    if (row.deleted) return true;
    if (row.txId === null) return !this._isEmptyNew(row);
    return Object.keys(row.cells).some(key => row.cells[key] !== row.original[key]);
  },

  _dirtyRows() {
    return this.rows.filter(row => this._isDirtyRow(row));
  },

  _ensureTrailingBlank() {
    const newRows = this.rows.filter(row => row.txId === null);
    if (newRows.length === 0 || !this._isEmptyNew(newRows[newRows.length - 1])) this.rows.push(this._emptyRow());
  },

  _validateRow(row) {
    row.errors = {};
    row.pendingNewPayee = false;
    if (row.readonly || row.deleted || (row.txId === null && this._isEmptyNew(row))) return row.errors;

    if (!String(row.cells.date).trim()) row.errors.date = this.MSG.dateRequired;
    else if (this._parseDate(row.cells.date) === null) row.errors.date = this.MSG.dateInvalid;

    if (!String(row.cells.amount).trim()) row.errors.amount = this.MSG.amountRequired;
    else if (this._parseAmount(row.cells.amount) === null) row.errors.amount = this.MSG.amountInvalid;

    const category = this._resolveCategory(row.cells.category);
    if (category.error) row.errors.category = category.error;
    const payee = this._resolvePayee(row.cells.payee);
    if (payee.error) row.errors.payee = payee.error;
    row.pendingNewPayee = !!payee.pending;
    const account = this._resolveAccount(row.cells.transfer);
    if (account.error) row.errors.transfer = account.error;

    const status = String(row.cells.status || '').trim().toUpperCase();
    if (status && !['UR', 'PN', 'CL', 'RC', 'RS'].includes(status)) row.errors.status = this.MSG.statusInvalid;
    return row.errors;
  },

  _parseDate(str) {
    const match = String(str || '').trim().match(/^(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = match[4] == null ? 12 : Number(match[4]);
    const minute = match[5] == null ? 0 : Number(match[5]);
    const second = match[6] == null ? 0 : Number(match[6]);
    if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
    const date = new Date(year, month - 1, day, hour, minute, second, 0);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
    return date.getTime();
  },

  _parseAmount(str) {
    const raw = String(str || '').trim().replace(/,/g, '');
    if (!/^[+-]?(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(raw)) return null;
    const cents = Math.round(Number(raw) * 100);
    return Number.isFinite(cents) && cents !== 0 ? cents : null;
  },

  _resolveCategory(title) {
    const value = String(title || '').trim();
    if (!value) return { id: '0' };
    const matches = this._maps.categories.get(value) || [];
    if (matches.length === 0) return { error: this.MSG.categoryMissing(value) };
    if (matches.length > 1) return { error: this.MSG.categoryDuplicate(value) };
    return { id: String(matches[0]._id) };
  },

  _resolvePayee(title) {
    const value = String(title || '').trim();
    if (!value) return { id: '0' };
    const matches = this._maps.payees.get(value) || [];
    if (matches.length > 1) return { error: this.MSG.payeeDuplicate(value) };
    if (matches.length === 0) return { id: null, pending: true, title: value };
    return { id: String(matches[0]._id), title: value };
  },

  _resolveAccount(title) {
    const value = String(title || '').trim();
    if (!value) return { id: '0' };
    const matches = this._maps.accounts.get(value) || [];
    if (matches.length === 0) return { error: this.MSG.accountMissing(value) };
    if (matches.length > 1) return { error: this.MSG.accountDuplicate(value) };
    const account = matches[0];
    if (String(account._id) === this.accountId) return { error: this.MSG.sameAccount };
    const current = this._maps.accountById.get(this.accountId);
    if (!current || String(account.currency_id) !== String(current.currency_id)) return { error: this.MSG.crossCurrency };
    return { id: String(account._id) };
  },

  _formatDate(ms) {
    const date = new Date(Number(ms));
    if (Number.isNaN(date.getTime())) return '';
    const pad = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  },

  _formatAmount(cents) {
    const value = Number(cents);
    if (!Number.isFinite(value)) return '';
    return `${value >= 0 ? '+' : '-'}${(Math.abs(value) / 100).toFixed(2)}`;
  },

  _parseTSV(text) {
    const rows = [[]];
    let field = '';
    let quoted = false;
    const input = String(text || '');
    for (let index = 0; index < input.length; index++) {
      const char = input[index];
      if (quoted) {
        if (char === '"' && input[index + 1] === '"') { field += '"'; index++; }
        else if (char === '"') quoted = false;
        else field += char;
      } else if (char === '"' && field === '') quoted = true;
      else if (char === '\t') { rows[rows.length - 1].push(field); field = ''; }
      else if (char === '\n' || char === '\r') {
        if (char === '\r' && input[index + 1] === '\n') index++;
        rows[rows.length - 1].push(field); field = '';
        rows.push([]);
      } else field += char;
    }
    rows[rows.length - 1].push(field);
    if (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop();
    return rows;
  },

  _toTSV(rect) {
    const quote = value => {
      const text = String(value == null ? '' : value);
      return /[\t\n\r"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    return rect.map(row => row.map(quote).join('\t')).join('\n');
  },

  _handlePaste(event) {
    if (!this.active || this.editing || !this.sel) return;
    event.preventDefault();
    const matrix = this._parseTSV(event.clipboardData.getData('text/plain'));
    if (!matrix.length) return;
    this._pushUndo();
    const startRow = Math.min(this.sel.r1, this.sel.r2);
    const startCol = Math.min(this.sel.c1, this.sel.c2);
    const fill = matrix.length === 1 && matrix[0].length === 1 && (this.sel.r1 !== this.sel.r2 || this.sel.c1 !== this.sel.c2);
    const rowCount = fill ? Math.abs(this.sel.r2 - this.sel.r1) + 1 : matrix.length;
    const colCount = fill ? Math.abs(this.sel.c2 - this.sel.c1) + 1 : Math.max(...matrix.map(row => row.length));
    while (this.rows.length < startRow + rowCount) this.rows.push(this._emptyRow());
    for (let rowOffset = 0; rowOffset < rowCount; rowOffset++) {
      const row = this.rows[startRow + rowOffset];
      if (!row || row.readonly || row.deleted) continue;
      for (let colOffset = 0; colOffset < colCount; colOffset++) {
        const column = startCol + colOffset;
        if (column > 7) break;
        const source = fill ? matrix[0][0] : (matrix[rowOffset] ? matrix[rowOffset][colOffset] : undefined);
        if (source !== undefined) row.cells[this.COLUMNS[column].key] = source;
      }
      this._validateRow(row);
    }
    this._ensureTrailingBlank();
    this.sel = { r1: startRow, c1: startCol, r2: startRow + rowCount - 1, c2: Math.min(7, startCol + colCount - 1) };
    this._renderGrid();
    this._updateToolbar();
  },

  async _handleCopy() {
    if (!this.sel) return;
    const top = Math.min(this.sel.r1, this.sel.r2);
    const bottom = Math.max(this.sel.r1, this.sel.r2);
    const left = Math.min(this.sel.c1, this.sel.c2);
    const right = Math.max(this.sel.c1, this.sel.c2);
    const rect = [];
    for (let row = top; row <= bottom; row++) {
      rect.push(Array.from({ length: right - left + 1 }, (_, offset) => this.rows[row]?.cells[this.COLUMNS[left + offset].key] || ''));
    }
    const text = this._toTSV(rect);
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
  },

  _openEditor(r, c, initialValue) {
    const row = this.rows[r];
    if (!row || row.readonly || row.deleted || c < 1 || c > 7) return;
    this._commitEditor();
    this.sel = { r1: r, c1: c, r2: r, c2: c };
    this._renderSelection();
    this.editing = { r, c };
    const key = this.COLUMNS[c].key;
    this._editorOriginal = row.cells[key];
    const cell = document.querySelector(`#batchGrid td[data-r="${r}"][data-c="${c}"]`);
    if (!cell) { this.editing = null; return; }
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cell-editor';
    input.value = initialValue === undefined ? row.cells[key] : initialValue;
    input.autocomplete = 'off';
    input.spellcheck = false;
    cell.textContent = '';
    cell.appendChild(input);
    if (this.COLUMNS[c].combo) this._comboOpen(input, key, initialValue !== undefined);
    input.addEventListener('keydown', event => {
      if (this.combo && this._comboKeydown(event)) return;
      const wrap = document.getElementById('batchGridWrap');
      if (event.key === 'Escape') { event.preventDefault(); this._cancelEditor(); wrap.focus(); }
      else if (event.key === 'Enter') { event.preventDefault(); this._commitEditor(); this._moveSel(1, 0, false); wrap.focus(); }
      else if (event.key === 'Tab') { event.preventDefault(); const direction = event.shiftKey ? -1 : 1; this._commitEditor(); this._moveSel(0, direction, false); wrap.focus(); }
    });
    input.addEventListener('blur', () => this._commitEditor());
    input.focus();
    if (initialValue === undefined) input.select();
  },

  _commitEditor() {
    this._comboClose();
    if (!this.editing) return;
    const { r, c } = this.editing;
    const input = document.querySelector(`#batchGrid td[data-r="${r}"][data-c="${c}"] .cell-editor`);
    const value = input ? input.value : this._editorOriginal;
    const key = this.COLUMNS[c].key;
    this.editing = null;
    if (value !== this._editorOriginal) {
      this._pushUndo();
      this.rows[r].cells[key] = value;
      this._validateRow(this.rows[r]);
      this._ensureTrailingBlank();
    }
    this._renderGrid();
    this._updateToolbar();
  },

  _cancelEditor() {
    this._comboClose();
    if (!this.editing) return;
    this.editing = null;
    this._renderGrid();
  },

  _moveSel(dr, dc, extend) {
    if (!this.sel || !this.rows.length) return;
    const row = Math.max(0, Math.min(this.rows.length - 1, this.sel.r2 + dr));
    const col = Math.max(1, Math.min(7, this.sel.c2 + dc));
    this.sel = extend ? { ...this.sel, r2: row, c2: col } : { r1: row, c1: col, r2: row, c2: col };
    this._renderSelection();
    document.querySelector(`#batchGrid td[data-r="${row}"][data-c="${col}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  },

  _clearSelectedCells() {
    if (!this.sel) return;
    this._pushUndo();
    const top = Math.min(this.sel.r1, this.sel.r2);
    const bottom = Math.max(this.sel.r1, this.sel.r2);
    const left = Math.min(this.sel.c1, this.sel.c2);
    const right = Math.max(this.sel.c1, this.sel.c2);
    for (let r = top; r <= bottom; r++) {
      const row = this.rows[r];
      if (!row || row.readonly || row.deleted) continue;
      for (let c = left; c <= right; c++) row.cells[this.COLUMNS[c].key] = '';
      this._validateRow(row);
    }
    this._ensureTrailingBlank();
    this._renderGrid();
    this._updateToolbar();
  },

  _snapshot() {
    return JSON.parse(JSON.stringify(this.rows));
  },

  _pushUndo() {
    this.undoStack.push(this._snapshot());
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  },

  _undo() {
    if (!this.undoStack.length) return;
    this.redoStack.push(this._snapshot());
    this.rows = this.undoStack.pop();
    this.editing = null;
    this._renderGrid();
    this._updateToolbar();
  },

  _redo() {
    if (!this.redoStack.length) return;
    this.undoStack.push(this._snapshot());
    this.rows = this.redoStack.pop();
    this.editing = null;
    this._renderGrid();
    this._updateToolbar();
  },

  _computeDiff() {
    const adds = this.rows.filter(row => row.txId === null && !this._isEmptyNew(row));
    const mods = this.rows.filter(row => row.txId !== null && !row.deleted && this._isDirtyRow(row));
    const dels = this.rows.filter(row => row.txId !== null && row.deleted && !row.readonly);
    const newPayees = [...new Set([...adds, ...mods].map(row => this._resolvePayee(row.cells.payee)).filter(item => item.pending).map(item => item.title))];
    return { adds, mods, dels, newPayees };
  },

  async _apply() {
    this._commitEditor();
    let errorCount = 0;
    for (const row of this._dirtyRows()) errorCount += Object.keys(this._validateRow(row)).length;
    this._renderGrid();
    this._updateToolbar();
    if (errorCount) { UI.toast(this.MSG.errors(errorCount), 'error'); return; }
    const diff = this._computeDiff();
    if (!diff.adds.length && !diff.mods.length && !diff.dels.length) return;
    const confirmed = await this._showDiff(diff);
    if (!confirmed) return;

    const data = AppState.backupData;
    if (!data.tables.payee) data.tables.payee = [];
    let nextPayeeId = data.tables.payee.reduce((max, item) => Math.max(max, parseInt(item._id || '0')), 0) + 1;
    const payeeIds = new Map();
    for (const title of diff.newPayees) {
      const id = String(nextPayeeId++);
      data.tables.payee.push({ _id: id, title, last_category_id: '0', updated_on: '0', is_active: '1' });
      payeeIds.set(title, id);
    }
    if (diff.newPayees.length && !data.tableOrder.includes('payee')) data.tableOrder.push('payee');

    const deletedIds = new Set(diff.dels.map(row => row.txId));
    let txs = (data.tables.transactions || []).filter(tx => !deletedIds.has(tx._id) && !deletedIds.has(tx.parent_id));
    for (const row of diff.mods) {
      const index = txs.findIndex(tx => tx._id === row.txId);
      if (index >= 0) txs[index] = { ...txs[index], ...this._changesFromRow(row, payeeIds) };
    }
    let nextTxId = txs.reduce((max, tx) => Math.max(max, parseInt(tx._id || '0')), 0) + 1;
    for (const row of diff.adds) {
      txs.push({ _id: String(nextTxId++), ...this._changesFromRow(row, payeeIds, true) });
    }
    data.tables.transactions = txs;
    App._markDirty();
    App._renderTabBar();
    App._renderAccountPanel();
    UI.toast(this.MSG.applied(diff.adds.length, diff.mods.length, diff.dels.length), 'success');
    this._buildMaps();
    this._buildRows();
    this._buildComboOptions();
    this.undoStack = [];
    this.redoStack = [];
    this.sel = { r1: 0, c1: 1, r2: 0, c2: 1 };
    this._renderGrid();
    this._updateToolbar();
  },

  _changesFromRow(row, newPayeeIds, isNew = false) {
    const amount = this._parseAmount(row.cells.amount);
    const transfer = this._resolveAccount(row.cells.transfer);
    const category = this._resolveCategory(row.cells.category);
    const payee = this._resolvePayee(row.cells.payee);
    const payeeTitle = String(row.cells.payee || '').trim();
    const payeeId = payee.pending ? newPayeeIds.get(payeeTitle) : payee.id;
    const currentAccountId = this.accountId;
    let fromAccountId = currentAccountId;
    let toAccountId = '0';
    let fromAmount = String(amount);
    let toAmount = '0';
    if (transfer.id !== '0') {
      if (amount < 0) {
        fromAccountId = currentAccountId;
        toAccountId = transfer.id;
      } else {
        fromAccountId = transfer.id;
        toAccountId = currentAccountId;
      }
      fromAmount = String(-Math.abs(amount));
      toAmount = String(Math.abs(amount));
    }
    const unchangedDate = !isNew && row.cells.date === row.original.date;
    const statusInput = String(row.cells.status || '').trim().toUpperCase();
    const changes = {
      from_account_id: fromAccountId,
      to_account_id: toAccountId,
      category_id: category.id,
      from_amount: fromAmount,
      to_amount: toAmount,
      datetime: unchangedDate ? row.originalDatetime : String(this._parseDate(row.cells.date)),
      is_template: isNew ? '0' : (row.source.is_template || '0'),
      status: statusInput || (isNew ? 'UR' : row.original.status),
      parent_id: isNew ? '0' : (row.source.parent_id || '0'),
      note: String(row.cells.note || '').trim().replace(/[\r\n]+/g, ' '),
      payee_id: payeeId || '0'
    };
    if (isNew && !changes.note) delete changes.note;
    if (isNew && changes.payee_id === '0') delete changes.payee_id;
    return changes;
  },

  _showDiff(diff) {
    const payeeText = diff.newPayees.length ? `：${diff.newPayees.join('、')}` : '';
    document.getElementById('batchDiffSummary').textContent =
      `新增 ${diff.adds.length} 筆交易、修改 ${diff.mods.length} 筆、刪除 ${diff.dels.length} 筆、將自動建立 ${diff.newPayees.length} 位新收款人${payeeText}`;
    const list = document.getElementById('batchDiffList');
    list.innerHTML = '';
    const changes = [
      ...diff.adds.map(row => ({ type: '新增', row })),
      ...diff.mods.map(row => ({ type: '修改', row })),
      ...diff.dels.map(row => ({ type: '刪除', row }))
    ].slice(0, 20);
    for (const item of changes) {
      const line = document.createElement('div');
      line.className = 'batch-diff-item';
      line.textContent = `${item.type}｜${item.row.cells.date}｜${item.row.cells.amount}｜${item.row.cells.note}`;
      list.appendChild(line);
    }
    UITransaction._showModal('batchDiffModal');
    return new Promise(resolve => {
      const cancel = document.getElementById('batchDiffCancel');
      const ok = document.getElementById('batchDiffOk');
      const finish = value => {
        cancel.onclick = null;
        ok.onclick = null;
        UITransaction.closeModal('batchDiffModal');
        resolve(value);
      };
      cancel.onclick = () => finish(false);
      ok.onclick = () => finish(true);
    });
  },

  _renderGrid() {
    const renderToken = ++this._renderToken;
    const table = document.getElementById('batchGrid');
    table.innerHTML = '';
    const colgroup = document.createElement('colgroup');
    for (const column of this.COLUMNS) {
      const col = document.createElement('col');
      if (column.width) col.style.width = column.width;
      colgroup.appendChild(col);
    }
    table.appendChild(colgroup);
    const thead = document.createElement('thead');
    const header = document.createElement('tr');
    for (const column of this.COLUMNS) {
      const th = document.createElement('th');
      th.textContent = column.title;
      header.appendChild(th);
    }
    thead.appendChild(header);
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    const firstNew = this.rows.findIndex(row => row.txId === null);
    table.appendChild(tbody);
    const appendRange = (start, end) => {
      const fragment = document.createDocumentFragment();
      for (let index = start; index < end; index++) {
        if (index === firstNew) fragment.appendChild(this._separatorRow());
        fragment.appendChild(this._renderRow(index));
      }
      tbody.appendChild(fragment);
    };
    if (this.rows.length <= 3000) {
      appendRange(0, this.rows.length);
      this._renderSelection();
      return;
    }
    let offset = 0;
    const appendChunk = () => {
      if (renderToken !== this._renderToken) return;
      appendRange(offset, Math.min(offset + 500, this.rows.length));
      offset += 500;
      if (offset < this.rows.length) requestAnimationFrame(appendChunk);
      else this._renderSelection();
    };
    requestAnimationFrame(appendChunk);
  },

  _separatorRow() {
    const row = document.createElement('tr');
    row.className = 'batch-new-separator';
    const cell = document.createElement('td');
    cell.colSpan = 8;
    cell.textContent = '── 以下為新增列 ──';
    row.appendChild(cell);
    return row;
  },

  _renderRow(r) {
    const row = this.rows[r];
    const tr = document.createElement('tr');
    tr.dataset.r = String(r);
    if (row.txId === null) tr.classList.add('row-new');
    if (row.deleted) tr.classList.add('row-deleted');
    if (row.readonly) tr.classList.add('row-readonly');
    for (let c = 0; c < this.COLUMNS.length; c++) {
      const key = this.COLUMNS[c].key;
      const td = document.createElement('td');
      td.dataset.r = String(r);
      td.dataset.c = String(c);
      if (c === 0) {
        const flag = row.readonly ? '🔒' : row.deleted ? '🗑' : row.pendingNewPayee ? '＋' : row.txId === null && !this._isEmptyNew(row) ? '🆕' : this._isDirtyRow(row) ? '✏️' : '';
        td.textContent = flag;
        if (row.readonly) {
          const button = document.createElement('button');
          button.className = 'btn-batch-row-edit';
          button.textContent = '✏️';
          button.title = '使用單筆編輯';
          td.appendChild(button);
        }
      } else {
        td.textContent = row.cells[key];
        if (this.COLUMNS[c].combo && !row.readonly && !row.deleted) td.classList.add('cell-combo');
        if (row.errors[key]) { td.classList.add('cell-error'); td.title = row.errors[key]; }
        if (row.txId !== null && row.cells[key] !== row.original[key]) td.classList.add('cell-dirty');
        if (key === 'amount') {
          td.classList.add('batch-amount');
          const amount = this._parseAmount(row.cells.amount);
          if (amount !== null) td.classList.add(amount >= 0 ? 'income' : 'expense');
        }
      }
      tr.appendChild(td);
    }
    return tr;
  },

  _renderSelection() {
    document.querySelectorAll('#batchGrid .cell-selected, #batchGrid .cell-anchor').forEach(cell => cell.classList.remove('cell-selected', 'cell-anchor'));
    if (!this.sel) return;
    const top = Math.min(this.sel.r1, this.sel.r2);
    const bottom = Math.max(this.sel.r1, this.sel.r2);
    const left = Math.min(this.sel.c1, this.sel.c2);
    const right = Math.max(this.sel.c1, this.sel.c2);
    for (let r = top; r <= bottom; r++) {
      for (let c = left; c <= right; c++) document.querySelector(`#batchGrid td[data-r="${r}"][data-c="${c}"]`)?.classList.add('cell-selected');
    }
    document.querySelector(`#batchGrid td[data-r="${this.sel.r1}"][data-c="${this.sel.c1}"]`)?.classList.add('cell-anchor');
  },

  _updateToolbar() {
    const diff = this._computeDiff();
    const errors = this.rows.reduce((sum, row) => sum + Object.keys(row.errors || {}).length, 0);
    document.getElementById('batchStats').textContent = `變更：新增 ${diff.adds.length}・修改 ${diff.mods.length}・刪除 ${diff.dels.length}・錯誤 ${errors}`;
    document.getElementById('btnBatchUndo').disabled = this.undoStack.length === 0;
    document.getElementById('btnBatchRedo').disabled = this.redoStack.length === 0;
    const apply = document.getElementById('btnBatchApply');
    apply.disabled = errors > 0;
    apply.title = errors > 0 ? `請先修正 ${errors} 個錯誤` : '';
  },

  // ── 下拉選單（combobox，參考 WAI-ARIA APG「editable combobox with list autocomplete」）──

  _categoryPaths() {
    const categories = (AppState.backupData.tables.category || []).filter(item => parseInt(item._id || '0') > 0);
    const tree = buildCategoryTree(categories);
    const stack = [];
    return tree.map(cat => {
      stack.length = cat.depth;
      stack.push(cat.title || `#${cat._id}`);
      return { title: String(cat.title || ''), path: stack.join(' › '), depth: cat.depth };
    });
  },

  _buildComboOptions() {
    const freq = { category: new Map(), payee: new Map(), transfer: new Map(), status: new Map() };
    for (const row of this.rows) {
      if (row.txId === null) continue;
      for (const key of Object.keys(freq)) {
        const value = row.original[key];
        if (value) freq[key].set(value, (freq[key].get(value) || 0) + 1);
      }
    }
    const withFreq = (key, items) => items.map(item => ({ ...item, freq: freq[key].get(item.value) || 0 }));
    const seenCategory = new Set();
    const categories = [];
    for (const cat of this._categoryPaths()) {
      if (seenCategory.has(cat.title)) continue;
      seenCategory.add(cat.title);
      categories.push({ value: cat.title, label: cat.title, hint: cat.depth > 0 ? cat.path : '', search: cat.path, depth: cat.depth });
    }
    const byTitle = (a, b) => a.label.localeCompare(b.label, 'zh-Hant');
    const payees = [...this._maps.payees.keys()].filter(Boolean).map(title => ({ value: title, label: title })).sort(byTitle);
    const current = this._maps.accountById.get(this.accountId);
    const accounts = [...this._maps.accounts.entries()]
      .filter(([title, items]) => title && items.some(item => String(item._id) !== this.accountId &&
        String(item.currency_id) === String(current && current.currency_id) && item.is_active !== '0'))
      .map(([title]) => ({ value: title, label: title }));
    const statuses = Object.entries(this.STATUS_LABELS).map(([code, label]) => ({ value: code, label: code, hint: label }));
    this._comboOptions = {
      category: withFreq('category', categories),
      payee: withFreq('payee', payees),
      transfer: withFreq('transfer', accounts),
      status: withFreq('status', statuses)
    };
  },

  _comboEl() {
    let el = document.getElementById('batchCombo');
    if (!el) {
      el = document.createElement('div');
      el.id = 'batchCombo';
      el.className = 'batch-combo';
      el.setAttribute('role', 'listbox');
      el.hidden = true;
      // 按住清單時不要讓輸入框失焦（避免 blur 先觸發 commit）
      el.addEventListener('mousedown', event => event.preventDefault());
      el.addEventListener('click', event => {
        const item = event.target.closest('[data-index]');
        if (!item || !this.combo) return;
        this._comboChoose(Number(item.dataset.index));
        this._commitEditor();
        document.getElementById('batchGridWrap').focus();
      });
      document.body.appendChild(el);
      const reposition = () => { if (this.combo) this._comboPosition(); };
      document.getElementById('batchGridWrap').addEventListener('scroll', reposition, { passive: true });
      window.addEventListener('resize', reposition);
    }
    return el;
  },

  _comboOpen(input, key, typed) {
    const el = this._comboEl();
    this.combo = { input, key, mode: this.COLUMNS.find(col => col.key === key).combo, query: typed ? input.value : '', filtering: !!typed, items: [], active: -1, navigated: false };
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'batchCombo');
    input.addEventListener('input', () => {
      if (!this.combo) return;
      this.combo.filtering = true;
      this.combo.navigated = false;
      this.combo.query = input.value;
      this._comboRender();
    });
    input.addEventListener('paste', event => {
      const text = event.clipboardData.getData('text/plain');
      if (!/[\t\r\n]/.test(text)) return;
      // 多格內容：交給網格貼上
      event.preventDefault();
      this._cancelEditor();
      this._handlePaste(event);
    });
    el.hidden = false;
    this._comboRender();
    this._comboPosition();
  },

  _comboClose() {
    if (!this.combo) return;
    this.combo.input.setAttribute('aria-expanded', 'false');
    this.combo = null;
    const el = document.getElementById('batchCombo');
    if (el) { el.hidden = true; el.innerHTML = ''; }
  },

  _comboItems() {
    const { key, mode, query, filtering } = this.combo;
    const options = (this._comboOptions && this._comboOptions[key]) || [];
    const current = String(this.combo.input.value || '').trim();
    const items = [];
    if (!filtering) {
      // 打開時列出全部；常用的放最上面
      if (this._editorOriginal) items.push({ kind: 'clear', value: '', label: '（清除）' });
      const frequent = key === 'status' ? [] : options.filter(opt => opt.freq > 0).sort((a, b) => b.freq - a.freq).slice(0, this.COMBO_FREQUENT);
      if (frequent.length && options.length > 8) {
        items.push({ kind: 'header', label: '常用' });
        frequent.forEach(opt => items.push({ kind: 'option', ...opt, flat: true }));
        items.push({ kind: 'header', label: '全部' });
      }
      options.forEach(opt => items.push({ kind: 'option', ...opt }));
    } else {
      const q = query.trim().toLowerCase();
      const matches = options
        .filter(opt => !q || opt.label.toLowerCase().includes(q) || (opt.search || '').toLowerCase().includes(q) || (opt.hint || '').toLowerCase().includes(q))
        .map(opt => ({ opt, rank: opt.label.toLowerCase() === q ? 0 : opt.label.toLowerCase().startsWith(q) ? 1 : opt.label.toLowerCase().includes(q) ? 2 : 3 }))
        .sort((a, b) => a.rank - b.rank || b.opt.freq - a.opt.freq);
      matches.forEach(({ opt }) => items.push({ kind: 'option', ...opt, flat: true }));
      const exact = options.some(opt => opt.label === current || opt.value === current);
      if (current && !exact) {
        if (mode === 'create') items.push({ kind: 'create', value: current, label: `＋ 新增收款人「${current}」` });
        else if (!matches.length) items.push({ kind: 'empty', label: `找不到「${current}」` });
      }
    }
    return items;
  },

  _comboRender() {
    const el = this._comboEl();
    const combo = this.combo;
    combo.items = this._comboItems();
    const selectable = combo.items.map((item, index) => ['option', 'clear', 'create'].includes(item.kind) ? index : -1).filter(index => index >= 0);
    // 預設反白：篩選時取第一個結果；未篩選時取目前的值
    if (combo.filtering) combo.active = selectable.find(index => combo.items[index].kind !== 'clear') ?? -1;
    else {
      const value = String(this._editorOriginal || '');
      combo.active = combo.items.findIndex(item => item.kind === 'option' && !item.flat && item.value === value);
      if (combo.active < 0) combo.active = combo.items.findIndex(item => item.kind === 'option' && item.value === value);
    }
    const q = combo.filtering ? combo.query.trim() : '';
    const mark = text => {
      const fragment = document.createDocumentFragment();
      const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
      if (at < 0) { fragment.append(text); return fragment; }
      const strong = document.createElement('mark');
      strong.textContent = text.slice(at, at + q.length);
      fragment.append(text.slice(0, at), strong, text.slice(at + q.length));
      return fragment;
    };
    el.innerHTML = '';
    combo.items.forEach((item, index) => {
      const div = document.createElement('div');
      if (item.kind === 'header' || item.kind === 'empty') {
        div.className = `batch-combo-${item.kind}`;
        div.textContent = item.label;
        el.appendChild(div);
        return;
      }
      div.className = `batch-combo-option batch-combo-${item.kind}`;
      div.id = `batchComboOpt${index}`;
      div.dataset.index = String(index);
      div.setAttribute('role', 'option');
      if (item.kind === 'option' && item.value === this._editorOriginal) { div.classList.add('is-current'); div.setAttribute('aria-selected', 'true'); }
      if (item.kind === 'option' && !item.flat && item.depth) div.style.paddingLeft = `${10 + item.depth * 14}px`;
      const label = document.createElement('span');
      label.className = 'batch-combo-label';
      label.appendChild(mark(item.label));
      div.appendChild(label);
      const hint = item.kind === 'option' && item.hint && (item.flat || combo.key === 'status') ? item.hint : '';
      if (hint) {
        const small = document.createElement('span');
        small.className = 'batch-combo-hint';
        small.appendChild(mark(hint));
        div.appendChild(small);
      }
      el.appendChild(div);
    });
    this._comboHighlight();
  },

  _comboHighlight() {
    const el = document.getElementById('batchCombo');
    const combo = this.combo;
    el.querySelectorAll('.is-active').forEach(node => node.classList.remove('is-active'));
    const node = combo.active >= 0 ? document.getElementById(`batchComboOpt${combo.active}`) : null;
    if (node) {
      node.classList.add('is-active');
      combo.input.setAttribute('aria-activedescendant', node.id);
      const top = node.offsetTop;
      if (top < el.scrollTop) el.scrollTop = top - 28;
      else if (top + node.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + node.offsetHeight - el.clientHeight + (combo.navigated ? 0 : el.clientHeight / 2);
    } else combo.input.removeAttribute('aria-activedescendant');
  },

  _comboPosition() {
    const el = document.getElementById('batchCombo');
    const rect = this.combo.input.closest('td').getBoundingClientRect();
    const width = Math.max(rect.width, 220);
    const below = window.innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const maxHeight = Math.min(320, Math.max(below, above));
    el.style.width = `${width}px`;
    el.style.maxHeight = `${maxHeight}px`;
    el.style.left = `${Math.min(rect.left, window.innerWidth - width - 8)}px`;
    if (below >= Math.min(320, el.scrollHeight) || below >= above) { el.style.top = `${rect.bottom + 2}px`; el.style.bottom = ''; }
    else { el.style.top = ''; el.style.bottom = `${window.innerHeight - rect.top + 2}px`; }
  },

  _comboMove(step) {
    const combo = this.combo;
    const selectable = combo.items.map((item, index) => ['option', 'clear', 'create'].includes(item.kind) ? index : -1).filter(index => index >= 0);
    if (!selectable.length) return;
    let pos = selectable.indexOf(combo.active);
    if (step === Infinity) pos = selectable.length - 1;
    else if (step === -Infinity) pos = 0;
    else pos = pos < 0 ? (step > 0 ? 0 : selectable.length - 1) : Math.max(0, Math.min(selectable.length - 1, pos + step));
    combo.active = selectable[pos];
    combo.navigated = true;
    this._comboHighlight();
  },

  _comboChoose(index) {
    const item = this.combo && this.combo.items[index];
    if (!item || !['option', 'clear', 'create'].includes(item.kind)) return false;
    this.combo.input.value = item.value;
    return true;
  },

  /** 回傳 true 表示事件已處理 */
  _comboKeydown(event) {
    const combo = this.combo;
    if (event.key === 'ArrowDown' && event.altKey) { event.preventDefault(); return true; }
    if (event.key === 'ArrowDown') { event.preventDefault(); this._comboMove(1); return true; }
    if (event.key === 'ArrowUp') { event.preventDefault(); this._comboMove(-1); return true; }
    if (event.key === 'PageDown') { event.preventDefault(); this._comboMove(8); return true; }
    if (event.key === 'PageUp') { event.preventDefault(); this._comboMove(-8); return true; }
    if (event.key === 'Enter' || event.key === 'Tab') {
      // 有打字或用方向鍵挑選過才採用反白項目；否則保留原值
      if ((combo.filtering || combo.navigated) && combo.active >= 0) this._comboChoose(combo.active);
      return false;
    }
    return false;
  },

  _bindEvents() {
    if (this._bound) return;
    this._bound = true;
    const grid = document.getElementById('batchGrid');
    const wrap = document.getElementById('batchGridWrap');
    grid.addEventListener('click', event => {
      const cell = event.target.closest('td[data-r][data-c]');
      if (!cell) return;
      const r = Number(cell.dataset.r);
      const c = Number(cell.dataset.c);
      if (event.target.closest('.btn-batch-row-edit')) { App.editTransaction(this.rows[r].txId); return; }
      if (c === 0) return;
      if (this.editing && this.editing.r === r && this.editing.c === c) return;
      if (event.shiftKey && this.sel) this.sel = { ...this.sel, r2: r, c2: c };
      else this.sel = { r1: r, c1: c, r2: r, c2: c };
      this._renderSelection();
      wrap.focus();
    });
    // 下拉欄位：單擊（mousedown）就進入編輯並展開清單。用 mousedown 而非 click，
    // 是為了在前一個編輯框 blur 重繪表格之前處理，避免要點兩下。
    grid.addEventListener('mousedown', event => {
      if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey) return;
      const cell = event.target.closest('td[data-r][data-c]');
      if (!cell) return;
      const r = Number(cell.dataset.r);
      const c = Number(cell.dataset.c);
      if (!this.COLUMNS[c] || !this.COLUMNS[c].combo) return;
      if (this.editing && this.editing.r === r && this.editing.c === c) return;
      const row = this.rows[r];
      if (!row || row.readonly || row.deleted) return;
      event.preventDefault();
      this._openEditor(r, c);
    });
    grid.addEventListener('dblclick', event => {
      const cell = event.target.closest('td[data-r][data-c]');
      if (!cell) return;
      const r = Number(cell.dataset.r);
      const c = Number(cell.dataset.c);
      if (this.editing && this.editing.r === r && this.editing.c === c) return;
      this._openEditor(r, c);
    });
    wrap.addEventListener('paste', event => this._handlePaste(event));
    wrap.addEventListener('keydown', event => {
      if (this.editing) return;
      const ctrl = event.ctrlKey || event.metaKey;
      if (ctrl && event.key.toLowerCase() === 'c') { event.preventDefault(); this._handleCopy(); return; }
      if (ctrl && event.key.toLowerCase() === 'z') { event.preventDefault(); this._undo(); return; }
      if (ctrl && event.key.toLowerCase() === 'y') { event.preventDefault(); this._redo(); return; }
      const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      if (moves[event.key] && !event.altKey) { event.preventDefault(); this._moveSel(...moves[event.key], event.shiftKey); }
      else if (event.key === 'Tab') { event.preventDefault(); this._moveSel(0, event.shiftKey ? -1 : 1, false); }
      else if (event.key === 'Enter' || event.key === 'F2' || (event.altKey && event.key === 'ArrowDown')) { event.preventDefault(); this._openEditor(this.sel.r2, this.sel.c2); }
      else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); this._clearSelectedCells(); }
      else if (!ctrl && !event.altKey && event.key.length === 1) { event.preventDefault(); this._openEditor(this.sel.r2, this.sel.c2, event.key); }
    });
    document.getElementById('btnBatchAddRows').addEventListener('click', () => {
      const count = parseInt(document.getElementById('batchAddCount').value, 10) || 10;
      this._pushUndo();
      for (let i = 0; i < count; i++) this.rows.push(this._emptyRow());
      this._renderGrid();
      this._updateToolbar();
    });
    document.getElementById('btnBatchDeleteRows').addEventListener('click', () => this._toggleDeleteRows());
    document.getElementById('btnBatchUndo').addEventListener('click', () => this._undo());
    document.getElementById('btnBatchRedo').addEventListener('click', () => this._redo());
    document.getElementById('btnBatchCancel').addEventListener('click', () => App.toggleBatchEdit());
    document.getElementById('btnBatchApply').addEventListener('click', () => this._apply());
  },

  _toggleDeleteRows() {
    if (!this.sel) return;
    this._pushUndo();
    const top = Math.min(this.sel.r1, this.sel.r2);
    const bottom = Math.max(this.sel.r1, this.sel.r2);
    const selected = this.rows.slice(top, bottom + 1);
    const restore = selected.some(row => row.txId !== null && row.deleted && !row.readonly);
    for (let index = bottom; index >= top; index--) {
      const row = this.rows[index];
      if (!row || row.readonly) continue;
      if (row.txId === null) this.rows.splice(index, 1);
      else row.deleted = restore ? false : true;
    }
    this._ensureTrailingBlank();
    this.sel = { r1: Math.min(top, this.rows.length - 1), c1: 1, r2: Math.min(top, this.rows.length - 1), c2: 7 };
    this._renderGrid();
    this._updateToolbar();
  },

  _selfTest() {
    let pass = 0;
    let fail = 0;
    const messages = [];
    const test = (name, condition) => {
      if (condition) pass++;
      else { fail++; messages.push(name); }
    };
    const noon = new Date(2026, 6, 31, 12, 0, 0).getTime();
    test('parseDate slash', this._parseDate('2026/7/31') === noon);
    test('parseDate dash', this._parseDate('2026-07-31 14:30') === new Date(2026, 6, 31, 14, 30).getTime());
    test('parseDate dot seconds', this._parseDate('2026.7.31 9:05:30') === new Date(2026, 6, 31, 9, 5, 30).getTime());
    test('parseDate invalid text', this._parseDate('abc') === null);
    test('parseDate invalid date', this._parseDate('13/45/99') === null);
    test('parseAmount negative', this._parseAmount('-45') === -4500);
    test('parseAmount commas', this._parseAmount('+1,234.56') === 123456);
    test('parseAmount zero', this._parseAmount('0') === null);
    test('parseAmount precision', this._parseAmount('1.234') === null);
    test('parseAmount decimal', this._parseAmount('12.3') === 1230);
    test('parseTSV plain', JSON.stringify(this._parseTSV('a\tb\nc\td')) === JSON.stringify([['a', 'b'], ['c', 'd']]));
    test('parseTSV quoted tab', JSON.stringify(this._parseTSV('"x\ty"\tz')) === JSON.stringify([['x\ty', 'z']]));
    test('parseTSV escaped quote', JSON.stringify(this._parseTSV('"a""b"\tc\r\n')) === JSON.stringify([['a"b', 'c']]));
    const matrix = [['a\tb', 'c"d'], ['line\nnext', 'plain']];
    test('TSV round trip', JSON.stringify(this._parseTSV(this._toTSV(matrix))) === JSON.stringify(matrix));
    test('formatAmount', this._formatAmount(-4500) === '-45.00');
    const minute = new Date(2026, 6, 31, 14, 30).getTime();
    test('date round trip', this._parseDate(this._formatDate(minute)) === minute);
    return { pass, fail, messages };
  }
};