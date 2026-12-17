# 批次編輯交易紀錄 — 開發規格書

> 版本：1.0（2026-07-31）
> 目標讀者：實作 AI（Sonnet）。本文件為完整規格，實作時**不得自行猜測**未定義的行為；
> 所有規則均已依 `reference/20260731_163015_291.backup`（真實 app 匯出檔）與現有程式碼驗證。

---

## 0. 摘要

在現有 Financisto Backup Editor（純前端、vanilla JS、無建置流程）中，為每個帳本的交易列表新增
「**批次編輯模式**」：一個類似 Excel / Google Sheets 的可編輯網格，支援：

- 直接在儲存格中編輯多筆交易
- 從 Excel / Google Sheets 複製貼上（TSV），一次貼入大量資料列
- 批次新增列、批次刪除列、複製儲存格範圍
- 鍵盤導覽（方向鍵 / Tab / Enter）、Ctrl+Z / Ctrl+Y 復原重做
- 「暫存編輯 → 驗證 → 差異預覽 → 批次套用」的提交流程

**四項已確認的設計決策**（不得更改）：

1. **自製輕量編輯網格**（不引入任何新的第三方函式庫；現有相依僅 pako CDN）
2. **暫存編輯＋批次套用**（編輯只改暫存副本，按「套用變更」才寫回 `AppState.backupData`）
3. **同幣別轉帳可編輯；跨幣別轉帳與分拆交易為唯讀列**（唯讀列仍可用原有單筆 Modal 編輯）
4. **貼上時：分類名稱找不到 → 該儲存格標錯擋下套用；收款人名稱找不到 → 套用時自動建立 payee 記錄**

---

## 1. 現有架構摘要（實作前必讀）

| 檔案 | 角色 | 本次是否修改 |
|------|------|------------|
| `index.html` | 單頁結構、所有 Modal | ✅ 加批次工具列、網格容器、差異預覽 Modal、`<script>` 標籤 |
| `js/app.js` | `App` 主控、`AppState` 全域狀態、交易 CRUD | ✅ 加批次模式切換、離開防護 |
| `js/ui-transaction.js` | 單筆交易列表與 Modal | ✅ 極小修改（見 §7.3） |
| `js/ui-tabs.js` | 側邊欄帳本列表 | ❌ 不動 |
| `js/backup-parser.js` | 解析/序列化/餘額計算/驗證 | ❌ **完全不動**（格式相容性的保證） |
| `js/google-drive.js` | Google Drive | ❌ 不動 |
| `css/style.css` | 樣式 | ✅ 加批次網格樣式 |
| `js/ui-batch-edit.js` | **新檔案**：批次編輯全部邏輯 | ✅ 新增 |

### 1.1 資料模型（記憶體中）

```js
AppState.backupData = {
  header: { PACKAGE, VERSION_CODE, VERSION_NAME, DATABASE_VERSION },
  tables: { account: [...], transactions: [...], category: [...], payee: [...], currency: [...], ... },
  tableOrder: [ 'account', 'transactions', ... ]  // 序列化時的表格輸出順序
};
```

所有記錄的**所有欄位值都是字串**（parser 不做型別轉換）。金額為「分」的整數字串
（例如 `-4500` = -45.00 元）。`datetime` 為 Unix epoch 毫秒字串。

### 1.2 交易記錄欄位（真實 app 匯出的完整 23 欄）

```
_id, from_account_id, to_account_id, category_id, project_id, location_id, note,
from_amount, to_amount, datetime, accuracy, latitude, longitude, is_template,
status, is_ccard_payment, last_recurrence, payee_id, parent_id, updated_on,
original_currency_id, original_from_amount, parent_account_id
```

**關鍵規則**：編輯既有交易時必須用 `{ ...原記錄, ...變更欄位 }` 合併，
**絕不可整筆重建**，否則會遺失上述未在網格中呈現的欄位（`project_id`、`location_id` 等），
匯回 app 後資料會劣化。

### 1.3 新增交易的最小欄位集（沿用現有 `getTransactionFormData()`，已驗證可匯回 app）

