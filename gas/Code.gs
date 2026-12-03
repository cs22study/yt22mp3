/**
 * gas/Code.gs
 * Web App entry point & YouTube metadata / Creative Commons license inspector.
 */

function doGet() {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('yt22mp3 轉檔APP — Cloud Hub')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function getAppBootstrap() {
  var userCheck = getAuthorizedUser_();
  var props = PropertiesService.getScriptProperties();
  var hasPasscode = Boolean(props.getProperty('AUTH_PASSCODE_HASH'));
  var hasSheet = Boolean(props.getProperty('ALLOWED_SPREADSHEET_ID'));
  var hasDrive = Boolean(props.getProperty('ALLOWED_DRIVE_FOLDER_ID'));

  return {
    ok: true,
    authorizedEmail: userCheck.authorized,
    userEmail: userCheck.authorized ? userCheck.email : '',
    authError: userCheck.authorized ? '' : userCheck.error,
    passcodeConfigured: hasPasscode,
    sheetConfigured: hasSheet,
    driveConfigured: hasDrive
  };
}

function logoutSession(sessionToken) {
  if (typeof sessionToken === 'string' && sessionToken) {
    CacheService.getUserCache().remove('yt22_session_' + sessionToken);
  }
  return { ok: true };
}

/**
 * Inspect YouTube video metadata & Creative Commons license status.
 * Uses Advanced YouTube Service or YOUTUBE_API_KEY if available, with oEmbed fallback.
 */
function inspectYouTubeVideo(sessionToken, rawUrl) {
  assertAuthorizedSession_(sessionToken);
  var parsed = parseYouTubeUrl_(rawUrl);
  if (!parsed.valid) {
    return { ok: false, error: parsed.error };
  }

  var videoId = parsed.videoId;
  var props = PropertiesService.getScriptProperties();
  var apiKey = (props.getProperty('YOUTUBE_API_KEY') || '').trim();

  var meta = null;

  // 1) Try GAS Advanced YouTube Service
  if (typeof YouTube !== 'undefined' && YouTube.Videos && typeof YouTube.Videos.list === 'function') {
    try {
      var advRes = YouTube.Videos.list('snippet,contentDetails,status', { id: videoId });
      if (advRes && advRes.items && advRes.items.length > 0) {
        meta = parseYouTubeApiItem_(advRes.items[0], videoId);
      }
    } catch (_errAdv) {
      meta = null;
    }
  }

  // 2) Try YouTube Data API v3 REST with API key from ScriptProperties
  if (!meta && apiKey) {
    try {
      var apiUrl = 'https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,status&id=' +
        encodeURIComponent(videoId) + '&key=' + encodeURIComponent(apiKey);
      var apiResp = UrlFetchApp.fetch(apiUrl, { muteHttpExceptions: true });
      if (apiResp.getResponseCode() === 200) {
        var json = JSON.parse(apiResp.getContentText());
        if (json.items && json.items.length > 0) {
          meta = parseYouTubeApiItem_(json.items[0], videoId);
        }
      }
    } catch (_errRest) {
      meta = null;
    }
  }

  // 3) Fallback to YouTube oEmbed (free, zero API key; license remains 'unknown')
  if (!meta) {
    try {
      var oembedUrl = 'https://www.youtube.com/oembed?url=' +
        encodeURIComponent(parsed.canonicalUrl) + '&format=json';
      var oResp = UrlFetchApp.fetch(oembedUrl, { muteHttpExceptions: true });
      if (oResp.getResponseCode() === 200) {
        var oJson = JSON.parse(oResp.getContentText());
        var title = typeof toTraditionalChinese_ === 'function'
          ? toTraditionalChinese_(String(oJson.title || ('youtube_' + videoId)))
          : String(oJson.title || ('youtube_' + videoId));
        var channel = typeof toTraditionalChinese_ === 'function'
          ? toTraditionalChinese_(String(oJson.author_name || '未知頻道'))
          : String(oJson.author_name || '未知頻道');
        meta = {
          videoId: videoId,
          canonicalUrl: parsed.canonicalUrl,
          title: title,
          sanitizedTitle: sanitizeFilename_(title, videoId),
          channelTitle: channel,
          durationText: '需連接本機引擎或 YouTube API 取得',
          thumbnailUrl: String(oJson.thumbnail_url || ''),
          licenseCode: 'unknown',
          licenseLabel: '未啟用 YouTube Data API (請用本機引擎確認授權)',
          isCreativeCommons: false
        };
      }
    } catch (_errOembed) {
      meta = null;
    }
  }

  if (!meta) {
    return { ok: false, error: '無法取得影片資訊，請確認網址是否公開或網路連線狀態。' };
  }

  return { ok: true, video: meta };
}

function parseYouTubeApiItem_(item, videoId) {
  var snippet = item.snippet || {};
  var status = item.status || {};
  var contentDetails = item.contentDetails || {};
  var rawTitle = String(snippet.title || ('youtube_' + videoId));
  var title = typeof toTraditionalChinese_ === 'function' ? toTraditionalChinese_(rawTitle) : rawTitle;
  var rawChannel = String(snippet.channelTitle || '未知頻道');
  var channelTitle = typeof toTraditionalChinese_ === 'function' ? toTraditionalChinese_(rawChannel) : rawChannel;
  var license = String(status.license || 'youtube');
  var isCc = license === 'creativeCommon';
  var thumbs = snippet.thumbnails || {};
  var thumbObj = thumbs.high || thumbs.medium || thumbs.default || {};

  return {
    videoId: videoId,
    canonicalUrl: 'https://www.youtube.com/watch?v=' + videoId,
    title: title,
    sanitizedTitle: sanitizeFilename_(title, videoId),
    channelTitle: channelTitle,
    durationText: String(contentDetails.duration || ''),
    thumbnailUrl: String(thumbObj.url || ''),
    licenseCode: isCc ? 'creativeCommon' : 'standard',
    licenseLabel: isCc ? 'Creative Commons (可授權使用)' : '標準 YouTube 授權 (非 CC)',
    isCreativeCommons: isCc
  };
}
