# 開發工作記錄與待辦清單 (TODO_LIST) — yt22mp3 轉檔APP

> 最後更新時間：2026-12-03（Asia/Taipei）  
> 目前部署版本：GAS Web App `@10` / GitHub `cs22study/yt22mp3` (`main`)

---

## 一、 已完成項目 (Done)

- [x] **系統架構設計與安全基礎**
  - 建立 Hub-and-Spoke 雙軌架構（GAS Cloud Hub + 本機 Node.js Spoke `127.0.0.1:3456`）。
  - 完成 Google 帳號白名單、加鹽 SHA-256 密碼雜湊比對、本機隨機 `X-YT22-Token` 與 Origin CORS 白名單。
- [x] **Windows 管理批次檔與工具偵測**
  - 完成 `start-local.bat`、`stop-local.bat`、`restart-local.bat`（強制 UTF-8、自動刷新 WinGet PATH）。
  - `resolveBinaryPath` 支援自動搜尋 WinGet 安裝目錄內的 `yt-dlp` 與 `ffmpeg`。
- [x] **UI 步驟導引、分類快選與個人離線自用模式**
  - Step 1~4 視覺色彩分區與步驟進度提示、即時下載/FFmpeg 轉檔進度條（含 96%+ FFmpeg 階段計時）。
  - 可點選分類標籤（國語流行、韓語流行、日語流行、西洋流行、陸劇音樂、韓劇音樂、日劇音樂、動漫音樂、綜合影音）自動置於檔名前方。
  - 放寬預設為個人設備離線自用模式，保留可勾選之「嚴格無限制版權 (CC BY) 模式」。
- [x] **檔案處理、繁體轉換與時區格式**
  - 內嵌安全資料夾瀏覽器與 Windows 原生資料夾選擇視窗，並支援記憶下載目錄。
  - 完成後支援一鍵「開啟檔案所在位置」、本機播放器開啟、網頁內嵌播放器（HTTP Range `206` 串流）。
  - 離線簡體轉繁體（`shared/s2t.js` / `gas/S2T.gs`），解析顯示與存檔檔名自動轉繁體。
  - Google Sheets 與本機紀錄全面改為 `Asia/Taipei` (UTC+8) 時間格式，支援手動改檔名及下載前自由勾選是否「同步上傳雲端 / 同步紀錄」。
  - 自動識別並剝離 YouTube 網址 `&list=` / `&index=` / `&start_radio=` 播放清單參數。
- [x] **YouTube 反機器人阻擋提示與選用 `cookies.txt` 進階選項 (`@10`)**
  - 修正 `yt-dlp` 子程序 Windows CP950 編碼亂碼（設定 `PYTHONUTF8=1`、`PYTHONIOENCODING=utf-8`）。
  - 新增 `formatYtDlpError` 清楚回報「Sign in to confirm you're not a bot」驗證阻擋（絕不自動繞過或破解）。
  - 在 `local-app/storage.js`、`local-app/media-engine.js`、`local-app/server.js`、本機工作站及 GAS Cloud Hub 的 Step 1 新增預設收合「自訂本機 `cookies.txt`」進階選項（支援網頁匯入託管、手動指定本機路徑、即時開關、一鍵停用並清除，全程純本機儲存不上雲）。
  - 完成 25 項自動化單元與整合測試（`node --test tests/*.test.js` 全數 `25/25` 通過）。

---

## 二、 進行中 / 使用者端驗證項目 (Pending Verification)

- [ ] **待使用者實際驗證**：
  1. 待 IP 冷卻解除或於瀏覽器確認 YouTube 登入狀態後，重新測試 Step 2 解析與 Step 3 下載轉檔。
  2. 如需啟用 `cookies.txt` 進階選項：於 Step 1 展開「🔑 進階驗證選項（選用）：自訂本機 cookies.txt」，匯入從自己瀏覽器匯出的 Netscape 格式 `cookies.txt`（僅存於本機 `127.0.0.1`，不進雲端），測試是否可穩定通過個人帳號驗證。
  3. 重新整理 GAS 雲端網頁確認已套用 `@10` 版本畫面，並視需要從本機工作站複製最新配對 Token。

---

## 三、 後續可討論擴充清單 (Backlog)

- [ ] CC-only 內建關鍵字搜尋器（串接 YouTube Data API `videoLicense=creativeCommon`）
- [ ] MP3 自動寫入縮圖封面 (`--embed-thumbnail`)
- [ ] YouTube 合輯章節 (Chapters) 自動切割為多首獨立 MP3
- [ ] 多筆網址排程佇列（Queue）循序下載與轉檔