```js
{
  _id:             '<套用時分配，目前 transactions 最大 _id + 1，逐筆遞增>',
  from_account_id: '<帳本 id>',
  to_account_id:   '<轉帳目標 id，非轉帳為 "0">',
  category_id:     '<分類 id，無分類為 "0">',
  from_amount:     '<分，整數字串，支出為負>',
  to_amount:       '<轉帳入帳金額（正），非轉帳為 "0">',
  datetime:        '<Unix 毫秒字串>',
  is_template:     '0',
  status:          '<UR|PN|CL|RC|RS>',
  parent_id:       '0',
  // 以下兩欄「有值才寫入」（維持與現有程式一致；序列化器會跳過空字串）
  note:            '<備註>',       // 僅非空時
  payee_id:        '<收款人 id>'   // 僅非 '0' 時
}
```

### 1.4 交易語意（依現有程式與 backup-file-editing-guide 規則）

| 類型 | from_amount | to_amount | to_account_id |
|------|-------------|-----------|---------------|
| 支出 | 負 | `0` | `0` |
| 收入 | 正 | `0` | `0` |
| 轉帳 | 負（來源扣款） | 正（目標入帳） | 目標帳本 `_id` |
| 分拆父交易 | 總額 | — | — （`category_id = "-1"`，子交易 `parent_id = 父 _id`） |

列表顯示條件：`is_template` 為 0/空 且 `parent_id` 為 0/空 且
（`from_account_id === 帳本id` 或 `to_account_id === 帳本id`），依 `datetime` 降序。

### 1.5 payee 記錄結構（自動建立收款人時使用，已對照真實檔案）

```js
{ _id: '<payee 最大 _id + 1>', title: '<名稱>', last_category_id: '0', updated_on: '0', is_active: '1' }
```

### 1.6 真實資料規模（效能設計依據）

- 交易總數 14,552；**單一帳本最多 1,887 筆**；帳本 85 個；分類 19；收款人 16。
- 狀態值實際分佈：RC 13,702 / UR 653 / CL 195 / PN 2。

---

## 2. 功能規格

### 2.1 進入 / 離開批次模式

- 在帳本面板 header（`.account-header`）的「＋ 新增交易」按鈕左側新增按鈕：
  `<button id="btnBatchEdit" class="btn btn-secondary">⚏ 批次編輯</button>`
- 點擊後：隱藏 `#transactionList` 與 `#btnAddTransaction`，顯示批次容器 `#batchEditContainer`，
  按鈕文字變為「✕ 離開批次編輯」。
- 離開時：若暫存有未套用變更（dirty 列/新增列/刪除列 ≥ 1），先以現有 `App._confirm()` 確認
  「批次編輯有 N 筆未套用的變更，離開將全部捨棄，確定？」；確認後銷毀暫存、還原一般列表。
- **切換帳本 / 匯入新檔 / 下載 / 匯出時的防護**：若批次模式開啟且暫存 dirty，
  一律先跳同樣的確認；取消則中止該操作。實作方式見 §7.2。

### 2.2 網格欄位定義（固定 8 欄，順序固定）

| # | 欄名 | key | 寬度 | 顯示格式 | 可編輯 |
|---|------|-----|------|---------|--------|
| 0 | （列狀態） | `rowFlag` | 36px | `🆕`/`✏️`/`🗑`/`🔒`/空 | ✗ |
| 1 | 日期時間 | `date` | 150px | `YYYY/MM/DD HH:mm` | ✓ |
| 2 | 金額 | `amount` | 110px | 帶正負號小數 2 位，如 `-45.00`、`+43000.00` | ✓ |
| 3 | 備註 | `note` | 彈性 | 原文 | ✓ |
| 4 | 分類 | `category` | 140px | 分類 `title`；無分類=空字串；分拆=`（分拆）` | ✓ |
| 5 | 收款人 | `payee` | 120px | 收款人 `title`；無=空字串 | ✓ |
| 6 | 轉帳帳本 | `transfer` | 150px | 對方帳本 `title`；非轉帳=空字串 | ✓ |
| 7 | 狀態 | `status` | 70px | `UR`/`PN`/`CL`/`RC`/`RS` | ✓ |

**金額正負號語意（以目前帳本視角，含轉帳方向）**：

- `transfer` 欄為空：負數=支出、正數=收入（同現有邏輯）。
- `transfer` 欄有值（帳本 B）：
  - 負數 = 轉出：`from_account_id=目前帳本, to_account_id=B, from_amount=-x, to_amount=+x`
  - 正數 = 轉入：`from_account_id=B, to_account_id=目前帳本, from_amount=-x, to_amount=+x`
  - 亦即**改變金額正負號會交換轉帳方向**（swap from/to）。
