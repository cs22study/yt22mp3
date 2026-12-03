'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const {
  LocalStorage,
  resolveInsideDir,
  validateCustomDownloadDir,
  validateCookiesFilePath,
  validateNetscapeCookieContent
} = require('../local-app/storage');
const { MediaEngine, resolveBinaryPath, parseProgressLine } = require('../local-app/media-engine');
const { createApp } = require('../local-app/server');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'yt22mp3-test-'));
}

function httpRequest(port, method, reqPath, headers = {}, bodyObj = null) {
  return new Promise((resolve, reject) => {
    const bodyStr = bodyObj ? JSON.stringify(bodyObj) : null;
    const reqHeaders = { ...headers };
    if (bodyStr) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(bodyStr);
    }
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: reqHeaders
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (_e) {}
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

test('LocalStorage manages unique filenames, logs (JSONL + BOM CSV), soft-delete, and restore', () => {
  const tmpDir = makeTempDir();
  try {
    const storage = new LocalStorage(tmpDir);

    assert.throws(() => resolveInsideDir(storage.downloadsDir, '../escape.txt'));

    const p1 = storage.resolveUniqueDownloadPath('無版權音樂：森林晨光', 'dQw4w9WgXcQ', 'mp3');
    assert.equal(p1.filename, '無版權音樂：森林晨光.mp3');
    fs.writeFileSync(p1.fullPath, 'fake-mp3-bytes-1');

    const p2 = storage.resolveUniqueDownloadPath('無版權音樂：森林晨光', 'dQw4w9WgXcQ', 'mp3');
    assert.equal(p2.filename, '無版權音樂：森林晨光 (2).mp3');

    const rec = storage.addRecord({
      videoId: 'dQw4w9WgXcQ',
      canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      originalTitle: '=危險標題',
      sanitizedFilename: p1.filename,
      format: 'mp3',
      quality: '192',
      licenseCode: 'creativeCommon',
      fileSizeBytes: 16,
      filePath: p1.fullPath
    });

    const csvText = fs.readFileSync(storage.csvPath, 'utf8');
    assert.equal(csvText.startsWith('\uFEFF'), true);
    assert.equal(csvText.includes("'=危險標題"), true);

    // Soft delete moves file to trash and hides from active list
    const deleted = storage.softDeleteRecord(rec.recordId);
    assert.equal(deleted.isDeleted, true);
    assert.equal(fs.existsSync(p1.fullPath), false);
    assert.equal(fs.existsSync(deleted.trashPath), true);
    assert.equal(storage.listRecords(false).length, 0);
    assert.equal(storage.listRecords(true).length, 1);

    // Restore moves file back to downloads
    const restored = storage.restoreRecord(rec.recordId);
    assert.equal(restored.isDeleted, false);
    assert.equal(fs.existsSync(restored.filePath), true);
    assert.equal(storage.listRecords(false).length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Local HTTP Server enforces CSRF/Origin/Token security and full CC download + soft-delete flow', async () => {
  const tmpDir = makeTempDir();
  const mockRunner = async (_bin, args) => {
    if (args.includes('--version') || args.includes('-version')) {
      return { code: 0, stdout: 'mock-2026.01.01', stderr: '' };
    }
    if (args.includes('--dump-single-json')) {
      const targetUrl = args[args.length - 1];
      const isStd = targetUrl.includes('STD12345678');
      return {
        code: 0,
        stdout: JSON.stringify({
          title: isStd ? 'Standard Video' : 'CC 森林白噪音 <測試>',
          uploader: 'Open Nature',
          duration: 125,
          thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
          license: isStd ? 'youtube' : 'Creative Commons Attribution license (reuse allowed)'
        }),
        stderr: ''
      };
    }
    // Simulate download writing output file
    const outIdx = args.indexOf('-o');
    if (outIdx !== -1 && args[outIdx + 1]) {
      const targetTemplate = args[outIdx + 1];
      const finalFile = targetTemplate.replace('.%(ext)s', '.mp3');
      fs.writeFileSync(finalFile, 'MOCK_MEDIA_CONTENT');
      return { code: 0, stdout: '100%', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unknown command' };
  };

  const app = createApp({
    baseDir: tmpDir,
    port: 0,
    mediaEngine: new MediaEngine({ runner: mockRunner })
  });

  const info = await app.listen(0);
  try {
    // 1. Security headers & evil origin rejection
    const evilRes = await httpRequest(info.port, 'GET', '/api/logs', {
      Origin: 'https://evil-attacker.example',
      'X-YT22-Token': info.token
    });
    assert.equal(evilRes.status, 403);
    assert.equal(evilRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(evilRes.headers['x-frame-options'], 'DENY');

    // 2. Missing token rejected with 401
    const unauthRes = await httpRequest(info.port, 'GET', '/api/logs');
    assert.equal(unauthRes.status, 401);

    // 3. Cross-origin GAS bootstrap does not expose localToken & preflight allows Private Network Access
    const pnaRes = await httpRequest(info.port, 'OPTIONS', '/api/download', {
      Origin: 'https://n-abc-script.googleusercontent.com',
      'Access-Control-Request-Private-Network': 'true'
    });
    assert.equal(pnaRes.status, 204);
    assert.equal(pnaRes.headers['access-control-allow-private-network'], 'true');

    const gasBoot = await httpRequest(info.port, 'GET', '/api/bootstrap', {
      Origin: 'https://script.google.com'
    });
    assert.equal(gasBoot.status, 200);
    assert.equal(gasBoot.json.localToken, undefined);
    assert.equal(gasBoot.json.requiresManualToken, true);

    // 4. Same-origin bootstrap returns token
    const localBoot = await httpRequest(info.port, 'GET', '/api/bootstrap');
    assert.equal(localBoot.status, 200);
    assert.equal(localBoot.json.localToken, info.token);

    // 5. Standard license blocked when strictCcOnly is explicitly true, allowed in default personal mode
    const blockedRes = await httpRequest(info.port, 'POST', '/api/download', {
      'X-YT22-Token': info.token
    }, {
      url: 'https://www.youtube.com/watch?v=STD12345678',
      format: 'mp3',
      quality: '192',
      strictCcOnly: true
    });
    assert.equal(blockedRes.status, 403);

    const relaxedRes = await httpRequest(info.port, 'POST', '/api/download', {
      'X-YT22-Token': info.token
    }, {
      url: 'https://www.youtube.com/watch?v=STD12345678',
      format: 'mp3',
      quality: '192'
    });
    assert.equal(relaxedRes.status, 200);
    assert.equal(relaxedRes.json.record.sanitizedFilename, 'Standard Video.mp3');

    // 6. CC video download succeeds & preserves sanitized original title
    const okRes = await httpRequest(info.port, 'POST', '/api/download', {
      'X-YT22-Token': info.token
    }, {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      format: 'mp3',
      quality: '320',
      strictCcOnly: true
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.record.sanitizedFilename, 'CC 森林白噪音 _測試_.mp3');
    const recordId = okRes.json.record.recordId;

    // 7. File download & base64 bridge endpoints work
    const fileRes = await httpRequest(info.port, 'GET', `/api/file/${recordId}`, {
      'X-YT22-Token': info.token
    });
    assert.equal(fileRes.status, 200);
    assert.equal(fileRes.raw, 'MOCK_MEDIA_CONTENT');

    const b64Res = await httpRequest(info.port, 'GET', `/api/file-base64/${recordId}`, {
      'X-YT22-Token': info.token
    });
    assert.equal(b64Res.status, 200);
    assert.equal(b64Res.json.filename, 'CC 森林白噪音 _測試_.mp3');
    assert.equal(Buffer.from(b64Res.json.base64Data, 'base64').toString('utf8'), 'MOCK_MEDIA_CONTENT');

    // 8. Soft delete & restore via HTTP API
    const delRes = await httpRequest(info.port, 'POST', '/api/soft-delete', {
      'X-YT22-Token': info.token
    }, { recordId });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.record.isDeleted, true);

    const restRes = await httpRequest(info.port, 'POST', '/api/restore', {
      'X-YT22-Token': info.token
    }, { recordId });
    assert.equal(restRes.status, 200);
    assert.equal(restRes.json.record.isDeleted, false);

    // 9. Async job creation & polling completes cleanly
    const jobCreateRes = await httpRequest(info.port, 'POST', '/api/jobs', {
      'X-YT22-Token': info.token
    }, {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      format: 'mp3',
      quality: '192'
    });
    assert.equal(jobCreateRes.status, 200);
    assert.ok(jobCreateRes.json.job.jobId);

    let finalJob = null;
    for (let i = 0; i < 20; i++) {
      const pollRes = await httpRequest(info.port, 'GET', `/api/jobs/${jobCreateRes.json.job.jobId}`, {
        'X-YT22-Token': info.token
      });
      assert.equal(pollRes.status, 200);
      if (pollRes.json.job.status === 'completed') {
        finalJob = pollRes.json.job;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(finalJob);
    assert.equal(finalJob.percent, 100);
    assert.ok(finalJob.record.sanitizedFilename.endsWith('.mp3'));
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseProgressLine extracts yt-dlp download percentage, speed, ETA, and FFmpeg phase', () => {
  const dl = parseProgressLine('[download]  42.3% of ~ 125.40MiB at    3.20MiB/s ETA 00:22');
  assert.equal(dl.phase, 'downloading');
  assert.equal(dl.percent, 42.3);
  assert.equal(dl.speed, '3.20MiB/s');
  assert.equal(dl.eta, '00:22');

  const conv = parseProgressLine('[ExtractAudio] Destination: song.mp3');
  assert.equal(conv.phase, 'converting');
  assert.equal(conv.percent, 96);

  assert.equal(parseProgressLine('random debug line'), null);
});

test('Custom download folder, category prefixing, custom filename, Range playback, and reveal/open APIs work securely', async () => {
  const tmpDir = makeTempDir();
  const customDir = path.join(tmpDir, 'MyMusicLibrary');
  const shellCalls = [];

  assert.throws(() => validateCustomDownloadDir('C:\\Windows\\System32'));
  assert.throws(() => validateCustomDownloadDir('C:\\'));

  const mockRunner = async (_bin, args) => {
    if (args.includes('--version') || args.includes('-version')) {
      return { code: 0, stdout: 'mock-2026', stderr: '' };
    }
    if (args.includes('--dump-single-json')) {
      return {
        code: 0,
        stdout: JSON.stringify({
          title: '原片名測試',
          uploader: 'Tester',
          duration: 60,
          license: 'youtube'
        }),
        stderr: ''
      };
    }
    const outIdx = args.indexOf('-o');
    if (outIdx !== -1) {
      const finalFile = args[outIdx + 1].replace('.%(ext)s', '.mp3');
      fs.writeFileSync(finalFile, '0123456789ABCDEF');
      return { code: 0, stdout: '100%', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'err' };
  };

  const app = createApp({
    baseDir: tmpDir,
    port: 0,
    mediaEngine: new MediaEngine({ runner: mockRunner }),
    folderPicker: async () => customDir,
    shellOpener: (action, filePath) => shellCalls.push({ action, filePath })
  });

  const info = await app.listen(0);
  try {
    // Pick custom folder & persist to config.json
    const pickRes = await httpRequest(info.port, 'POST', '/api/settings/pick-folder', {
      'X-YT22-Token': info.token
    }, { remember: true });
    assert.equal(pickRes.status, 200);
    assert.equal(pickRes.json.downloadSettings.currentDownloadsDir, customDir);
    assert.equal(pickRes.json.downloadSettings.isCustomDir, true);

    // Download with category + custom filename
    const dlRes = await httpRequest(info.port, 'POST', '/api/download', {
      'X-YT22-Token': info.token
    }, {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      format: 'mp3',
      quality: '192',
      category: '動漫音樂',
      customFilename: '[動漫音樂] 自訂主題曲'
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.json.record.sanitizedFilename, '[動漫音樂] 自訂主題曲.mp3');
    assert.equal(path.dirname(dlRes.json.record.filePath), customDir);
    const recId = dlRes.json.record.recordId;

    // Range streaming check (206 Partial Content) + CORS Range header exposure for GAS large upload
    const rangeRes = await httpRequest(info.port, 'GET', `/api/file/${recId}?inline=1`, {
      'X-YT22-Token': info.token,
      Origin: 'https://script.google.com',
      Range: 'bytes=0-3'
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.raw, '0123');
    assert.match(rangeRes.headers['access-control-allow-headers'] || '', /Range/);
    assert.match(rangeRes.headers['access-control-expose-headers'] || '', /Content-Range/);

    // Reveal, open, & open-folder actions
    const revRes = await httpRequest(info.port, 'POST', `/api/files/${recId}/reveal`, {
      'X-YT22-Token': info.token
    }, {});
    assert.equal(revRes.status, 200);
    const openRes = await httpRequest(info.port, 'POST', `/api/files/${recId}/open`, {
      'X-YT22-Token': info.token
    }, {});
    assert.equal(openRes.status, 200);
    const openDirRes = await httpRequest(info.port, 'POST', '/api/settings/open-folder', {
      'X-YT22-Token': info.token
    }, {});
    assert.equal(openDirRes.status, 200);
    assert.equal(shellCalls.length, 3);
    assert.equal(shellCalls[0].action, 'reveal');
    assert.equal(shellCalls[1].action, 'open');
    assert.equal(shellCalls[2].action, 'openDir');
    assert.equal(shellCalls[2].filePath, customDir);

    // Browse folders API lists subdirectories safely
    const browseRes = await httpRequest(info.port, 'GET', `/api/fs/browse?dir=${encodeURIComponent(tmpDir)}`, {
      'X-YT22-Token': info.token
    });
    assert.equal(browseRes.status, 200);
    assert.equal(browseRes.json.browse.folders.some((f) => f.name === 'MyMusicLibrary'), true);

    // listRecords reports fileExists accurately
    const logsOk = await httpRequest(info.port, 'GET', '/api/logs', { 'X-YT22-Token': info.token });
    assert.equal(logsOk.json.items[0].fileExists, true);
    fs.unlinkSync(dlRes.json.record.filePath);
    const logsMissing = await httpRequest(info.port, 'GET', '/api/logs', { 'X-YT22-Token': info.token });
    assert.equal(logsMissing.json.items[0].fileExists, false);

    // Reset download dir back to default
    const resetRes = await httpRequest(info.port, 'POST', '/api/settings/download-dir', {
      'X-YT22-Token': info.token
    }, { resetToDefault: true });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.json.downloadSettings.isCustomDir, false);
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveBinaryPath finds WinGet Packages executables even when PATH is stale', () => {
  const tmpDir = makeTempDir();
  try {
    const ffmpegBinDir = path.join(tmpDir, 'Microsoft', 'WinGet', 'Packages', 'Gyan.FFmpeg', 'ffmpeg-9.1', 'bin');
    fs.mkdirSync(ffmpegBinDir, { recursive: true });
    const fakeFfmpeg = path.join(ffmpegBinDir, 'ffmpeg.exe');
    fs.writeFileSync(fakeFfmpeg, 'stub');

    const resolved = resolveBinaryPath('ffmpeg', { PATH: '', LOCALAPPDATA: tmpDir }, 'win32');
    assert.equal(resolved, fakeFfmpeg);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MediaEngine surfaces clear Traditional Chinese notice on YouTube anti-bot verification block', async () => {
  const engine = new MediaEngine({
    ytDlpBin: 'yt-dlp',
    ffmpegBin: 'ffmpeg',
    runner: async () => ({
      code: 1,
      stdout: '',
      stderr: "ERROR: [youtube] YovF-DzZlw0: Sign in to confirm you're not a bot. This helps protect our community."
    })
  });

  await assert.rejects(
    () => engine.inspectVideo('https://www.youtube.com/watch?v=YovF-DzZlw0', 'YovF-DzZlw0'),
    /機器人防護驗證/
  );
});

test('Cookie path and Netscape format validators enforce safety and reject invalid inputs', () => {
  assert.throws(() => validateCookiesFilePath(''), /有效的本機/);
  assert.throws(() => validateCookiesFilePath('C:\\Windows\\cookies.txt'), /系統目錄/);
  assert.throws(() => validateCookiesFilePath('D:\\temp\\cookies.json'), /\.txt/);
  assert.ok(validateCookiesFilePath('D:\\temp\\my-cookies.txt').endsWith('my-cookies.txt'));

  assert.throws(() => validateNetscapeCookieContent('not a cookie file at all'), /Netscape HTTP Cookie/);
  assert.throws(() => validateNetscapeCookieContent('# Netscape HTTP Cookie File\n'), /未包含任何有效/);

  const validContent = [
    '# Netscape HTTP Cookie File',
    '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tSECRET_COOKIE_VALUE_123'
  ].join('\n');
  const parsed = validateNetscapeCookieContent(validContent);
  assert.equal(parsed.validEntryCount, 1);
  assert.equal(parsed.hasNetscapeHeader, true);
});

test('Local HTTP Server + MediaEngine handle opt-in cookies upload, toggle, clear without leaking secrets', async () => {
  const tmpDir = makeTempDir();
  const capturedInvocations = [];
  const mockRunner = async (_bin, args) => {
    if (args.includes('--version') || args.includes('-version')) {
      return { code: 0, stdout: 'mock-2026.01.01', stderr: '' };
    }
    capturedInvocations.push(args.slice());
    if (args.includes('--dump-single-json')) {
      return {
        code: 0,
        stdout: JSON.stringify({
          title: 'Cookie Protected Test',
          uploader: 'Tester',
          duration: 60,
          thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
          license: 'youtube'
        }),
        stderr: ''
      };
    }
    const outIdx = args.indexOf('-o');
    if (outIdx !== -1 && args[outIdx + 1]) {
      fs.writeFileSync(args[outIdx + 1].replace('.%(ext)s', '.mp3'), 'fake-audio');
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  const app = createApp({ baseDir: tmpDir, engineOptions: { runner: mockRunner }, port: 0 });
  const info = await app.listen(0);
  try {
    // Unauthorized request rejected
    const unauth = await httpRequest(info.port, 'POST', '/api/settings/cookies', {}, { action: 'clear' });
    assert.equal(unauth.status, 401);

    // Invalid content rejected with 400
    const badUpload = await httpRequest(info.port, 'POST', '/api/settings/cookies', {
      'X-YT22-Token': info.token
    }, { action: 'upload', content: 'invalid plain text' });
    assert.equal(badUpload.status, 400);

    // Default inspect has NO --cookies flag
    await httpRequest(info.port, 'POST', '/api/inspect', { 'X-YT22-Token': info.token }, {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    });
    assert.equal(capturedInvocations[0].includes('--cookies'), false);

    // Upload valid Netscape cookies
    const sampleCookies = '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSAPISID\tTOP_SECRET_ABC\n';
    const upRes = await httpRequest(info.port, 'POST', '/api/settings/cookies', {
      'X-YT22-Token': info.token
    }, { action: 'upload', content: sampleCookies });
    assert.equal(upRes.status, 200);
    assert.equal(upRes.json.cookiesSettings.enabled, true);
    assert.equal(upRes.json.cookiesSettings.cookieEntryCount, 1);
    assert.equal(upRes.raw.includes('TOP_SECRET_ABC'), false);

    // Inspect + Download now pass --cookies <managed file>
    await httpRequest(info.port, 'POST', '/api/download', { 'X-YT22-Token': info.token }, {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      format: 'mp3',
      quality: '128'
    });
    const inspectWithCookie = capturedInvocations[1];
    const dlWithCookie = capturedInvocations[2];
    assert.equal(inspectWithCookie.includes('--cookies'), true);
    assert.equal(dlWithCookie.includes('--cookies'), true);

    // Toggle off disables --cookies while keeping file saved
    const togRes = await httpRequest(info.port, 'POST', '/api/settings/cookies', {
      'X-YT22-Token': info.token
    }, { action: 'toggle', enabled: false });
    assert.equal(togRes.status, 200);
    assert.equal(togRes.json.cookiesSettings.enabled, false);
    assert.equal(togRes.json.cookiesSettings.fileExists, true);

    await httpRequest(info.port, 'POST', '/api/inspect', { 'X-YT22-Token': info.token }, {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    });
    assert.equal(capturedInvocations[3].includes('--cookies'), false);

    // Clear removes managed file completely
    const clrRes = await httpRequest(info.port, 'POST', '/api/settings/cookies', {
      'X-YT22-Token': info.token
    }, { action: 'clear' });
    assert.equal(clrRes.status, 200);
    assert.equal(clrRes.json.cookiesSettings.enabled, false);
    assert.equal(clrRes.json.cookiesSettings.fileExists, false);
    assert.equal(fs.existsSync(app.storage.managedCookiesPath), false);
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
