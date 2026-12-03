'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { sanitizeFilename, classifyLicense } = require('../shared/validation');

function runProcess(binary, args, options = {}) {
  return new Promise((resolve, reject) => {
    const timeoutMs = options.timeoutMs || 15 * 60 * 1000;
    const child = spawn(binary, args, {
      shell: false,
      windowsHide: true
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`${binary} 執行逾時`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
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
    this.ytDlpBin = options.ytDlpBin || 'yt-dlp';
    this.ffmpegBin = options.ffmpegBin || 'ffmpeg';
    this.runner = options.runner || runProcess;
  }

  async checkDiagnostics() {
    const checkTool = async (bin, args) => {
      try {
        const res = await this.runner(bin, args, { timeoutMs: 8000 });
        if (res.code === 0) {
          const firstLine = (res.stdout || res.stderr).split(/\r?\n/)[0] || 'installed';
          return { available: true, version: firstLine.trim() };
        }
        return { available: false, version: '' };
      } catch (_err) {
        return { available: false, version: '' };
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

  async inspectVideo(canonicalUrl, videoId) {
    const args = [
      '--dump-single-json',
      '--no-playlist',
      '--no-warnings',
      '--skip-download',
      canonicalUrl
    ];

    const res = await this.runner(this.ytDlpBin, args, { timeoutMs: 30000 });
    if (res.code !== 0) {
      throw new Error(`yt-dlp 無法讀取影片資訊: ${res.stderr.slice(0, 240) || '未知錯誤'}`);
    }

    let info;
    try {
      info = JSON.parse(res.stdout);
    } catch (_e) {
      throw new Error('yt-dlp 回傳的 JSON 格式異常');
    }

    const title = String(info.title || `youtube_${videoId}`);
    const licenseInfo = classifyLicense(info.license || '');

    return {
      videoId,
      canonicalUrl,
      title,
      sanitizedTitle: sanitizeFilename(title, videoId),
      channelTitle: String(info.uploader || info.channel || '未知頻道'),
      durationSeconds: Number(info.duration || 0),
      durationText: formatDuration(info.duration),
      thumbnailUrl: String(info.thumbnail || ''),
      licenseCode: licenseInfo.code,
      licenseLabel: licenseInfo.label,
      isCreativeCommons: licenseInfo.isCreativeCommons
    };
  }

  async downloadMedia({ canonicalUrl, format, quality, targetFilePath }) {
    const parsedPath = path.parse(targetFilePath);
    let args;

    if (format === 'mp3') {
      const qualityMap = { '320': '0', '192': '2', '128': '5' };
      const qArg = qualityMap[quality] || '2';
      const templateNoExt = path.join(parsedPath.dir, parsedPath.name) + '.%(ext)s';
      args = [
        '-x',
        '--audio-format', 'mp3',
        '--audio-quality', qArg,
        '--embed-metadata',
        '--no-playlist',
        '--no-warnings',
        '-o', templateNoExt,
        canonicalUrl
      ];
    } else {
      let formatSelector = 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best';
      if (quality === '1080' || quality === '720' || quality === '480') {
        formatSelector = `bestvideo[height<=${quality}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${quality}][ext=mp4]/best[height<=${quality}]`;
      }
      args = [
        '-f', formatSelector,
        '--merge-output-format', 'mp4',
        '--no-playlist',
        '--no-warnings',
        '-o', targetFilePath,
        canonicalUrl
      ];
    }

    const res = await this.runner(this.ytDlpBin, args, { timeoutMs: 15 * 60 * 1000 });
    if (res.code !== 0) {
      throw new Error(`下載/轉檔失敗: ${res.stderr.slice(0, 300) || '未知錯誤'}`);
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
  runProcess
};
