# yt22mp3 轉檔APP (Hub-and-Spoke Architecture)

零花費、無廣告、資安強化之 YouTube 無限制版權 (Creative Commons) MP4 下載與 MP3 轉檔系統，完整保留原影片名稱並支援本機記錄檔與軟刪除復原機制。

## 系統架構

- **Cloud Hub (`gas/`)**：Google Apps Script Web App，提供 Google 帳號白名單鎖定、伺服端加鹽 SHA-256 密碼比對、YouTube Data API v3 授權檢查、Google Sheets 任務資料庫與軟刪除、Google Drive「檔案存取區」上傳/瀏覽/軟刪除復原。
- **Local Spoke (`local-app/`)**：零外部 npm 依賴的 Node.js 本機工作站 (`http://127.0.0.1:3456`)，以安全陣列參數 (`shell: false`) 呼叫 `yt-dlp` 與 `ffmpeg`，保留原影片檔名，同步寫入本機 JSONL 與 UTF-8 BOM CSV 記錄檔，並支援實體檔案軟刪除 (`trash/`) 與復原。
- **Shared Validation (`shared/validation.js`)**：前後端共用 YouTube 官方網址白名單檢查、檔名安全清理、XSS 轉義與 CSV 公式注入防護。

## 快速啟動

### 1. 本機工作站
```powershell
winget install yt-dlp.yt-dlp Gyan.FFmpeg
node local-app/server.js
```
瀏覽器開啟 `http://127.0.0.1:3456`。

### 2. 自動化測試
```powershell
node --test tests/*.test.js
```

詳細說明請參閱 [USER_MANUAL.md](docs/USER_MANUAL.md)（日常使用與重開機操作手冊）、[ARCHITECTURE_EVALUATION.md](docs/ARCHITECTURE_EVALUATION.md)、[SECURITY_AND_RECOVERY.md](docs/SECURITY_AND_RECOVERY.md)、[HANDOFF_LOG.md](docs/HANDOFF_LOG.md) 與 [TODO_LIST.md](docs/TODO_LIST.md)。