- 顯示既有轉帳列時：目前帳本為 from 側 → 顯示 `from_amount`（負）；
  為 to 側 → 顯示 `+to_amount`（正），`transfer` 欄顯示 from 帳本名稱。

### 2.3 唯讀列（rowFlag = 🔒，整列灰底、不可編輯、不可刪除、不可被貼上覆蓋）

以下列在網格中顯示但唯讀：

1. **分拆父交易**：`category_id === '-1'`。（分拆子交易 `parent_id ≠ 0` 依 §1.4 本來就不在列表中）
2. **跨幣別轉帳**：轉帳交易且兩帳本的 `currency_id` 不同，
   或 `Math.abs(parseInt(from_amount)) !== parseInt(to_amount)`（金額不對稱，代表匯率轉換）。
3. `original_currency_id` 存在且不為 `'0'`/空 的交易（原幣別記帳，網格無法呈現雙金額）。

唯讀列在列尾額外提供一顆「✏️」小按鈕，點擊呼叫既有 `App.editTransaction(txId)` 開單筆 Modal
（Modal 儲存後若批次模式仍開啟，重建暫存並重繪網格，未套用的其他暫存變更**保留**——
實作：Modal 儲存路徑在批次模式下改為僅更新該列的 baseline，見 §5.6）。

### 2.4 暫存資料模型（`UIBatchEdit` 內部狀態）

```js
UIBatchEdit = {
  active: false,
  accountId: null,
  rows: [],           // BatchRow[]，既有交易列（依 datetime 降序）+ 新增列（尾端）
  undoStack: [],      // 快照陣列（深拷貝 rows），上限 100
  redoStack: [],
  sel: { r1, c1, r2, c2 },   // 目前選取範圍（含錨點），null = 無選取
  editing: null,      // { r, c } 目前開啟中的儲存格編輯器，null = 無
  ...
}

// BatchRow：
{
  txId: '123' | null,       // null = 新增列
  readonly: false,
  deleted: false,           // 標記刪除（套用時才真正移除）
  cells:    { date, amount, note, category, payee, transfer, status },  // 目前值（字串）
  original: { ... 同上 },   // 進入批次模式時的初始顯示值，用於 dirty 比對；新增列為全空
  errors:   { date?: '錯誤訊息', amount?: ..., ... }                    // 驗證錯誤（欄位 → 訊息）
}
```

- `dirty(row)` 定義：`!row.readonly && (row.deleted || row.txId === null 且任一 cell 非空 || 任一 cell ≠ original)`。
- 網格底部固定一個「新增區」分隔列（顯示「── 以下為新增列 ──」），其下為 `txId === null` 的列。
  初始提供 **1 列空白新增列**；當最後一列任何儲存格被填入時自動追加一列空白列（保持永遠有一列空白）。

### 2.5 儲存格編輯行為

- **單擊**儲存格：選取該格（`sel` 設為單格）。**雙擊或按 Enter / F2 或直接輸入字元**：開啟編輯器。
  下拉欄位（`category`、`payee`、`transfer`、`status`）**單擊即開啟編輯器並展開清單**；Alt+↓ 亦可開啟。
- 編輯器實作：在該 `<td>` 內插入一個 `<input type="text">`。下拉欄位改用自製 combobox
  （WAI-ARIA APG editable combobox with list autocomplete，共用一個浮動 `#batchCombo` listbox，取代原本的 `<datalist>`）：
  - 開啟時列出**全部**選項，目前值反白並捲到可見處；選項多於 8 個時，上方另列本帳本最常用的 5 個。
  - 使用者開始輸入後才篩選（不分大小寫「包含」比對，分類也比對上層路徑），並標示符合文字。
  - ↑↓ / PageUp / PageDown 移動反白；Enter / Tab 採用反白項（僅在有輸入或用方向鍵挑選過時）；Esc 取消。
  - 有原值時清單最上方提供「（清除）」；`payee` 輸入不存在的名稱時提供「＋ 新增收款人」；
    `category` / `transfer` 輸入不存在的值時顯示「找不到」，仍由驗證標示錯誤。
  - 在編輯器中貼上含 Tab / 換行的內容時，改交給網格貼上處理。
- **Enter**：提交編輯，選取移到下一列同欄。**Tab / Shift+Tab**：提交，左右移動。
  **Esc**：取消編輯還原原值。**編輯器失焦**：提交。
