'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { sanitizeFilename, toTraditionalChinese, classifyLicense } = require('../shared/validation');

function findExecutableInDir(dir, exeNames) {
  for (const name of exeNames) {
    const candidate = path.join(dir, name);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch (_e) {}
  }
  return '';
}

function findInSubdirs(rootDir, exeNames, maxDepth) {
  if (maxDepth < 0 || !fs.existsSync(rootDir)) return '';
  const direct = findExecutableInDir(rootDir, exeNames);
  if (direct) return direct;
  if (maxDepth === 0) return '';

  let entries = [];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch (_e) {
    return '';
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findInSubdirs(path.join(rootDir, entry.name), exeNames, maxDepth - 1);
    if (found) return found;
  }
  return '';
}

/**
 * Resolve binary path from PATH or standard Windows WinGet install directories
 * so newly installed tools work immediately without requiring OS reboot.
 */
function resolveBinaryPath(commandName, env = process.env, platform = process.platform) {
  const isWin = platform === 'win32';
  const exeNames = isWin ? [`${commandName}.exe`, `${commandName}.cmd`, commandName] : [commandName];

  const pathVar = env.PATH || env.Path || '';
  for (const rawDir of pathVar.split(path.delimiter)) {
    const dir = rawDir.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    const found = findExecutableInDir(dir, exeNames);
    if (found) return found;
  }

  if (isWin) {
    const localAppData = env.LOCALAPPDATA || '';
    if (localAppData) {
      const linksDir = path.join(localAppData, 'Microsoft', 'WinGet', 'Links');
      const fromLinks = findExecutableInDir(linksDir, exeNames);
      if (fromLinks) return fromLinks;

      const pkgsDir = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
      const fromPkgs = findInSubdirs(pkgsDir, exeNames, 3);
      if (fromPkgs) return fromPkgs;
    }
  }

  return commandName;
}

function parseProgressLine(line) {
  if (typeof line !== 'string') return null;
  const trimmed = line.trim();
  if (!trimmed) return null;

  // Example: [download]  42.3% of ~ 125.40MiB at    3.20MiB/s ETA 00:22
  const dlMatch = trimmed.match(/\[download\]\s+(\d+(?:\.\d+)?)%(?:.*?at\s+(\S+))?(?:.*?ETA\s+(\S+))?/i);
  if (dlMatch) {
    const pct = Math.min(99, Math.max(0, Number(dlMatch[1])));
    return {
      phase: 'downloading',
      percent: pct,
      speed: dlMatch[2] || '',
      eta: dlMatch[3] || '',
      message: `正在下載串流 (${pct.toFixed(1)}%)`
    };
  }

  if (trimmed.indexOf('[ExtractAudio]') !== -1 || trimmed.indexOf('[Merger]') !== -1 || trimmed.indexOf('[EmbedThumbnail]') !== -1 || trimmed.indexOf('[Metadata]') !== -1) {
    return {
      phase: 'converting',
      percent: 96,
      speed: '',
      eta: '',
      message: '正在使用 FFmpeg 合併/轉檔並寫入檔案...'
    };
  }

  return null;
}

function formatYtDlpError(prefix, stderr, usingCookies = false) {
  const raw = String(stderr || '').trim();
  if (/sign in to confirm|not a bot/i.test(raw)) {
    const cookieHint = usingCookies
      ? '（偵測到您已啟用本機 cookies.txt，可能是 Cookie 已過期或尚未登入 YouTube，建議重新匯出或先停用）'
      : '請稍候冷卻後再試，或在 Step 1 進階選項中自行匯入本機 cookies.txt（僅存於本機）。';
    return `${prefix}: YouTube 觸發了機器人防護驗證（「Sign in to confirm you're not a bot」）。本工具不會繞過反機器人驗證，${cookieHint}`;
  }
  return `${prefix}: ${raw.slice(0, 240) || '未知錯誤'}`;
}

function runProcess(binary, args, options = {}) {
  return new Promise((resolve, reject) => {
    const timeoutMs = options.timeoutMs || 45 * 60 * 1000;
    const child = spawn(binary, args, {
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        ...(options.env || {})
      }
    });

    if (typeof options.onSpawn === 'function') {
      options.onSpawn(child);
    }

    let stdout = '';
    let stderr = '';
    let lineBuf = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`${binary} 執行逾時`));
      }
    }, timeoutMs);

    const handleLineOutput = (text) => {
      if (typeof options.onLine !== 'function') return;
      lineBuf += text;
      const parts = lineBuf.split(/\r?\n|\r/);
      lineBuf = parts.pop() || '';
      for (const p of parts) {
        if (p.trim()) options.onLine(p);
      }
    };

    child.stdout.on('data', (chunk) => {
      const str = chunk.toString('utf8');
      stdout += str;
      handleLineOutput(str);
    });
    child.stderr.on('data', (chunk) => {
      const str = chunk.toString('utf8');
      stderr += str;
      handleLineOutput(str);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (lineBuf.trim() && typeof options.onLine === 'function') {
        options.onLine(lineBuf);
      }
      if (!settled) {
        settled = true;
        resolve({ code, stdout, stderr });
      }
    });
  });
}

