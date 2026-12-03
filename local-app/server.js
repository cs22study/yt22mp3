'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const {
  parseYouTubeUrl,
  validateConversionOptions
} = require('../shared/validation');
const { LocalStorage } = require('./storage');
const { MediaEngine, runProcess } = require('./media-engine');

const DEFAULT_PORT = Number(process.env.PORT || 3456);
const DEFAULT_HOST = '127.0.0.1';

function loadOrCreateLocalToken(tokenFilePath) {
  if (fs.existsSync(tokenFilePath)) {
    const existing = fs.readFileSync(tokenFilePath, 'utf8').trim();
    if (/^[a-f0-9]{32,128}$/i.test(existing)) {
      return existing;
    }
  }
  const created = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(tokenFilePath, created + '\n', { encoding: 'utf8', mode: 0o600 });
  return created;
}

function timingSafeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isAllowedOrigin(originHeader, port) {
  if (!originHeader) return true; // Direct navigation or same-origin non-CORS request
  let parsed;
  try {
    parsed = new URL(originHeader);
  } catch (_e) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal = (host === '127.0.0.1' || host === 'localhost') &&
    (parsed.protocol === 'http:') &&
    (String(parsed.port || '80') === String(port));
  if (isLocal) return true;

  // Optional explicitly allowed Google Apps Script origins for Hub-and-Spoke pairing
  const isGas = parsed.protocol === 'https:' &&
    (host === 'script.google.com' || host.endsWith('.googleusercontent.com'));
  return isGas;
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('請求內容超過大小限制'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_e) {
        reject(new Error('JSON 格式錯誤'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function applySecurityHeaders(res, originHeader, port) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https://i.ytimg.com https://img.youtube.com data:; media-src 'self'; connect-src 'self' http://127.0.0.1:* http://localhost:*; frame-ancestors 'none';"
  );

  if (originHeader && isAllowedOrigin(originHeader, port)) {
    res.setHeader('Access-Control-Allow-Origin', originHeader);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-YT22-Token, Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    res.setHeader('Vary', 'Origin');
  }
}

function createApp(options = {}) {
  const baseDir = options.baseDir || __dirname;
  const port = options.port || DEFAULT_PORT;
  const tokenFilePath = options.tokenFilePath || path.join(baseDir, '.local-token');
  const apiToken = options.apiToken || loadOrCreateLocalToken(tokenFilePath);
  const storage = options.storage || new LocalStorage(baseDir);
  const mediaEngine = options.mediaEngine || new MediaEngine(options.engineOptions);
  const publicDir = path.join(__dirname, 'public');
  const sharedDir = path.resolve(__dirname, '..', 'shared');
  const jobs = new Map();

  function runPowerShellSta(psScript, envVars = {}, timeoutMs = 15000) {
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    return new Promise((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand', encoded],
        {
          shell: false,
          windowsHide: true,
          env: { ...process.env, ...envVars }
        }
      );
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          child.kill('SIGTERM');
          reject(new Error('Windows 視窗操作逾時'));
        }
      }, timeoutMs);
      child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
      child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
      child.on('error', (err) => {
        clearTimeout(timer);
        if (!settled) { settled = true; reject(err); }
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          if (code !== 0 && stderr.trim()) {
            reject(new Error(stderr.trim().slice(0, 200)));
          } else {
            resolve(stdout.trim());
          }
        }
      });
    });
  }

  async function defaultPickWindowsFolder(initialDir) {
    if (process.platform !== 'win32') {
      throw new Error('原生資料夾視窗僅支援 Windows 系統，請直接輸入資料夾路徑');
    }
    const script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
      'Add-Type -AssemblyName System.Windows.Forms;',
      '$fgSig = \'[DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int dwProcessId); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);\';',
      '$fg = Add-Type -MemberDefinition $fgSig -Name Win32PickFg -Namespace YT22 -PassThru;',
      '$fg::AllowSetForegroundWindow(-1) | Out-Null;',
      '$owner = New-Object System.Windows.Forms.Form;',
      '$owner.TopMost = $true;',
      '$owner.ShowInTaskbar = $true;',
      '$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow;',
      '$owner.Opacity = 0.01;',
      '$owner.Width = 2; $owner.Height = 2;',
      '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen;',
      '$owner.Show(); $owner.Activate();',
      '$fg::SetForegroundWindow($owner.Handle) | Out-Null;',
      '$dlg = New-Object System.Windows.Forms.OpenFileDialog;',
      '$dlg.Title = "請進入目標資料夾後按「開啟」確認選擇";',
      '$dlg.ValidateNames = $false;',
      '$dlg.CheckFileExists = $false;',
      '$dlg.CheckPathExists = $true;',
      '$dlg.FileName = "選擇此資料夾";',
      'if ($env:YT22_INIT_DIR -and (Test-Path -LiteralPath $env:YT22_INIT_DIR)) { $dlg.InitialDirectory = $env:YT22_INIT_DIR }',
      'if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output ([System.IO.Path]::GetDirectoryName($dlg.FileName)) }',
      '$owner.Close(); $owner.Dispose();'
    ].join('\n');
    return runPowerShellSta(script, { YT22_INIT_DIR: initialDir || '' }, 120000);
  }

  const pickFolderImpl = options.folderPicker || defaultPickWindowsFolder;
  const openShellImpl = options.shellOpener || (async (action, targetPath) => {
    if (process.platform !== 'win32') {
      throw new Error('開啟檔案總管/本機播放器僅支援 Windows 系統');
    }
    if (typeof targetPath !== 'string' || !targetPath.trim()) {
      throw new Error('無效的檔案或資料夾路徑');
    }

    if (action === 'reveal' || action === 'openDir') {
      const script = [
        '$fgSig = \'[DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int dwProcessId); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);\';',
        '$fg = Add-Type -MemberDefinition $fgSig -Name Win32ExpFg -Namespace YT22 -PassThru;',
        '$fg::AllowSetForegroundWindow(-1) | Out-Null;',
        '$target = $env:YT22_TARGET_PATH;',
        '$isDir = ($env:YT22_ACTION -eq "openDir");',
        '$dir = if ($isDir) { $target } else { [System.IO.Path]::GetDirectoryName($target) };',
        '$name = if ($isDir) { "" } else { [System.IO.Path]::GetFileName($target) };',
        '$shell = New-Object -ComObject Shell.Application;',
        '$shell.Open($dir);',
        'Start-Sleep -Milliseconds 350;',
        '$normDir = $dir.TrimEnd("\\");',
        'foreach ($w in $shell.Windows()) {',
        '  try {',
        '    if ($w.Document -and $w.Document.Folder -and $w.Document.Folder.Self.Path.TrimEnd("\\") -ieq $normDir) {',
        '      if (-not $isDir -and $name) {',
        '        $item = $w.Document.Folder.ParseName($name);',
        '        if ($item) { $w.Document.SelectItem($item, 29) }',
        '      }',
        '      $hwnd = [IntPtr]$w.HWND;',
        '      $fg::ShowWindow($hwnd, 9) | Out-Null;',
        '      $fg::SetForegroundWindow($hwnd) | Out-Null;',
        '      break;',
        '    }',
        '  } catch {}',
        '}'
      ].join('\n');
      await runPowerShellSta(script, { YT22_TARGET_PATH: targetPath, YT22_ACTION: action }, 15000);
      return;
    }

    const child = spawn('explorer.exe', [targetPath], {
      shell: false,
      detached: true,
      stdio: 'ignore'
    });
    child.unref();
  });

  async function prepareDownloadRequest(body) {
    const parsed = parseYouTubeUrl(body.url);
    if (!parsed.valid) {
      return { status: 400, error: parsed.error };
    }
    const optCheck = validateConversionOptions(body.format, body.quality);
    if (!optCheck.valid) {
      return { status: 400, error: optCheck.error };
    }
    let activeCookies;
    try {
      activeCookies = storage.getActiveCookiesPath();
    } catch (err) {
      return { status: 400, error: err.message };
    }
    const video = await mediaEngine.inspectVideo(parsed.canonicalUrl, parsed.videoId, {
      cookiesPath: activeCookies.filePath
    });
    const strictCcOnly = body.strictCcOnly === true;
    if (strictCcOnly && !video.isCreativeCommons) {
      return {
        status: 403,
        error: `嚴格版權模式已阻擋下載：此影片授權為「${video.licenseLabel}」，非 Creative Commons 無限制授權。`
      };
    }

    const category = typeof body.category === 'string' && body.category.trim()
      ? body.category.trim().slice(0, 30)
      : '無分類';
    const customFilename = typeof body.customFilename === 'string' ? body.customFilename.trim() : '';
    const targetDir = typeof body.downloadDir === 'string' && body.downloadDir.trim()
      ? body.downloadDir.trim()
      : '';

    const resolvedTarget = storage.resolveUniqueDownloadPath(video.title, video.videoId, optCheck.format, {
      category,
      customFilename,
      targetDir
    });

    return {
      ok: true,
      parsed,
      optCheck,
      video,
      strictCcOnly,
      category,
      resolvedTarget,
      cookiesPath: activeCookies.filePath
    };
  }

  function sanitizeJobView(job) {
    return {
      jobId: job.jobId,
      status: job.status,
      phase: job.phase,
      percent: job.percent,
      speed: job.speed,
      eta: job.eta,
      message: job.message,
      filename: job.filename,
      format: job.format,
      quality: job.quality,
      video: job.video,
      record: job.record,
      error: job.error,
      convertingStartedAt: job.convertingStartedAt || null,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt
    };
  }

  function pruneOldJobs() {
    if (jobs.size <= 50) return;
    for (const [id, j] of jobs.entries()) {
      if (j.status !== 'running' && j.status !== 'pending') {
        jobs.delete(id);
        if (jobs.size <= 40) break;
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    const originHeader = req.headers.origin || '';
    applySecurityHeaders(res, originHeader, port);

    if (originHeader && !isAllowedOrigin(originHeader, port)) {
      sendJson(res, 403, { ok: false, error: '來源 Origin 不在安全白名單內' });
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url, `http://127.0.0.1:${port}`);
    const pathname = reqUrl.pathname;

    try {
      // Static UI & shared validation script
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && (pathname === '/shared/validation.js' || pathname === '/shared/s2t.js')) {
        const jsFile = pathname === '/shared/s2t.js' ? 's2t.js' : 'validation.js';
        const js = fs.readFileSync(path.join(sharedDir, jsFile), 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(js);
        return;
      }

      // Same-origin local UI bootstrap returns the local pairing token ONLY when not cross-origin
      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        const isCrossOrigin = originHeader && !originHeader.startsWith(`http://127.0.0.1:${port}`) && !originHeader.startsWith(`http://localhost:${port}`);
        const diagnostics = await mediaEngine.checkDiagnostics();
        sendJson(res, 200, {
          ok: true,
          mode: 'local',
          localToken: isCrossOrigin ? undefined : apiToken,
          requiresManualToken: Boolean(isCrossOrigin),
          diagnostics,
          downloadSettings: storage.getDownloadSettings(),
          cookiesSettings: storage.getCookiesSettings(),
          paths: {
            downloadsDir: storage.downloadsDir,
            jsonlPath: storage.jsonlPath,
            csvPath: storage.csvPath
          }
        });
        return;
      }

      // All other /api/* routes require valid X-YT22-Token
      if (pathname.startsWith('/api/')) {
        const providedToken = req.headers['x-yt22-token'] || reqUrl.searchParams.get('token') || '';
        if (!timingSafeTokenEqual(String(providedToken), apiToken)) {
          sendJson(res, 401, { ok: false, error: '無效或缺少本機安全配對 Token (X-YT22-Token)' });
          return;
        }
      }

      if (req.method === 'GET' && pathname === '/api/diagnostics') {
        const diagnostics = await mediaEngine.checkDiagnostics();
        sendJson(res, 200, { ok: true, diagnostics });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/logs') {
        const includeDeleted = reqUrl.searchParams.get('includeDeleted') === 'true';
        const items = storage.listRecords(includeDeleted);
        sendJson(res, 200, { ok: true, items });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/logs/csv') {
        const csvData = fs.readFileSync(storage.csvPath);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="yt22mp3-history.csv"'
        });
        res.end(csvData);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/settings') {
        sendJson(res, 200, {
          ok: true,
          downloadSettings: storage.getDownloadSettings(),
          cookiesSettings: storage.getCookiesSettings()
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/settings/cookies') {
        try {
          const body = await readJsonBody(req, 2 * 1024 * 1024);
          const action = String(body.action || '').trim();
          let cookiesSettings;
          if (action === 'upload') {
            cookiesSettings = storage.uploadCookiesContent(body.content);
          } else if (action === 'setPath') {
            cookiesSettings = storage.setCookiesFilePath(body.filePath);
          } else if (action === 'toggle') {
            cookiesSettings = storage.toggleCookiesEnabled(body.enabled);
          } else if (action === 'clear') {
            cookiesSettings = storage.clearCookiesSettings();
          } else {
            sendJson(res, 400, { ok: false, error: '不支援的 Cookie 設定操作' });
            return;
          }
          sendJson(res, 200, { ok: true, cookiesSettings });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/fs/browse') {
        const targetDir = reqUrl.searchParams.get('dir') || '';
        const browse = storage.browseDirectories(targetDir);
        sendJson(res, 200, { ok: true, browse });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/settings/download-dir') {
        const body = await readJsonBody(req);
        const downloadSettings = body.resetToDefault
          ? storage.resetDownloadDir()
          : storage.setDownloadDir(body.downloadDir, body.remember !== false);
        sendJson(res, 200, { ok: true, downloadSettings });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/settings/pick-folder') {
        const body = await readJsonBody(req);
        const chosen = await pickFolderImpl(storage.downloadsDir);
        if (!chosen) {
          sendJson(res, 200, { ok: true, cancelled: true, downloadSettings: storage.getDownloadSettings() });
          return;
        }
        const downloadSettings = storage.setDownloadDir(chosen, body.remember !== false);
        sendJson(res, 200, { ok: true, cancelled: false, downloadSettings });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/settings/open-folder') {
        await openShellImpl('openDir', storage.downloadsDir);
        sendJson(res, 200, { ok: true, dirPath: storage.downloadsDir });
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/file/')) {
        const recordId = pathname.slice('/api/file/'.length);
        const record = storage.getRecordById(recordId);
        const safePath = storage.resolveExistingRecordFile(record);
        if (!safePath) {
          sendJson(res, 404, { ok: false, error: '找不到可下載或播放的本機檔案' });
          return;
        }
        const stat = fs.statSync(safePath);
        const mimeType = record.format === 'mp3' ? 'audio/mpeg' : 'video/mp4';
        const isInline = reqUrl.searchParams.get('inline') === '1';
        const encodedName = encodeURIComponent(record.sanitizedFilename || path.basename(safePath));
        const disposition = isInline ? 'inline' : `attachment; filename*=UTF-8''${encodedName}`;
        const rangeHeader = req.headers.range;

        if (rangeHeader) {
          const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
          if (match) {
            const start = match[1] ? parseInt(match[1], 10) : 0;
            const end = match[2] ? Math.min(parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
            if (start >= stat.size || start > end) {
              res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
              res.end();
              return;
            }
            res.writeHead(206, {
              'Content-Range': `bytes ${start}-${end}/${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': (end - start) + 1,
              'Content-Type': mimeType,
              'Content-Disposition': disposition
            });
            fs.createReadStream(safePath, { start, end }).pipe(res);
            return;
          }
        }

        res.writeHead(200, {
          'Content-Type': mimeType,
          'Content-Length': stat.size,
          'Accept-Ranges': 'bytes',
          'Content-Disposition': disposition
        });
        fs.createReadStream(safePath).pipe(res);
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/file-base64/')) {
        const recordId = pathname.slice('/api/file-base64/'.length);
        const record = storage.getRecordById(recordId);
        const safePath = storage.resolveExistingRecordFile(record);
        if (!safePath) {
          sendJson(res, 404, { ok: false, error: '找不到可讀取的本機檔案' });
          return;
        }
        const stat = fs.statSync(safePath);
        if (stat.size > 25 * 1024 * 1024) {
          sendJson(res, 413, { ok: false, error: '檔案超過 25MB，請直接手動拖曳上傳至 Google Drive 檔案存取區' });
          return;
        }
        const buf = fs.readFileSync(safePath);
        sendJson(res, 200, {
          ok: true,
          filename: record.sanitizedFilename || path.basename(safePath),
          ext: record.format,
          sizeBytes: stat.size,
          base64Data: buf.toString('base64')
        });
        return;
      }

      if (req.method === 'POST' && pathname.startsWith('/api/files/') && pathname.endsWith('/reveal')) {
        const recordId = pathname.slice('/api/files/'.length, -'/reveal'.length);
        const record = storage.getRecordById(recordId);
        const safePath = storage.resolveExistingRecordFile(record);
        if (!safePath) {
          sendJson(res, 404, { ok: false, error: '找不到本機檔案' });
          return;
        }
        await openShellImpl('reveal', safePath);
        sendJson(res, 200, { ok: true, filePath: safePath });
        return;
      }

      if (req.method === 'POST' && pathname.startsWith('/api/files/') && pathname.endsWith('/open')) {
        const recordId = pathname.slice('/api/files/'.length, -'/open'.length);
        const record = storage.getRecordById(recordId);
        const safePath = storage.resolveExistingRecordFile(record);
        if (!safePath) {
          sendJson(res, 404, { ok: false, error: '找不到本機檔案' });
          return;
        }
        await openShellImpl('open', safePath);
        sendJson(res, 200, { ok: true, filePath: safePath });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/inspect') {
        const body = await readJsonBody(req);
        const parsed = parseYouTubeUrl(body.url);
        if (!parsed.valid) {
          sendJson(res, 400, { ok: false, error: parsed.error });
          return;
        }
        let activeCookies;
        try {
          activeCookies = storage.getActiveCookiesPath();
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message });
          return;
        }
        const video = await mediaEngine.inspectVideo(parsed.canonicalUrl, parsed.videoId, {
          cookiesPath: activeCookies.filePath
        });
        sendJson(res, 200, { ok: true, video });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/download') {
        const body = await readJsonBody(req);
        const prep = await prepareDownloadRequest(body);
        if (!prep.ok) {
          sendJson(res, prep.status, { ok: false, error: prep.error });
          return;
        }

        const dlResult = await mediaEngine.downloadMedia({
          canonicalUrl: prep.parsed.canonicalUrl,
          format: prep.optCheck.format,
          quality: prep.optCheck.quality,
          targetFilePath: prep.resolvedTarget.fullPath,
          cookiesPath: prep.cookiesPath
        });

        const record = storage.addRecord({
          videoId: prep.video.videoId,
          canonicalUrl: prep.parsed.canonicalUrl,
          category: prep.category,
          originalTitle: prep.video.title,
          sanitizedFilename: prep.resolvedTarget.filename,
          format: prep.optCheck.format,
          quality: prep.optCheck.quality,
          licenseCode: prep.video.licenseCode,
          licenseLabel: prep.video.licenseLabel,
          status: 'completed',
          fileSizeBytes: dlResult.fileSizeBytes,
          filePath: dlResult.filePath,
          notes: prep.strictCcOnly ? 'CC verified' : 'Personal offline use'
        });

        sendJson(res, 200, { ok: true, record, video: prep.video });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/jobs') {
        const body = await readJsonBody(req);
        const prep = await prepareDownloadRequest(body);
        if (!prep.ok) {
          sendJson(res, prep.status, { ok: false, error: prep.error });
          return;
        }

        pruneOldJobs();
        const jobId = crypto.randomUUID();
        const job = {
          jobId,
          status: 'running',
          phase: 'starting',
          percent: 1,
          speed: '',
          eta: '',
          message: '正在啟動下載引擎...',
          filename: prep.resolvedTarget.filename,
          format: prep.optCheck.format,
          quality: prep.optCheck.quality,
          video: prep.video,
          record: null,
          error: '',
          child: null,
          cancelled: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        jobs.set(jobId, job);

        mediaEngine.downloadMedia({
          canonicalUrl: prep.parsed.canonicalUrl,
          format: prep.optCheck.format,
          quality: prep.optCheck.quality,
          targetFilePath: prep.resolvedTarget.fullPath,
          cookiesPath: prep.cookiesPath,
          onSpawn: (child) => {
            job.child = child;
          },
          onProgress: (p) => {
            if (job.cancelled) return;
            job.phase = p.phase;
            if (p.phase === 'converting' && !job.convertingStartedAt) {
              job.convertingStartedAt = Date.now();
            }
            job.percent = p.percent;
            job.speed = p.speed;
            job.eta = p.eta;
            job.message = p.message;
            job.updatedAt = new Date().toISOString();
          }
        }).then((dlResult) => {
          if (job.cancelled) return;
          const record = storage.addRecord({
            videoId: prep.video.videoId,
            canonicalUrl: prep.parsed.canonicalUrl,
            category: prep.category,
            originalTitle: prep.video.title,
            sanitizedFilename: prep.resolvedTarget.filename,
            format: prep.optCheck.format,
            quality: prep.optCheck.quality,
            licenseCode: prep.video.licenseCode,
            licenseLabel: prep.video.licenseLabel,
            status: 'completed',
            fileSizeBytes: dlResult.fileSizeBytes,
            filePath: dlResult.filePath,
            notes: prep.strictCcOnly ? 'CC verified' : 'Personal offline use'
          });
          job.status = 'completed';
          job.phase = 'completed';
          job.percent = 100;
          job.speed = '';
          job.eta = '';
          job.message = '下載與轉檔完成！';
          job.record = record;
          job.child = null;
          job.updatedAt = new Date().toISOString();
        }).catch((err) => {
          if (job.cancelled) return;
          job.status = 'failed';
          job.phase = 'failed';
          job.error = err.message || '下載/轉檔失敗';
          job.message = job.error;
          job.child = null;
          job.updatedAt = new Date().toISOString();
        });

        sendJson(res, 200, { ok: true, job: sanitizeJobView(job) });
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/jobs/')) {
        const jobId = pathname.slice('/api/jobs/'.length);
        const job = jobs.get(jobId);
        if (!job) {
          sendJson(res, 404, { ok: false, error: '找不到指定的轉檔任務' });
          return;
        }
        sendJson(res, 200, { ok: true, job: sanitizeJobView(job) });
        return;
      }

      if (req.method === 'POST' && pathname.startsWith('/api/jobs/') && pathname.endsWith('/cancel')) {
        const jobId = pathname.slice('/api/jobs/'.length, -'/cancel'.length);
        const job = jobs.get(jobId);
        if (!job) {
          sendJson(res, 404, { ok: false, error: '找不到指定的轉檔任務' });
          return;
        }
        job.cancelled = true;
        job.status = 'cancelled';
        job.phase = 'cancelled';
        job.message = '使用者已取消此任務';
        job.updatedAt = new Date().toISOString();
        if (job.child && !job.child.killed) {
          job.child.kill('SIGTERM');
        }
        sendJson(res, 200, { ok: true, job: sanitizeJobView(job) });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/soft-delete') {
        const body = await readJsonBody(req);
        const record = storage.softDeleteRecord(body.recordId);
        sendJson(res, 200, { ok: true, record });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/restore') {
        const body = await readJsonBody(req);
        const record = storage.restoreRecord(body.recordId);
        sendJson(res, 200, { ok: true, record });
        return;
      }

      sendJson(res, 404, { ok: false, error: '找不到指定的 API 路徑' });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message || '伺服器內部錯誤' });
    }
  });

  return {
    server,
    storage,
    mediaEngine,
    apiToken,
    listen(listenPort = port) {
      return new Promise((resolve) => {
        server.listen(listenPort, DEFAULT_HOST, () => {
          const addr = server.address();
          resolve({ host: DEFAULT_HOST, port: addr.port, token: apiToken });
        });
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  };
}

if (require.main === module) {
  const app = createApp();
  app.listen().then(({ host, port, token }) => {
    console.log('====================================================');
    console.log(' yt22mp3 轉檔APP — Local Spoke Engine Running');
    console.log(` Web UI : http://${host}:${port}`);
    console.log(` Token  : ${token}`);
    console.log(` Logs   : ${app.storage.jsonlPath}`);
    console.log('====================================================');
  });
}

module.exports = {
  createApp,
  isAllowedOrigin,
  timingSafeTokenEqual
};