- 未在編輯狀態時：**方向鍵**移動選取；**Shift+方向鍵 / Shift+點擊**擴展範圍選取；
  **Ctrl+C** 複製選取範圍；**Ctrl+V** 貼上；**Delete / Backspace** 清空選取範圍內可編輯儲存格
  （清空 `date`/`amount` 會產生驗證錯誤，屬預期行為）；**Ctrl+Z / Ctrl+Y** 復原/重做。
- 每次「提交一格編輯」「貼上」「清空範圍」「刪除列」「新增列」前，將 rows 深拷貝推入 `undoStack`
  並清空 `redoStack`。
- 提交編輯後立即對該列執行 §2.8 驗證並更新該列 rowFlag / 錯誤樣式。

### 2.6 複製（Ctrl+C）

- 將選取矩形範圍的**顯示文字**組成 TSV（欄以 `\t`、列以 `\n` 分隔）寫入剪貼簿
  （`navigator.clipboard.writeText`，失敗時 fallback：建暫存 textarea + `document.execCommand('copy')`）。
- 含 `\t`、`\n` 或 `"` 的儲存格值以 Excel 規則加雙引號包裹（`"` 逸出為 `""`）。

### 2.7 貼上（Ctrl+V）

1. 讀取剪貼簿純文字（監聽 `paste` 事件取 `clipboardData.getData('text/plain')`，
   避免 clipboard API 權限問題）。
2. 以 **Excel 相容 TSV 解析器**解析（必須支援：`"` 包裹欄位內含 `\t`/`\n`/`""` 逸出；
   行尾 `\r\n` 與 `\n` 皆可；最後一列若為空白列則忽略）。
3. 從**目前選取範圍左上角**開始逐格覆蓋：第 i 列第 j 欄的值寫入 `rows[r1+i].cells[欄(c1+j)]`。
   - 超出最右欄（`status`）的資料**捨棄**。
   - 超出既有列數的資料 → 在新增區**自動建立新列**承接。
   - 落在唯讀列上的資料 → **整列跳過不寫入**（該列維持原狀），繼續寫下一列。
   - 落在 rowFlag 欄（c=0）不可能：選取範圍不含第 0 欄（見 §2.5 導覽範圍為 c ∈ [1,7]）。
4. 特例：**只複製一格、選取多格範圍再貼上** → 該值填滿整個選取範圍（Excel 行為）。
5. 貼上後對所有受影響列執行驗證、重繪、更新工具列統計。

### 2.8 儲存格解析與驗證規則（逐欄）

驗證失敗 → `row.errors[key] = 訊息`，儲存格加 `.cell-error` 樣式，title 屬性顯示訊息。

| 欄 | 接受輸入 | 解析規則 | 錯誤條件 |
|----|---------|---------|---------|
| `date` | `YYYY/M/D`、`YYYY-M-D`、`YYYY.M.D`，可加 ` H:mm` 或 ` H:mm:ss`（24 小時制） | 無時間部分 → 補 `12:00:00`；解析為本地時區毫秒。**若儲存格文字 === original.date（未變更），保留原始毫秒值不重算**（避免秒/毫秒精度遺失） | 空值（新增列必填）；無法解析；年份 < 1970 或 > 2100 |
| `amount` | 可含 `+`/`-`、千分位逗號、前後空白，小數最多 2 位 | 去除逗號與空白 → `parseFloat` → `Math.round(x*100)` 得「分」 | 空值（新增列必填）；非數字；等於 0；小數超過 2 位 |
| `note` | 任意文字 | trim；內含換行以空白取代（與序列化器一致） | 無（不會錯） |
| `category` | 分類 `title` 或空 | 空 → `category_id='0'`。非空 → 在 `category` 表中以 **title 完全比對**（trim 後、區分大小寫）找 `_id > 0` 的分類 | 找不到 → `分類「X」不存在`；同名多筆 → `分類「X」有多筆同名，無法識別` |
| `payee` | 收款人 `title` 或空 | 空 → 無收款人。非空 → title 完全比對 payee 表（`_id > 0`）；**找不到不算錯誤**，標記 `pendingNewPayee`，rowFlag 顯示提示，套用時自動建立（§2.10 步驟 3） | 同名多筆 → `收款人「X」有多筆同名` |
| `transfer` | 帳本 `title` 或空 | 空 → 一般交易。非空 → title 完全比對 account 表（含 `is_active='0'` 的帳本也可比對，與現有轉帳資料一致） | 找不到 → `帳本「X」不存在`；同名多筆；等於目前帳本 → `轉帳目標不可為本帳本`；**目標帳本幣別 ≠ 目前帳本幣別** → `跨幣別轉帳請用單筆編輯`（決策 3） |
| `status` | 五代碼之一，不分大小寫，或空 | 空：新增列 → `UR`；既有列 → 維持原值（還原 original 顯示） | 非五代碼之一 |

