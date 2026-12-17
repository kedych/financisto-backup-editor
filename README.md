# Financisto Backup Editor

純前端（SPA）Web App，讓你直接在瀏覽器中：

1. 從 Google Drive 匯入 Financisto `.backup` 備份檔案
2. 視覺化瀏覽與編輯各帳本的交易紀錄
3. 匯出回 Google Drive，讓 Financisto Android App 可直接還原

---

## 目錄結構

```
financisto-backup-editor/
├── index.html              # 主頁面（所有功能入口）
├── css/
│   └── style.css           # Material Design 風格樣式
├── js/
│   ├── icons.js            # 線條 SVG 圖示（[data-icon] 自動填入）
│   ├── backup-parser.js    # .backup 解析 & 序列化（含 GZip）
│   ├── google-drive.js     # Google Drive API v3 + OAuth 2.0
│   ├── ui-tabs.js          # 帳本分頁 UI
│   ├── ui-transaction.js   # 交易列表 & 新增/編輯 Modal
│   ├── ui-reports.js       # 統計報表（依期間/分類/收款人…、期間趨勢、餘額）
│   └── app.js              # 主程式邏輯 & 狀態管理
└── README.md               # 本文件
```

---

## 快速開始

### 步驟一：設定 Google OAuth Client ID

1. 前往 [Google Cloud Console](https://console.cloud.google.com/)
2. 建立或選擇一個專案
3. 啟用 **Google Drive API**（APIs & Services → Library → Google Drive API）
4. 建立 OAuth 2.0 憑證：
   - 前往 **APIs & Services → Credentials**
   - 點擊「+ CREATE CREDENTIALS」→「OAuth client ID」
   - 應用程式類型選「**Web application**」
   - 名稱：`Financisto Backup Editor`（或任意名稱）
   - **Authorized JavaScript origins**（本地開發）：
     ```
     http://localhost
     http://localhost:8080
     http://127.0.0.1:8080
     ```
   - **Authorized redirect URIs**：與上方相同（GIS 不需要 redirect URI，但填入以防萬一）
   - 點擊「Create」，複製產生的 **Client ID**

5. 開啟 `js/google-drive.js`，將第一行的佔位符替換為你的 Client ID：

   ```javascript
   const GOOGLE_CLIENT_ID = '你的-client-id.apps.googleusercontent.com';
   ```

6. 在 [Google Cloud Console → OAuth consent screen](https://console.cloud.google.com/apis/credentials/consent) 設定同意畫面：
   - 新增測試使用者（若應用程式尚未發布）
   - Scopes 確認有 `drive.file` 和 `userinfo.profile`

### 步驟二：本機執行

由於 OAuth 需要正式的 HTTP 來源（不能直接用 `file://`），請用任一簡易 HTTP 伺服器啟動：

**方法 A：Python**
```bash
cd financisto-backup-editor
python -m http.server 8080
# 瀏覽器開啟 http://localhost:8080
```

**方法 B：Node.js（npx）**
```bash
cd financisto-backup-editor
npx serve . -p 8080
# 瀏覽器開啟 http://localhost:8080
```

**方法 C：VS Code Live Server 擴充套件**
- 安裝 "Live Server" 擴充套件
- 對 `index.html` 右鍵 → Open with Live Server

---

## 功能說明

### 匯入備份

- **從 Google Drive 匯入**：登入後點擊按鈕，自動列出 Drive 中的 `.backup` 檔案
- **從本機匯入**：在匯入對話框底部選擇本機 `.backup` 檔案
- 自動偵測 GZip 壓縮（magic bytes `1f 8b`）並解壓

### 編輯功能

| 功能 | 說明 |
|------|------|
| 帳本分頁 | 每個帳本一個 Tab，即時顯示餘額 |
| 右鍵 Tab | 可編輯或刪除帳本 |
| 新增帳本 | 點擊 Tab 列右側「＋」按鈕 |
| 新增交易 | 支援支出/收入/轉帳三種類型 |
| 編輯交易 | 點擊交易列的 ✏️ 按鈕 |
| 刪除交易 | 點擊 🗑️ 按鈕，分拆父交易會連同子交易一起刪除 |
| 分拆交易 | 點擊 📂 展開/收合子交易（僅可查看，無法新增/編輯） |

### 匯出備份

1. 點擊「匯出至 Google Drive」
2. 自動執行資料完整性驗證（警告為非阻擋性）
3. 選擇覆蓋原檔或另存新檔
4. 自動 GZip 壓縮後上傳

---

## 金額規格（backup-file-editing-guide.md）

- 所有金額以**整數**儲存，實際值 = 整數 ÷ 100
  - 例：`-15000` = 支出 NT$ 150.00
- 支出：`from_amount` 為**負數**
- 收入：`from_amount` 為**正數**
- 轉帳：`from_amount` 為負（來源扣款），`to_amount` 為正（目標入帳）

---

## 帳本類型

| 值 | 說明 |
|----|------|
| `CASH` | 現金 |
| `BANK` | 銀行帳戶 |
| `DEBIT_CARD` | 簽帳卡 |
| `CREDIT_CARD` | 信用卡 |
| `ELECTRONIC` | 電子支付（舊版 PAYPAL 還原後會自動轉換為此類型） |
| `ASSET` | 資產 |
| `LIABILITY` | 負債 |
| `OTHER` | 其他 |

---

## 技術細節

| 項目 | 說明 |
|------|------|
| 前端框架 | 純 Vanilla JavaScript（無框架依賴） |
| GZip 函式庫 | [pako](https://github.com/nodeca/pako) v2.1.0（CDN） |
| OAuth | Google Identity Services（GIS）Token Client |
| Drive API | Google Drive API v3（multipart upload） |
| 備份格式 | UTF-8 純文字 + GZip，符合 Financisto `FullDatabaseImport` |

---

## 注意事項

1. **不需後端**：所有操作在瀏覽器完成，僅需 Google Cloud 的 Client ID
2. **drive.file scope**：App 只能存取「它自己建立或使用者明確選擇的檔案」，不會讀取整個 Drive
3. **備份相容性**：序列化輸出可被 Financisto Android App 正確還原
4. **`account.total_amount`**：匯出前自動更新，但還原後 Financisto 也會重新計算
5. **分拆交易**：可以顯示和刪除，但新增/編輯不在本 App 範圍內

---

## 開發者說明

### .backup 格式規格

```
PACKAGE:tw.tib.financisto1
VERSION_CODE:126
VERSION_NAME:1.8.3
DATABASE_VERSION:238
#START
$ENTITY:表名
欄位1:值1
欄位2:值2
$$
#END
```

- 第一個冒號分割 key:value（值中可含冒號）
- 空值欄位省略（不寫入）
- `_id <= 0` 的記錄不輸出（還原時也會跳過）
- 無 `_id` 欄位的表格（`category_attribute`、`transaction_attribute` 等）全部輸出

### 備份表格順序

```
account → attributes → category_attribute → transaction_attribute →
budget → category → currency → locations → project → transactions →
payee → ccard_closing_date → sms_template → split → currency_exchange_rate
```

---

*此工具依據 financisto-webapp-prompt.md 和 backup-file-editing-guide.md 開發*
