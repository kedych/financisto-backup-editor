/**
 * UIReports - 統計報表（比照 Financisto 原 App 的報表清單）
 *
 * 計算規則對照原 App（tiberiusteng/financisto1-holo）：
 *  - 資料來源同 v_blotter_for_account_with_splits：排除範本；分拆交易以子項計算（母項 category_id = -1 不計）。
 *  - 轉帳在單項報表中會從轉出、轉入兩側各算一次（原 App 行為）；這裡預設「不含轉帳」，可在工具列勾選加入。
 *  - 金額換算為預設幣別：同幣別直接用；否則用 currency_exchange_rate 中日期不晚於交易的最近匯率（可反向換算）。
 *  - 依分類：只列頂層分類並彙總其子分類（nested set left/right），可展開到子分類。
 *  - 期間趨勢（2D）：每月加總，預設最近 6 個月；不含轉帳；統計 最大 / 最小 / 合計 / 平均。
 *  - 帳本餘額 / 總餘額：取每月月底的累計餘額（原 App 的 LAST 聚合）。
 *  - 帳本「Include into reports」未勾選者不計入報表（同 v_report_* 的條件）：
 *      from_account_is_include_into_reports = 1
 *      and (is_transfer != -1 or ifnull(to_account_is_include_into_reports, 1) = 1)
 *    也就是：每一列以「該列所屬帳本」判斷；轉帳的轉入列另外要求轉出帳本也計入報表。
 *    帳本 / 期間、帳本餘額 / 期間的帳本清單同樣排除未計入報表的帳本；總餘額只加總計入報表的帳本。
 */

console.log('📄 ui-reports.js 已加載');