### 2.9 工具列（`#batchToolbar`，位於網格上方）

```
[＋新增][10 列▾] [🗑 刪除選取列] [↩ 復原] [↪ 重做] ｜ 變更：新增 a・修改 b・刪除 c・錯誤 e ｜ [取消] [✔ 套用變更]
```

- **＋新增**：新增區追加 N 列空白列，N 由旁邊的下拉選單決定（10 / 20 / 50，預設 10）。
- **🗑 刪除選取列**：選取範圍涵蓋的列 → 既有列標記 `deleted=true`（顯示刪除線 + 🗑 flag，
  儲存格變唯讀；再按一次同按鈕可取消標記＝toggle）；新增列直接移除。唯讀列跳過。
- **統計**即時更新；`錯誤 e > 0` 時「套用變更」按鈕 disabled 並顯示 title「請先修正 e 個錯誤」。
- **取消**：等同離開批次模式（含確認）。
- **套用變更**：見 §2.10。

### 2.10 套用變更（提交演算法，順序固定）

1. **全量驗證**：對所有 dirty 列重新執行 §2.8。任何錯誤 → toast「仍有 N 個錯誤」並中止。
2. **差異預覽 Modal**（`#batchDiffModal`）：顯示
   `新增 a 筆交易、修改 b 筆、刪除 c 筆、將自動建立 p 位新收款人：<名稱列表>`，
   附前 20 筆變更的摘要列表（日期/金額/備註，標明 新增/修改/刪除）。按「確定套用」才繼續。
3. **自動建立收款人**：收集所有 `pendingNewPayee` 名稱（去重），依 §1.5 結構逐一 push 進
   `data.tables.payee`（`_id` 從 payee 現有最大值 +1 遞增）。若 `tableOrder` 不含 `'payee'`
   則 push 進 `tableOrder`。建立後把名稱→新 id 記入解析 Map。
4. **刪除**：`data.tables.transactions = txs.filter(t => !deletedIds.has(t._id) && !deletedIds.has(t.parent_id))`
   （連同子交易，與現有 `deleteTransaction` 邏輯一致；實際上被刪列皆非分拆父，但保留此過濾以策安全）。
5. **修改**：對每個 dirty 既有列，由 cells 依 §2.2/§2.8 規則計算欄位變更集
   `{ datetime, from_amount, to_amount, from_account_id, to_account_id, category_id, note, status, payee_id }`，
   以 `txs[idx] = { ...txs[idx], ...changes }` 合併。特別規則：
   - `note` 變更為空字串時：寫入 `''`（序列化器會自動略過該欄）。
   - `payee` 變更為空：`payee_id: '0'`（序列化時保留 `payee_id:0`，與真實檔案一致——真實檔案中
     無收款人的交易 `payee_id:0` 都有輸出）。
   - 轉帳 ↔ 一般 轉換、方向翻轉：依 §2.2 金額語意表完整重寫
     `from_account_id / to_account_id / from_amount / to_amount` 四欄。
6. **新增**：對新增區每個非全空列，依 §1.3 結構建立記錄；`_id` 從 transactions 現有最大值 +1
   逐筆遞增（**在此步驟當下計算**，不可事先快取）；push 進 `data.tables.transactions`。
7. 呼叫 `App._markDirty()`；toast `已套用：新增 a、修改 b、刪除 c`；
   **重建暫存**（以套用後資料重新初始化 rows，undo/redo 清空）並停留在批次模式；
   重繪側邊欄與帳本 header（`App._renderTabBar()` 會更新餘額）。

### 2.11 效能要求

- 網格以單一 `<table>` 渲染，儲存格為純文字 `<td>`（**不預先放 input**），
  只有編輯中的那一格才動態插入 input → 1,887 列 × 8 欄 ≈ 15k 個 td，可接受。
- 事件全部用 **tbody 上的事件委派**（click / dblclick），鍵盤事件掛在網格容器
  （容器設 `tabindex="0"` 以接收鍵盤事件）。
