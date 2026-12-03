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
      getUuid: () => `uuid-${++uuidCounter}`,
      formatDate: () => '20261203_090000'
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
      openById: (id) => {
        if (id !== scriptProps.ALLOWED_SPREADSHEET_ID) throw new Error('Forbidden Sheet ID');
        return {
          getSheetByName: () => mockSheet,
          insertSheet: () => mockSheet
        };
      }
    },
    DriveApp: {
      getFolderById: (id) => {
        if (id !== scriptProps.ALLOWED_DRIVE_FOLDER_ID) throw new Error('Forbidden Folder ID');
        return {
          createFile: (name, content, mimeType) => {
            const f = { id: `drive-${driveFiles.length + 1}`, name, content, mimeType };
            driveFiles.push(f);
            return {
              getId: () => f.id,
              getName: () => f.name,
              getUrl: () => `https://drive.google.com/file/d/${f.id}/view`
            };
          }
        };
      }
    },
    MimeType: { CSV: 'text/csv' },
    YouTube: overrides.YouTube,
    UrlFetchApp: overrides.UrlFetchApp || {
      fetch: () => ({ getResponseCode: () => 404, getContentText: () => '{}' })
    },
    HtmlService: {
      XFrameOptionsMode: { DENY: 'DENY' },
      createTemplateFromFile: () => ({
        evaluate: () => ({
          setTitle: function () { return this; },
          setXFrameOptionsMode: function () { return this; },
          addMetaTag: function () { return this; }
        })
      })
    }
  };

  vm.createContext(sandbox);
  const gasDir = path.resolve(__dirname, '..', 'gas');
  for (const file of ['Security.gs', 'Storage.gs', 'Code.gs']) {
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
