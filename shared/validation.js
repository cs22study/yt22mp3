/**
 * Shared validation, sanitization, and YouTube URL helpers.
 * Pure JS (UMD) — usable in Node.js (CommonJS) and browser (<script>).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./s2t'));
  } else {
    root.YT22Validation = factory(root.YT22S2T || null);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (s2tLib) {
  'use strict';

  function toTraditionalChinese(input) {
    if (s2tLib && typeof s2tLib.toTraditionalChinese === 'function') {
      return s2tLib.toTraditionalChinese(input);
    }
    return input === undefined || input === null ? '' : String(input);
  }

  var ALLOWED_YOUTUBE_HOSTS = new Set([
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'music.youtube.com',
    'youtu.be'
  ]);

  var VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

  var WINDOWS_RESERVED_NAMES = new Set([
    'CON', 'PRN', 'AUX', 'NUL',
    'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
    'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
  ]);

  /**
   * Parse and validate a YouTube URL against a strict hostname allowlist.
   * Returns { valid, videoId, canonicalUrl, error }.
   */
  function parseYouTubeUrl(rawUrl) {
    if (typeof rawUrl !== 'string') {
      return { valid: false, videoId: '', canonicalUrl: '', error: '網址必須為文字格式' };
    }
    var trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 1000) {
      return { valid: false, videoId: '', canonicalUrl: '', hadPlaylistParam: false, error: '請輸入有效的 YouTube 網址' };
    }

    var parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_e) {
      return { valid: false, videoId: '', canonicalUrl: '', hadPlaylistParam: false, error: '網址格式不正確' };
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, videoId: '', canonicalUrl: '', hadPlaylistParam: false, error: '僅支援 http 或 https 協定' };
    }

    var hostname = parsed.hostname.toLowerCase();
    if (!ALLOWED_YOUTUBE_HOSTS.has(hostname)) {
      return { valid: false, videoId: '', canonicalUrl: '', hadPlaylistParam: false, error: '僅允許官方 YouTube 網域' };
    }

    var hadPlaylistParam = parsed.searchParams.has('list') || parsed.searchParams.has('index') || parsed.searchParams.has('start_radio');
    var videoId = '';
    if (hostname === 'youtu.be') {
      var shortSeg = parsed.pathname.replace(/^\/+/, '').split('/')[0] || '';
      videoId = shortSeg;
    } else {
      var pathname = parsed.pathname;
      if (pathname === '/playlist') {
        return {
          valid: false,
          videoId: '',
          canonicalUrl: '',
          hadPlaylistParam: true,
          error: '偵測到純播放清單網址 (不含單一影片 v= 參數)，請點開清單內任一影片後再複製網址'
        };
      }
      if (pathname === '/watch') {
        videoId = parsed.searchParams.get('v') || '';
      } else if (pathname.startsWith('/shorts/') || pathname.startsWith('/embed/') || pathname.startsWith('/live/')) {
        var parts = pathname.split('/').filter(Boolean);
        videoId = parts[1] || '';
      }
    }

    if (!VIDEO_ID_REGEX.test(videoId)) {
      return { valid: false, videoId: '', canonicalUrl: '', hadPlaylistParam: hadPlaylistParam, error: '無法解析有效的 11 碼 YouTube 影片 ID' };
    }

    return {
      valid: true,
      videoId: videoId,
      canonicalUrl: 'https://www.youtube.com/watch?v=' + videoId,
      hadPlaylistParam: hadPlaylistParam,
      error: ''
    };
  }

  /**
   * Sanitize an original video title for safe cross-platform / Windows filesystem usage
   * while preserving CJK characters, spaces, and readable punctuation.
   */
  function sanitizeFilename(title, fallbackId) {
    var fallback = (typeof fallbackId === 'string' && VIDEO_ID_REGEX.test(fallbackId))
      ? 'youtube_' + fallbackId
      : 'youtube_media';

    if (typeof title !== 'string') {
      return fallback;
    }

    var cleaned = title
      // Remove control characters (0x00-0x1F, 0x7F)
      .replace(/[\u0000-\u001f\u007f]/g, '')
      // Replace Windows/POSIX forbidden filename characters with fullwidth or underscore/space
      .replace(/[<>:"/\\|?*]/g, '_')
      // Collapse consecutive whitespace
      .replace(/\s+/g, ' ')
      // Remove path traversal sequences if somehow formed
      .replace(/\.\.+/g, '.')
      // Trim leading/trailing spaces and dots (Windows forbids trailing dots/spaces)
      .replace(/^[.\s]+|[.\s]+$/g, '');

    if (!cleaned) {
      return fallback;
    }

    // Guard against Windows reserved device names (case-insensitive, with or without extension)
    var baseUpper = cleaned.split('.')[0].toUpperCase();
    if (WINDOWS_RESERVED_NAMES.has(baseUpper)) {
      cleaned = '_' + cleaned;
    }

    // Cap filename base length to avoid MAX_PATH issues on Windows
    if (cleaned.length > 140) {
      cleaned = cleaned.slice(0, 140).replace(/[.\s]+$/g, '');
    }

    return cleaned || fallback;
  }

  /**
   * Escape HTML special characters to prevent XSS.
   */
  function escapeHtml(value) {
    if (value === null || value === undefined) {
      return '';
    }
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Neutralize CSV spreadsheet formula injection (=, +, -, @, tab, CR).
   */
  function sanitizeCsvCell(value) {
    var str = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(str)) {
      str = "'" + str;
    }
    return '"' + str.replace(/"/g, '""') + '"';
  }

  /**
   * Validate requested media format and quality options against strict allowlists.
   */
  function validateConversionOptions(format, quality) {
    var normalizedFormat = typeof format === 'string' ? format.toLowerCase().trim() : '';
    if (normalizedFormat !== 'mp4' && normalizedFormat !== 'mp3') {
      return { valid: false, format: '', quality: '', error: '格式僅支援 mp4 或 mp3' };
    }

    var allowedMp4 = new Set(['1080', '720', '480', 'best']);
    var allowedMp3 = new Set(['320', '192', '128']);
    var normalizedQuality = typeof quality === 'string' ? quality.toLowerCase().trim() : '';

    if (normalizedFormat === 'mp4') {
      if (!normalizedQuality) normalizedQuality = '720';
      if (!allowedMp4.has(normalizedQuality)) {
        return { valid: false, format: '', quality: '', error: 'MP4 畫質僅支援 best, 1080, 720, 480' };
      }
    } else {
      if (!normalizedQuality) normalizedQuality = '192';
      if (!allowedMp3.has(normalizedQuality)) {
        return { valid: false, format: '', quality: '', error: 'MP3 音質僅支援 320, 192, 128 kbps' };
      }
    }

    return {
      valid: true,
      format: normalizedFormat,
      quality: normalizedQuality,
      error: ''
    };
  }

  /**
   * Classify copyright/license string from YouTube Data API or yt-dlp metadata.
   */
  function classifyLicense(rawLicense) {
    var text = typeof rawLicense === 'string' ? rawLicense.trim() : '';
    var lower = text.toLowerCase();
    var isCreativeCommons =
      lower === 'creativecommons' ||
      lower === 'creativecommon' ||
      lower.indexOf('creative commons') !== -1 ||
      lower.indexOf('cc by') !== -1 ||
      lower.indexOf('cc-by') !== -1;

    if (isCreativeCommons) {
      return {
        isCreativeCommons: true,
        code: 'creativeCommon',
        label: 'Creative Commons (可授權使用)',
        raw: text || 'creativeCommon'
      };
    }

    if (lower === 'youtube' || lower.indexOf('standard youtube') !== -1) {
      return {
        isCreativeCommons: false,
        code: 'standard',
        label: '標準 YouTube 授權 (非 CC)',
        raw: text || 'youtube'
      };
    }

    return {
      isCreativeCommons: false,
      code: 'unknown',
      label: '授權資訊未標示或無法確認',
      raw: text || 'unknown'
    };
  }

  var DEFAULT_CATEGORIES = [
    '無分類',
    '國語流行',
    '韓語流行',
    '日語流行',
    '西洋流行',
    '陸劇音樂',
    '韓劇音樂',
    '日劇音樂',
    '動漫音樂',
    '綜合影音'
  ];

  function buildCategorizedFilename(title, category, fallbackId) {
    var base = sanitizeFilename(toTraditionalChinese(title), fallbackId);
    var cat = typeof category === 'string' ? toTraditionalChinese(category.trim()) : '';
    if (!cat || cat === '無分類') {
      return base;
    }
    var safeCat = sanitizeFilename(cat, '').replace(/^youtube_media$/, '');
    if (!safeCat) return base;
    var prefix = '[' + safeCat + '] ';
    // Avoid double-prefixing if title already starts with the same tag
    if (base.indexOf(prefix) === 0) {
      return base;
    }
    return sanitizeFilename(prefix + base, fallbackId);
  }

  function formatTaipeiDateTime(dateInput) {
    if (!dateInput) return '';
    var d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (isNaN(d.getTime())) {
      return String(dateInput).slice(0, 19).replace('T', ' ');
    }
    var taipeiMs = d.getTime() + 8 * 60 * 60 * 1000;
    var t = new Date(taipeiMs);
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return (
      t.getUTCFullYear() + '-' +
      pad(t.getUTCMonth() + 1) + '-' +
      pad(t.getUTCDate()) + ' ' +
      pad(t.getUTCHours()) + ':' +
      pad(t.getUTCMinutes()) + ':' +
      pad(t.getUTCSeconds())
    );
  }

  return {
    ALLOWED_YOUTUBE_HOSTS: ALLOWED_YOUTUBE_HOSTS,
    VIDEO_ID_REGEX: VIDEO_ID_REGEX,
    DEFAULT_CATEGORIES: DEFAULT_CATEGORIES,
    parseYouTubeUrl: parseYouTubeUrl,
    sanitizeFilename: sanitizeFilename,
    toTraditionalChinese: toTraditionalChinese,
    buildCategorizedFilename: buildCategorizedFilename,
    formatTaipeiDateTime: formatTaipeiDateTime,
    escapeHtml: escapeHtml,
    sanitizeCsvCell: sanitizeCsvCell,
    validateConversionOptions: validateConversionOptions,
    classifyLicense: classifyLicense
  };
}));