- 驗證/重繪以「列」為單位局部更新（`replaceChild` 單列 `<tr>`），僅貼上大量資料時整表重繪。
- 超過 3,000 列的帳本：整表重繪時以 `requestAnimationFrame` 分批（每批 500 列）append。

---

## 3. UI 規格

### 3.1 index.html 變更

1. `.account-header` 內、`#btnAddTransaction` 前加 `#btnBatchEdit`（見 §2.1）。
2. `#transactionList` 之後加：

```html
<div id="batchEditContainer" class="batch-edit-container" hidden>
  <div id="batchToolbar" class="batch-toolbar">
    <span class="batch-add-group">
      <button id="btnBatchAddRows" class="btn btn-sm btn-secondary">＋ 新增</button>
      <select id="batchAddCount" class="batch-add-count">
        <option value="10" selected>10 列</option><option value="20">20 列</option><option value="50">50 列</option>
      </select>
    </span>
    <button id="btnBatchDeleteRows" class="btn btn-sm btn-secondary">🗑 刪除選取列</button>
    <button id="btnBatchUndo" class="btn btn-sm btn-secondary" disabled>↩ 復原</button>
    <button id="btnBatchRedo" class="btn btn-sm btn-secondary" disabled>↪ 重做</button>
    <span id="batchStats" class="batch-stats"></span>
    <span class="batch-toolbar-spacer"></span>
    <button id="btnBatchCancel" class="btn btn-sm btn-secondary">取消</button>
    <button id="btnBatchApply" class="btn btn-sm btn-primary">✔ 套用變更</button>
  </div>
  <div id="batchGridWrap" class="batch-grid-wrap" tabindex="0">
    <table id="batchGrid" class="batch-grid"></table>
  </div>
</div>
```

3. 在既有 Modal 區塊後加 `#batchDiffModal`（結構複製既有 `confirmDialog` 的
   modal/backdrop/dialog/header/body/footer 模式；body 內 `#batchDiffSummary` + `#batchDiffList`；
   footer 兩顆按鈕 `#batchDiffCancel`「取消」、`#batchDiffOk`「確定套用」）。
4. `</body>` 前、`app.js` **之前**加 `<script src="js/ui-batch-edit.js"></script>`
   （`app.js` 需引用 `UIBatchEdit`）。

### 3.2 CSS 類別（加入 style.css，沿用既有色票變數）

| 類別 | 樣式重點 |
|------|---------|
| `.batch-grid` | `border-collapse: collapse; table-layout: fixed; width: 100%; font-size: 13px` |
| `.batch-grid td, th` | `border: 1px solid #d0d7de; padding: 2px 6px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis` |
| `.batch-grid thead th` | sticky top、既有表頭深藍底白字 |
| `.cell-selected` | 選取範圍：淡藍底 `rgba(31,111,235,.15)`；錨點格加 2px 藍框 |
| `.cell-dirty` | 已變更：淡黃底 `#fff8dc` |
| `.cell-error` | 錯誤：淡紅底 `#ffe0e0` + 紅色虛線下框 |
| `.row-new td` | 新增列：淡綠底 `#f0fff0` |
| `.row-deleted td` | 刪除線 + 灰字 |
| `.row-readonly td` | 灰底 `#f5f5f5` + 灰字 |
| `.cell-editor` | 編輯 input：`width:100%; border:none; outline:2px solid var(--primary,#1f6feb); font:inherit; padding:1px 4px` |
| `.batch-toolbar` | flex、gap 8px、sticky top、白底、底部 1px 分隔線 |
| 金額格 | 沿用既有 `.income`（綠）/ `.expense`（紅）配色，靠右對齊 |

### 3.3 文案（zh-TW，集中為 `UIBatchEdit.MSG` 常數物件）

所有 toast / 確認訊息 / 錯誤訊息字串集中定義，內容依本規格各節文字。

---

## 4. `js/ui-batch-edit.js` 模組結構（公開介面固定，內部可增私有方法）