function formatDuration(seconds) {
  const num = Number(seconds);
  if (!Number.isFinite(num) || num <= 0) return '未知';
  const hrs = Math.floor(num / 3600);
  const mins = Math.floor((num % 3600) / 60);
  const secs = Math.floor(num % 60);
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

class MediaEngine {
  constructor(options = {}) {
    this.ytDlpBin = options.ytDlpBin || resolveBinaryPath('yt-dlp');
    this.ffmpegBin = options.ffmpegBin || resolveBinaryPath('ffmpeg');
    this.runner = options.runner || runProcess;
  }

  refreshBinaryPaths() {
    if (this.ytDlpBin === 'yt-dlp' || !fs.existsSync(this.ytDlpBin)) {
      this.ytDlpBin = resolveBinaryPath('yt-dlp');
    }
    if (this.ffmpegBin === 'ffmpeg' || !fs.existsSync(this.ffmpegBin)) {
      this.ffmpegBin = resolveBinaryPath('ffmpeg');
    }
  }

  async checkDiagnostics() {
    if (this.runner === runProcess) {
      this.refreshBinaryPaths();
    }
    const checkTool = async (bin, args) => {
      try {
        const res = await this.runner(bin, args, { timeoutMs: 25000 });
        if (res.code === 0) {
          const firstLine = (res.stdout || res.stderr).split(/\r?\n/)[0] || 'installed';
          return { available: true, version: firstLine.trim(), path: bin };
        }
        return { available: false, version: '', path: bin };
      } catch (_err) {
        return { available: false, version: '', path: bin };
      }
    };

    const [ytDlp, ffmpeg] = await Promise.all([
      checkTool(this.ytDlpBin, ['--version']),
      checkTool(this.ffmpegBin, ['-version'])
    ]);

    return {
      ytDlp,
      ffmpeg,
      readyForMp4: ytDlp.available,
      readyForMp3: ytDlp.available && ffmpeg.available
    };
  }

  async inspectVideo(canonicalUrl, videoId, options = {}) {
    const cookiesPath = typeof options.cookiesPath === 'string' ? options.cookiesPath.trim() : '';
    const cookieArgs = cookiesPath ? ['--cookies', cookiesPath] : [];
    const args = [
      ...cookieArgs,
      '--dump-single-json',
      '--no-playlist',
      '--no-warnings',
      '--skip-download',
      canonicalUrl
    ];

    const res = await this.runner(this.ytDlpBin, args, { timeoutMs: 45000 });
    if (res.code !== 0) {
      throw new Error(formatYtDlpError('yt-dlp 無法讀取影片資訊', res.stderr, Boolean(cookiesPath)));
    }

    let info;
    try {
      info = JSON.parse(res.stdout);
    } catch (_e) {
      throw new Error('yt-dlp 回傳的 JSON 格式異常');
    }

    const rawTitle = String(info.title || `youtube_${videoId}`);
    const title = toTraditionalChinese(rawTitle);
    const channelTitle = toTraditionalChinese(String(info.uploader || info.channel || '未知頻道'));
    const licenseInfo = classifyLicense(info.license || '');

    return {
      videoId,
      canonicalUrl,
      title,
      sanitizedTitle: sanitizeFilename(title, videoId),
      channelTitle,
      durationSeconds: Number(info.duration || 0),
      durationText: formatDuration(info.duration),
      thumbnailUrl: String(info.thumbnail || ''),
      licenseCode: licenseInfo.code,
      licenseLabel: licenseInfo.label,
      isCreativeCommons: licenseInfo.isCreativeCommons
    };
  }

  async downloadMedia({ canonicalUrl, format, quality, targetFilePath, cookiesPath, onProgress, onSpawn }) {
    if (this.runner === runProcess) {
      this.refreshBinaryPaths();
    }
    const safeCookiesPath = typeof cookiesPath === 'string' ? cookiesPath.trim() : '';
    const cookieArgs = safeCookiesPath ? ['--cookies', safeCookiesPath] : [];
    const parsedPath = path.parse(targetFilePath);
    const ffmpegLocationArgs = (this.ffmpegBin && path.isAbsolute(this.ffmpegBin))
      ? ['--ffmpeg-location', path.dirname(this.ffmpegBin)]
      : [];
    let args;

    if (format === 'mp3') {
      const qualityMap = { '320': '0', '192': '2', '128': '5' };
      const qArg = qualityMap[quality] || '2';
      const templateNoExt = path.join(parsedPath.dir, parsedPath.name) + '.%(ext)s';
      args = [
        ...cookieArgs,
        ...ffmpegLocationArgs,
        '-x',
        '--audio-format', 'mp3',
        '--audio-quality', qArg,
        '--embed-metadata',
        '--no-playlist',
        '--no-warnings',
        '--newline',
        '--progress',
        '-o', templateNoExt,
        canonicalUrl
      ];
    } else {
      let formatSelector = 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best';
      if (quality === '1080' || quality === '720' || quality === '480') {
        formatSelector = `bestvideo[height<=${quality}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${quality}][ext=mp4]/best[height<=${quality}]`;
      }
      args = [
        ...cookieArgs,
        ...ffmpegLocationArgs,
        '-f', formatSelector,
        '--merge-output-format', 'mp4',
        '--no-playlist',
        '--no-warnings',
        '--newline',
        '--progress',
        '-o', targetFilePath,
        canonicalUrl
      ];
    }

    const res = await this.runner(this.ytDlpBin, args, {
      timeoutMs: 45 * 60 * 1000,
      onSpawn,
      onLine: (line) => {
        if (typeof onProgress !== 'function') return;
        const progress = parseProgressLine(line);
        if (progress) {
          onProgress(progress);
        }
      }
    });
    if (res.code !== 0) {
      throw new Error(formatYtDlpError('下載/轉檔失敗', res.stderr, Boolean(safeCookiesPath)));
    }

    if (!fs.existsSync(targetFilePath)) {
      throw new Error('轉檔完成但找不到輸出檔案，請確認 ffmpeg 是否已正確安裝');
    }

    const stats = fs.statSync(targetFilePath);
    return {
      filePath: targetFilePath,
      fileSizeBytes: stats.size
    };
  }
}

module.exports = {
  MediaEngine,
  formatDuration,
  runProcess,
  resolveBinaryPath,
  parseProgressLine
};
