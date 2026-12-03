'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sanitizeFilename, sanitizeCsvCell } = require('../shared/validation');

const CSV_HEADERS = [
  'record_id',
  'created_at',
  'video_id',
  'original_title',
  'sanitized_filename',
  'format',
  'quality',
  'license_code',
  'status',
  'file_size_bytes',
  'file_path',
  'is_deleted',
  'deleted_at',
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

class LocalStorage {
  constructor(baseDir) {
    this.baseDir = path.resolve(baseDir);
    this.downloadsDir = path.join(this.baseDir, 'downloads');
    this.trashDir = path.join(this.baseDir, 'trash');
    this.logsDir = path.join(this.baseDir, 'logs');
    this.jsonlPath = path.join(this.logsDir, 'yt22mp3-history.jsonl');
    this.csvPath = path.join(this.logsDir, 'yt22mp3-history.csv');
    this.ensureDirectories();
  }

  ensureDirectories() {
    fs.mkdirSync(this.downloadsDir, { recursive: true });
    fs.mkdirSync(this.trashDir, { recursive: true });
    fs.mkdirSync(this.logsDir, { recursive: true });
    if (!fs.existsSync(this.jsonlPath)) {
      fs.writeFileSync(this.jsonlPath, '', 'utf8');
    }
    if (!fs.existsSync(this.csvPath)) {
      fs.writeFileSync(this.csvPath, '\uFEFF' + CSV_HEADERS.join(',') + '\r\n', 'utf8');
    }
  }

  /**
   * Build a collision-free file path inside downloadsDir preserving original video title.
   */
  resolveUniqueDownloadPath(title, videoId, ext) {
    const cleanBase = sanitizeFilename(title, videoId);
    const safeExt = ext === 'mp3' ? 'mp3' : 'mp4';
    let candidate = `${cleanBase}.${safeExt}`;
    let fullPath = resolveInsideDir(this.downloadsDir, candidate);
    let counter = 2;

    while (fs.existsSync(fullPath)) {
      candidate = `${cleanBase} (${counter}).${safeExt}`;
      fullPath = resolveInsideDir(this.downloadsDir, candidate);
      counter += 1;
    }

    return {
      filename: candidate,
      fullPath: fullPath
    };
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
        r.createdAt,
        r.videoId,
        r.originalTitle,
        r.sanitizedFilename,
        r.format,
        r.quality,
        r.licenseCode,
        r.status,
        r.fileSizeBytes || 0,
        r.filePath || '',
        Boolean(r.isDeleted),
        r.deletedAt || '',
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
      createdAt: recordInput.createdAt || new Date().toISOString(),
      videoId: String(recordInput.videoId || ''),
      canonicalUrl: String(recordInput.canonicalUrl || ''),
      originalTitle: String(recordInput.originalTitle || ''),
      sanitizedFilename: String(recordInput.sanitizedFilename || ''),
      format: String(recordInput.format || 'mp4'),
      quality: String(recordInput.quality || ''),
      licenseCode: String(recordInput.licenseCode || 'unknown'),
      licenseLabel: String(recordInput.licenseLabel || ''),
      status: String(recordInput.status || 'completed'),
      fileSizeBytes: Number(recordInput.fileSizeBytes || 0),
      filePath: String(recordInput.filePath || ''),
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
    return filtered.slice().reverse();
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
      const safeSource = resolveInsideDir(this.downloadsDir, path.basename(target.filePath));
      if (safeSource === path.resolve(target.filePath)) {
        const trashName = `${target.recordId}__${path.basename(safeSource)}`;
        const trashTarget = resolveInsideDir(this.trashDir, trashName);
        fs.renameSync(safeSource, trashTarget);
        target.trashPath = trashTarget;
      }
    }

    target.isDeleted = true;
    target.deletedAt = new Date().toISOString();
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
      const baseRestoreName = target.sanitizedFilename || path.basename(safeTrash).replace(`${target.recordId}__`, '');
      let restoreDest = resolveInsideDir(this.downloadsDir, baseRestoreName);
      if (fs.existsSync(restoreDest)) {
        const parsed = path.parse(baseRestoreName);
        const unique = this.resolveUniqueDownloadPath(parsed.name, target.videoId, parsed.ext.replace('.', ''));
        restoreDest = unique.fullPath;
        target.sanitizedFilename = unique.filename;
      }
      fs.renameSync(safeTrash, restoreDest);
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
  CSV_HEADERS
};