const UIReports = {
  TYPES: [
    { group: '單項統計', items: [
      { id: 'period',   label: '依期間',   desc: '今天、本週、本月、今年等固定期間的收入與支出' },
      { id: 'category', label: '依分類',   desc: '各頂層分類（含子分類）的收支，可展開到子分類' },
      { id: 'payee',    label: '依收款人', desc: '各收款人的收支' },
      { id: 'project',  label: '依專案',   desc: '各專案的收支' },
      { id: 'location', label: '依地點',   desc: '各地點的收支' },
      { id: 'tag',      label: '依標籤',   desc: '各標籤的收支' }
    ]},
    { group: '期間趨勢', items: [
      { id: 'catTrend',     label: '分類 / 期間',   desc: '單一分類（含子分類）每月的金額' },
      { id: 'payeeTrend',   label: '收款人 / 期間', desc: '單一收款人每月的金額' },
      { id: 'accountTrend', label: '帳本 / 期間',   desc: '單一帳本每月的收支淨額' },
      { id: 'projectTrend', label: '專案 / 期間',   desc: '單一專案每月的金額' },
      { id: 'locationTrend', label: '地點 / 期間',  desc: '單一地點每月的金額' }
    ]},
    { group: '餘額', items: [
      { id: 'accountBalance', label: '帳本餘額 / 期間', desc: '單一帳本每月月底的餘額' },
      { id: 'totalBalance',   label: '總餘額 / 期間',   desc: '所有計入報表的帳本換算為預設幣別後，每月月底的總餘額（用最新匯率）' }
    ]}
  ],

  state: {
    type: 'period',
    range: 'all', from: '', to: '',
    mode: 'both',            // both | income | expense | net
    transfers: false,
    drillCat: null,          // 依分類：目前展開的分類 _id
    months: 6, endMonth: '', // 趨勢：期間長度與結束月份（YYYY-MM，空 = 本月）
    itemIds: {},             // 趨勢：各報表目前選的項目
    detail: null             // { title, rows }
  },

  _ctx: null,

  // ── 共用 ────────────────────────────────────────────────────────────────

  _esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },
  _int(v) { const n = parseInt(v, 10); return isNaN(n) ? 0 : n; },
  _isSet(v) { return v !== undefined && v !== null && v !== '' && v !== '0' && v !== 0; },

  /** 建立計算用的資料（每次繪製重算；一萬多筆約數毫秒） */
  _prepare() {
    const data = AppState.backupData;
    const t = data.tables;
    const accounts = t.account || [];
    const currencies = t.currency || [];
    const accMap = new Map(accounts.map(a => [a._id, a]));
    const curMap = new Map(currencies.map(c => [c._id, c]));
    const home = currencies.find(c => c.is_default === '1') || currencies[0] || null;
    const homeId = home ? home._id : null;

    // 匯率：pair → [{date, rate}]（日期升冪）
    const rates = new Map();
    for (const r of t.currency_exchange_rate || []) {
      const key = `${r.from_currency_id}>${r.to_currency_id}`;
      if (!rates.has(key)) rates.set(key, []);
      rates.get(key).push({ date: this._int(r.rate_date), rate: parseFloat(r.rate) });
    }
    for (const list of rates.values()) list.sort((a, b) => a.date - b.date);

    // 分類 nested set → parent
    const cats = (t.category || []).filter(c => this._int(c._id) > 0).map(c => ({
      id: c._id, title: c.title || `#${c._id}`, left: this._int(c.left), right: this._int(c.right)
    }));
    const catMap = new Map(cats.map(c => [c.id, c]));
    for (const c of cats) {
      let parent = null;
      for (const a of cats) {
        if (a.left < c.left && a.right > c.right && (!parent || a.left > parent.left)) parent = a;
      }
      c.parentId = parent ? parent.id : null;
    }
    const children = new Map();
    for (const c of cats) {
      const k = c.parentId || 'root';
      if (!children.has(k)) children.set(k, []);
      children.get(k).push(c);
    }

    const payeeMap = new Map((t.payee || []).map(p => [p._id, p]));
    const projectMap = new Map((t.project || []).map(p => [p._id, p]));
    const locationMap = new Map((t.locations || t.location || []).map(l => [l._id, l]));

    // 報表列（同 v_blotter_for_account_with_splits）
    const inReports = id => { const a = accMap.get(id); return !a || UITabs.isIncludeIntoReports(a); };
    const rows = [];
    let missingRate = 0;
    const ctx = { accMap, curMap, home, homeId, rates, catMap, children, payeeMap, projectMap, locationMap, rows };
    for (const tx of t.transactions || []) {
      if (this._isSet(tx.is_template)) continue;
      if (String(tx.category_id) === '-1') continue; // 分拆母項：以子項計算
      const dt = this._int(tx.datetime);
      const isTransfer = this._isSet(tx.to_account_id);
      const sides = [{ accountId: tx.from_account_id, amount: this._int(tx.from_amount), isTransfer: isTransfer ? 1 : 0 }];
      if (isTransfer) sides.push({ accountId: tx.to_account_id, amount: this._int(tx.to_amount), isTransfer: -1 });
      for (const s of sides) {
        if (!inReports(s.accountId)) continue;
        if (s.isTransfer === -1 && !inReports(tx.from_account_id)) continue;
        const acc = accMap.get(s.accountId);
        const cur = acc ? acc.currency_id : homeId;
        const home$ = this._convert(ctx, s.amount, cur, homeId, dt);
        if (home$ === null) missingRate++;
        rows.push({ tx, dt, accountId: s.accountId, amount: s.amount, cur, home: home$ === null ? 0 : home$, isTransfer: s.isTransfer,
          catId: String(tx.category_id || '0'), payeeId: String(tx.payee_id || '0'),
          projectId: String(tx.project_id || '0'), locationId: String(tx.location_id || '0') });
      }
    }
    ctx.missingRate = missingRate;
    ctx.inReports = inReports;
    ctx.excludedAccounts = accounts.filter(a => !UITabs.isIncludeIntoReports(a)).length;
    this._ctx = ctx;
    return ctx;
  },

  /** 換算金額（分）；找不到匯率回傳 null */
  _rate(ctx, from, to, dt) {
    const pick = (list) => {
      if (!list || !list.length) return null;
      let best = null;
      for (const r of list) { if (r.date <= dt) best = r; else break; }
      return (best || list[0]).rate; // 交易早於所有匯率時，沿用最早的匯率
    };
    const direct = pick(ctx.rates.get(`${from}>${to}`));
    if (direct) return direct;
    const inv = pick(ctx.rates.get(`${to}>${from}`));
    if (inv) return 1 / inv;
    return null;
  },
  _convert(ctx, cents, from, to, dt) {
    if (!cents || from === to || !to) return cents;
    let r = this._rate(ctx, from, to, dt);
    if (r === null && ctx.homeId && from !== ctx.homeId && to !== ctx.homeId) {
      const a = this._rate(ctx, from, ctx.homeId, dt), b = this._rate(ctx, ctx.homeId, to, dt);
      if (a !== null && b !== null) r = a * b;
    }
    return r === null ? null : Math.round(cents * r);
  },

  _money(cents, cur) {
    return UITabs.formatMoney(cents, cur || (this._ctx && this._ctx.home));
  },
  _sym(cur) { return cur ? (cur.symbol || cur.name || '') : ''; },
  _dateText(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  },

  _typeInfo(id) {
    for (const g of this.TYPES) for (const it of g.items) if (it.id === id) return it;
    return this.TYPES[0].items[0];
  },

  /** 此備份是否有某維度的資料（沒有就把報表標成不可用） */
  _availability(ctx) {
    const has = { location: false, tag: false };
    for (const r of ctx.rows) {
      if (this._int(r.locationId) > 0) { has.location = true; break; }
    }
    has.tag = false; // 備份檔沒有 tags 資料表
    return {
      location: has.location ? null : '這份備份沒有地點資料',
      locationTrend: has.location ? null : '這份備份沒有地點資料',
      tag: '這份備份沒有標籤資料'
    };
  },

  // ── 繪製 ────────────────────────────────────────────────────────────────

  render() {
    const root = document.getElementById('reportsView');
    if (!root || !AppState.backupData) return;
    const ctx = this._prepare();
    const unavailable = this._availability(ctx);
    if (unavailable[this.state.type]) this.state.type = 'period';

    if (!root.dataset.built) {
      root.innerHTML = `
        <aside class="report-nav" aria-label="報表清單"></aside>
        <section class="report-main">
          <div class="report-head">
            <h2 id="reportTitle"></h2>
            <p id="reportDesc" class="report-desc"></p>
          </div>
          <div id="reportToolbar" class="toolbar report-toolbar"></div>
          <div id="reportBody" class="report-body"></div>
        </section>`;
      root.dataset.built = '1';
    }
    this._renderNav(root.querySelector('.report-nav'), unavailable);
    this._renderToolbar();
    this._renderBody();
  },

  _renderNav(nav, unavailable) {
    nav.innerHTML = this.TYPES.map(g => `
      <div class="report-group">
        <div class="report-group-head">${this._esc(g.group)}</div>
        ${g.items.map(it => {
          const why = unavailable[it.id];
          return `<button class="report-link ${this.state.type === it.id ? 'active' : ''}" data-type="${it.id}" ${why ? `disabled title="${this._esc(why)}"` : ''}>
            <span>${this._esc(it.label)}</span>${why ? '<span class="report-link-note">無資料</span>' : ''}
          </button>`;
        }).join('')}
      </div>`).join('');
    nav.querySelectorAll('.report-link').forEach(btn => btn.addEventListener('click', () => {
      this.state.type = btn.dataset.type;
      this.state.drillCat = null;
      this.state.detail = null;
      this.render();
      document.querySelector('#reportsView .report-main').scrollTop = 0;
    }));
  },

  _isTrend(type) { return /Trend$|Balance$/.test(type); },

  _renderToolbar() {
    const s = this.state;
    const info = this._typeInfo(s.type);
    document.getElementById('reportTitle').textContent = info.label;
    const ctx = this._ctx;
    let desc = info.desc;
    if (ctx.home && !['accountTrend', 'accountBalance'].includes(s.type)) desc += `。金額以 ${ctx.home.name || ''} 計`;
    if (ctx.missingRate) desc += `（${ctx.missingRate} 筆找不到匯率，以 0 計）`;
    if (ctx.excludedAccounts) desc += `。已排除 ${ctx.excludedAccounts} 個未勾選「計入報表」的帳本`;
    document.getElementById('reportDesc').textContent = desc;

    const bar = document.getElementById('reportToolbar');
    const parts = [];
    if (!this._isTrend(s.type)) {
      if (s.type !== 'period') {
        parts.push(`
          <select id="rpRange" class="select-pill ${s.range !== 'all' ? 'is-set' : ''}" aria-label="期間">
            ${[['all', '全部時間'], ['thisMonth', '本月'], ['lastMonth', '上月'], ['last3', '近 3 個月'], ['last12', '近 12 個月'], ['thisYear', '今年'], ['lastYear', '去年'], ['custom', '自訂…']]
              .map(([v, l]) => `<option value="${v}" ${s.range === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
          <span class="rp-custom" ${s.range === 'custom' ? '' : 'hidden'}>
            <input id="rpFrom" type="date" class="input-sm" value="${s.from}" aria-label="開始日期"> –
            <input id="rpTo" type="date" class="input-sm" value="${s.to}" aria-label="結束日期">
          </span>`);
      }
      parts.push(`
        <div class="segmented" role="group" aria-label="收支">
          ${[['both', '收支'], ['income', '收入'], ['expense', '支出'], ['net', '淨額']]
            .map(([v, l]) => `<button class="seg-btn ${s.mode === v ? 'is-active' : ''}" data-mode="${v}" aria-pressed="${s.mode === v}">${l}</button>`).join('')}
        </div>`);
    } else {
      const items = this._trendItems(s.type);
      if (items) {
        const cur = this._currentItem(s.type, items);
        parts.push(`
          <div class="rp-item">
            <button class="btn-icon" id="rpPrev" aria-label="上一個" ${items.length < 2 ? 'disabled' : ''}>${Icons.svg('chevron', 16)}</button>
            <select id="rpItem" class="select-pill" aria-label="項目">
              ${items.map(it => `<option value="${this._esc(it.id)}" ${cur && cur.id === it.id ? 'selected' : ''}>${this._esc(it.label)}</option>`).join('')}
            </select>
            <button class="btn-icon" id="rpNext" aria-label="下一個" ${items.length < 2 ? 'disabled' : ''}>${Icons.svg('chevron', 16)}</button>
          </div>`);
      }
      parts.push(`
        <select id="rpMonths" class="select-pill" aria-label="期間長度">
          ${[3, 6, 9, 12, 24, 36, 48, 60, 0].map(n => `<option value="${n}" ${s.months === n ? 'selected' : ''}>${n === 0 ? '全部（從第一筆交易起）' : n === 6 ? '最近半年' : n === 12 ? '最近一年' : `最近 ${n} 個月`}</option>`).join('')}
        </select>
        <label class="rp-end">截至 <input id="rpEnd" type="month" class="input-sm" value="${s.endMonth || this._monthKey(new Date())}" aria-label="結束月份"></label>`);
    }
    if (!/Balance$/.test(s.type)) {
      parts.push(`<label class="check-inline"><input id="rpTransfers" type="checkbox" ${s.transfers ? 'checked' : ''}> 含轉帳</label>`);
    }
    bar.innerHTML = parts.join('');

    const rerender = () => { this.state.detail = null; this._renderToolbar(); this._renderBody(); };
    const on = (id, ev, fn) => { const el = document.getElementById(id); if (el) el.addEventListener(ev, fn); };
    on('rpRange', 'change', e => { s.range = e.target.value; rerender(); });
    on('rpFrom', 'change', e => { s.from = e.target.value; rerender(); });
    on('rpTo', 'change', e => { s.to = e.target.value; rerender(); });
    on('rpTransfers', 'change', e => { s.transfers = e.target.checked; rerender(); });
    on('rpMonths', 'change', e => { s.months = parseInt(e.target.value); rerender(); });
    on('rpEnd', 'change', e => { s.endMonth = e.target.value; rerender(); });
    on('rpItem', 'change', e => { s.itemIds[s.type] = e.target.value; rerender(); });
    on('rpPrev', 'click', () => this._stepItem(-1));
    on('rpNext', 'click', () => this._stepItem(1));
    bar.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { s.mode = b.dataset.mode; rerender(); }));
  },

  _stepItem(delta) {
    const items = this._trendItems(this.state.type);
    if (!items || !items.length) return;
    const cur = this._currentItem(this.state.type, items);
    const idx = items.indexOf(cur);
    const next = items[(idx + delta + items.length) % items.length];
    this.state.itemIds[this.state.type] = next.id;
    this.state.detail = null;
    this._renderToolbar();
    this._renderBody();
    const sel = document.getElementById(delta < 0 ? 'rpPrev' : 'rpNext');
    if (sel) sel.focus();
  },

  _renderBody() {
    const body = document.getElementById('reportBody');
    const s = this.state;
    let html;
    if (s.type === 'period') html = this._renderPeriodReport();
    else if (!this._isTrend(s.type)) html = this._renderDimensionReport();
    else html = this._renderTrend();
    body.innerHTML = html + this._renderDetail();
    this._bindBody(body);
  },

  // ── 單項統計 ────────────────────────────────────────────────────────────

  _baseRows() {
    const s = this.state;
    return this._ctx.rows.filter(r => s.transfers || r.isTransfer === 0);
  },

  _rangeBounds() {
    const s = this.state, now = new Date();
    const y = now.getFullYear(), m = now.getMonth();
    const d = (yy, mm, dd = 1) => new Date(yy, mm, dd).getTime();
    switch (s.range) {
      case 'thisMonth': return [d(y, m), d(y, m + 1)];
      case 'lastMonth': return [d(y, m - 1), d(y, m)];
      case 'last3': return [d(y, m - 2), d(y, m + 1)];
      case 'last12': return [d(y, m - 11), d(y, m + 1)];
      case 'thisYear': return [d(y, 0), d(y + 1, 0)];
      case 'lastYear': return [d(y - 1, 0), d(y, 0)];
      case 'custom': {
        const from = s.from ? new Date(s.from + 'T00:00:00').getTime() : -Infinity;
        const to = s.to ? new Date(s.to + 'T00:00:00').getTime() + 86400000 : Infinity;
        return [from, to];
      }
      default: return [-Infinity, Infinity];
    }
  },

  /** 原 App 的固定期間（週日為一週第一天；會計年度同日曆年） */
  _periods() {
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth(), dd = now.getDate();
    const day = (yy, mm, d) => new Date(yy, mm, d).getTime();
    const today = day(y, m, dd);
    const weekStart = day(y, m, dd - now.getDay());
    const W = 7 * 86400000;
    return [
      ['今天', today, day(y, m, dd + 1)],
      ['昨天', day(y, m, dd - 1), today],
      ['本週', weekStart, weekStart + W],
      ['上週', weekStart - W, weekStart],
      ['本週與上週', weekStart - W, weekStart + W],
      ['本月', day(y, m, 1), day(y, m + 1, 1)],
      ['上月', day(y, m - 1, 1), day(y, m, 1)],
      ['本月與上月', day(y, m - 1, 1), day(y, m + 1, 1)],
      ['今年', day(y, 0, 1), day(y + 1, 0, 1)],
      ['去年', day(y - 1, 0, 1), day(y, 0, 1)],
      ['今年與去年', day(y - 1, 0, 1), day(y + 1, 0, 1)]
    ];
  },

  _renderPeriodReport() {
    const rows = this._baseRows();
    const units = this._periods().map(([label, from, to], i) => {
      const u = { key: 'p' + i, label, income: 0, expense: 0, rows: [] };
      for (const r of rows) {
        if (r.dt < from || r.dt >= to) continue;
        if (r.home >= 0) u.income += r.home; else u.expense += r.home;
        u.rows.push(r);
      }
      return u;
    });
    this._units = units;
    return this._unitsHtml(units, { keepEmpty: true, showTotal: false });
  },

  _dimKey(type, r) {
    const ctx = this._ctx;
    if (type === 'category') {
      const cat = ctx.catMap.get(r.catId);
      const drill = this.state.drillCat;
      if (!cat) return drill ? null : { key: '0', label: '（無分類）' };
      if (drill) {
        // 只計入 drill 分類底下的交易，分到它的直接子分類
        let c = cat;
        if (c.id === drill) return { key: c.id, label: `${c.title}（本身）`, self: true };
        while (c && c.parentId !== drill) c = ctx.catMap.get(c.parentId);
        return c ? { key: c.id, label: c.title } : null;
      }
      let top = cat;
      while (top.parentId) top = ctx.catMap.get(top.parentId) || { ...top, parentId: null };
      return { key: top.id, label: top.title };
    }
    if (type === 'payee') {
      const p = ctx.payeeMap.get(r.payeeId);
      return p ? { key: r.payeeId, label: p.title } : { key: '0', label: '（無收款人）' };
    }
    if (type === 'project') {
      const p = this._int(r.projectId) > 0 ? ctx.projectMap.get(r.projectId) : null;
      return this._int(r.projectId) > 0 ? { key: r.projectId, label: p ? p.title : `專案 #${r.projectId}` } : { key: '0', label: '（無專案）' };
    }
    if (type === 'location') {
      const l = this._int(r.locationId) > 0 ? ctx.locationMap.get(r.locationId) : null;
      return this._int(r.locationId) > 0 ? { key: r.locationId, label: l ? (l.name || l.title) : `地點 #${r.locationId}` } : { key: '0', label: '（無地點）' };
    }
    return { key: '0', label: '—' };
  },

  _renderDimensionReport() {
    const s = this.state;
    const [from, to] = this._rangeBounds();
    const map = new Map();
    for (const r of this._baseRows()) {
      if (r.dt < from || r.dt >= to) continue;
      const k = this._dimKey(s.type, r);
      if (!k) continue;
      let u = map.get(k.key);
      if (!u) { u = { key: k.key, label: k.label, self: !!k.self, income: 0, expense: 0, rows: [] }; map.set(k.key, u); }
      if (r.home >= 0) u.income += r.home; else u.expense += r.home;
      u.rows.push(r);
    }
    const units = [...map.values()];
    if (s.type === 'category') {
      for (const u of units) u.hasChildren = !u.self && (this._ctx.children.get(u.key) || []).length > 0;
    }
    this._units = units;
    let crumb = '';
    if (s.type === 'category' && s.drillCat) {
      const path = [];
      let c = this._ctx.catMap.get(s.drillCat);
      while (c) { path.unshift(c); c = this._ctx.catMap.get(c.parentId); }
      crumb = `<nav class="report-crumb" aria-label="分類路徑">
        <button class="link-btn" data-drill="">所有分類</button>
        ${path.map((c, i) => i === path.length - 1
          ? `<span>›</span><strong>${this._esc(c.title)}</strong>`
          : `<span>›</span><button class="link-btn" data-drill="${this._esc(c.id)}">${this._esc(c.title)}</button>`).join('')}
      </nav>`;
    }
    return crumb + this._unitsHtml(units, { keepEmpty: false, showTotal: true });
  },

  /** 依模式取值；回傳 [income, expense]（expense 為負） */
  _flatten(u) {
    const mode = this.state.mode;
    if (mode === 'income') return { a: u.income, b: 0 };
    if (mode === 'expense') return { a: 0, b: u.expense };
    if (mode === 'net') { const n = u.income + u.expense; return n >= 0 ? { a: n, b: 0 } : { a: 0, b: n }; }
    return { a: u.income, b: u.expense };
  },

  _unitsHtml(units, { keepEmpty, showTotal }) {
    const mode = this.state.mode;
    const list = units.map(u => ({ u, ...this._flatten(u) }))
      .filter(x => keepEmpty || x.a !== 0 || x.b !== 0);
    if (!keepEmpty) list.sort((x, y) => Math.max(y.a, -y.b) - Math.max(x.a, -x.b));
    const max = Math.max(1, ...list.map(x => Math.max(x.a, -x.b)));
    const home = this._ctx.home;
    const totalIncome = list.reduce((s, x) => s + x.a, 0);
    const totalExpense = list.reduce((s, x) => s + x.b, 0);

    if (!list.length) return `<div class="report-empty">這個條件下沒有交易</div>`;

    const pct = (v, total) => total ? `${(Math.abs(v) / Math.abs(total) * 100).toFixed(1)}%` : '';
    const rowsHtml = list.map(({ u, a, b }) => {
      const bars = [];
      const vals = [];
      if (mode !== 'expense' && (a !== 0 || mode !== 'net')) {
        bars.push(`<span class="rbar rbar-in" style="width:${a ? Math.max(0.4, a / max * 100).toFixed(2) : 0}%"></span>`);
        vals.push(`<span class="amount positive">${this._money(a, home)}</span>`);
      }
      if (mode !== 'income' && (b !== 0 || mode !== 'net')) {
        bars.push(`<span class="rbar rbar-out" style="width:${b ? Math.max(0.4, -b / max * 100).toFixed(2) : 0}%"></span>`);
        vals.push(`<span class="amount negative">${this._money(b, home)}</span>`);
      }
      const share = mode === 'income' ? pct(a, totalIncome) : mode === 'expense' ? pct(b, totalExpense) : '';
      const tip = `${u.label}：收入 ${this._money(u.income, home)}，支出 ${this._money(u.expense, home)}，淨額 ${this._money(u.income + u.expense, home)}，${u.rows.length} 筆`;
      return `
        <div class="runit ${this.state.detail && this.state.detail.key === u.key ? 'active' : ''}" role="button" tabindex="0" data-unit="${this._esc(u.key)}" title="${this._esc(tip)}">
          <div class="runit-label">
            <span class="runit-name">${this._esc(u.label)}</span>
            <span class="runit-count">${u.rows.length} 筆</span>
            ${u.hasChildren ? `<button class="link-btn runit-drill" data-drill="${this._esc(u.key)}" title="看子分類">子分類 ›</button>` : ''}
          </div>
          <div class="runit-bars">${bars.join('')}</div>
          <div class="runit-values">${vals.join('')}${share ? `<span class="runit-share">${share}</span>` : ''}</div>
        </div>`;
    }).join('');

    let foot = '';
    if (showTotal) {
      const items = [];
      if (mode !== 'expense') items.push(`<span>收入 <b class="positive">${this._money(totalIncome, home)}</b></span>`);
      if (mode !== 'income') items.push(`<span>支出 <b class="negative">${this._money(totalExpense, home)}</b></span>`);
      if (mode === 'both') items.push(`<span>淨額 <b class="${totalIncome + totalExpense < 0 ? 'negative' : 'positive'}">${this._money(totalIncome + totalExpense, home)}</b></span>`);
      foot = `<div class="report-foot">${items.join('')}<span class="report-foot-note">${list.length} 個項目</span></div>`;
    }
    return `<div class="runits">${rowsHtml}</div>${foot}`;
  },

  // ── 期間趨勢 ────────────────────────────────────────────────────────────

  _monthKey(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; },

  _trendItems(type) {
    const ctx = this._ctx;
    const byTitle = (a, b) => a.label.localeCompare(b.label, 'zh-Hant');
    if (type === 'catTrend') {
      // 依 nested set 順序，顯示「父 › 子」
      return [...ctx.catMap.values()].sort((a, b) => a.left - b.left).map(c => {
        const path = [];
        let p = c;
        while (p) { path.unshift(p.title); p = ctx.catMap.get(p.parentId); }
        return { id: c.id, label: path.join(' › ') };
      });
    }
    if (type === 'payeeTrend') return [...ctx.payeeMap.values()].map(p => ({ id: p._id, label: p.title || `#${p._id}` })).sort(byTitle);
    if (type === 'projectTrend') return [...ctx.projectMap.values()].filter(p => this._int(p._id) > 0).map(p => ({ id: p._id, label: p.title || `#${p._id}` })).sort(byTitle);
    if (type === 'locationTrend') {
      const ids = new Set(ctx.rows.map(r => r.locationId).filter(id => this._int(id) > 0));
      return [...ids].map(id => { const l = ctx.locationMap.get(id); return { id, label: l ? (l.name || l.title) : `地點 #${id}` }; }).sort(byTitle);
    }
    if (type === 'accountTrend' || type === 'accountBalance') {
      const accs = [...ctx.accMap.values()].filter(a => UITabs.isIncludeIntoReports(a)).sort((a, b) =>
        (b.is_active === '0' ? 0 : 1) - (a.is_active === '0' ? 0 : 1) || this._int(a.sort_order) - this._int(b.sort_order));
      return accs.map(a => ({ id: a._id, label: (a.title || `#${a._id}`) + (a.is_active === '0' ? '（已停用）' : '') }));
    }
    return null; // totalBalance
  },

  _currentItem(type, items) {
    const want = this.state.itemIds[type];
    let it = items.find(i => i.id === want);
    if (!it && (type === 'accountTrend' || type === 'accountBalance') && AppState.currentAccountId) {
      it = items.find(i => i.id === AppState.currentAccountId);
    }
    it = it || items[0] || null;
    if (it) this.state.itemIds[type] = it.id;
    return it;
  },

  _months() {
    const s = this.state;
    const [ey, em] = (s.endMonth || this._monthKey(new Date())).split('-').map(Number);
    let count = s.months;
    if (!count) {
      // 全部：從最早一筆交易的月份到結束月份
      let first = Infinity;
      for (const tx of AppState.backupData.tables.transactions || []) {
        if (this._isSet(tx.is_template)) continue;
        const dt = this._int(tx.datetime);
        if (dt > 0 && dt < first) first = dt;
      }
      const f = isFinite(first) ? new Date(first) : new Date(ey, em - 1, 1);
      count = Math.max(1, (ey - f.getFullYear()) * 12 + (em - 1 - f.getMonth()) + 1);
    }
    const list = [];
    for (let i = count - 1; i >= 0; i--) {
      const start = new Date(ey, em - 1 - i, 1);
      list.push({ key: this._monthKey(start), from: start.getTime(), to: new Date(ey, em - i, 1).getTime(), label: `${start.getFullYear()}/${String(start.getMonth() + 1).padStart(2, '0')}` });
    }
    return list;
  },

  _renderTrend() {
    const s = this.state, ctx = this._ctx, type = s.type;
    const items = this._trendItems(type);
    const item = items ? this._currentItem(type, items) : null;
    if (items && !item) return `<div class="report-empty">沒有可選的項目</div>`;
    const months = this._months();
    let cur = ctx.home;
    let balance = false;
    let points;

    if (type === 'accountBalance' || type === 'totalBalance') {
      balance = true;
      points = this._balanceSeries(type, item, months);
      if (type === 'accountBalance') { const acc = ctx.accMap.get(item.id); cur = acc ? ctx.curMap.get(acc.currency_id) : ctx.home; }
    } else {
      let match;
      if (type === 'catTrend') {
        const c = ctx.catMap.get(item.id);
        match = r => { const rc = ctx.catMap.get(r.catId); return rc && rc.left >= c.left && rc.right <= c.right; };
      } else if (type === 'payeeTrend') match = r => r.payeeId === item.id;
      else if (type === 'projectTrend') match = r => r.projectId === item.id;
      else if (type === 'locationTrend') match = r => r.locationId === item.id;
      else if (type === 'accountTrend') {
        const acc = ctx.accMap.get(item.id);
        cur = acc ? ctx.curMap.get(acc.currency_id) : ctx.home;
        match = r => r.accountId === item.id;
      }
      const useHome = type !== 'accountTrend';
      const rows = this._baseRows().filter(match);
      points = months.map(m => {
        const pr = rows.filter(r => r.dt >= m.from && r.dt < m.to);
        return { ...m, value: pr.reduce((sum, r) => sum + (useHome ? r.home : r.amount), 0), rows: pr };
      });
    }
    this._points = points;

    const values = points.map(p => p.value);
    const sum = values.reduce((a, b) => a + b, 0);
    const mean = Math.round(sum / (values.length || 1));
    const max = Math.max(...values), min = Math.min(...values);
    const title = item ? item.label : '所有帳本';

    const stats = [
      ['最大', max], ['最小', min], ...(balance ? [] : [['合計', sum]]), ['平均', mean], ...(balance ? [['最後', values[values.length - 1]]] : [])
    ].map(([l, v]) => `<div class="stat"><span class="stat-label">${l}</span><span class="stat-value ${v < 0 ? 'negative' : ''}">${this._money(v, cur)}</span></div>`).join('');

    const table = `
      <table class="tx-table report-table">
        <thead><tr><th>月份</th><th class="num">${balance ? '月底餘額' : '金額'}</th>${balance ? '' : '<th class="num">筆數</th>'}</tr></thead>
        <tbody>${points.slice().reverse().map(p => `
          <tr ${balance ? '' : `class="clickable ${s.detail && s.detail.key === p.key ? 'selected' : ''}" tabindex="0" data-point="${p.key}"`}>
            <td>${p.label}</td>
            <td class="num ${p.value < 0 ? 'negative' : ''}">${this._money(p.value, cur)}</td>
            ${balance ? '' : `<td class="num">${p.rows.length}</td>`}
          </tr>`).join('')}
        </tbody>
      </table>`;

    return `
      <div class="trend-card">
        <div class="trend-head">
          <div><div class="trend-title">${this._esc(title)}</div>
          <div class="trend-sub">${points[0].label} – ${points[points.length - 1].label}・${this._esc(this._sym(cur))} ${this._esc(cur ? cur.name || '' : '')}${balance ? '・月底餘額' : ''}</div></div>
        </div>
        ${this._lineChart(points, mean, cur, !balance)}
        <div class="trend-stats">${stats}</div>
      </div>
      ${table}`;
  },

  /** 月底餘額（帳本：該帳本幣別；總餘額：各幣別累計後用最新匯率換算） */
  _balanceSeries(type, item, months) {
    const ctx = this._ctx;
    const txs = (AppState.backupData.tables.transactions || []).filter(tx => !this._isSet(tx.is_template) && !this._isSet(tx.parent_id));
    const ends = months.map(m => m.to);
    if (type === 'accountBalance') {
      const id = item.id;
      return months.map((m, i) => {
        let v = 0;
        for (const tx of txs) {
          const dt = this._int(tx.datetime);
          if (dt >= ends[i]) continue;
          if (tx.from_account_id === id) v += this._int(tx.from_amount);
          else if (tx.to_account_id === id) v += this._int(tx.to_amount);
        }
        return { ...m, value: v, rows: [] };
      });
    }
    // 總餘額
    const latest = Date.now() + 1e12;
    return months.map((m, i) => {
      const byCur = new Map();
      const add = (accId, amt) => {
        const acc = ctx.accMap.get(accId);
        const cur = acc ? acc.currency_id : ctx.homeId;
        byCur.set(cur, (byCur.get(cur) || 0) + amt);
      };
      for (const tx of txs) {
        if (this._int(tx.datetime) >= ends[i]) continue;
        if (ctx.inReports(tx.from_account_id)) add(tx.from_account_id, this._int(tx.from_amount));
        if (this._isSet(tx.to_account_id) && ctx.inReports(tx.to_account_id)) add(tx.to_account_id, this._int(tx.to_amount));
      }
      let v = 0;
      for (const [cur, amt] of byCur) v += this._convert(ctx, amt, cur, ctx.homeId, latest) || 0;
      return { ...m, value: v, rows: [] };
    });
  },

  _lineChart(points, mean, cur, clickable) {
    const W = 760, H = 260, L = 84, R = 16, T = 16, B = 34;
    const vals = points.map(p => p.value);
    let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    if (lo === hi) hi = lo + 100;
    const pad = (hi - lo) * 0.08;
    hi += pad; if (lo < 0) lo -= pad;
    const x = i => L + (points.length === 1 ? (W - L - R) / 2 : i * (W - L - R) / (points.length - 1));
    const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
    const ticks = [];
    const step = this._niceStep((hi - lo) / 4);
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
    const short = v => {
      const n = Math.abs(v / 100);
      const t = n >= 1e8 ? (n / 1e8).toFixed(1).replace(/\.0$/, '') + '億' : n >= 1e4 ? (n / 1e4).toFixed(1).replace(/\.0$/, '') + '萬' : Math.round(n).toLocaleString('zh-TW');
      return (v < 0 ? '−' : '') + t;
    };
    const every = Math.ceil(points.length / 12);
    const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
    const colW = (W - L - R) / Math.max(1, points.length - 1);
    return `
      <svg class="line-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="每月金額折線圖">
        ${ticks.map(v => `<g><line class="grid ${v === 0 ? 'zero' : ''}" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${short(v)}</text></g>`).join('')}
        ${points.map((p, i) => (points.length - 1 - i) % every === 0 ? `<text class="axis" x="${x(i)}" y="${H - 10}" text-anchor="middle">${p.label.slice(2)}</text>` : '').join('')}
        <line class="mean" x1="${L}" x2="${W - R}" y1="${y(mean)}" y2="${y(mean)}"/>
        <text class="mean-label" x="${L + 6}" y="${y(mean) - 6}" text-anchor="start">平均 ${short(mean)}</text>
        <path class="series" d="${path}"/>
        ${points.length > 60 ? '' : points.map((p, i) => `<circle class="dot ${p.value < 0 ? 'neg' : ''}" cx="${x(i)}" cy="${y(p.value)}" r="4"/>`).join('')}
        ${points.map((p, i) => `<rect class="hit ${clickable ? 'clickable' : ''}" ${clickable ? `data-point="${p.key}"` : ''} x="${Math.max(L - 10, x(i) - colW / 2)}" y="${T}" width="${Math.min(colW, W - R - x(i) + colW / 2)}" height="${H - T - B}"><title>${p.label}：${this._sym(cur)} ${this._money(p.value, cur)}${clickable ? `（${p.rows.length} 筆，點一下看明細）` : ''}</title></rect>`).join('')}
      </svg>`;
  },

  _niceStep(raw) {
    if (raw <= 0) return 100;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
  },

  // ── 明細 ────────────────────────────────────────────────────────────────

  _openDetail(key, title, rows) {
    this.state.detail = { key, title, rows };
    this._renderBody();
    const el = document.getElementById('reportDetail');
    if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  },

  _renderDetail() {
    const d = this.state.detail;
    if (!d) return '';
    const ctx = this._ctx;
    const LIMIT = 300;
    const rows = d.rows.slice().sort((a, b) => b.dt - a.dt);
    const catPath = id => {
      const parts = [];
      let c = ctx.catMap.get(id);
      while (c) { parts.unshift(c.title); c = ctx.catMap.get(c.parentId); }
      return parts.join(' › ');
    };
    const body = rows.slice(0, LIMIT).map(r => {
      const acc = ctx.accMap.get(r.accountId);
      const cur = ctx.curMap.get(r.cur);
      const payee = ctx.payeeMap.get(r.payeeId);
      const other = r.isTransfer ? ctx.accMap.get(r.isTransfer === 1 ? r.tx.to_account_id : r.tx.from_account_id) : null;
      const what = r.isTransfer ? `${r.isTransfer === 1 ? '轉出到' : '轉入自'} ${other ? other.title : ''}` : catPath(r.catId);
      return `<tr class="clickable" tabindex="0" data-tx="${this._esc(r.tx._id)}">
        <td class="col-date">${this._dateText(r.dt)}</td>
        <td>${this._esc(acc ? acc.title : '')}</td>
        <td>${this._esc(what)}${this._isSet(r.tx.parent_id) ? ' <span class="tag">分拆</span>' : ''}</td>
        <td>${this._esc(payee ? payee.title : '')}</td>
        <td class="col-note">${this._esc(r.tx.note || '')}</td>
        <td class="num ${r.amount < 0 ? 'negative' : 'positive'}">${this._esc(this._sym(cur))} ${this._money(r.amount, cur)}</td>
      </tr>`;
    }).join('');
    return `
      <section id="reportDetail" class="report-detail" aria-label="明細">
        <div class="report-detail-head">
          <strong>${this._esc(d.title)}</strong>
          <span class="filter-count">${rows.length} 筆${rows.length > LIMIT ? `，顯示最新 ${LIMIT} 筆` : ''}・點一筆可開啟編輯</span>
          <button class="btn-icon" data-close-detail aria-label="關閉明細">${Icons.svg('close', 16)}</button>
        </div>
        <div class="report-detail-scroll">
          <table class="tx-table">
            <thead><tr><th>日期</th><th>帳本</th><th>分類</th><th>收款人</th><th>備註</th><th class="num">金額</th></tr></thead>
            <tbody>${body}</tbody>
          </table>
        </div>
      </section>`;
  },

  _bindBody(body) {
    const activate = (el, fn) => {
      el.addEventListener('click', fn);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(e); } });
    };
    body.querySelectorAll('[data-drill]').forEach(b => b.addEventListener('click', e => {
      e.stopPropagation();
      this.state.drillCat = b.dataset.drill || null;
      this.state.detail = null;
      this._renderBody();
    }));
    body.querySelectorAll('.runit').forEach(el => activate(el, () => {
      const u = (this._units || []).find(x => x.key === el.dataset.unit);
      if (!u) return;
      if (this.state.detail && this.state.detail.key === u.key) { this.state.detail = null; this._renderBody(); return; }
      this._openDetail(u.key, u.label, this._modeRows(u.rows));
    }));
    body.querySelectorAll('[data-point]').forEach(el => activate(el, () => {
      const p = (this._points || []).find(x => x.key === el.dataset.point);
      if (!p) return;
      const item = document.getElementById('rpItem');
      const label = item ? item.options[item.selectedIndex].text : '';
      this._openDetail(p.key, `${label}・${p.label}`, p.rows);
    }));
    body.querySelectorAll('[data-tx]').forEach(el => activate(el, () => App.openTransactionFromReport(el.dataset.tx)));
    const close = body.querySelector('[data-close-detail]');
    if (close) close.addEventListener('click', () => { this.state.detail = null; this._renderBody(); });
  },

  _modeRows(rows) {
    const mode = this.state.mode;
    if (mode === 'income') return rows.filter(r => r.home > 0);
    if (mode === 'expense') return rows.filter(r => r.home < 0);
    return rows;
  }
};
