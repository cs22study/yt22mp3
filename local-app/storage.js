'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  sanitizeFilename,
  toTraditionalChinese,
  buildCategorizedFilename,
  formatTaipeiDateTime,
  sanitizeCsvCell
} = require('../shared/validation');

const CSV_HEADERS = [
  'record_id',
  'created_at_taipei',
  'video_id',
  'category',
  'original_title',
  'sanitized_filename',
  'format',
  'quality',
  'license_code',
  'status',
  'file_size_bytes',
  'file_path',
  'is_deleted',
  'deleted_at_taipei',
  'notes'
];

/**
 * Resolve a target path and verify it stays strictly inside baseDir (anti-traversal).
 */
function resolveInsideDir(baseDir, candidatePath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(baseDir, candidatePath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('偵測到非法路徑存取 (Path Traversal Blocked)');
  }
  return resolvedTarget;
}

/**
 * Validate a user-chosen local download directory, blocking OS system folders and drive roots.
 */
function validateCustomDownloadDir(rawDir) {
  if (typeof rawDir !== 'string' || !rawDir.trim()) {
    throw new Error('請輸入有效的本機資料夾路徑');
  }
  const resolved = path.resolve(rawDir.trim());
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) {
    throw new Error('基於安全考量，不可直接選擇磁碟機根目錄作為下載資料夾');
  }
  const lower = resolved.toLowerCase();
  const forbiddenPrefixes = [
    'c:\\windows',
    'c:\\program files',
    'c:\\program files (x86)',
    'c:\\programdata'
  ];
  for (const prefix of forbiddenPrefixes) {
    if (lower === prefix || lower.startsWith(prefix + '\\')) {
      throw new Error('基於安全考量，不可選擇系統目錄作為下載資料夾');
    }
  }
  return resolved;
}

function moveFileSafe(srcPath, destPath) {
  try {
    fs.renameSync(srcPath, destPath);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      fs.copyFileSync(srcPath, destPath);
      fs.unlinkSync(srcPath);
    } else {
      throw err;
    }
  }
}

class LocalStorage {
  constructor(baseDir) {
    this.baseDir = path.resolve(baseDir);
    this.defaultDownloadsDir = path.join(this.baseDir, 'downloads');
    this.downloadsDir = this.defaultDownloadsDir;
    this.trashDir = path.join(this.baseDir, 'trash');
    this.logsDir = path.join(this.baseDir, 'logs');
    this.configPath = path.join(this.baseDir, 'config.json');
    this.jsonlPath = path.join(this.logsDir, 'yt22mp3-history.jsonl');
    this.csvPath = path.join(this.logsDir, 'yt22mp3-history.csv');
    this.ensureDirectories();
    this.loadConfig();
  }

  ensureDirectories() {
    fs.mkdirSync(this.defaultDownloadsDir, { recursive: true });
    fs.mkdirSync(this.trashDir, { recursive: true });
    fs.mkdirSync(this.logsDir, { recursive: true });
    if (!fs.existsSync(this.jsonlPath)) {
      fs.writeFileSync(this.jsonlPath, '', 'utf8');
    }
    if (!fs.existsSync(this.csvPath)) {
      fs.writeFileSync(this.csvPath, '\uFEFF' + CSV_HEADERS.join(',') + '\r\n', 'utf8');
    }
  }

  loadConfig() {
    if (!fs.existsSync(this.configPath)) {
      this.config = { customDownloadDir: '' };
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      this.config = {
        customDownloadDir: typeof parsed.customDownloadDir === 'string' ? parsed.customDownloadDir : ''
      };
      if (this.config.customDownloadDir) {
        const safeDir = validateCustomDownloadDir(this.config.customDownloadDir);
        fs.mkdirSync(safeDir, { recursive: true });
        this.downloadsDir = safeDir;
      }
    } catch (_e) {
      this.config = { customDownloadDir: '' };
      this.downloadsDir = this.defaultDownloadsDir;
    }
  }

  saveConfig() {
    fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf8');
  }

  getDownloadSettings() {
    return {
      defaultDownloadsDir: this.defaultDownloadsDir,
      currentDownloadsDir: this.downloadsDir,
      isCustomDir: path.resolve(this.downloadsDir) !== path.resolve(this.defaultDownloadsDir)
    };
  }

  setDownloadDir(rawDir, remember = true) {
    const safeDir = validateCustomDownloadDir(rawDir);
    fs.mkdirSync(safeDir, { recursive: true });
    this.downloadsDir = safeDir;
    if (remember) {
      this.config.customDownloadDir = safeDir;
      this.saveConfig();
    }
    return this.getDownloadSettings();
  }

  resetDownloadDir() {
    this.downloadsDir = this.defaultDownloadsDir;
    this.config.customDownloadDir = '';
    this.saveConfig();
    return this.getDownloadSettings();
  }

