# 開發工作記錄與待辦清單 (TODO_LIST) — yt22mp3 轉檔APP

> 最後更新時間：2026-12-03（Asia/Taipei）  
> 目前部署版本：GAS Web App `@11` / GitHub `cs22study/yt22mp3` (`main`)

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
- [x] **無黑框背景執行、檔案總管開啟強化與突破 25MB 雲端上傳 (`@11`)**
  - **做法 A 無感背景化**：新增 `start-local-silent.vbs`、`enable-autostart.bat`、`disable-autostart.bat`，並更新 `start-local.bat` / `restart-local.bat` 預設改以無黑框背景常駐執行（保留 `--console` 除錯選項），執行日誌輸出至 `local-app/logs/server-stdout.log`。
  - **改善網頁呼叫檔案總管**：將 `openShellImpl` (`reveal` / `openDir`) 改為透過 `-EncodedCommand` 呼叫 Windows `Shell.Application` COM + Win32 `AllowSetForegroundWindow` / `SetForegroundWindow`，支援含中文、逗號與表情符號檔名並強制將視窗拉至前景；同步修正 `defaultPickWindowsFolder` 視窗前景鎖定問題，並於 Step 1 新增「📂 開啟目前資料夾」按鈕 (`POST /api/settings/open-folder`)。
  - **突破 25MB 雲端上傳限制**：於 `gas/Storage.gs` 新增 `prepareDriveResumableUpload`（支援大檔授權至鎖定 `ALLOWED_DRIVE_FOLDER_ID`，上限 1GB），於 `local-app/server.js` 開放 `Range` CORS 標頭，並在 `gas/Index.html` 實作 Google Drive v3 **4 MiB 分塊斷點續傳**，超過 15MB 之大型 MP3 / MP4（如 86MB–123MB 長音樂檔）皆可自動同步或手動分段上傳並顯示即時百分比。
  - 完成 26 項自動化單元與整合測試（`node --test tests/*.test.js` 全數 `26/26` 通過）。
- [x] **Windows `.bat` CRLF 編碼與開機使用手冊 (`docs/USER_MANUAL.md`)**
  - 修正所有 `.bat` / `.vbs` 檔原為 Unix `LF` 換行搭配 `chcp 65001` 導致 `cmd.exe` 位元偏移錯亂的致命錯誤，全面轉為 Windows `CRLF`（無 BOM）並新增 `.gitattributes` 鎖定 `eol=crlf`。
  - 移除 `restart-local.bat` 內會於重新導向輸入時報錯的 `timeout`，實測 `cmd /c "restart-local.bat --nopause /noopen"` 與 PowerShell `.\restart-local.bat --nopause /noopen` 皆成功啟動並通過 `/api/bootstrap` 檢查。
  - 建立完整日常與重開機操作手冊 `docs/USER_MANUAL.md`。

---

## 二、 進行中 / 使用者端驗證項目 (Pending Verification)

- [ ] **待使用者實際驗證**：
  1. 重新整理 GAS 雲端網頁（確認已載入 `@11` 版本）或本機 `http://127.0.0.1:3456`，測試 Step 1「📂 開啟目前資料夾」、Step 3 完成後「📂 開啟檔案所在位置」與「改用 Windows 原生視窗」。
  2. 測試上傳大於 25MB 的 MP3（例如現有 86MB / 123MB 檔案）至 Drive「檔案存取區」，確認分塊續傳百分比與完成顯示正常。
  3. 雙擊 `start-local.bat`（或 `enable-autostart.bat`）確認無黑框背景服務啟動與關閉 (`stop-local.bat`) 體驗符合預期。

---

## 三、 後續可討論擴充清單 (Backlog)

- [ ] CC-only 內建關鍵字搜尋器（串接 YouTube Data API `videoLicense=creativeCommon`）
- [ ] MP3 自動寫入縮圖封面 (`--embed-thumbnail`)
- [ ] YouTube 合輯章節 (Chapters) 自動切割為多首獨立 MP3
- [ ] 多筆網址排程佇列（Queue）循序下載與轉檔
