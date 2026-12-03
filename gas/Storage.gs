/**
 * gas/Storage.gs
 * Google Sheets log persistence (with soft-delete & restore) and Google Drive CSV backup.
 */

var LOG_SHEET_NAME_ = 'yt22mp3_Logs';
var LOG_HEADERS_ = [
  'record_id',
  'created_at',
  'user_email',
  'video_id',
  'original_title',
  'sanitized_filename',
  'format',
  'quality',
  'license_code',
  'status',
  'drive_file_id',
  'local_path',
  'notes',
  'is_deleted',
  'deleted_at',
  'deleted_by'
];

function formatTaipeiTime_(val) {
  if (!val) return '';
  var d = (val instanceof Date) ? val : new Date(val);
  if (isNaN(d.getTime())) {
    return String(val).slice(0, 19).replace('T', ' ');
  }
  return Utilities.formatDate(d, 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
}

function getLockedSheet_() {
  var sheetId = assertWhitelistedResourceId_('ALLOWED_SPREADSHEET_ID', '', 'Google Sheets');
  var ss = SpreadsheetApp.openById(sheetId);
  var sheet = ss.getSheetByName(LOG_SHEET_NAME_);
  if (!sheet) {
    sheet = ss.insertSheet(LOG_SHEET_NAME_);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(LOG_HEADERS_);
  }
  return sheet;
}

function appendTaskLog(sessionToken, payload) {
  var userEmail = assertAuthorizedSession_(sessionToken);
  if (!payload || typeof payload !== 'object') {
    throw new Error('無效的紀錄資料');
  }

  var parsed = parseYouTubeUrl_(payload.url || ('https://www.youtube.com/watch?v=' + (payload.videoId || '')));
  if (!parsed.valid) {
    throw new Error(parsed.error);
  }

  var format = String(payload.format || 'mp4').toLowerCase();
  if (format !== 'mp4' && format !== 'mp3') {
    throw new Error('格式僅支援 mp4 或 mp3');
  }

  var recordId = Utilities.getUuid();
  var nowTaipei = formatTaipeiTime_(new Date());
  var originalTitle = String(payload.title || '').slice(0, 200);
  var requestedName = String(payload.sanitizedFilename || '').replace(/\.[^.]+$/, '').trim();
  var safeName = sanitizeFilename_(requestedName || originalTitle, parsed.videoId) + '.' + format;

  var sheet = getLockedSheet_();
  var row = [
    recordId,
    nowTaipei,
    userEmail,
    parsed.videoId,
    sanitizeSheetCell_(originalTitle),
    sanitizeSheetCell_(safeName),
    format,
    sanitizeSheetCell_(String(payload.quality || '')),
    sanitizeSheetCell_(String(payload.licenseCode || 'unknown')),
    sanitizeSheetCell_(String(payload.status || 'queued')),
    sanitizeSheetCell_(String(payload.driveFileId || '')),
    sanitizeSheetCell_(String(payload.localPath || '')),
    sanitizeSheetCell_(String(payload.notes || '').slice(0, 300)),
    false,
    '',
    ''
  ];

  sheet.appendRow(row);
  return {
    ok: true,
    recordId: recordId,
    createdAt: nowTaipei,
    sanitizedFilename: safeName
  };
}

function listTaskLogs(sessionToken, includeDeleted) {
  assertAuthorizedSession_(sessionToken);
  var sheet = getLockedSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return { ok: true, items: [] };
  }

  var values = sheet.getRange(2, 1, lastRow - 1, LOG_HEADERS_.length).getValues();
  var items = [];
  for (var i = values.length - 1; i >= 0; i--) {
    var r = values[i];
    var isDeleted = r[13] === true || String(r[13]).toUpperCase() === 'TRUE';
    if (!includeDeleted && isDeleted) {
      continue;
    }
    items.push({
      recordId: String(r[0]),
      createdAt: formatTaipeiTime_(r[1]),
      userEmail: String(r[2]),
      videoId: String(r[3]),
      originalTitle: String(r[4]),
      sanitizedFilename: String(r[5]),
      format: String(r[6]),
      quality: String(r[7]),
      licenseCode: String(r[8]),
      status: String(r[9]),
      driveFileId: String(r[10]),
      localPath: String(r[11]),
      notes: String(r[12]),
      isDeleted: isDeleted,
      deletedAt: formatTaipeiTime_(r[14]),
      deletedBy: String(r[15])
    });
  }
  return { ok: true, items: items };
}

