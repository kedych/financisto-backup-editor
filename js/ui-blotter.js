/**
 * UIBlotter - 「交易」分頁：所有帳本的交易總表（比照 Financisto 的 Blotter 分頁）
 *
 * 對照原 App（tiberiusteng/financisto1-holo）：
 *  - 資料來源 v_blotter：is_template = 0 且 parent_id = 0（分拆只顯示母項）
 *  - 排序：datetime desc, _id desc（BlotterFilter.SORT_NEWER_TO_OLDER + _BY_ID）
 *  - 每列（BlotterListAdapter）：
 *      上排：帳本名稱；轉帳顯示「轉帳」
 *      中排：分類 → 收款人 → 備註（generateTransactionTitle）；轉帳為「轉出帳本 » 轉入帳本」＋備註；分拆為「[收款人...]」
 *      日期：含星期；未來日期另外標色
 *      右側：金額（轉帳不同幣別時「轉出 » 轉入」），下方為交易後的帳本餘額（轉帳兩邊都列）
 *      左側色條：交易狀態（RS 紅、PN 橘、UR 灰、CL 淺綠、RC 深綠）
 */

console.log('📄 ui-blotter.js 已加載');

const UIBlotter = {
  PAGE_SIZE: 300,
  STATUS: {
    RS: { label: '已還原', color: '#df0024' },
    PN: { label: '待處理', color: '#eda00d' },
    UR: { label: '未核對', color: '#737373' },
    CL: { label: '已清算', color: '#79c471' },
    RC: { label: '已核對', color: '#006a25' }
  },
  filters: { query: '', period: 'all', kind: 'all', account: 'all' },
  _state: null,

  _esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },
  _int(v) { const n = parseInt(v, 10); return isNaN(n) ? 0 : n; },
  _isSet(v) { return v !== undefined && v !== null && v !== '' && v !== '0' && v !== 0; },

  /** 每筆交易之後的帳本餘額（依 datetime、_id 由舊到新累計；同 running_balance） */
  _runningBalances(txs) {
    const list = txs.filter(t => !this._isSet(t.is_template) && !this._isSet(t.parent_id))
      .sort((a, b) => this._int(a.datetime) - this._int(b.datetime) || this._int(a._id) - this._int(b._id));
    const bal = new Map();
    const after = new Map(); // txId → { from, to }
    for (const t of list) {
      const f = (bal.get(t.from_account_id) || 0) + this._int(t.from_amount);
      bal.set(t.from_account_id, f);
      let to = null;
      if (this._isSet(t.to_account_id)) {
        to = (bal.get(t.to_account_id) || 0) + this._int(t.to_amount);
        bal.set(t.to_account_id, to);
      }
      after.set(t._id, { from: f, to });
    }
    return after;
  },

  render() {
    const root = document.getElementById('blotterView');
    const data = AppState.backupData;
    if (!root || !data) return;
    const t = data.tables;
    if (!root.dataset.built) {
      root.innerHTML = `
        <div class="blotter-head">
          <div>
            <h2>交易</h2>
            <p class="report-desc">所有帳本的交易，依日期由新到舊。點一筆可開啟編輯。</p>
          </div>
          <div class="blotter-total" id="blotterTotal"></div>
        </div>
        <div class="toolbar">
          <div class="filter-group">
            <label class="search-box search-box-grow">
              <span data-icon="search" aria-hidden="true"></span>
              <input id="blSearch" type="search" placeholder="搜尋帳本、分類、收款人、備註、金額…" aria-label="搜尋交易" autocomplete="off">
            </label>
            <select id="blAccount" class="select-pill" aria-label="帳本"></select>
            <select id="blPeriod" class="select-pill" aria-label="期間">
              <option value="all">期間：全部</option>
              <option value="month">本月</option>
              <option value="3m">近 3 個月</option>
              <option value="12m">近 12 個月</option>
              <option value="year">今年</option>
            </select>
            <select id="blKind" class="select-pill" aria-label="類型">
              <option value="all">類型：全部</option>
              <option value="expense">支出</option>
              <option value="income">收入</option>
              <option value="transfer">轉帳</option>
              <option value="split">分拆</option>
            </select>
            <span id="blCount" class="filter-count"></span>
          </div>
        </div>
        <div id="blotterList" class="transaction-list blotter-list"></div>`;
      root.dataset.built = '1';
      Icons.hydrate && Icons.hydrate(root);
      const f = this.filters;
      let timer = null;
      root.querySelector('#blSearch').addEventListener('input', e => {
        clearTimeout(timer);
        timer = setTimeout(() => { f.query = e.target.value; this._renderList(); }, 150);
      });
      root.querySelector('#blSearch').addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.target.value = ''; f.query = ''; this._renderList(); }
      });
      root.querySelector('#blAccount').addEventListener('change', e => { f.account = e.target.value; this._renderList(); });
      root.querySelector('#blPeriod').addEventListener('change', e => { f.period = e.target.value; this._renderList(); });
      root.querySelector('#blKind').addEventListener('change', e => { f.kind = e.target.value; this._renderList(); });
    }

    // 帳本選單（啟用中在前）
    const accSel = root.querySelector('#blAccount');
    const accounts = [...(t.account || [])].sort((a, b) =>
      (UITabs.isActive(b) ? 1 : 0) - (UITabs.isActive(a) ? 1 : 0) || this._int(a.sort_order) - this._int(b.sort_order));
    accSel.innerHTML = `<option value="all">帳本：全部</option>` +
      accounts.map(a => `<option value="${this._esc(a._id)}">${this._esc(a.title)}${UITabs.isActive(a) ? '' : '（已停用）'}</option>`).join('');
    if (![...accSel.options].some(o => o.value === this.filters.account)) this.filters.account = 'all';
    accSel.value = this.filters.account;
    root.querySelector('#blPeriod').value = this.filters.period;
    root.querySelector('#blKind').value = this.filters.kind;
    root.querySelector('#blSearch').value = this.filters.query;

    // 總計（同左側總帳，比照原 App 底部的總額）
    const balances = UITabs._balances(t.transactions || []);
    const tot = UITabs.computeTotals(t.account, balances, t.currency, t.currency_exchange_rate);
    document.getElementById('blotterTotal').innerHTML = `
      <span class="stat-label">總計</span>
      <span class="stat-value stat-lg ${tot.total < 0 ? 'negative' : ''}">${this._esc(UITabs._symbol(tot.home))} ${UITabs.formatMoney(tot.total, tot.home)}</span>`;

    this._renderList();
  },

  _renderList() {
    const data = AppState.backupData;
    const t = data.tables;
    const f = this.filters;
    ['blAccount', 'blPeriod', 'blKind'].forEach(id => {
      const el = document.getElementById(id);
      el.classList.toggle('is-set', el.value !== 'all');
    });

    const accMap = new Map((t.account || []).map(a => [a._id, a]));
    const curMap = new Map((t.currency || []).map(c => [c._id, c]));
    const catMap = new Map((t.category || []).map(c => [c._id, c]));
    const payeeMap = new Map((t.payee || []).map(p => [p._id, p]));
    const all = (t.transactions || []).filter(x => !this._isSet(x.is_template) && !this._isSet(x.parent_id))
      .sort((a, b) => this._int(b.datetime) - this._int(a.datetime) || this._int(b._id) - this._int(a._id));
    const balances = this._runningBalances(t.transactions || []);

    // 分拆母項沒有收款人時，用第一個子項的收款人（同 v_blotter 的 split join）
    const splitPayee = new Map();
    for (const x of t.transactions || []) {
      if (this._isSet(x.parent_id) && !splitPayee.has(x.parent_id) && this._isSet(x.payee_id)) splitPayee.set(x.parent_id, x.payee_id);
    }

    const since = UITransaction._periodStart(f.period);
    const query = String(f.query || '').trim().toLowerCase();
    const rows = [];
    for (const tx of all) {
      const dt = this._int(tx.datetime);
      if (since !== null && dt < since) continue;
      if (f.account !== 'all' && tx.from_account_id !== f.account && tx.to_account_id !== f.account) continue;
      const isTransfer = this._isSet(tx.to_account_id);
      const isSplit = String(tx.category_id) === '-1';
      const amount = this._int(tx.from_amount);
      const kind = isTransfer ? 'transfer' : isSplit ? 'split' : amount >= 0 ? 'income' : 'expense';
      if (f.kind !== 'all') {
        if (f.kind === 'split' ? !isSplit : f.kind !== kind && !(isSplit && f.kind === (amount >= 0 ? 'income' : 'expense'))) continue;
      }
      const from = accMap.get(tx.from_account_id);
      const to = isTransfer ? accMap.get(tx.to_account_id) : null;
      const cat = catMap.get(String(tx.category_id));
      const payee = payeeMap.get(isSplit && !this._isSet(tx.payee_id) ? splitPayee.get(tx._id) : tx.payee_id);
      const v = {
        tx, dt, isTransfer, isSplit, amount, kind,
        fromTitle: from ? from.title : `帳本#${tx.from_account_id}`,
        toTitle: to ? to.title : (isTransfer ? `帳本#${tx.to_account_id}` : ''),
        fromCur: from ? curMap.get(from.currency_id) : null,
        toCur: to ? curMap.get(to.currency_id) : null,
        catTitle: cat && this._int(cat._id) > 0 ? cat.title : '',
        payeeTitle: payee ? payee.title : '',
        bal: balances.get(tx._id) || { from: 0, to: null }
      };
      if (query) {
        const amt = (Math.abs(amount) / 100).toFixed(2);
        const hay = [v.fromTitle, v.toTitle, v.catTitle, v.payeeTitle, tx.note, amt, amt.replace(/\.00$/, '')].join('\n').toLowerCase();
        if (!hay.includes(query)) continue;
      }
      rows.push(v);
    }

    const filtered = query || since !== null || f.kind !== 'all' || f.account !== 'all';
    document.getElementById('blCount').textContent = filtered ? `顯示 ${rows.length} / ${all.length} 筆` : `共 ${all.length} 筆`;

    const box = document.getElementById('blotterList');
    if (!rows.length) {
      box.innerHTML = `<div class="empty-state">${Icons.svg('search', 32)}<strong>沒有符合條件的交易</strong><span>試試清除搜尋字詞或調整帳本、期間、類型。</span></div>`;
      return;
    }
    box.innerHTML = `
      <table class="tx-table blotter-table">
        <thead><tr>
          <th class="col-date">日期</th>
          <th class="bl-col-acc">帳本</th>
          <th>內容</th>
          <th class="bl-col-amt">金額</th>
          <th class="bl-col-bal">交易後餘額</th>
        </tr></thead>
        <tbody></tbody>
      </table>`;
    this._state = { rows, shown: 0, lastMonth: null, now: Date.now() };
    this._renderMore();
  },

  _renderMore() {
    const st = this._state;
    const box = document.getElementById('blotterList');
    const tbody = box.querySelector('tbody');
    box.querySelector('.list-more')?.remove();
    const end = Math.min(st.rows.length, st.shown + this.PAGE_SIZE);
    const frag = document.createDocumentFragment();
    for (let i = st.shown; i < end; i++) {
      const v = st.rows[i];
      const d = new Date(v.dt);
      const key = `${d.getFullYear()}-${d.getMonth()}`;
      if (key !== st.lastMonth) {
        st.lastMonth = key;
        const tr = document.createElement('tr');
        tr.className = 'tx-month';
        tr.innerHTML = `<td colspan="5">${d.getFullYear()} 年 ${d.getMonth() + 1} 月</td>`;
        frag.appendChild(tr);
      }
      frag.appendChild(this._row(v, st));
    }
    tbody.appendChild(frag);
    st.shown = end;
    if (end < st.rows.length) {
      const more = document.createElement('div');
      more.className = 'list-more';
      more.innerHTML = `<button class="btn btn-outline">顯示更多（還有 ${st.rows.length - end} 筆）</button>`;
      more.querySelector('button').addEventListener('click', () => this._renderMore());
      box.appendChild(more);
    }
  },

  _money(cents, cur) { return UITabs.formatMoney(cents, cur); },

  _row(v, st) {
    const { tx } = v;
    const tr = document.createElement('tr');
    tr.className = 'tx-row bl-row';
    tr.dataset.txId = tx._id;
    tr.tabIndex = 0;
    const status = this.STATUS[tx.status] ? tx.status : 'UR';
    const d = new Date(v.dt);
    const wd = '日一二三四五六'[d.getDay()];
    const hh = String(d.getHours()).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0');
    const future = v.dt > st.now;
    const dateHtml = `<span class="${future ? 'bl-future' : ''}" title="${future ? '未來日期' : ''}">${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} 週${wd}</span><span class="bl-time">${hh}:${mm}</span>`;

    let accHtml, titleHtml, amtHtml, balHtml;
    const note = tx.note ? `<span class="bl-note">${this._esc(tx.note)}</span>` : '';
    if (v.isTransfer) {
      accHtml = `<span class="bl-transfer-label">轉帳</span>`;
      titleHtml = `<span class="bl-transfer">${this._esc(v.fromTitle)} » ${this._esc(v.toTitle)}</span>${note}`;
      const sameCur = v.fromCur === v.toCur;
      amtHtml = sameCur
        ? `<span class="tx-amount transfer">${this._money(Math.abs(v.amount), v.fromCur)}</span>`
        : `<span class="tx-amount transfer">${this._money(v.amount, v.fromCur)} » ${this._money(this._int(tx.to_amount), v.toCur)}</span>`;
      balHtml = `${this._balText(v.bal.from, v.fromCur)} » ${this._balText(v.bal.to, v.toCur)}`;
    } else {
      accHtml = `<span class="bl-acc">${this._esc(v.fromTitle)}</span>`;
      const parts = [];
      if (v.isSplit) parts.push(`<span class="bl-cat">[${v.payeeTitle ? `<span class="bl-payee">${this._esc(v.payeeTitle)}</span>` : ''}...]</span>`);
      else {
        if (v.catTitle) parts.push(`<span class="bl-cat">${this._esc(v.catTitle)}</span>`);
        if (v.payeeTitle) parts.push(`<span class="bl-payee">${this._esc(v.payeeTitle)}</span>`);
      }
      titleHtml = (v.isSplit ? `<span class="tag tag-split">${Icons.svg('split', 12)}分拆</span>` : '') + parts.join(' ') + note;
      amtHtml = `<span class="tx-amount ${v.amount > 0 ? 'income' : v.amount < 0 ? 'expense' : ''}">${v.amount > 0 ? '+' : v.amount < 0 ? '−' : ''}${this._money(Math.abs(v.amount), v.fromCur)}</span>`;
      balHtml = this._balText(v.bal.from, v.fromCur);
    }

    tr.innerHTML = `
      <td class="col-date bl-date" style="box-shadow: inset 4px 0 0 ${this.STATUS[status].color}" title="狀態：${this.STATUS[status].label}">${dateHtml}</td>
      <td class="bl-col-acc">${accHtml}</td>
      <td class="bl-title">${titleHtml}</td>
      <td class="bl-col-amt">${amtHtml}</td>
      <td class="bl-col-bal">${balHtml}</td>`;
    const open = () => App.openTransactionFromReport(tx._id);
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); open(); } });
    return tr;
  },

  _balText(cents, cur) {
    if (cents === null || cents === undefined) return '';
    return `<span class="${cents < 0 ? 'negative' : ''}">${this._money(cents, cur)}</span>`;
  }
};
