/**
 * UITabs - 帳本分頁 UI 管理
 *
 * 依據：
 *  - financisto-webapp-prompt.md §F4
 *  - backup-file-editing-guide.md §2.2（account 表結構）
 */

console.log('📄 ui-tabs.js 已加載');

const UITabs = {
  /**
   * 渲染 Tab Bar
   * @param {Array}   accounts         - account 陣列
   * @param {string}  currentAccountId
   * @param {Array}   transactions     - 所有交易（即時計算餘額）
   * @param {Array}   currencies       - currency 陣列
   * @param {string}  sortDir          - 'asc' | 'desc'（依 sort_order 排序）
   * @param {boolean} showSortNum      - 是否在帳本名稱前顯示排序數字
   */
  render(accounts, currentAccountId, transactions, currencies, sortDir = 'asc', showSortNum = false) {
    const tabBar = document.getElementById('tabBar');
    tabBar.innerHTML = '';

    // 只顯示啟用中的帳本（is_active !== '0'）
    const activeAccounts = (accounts || []).filter(a => a.is_active !== '0');

    if (activeAccounts.length === 0) {
      tabBar.innerHTML = '<span class="tab-empty">尚無帳本，請點擊 ＋ 新增</span>';
      return;
    }

    // 依 sort_order 排序
    const sorted = [...activeAccounts].sort((a, b) => {
      const ao = parseInt(a.sort_order || '0');
      const bo = parseInt(b.sort_order || '0');
      return sortDir === 'asc' ? ao - bo : bo - ao;
    });

    for (const account of sorted) {
      // 即時計算餘額（不依賴 account.total_amount，因為那個值還原後才重算）
      const balance = calculateAccountBalance(account._id, transactions || []);
      const currency = (currencies || []).find(c => c._id === account.currency_id);
      const symbol = currency ? (currency.symbol || currency.name || '') : '';
      const decimals = currency ? parseInt(currency.decimals || '2') : 2;
      const balanceDisplay = (balance / 100).toFixed(decimals);

      const tab = document.createElement('div');
      tab.className = 'tab' + (account._id === currentAccountId ? ' active' : '');
      tab.dataset.accountId = account._id;
      tab.title = `${account.title}（右鍵可編輯/刪除）`;

      const sortNumHtml = showSortNum
        ? `<span class="tab-sort-num">${this._esc(account.sort_order || '0')}</span>`
        : '';

      tab.innerHTML = `
        ${sortNumHtml}
        <span class="tab-title">${this._esc(account.title)}</span>
        <span class="tab-balance ${balance >= 0 ? 'positive' : 'negative'}">${this._esc(symbol)}\u00a0${balanceDisplay}</span>
      `;

      // 左鍵：切換帳本
      tab.addEventListener('click', () => App.switchAccount(account._id));

      // 右鍵：跳出編輯/刪除選單
      tab.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this._showContextMenu(e.clientX, e.clientY, account);
      });

      tabBar.appendChild(tab);
    }
  },

  /**
   * 渲染帳本頭部（名稱 + 餘額）
   */
  renderAccountHeader(account, balance, currency) {
    const titleEl  = document.getElementById('accountTitle');
    const balanceEl = document.getElementById('accountBalance');

    if (!account) {
      titleEl.textContent  = '';
      balanceEl.textContent = '';
      return;
    }

    const symbol  = currency ? (currency.symbol || currency.name || '') : '';
    const decimals = currency ? parseInt(currency.decimals || '2') : 2;
    const balanceDisplay = (balance / 100).toFixed(decimals);

    titleEl.textContent  = account.title;
    balanceEl.textContent = `餘額：${symbol}\u00a0${balanceDisplay}`;
    balanceEl.className  = 'account-balance ' + (balance >= 0 ? 'positive' : 'negative');
  },

  // ── 私有方法 ──────────────────────────────────────────────────────────────

  _showContextMenu(x, y, account) {
    const existing = document.getElementById('tabContextMenu');
    if (existing) existing.remove();

    const menu = document.createElement('div');
    menu.id = 'tabContextMenu';
    menu.className = 'context-menu';
    menu.style.left = x + 'px';
    menu.style.top  = y + 'px';

    menu.innerHTML = `
      <div class="context-item" data-action="edit">✏️&ensp;編輯帳本</div>
      <div class="context-item danger" data-action="delete">🗑️&ensp;刪除帳本</div>
    `;

    menu.querySelector('[data-action="edit"]').addEventListener('click', () => {
      menu.remove();
      App.openEditAccountModal(account._id); // 讓 App 傳入 currencies
    });
    menu.querySelector('[data-action="delete"]').addEventListener('click', () => {
      menu.remove();
      App.deleteAccount(account._id);
    });

    document.body.appendChild(menu);

    // 點擊其他地方自動關閉
    const closeMenu = () => { menu.remove(); document.removeEventListener('click', closeMenu); };
    setTimeout(() => document.addEventListener('click', closeMenu), 0);
  },

  _esc(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
};
