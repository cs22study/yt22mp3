'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  parseYouTubeUrl,
  validateConversionOptions
} = require('../shared/validation');
const { LocalStorage, resolveInsideDir } = require('./storage');
const { MediaEngine } = require('./media-engine');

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
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https://i.ytimg.com https://img.youtube.com data:; connect-src 'self' http://127.0.0.1:* http://localhost:*; frame-ancestors 'none';"
  );

  if (originHeader && isAllowedOrigin(originHeader, port)) {
    res.setHeader('Access-Control-Allow-Origin', originHeader);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-YT22-Token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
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

      if (req.method === 'GET' && pathname === '/shared/validation.js') {
        const js = fs.readFileSync(path.join(sharedDir, 'validation.js'), 'utf8');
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

      if (req.method === 'GET' && pathname.startsWith('/api/file/')) {
        const recordId = pathname.slice('/api/file/'.length);
        const record = storage.getRecordById(recordId);
        if (!record || record.isDeleted || !record.filePath || !fs.existsSync(record.filePath)) {
          sendJson(res, 404, { ok: false, error: '找不到可下載的本機檔案' });
          return;
        }
        const safePath = resolveInsideDir(storage.downloadsDir, path.basename(record.filePath));
        const encodedName = encodeURIComponent(record.sanitizedFilename || path.basename(safePath));
        res.writeHead(200, {
          'Content-Type': record.format === 'mp3' ? 'audio/mpeg' : 'video/mp4',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodedName}`
        });
        fs.createReadStream(safePath).pipe(res);
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/file-base64/')) {
        const recordId = pathname.slice('/api/file-base64/'.length);
        const record = storage.getRecordById(recordId);
        if (!record || record.isDeleted || !record.filePath || !fs.existsSync(record.filePath)) {
          sendJson(res, 404, { ok: false, error: '找不到可讀取的本機檔案' });
          return;
        }
        const safePath = resolveInsideDir(storage.downloadsDir, path.basename(record.filePath));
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

      if (req.method === 'POST' && pathname === '/api/inspect') {
        const body = await readJsonBody(req);
        const parsed = parseYouTubeUrl(body.url);
        if (!parsed.valid) {
          sendJson(res, 400, { ok: false, error: parsed.error });
          return;
        }
        const video = await mediaEngine.inspectVideo(parsed.canonicalUrl, parsed.videoId);
        sendJson(res, 200, { ok: true, video });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/download') {
        const body = await readJsonBody(req);
        const parsed = parseYouTubeUrl(body.url);
        if (!parsed.valid) {
          sendJson(res, 400, { ok: false, error: parsed.error });
          return;
        }
        const optCheck = validateConversionOptions(body.format, body.quality);
        if (!optCheck.valid) {
          sendJson(res, 400, { ok: false, error: optCheck.error });
          return;
        }

        const video = await mediaEngine.inspectVideo(parsed.canonicalUrl, parsed.videoId);
        const strictCcOnly = body.strictCcOnly === true;
        if (strictCcOnly && !video.isCreativeCommons) {
          sendJson(res, 403, {
            ok: false,
            error: `嚴格版權模式已阻擋下載：此影片授權為「${video.licenseLabel}」，非 Creative Commons 無限制授權。`
          });
          return;
        }

        const resolvedTarget = storage.resolveUniqueDownloadPath(
          video.title,
          video.videoId,
          optCheck.format
        );

        const dlResult = await mediaEngine.downloadMedia({
          canonicalUrl: parsed.canonicalUrl,
          format: optCheck.format,
          quality: optCheck.quality,
          targetFilePath: resolvedTarget.fullPath
        });

        const record = storage.addRecord({
          videoId: video.videoId,
          canonicalUrl: parsed.canonicalUrl,
          originalTitle: video.title,
          sanitizedFilename: resolvedTarget.filename,
          format: optCheck.format,
          quality: optCheck.quality,
          licenseCode: video.licenseCode,
          licenseLabel: video.licenseLabel,
          status: 'completed',
          fileSizeBytes: dlResult.fileSizeBytes,
          filePath: dlResult.filePath,
          notes: strictCcOnly ? 'CC verified' : 'User confirmed license'
        });

        sendJson(res, 200, { ok: true, record, video });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/jobs') {
        const body = await readJsonBody(req);
        const parsed = parseYouTubeUrl(body.url);
        if (!parsed.valid) {
          sendJson(res, 400, { ok: false, error: parsed.error });
          return;
        }
        const optCheck = validateConversionOptions(body.format, body.quality);
        if (!optCheck.valid) {
          sendJson(res, 400, { ok: false, error: optCheck.error });
          return;
        }

        const video = await mediaEngine.inspectVideo(parsed.canonicalUrl, parsed.videoId);
        const strictCcOnly = body.strictCcOnly === true;
        if (strictCcOnly && !video.isCreativeCommons) {
          sendJson(res, 403, {
            ok: false,
            error: `嚴格版權模式已阻擋下載：此影片授權為「${video.licenseLabel}」，非 Creative Commons 無限制授權。`
          });
          return;
        }

        const resolvedTarget = storage.resolveUniqueDownloadPath(
          video.title,
          video.videoId,
          optCheck.format
        );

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
          filename: resolvedTarget.filename,
          format: optCheck.format,
          quality: optCheck.quality,
          video,
          record: null,
          error: '',
          child: null,
          cancelled: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        jobs.set(jobId, job);

        mediaEngine.downloadMedia({
          canonicalUrl: parsed.canonicalUrl,
          format: optCheck.format,
          quality: optCheck.quality,
          targetFilePath: resolvedTarget.fullPath,
          onSpawn: (child) => {
            job.child = child;
          },
          onProgress: (p) => {
            if (job.cancelled) return;
            job.phase = p.phase;
            job.percent = p.percent;
            job.speed = p.speed;
            job.eta = p.eta;
            job.message = p.message;
            job.updatedAt = new Date().toISOString();
          }
        }).then((dlResult) => {
          if (job.cancelled) return;
          const record = storage.addRecord({
            videoId: video.videoId,
            canonicalUrl: parsed.canonicalUrl,
            originalTitle: video.title,
            sanitizedFilename: resolvedTarget.filename,
            format: optCheck.format,
            quality: optCheck.quality,
            licenseCode: video.licenseCode,
            licenseLabel: video.licenseLabel,
            status: 'completed',
            fileSizeBytes: dlResult.fileSizeBytes,
            filePath: dlResult.filePath,
            notes: strictCcOnly ? 'CC verified' : 'Personal offline use'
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