function setSoftDeleteFlag_(sessionToken, recordId, shouldDelete) {
  var userEmail = assertAuthorizedSession_(sessionToken);
  if (!recordId || typeof recordId !== 'string') {
    throw new Error('缺少 recordId');
  }

  var sheet = getLockedSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    throw new Error('找不到指定紀錄');
  }

  var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === recordId) {
      var rowNum = i + 2;
      sheet.getRange(rowNum, 14, 1, 3).setValues([[
        Boolean(shouldDelete),
        shouldDelete ? formatTaipeiTime_(new Date()) : '',
        shouldDelete ? userEmail : ''
      ]]);
      return { ok: true, recordId: recordId, isDeleted: Boolean(shouldDelete) };
    }
  }
  throw new Error('找不到指定紀錄: ' + recordId);
}

function softDeleteTaskLog(sessionToken, recordId) {
  return setSoftDeleteFlag_(sessionToken, recordId, true);
}

function restoreTaskLog(sessionToken, recordId) {
  return setSoftDeleteFlag_(sessionToken, recordId, false);
}

function exportLogsToDriveCsv(sessionToken) {
  assertAuthorizedSession_(sessionToken);
  var folderId = assertWhitelistedResourceId_('ALLOWED_DRIVE_FOLDER_ID', '', 'Google Drive 資料夾');
  var folder = DriveApp.getFolderById(folderId);
  var result = listTaskLogs(sessionToken, true);

  var lines = [LOG_HEADERS_.join(',')];
  result.items.forEach(function (item) {
    var cols = [
      item.recordId, item.createdAt, item.userEmail, item.videoId,
      item.originalTitle, item.sanitizedFilename, item.format, item.quality,
      item.licenseCode, item.status, item.driveFileId, item.localPath,
      item.notes, item.isDeleted, item.deletedAt, item.deletedBy
    ].map(function (v) {
      var cell = sanitizeSheetCell_(v);
      return '"' + String(cell).replace(/"/g, '""') + '"';
    });
    lines.push(cols.join(','));
  });

  var csvContent = '\uFEFF' + lines.join('\r\n');
  var filename = 'yt22mp3_backup_' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMdd_HHmmss') + '.csv';
  var file = folder.createFile(filename, csvContent, MimeType.CSV);

  return {
    ok: true,
    fileId: file.getId(),
    fileName: file.getName(),
    url: file.getUrl()
  };
}

var ALLOWED_UPLOAD_MIME_ = {
  mp4: 'video/mp4',
  mp3: 'audio/mpeg',
  csv: 'text/csv',
  txt: 'text/plain'
};

var MAX_RESUMABLE_UPLOAD_BYTES_ = 1024 * 1024 * 1024; // 1 GB safety limit

function validateDriveUploadMetadata_(sessionToken, payload) {
  var userEmail = assertAuthorizedSession_(sessionToken);
  if (!payload || typeof payload !== 'object') {
    throw new Error('無效的上傳資料');
  }

  var ext = String(payload.ext || '').toLowerCase().replace(/^\./, '');
  var mimeType = ALLOWED_UPLOAD_MIME_[ext];
  if (!mimeType) {
    throw new Error('僅允許上傳 mp4, mp3, csv 或 txt 檔案');
  }

  var rawName = String(payload.filename || 'yt22mp3_upload').replace(/\.[^.]+$/, '');
  var safeName = sanitizeFilename_(rawName, payload.videoId || '') + '.' + ext;
  var folderId = assertWhitelistedResourceId_('ALLOWED_DRIVE_FOLDER_ID', '', 'Google Drive 檔案存取區');

  return {
    userEmail: userEmail,
    ext: ext,
    mimeType: mimeType,
    safeName: safeName,
    folderId: folderId
  };
}

/**
 * Upload a small MP4/MP3/log file (<= 25MB) to the locked Drive folder via base64 payload.
 */
function uploadMediaToDriveFolder(sessionToken, payload) {
  var meta = validateDriveUploadMetadata_(sessionToken, payload);

  var base64Data = String(payload.base64Data || '');
  if (!base64Data || base64Data.length > 35 * 1024 * 1024) {
    throw new Error('檔案超過 Base64 單次上傳限制，請改用分塊續傳上傳');
  }

  var bytes = Utilities.base64Decode(base64Data);
  var blob = Utilities.newBlob(bytes, meta.mimeType, meta.safeName);
  var folder = DriveApp.getFolderById(meta.folderId);
  var file = folder.createFile(blob);

  return {
    ok: true,
    fileId: file.getId(),
    fileName: file.getName(),
    url: file.getUrl(),
    sizeBytes: bytes.length,
    uploadedBy: meta.userEmail
  };
}

/**
 * Authorize a large-file (> 15MB, up to 1GB) Google Drive v3 resumable upload into the locked folder.
 */
function prepareDriveResumableUpload(sessionToken, payload) {
  var meta = validateDriveUploadMetadata_(sessionToken, payload);
  var sizeBytes = Number(payload.fileSizeBytes || 0);
  if (!isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_RESUMABLE_UPLOAD_BYTES_) {
    throw new Error('檔案大小須介於 1 byte 與 1 GB 之間');
  }

  // Ensure Drive folder is accessible under authorized OAuth scope before minting upload ticket
  DriveApp.getFolderById(meta.folderId).getName();

  return {
    ok: true,
    accessToken: ScriptApp.getOAuthToken(),
    folderId: meta.folderId,
    fileName: meta.safeName,
    mimeType: meta.mimeType,
    fileSizeBytes: Math.floor(sizeBytes),
    uploadedBy: meta.userEmail
  };
}

/**
 * List files stored in the locked Drive upload folder (檔案存取區).
 */
function listDriveAccessFiles(sessionToken, includeTrashed) {
  assertAuthorizedSession_(sessionToken);
  var folderId = assertWhitelistedResourceId_('ALLOWED_DRIVE_FOLDER_ID', '', 'Google Drive 檔案存取區');
  var folder = DriveApp.getFolderById(folderId);
  var iter = folder.getFiles();
  var files = [];

  while (iter.hasNext()) {
    var f = iter.next();
    var trashed = f.isTrashed();
    if (!includeTrashed && trashed) continue;
    files.push({
      fileId: f.getId(),
      name: f.getName(),
      mimeType: f.getMimeType(),
      sizeBytes: f.getSize(),
      url: f.getUrl(),
      updatedAt: formatTaipeiTime_(f.getLastUpdated()),
      isTrashed: trashed
    });
  }

  files.sort(function (a, b) {
    return a.updatedAt < b.updatedAt ? 1 : -1;
  });

  return { ok: true, folderId: folderId, items: files };
}

function setDriveFileTrashed_(sessionToken, fileId, shouldTrash) {
  assertAuthorizedSession_(sessionToken);
  if (!fileId || typeof fileId !== 'string') {
    throw new Error('缺少 fileId');
  }
  var folderId = assertWhitelistedResourceId_('ALLOWED_DRIVE_FOLDER_ID', '', 'Google Drive 檔案存取區');
  var file = DriveApp.getFileById(fileId);
  var parents = file.getParents();
  var belongsToLockedFolder = false;
  while (parents.hasNext()) {
    if (parents.next().getId() === folderId) {
      belongsToLockedFolder = true;
      break;
    }
  }
  if (!belongsToLockedFolder) {
    throw new Error('檔案不屬於白名單檔案存取區資料夾，已拒絕異動。');
  }
  file.setTrashed(Boolean(shouldTrash));
  return { ok: true, fileId: fileId, isTrashed: Boolean(shouldTrash) };
}

function softDeleteDriveFile(sessionToken, fileId) {
  return setDriveFileTrashed_(sessionToken, fileId, true);
}

function restoreDriveFile(sessionToken, fileId) {
  return setDriveFileTrashed_(sessionToken, fileId, false);
}