```js
const UIBatchEdit = {
  active: false,
  // ── 生命週期 ──
  enter(accountId),        // 建 rows（含解析 Map 快取）、渲染、綁事件
  exit(force = false),     // force=true 跳過確認；回傳 boolean 是否真的離開
  isDirty(),               // 是否有未套用變更（供 App 防護用）
  refreshBaseline(txId),   // 唯讀列經 Modal 編輯後，更新該列 baseline（§2.3）
  // ── 資料 ──
  _buildRows(), _rowFromTx(tx), _emptyRow(),
  _validateRow(row), _parseDate(str), _parseAmount(str),
  _resolveCategory(title), _resolvePayee(title), _resolveAccount(title),
  _formatDate(ms), _formatAmount(cents),
  // ── 剪貼簿 ──
  _parseTSV(text),         // 回傳 string[][]，Excel 引號規則
  _toTSV(rect),            // string[][] → TSV
  _handlePaste(e), _handleCopy(),
  // ── 編輯/選取/undo ──
  _openEditor(r, c), _commitEditor(), _cancelEditor(),
  _moveSel(dr, dc, extend), _clearSelectedCells(),
  _pushUndo(), _undo(), _redo(),
  // ── 套用 ──
  _computeDiff(),          // 回傳 { adds:[], mods:[], dels:[], newPayees:[] }
  _apply(),                // §2.10 全流程
  // ── 渲染 ──
  _renderGrid(), _renderRow(r), _updateToolbar(),
  // ── 測試 ──
  _selfTest()              // §6.1，回傳 { pass, fail, messages }
};
```

`_parseDate` / `_parseAmount` / `_parseTSV` / `_resolveXxx` 必須為**純函式風格**
（除 resolve 依賴 `AppState.backupData` 外不碰 DOM），以便 `_selfTest()` 直接呼叫。

---

## 5. app.js / ui-transaction.js 整合點

### 5.1 `App._bindEvents()` 追加

```js
document.getElementById('btnBatchEdit').addEventListener('click', () => this.toggleBatchEdit());
```

### 5.2 新增 `App.toggleBatchEdit()`

進入：`UIBatchEdit.enter(AppState.currentAccountId)`；離開：`UIBatchEdit.exit()`；
依 `UIBatchEdit.active` 切換 `#transactionList` / `#batchEditContainer` / `#btnAddTransaction` 的
hidden 與 `#btnBatchEdit` 文字。

### 5.3 `App.switchAccount()` 加防護（開頭）

```js
if (UIBatchEdit.active && UIBatchEdit.isDirty()) {
  const ok = await this._confirm(MSG…);  // switchAccount 改為 async
  if (!ok) return;
}
if (UIBatchEdit.active) UIBatchEdit.exit(true);
```

（`ui-tabs.js` 呼叫 `App.switchAccount` 處無需改動——async 化不影響呼叫端。）

### 5.4 `_loadData()` / `signOut()` 開頭：若批次模式開啟，`UIBatchEdit.exit(true)` 強制離開。

### 5.5 `downloadLocalFile()` / `exportToGoogleDrive()` 開頭：批次 dirty 時 `_confirm`
「批次編輯有未套用的變更，將不會包含在匯出檔中，仍要繼續？」。

### 5.6 `App.saveTransaction()` 尾端：若 `UIBatchEdit.active`，呼叫
`UIBatchEdit.refreshBaseline(編輯的 txId)` 且**不要**呼叫 `_renderAccountPanel()`
改為 `UIBatchEdit._renderGrid()`（保留使用者其他暫存變更）。

### 5.7 `beforeunload` 條件改為 `AppState.isDirty || (UIBatchEdit.active && UIBatchEdit.isDirty())`。

---

## 6. 測試計畫（實作完成後必須全部執行）

### 6.1 內建自我測試 `UIBatchEdit._selfTest()`

純邏輯單元測試（console 執行，回傳統計），至少涵蓋：

1. `_parseDate`：`'2026/7/31'` → 當日 12:00 毫秒；`'2026-07-31 14:30'`；`'2026.7.31 9:05:30'`；
   `'abc'` → null；`'13/45/99'` → null。
2. `_parseAmount`：`'-45'`→-4500；`'+1,234.56'`→123456；`'0'`→null(錯誤)；`'1.234'`→null；`'12.3'`→1230。
3. `_parseTSV`：`'a\tb\nc\td'` → 2×2；`'"x\ty"\tz'` → `[['x\ty','z']]`；`'"a""b"\tc\r\n'` → `[['a"b','c']]`。
4. `_toTSV` 與 `_parseTSV` 互為反函式（round-trip）。
5. `_formatAmount(-4500)` → `'-45.00'`；`_formatDate` 與 `_parseDate` round-trip（分鐘精度）。

### 6.2 整合測試（以 `reference/20260731_163015_291.backup` 手動/瀏覽器自動化執行）

