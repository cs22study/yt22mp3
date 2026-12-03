# 架構評估與設計原理 — yt22mp3 轉檔APP

## 1. 網路與 GitHub 開源方案調研結論

針對「免費、無廣告、可下載 YouTube 無限制版權影片 (Creative Commons) 為 MP4 並轉檔為 MP3、保留原影片名稱」之需求，目前 GitHub 與開源社群主要有三類成熟方案：

| 方案類型 | 代表專案 | 優點 | 限制與風險 |
| :--- | :--- | :--- | :--- |
| **CLI 核心引擎** | `yt-dlp` + `FFmpeg` | 支援度最高、可讀取完整 `license` 欄位判斷是否為 Creative Commons、可原生保留 `%(title)s` 原片名與內嵌 ID3 標籤 | 需在本機或伺服器執行二進位檔，無內建網頁界面 |
| **自架 Web UI** | `marcopeocchi/yt-dlp-web-ui` (Go)、`ywegel/yt-dlp-webui` (Rust)、`imputnet/cobalt` (Node/Svelte) | 無廣告、介面現代化、可在內網/Docker 執行 | 公開的 Cobalt 節點常遭 YouTube 限流；純前端無法自行拆解串流 |
| **純雲端 / 靜態網頁** | 純 GAS `UrlFetchApp` 或純 GitHub Pages | 免安裝本機工具 | **技術不可行**：GAS `UrlFetchApp` 單次上限 50MB、執行上限 6 分鐘、無 FFmpeg 且雲端共享 IP 常被 YouTube 回傳 403；純 GitHub Pages 受限瀏覽器 CORS 無法跨網域抓取影音串流 |

---

## 2. 成品部署比較：GitHub vs Google GAS

| 評估維度 | GitHub (GitHub Pages / Repo) | Google Apps Script (GAS Web App) | 本專案建議策略 (**雙軌 Hub-and-Spoke**) |
| :--- | :--- | :--- | :--- |
| **託管費用** | 免費 | 免費 | **零花費** |
| **身份驗證與資安** | 僅靜態檔案，無內建 Google 帳號白名單或後端密碼驗證 | 內建 Google 帳號驗證 (`Session.getActiveUser`) + `PropertiesService` 雲端密碼雜湊比對 + Google Sheets/Drive 整合 | **GAS 當 Cloud Hub** (帳密保護、雲端紀錄、Drive 備份)；**GitHub 管理原始碼與版控** |
| **實際 MP4/MP3 轉檔** | 純靜態網頁無法轉檔 (CORS 限制) | 無法直接執行 FFmpeg 與大檔下載 (50MB/6分鐘限制) | **本機 Node.js Spoke (`127.0.0.1:3456`)** 呼叫 `yt-dlp` + `ffmpeg`，無 50MB 限制且使用家用 IP 不易被封鎖 |
| **本機記錄檔** | 瀏覽器沙盒受限，無法自動寫入固定磁碟目錄 | 寫在雲端 Sheets，無法直接自動寫本機硬碟 | 本機 Spoke 直接寫入 `local-app/logs/yt22mp3-history.jsonl` 與 UTF-8 BOM CSV |

---

## 3. 本專案的設計原理 (Design Principles)

1. **Hub-and-Spoke 分層架構**：
   - **Cloud Hub (`gas/`)**：負責 Google 帳號白名單、加鹽 SHA-256 雲端密碼驗證、YouTube Data API v3 (`status.license === 'creativeCommon'`) 版權檢查、Google Sheets 任務與軟刪除紀錄、Google Drive CSV 備份。
   - **Local Spoke (`local-app/`)**：負責在 `127.0.0.1:3456` 提供零廣告本機網頁操作介面，透過安全的 `child_process.spawn(..., { shell: false })` 呼叫 `yt-dlp` 與 `ffmpeg` 完成實際下載與 MP3 轉檔，並把媒體與記錄檔留在本機。
   - **Shared Core (`shared/validation.js`)**：統一 URL 白名單解析、原片名安全清理、XSS 轉義與 CSV 公式注入防護，避免兩端邏輯不一致。
2. **嚴格保留原片名與防衝突設計**：
   - 讀取 YouTube `title` 後經過 `sanitizeFilename` 處理：完整保留繁體中文、英數與空白，僅替換 Windows 禁用字元 (`<>:"/\|?*`)、移除控制字元與 `..` 路徑穿越序列、阻擋 Windows 保留裝置名 (`CON`, `NUL` 等)，並限制長度。若檔名重複則自動遞增 `(2)`、`(3)`，絕不覆蓋舊檔。
3. **授權狀態標示與選用嚴格版權閘門**：
   - 依使用者個人設備離線使用需求，預設放寬為個人離線自用模式（顯示影片授權狀態但不強制阻擋）；若有公開商用或嚴格無版權篩選需求，可隨時於介面勾選「嚴格無限制版權模式 (`strictCcOnly`)」只允許 Creative Commons 影片下載。

---

## 4. 可討論加入的實用進階功能點子

供專案負責人於下一階段評估是否納入：
1. **CC-only 內建關鍵字搜尋器**：在介面直接透過 YouTube Data API `videoLicense=creativeCommon` 搜尋可商用/無版權素材與音效，不必先去 YouTube 網頁翻找。
2. **MP3 自動寫入封面與 ID3 標籤**：轉成 MP3 時自動嵌入影片縮圖封面、頻道名稱 (Artist) 與原片名 (Title)，方便放進手機或車用音響播放。
3. **播放清單批次佇列與進度條 (SSE)**：貼入 CC 播放清單後自動逐筆解析並顯示即時下載百分比進度。
4. **檔案自動同步至 Google Drive 白名單資料夾**：對於小於 50MB 的 MP3 音訊，提供一鍵自動上傳至雲端硬碟跨裝置收聽。
5. **YouTube 章節自動切割成多首 MP3**：若影片為合輯且含時間軸章節 (Chapters)，依章節自動切檔並保留各段標題。
