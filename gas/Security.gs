/**
 * gas/Security.gs
 * Server-side security, whitelist ID locking, salted SHA-256 passcode verification,
 * XSS/CSV sanitization, and YouTube URL allowlist parsing.
 */

var ALLOWED_YOUTUBE_HOSTS_ = {
  'youtube.com': true,
  'www.youtube.com': true,
  'm.youtube.com': true,
  'music.youtube.com': true,
  'youtu.be': true
};

var VIDEO_ID_REGEX_ = /^[A-Za-z0-9_-]{11}$/;

var WINDOWS_RESERVED_NAMES_ = {
  CON: true, PRN: true, AUX: true, NUL: true,
  COM1: true, COM2: true, COM3: true, COM4: true, COM5: true, COM6: true, COM7: true, COM8: true, COM9: true,
  LPT1: true, LPT2: true, LPT3: true, LPT4: true, LPT5: true, LPT6: true, LPT7: true, LPT8: true, LPT9: true
};

/**
 * Compute lowercase hex SHA-256 digest via GAS Utilities.
 */
function sha256Hex_(input) {
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(input),
    Utilities.Charset.UTF_8
  );
  return bytes
    .map(function (b) {
      var v = b < 0 ? b + 256 : b;
      return ('0' + v.toString(16)).slice(-2);
    })
    .join('');
}

/**
 * Constant-time string comparison to reduce timing side channels.
 */
