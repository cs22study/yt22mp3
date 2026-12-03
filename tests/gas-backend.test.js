'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

function createGasSandbox(overrides = {}) {
  const scriptProps = { ...(overrides.scriptProps || {}) };
  const userCache = {};
  const sheetRows = [];
  const driveFiles = [];
  let uuidCounter = 0;

  const mockSheet = {
    getLastRow: () => sheetRows.length,
    appendRow: (row) => sheetRows.push([...row]),
    getRange: (row, col, numRows, numCols) => ({
      getValues: () => {
        const out = [];
        for (let r = 0; r < numRows; r++) {
          const srcRow = sheetRows[row - 1 + r] || [];
          const slice = [];
          for (let c = 0; c < numCols; c++) {
            slice.push(srcRow[col - 1 + c]);
          }
          out.push(slice);
        }
        return out;
      },
      setValues: (vals) => {
        for (let r = 0; r < vals.length; r++) {
          const targetRow = sheetRows[row - 1 + r];
          for (let c = 0; c < vals[r].length; c++) {
            targetRow[col - 1 + c] = vals[r][c];
          }
        }
      }
    })
  };

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    String,
    Boolean,
    Number,
    Array,
    Object,
    RegExp,
    Error,
    encodeURIComponent,
    decodeURIComponent,
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' },
      computeDigest: (_alg, str) => {
        const buf = crypto.createHash('sha256').update(String(str), 'utf8').digest();
        return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
      },
      base64Decode: (b64) => Buffer.from(String(b64), 'base64'),
      newBlob: (bytes, mimeType, name) => ({ bytes, mimeType, name, getName: () => name }),
      getUuid: () => `uuid-${++uuidCounter}`,
      formatDate: (d, _tz, fmt) => {
        const dt = d instanceof Date ? d : new Date(d);
        const t = new Date(dt.getTime() + 8 * 60 * 60 * 1000);
        const p = (n) => (n < 10 ? '0' : '') + n;
        if (fmt === 'yyyyMMdd_HHmmss') {
          return `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}_${p(t.getUTCHours())}${p(t.getUTCMinutes())}${p(t.getUTCSeconds())}`;
        }
        return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}`;
      }
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(scriptProps, k) ? scriptProps[k] : null),
        setProperties: (obj) => Object.assign(scriptProps, obj)
      })
    },
    CacheService: {
      getUserCache: () => ({
        get: (k) => (Object.prototype.hasOwnProperty.call(userCache, k) ? userCache[k] : null),
        put: (k, v) => { userCache[k] = String(v); },
        remove: (k) => { delete userCache[k]; }
      })
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => overrides.activeEmail ?? 'owner@example.com' }),
      getEffectiveUser: () => ({ getEmail: () => overrides.effectiveEmail ?? 'owner@example.com' })
    },
    SpreadsheetApp: {
      create: (title) => {
        const createdId = 'CREATED_SHEET_999';
        const f = {
          id: createdId,
          name: title,
          mimeType: 'application/vnd.google-apps.spreadsheet',
          parentId: 'root',
          trashed: false
        };
        driveFiles.push(f);
        return { getId: () => createdId };
      },
      openById: (id) => {
        if (id !== scriptProps.ALLOWED_SPREADSHEET_ID) throw new Error('Forbidden Sheet ID');
        return {
          getSheetByName: () => mockSheet,
          insertSheet: () => mockSheet
        };
      }
    },
    DriveApp: {
      getFileById: (fileId) => {
        const found = driveFiles.find((f) => f.id === fileId);
        if (!found) throw new Error('File not found: ' + fileId);
        return {
          getId: () => found.id,
          moveTo: (folder) => { found.parentId = folder.getId(); },
          getParents: () => {
            let sent = false;
            return {
              hasNext: () => !sent,
              next: () => { sent = true; return { getId: () => found.parentId }; }
            };
          },
          setTrashed: (flag) => { found.trashed = Boolean(flag); }
        };
      },
      getFolderById: (id) => {
        const allowed = new Set([
          scriptProps.ALLOWED_DRIVE_FOLDER_ID,
          scriptProps.ALLOWED_HUB_FOLDER_ID,
          '1tDRFvA7Jwwu14PE7HMet_BFWKQdQHmWD',
          '1iU_XerS3G0Cr29nMV3YqyWaOifCS79Lg'
        ]);
        if (!allowed.has(id)) throw new Error('Forbidden Folder ID');
        const wrapFile = (f) => ({
          getId: () => f.id,
          getName: () => f.name,
          getMimeType: () => f.mimeType,
          getSize: () => (f.bytes ? f.bytes.length : String(f.content || '').length),
          getUrl: () => `https://drive.google.com/file/d/${f.id}/view`,
          getLastUpdated: () => f.updatedAt || new Date(),
          isTrashed: () => Boolean(f.trashed)
        });
        return {
          getId: () => id,
          getName: () => '檔案存取區',
          getFilesByName: (name) => {
            const matches = driveFiles.filter((f) => f.parentId === id && f.name === name);
            let idx = 0;
            return {
              hasNext: () => idx < matches.length,
              next: () => wrapFile(matches[idx++])
            };
          },
          getFiles: () => {
            const matches = driveFiles.filter((f) => f.parentId === id);
            let idx = 0;
            return {
              hasNext: () => idx < matches.length,
              next: () => wrapFile(matches[idx++])
            };
          },
          createFile: (nameOrBlob, content, mimeType) => {
            const isBlob = typeof nameOrBlob === 'object' && nameOrBlob !== null;
            const f = {
              id: `drive-${driveFiles.length + 1}`,
              parentId: id,
              name: isBlob ? nameOrBlob.name : nameOrBlob,
              content: isBlob ? '' : content,
              bytes: isBlob ? nameOrBlob.bytes : null,
              mimeType: isBlob ? nameOrBlob.mimeType : mimeType,
              updatedAt: new Date(),
              trashed: false
            };
            driveFiles.push(f);
            return wrapFile(f);
          }
        };
      }
    },
    MimeType: { CSV: 'text/csv', GOOGLE_SHEETS: 'application/vnd.google-apps.spreadsheet' },
    ScriptApp: { getOAuthToken: () => 'mock-oauth-token-123' },
    YouTube: overrides.YouTube,
    UrlFetchApp: overrides.UrlFetchApp || {
      fetch: () => ({ getResponseCode: () => 404, getContentText: () => '{}' })
    },
    HtmlService: {
      XFrameOptionsMode: { DEFAULT: 'DEFAULT', ALLOWALL: 'ALLOWALL' },
      createTemplateFromFile: () => ({
        evaluate: () => ({
          _mode: null,
          setTitle: function () { return this; },
          setXFrameOptionsMode: function (mode) {
            if (!mode) throw new Error('引數不能為空值：mode');
            this._mode = mode;
            return this;
          },
          addMetaTag: function () { return this; }
        })
      })
    }
  };

  vm.createContext(sandbox);
  const gasDir = path.resolve(__dirname, '..', 'gas');
  for (const file of ['S2T.gs', 'Security.gs', 'Storage.gs', 'Code.gs']) {
    const code = fs.readFileSync(path.join(gasDir, file), 'utf8');
    vm.runInContext(code, sandbox, { filename: file });
  }

  return { sandbox, scriptProps, sheetRows, driveFiles };
}

