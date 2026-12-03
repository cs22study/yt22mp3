# 開發交接與測試驗證紀錄 (HANDOFF_LOG)

## 1. 模組完成清單 (Hub-and-Spoke)

| 模組 | 檔案路徑 | 功能說明 | 狀態 |
| :--- | :--- | :--- | :--- |
| **Shared Core** | `shared/validation.js` | YouTube 網址白名單解析、原片名檔名清理、XSS 轉義、CSV 公式注入防護、CC 授權分類 | 已完成並通過測試 |
| **Cloud Hub (GAS)** | `gas/Security.gs`, `gas/Storage.gs`, `gas/Code.gs`, `gas/Index.html`, `gas/appsscript.json`, `gas/.clasp.json.example` | Google 白名單帳號鎖定、加鹽 SHA-256 雲端密碼驗證、YouTube Data API v3 / oEmbed 檢查、Sheets 軟刪除、Drive CSV 備份、本機 Spoke 橋接 UI | 已完成並通過沙盒模擬測試 |
| **Local Spoke** | `local-app/storage.js`, `local-app/media-engine.js`, `local-app/server.js`, `local-app/public/index.html` | 本機 `127.0.0.1:3456` 無廣告工作站、CSRF Token 保護、`yt-dlp`/`ffmpeg` 安全呼叫、本機 JSONL + UTF-8 BOM CSV 記錄檔、實體檔案軟刪除與復原 | 已完成並通過整合測試 |
| **Automated Tests** | `tests/validation.test.js`, `tests/storage-and-server.test.js`, `tests/gas-backend.test.js` | 12 項自動化單元與整合測試（涵蓋資安防禦、檔名保留、軟刪除復原、HTTP API、GAS vm 沙盒） | **12/12 全部通過** |

## 2. 實際測試執行結果

執行指令：
```powershell
node --test tests/*.test.js
```
結果：`tests 12 | pass 12 | fail 0`（不依賴外部網路與真實系統安裝，採用可控 Mock 驗證邏輯）。

## 3. 使用者首次啟動與測試步驟

### 啟動本機工作站（推薦先測這個 UI）
1. 若電腦尚未安裝免費開源轉檔工具，請先於 PowerShell 執行：
   ```powershell
   winget install yt-dlp.yt-dlp Gyan.FFmpeg
   ```
2. 啟動本機 APP 伺服器：
   ```powershell
   node local-app/server.js
   ```
3. 瀏覽器開啟 `http://127.0.0.1:3456` 即可使用無廣告介面進行影片授權解析、MP4/MP3 下載（保留原片名）、檢視本機記錄檔 (`local-app/logs/yt22mp3-history.csv`) 與測試軟刪除/復原。

### 部署至 Google Apps Script (選用 Cloud Hub)
1. 將 `gas/.clasp.json.example` 複製為專案根目錄 `.clasp.json` 並填入 `scriptId`。
2. 執行 `cmd /c clasp push` 推送至 Apps Script。
3. 在 Apps Script 編輯器執行一次 `initializeSecurityProperties("您的強密碼", "allowed@gmail.com", "SHEET_ID", "DRIVE_FOLDER_ID", "YOUTUBE_API_KEY")` 完成雲端密碼與白名單 ID 鎖定。
4. 部署為網頁應用程式 (`Web App`) 即可從雲端開啟使用。
