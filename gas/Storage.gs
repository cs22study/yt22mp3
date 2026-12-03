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
  var nowIso = new Date().toISOString();
  var originalTitle = String(payload.title || '').slice(0, 200);
  var safeName = sanitizeFilename_(originalTitle, parsed.videoId) + '.' + format;

  var sheet = getLockedSheet_();
  var row = [
    recordId,
    nowIso,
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
    createdAt: nowIso,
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
      createdAt: String(r[1]),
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
      deletedAt: String(r[14]),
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
        shouldDelete ? new Date().toISOString() : '',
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
