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

  /**
   * 渲染交易清單
   *
   * 顯示條件（§F4）：
   *   - is_template = 0（一般交易，非範本/排程）
   *   - parent_id   = 0 或空（非分拆子項）
   *   - from_account_id = accountId  OR  to_account_id = accountId
   *
   * 排序：依 datetime 降序（最新在上）
   */
  renderTransactionList(accountId, transactions, categories, accounts) {
    const container = document.getElementById('transactionList');

    // 過濾
    const txs = (transactions || []).filter(tx => {
      const tmpl = tx.is_template;
      if (tmpl !== undefined && tmpl !== null && tmpl !== '' && tmpl !== '0' && tmpl !== 0) return false;
      const pid = tx.parent_id;
      if (pid !== undefined && pid !== null && pid !== '' && pid !== '0' && pid !== 0) return false;
      return tx.from_account_id === accountId || tx.to_account_id === accountId;
    });

    // 降序
    txs.sort((a, b) => parseInt(b.datetime || '0') - parseInt(a.datetime || '0'));

    if (txs.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">📋</div>
          <p>此帳本目前沒有交易紀錄</p>
          <p class="empty-hint">點擊「＋ 新增交易」新增第一筆交易</p>
        </div>`;
      return;
    }

    // 建立查詢 Map
    const catMap = Object.fromEntries((categories || []).map(c => [c._id, c]));
    const accMap = Object.fromEntries((accounts  || []).map(a => [a._id, a]));

    container.innerHTML = '';
    const table = document.createElement('table');
    table.className = 'tx-table';
    table.innerHTML = `
      <thead>
        <tr>
          <th class="col-date">日期</th>
          <th class="col-note">備註 / 對象</th>
          <th class="col-cat">分類</th>
          <th class="col-amt text-right">金額</th>
          <th class="col-act">操作</th>
        </tr>
      </thead>`;
    const tbody = document.createElement('tbody');
    table.appendChild(tbody);
    container.appendChild(table);

    for (const tx of txs) {
      this._appendTxRow(tbody, tx, accountId, catMap, accMap, transactions || []);
    }
  },

  _appendTxRow(tbody, tx, accountId, catMap, accMap, allTxs) {
    const row = document.createElement('tr');
    row.className = 'tx-row';
    row.dataset.txId = tx._id;

    // ── 日期 ──
    const dt  = parseInt(tx.datetime || '0');
    const d   = new Date(dt);
    const dateStr = d.toLocaleDateString('zh-TW', { year: '2-digit', month: '2-digit', day: '2-digit' });

    // ── 備註 ──
    let noteHtml = this._esc(tx.note || '');

    // 轉帳標示
    const toAccId = tx.to_account_id;
    const isTransfer = toAccId && toAccId !== '0' && toAccId !== 0;
    if (isTransfer) {
      if (tx.from_account_id === accountId) {
        const toAcc = accMap[toAccId];
        noteHtml += `<span class="transfer-tag">→\u00a0${this._esc(toAcc ? toAcc.title : `帳本#${toAccId}`)}</span>`;
      } else {
        const fromAcc = accMap[tx.from_account_id];
        noteHtml += `<span class="transfer-tag">←\u00a0${this._esc(fromAcc ? fromAcc.title : `帳本#${tx.from_account_id}`)}</span>`;
      }
    }

    // ── 分類 ──
    const catId = tx.category_id;
    const isSplit = catId === '-1' || catId === -1;
    let catHtml = '';
    if (isSplit) {
      catHtml = '<span class="tag-split">分拆</span>';
    } else if (catId && catId !== '0' && catId !== 0) {
      const cat = catMap[catId];
      catHtml = cat ? this._esc(cat.title) : `<span class="tag-missing">#${catId}</span>`;
    }

    // ── 金額 ──
    // 若此帳本為 from_account_id → 取 from_amount；否則為轉入 → 取 to_amount
    let amount;
    if (tx.from_account_id === accountId) {
      amount = parseInt(tx.from_amount || '0');
    } else {
      amount = parseInt(tx.to_amount || '0');
    }
    const amtAbs    = Math.abs(amount) / 100;
    const amtClass  = amount >= 0 ? 'tx-amount income' : 'tx-amount expense';
    const amtPrefix = amount >= 0 ? '+' : '-';
    const amtStr    = amtAbs.toFixed(2);

    // ── 操作按鈕 ──
    const editBtn   = isSplit ? '' : `<button class="btn-act edit-btn" title="編輯">✏️</button>`;
    const expandBtn = isSplit ? `<button class="btn-act expand-btn" title="展開子交易">📂</button>` : '';

    row.innerHTML = `
      <td class="col-date">${dateStr}</td>
      <td class="col-note">${noteHtml}</td>
      <td class="col-cat">${catHtml}</td>
      <td class="col-amt text-right"><span class="${amtClass}">${amtPrefix}${amtStr}</span></td>
      <td class="col-act">
        ${editBtn}
        <button class="btn-act delete-btn" title="刪除">🗑️</button>
        ${expandBtn}
      </td>`;

    // 事件綁定
    if (!isSplit) {
      row.querySelector('.edit-btn').addEventListener('click', () => App.editTransaction(tx._id));
    }
    row.querySelector('.delete-btn').addEventListener('click', () => App.deleteTransaction(tx._id));
    if (isSplit) {
      row.querySelector('.expand-btn').addEventListener('click', () =>
        this._toggleSplitChildren(tbody, tx._id, catMap, allTxs, row)
      );
    }

    tbody.appendChild(row);
  },

  /** 展開 / 收合 分拆子交易 */
  _toggleSplitChildren(tbody, parentId, catMap, allTxs, parentRow) {
    const existing = tbody.querySelectorAll(`[data-parent="${parentId}"]`);
    if (existing.length > 0) {
      existing.forEach(r => r.remove());
      return;
    }

    const children = allTxs.filter(tx => tx.parent_id === parentId);
    let insertAfter = parentRow;

    if (children.length === 0) {
      const emptyRow = document.createElement('tr');
      emptyRow.dataset.parent = parentId;
      emptyRow.className = 'split-child-row';
      emptyRow.innerHTML = `<td colspan="5" class="split-empty">（此分拆交易沒有子項）</td>`;
      parentRow.insertAdjacentElement('afterend', emptyRow);
      return;
    }

    for (const child of children) {
      const childRow = document.createElement('tr');
      childRow.dataset.parent = parentId;
      childRow.className = 'split-child-row';

      const cat      = catMap[child.category_id];
      const catName  = cat ? this._esc(cat.title) : (child.category_id ? `#${child.category_id}` : '');
      const amount   = parseInt(child.from_amount || '0');
      const amtAbs   = Math.abs(amount) / 100;
      const amtClass = amount >= 0 ? 'tx-amount income' : 'tx-amount expense';
      const amtPfx   = amount >= 0 ? '+' : '-';

      childRow.innerHTML = `
        <td class="col-date split-indent">└</td>
        <td class="col-note">${this._esc(child.note || '')}</td>
        <td class="col-cat">${catName}</td>
        <td class="col-amt text-right"><span class="${amtClass}">${amtPfx}${amtAbs.toFixed(2)}</span></td>
        <td class="col-act"></td>`;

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
    if (modal) {
      modal.classList.remove('active');
      // 等動畫結束再隱藏
      setTimeout(() => { modal.hidden = true; }, 200);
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
