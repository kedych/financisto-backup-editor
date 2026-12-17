/**
 * UITransaction - 交易列表渲染 + 新增/編輯 Modal
 *
 * 依據：
 *  - financisto-webapp-prompt.md §F4–F8
 *  - backup-file-editing-guide.md §2.7（transactions 表結構）、§3.2–§3.4（交易規則）
 */

console.log('📄 ui-transaction.js 已加載');

const UITransaction = {
  /** 目前編輯中的交易 _id（null = 新增模式） */
  editingId: null,
  /** 編輯轉帳時固定使用原始來源帳本，避免從轉入側開啟後翻轉方向 */
  editingSourceAccountId: null,
  /** 目前編輯中的帳本 _id（null = 新增模式） */
  editingAccountId: null,

  // ── 交易列表 ──────────────────────────────────────────────────────────────

  /** 一次渲染的列數上限（其餘按「顯示更多」） */
  PAGE_SIZE: 400,
  _listState: null,
  selectedTxId: null,
  STATUS_LABELS: { UR: '未核對', PN: '待處理', CL: '已清算', RC: '已核對', RS: '已還原' },

  /** 此帳本顯示的交易（一般交易、非分拆子項），依日期降序 */
  accountTransactions(accountId, transactions) {
    return (transactions || []).filter(tx => {
      const tmpl = tx.is_template;
      if (tmpl !== undefined && tmpl !== null && tmpl !== '' && tmpl !== '0' && tmpl !== 0) return false;
      const pid = tx.parent_id;
      if (pid !== undefined && pid !== null && pid !== '' && pid !== '0' && pid !== 0) return false;
      return tx.from_account_id === accountId || tx.to_account_id === accountId;
    }).sort((a, b) => parseInt(b.datetime || '0') - parseInt(a.datetime || '0'));
  },

  /** 交易在此帳本的金額（分）與類型 */
  _amountOf(tx, accountId) {
    const isTransfer = tx.to_account_id && tx.to_account_id !== '0' && tx.to_account_id !== 0;
    const amount = tx.from_account_id === accountId ? parseInt(tx.from_amount || '0') : parseInt(tx.to_amount || '0');
    return { amount, kind: isTransfer ? 'transfer' : (amount >= 0 ? 'income' : 'expense'), isTransfer };
  },

  /** 本月收入 / 支出（不含轉帳） */
  monthStats(accountId, transactions) {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    let income = 0, expense = 0;
    for (const tx of this.accountTransactions(accountId, transactions)) {
      if (parseInt(tx.datetime || '0') < start) break;
      const { amount, isTransfer } = this._amountOf(tx, accountId);
      if (isTransfer) continue;
      if (amount >= 0) income += amount; else expense += amount;
    }
    return { income, expense };
  },

  _periodStart(period) {
    const now = new Date();
    if (period === 'month') return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    if (period === '3m') return new Date(now.getFullYear(), now.getMonth() - 2, 1).getTime();
    if (period === '12m') return new Date(now.getFullYear(), now.getMonth() - 11, 1).getTime();
    if (period === 'year') return new Date(now.getFullYear(), 0, 1).getTime();
    return null;
  },

  /**
   * 渲染交易清單（依月份分組，支援搜尋 / 期間 / 類型篩選）
   * @param {Object} filters - { query, period, kind }
   */
  renderTransactionList(accountId, transactions, categories, accounts, payees, currency, filters = {}) {
    const container = document.getElementById('transactionList');
    const catMap = Object.fromEntries((categories || []).map(c => [c._id, c]));
    const accMap = Object.fromEntries((accounts || []).map(a => [a._id, a]));
    const payeeMap = Object.fromEntries((payees || []).map(p => [p._id, p]));
    const all = this.accountTransactions(accountId, transactions);

    const query = String(filters.query || '').trim().toLowerCase();
    const since = this._periodStart(filters.period);
    const kind = filters.kind || 'all';
    const rows = [];
    for (const tx of all) {
      if (since !== null && parseInt(tx.datetime || '0') < since) continue;
      const info = this._amountOf(tx, accountId);
      if (kind !== 'all' && info.kind !== kind) continue;
      const isSplit = String(tx.category_id) === '-1';
      const cat = catMap[tx.category_id];
      const otherId = info.isTransfer ? (tx.from_account_id === accountId ? tx.to_account_id : tx.from_account_id) : null;
      const other = otherId ? accMap[otherId] : null;
      const payee = payeeMap[tx.payee_id];
      const view = {
        tx, ...info, isSplit,
        catTitle: isSplit ? '分拆' : (cat ? cat.title : ''),
        otherTitle: otherId ? (other ? other.title : `帳本#${otherId}`) : '',
        incoming: info.isTransfer && tx.from_account_id !== accountId,
        payeeTitle: payee ? payee.title : ''
      };
      if (query) {
        const amountText = (Math.abs(info.amount) / 100).toFixed(2);
        const hay = [tx.note, view.catTitle, view.otherTitle, view.payeeTitle, amountText, amountText.replace(/\.00$/, '')].join('\n').toLowerCase();
        if (!hay.includes(query)) continue;
      }
      rows.push(view);
    }

    const filtered = query || since !== null || kind !== 'all';
    const countEl = document.getElementById('filterCount');
    if (countEl) countEl.textContent = filtered ? `顯示 ${rows.length} / ${all.length} 筆` : `共 ${all.length} 筆`;

    if (rows.length === 0) {
      container.innerHTML = all.length === 0
        ? `<div class="empty-state">${Icons.svg('list', 32)}<strong>此帳本目前沒有交易紀錄</strong><span>點右上角「新增交易」建立第一筆，或切到「表格編輯」一次輸入多筆。</span></div>`
        : `<div class="empty-state">${Icons.svg('search', 32)}<strong>沒有符合條件的交易</strong><span>試試清除搜尋字詞或調整期間、類型。</span></div>`;
      return;
    }

    this._listState = { accountId, rows, catMap, allTxs: transactions || [], currency, shown: 0 };
    container.innerHTML = '';
    const table = document.createElement('table');
    table.className = 'tx-table';
    table.innerHTML = `
      <thead><tr>
        <th class="col-date">日期</th>
        <th class="col-note">備註</th>
        <th class="col-cat">分類 / 轉帳</th>
        <th class="col-payee">收款人</th>
        <th class="col-amt">金額</th>
        <th class="col-status">狀態</th>
      </tr></thead>`;
    const tbody = document.createElement('tbody');
    table.appendChild(tbody);
    container.appendChild(table);
    this._renderMore(tbody);
  },

  _renderMore(tbody) {
    const st = this._listState;
    const container = document.getElementById('transactionList');
    container.querySelector('.list-more')?.remove();
    const end = Math.min(st.rows.length, st.shown + this.PAGE_SIZE);
    // 月份小計以全部符合條件的列計算
    if (!st.monthSums) {
      st.monthSums = new Map();
      for (const v of st.rows) {
        const key = this._monthKey(v.tx);
        const m = st.monthSums.get(key) || { income: 0, expense: 0 };
        if (!v.isTransfer) { if (v.amount >= 0) m.income += v.amount; else m.expense += v.amount; }
        st.monthSums.set(key, m);
      }
    }
    const frag = document.createDocumentFragment();
    for (let i = st.shown; i < end; i++) {
      const v = st.rows[i];
      const key = this._monthKey(v.tx);
      if (key !== st.lastMonth) {
        st.lastMonth = key;
        const sum = st.monthSums.get(key);
        const tr = document.createElement('tr');
        tr.className = 'tx-month';
        const [y, mo] = key.split('-');
        const parts = [];
        if (sum.income) parts.push(`收入 <span class="positive">+${UITabs.formatMoney(sum.income, st.currency)}</span>`);
        if (sum.expense) parts.push(`支出 <span class="negative">−${UITabs.formatMoney(Math.abs(sum.expense), st.currency)}</span>`);
        tr.innerHTML = `<td colspan="6">${y} 年 ${Number(mo)} 月<span class="tx-month-sum">${parts.join('<span class="sum-sep">·</span>')}</span></td>`;
        frag.appendChild(tr);
      }
      frag.appendChild(this._txRow(v, st));
    }
    tbody.appendChild(frag);
    st.shown = end;
    if (end < st.rows.length) {
      const more = document.createElement('div');
      more.className = 'list-more';
      more.innerHTML = `<button class="btn btn-outline">顯示更多（還有 ${st.rows.length - end} 筆）</button>`;
      more.querySelector('button').addEventListener('click', () => this._renderMore(tbody));
      container.appendChild(more);
    }
  },

  _monthKey(tx) {
    const d = new Date(parseInt(tx.datetime || '0'));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  },

  _txRow(v, st) {
    const { tx } = v;
    const row = document.createElement('tr');
    row.className = 'tx-row' + (tx._id === this.selectedTxId ? ' is-selected' : '');
    row.dataset.txId = tx._id;
    row.tabIndex = 0;

    const d = new Date(parseInt(tx.datetime || '0'));
    const wd = '日一二三四五六'[d.getDay()];
    const dateStr = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} 週${wd}`;

    let catHtml = '';
    if (v.isSplit) catHtml = `<span class="tag tag-split">${Icons.svg('split', 12)}分拆（點開明細）</span>`;
    else if (v.isTransfer) catHtml = `<span class="tag tag-transfer" title="${this._esc(v.otherTitle)}">${Icons.svg(v.incoming ? 'arrowIn' : 'arrowOut', 12)}${this._esc(v.otherTitle)}</span>`;
    else if (v.catTitle) catHtml = `<span class="tag">${this._esc(v.catTitle)}</span>`;
    else if (tx.category_id && tx.category_id !== '0') catHtml = `<span class="tag tag-missing">#${this._esc(tx.category_id)}</span>`;

    const amt = UITabs.formatMoney(Math.abs(v.amount), st.currency);
    const status = tx.status || 'UR';
    row.innerHTML = `
      <td class="col-date">${dateStr}</td>
      <td class="col-note" title="${this._esc(tx.note || '')}">${this._esc(tx.note || '')}</td>
      <td class="col-cat">${catHtml}</td>
      <td class="col-payee">${this._esc(v.payeeTitle)}</td>
      <td class="col-amt"><span class="tx-amount ${v.kind}">${v.amount >= 0 ? '+' : '−'}${amt}</span></td>
      <td class="col-status" title="${status}">${this.STATUS_LABELS[status] || status}</td>`;

    const open = () => {
      if (v.isSplit) this._toggleSplitChildren(row.parentNode, tx._id, st.catMap, st.allTxs, row);
      else App.editTransaction(tx._id);
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); open(); } });
    return row;
  },

  /** 標示目前在右側面板中的交易 */
  markSelected(txId) {
    this.selectedTxId = txId;
    document.querySelectorAll('#transactionList .tx-row.is-selected').forEach(r => r.classList.remove('is-selected'));
    if (txId) document.querySelector(`#transactionList .tx-row[data-tx-id="${CSS.escape(txId)}"]`)?.classList.add('is-selected');
  },

  /** 展開 / 收合 分拆子交易 */
  _toggleSplitChildren(tbody, parentId, catMap, allTxs, parentRow) {
    const existing = tbody.querySelectorAll(`[data-parent="${CSS.escape(parentId)}"]`);
    if (existing.length > 0) { existing.forEach(r => r.remove()); return; }

    const children = allTxs.filter(tx => tx.parent_id === parentId);
    if (children.length === 0) {
      const emptyRow = document.createElement('tr');
      emptyRow.dataset.parent = parentId;
      emptyRow.className = 'split-child-row';
      emptyRow.innerHTML = '<td colspan="6" class="split-empty">（此分拆交易沒有子項）</td>';
      parentRow.insertAdjacentElement('afterend', emptyRow);
      return;
    }
    let insertAfter = parentRow;
    for (const child of children) {
      const childRow = document.createElement('tr');
      childRow.dataset.parent = parentId;
      childRow.className = 'split-child-row';
      const cat = catMap[child.category_id];
      const catName = cat ? this._esc(cat.title) : (child.category_id ? `#${this._esc(child.category_id)}` : '');
      const amount = parseInt(child.from_amount || '0');
      childRow.innerHTML = `
        <td class="col-date split-indent">└</td>
        <td class="col-note">${this._esc(child.note || '')}</td>
        <td class="col-cat">${catName ? `<span class="tag">${catName}</span>` : ''}</td>
        <td class="col-payee"></td>
        <td class="col-amt"><span class="tx-amount ${amount >= 0 ? 'income' : 'expense'}">${amount >= 0 ? '+' : '−'}${UITabs.formatMoney(Math.abs(amount), this._listState && this._listState.currency)}</span></td>
        <td class="col-status"></td>`;
      insertAfter.insertAdjacentElement('afterend', childRow);
      insertAfter = childRow;
    }
  },

  // ── 交易 Modal ─────────────────────────────────────────────────────────────

  /**
   * 開啟「新增交易」Modal
   */
  openAddModal(accountId, accounts, categories, payees) {
    this.editingId = null;
    this.editingSourceAccountId = accountId;
    document.getElementById('transactionModalTitle').textContent = '新增交易';
    document.getElementById('btnDeleteTransaction').hidden = true;
    this.markSelected(null);
    document.getElementById('transactionForm').reset();

    // 預設時間 = 現在（本地時區）
    const now    = new Date();
    const offset = now.getTimezoneOffset() * 60000;
    document.getElementById('txDate').value = new Date(now - offset).toISOString().slice(0, 16);

    // 預設類型：支出
    document.querySelector('input[name="txType"][value="expense"]').checked = true;
    document.getElementById('transferGroup').hidden = true;

    // 預設狀態：UR
    document.getElementById('txStatus').value = 'UR';

    this._fillCategories(categories);
    this._fillPayees(payees);
    this._fillToAccounts(accounts, accountId);

    this._showModal('transactionModal');
  },

  /**
   * 開啟「編輯交易」Modal（預填現有資料）
   */
  openEditModal(tx, accounts, categories, payees) {
    this.editingId = tx._id;
    this.editingSourceAccountId = tx.from_account_id;
    document.getElementById('transactionModalTitle').textContent = '編輯交易';
    document.getElementById('btnDeleteTransaction').hidden = false;
    this.markSelected(tx._id);

    this._fillCategories(categories);
    this._fillPayees(payees);
    this._fillToAccounts(accounts, tx.from_account_id);

    // 判斷交易類型
    const fromAmount  = parseInt(tx.from_amount || '0');
    const isTransfer  = tx.to_account_id && tx.to_account_id !== '0' && tx.to_account_id !== 0;
    let txType;
    if (isTransfer)       txType = 'transfer';
    else if (fromAmount >= 0) txType = 'income';
    else                      txType = 'expense';

    document.querySelector(`input[name="txType"][value="${txType}"]`).checked = true;
    document.getElementById('transferGroup').hidden = txType !== 'transfer';

    // 日期（轉換為本地 datetime-local 格式）
    const dt     = parseInt(tx.datetime || '0');
    const offset = new Date(dt).getTimezoneOffset() * 60000;
    document.getElementById('txDate').value = new Date(dt - offset).toISOString().slice(0, 16);

    // 金額（絕對值，使用者看正數）
    document.getElementById('txAmount').value = (Math.abs(fromAmount) / 100).toFixed(2);

    // 其他欄位
    document.getElementById('txNote').value     = tx.note      || '';
    document.getElementById('txCategory').value = tx.category_id || '0';
    document.getElementById('txPayee').value    = tx.payee_id  || '0';
    document.getElementById('txStatus').value   = tx.status    || 'UR';

    if (isTransfer) {
      document.getElementById('txToAccount').value = tx.to_account_id;
    }

    this._showModal('transactionModal');
  },

  // ── 帳本 Modal ─────────────────────────────────────────────────────────────

  /**
   * 開啟帳本新增/編輯 Modal
   * @param {Object|null} account  - null 為新增模式
   * @param {Array}       currencies
   */
  openAccountModal(account, currencies) {
    this.editingAccountId = account ? account._id : null;
    document.getElementById('accountModalTitle').textContent = account ? '編輯帳本' : '新增帳本';
    document.getElementById('accountForm').reset();

    // 填幣別下拉
    const curSel = document.getElementById('acCurrency');
    curSel.innerHTML = '';
    if (!currencies || currencies.length === 0) {
      const opt = document.createElement('option');
      opt.value = '1'; opt.textContent = 'TWD（新台幣）';
      curSel.appendChild(opt);
    } else {
      for (const cur of currencies) {
        const opt = document.createElement('option');
        opt.value       = cur._id;
        opt.textContent = `${cur.name} — ${cur.title} (${cur.symbol || cur.name})`;
        if (cur.is_default === '1') opt.selected = true;
        curSel.appendChild(opt);
      }
    }

    // 若為編輯模式，填入現有資料
    if (account) {
      document.getElementById('acTitle').value     = account.title       || '';
      document.getElementById('acType').value      = account.type        || 'CASH';
      document.getElementById('acCurrency').value  = account.currency_id || '';
      document.getElementById('acSortOrder').value = account.sort_order  != null ? account.sort_order : '';
    }

    this._showModal('accountModal');
  },

  // ── 取得表單資料 ───────────────────────────────────────────────────────────

  /**
   * 從交易 Modal 取得欄位值，轉換為符合 backup 規格的資料
   *
   * 金額規則（backup-file-editing-guide.md §3.2–§3.3）：
   *   - 支出：from_amount 為負數，to_amount=0，to_account_id=0
   *   - 收入：from_amount 為正數，to_amount=0，to_account_id=0
   *   - 轉帳：from_amount 為負數，to_amount 為正數，to_account_id=目標帳本
   */
  getTransactionFormData(currentAccountId) {
    const txType    = document.querySelector('input[name="txType"]:checked').value;
    const dateVal   = document.getElementById('txDate').value;
    const amountVal = parseFloat(document.getElementById('txAmount').value || '0');
    const note      = document.getElementById('txNote').value.trim();
    const catId     = document.getElementById('txCategory').value || '0';
    const payeeId   = document.getElementById('txPayee').value    || '0';
    const status    = document.getElementById('txStatus').value   || 'UR';
    const toAccId   = document.getElementById('txToAccount').value || '0';

    // datetime → Unix 毫秒字串
    const datetime  = String(new Date(dateVal).getTime());

    // 金額換算（乘以 100，取整數）
    const amtCents  = Math.round(amountVal * 100);

    let fromAmount, toAmount, finalToAccId;
    if (txType === 'expense') {
      fromAmount   = String(-amtCents);
      toAmount     = '0';
      finalToAccId = '0';
    } else if (txType === 'income') {
      fromAmount   = String(amtCents);
      toAmount     = '0';
      finalToAccId = '0';
    } else { // transfer
      fromAmount   = String(-amtCents); // 來源扣款（負）
      toAmount     = String(amtCents);  // 目標入帳（正）
      finalToAccId = toAccId;
    }

    const data = {
      from_account_id: currentAccountId,
      to_account_id:   finalToAccId,
      category_id:     catId,
      from_amount:     fromAmount,
      to_amount:       toAmount,
      datetime,
      is_template:     '0',
      status,
      parent_id:       '0'
    };

    // 可選欄位：有值才加入（空值不寫入 backup）
    if (note)         data.note     = note;
    if (payeeId !== '0') data.payee_id = payeeId;

    return data;
  },

  /** 從帳本 Modal 取得欄位值 */
  getAccountFormData() {
    const sortOrderRaw = document.getElementById('acSortOrder').value.trim();
    const data = {
      title:       document.getElementById('acTitle').value.trim(),
      type:        document.getElementById('acType').value,
      currency_id: document.getElementById('acCurrency').value
    };
    if (sortOrderRaw !== '') data.sort_order = sortOrderRaw;
    return data;
  },

  // ── Modal 控制 ─────────────────────────────────────────────────────────────

  _showModal(id) {
    const modal = document.getElementById(id);
    if (modal) {
      modal.hidden = false;
      requestAnimationFrame(() => modal.classList.add('active'));
    }
  },

  closeModal(id) {
    const modal = document.getElementById(id);
    if (id === 'transactionModal') this.markSelected(null);
    if (modal) {
      modal.classList.remove('active');
      // 等動畫結束再隱藏
      setTimeout(() => { if (!modal.classList.contains('active')) modal.hidden = true; }, 200);
    }
  },

  // ── 下拉填充 ──────────────────────────────────────────────────────────────

  _fillCategories(categories) {
    const sel = document.getElementById('txCategory');
    sel.innerHTML = '<option value="0">（無分類）</option>';
    if (!categories) return;
    for (const cat of buildCategoryTree(categories)) {
      const opt = document.createElement('option');
      opt.value       = cat._id;
      opt.textContent = cat.displayTitle;
      sel.appendChild(opt);
    }
  },

  _fillPayees(payees) {
    const sel = document.getElementById('txPayee');
    sel.innerHTML = '<option value="0">（無）</option>';
    if (!payees) return;
    for (const p of payees) {
      if (parseInt(p._id || '0') <= 0) continue;
      const opt = document.createElement('option');
      opt.value       = p._id;
      opt.textContent = p.title || `#${p._id}`;
      sel.appendChild(opt);
    }
  },

  _fillToAccounts(accounts, excludeId) {
    const sel = document.getElementById('txToAccount');
    sel.innerHTML = '';
    if (!accounts) return;
    for (const acc of accounts) {
      if (acc._id === excludeId) continue;
      if (acc.is_active === '0') continue;
      const opt = document.createElement('option');
      opt.value       = acc._id;
      opt.textContent = acc.title;
      sel.appendChild(opt);
    }
  },

  // ── 工具 ──────────────────────────────────────────────────────────────────

  _esc(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }
};
