/**
 * BackupParser - 解析 Financisto .backup 檔案
 * BackupSerializer - 序列化回 .backup 格式
 *
 * 依據：
 *  - financisto-webapp-prompt.md
 *  - backup-file-editing-guide.md（DatabaseExport.java / DatabaseImport.java 規格）
 */

console.log('📄 backup-parser.js 已加載');

const BackupParser = {
  /**
   * 解析 ArrayBuffer（自動偵測 GZip magic bytes: 1f 8b）
   */
  async parse(arrayBuffer) {
    const text = await this.decompress(arrayBuffer);
    return this.parseText(text);
  },

  /**
   * 偵測並解壓縮（若為 GZip 則用 pako 解壓）
   */
  async decompress(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
    if (isGzip) {
      return pako.inflate(bytes, { to: 'string' });
    } else {
      return new TextDecoder('utf-8').decode(bytes);
    }
  },

  /**
   * 解析純文字 .backup 內容
   *
   * 格式規則（依 backup-file-editing-guide.md §4.2）：
   *   - Header：PACKAGE, VERSION_CODE, VERSION_NAME, DATABASE_VERSION
   *   - #START … #END 之間為資料區塊
   *   - $ENTITY:<表名> 開始一筆記錄
   *   - 欄位名:值（冒號後全部為值，值中可能含冒號）
   *   - $$ 結束一筆記錄
   *   - 空值欄位不會出現（null 欄位省略）
   */
  parseText(rawText) {
    // 正規化換行（支援 Windows \r\n 與舊式 \r）
    const text = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = text.split('\n');

    const result = {
      header: {},
      tables: {},
      tableOrder: []
    };

    let inData = false;
    let currentEntity = null;
    let currentRecord = null;
    const tableSet = new Set();

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // 僅 trim 用於判斷特殊標記；值的提取用原始 line（避免截斷前置空格，雖然實際上不應有）
      const trimmed = line.trim();

      if (trimmed === '') continue;

      if (!inData) {
        if (trimmed === '#START') {
          inData = true;
          continue;
        }
        // Header：第一個冒號分割 key:value
        const ci = trimmed.indexOf(':');
        if (ci > 0) {
          result.header[trimmed.substring(0, ci)] = trimmed.substring(ci + 1);
        }
      } else {
        if (trimmed === '#END') break;

        if (trimmed.startsWith('$ENTITY:')) {
          currentEntity = trimmed.substring(8).trim();
          currentRecord = {};
          if (!tableSet.has(currentEntity)) {
            tableSet.add(currentEntity);
            result.tableOrder.push(currentEntity);
            result.tables[currentEntity] = [];
          }
        } else if (trimmed === '$$') {
          if (currentEntity !== null && currentRecord !== null) {
            result.tables[currentEntity].push(currentRecord);
          }
          currentRecord = null;
        } else if (currentRecord !== null) {
          // 欄位名:值（取第一個冒號，值中可含冒號）
          const ci = trimmed.indexOf(':');
          if (ci > 0) {
            const key = trimmed.substring(0, ci);
            const value = trimmed.substring(ci + 1);
            currentRecord[key] = value;
          }
        }
      }
    }

    return result;
  }
};

