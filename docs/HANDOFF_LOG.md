# 開發交接與測試驗證紀錄 (HANDOFF_LOG)

## 1. 模組完成清單 (Hub-and-Spoke)

| 模組 | 檔案路徑 | 功能說明 | 狀態 |
| :--- | :--- | :--- | :--- |
| **Shared Core** | `shared/validation.js`, `shared/s2t.js` | YouTube 網址白名單解析、離線簡體轉繁體 (`S2T`)、分類前綴與原片名檔名清理、XSS 轉義、CSV 公式注入防護、台北時間轉換 | 已完成並通過測試 |
| **Cloud Hub (GAS)** | `gas/S2T.gs`, `gas/Security.gs`, `gas/Storage.gs`, `gas/Code.gs`, `gas/Index.html`, `gas/appsscript.json`, `gas/.clasp.json.example` | Google 白名單帳號鎖定、加鹽 SHA-256 雲端密碼驗證、簡體轉繁體片名、YouTube Data API v3 / oEmbed 檢查、Sheets 軟刪除、Drive 檔案存取區（支援 >25MB 大檔分塊斷點續傳）與 CSV 備份 | 已完成並通過沙盒模擬測試 |
| **Local Spoke** | `local-app/storage.js`, `local-app/media-engine.js`, `local-app/server.js`, `local-app/public/index.html` | 本機 `127.0.0.1:3456` 無廣告工作站、無黑框背景啟動 (`start-local-silent.vbs`)、CSRF Token 與 CORS Range 保護、`yt-dlp`/`ffmpeg` UTF-8 環境變數與安全呼叫、Win32 `Shell.Application` 前景開啟/選取資料夾、內嵌資料夾瀏覽器、選用本機 `cookies.txt` 驗證選項、本機記錄檔與實體檔案軟刪除/復原 | 已完成並通過整合測試 |
| **Automated Tests** | `tests/validation.test.js`, `tests/storage-and-server.test.js`, `tests/gas-backend.test.js` | 26 項自動化單元與整合測試（含 `&list=` 播放清單參數剝離、離線簡轉繁 `S2T`、分類前綴、台北時間轉換、自訂下載資料夾、Range 串流播放與 CORS 標頭、開啟資料夾/播放器 API、Drive 大檔續傳授權、選用 `cookies.txt` 安全驗證、GAS vm 沙盒） | **26/26 全部通過** |

## 2. 雲端與 GitHub 資源綁定清單

- **GitHub Repository**：`https://github.com/cs22study/yt22mp3`（已合併 `LICENSE` 並推送 `main`）
- **Cloud Hub 資料夾 (GAS 與資料庫試算表)**：`1tDRFvA7Jwwu14PE7HMet_BFWKQdQHmWD`
- **Apps Script 專案 ID (clasp 已綁定並推送 6 檔)**：`1UwAYQYYIILX7jwrSS_Pg8wiB2U0XuKuL4DVVMYKNeKuVF8mcGg-0KA3I`
- **已部署 Web App ID (@11)**：`AKfycbweQBnnjppvetqE5ixZCtuhjFRvkr86ot9vEOkFuAc2d0SR9fyIcIF9ySE33e-6Sxby`
- **設備端上傳檔案存取區資料夾**：`1iU_XerS3G0Cr29nMV3YqyWaOifCS79Lg`

## 3. 實際測試執行結果

執行指令：
```powershell
node --test tests/*.test.js
```
結果：`tests 26 | pass 26 | fail 0`（單元/整合測試採用可控 Mock；另於本機實測 `http://127.0.0.1:3456/api/bootstrap`、`/api/fs/browse` 與 `Shell.Application` 含表情符號檔名解析確認運作正常）。

## 4. 待辦追蹤與安全說明

- 完整開發待辦清單與進度追蹤請見 [TODO_LIST.md](TODO_LIST.md)。
- 資安防護與還原細節（含本機 `cookies.txt` 絕不上雲原則）請見 [SECURITY_AND_RECOVERY.md](SECURITY_AND_RECOVERY.md)。

## 4. 使用者首次啟動與測試步驟

### 啟動 / 關閉 / 重啟本機工作站（推薦先測這個 UI）
1. 若電腦尚未安裝免費開源轉檔工具，請先於 PowerShell 執行：
   ```powershell
   winget install yt-dlp.yt-dlp Gyan.FFmpeg
   ```
2. 本機批次管理檔案位於專案根目錄：
   - **啟動**：雙擊 `start-local.bat`（自動刷新 Windows `PATH` 並開啟 `http://127.0.0.1:3456`）
   - **關閉**：雙擊 `stop-local.bat`（安全檢查 Port `3456` 僅關閉 `node.exe`）
   - **重啟**：雙擊 `restart-local.bat`（先關閉再重新啟動本機工作站）
3. 瀏覽器開啟 `http://127.0.0.1:3456` 即可使用無廣告介面進行影片授權解析、MP4/MP3 下載（保留原片名）、檢視本機記錄檔 (`local-app/logs/yt22mp3-history.csv`) 與測試軟刪除/復原。

### 部署至 Google Apps Script (Cloud Hub)
1. 專案根目錄 `.clasp.json` 已透過 `clasp` 綁定至目標資料夾 (`1tDRFvA7Jwwu14PE7HMet_BFWKQdQHmWD`) 並推送程式碼（`.clasp.json` 已列於 `.gitignore` 不會上傳至 GitHub）。
2. 開啟 Apps Script 編輯器，執行一次 `bootstrapCloudEnvironment("您的強密碼", "cs22study@gmail.com", "選填_YOUTUBE_API_KEY")`，系統將自動在 `1tDRFvA7Jwwu14PE7HMet_BFWKQdQHmWD` 建立並鎖定 `yt22mp3_轉檔資料庫` 試算表 ID，同時鎖定 `1iU_XerS3G0Cr29nMV3YqyWaOifCS79Lg` 作為設備端「檔案存取區」。
3. 部署為網頁應用程式 (`Web App`) 即可從雲端開啟使用，並在「3. 設備端檔案上傳 & Drive 檔案存取區」直接上傳與管理檔案。