test('GAS Security enforces email whitelist, salted SHA-256 cloud passcode, and resource ID locks', () => {
  const { sandbox } = createGasSandbox({
    activeEmail: 'owner@example.com',
    effectiveEmail: 'owner@example.com'
  });

  sandbox.initializeSecurityProperties(
    'MyStrongPass123!',
    'owner@example.com, teammate@example.com',
    'SHEET_123',
    'DRIVE_456',
    ''
  );

  // Wrong passcode fails
  const badLogin = sandbox.verifyCloudPasscode('WrongPass');
  assert.equal(badLogin.ok, false);

  // Correct passcode succeeds and returns token
  const goodLogin = sandbox.verifyCloudPasscode('MyStrongPass123!');
  assert.equal(goodLogin.ok, true);
  assert.ok(goodLogin.sessionToken);

  // Invalid session throws
  assert.throws(() => sandbox.listTaskLogs('forged-token', true));

  // Unauthorized user cannot login even with correct passcode
  const { sandbox: outsiderBox } = createGasSandbox({
    activeEmail: 'intruder@evil.com',
    effectiveEmail: 'owner@example.com',
    scriptProps: {
      ALLOWED_USER_EMAILS: 'owner@example.com',
      AUTH_PASSCODE_SALT: 's',
      AUTH_PASSCODE_HASH: 'h'
    }
  });
  const outsiderRes = outsiderBox.verifyCloudPasscode('MyStrongPass123!');
  assert.equal(outsiderRes.ok, false);
});