  /**
   * Build a collision-free file path inside target directory preserving category prefix + original title.
   */
  resolveUniqueDownloadPath(title, videoId, ext, options = {}) {
    const targetDir = options.targetDir
      ? validateCustomDownloadDir(options.targetDir)
      : this.downloadsDir;
    fs.mkdirSync(targetDir, { recursive: true });

    const customNameRaw = typeof options.customFilename === 'string' ? options.customFilename.trim() : '';
    let cleanBase;
    if (customNameRaw) {
      const stripped = customNameRaw.replace(/\.(mp4|mp3)$/i, '');
      cleanBase = sanitizeFilename(toTraditionalChinese(stripped), videoId);
    } else {
      cleanBase = buildCategorizedFilename(title, options.category || '', videoId);
    }

    const safeExt = ext === 'mp3' ? 'mp3' : 'mp4';
    let candidate = `${cleanBase}.${safeExt}`;
    let fullPath = resolveInsideDir(targetDir, candidate);
    let counter = 2;

    while (fs.existsSync(fullPath)) {
      candidate = `${cleanBase} (${counter}).${safeExt}`;
      fullPath = resolveInsideDir(targetDir, candidate);
      counter += 1;
    }

    return {
      filename: candidate,
      fullPath: fullPath,
      targetDir: targetDir
    };
  }

  /**
   * Verify a record's filePath is a valid file strictly within its parent directory and not a system file.
   */
  resolveExistingRecordFile(record) {
    if (!record || record.isDeleted || !record.filePath) {
      return null;
    }
    const resolved = path.resolve(record.filePath);
    const parentDir = path.dirname(resolved);
    validateCustomDownloadDir(parentDir);
    const safe = resolveInsideDir(parentDir, path.basename(resolved));
    if (!fs.existsSync(safe) || !fs.statSync(safe).isFile()) {
      return null;
    }
    return safe;
  }

