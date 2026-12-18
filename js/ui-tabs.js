/**
 * UITabs - 左側帳本清單 + 帳本標頭
 *
 * 依據：
 *  - financisto-webapp-prompt.md §F4
 *  - backup-file-editing-guide.md §2.2（account 表結構）
 *
 * 帳本依類型分組（可收合），支援搜尋與隱藏餘額 0 的帳本。
 */

console.log('📄 ui-tabs.js 已加載');

const UITabs = {
  TYPE_LABELS: {
    CASH: '現金', BANK: '銀行', DEBIT_CARD: '簽帳卡', CREDIT_CARD: '信用卡',
    ELECTRONIC: '電子支付', ASSET: '資產', LIABILITY: '負債', OTHER: '其他'
  },
  TYPE_ORDER: ['CASH', 'BANK', 'DEBIT_CARD', 'CREDIT_CARD', 'ELECTRONIC', 'ASSET', 'LIABILITY', 'OTHER'],

  /** 依帳本 type 取得分組 key（未知類型歸入 OTHER） */
  groupKey(account) {
    const type = String(account.type || 'OTHER').toUpperCase();
    return this.TYPE_LABELS[type] ? type : 'OTHER';
  },

  /**
   * 渲染帳本清單
   * @param {Array}   accounts
   * @param {string}  currentAccountId
   * @param {Array}   transactions
   * @param {Array}   currencies
   * @param {string}  sortDir       - 'asc' | 'desc'（依 sort_order）
   * @param {boolean} showSortNum
   * @param {Object}  view          - { query, hideZero, collapsed:Set }
   */
  /** 帳本旗標（依 Financisto：欄位缺少時視為資料庫預設值 1） */
  isActive(account) { return String(account.is_active) !== '0'; },
  isIncludeIntoTotals(account) { return String(account.is_include_into_totals) !== '0'; },
  isIncludeIntoReports(account) { return String(account.is_include_into_reports) !== '0'; },

  /**
   * 總帳：比照 Financisto（DatabaseAdapter.getAccountsTotalWithFilter + TotalCalculationTask）
   *  - 只計入「啟用中」且勾選「Include into totals」的帳本（Account.shouldIncludeIntoTotals）
   *  - 先依幣別加總，再以各幣別「最新匯率」換算成預設幣別
   */
  computeTotals(accounts, balances, currencies, rateRows) {
    const curMap = new Map((currencies || []).map(c => [c._id, c]));
    const home = (currencies || []).find(c => c.is_default === '1') || (currencies || [])[0] || null;
    const byCur = new Map();
    let included = 0, excluded = 0;
    for (const a of accounts || []) {
      if (!this.isActive(a)) continue;
      if (!this.isIncludeIntoTotals(a)) { excluded++; continue; }
      included++;
      byCur.set(a.currency_id, (byCur.get(a.currency_id) || 0) + (balances.get(a._id) || 0));
    }
    // 最新匯率（直接或反向）
    const latest = (from, to) => {
      let best = null, inv = null;
      for (const r of rateRows || []) {
        const d = parseInt(r.rate_date || '0', 10);
        if (r.from_currency_id === from && r.to_currency_id === to && (!best || d > best.d)) best = { d, rate: parseFloat(r.rate) };
        if (r.from_currency_id === to && r.to_currency_id === from && (!inv || d > inv.d)) inv = { d, rate: parseFloat(r.rate) };
      }
      if (best) return best.rate;
      if (inv && inv.rate) return 1 / inv.rate;
      return null;
    };
    let total = 0;
    const missing = [];
    const parts = [];
    for (const [curId, amount] of byCur) {
      const cur = curMap.get(curId);
      parts.push({ cur, amount });
      if (!home || curId === home._id) { total += amount; continue; }
      const rate = latest(curId, home._id);
      if (rate === null) missing.push(cur ? cur.name : curId);
      else total += Math.round(amount * rate);
    }
    parts.sort((a, b) => (a.cur === home ? -1 : b.cur === home ? 1 : 0));
    return { home, total, parts, missing, included, excluded };
  },

  renderTotals(accounts, balances, currencies) {
    const el = document.getElementById('ledgerTotal');
    if (!el) return;
    const data = AppState.backupData;
    const t = this.computeTotals(accounts, balances, currencies, data ? data.tables.currency_exchange_rate : []);
    const sym = this._esc(this._symbol(t.home));
    const breakdown = t.parts.length > 1 || t.missing.length
      ? `<div class="ledger-total-parts">${t.parts.map(p =>
          `<span><span class="ledger-total-cur">${this._esc(p.cur ? p.cur.name : '')}</span><span class="${p.amount < 0 ? 'negative' : ''}">${this.formatMoney(p.amount, p.cur)}</span></span>`).join('')}</div>`
      : '';
    el.innerHTML = `
      <div class="ledger-total-head">
        <span class="ledger-total-label">總計</span>
        <span class="ledger-total-value ${t.total < 0 ? 'negative' : ''}">${sym} ${this.formatMoney(t.total, t.home)}</span>
      </div>
      ${breakdown}
      <div class="ledger-total-note">${t.included} 個帳本計入${t.excluded ? `・${t.excluded} 個未勾選「計入總額」` : ''}${t.missing.length ? `・<span class="negative">${this._esc(t.missing.join('、'))} 缺匯率未計入</span>` : ''}</div>`;
    el.title = '只計入啟用中、且勾選「Include into totals（計入總額）」的帳本；外幣以最新匯率換算為預設幣別';
  },

  render(accounts, currentAccountId, transactions, currencies, sortDir = 'asc', showSortNum = false, view = {}) {
    const nav = document.getElementById('tabBar');
    nav.innerHTML = '';
    this.renderTotals(accounts, this._balances(transactions || []), currencies);

    const active = (accounts || []).filter(a => a.is_active !== '0');
    if (active.length === 0) {
      nav.innerHTML = '<span class="tab-empty">尚無帳本，請點下方「新增帳本」</span>';
      return;
    }

    const balances = this._balances(transactions || []);
    const curMap = new Map((currencies || []).map(c => [c._id, c]));
    const query = String(view.query || '').trim().toLowerCase();
    const collapsed = view.collapsed || new Set();

    const sorted = [...active].sort((a, b) => {
      const d = parseInt(a.sort_order || '0') - parseInt(b.sort_order || '0');
      return sortDir === 'asc' ? d : -d;
    });

    const groups = new Map();
    for (const account of sorted) {
      const balance = balances.get(account._id) || 0;
      if (query && !String(account.title || '').toLowerCase().includes(query)) continue;
      if (view.hideZero && balance === 0 && account._id !== currentAccountId) continue;
      const key = this.groupKey(account);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ account, balance });
    }

    if (groups.size === 0) {
      nav.innerHTML = `<span class="tab-empty">找不到符合「${this._esc(view.query || '')}」的帳本</span>`;
      return;
    }

    for (const key of this.TYPE_ORDER) {
      const items = groups.get(key);
      if (!items) continue;
      const group = document.createElement('div');
      // 搜尋時一律展開
      group.className = 'acc-group' + (collapsed.has(key) && !query ? ' is-collapsed' : '');

      // 小計：只在同一幣別時顯示
      const curIds = new Set(items.map(i => i.account.currency_id));
      let totalHtml = '';
      if (curIds.size === 1) {
        const cur = curMap.get([...curIds][0]);
        const total = items.reduce((s, i) => s + i.balance, 0);
        totalHtml = `<span class="acc-group-total ${total < 0 ? 'negative' : ''}">${this._esc(this._symbol(cur))} ${this.formatMoney(total, cur)}</span>`;
      }
      const head = document.createElement('button');
      head.className = 'acc-group-head';
      head.setAttribute('aria-expanded', String(!group.classList.contains('is-collapsed')));
      head.innerHTML = `${Icons.svg('chevron', 14)}<span class="acc-group-name">${this.TYPE_LABELS[key]}・${items.length}</span>${totalHtml}`;
      head.addEventListener('click', () => App.toggleGroup(key));
      group.appendChild(head);

      const list = document.createElement('div');
      list.className = 'acc-group-items';
      for (const { account, balance } of items) {
        list.appendChild(this._accountItem(account, balance, curMap.get(account.currency_id), account._id === currentAccountId, showSortNum));
      }
      group.appendChild(list);
      nav.appendChild(group);
    }

    nav.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest' });
  },

  _accountItem(account, balance, currency, isActive, showSortNum) {
    const tab = document.createElement('div');
    tab.className = 'tab' + (isActive ? ' active' : '');
    tab.dataset.accountId = account._id;
    tab.setAttribute('role', 'button');
    tab.tabIndex = 0;
    tab.title = `${account.title}（右鍵或 ⋯ 可編輯 / 刪除）`;
    if (isActive) tab.setAttribute('aria-current', 'true');
    tab.innerHTML = `
      ${showSortNum ? `<span class="tab-sort-num">${this._esc(account.sort_order || '0')}</span>` : ''}
      <span class="tab-title">${this._esc(account.title)}</span>
      ${this.isIncludeIntoTotals(account) ? '' : '<span class="tab-flag" title="未勾選「Include into totals」，不計入總計">不計</span>'}
      <span class="tab-balance ${balance < 0 ? 'negative' : ''}">${this.formatMoney(balance, currency)}</span>
      <button class="btn-icon tab-more" aria-label="${this._esc(account.title)} 的更多動作">${Icons.svg('more', 16)}</button>`;

    tab.addEventListener('click', e => {
      if (e.target.closest('.tab-more')) return;
      App.switchAccount(account._id);
    });
    tab.addEventListener('keydown', e => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === tab) { e.preventDefault(); App.switchAccount(account._id); }
    });
    tab.querySelector('.tab-more').addEventListener('click', e => {
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      this._showContextMenu(r.left, r.bottom + 4, account);
    });
    tab.addEventListener('contextmenu', e => {
      e.preventDefault();
      this._showContextMenu(e.clientX, e.clientY, account);
    });
    return tab;
  },

  /** 一次算出所有帳本餘額（與 calculateAccountBalance 規則一致） */
  _balances(transactions) {
    const map = new Map();
    for (const tx of transactions) {
      const tmpl = tx.is_template;
      if (tmpl !== undefined && tmpl !== null && tmpl !== '0' && tmpl !== 0) continue;
      const pid = tx.parent_id;
      if (pid !== undefined && pid !== null && pid !== '' && pid !== '0' && pid !== 0) continue;
      map.set(tx.from_account_id, (map.get(tx.from_account_id) || 0) + parseInt(tx.from_amount || '0'));
      const to = tx.to_account_id;
      if (to !== tx.from_account_id) map.set(to, (map.get(to) || 0) + parseInt(tx.to_amount || '0'));
    }
    return map;
  },

  /**
   * 渲染帳本標頭（名稱、類型、餘額、本月收支）
   */
  renderAccountHeader(account, balance, currency, monthStats) {
    const titleEl = document.getElementById('accountTitle');
    const metaEl = document.getElementById('accountMeta');
    const balanceEl = document.getElementById('accountBalance');
    const incEl = document.getElementById('statIncome');
    const expEl = document.getElementById('statExpense');

    if (!account) {
      titleEl.textContent = '請選擇帳本';
      metaEl.textContent = '';
      balanceEl.textContent = '—';
      incEl.textContent = '—';
      expEl.textContent = '—';
      return;
    }
    const symbol = this._symbol(currency);
    titleEl.textContent = account.title;
    metaEl.textContent = `${this.TYPE_LABELS[this.groupKey(account)]}${currency ? ' · ' + (currency.name || '') : ''}`;
    balanceEl.textContent = `${symbol} ${this.formatMoney(balance, currency)}`.trim();
    balanceEl.className = 'stat-value stat-lg' + (balance < 0 ? ' negative' : '');
    const stats = monthStats || { income: 0, expense: 0 };
    incEl.textContent = (stats.income ? '+' : '') + this.formatMoney(stats.income, currency);
    expEl.textContent = (stats.expense ? '−' : '') + this.formatMoney(Math.abs(stats.expense), currency);
  },

  /** 金額（分）→ 千分位字串，依幣別小數位數 */
  formatMoney(cents, currency) {
    const decimals = currency && currency.decimals != null ? parseInt(currency.decimals) : 2;
    const value = Number(cents) / 100;
    const text = Math.abs(value).toLocaleString('zh-TW', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    return (value < 0 ? '−' : '') + text;
  },

  _symbol(currency) {
    return currency ? (currency.symbol || currency.name || '') : '';
  },

  // ── 帳本選單（右鍵 / ⋯） ──────────────────────────────────────────────────

  _showContextMenu(x, y, account) {
    document.getElementById('tabContextMenu')?.remove();
    const menu = document.createElement('div');
    menu.id = 'tabContextMenu';
    menu.className = 'menu context-menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `
      <button class="menu-item" role="menuitem" data-action="edit">${Icons.svg('edit')}編輯帳本</button>
      <button class="menu-item danger" role="menuitem" data-action="delete">${Icons.svg('trash')}刪除帳本</button>`;
    document.body.appendChild(menu);
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.min(x, window.innerWidth - w - 8) + 'px';
    menu.style.top = Math.min(y, window.innerHeight - h - 8) + 'px';
    menu.querySelector('[data-action="edit"]').addEventListener('click', () => { close(); App.openEditAccountModal(account._id); });
    menu.querySelector('[data-action="delete"]').addEventListener('click', () => { close(); App.deleteAccount(account._id); });
    menu.querySelector('.menu-item').focus();
    const close = () => {
      menu.remove();
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', onKey);
    };
    const outside = e => { if (!menu.contains(e.target)) close(); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    setTimeout(() => {
      document.addEventListener('mousedown', outside);
      document.addEventListener('keydown', onKey);
    }, 0);
  },

  _esc(str) {
    if (str == null) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
};