test('GAS Storage logs, soft-deletes, restores, and exports BOM CSV to locked Drive folder', () => {
  const { sandbox, sheetRows, driveFiles } = createGasSandbox();
  sandbox.initializeSecurityProperties('PassWord999', 'owner@example.com', 'SHEET_OK', 'FOLDER_OK', '');
  const login = sandbox.verifyCloudPasscode('PassWord999');

  const added = sandbox.appendTaskLog(login.sessionToken, {
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    title: '無版權森林音樂',
    format: 'mp3',
    quality: '192',
    licenseCode: 'creativeCommon',
    status: 'completed_local'
  });
  assert.equal(added.ok, true);
  assert.equal(added.sanitizedFilename, '無版權森林音樂.mp3');
  assert.equal(sheetRows.length, 2); // header + 1 row

  sandbox.softDeleteTaskLog(login.sessionToken, added.recordId);
  assert.equal(sandbox.listTaskLogs(login.sessionToken, false).items.length, 0);
  assert.equal(sandbox.listTaskLogs(login.sessionToken, true).items[0].isDeleted, true);

  sandbox.restoreTaskLog(login.sessionToken, added.recordId);
  assert.equal(sandbox.listTaskLogs(login.sessionToken, false).items.length, 1);

  const backup = sandbox.exportLogsToDriveCsv(login.sessionToken);
  assert.equal(backup.ok, true);
  assert.equal(driveFiles.length, 1);
  assert.equal(driveFiles[0].content.startsWith('\uFEFF'), true);
});

test('GAS Code inspectYouTubeVideo classifies CC license via Advanced YouTube Service and falls back to oEmbed', () => {
  const { sandbox } = createGasSandbox({
    YouTube: {
      Videos: {
        list: () => ({
          items: [{
            snippet: { title: 'CC0 Nature Clip', channelTitle: 'NatureLab' },
            status: { license: 'creativeCommon' },
            contentDetails: { duration: 'PT3M10S' }
          }]
        })
      }
    }
  });
  sandbox.initializeSecurityProperties('PassWord999', 'owner@example.com', 'S', 'D', '');
  const login = sandbox.verifyCloudPasscode('PassWord999');

  const res = sandbox.inspectYouTubeVideo(login.sessionToken, 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(res.ok, true);
  assert.equal(res.video.isCreativeCommons, true);
  assert.equal(res.video.sanitizedTitle, 'CC0 Nature Clip');

  // Fallback oEmbed test when YouTube Advanced Service is absent
  const { sandbox: oembedBox } = createGasSandbox({
    UrlFetchApp: {
      fetch: () => ({
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ title: 'oEmbed Title', author_name: 'Author' })
      })
    }
  });
  oembedBox.initializeSecurityProperties('PassWord999', 'owner@example.com', 'S', 'D', '');
  const login2 = oembedBox.verifyCloudPasscode('PassWord999');
  const res2 = oembedBox.inspectYouTubeVideo(login2.sessionToken, 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(res2.ok, true);
  assert.equal(res2.video.title, 'oEmbed Title');
  assert.equal(res2.video.licenseCode, 'unknown');
});