  readAllRecords() {
    if (!fs.existsSync(this.jsonlPath)) return [];
    const content = fs.readFileSync(this.jsonlPath, 'utf8');
    const records = [];
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        records.push(JSON.parse(trimmed));
      } catch (_e) {
        // Skip corrupted partial line without crashing history view
      }
    }
    return records;
  }

  writeAllRecords(records) {
    const jsonlData = records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
    fs.writeFileSync(this.jsonlPath, jsonlData, 'utf8');

    const csvLines = [CSV_HEADERS.join(',')];
    for (const r of records) {
      const row = [
        r.recordId,
        formatTaipeiDateTime(r.createdAt),
        r.videoId,
        r.category || '無分類',
        r.originalTitle,
        r.sanitizedFilename,
        r.format,
        r.quality,
        r.licenseCode,
        r.status,
        r.fileSizeBytes || 0,
        r.filePath || '',
        Boolean(r.isDeleted),
        r.deletedAt ? formatTaipeiDateTime(r.deletedAt) : '',
        r.notes || ''
      ].map(sanitizeCsvCell);
      csvLines.push(row.join(','));
    }
    fs.writeFileSync(this.csvPath, '\uFEFF' + csvLines.join('\r\n') + '\r\n', 'utf8');
  }

  addRecord(recordInput) {
    const records = this.readAllRecords();
    const record = {
      recordId: recordInput.recordId || crypto.randomUUID(),
      createdAt: recordInput.createdAt || formatTaipeiDateTime(new Date()),
      videoId: String(recordInput.videoId || ''),
      canonicalUrl: String(recordInput.canonicalUrl || ''),
      category: String(recordInput.category || '無分類'),
      originalTitle: String(recordInput.originalTitle || ''),
      sanitizedFilename: String(recordInput.sanitizedFilename || ''),
      format: String(recordInput.format || 'mp4'),
      quality: String(recordInput.quality || ''),
      licenseCode: String(recordInput.licenseCode || 'unknown'),
      licenseLabel: String(recordInput.licenseLabel || ''),
      status: String(recordInput.status || 'completed'),
      fileSizeBytes: Number(recordInput.fileSizeBytes || 0),
      filePath: String(recordInput.filePath || ''),
      originalDir: recordInput.filePath ? path.dirname(path.resolve(recordInput.filePath)) : this.downloadsDir,
      trashPath: '',
      isDeleted: false,
      deletedAt: '',
      notes: String(recordInput.notes || '')
    };
    records.push(record);
    this.writeAllRecords(records);
    return record;
  }

  listRecords(includeDeleted = false) {
    const records = this.readAllRecords();
    const filtered = includeDeleted ? records : records.filter((r) => !r.isDeleted);
    return filtered
      .slice()
      .reverse()
      .map((r) => ({
        ...r,
        fileExists: Boolean(this.resolveExistingRecordFile(r)),
        createdAt: formatTaipeiDateTime(r.createdAt),
        deletedAt: r.deletedAt ? formatTaipeiDateTime(r.deletedAt) : ''
      }));
  }

  /**
   * Safely browse local drives and subdirectories for the in-app folder picker modal.
   */
  browseDirectories(rawDir) {
    const home = os.homedir();
    const shortcuts = [
      { name: '預設下載區 (APP downloads)', path: this.defaultDownloadsDir },
      { name: 'Windows 下載 (Downloads)', path: path.join(home, 'Downloads') },
      { name: '音樂 (Music)', path: path.join(home, 'Music') },
      { name: '影片 (Videos)', path: path.join(home, 'Videos') },
      { name: '桌面 (Desktop)', path: path.join(home, 'Desktop') }
    ].filter((s) => fs.existsSync(s.path));

    if (process.platform === 'win32') {
      for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        const drive = `${letter}:\\`;
        if (fs.existsSync(drive)) {
          shortcuts.push({ name: `本機磁碟 (${letter}:)`, path: drive });
        }
      }
    }

    const currentDir = rawDir && String(rawDir).trim()
      ? path.resolve(String(rawDir).trim())
      : this.downloadsDir;

    if (!fs.existsSync(currentDir) || !fs.statSync(currentDir).isDirectory()) {
      return {
        currentDir: this.downloadsDir,
        parentDir: path.dirname(this.downloadsDir),
        shortcuts,
        folders: []
      };
    }

    const parsed = path.parse(currentDir);
    const parentDir = currentDir === parsed.root ? '' : path.dirname(currentDir);
    const hiddenOrSystem = new Set([
      '$recycle.bin', 'system volume information', 'windows',
      'program files', 'program files (x86)', 'programdata', 'recovery'
    ]);

    let entries = [];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (_e) {
      entries = [];
    }

    const folders = entries
      .filter((e) => e.isDirectory())
      .filter((e) => !e.name.startsWith('.') && !hiddenOrSystem.has(e.name.toLowerCase()))
      .map((e) => ({ name: e.name, path: path.join(currentDir, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));

    return {
      currentDir,
      parentDir,
      shortcuts,
      folders
    };
  }

  getRecordById(recordId) {
    if (!recordId || typeof recordId !== 'string') return null;
    const records = this.readAllRecords();
    return records.find((r) => r.recordId === recordId) || null;
  }

  softDeleteRecord(recordId) {
    const records = this.readAllRecords();
    const idx = records.findIndex((r) => r.recordId === recordId);
    if (idx === -1) {
      throw new Error('找不到指定紀錄');
    }
    const target = records[idx];
    if (target.isDeleted) {
      return target;
    }

    if (target.filePath && fs.existsSync(target.filePath)) {
      const parentDir = path.dirname(path.resolve(target.filePath));
      const safeSource = resolveInsideDir(parentDir, path.basename(target.filePath));
      if (safeSource === path.resolve(target.filePath)) {
        const trashName = `${target.recordId}__${path.basename(safeSource)}`;
        const trashTarget = resolveInsideDir(this.trashDir, trashName);
        moveFileSafe(safeSource, trashTarget);
        target.originalDir = parentDir;
        target.trashPath = trashTarget;
      }
    }

    target.isDeleted = true;
    target.deletedAt = formatTaipeiDateTime(new Date());
    target.status = 'soft_deleted';
    this.writeAllRecords(records);
    return target;
  }

  restoreRecord(recordId) {
    const records = this.readAllRecords();
    const idx = records.findIndex((r) => r.recordId === recordId);
    if (idx === -1) {
      throw new Error('找不到指定紀錄');
    }
    const target = records[idx];
    if (!target.isDeleted) {
      return target;
    }

    if (target.trashPath && fs.existsSync(target.trashPath)) {
      const safeTrash = resolveInsideDir(this.trashDir, path.basename(target.trashPath));
      const restoreDir = target.originalDir || this.downloadsDir;
      fs.mkdirSync(restoreDir, { recursive: true });
      const baseRestoreName = target.sanitizedFilename || path.basename(safeTrash).replace(`${target.recordId}__`, '');
      let restoreDest = resolveInsideDir(restoreDir, baseRestoreName);
      if (fs.existsSync(restoreDest)) {
        const parsed = path.parse(baseRestoreName);
        const unique = this.resolveUniqueDownloadPath(parsed.name, target.videoId, parsed.ext.replace('.', ''), {
          targetDir: restoreDir,
          customFilename: parsed.name
        });
        restoreDest = unique.fullPath;
        target.sanitizedFilename = unique.filename;
      }
      moveFileSafe(safeTrash, restoreDest);
      target.filePath = restoreDest;
      target.trashPath = '';
    }

    target.isDeleted = false;
    target.deletedAt = '';
    target.status = target.filePath && fs.existsSync(target.filePath) ? 'completed' : 'restored';
    this.writeAllRecords(records);
    return target;
  }
}

module.exports = {
  LocalStorage,
  resolveInsideDir,
  validateCustomDownloadDir,
  CSV_HEADERS
};