const BackupSerializer = {
  /**
   * 序列化為純文字並 GZip 壓縮
   * @returns {{ text: string, compressed: Uint8Array }}
   */
  serialize(data) {
    const text = this.toText(data);
    return {
      text,
      compressed: this.compress(text)
    };
  },

  /**
   * 序列化為純文字
   *
   * 規則（依 backup-file-editing-guide.md §4.1 & §4.2）：
   *   - Header 順序：PACKAGE → VERSION_CODE → VERSION_NAME → DATABASE_VERSION
   *   - 各表格依 tableOrder 順序輸出
   *   - $ENTITY:<表名> → 各欄位 key:value（跳過 null/undefined/''） → $$
   *   - 值中的換行符替換為空格
   *   - 有 _id 欄位的記錄：_id <= 0 不輸出（還原時也會跳過）
   *   - 無 _id 欄位的記錄（如 category_attribute, transaction_attribute,
   *     currency_exchange_rate, ccard_closing_date）：全部輸出
   */
  toText(data) {
    const lines = [];

    // Header（固定順序）
    for (const key of ['PACKAGE', 'VERSION_CODE', 'VERSION_NAME', 'DATABASE_VERSION']) {
      if (data.header[key] !== undefined) {
        lines.push(`${key}:${data.header[key]}`);
      }
    }

    lines.push('#START');

    for (const tableName of data.tableOrder) {
      const records = data.tables[tableName];
      if (!records || records.length === 0) continue;

      for (const record of records) {
        // 僅在記錄本身有 _id 欄位時才做過濾
        if (Object.prototype.hasOwnProperty.call(record, '_id')) {
          const id = parseInt(record._id || '0');
          if (id <= 0) continue; // 跳過系統/無效記錄
        }

        lines.push(`$ENTITY:${tableName}`);

        for (const [key, value] of Object.entries(record)) {
          if (value === null || value === undefined || value === '') continue;
          // 換行符替換為空格（backup-file-editing-guide.md §4.2）
          const cleanValue = String(value).replace(/\n/g, ' ').replace(/\r/g, '');
          lines.push(`${key}:${cleanValue}`);
        }

        lines.push('$$');
      }
    }

    lines.push('#END');
    return lines.join('\n');
  },

  /**
   * GZip 壓縮（level 6，與 Financisto Android 相容）
   */
  compress(text) {
    return pako.gzip(text, { level: 6 }); // 回傳 Uint8Array
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 餘額計算
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 計算帳戶餘額（與 Financisto IntegrityFix 之 recalculateAccountsBalances() 一致）
 *
 * 規則（backup-file-editing-guide.md §3.5）：
 *   - 只計算 is_template=0 的一般交易
 *   - 只計算 parent_id=0 的非子交易（分拆子項不計，但其轉帳目標帳本會計）
 *   - from_account_id = accountId → 加 from_amount（負=支出，正=收入）
 *   - to_account_id   = accountId → 加 to_amount（轉帳入帳為正）
 *
 * @param {string} accountId
 * @param {Array}  transactions
 * @returns {number} 整數（需除以100為實際金額）
 */
function calculateAccountBalance(accountId, transactions) {
  return transactions
    .filter(tx => {
      // 必須是一般交易（非範本/排程）
      const tmpl = tx.is_template;
      if (tmpl !== undefined && tmpl !== null && tmpl !== '0' && tmpl !== 0) return false;
      // 必須是非子交易（parent_id 為 0 或空）
      const pid = tx.parent_id;
      if (pid !== undefined && pid !== null && pid !== '' && pid !== '0' && pid !== 0) return false;
      // 涉及此帳本
      return tx.from_account_id === accountId || tx.to_account_id === accountId;
    })
    .reduce((sum, tx) => {
      if (tx.from_account_id === accountId) {
        return sum + parseInt(tx.from_amount || '0');
      } else if (tx.to_account_id === accountId) {
        return sum + parseInt(tx.to_amount || '0');
      }
      return sum;
    }, 0);
}

// ─────────────────────────────────────────────────────────────────────────────
// 匯出前驗證
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 匯出前驗證資料完整性（非阻擋性，回傳警告訊息陣列）
 */
function validateBackupData(data) {
  const warnings = [];
  const { tables } = data;

  // 1. _id 唯一性（有 _id 欄位的表格）
  for (const [tableName, records] of Object.entries(tables)) {
    const ids = new Set();
    for (const record of records) {
      if (!Object.prototype.hasOwnProperty.call(record, '_id')) continue;
      const id = record._id;
      if (!id || parseInt(id) <= 0) continue;
      if (ids.has(id)) {
        warnings.push(`${tableName} 表格中有重複的 _id: ${id}`);
      }
      ids.add(id);
    }
  }

  // 2. 外鍵存在性
  const accountIds = new Set((tables.account || []).map(a => a._id));
  const categoryIds = new Set((tables.category || []).map(c => c._id));
  categoryIds.add('0'); // 無分類
  categoryIds.add('-1'); // 分拆分類
  const currencyIds = new Set((tables.currency || []).map(c => c._id));

  for (const tx of (tables.transactions || [])) {
    if (!accountIds.has(tx.from_account_id)) {
      warnings.push(`交易 #${tx._id}：from_account_id="${tx.from_account_id}" 不存在於 account 表`);
    }
    if (tx.to_account_id && tx.to_account_id !== '0' && !accountIds.has(tx.to_account_id)) {
      warnings.push(`交易 #${tx._id}：to_account_id="${tx.to_account_id}" 不存在於 account 表`);
    }
    if (tx.category_id && !categoryIds.has(tx.category_id)) {
      warnings.push(`交易 #${tx._id}：category_id="${tx.category_id}" 不存在於 category 表`);
    }
  }

  for (const account of (tables.account || [])) {
    if (account.currency_id && !currencyIds.has(account.currency_id)) {
      warnings.push(`帳本 #${account._id} "${account.title}"：currency_id="${account.currency_id}" 不存在於 currency 表`);
    }
  }

  // 3. 分拆交易完整性（category_id=-1 的父交易必須有子交易）
  for (const tx of (tables.transactions || [])) {
    if (tx.category_id === '-1') {
      const children = (tables.transactions || []).filter(c => c.parent_id === tx._id);
      if (children.length === 0) {
        warnings.push(`分拆交易 #${tx._id} 沒有子交易`);
      }
    }
  }

  // 4. 金額格式（必須為整數字串）
  for (const tx of (tables.transactions || [])) {
    if (tx.from_amount !== undefined && isNaN(parseInt(tx.from_amount))) {
      warnings.push(`交易 #${tx._id}：from_amount="${tx.from_amount}" 不是整數`);
    }
    if (tx.to_amount !== undefined && isNaN(parseInt(tx.to_amount))) {
      warnings.push(`交易 #${tx._id}：to_amount="${tx.to_amount}" 不是整數`);
    }
  }

  return warnings;
}

// ─────────────────────────────────────────────────────────────────────────────
// 分類樹建構
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 建立分類階層陣列（使用 Nested Set Model left/right 值）
 * 依 backup-file-editing-guide.md §2.3
 *
 * @param {Array} categories - category 表資料
 * @returns {Array} 帶 depth 與 displayTitle 的平面陣列（供 <select> 使用）
 */
function buildCategoryTree(categories) {
  if (!categories || categories.length === 0) return [];

  // 過濾：_id > 0（排除系統分類 _id=0, _id=-1）
  const validCats = categories.filter(c => parseInt(c._id || '0') > 0);

  // 依 left 值排序（Nested Set Model 的前序走訪順序）
  validCats.sort((a, b) => parseInt(a.left || '0') - parseInt(b.left || '0'));

  // 計算深度：祖先數 = left 小於我且 right 大於我的記錄數
  return validCats.map(cat => {
    const left = parseInt(cat.left || '0');
    const right = parseInt(cat.right || '0');
    const depth = validCats.filter(anc => {
      const al = parseInt(anc.left || '0');
      const ar = parseInt(anc.right || '0');
      return al < left && ar > right;
    }).length;

    const indent = '\u00a0\u00a0\u00a0'.repeat(depth);
    const prefix = depth > 0 ? '└\u00a0' : '';
    return {
      ...cat,
      depth,
      displayTitle: indent + prefix + (cat.title || `#${cat._id}`)
    };
  });
}