test('GAS bootstrapCloudEnvironment locks Hub/Upload folders and Drive upload supports soft-delete & restore', () => {
  const { sandbox, scriptProps } = createGasSandbox();
  const boot = sandbox.bootstrapCloudEnvironment('StrongPass!88', 'owner@example.com', '');
  assert.equal(boot.ok, true);
  assert.equal(boot.hubFolderId, '1tDRFvA7Jwwu14PE7HMet_BFWKQdQHmWD');
  assert.equal(boot.uploadFolderId, '1iU_XerS3G0Cr29nMV3YqyWaOifCS79Lg');
  assert.equal(scriptProps.ALLOWED_DRIVE_FOLDER_ID, '1iU_XerS3G0Cr29nMV3YqyWaOifCS79Lg');

  const login = sandbox.verifyCloudPasscode('StrongPass!88');
  assert.equal(login.ok, true);

  // Reject disallowed file extension
  assert.throws(() => sandbox.uploadMediaToDriveFolder(login.sessionToken, {
    filename: 'malware.exe',
    ext: 'exe',
    base64Data: Buffer.from('bad').toString('base64')
  }));

  // Upload MP3 preserving sanitized original title
  const uploaded = sandbox.uploadMediaToDriveFolder(login.sessionToken, {
    filename: '海浪白噪音：放鬆音樂?.mp3',
    ext: 'mp3',
    base64Data: Buffer.from('FAKE_MP3_BYTES').toString('base64')
  });
  assert.equal(uploaded.ok, true);
  assert.equal(uploaded.fileName, '海浪白噪音：放鬆音樂_.mp3');

  const list1 = sandbox.listDriveAccessFiles(login.sessionToken, false);
  assert.equal(list1.items.length, 1);

  sandbox.softDeleteDriveFile(login.sessionToken, uploaded.fileId);
  assert.equal(sandbox.listDriveAccessFiles(login.sessionToken, false).items.length, 0);
  assert.equal(sandbox.listDriveAccessFiles(login.sessionToken, true).items[0].isTrashed, true);

  sandbox.restoreDriveFile(login.sessionToken, uploaded.fileId);
  assert.equal(sandbox.listDriveAccessFiles(login.sessionToken, false).items.length, 1);
});

test('GAS doGet uses valid HtmlService.XFrameOptionsMode.DEFAULT', () => {
  const { sandbox } = createGasSandbox();
  const output = sandbox.doGet();
  assert.equal(output._mode, 'DEFAULT');
});

test('GAS Storage formats timestamps in Asia/Taipei and honors custom categorized filename', () => {
  const { sandbox } = createGasSandbox();
  sandbox.initializeSecurityProperties('PassWord999', 'owner@example.com', 'SHEET_OK', 'FOLDER_OK', '');
  const login = sandbox.verifyCloudPasscode('PassWord999');

  const added = sandbox.appendTaskLog(login.sessionToken, {
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    title: '热门歌曲精选',
    sanitizedFilename: '[韩语流行] 热门歌曲精选',
    format: 'mp3',
    quality: '320',
    licenseCode: 'standard',
    status: 'synced_drive'
  });
  assert.equal(added.sanitizedFilename, '[韓語流行] 熱門歌曲精選.mp3');
  assert.match(added.createdAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

  const listParsed = sandbox.parseYouTubeUrl_('https://www.youtube.com/watch?v=YovF-DzZlw0&list=PLhU6qTo5tQeXVBd-5yxOEWO5xC-Mt7ji5');
  assert.equal(listParsed.valid, true);
  assert.equal(listParsed.videoId, 'YovF-DzZlw0');
  assert.equal(listParsed.canonicalUrl, 'https://www.youtube.com/watch?v=YovF-DzZlw0');
  assert.equal(listParsed.hadPlaylistParam, true);
});

test('GAS prepareDriveResumableUpload authorizes large (>25MB) MP3/MP4 uploads into locked folder', () => {
  const { sandbox } = createGasSandbox();
  sandbox.initializeSecurityProperties('PassWord999', 'owner@example.com', 'SHEET_OK', 'FOLDER_OK', '');
  const login = sandbox.verifyCloudPasscode('PassWord999');

  // Rejects unsupported extension or over-limit size
  assert.throws(() => sandbox.prepareDriveResumableUpload(login.sessionToken, {
    filename: 'bad.exe',
    ext: 'exe',
    fileSizeBytes: 50 * 1024 * 1024
  }));
  assert.throws(() => sandbox.prepareDriveResumableUpload(login.sessionToken, {
    filename: 'huge.mp4',
    ext: 'mp4',
    fileSizeBytes: 2 * 1024 * 1024 * 1024
  }));

  // Allows 95MB MP3 into locked folder and converts/sanitizes filename
  const ticket = sandbox.prepareDriveResumableUpload(login.sessionToken, {
    filename: '[国语流行] 十二月新歌?.mp3',
    ext: 'mp3',
    fileSizeBytes: 95 * 1024 * 1024
  });
  assert.equal(ticket.ok, true);
  assert.equal(ticket.folderId, 'FOLDER_OK');
  assert.equal(ticket.fileName, '[國語流行] 十二月新歌_.mp3');
  assert.equal(ticket.mimeType, 'audio/mpeg');
  assert.equal(ticket.accessToken, 'mock-oauth-token-123');
});
