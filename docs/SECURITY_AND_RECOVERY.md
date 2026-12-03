# 資安防護與隨時復原機制 — yt22mp3 轉檔APP

## 1. 資安防護清單 (原則 2)

| 威脅類型 | 本專案實作防護 | 對應檔案 |
| :--- | :--- | :--- |
| **XSS 跨站腳本攻擊** | 嚴禁以 `innerHTML` 拼接影片標題或使用者輸入；全面改用 `document.createElement` + `textContent`，後端並備有 `escapeHtml` 與嚴格 `Content-Security-Policy` 標頭。 | `local-app/public/index.html`, `gas/Index.html`, `shared/validation.js` |
| **敏感密碼外洩** | 密碼不寫在程式碼與前端 HTML；GAS 端使用 `Utilities.getUuid()` 產生隨機鹽值並以 `SHA-256` 雜湊存入 `ScriptProperties`，驗證採固定時間比對 (`constantTimeEqual_`) 並核發短期 `CacheService` Token。 | `gas/Security.gs` |
| **白名單鎖定 ID** | `ALLOWED_USER_EMAILS` 鎖定可登入 Google 帳號；`ALLOWED_SPREADSHEET_ID` 與 `ALLOWED_DRIVE_FOLDER_ID` 鎖定唯一存取的雲端表單與資料夾。 | `gas/Security.gs`, `gas/Storage.gs` |
| **本機 CSRF / 惡意網頁掃埠** | 本機伺服器僅綁定 `127.0.0.1`（不對外網開放），所有 API 請求強制檢查 `Origin` 白名單與隨機產生的 `X-YT22-Token`（`crypto.timingSafeEqual` 驗證）；跨來源 `/api/bootstrap` 絕不回傳 Token。 | `local-app/server.js` |
| **指令注入 (Command Injection)** | 呼叫 `yt-dlp` 與 `ffmpeg` 全面使用 `spawn(bin, args, { shell: false })` 陣列傳參，且 YouTube 網址須先通過官方網域白名單與 11 碼 Video ID 正規驗證。 | `local-app/media-engine.js`, `shared/validation.js` |
| **路徑穿越 (Path Traversal)** | 所有寫入、軟刪除與下載檔案路徑皆經 `resolveInsideDir` 檢查，確保無法跳脫 `downloads/` 或 `trash/`。 | `local-app/storage.js` |
| **試算表公式注入 (CSV Injection)** | 寫入 Google Sheets 與匯出本機/雲端 CSV 時，對 `=`, `+`, `-`, `@` 開頭字串加上單引號 `'` 前綴。 | `shared/validation.js`, `gas/Security.gs` |
| **敏感 Cookie 憑證保護** | 選用本機 `cookies.txt` 僅由使用者手動選檔或指定路徑，`local-app/config.json` 與 `local-app/cookies/` 皆列於 `.gitignore`；檔案內容絕不上傳 Google Apps Script/Drive 或寫入 log，API 只回傳脫敏狀態；提供 Netscape 格式驗證、系統目錄/非 `.txt` 阻擋與一鍵「停用並清除」。 | `local-app/storage.js`, `local-app/server.js`, `.gitignore` |

## 2. 隨時可復原機制 (原則 3)

### A. 軟刪除 (Soft Delete)
- **本機端**：執行「軟刪除」時，系統將紀錄標記為 `isDeleted: true`、`status: 'soft_deleted'`，並將實體 `.mp4`/`.mp3` 檔案移入 `local-app/trash/<recordId>__<filename>`。至「軟刪除資源回收桶」分頁點擊 **復原**，即可將檔案與紀錄完整還原。
- **GAS 雲端端**：執行「軟刪除」時，只更新第 14~16 欄 (`is_deleted = TRUE`, `deleted_at`, `deleted_by`)，永遠不刪除 Google Sheets 原始列。

### B. Git 與 clasp 雙向版控
- **Git 本機版控**：每次模組完成與驗證通過皆建立 Git commit；`.gitignore` 已排除 `.clasp.json`、`.local-token`、`config.json`、`downloads/`、`trash/`、`logs/`、`cookies/`、`*cookies*.txt` 與任何 `.env` 金鑰檔。
- **clasp 雙向同步**（Windows PowerShell 若封鎖 `.ps1`，請使用 `cmd /c clasp ...`）：
  1. 複製 `gas/.clasp.json.example` 為 `.clasp.json` 並填入實際 Apps Script ID。
  2. `cmd /c clasp login`
  3. `cmd /c clasp push`（上傳本機 `gas/` 至雲端）或 `cmd /c clasp pull`（拉回雲端修改）。