function constantTimeEqual_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  var len = Math.max(a.length, b.length);
  var diff = a.length ^ b.length;
  for (var i = 0; i < len; i++) {
    var ca = i < a.length ? a.charCodeAt(i) : 0;
    var cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

/**
 * Escape HTML special characters to prevent XSS.
 */
function escapeHtml_(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Neutralize CSV / Google Sheets formula injection.
 */
function sanitizeSheetCell_(value) {
  var str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

/**
 * Parse and strictly validate a YouTube URL.
 */
function parseYouTubeUrl_(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { valid: false, videoId: '', canonicalUrl: '', error: '網址必須為文字格式' };
  }
  var trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1000) {
    return { valid: false, videoId: '', canonicalUrl: '', hadPlaylistParam: false, error: '請輸入有效的 YouTube 網址' };
  }

  var match = trimmed.match(/^(https?):\/\/([^\/?#]+)([^?#]*)(?:\?([^#]*))?/i);
  if (!match) {
    return { valid: false, videoId: '', canonicalUrl: '', hadPlaylistParam: false, error: '網址格式不正確' };
  }

  var host = match[2].toLowerCase().replace(/:\d+$/, '');
  if (!ALLOWED_YOUTUBE_HOSTS_[host]) {
    return { valid: false, videoId: '', canonicalUrl: '', hadPlaylistParam: false, error: '僅允許官方 YouTube 網域' };
  }

  var pathname = match[3] || '';
  var query = match[4] || '';
  var hadPlaylistParam = /(?:^|&)(?:list|index|start_radio)=/i.test(query);
  var videoId = '';

  if (host === 'youtu.be') {
    videoId = pathname.replace(/^\/+/, '').split('/')[0] || '';
  } else if (pathname === '/playlist') {
    return {
      valid: false,
      videoId: '',
      canonicalUrl: '',
      hadPlaylistParam: true,
      error: '偵測到純播放清單網址 (不含單一影片 v= 參數)，請點開清單內任一影片後再複製網址'
    };
  } else if (pathname === '/watch') {
    var pairs = query.split('&');
    for (var i = 0; i < pairs.length; i++) {
      var kv = pairs[i].split('=');
      if (kv[0] === 'v' && kv[1]) {
        videoId = decodeURIComponent(kv[1]);
        break;
      }
    }
  } else if (
    pathname.indexOf('/shorts/') === 0 ||
    pathname.indexOf('/embed/') === 0 ||
    pathname.indexOf('/live/') === 0
  ) {
    var parts = pathname.split('/').filter(function (s) { return s.length > 0; });
    videoId = parts[1] || '';
  }

  if (!VIDEO_ID_REGEX_.test(videoId)) {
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
 * Sanitize original YouTube title into a safe filename.
 */
function sanitizeFilename_(title, fallbackId) {
  var fallback = (typeof fallbackId === 'string' && VIDEO_ID_REGEX_.test(fallbackId))
    ? 'youtube_' + fallbackId
    : 'youtube_media';

  if (typeof title !== 'string') return fallback;

  var normalizedTitle = typeof toTraditionalChinese_ === 'function' ? toTraditionalChinese_(title) : title;
  var cleaned = normalizedTitle
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/\.\.+/g, '.')
    .replace(/^[.\s]+|[.\s]+$/g, '');

  if (!cleaned) return fallback;

  var baseUpper = cleaned.split('.')[0].toUpperCase();
  if (WINDOWS_RESERVED_NAMES_[baseUpper]) {
    cleaned = '_' + cleaned;
  }

  if (cleaned.length > 140) {
    cleaned = cleaned.slice(0, 140).replace(/[.\s]+$/g, '');
  }

  return cleaned || fallback;
}

/**
 * Verify current Google user email against ALLOWED_USER_EMAILS Script Property.
 */
function getAuthorizedUser_() {
  var props = PropertiesService.getScriptProperties();
  var whitelistRaw = props.getProperty('ALLOWED_USER_EMAILS') || '';
  var activeEmail = '';
  try {
    activeEmail = (Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  } catch (_e) {
    activeEmail = '';
  }

  var effectiveEmail = '';
  try {
    effectiveEmail = (Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
  } catch (_e2) {
    effectiveEmail = '';
  }

  var allowedList = whitelistRaw
    .split(',')
    .map(function (s) { return s.trim().toLowerCase(); })
    .filter(function (s) { return s.length > 0; });

  // Default to owner-only lock if whitelist property has not been explicitly configured yet.
  if (allowedList.length === 0) {
    if (!activeEmail || !effectiveEmail || activeEmail !== effectiveEmail) {
      return {
        authorized: false,
        email: activeEmail,
        error: '尚未設定白名單且目前帳號非部署擁有者，已拒絕存取。'
      };
    }
    return { authorized: true, email: activeEmail, error: '' };
  }

  if (!activeEmail) {
    return {
      authorized: false,
      email: '',
      error: '無法取得目前瀏覽器的 Google 帳號 Email（若同時登入多個 Google 帳號，請切換至單一帳號視窗，或將部署權限設為「只有我自己」）。'
    };
  }

  if (allowedList.indexOf(activeEmail) === -1) {
    return {
      authorized: false,
      email: activeEmail,
      error: '此 Google 帳號 (' + activeEmail + ') 未在白名單授權清單內，已拒絕存取。'
    };
  }

  return { authorized: true, email: activeEmail, error: '' };
}

/**
 * Verify passcode on cloud server side (salted SHA-256 stored in ScriptProperties).
 */
function verifyCloudPasscode(passcode) {
  var userCheck = getAuthorizedUser_();
  if (!userCheck.authorized) {
    return { ok: false, error: userCheck.error };
  }

  var props = PropertiesService.getScriptProperties();
  var salt = props.getProperty('AUTH_PASSCODE_SALT') || '';
  var expectedHash = props.getProperty('AUTH_PASSCODE_HASH') || '';

  if (!salt || !expectedHash) {
    return {
      ok: false,
      error: '雲端密碼尚未初始化，請管理員在 Apps Script 執行 initializeSecurityProperties()。'
    };
  }

  if (typeof passcode !== 'string' || passcode.length < 4 || passcode.length > 128) {
    return { ok: false, error: '密碼長度不正確' };
  }

  var computed = sha256Hex_(salt + ':' + passcode);
  if (!constantTimeEqual_(computed, expectedHash)) {
    return { ok: false, error: '雲端密碼驗證失敗' };
  }

  var sessionToken = Utilities.getUuid() + '-' + sha256Hex_(Utilities.getUuid() + ':' + Date.now()).slice(0, 16);
  var cache = CacheService.getUserCache();
  cache.put('yt22_session_' + sessionToken, userCheck.email, 3600);

  return {
    ok: true,
    sessionToken: sessionToken,
    userEmail: userCheck.email
  };
}

/**
 * Validate active session token + whitelist user lock.
 */
function assertAuthorizedSession_(sessionToken) {
  var userCheck = getAuthorizedUser_();
  if (!userCheck.authorized) {
    throw new Error(userCheck.error);
  }

  var props = PropertiesService.getScriptProperties();
  var expectedHash = props.getProperty('AUTH_PASSCODE_HASH') || '';
  if (!expectedHash) {
    throw new Error('雲端密碼尚未設定，禁止操作。');
  }

  if (typeof sessionToken !== 'string' || !sessionToken) {
    throw new Error('請先完成雲端密碼登入驗證。');
  }

  var cache = CacheService.getUserCache();
  var cachedEmail = cache.get('yt22_session_' + sessionToken);
  if (!cachedEmail || cachedEmail !== userCheck.email) {
    throw new Error('登入工作階段已逾期或無效，請重新驗證密碼。');
  }

  return userCheck.email;
}

/**
 * Lock Spreadsheet ID and Drive Folder ID against ScriptProperties whitelist.
 */
function assertWhitelistedResourceId_(propertyKey, providedId, label) {
  var props = PropertiesService.getScriptProperties();
  var lockedId = (props.getProperty(propertyKey) || '').trim();
  if (!lockedId) {
    throw new Error(label + ' 尚未設定白名單 ID (' + propertyKey + ')');
  }
  if (providedId && providedId.trim() !== lockedId) {
    throw new Error(label + ' ID 與白名單不符，已拒絕存取。');
  }
  return lockedId;
}

var DEFAULT_HUB_FOLDER_ID_ = '1tDRFvA7Jwwu14PE7HMet_BFWKQdQHmWD';
var DEFAULT_UPLOAD_FOLDER_ID_ = '1iU_XerS3G0Cr29nMV3YqyWaOifCS79Lg';

/**
 * Admin helper: run once from Apps Script Editor to configure cloud secrets safely.
 * Never commit real credentials to Git.
 */
function initializeSecurityProperties(rawPasscode, allowedEmailsCsv, spreadsheetId, driveFolderId, youtubeApiKey) {
  if (!rawPasscode || String(rawPasscode).length < 8) {
    throw new Error('管理密碼至少需 8 碼');
  }
  var salt = Utilities.getUuid();
  var hash = sha256Hex_(salt + ':' + String(rawPasscode));
  var props = PropertiesService.getScriptProperties();
  props.setProperties({
    AUTH_PASSCODE_SALT: salt,
    AUTH_PASSCODE_HASH: hash,
    ALLOWED_USER_EMAILS: String(allowedEmailsCsv || '').trim(),
    ALLOWED_HUB_FOLDER_ID: DEFAULT_HUB_FOLDER_ID_,
    ALLOWED_SPREADSHEET_ID: String(spreadsheetId || '').trim(),
    ALLOWED_DRIVE_FOLDER_ID: String(driveFolderId || DEFAULT_UPLOAD_FOLDER_ID_).trim(),
    YOUTUBE_API_KEY: String(youtubeApiKey || '').trim()
  });
  return { ok: true, message: 'Security properties updated.' };
}

/**
 * One-step cloud initializer: locates or creates the database Google Sheet inside
 * the locked Hub Drive folder (1tDRFvA7Jwwu14PE7HMet_BFWKQdQHmWD) and locks the
 * device upload folder (1iU_XerS3G0Cr29nMV3YqyWaOifCS79Lg).
 */
function bootstrapCloudEnvironment(rawPasscode, allowedEmailsCsv, youtubeApiKey) {
  var hubFolder = DriveApp.getFolderById(DEFAULT_HUB_FOLDER_ID_);
  var dbTitle = 'yt22mp3_轉檔資料庫';
  var sheetId = '';
  var existing = hubFolder.getFilesByName(dbTitle);
  while (existing.hasNext()) {
    var f = existing.next();
    if (f.getMimeType() === MimeType.GOOGLE_SHEETS && !f.isTrashed()) {
      sheetId = f.getId();
      break;
    }
  }
  if (!sheetId) {
    var ss = SpreadsheetApp.create(dbTitle);
    sheetId = ss.getId();
    var ssFile = DriveApp.getFileById(sheetId);
    ssFile.moveTo(hubFolder);
  }
  var result = initializeSecurityProperties(
    rawPasscode,
    allowedEmailsCsv,
    sheetId,
    DEFAULT_UPLOAD_FOLDER_ID_,
    youtubeApiKey
  );
  result.spreadsheetId = sheetId;
  result.hubFolderId = DEFAULT_HUB_FOLDER_ID_;
  result.uploadFolderId = DEFAULT_UPLOAD_FOLDER_ID_;
  return result;
}