啟動方式：`python -m http.server` 或任何靜態伺服器於專案根目錄，瀏覽器開 `index.html`，
「上傳 .backup」載入 reference 檔。

| # | 步驟 | 預期結果 |
|---|------|---------|
| T1 | 選有 1,887 筆的帳本（`_id:7`）→ 進入批次編輯 | 網格 1 秒內完成渲染；列數 = 原列表列數 + 新增區 1 空白列 |
| T2 | 雙擊備註格改字 → Enter | 該格變黃（dirty）、統計「修改 1」 |
| T3 | 在新增區貼上 3 列 TSV：`2026/07/01\t-100\t測試A\t\t\t\tUR`… | 產生 3 筆新增列（綠底）、自動補一列空白列、統計「新增 3」 |
| T4 | 貼入不存在的分類名 | 該格紅底、套用鈕 disabled、title 顯示錯誤訊息 |
| T5 | 貼入不存在的收款人名 | 不算錯誤；套用時差異預覽顯示「將自動建立 1 位新收款人」 |
| T6 | 選 5 列 → 刪除選取列 → 套用 | 差異預覽刪除 5；套用後列表少 5 筆、帳本餘額即時更新、側邊欄餘額同步 |
| T7 | 轉帳測試：新增列填 `transfer`=其他同幣別帳本、金額 -500 → 套用 | 兩個帳本各自的列表/餘額正確（來源 -500、目標 +500）；到目標帳本檢查該筆顯示「←」轉入 |
| T8 | 金額改成 +500（轉入方向）→ 套用 | from/to 交換正確 |
| T9 | 分拆交易列（帳本 `_id:15` 有 `category_id:-1` 的交易） | 顯示 🔒 唯讀，無法編輯/刪除/貼上覆蓋；列尾 ✏️ 可開 Modal |
| T10 | Ctrl+Z / Ctrl+Y 連續操作 | 逐步復原/重做，統計同步 |
| T11 | 有未套用變更時切換帳本 / 點「取消」 | 出現確認對話框；取消則留在原地 |
| T12 | 套用後「下載 .backup」 | 無驗證警告（或僅原檔既有警告）；下載成功 |

### 6.3 Round-trip 格式驗證（最關鍵，保證 Financisto 相容）

1. 載入 reference 檔 → **不做任何批次編輯** → 下載 → 在 console 以
   `BackupParser.parse()` 重新解析下載檔，比對 `transactions` 筆數與逐筆欄位
   與原始解析結果一致（`total_amount` 允許因重算而異）。
2. 載入 → 批次新增 2 筆（一般 + 轉帳）、修改 1 筆備註、刪除 1 筆 → 套用 → 下載 →
   重新解析，驗證：
   - 新增筆 `_id` 為原最大值 +1、+2，欄位集合符合 §1.3；
   - 被修改筆**其餘 20 個欄位原值完整保留**（如 `project_id`、`last_recurrence`、`updated_on`）；
   - 被刪筆與其子交易不存在；
   - header 4 行原樣（`PACKAGE:tw.tib.financisto` / `DATABASE_VERSION:243`）；
   - `validateBackupData()` 對新檔回傳的警告不多於對原檔的警告。
3. 檔案可用 gzip 開啟（magic bytes `1f 8b`）。

---

## 7. 驗收標準

1. §6.1 自我測試全數通過（`UIBatchEdit._selfTest()` fail = 0）。
2. §6.2 T1–T12 全數通過。
3. §6.3 round-trip 驗證全數通過。
4. 未修改 `backup-parser.js`、`google-drive.js`、`ui-tabs.js`。
5. 無新增第三方相依；`index.html` 外部資源仍僅 pako CDN。
6. 一般（非批次）模式所有既有功能行為不變。

---

## 附錄 A：狀態代碼

| 代碼 | 意義（Financisto） |
|------|------|
| UR | 未對帳（預設） |
| PN | 待處理 |
| CL | 已清算 |
| RC | 已對帳 |
| RS | 已還原 |

## 附錄 B：已知非目標（本期不做）

- 跨幣別轉帳、分拆交易的批次編輯（唯讀 + 單筆 Modal 代替）
- 網格內排序/篩選/欄位隱藏
- 範本/排程交易（`is_template ≠ 0`）的顯示與編輯
- 自動建立「分類」（Nested Set Model 重算風險，明確排除）
- 虛擬捲動（實測 1,887 列直接渲染已達標，僅保留 §2.11 分批渲染備援）
