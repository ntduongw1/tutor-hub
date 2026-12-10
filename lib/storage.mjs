import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_DATA_DIR = path.resolve(__dirname, '..', 'data');
export const MAX_BACKUPS_PER_STUDENT = 30;
export const STUDENT_ID_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;
const WINDOWS_RESERVED_IDS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

export const ROADMAP_STATUSES = new Set(['Chưa học', 'Đang học', 'Cần ôn lại', 'Ổn']);
export const ROADMAP_MASTERIES = new Set([
  'Chưa đánh giá',
  'Chưa làm được',
  'Cần hướng dẫn',
  'Độc lập cơ bản',
  'Vận dụng',
]);
export const GAP_STATUSES = new Set(['open', 'resolved']);
export const SESSION_STATUSES = new Set(['taught', 'makeup', 'cancelled']);

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
  }
}

export class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotFoundError';
    this.statusCode = 404;
  }
}

export class ConflictError extends Error {
  constructor(message, currentStudent = null) {
    super(message);
    this.name = 'ConflictError';
    this.statusCode = 409;
    this.currentUpdatedAt = currentStudent?.meta?.updatedAt ?? null;
    this.currentStudent = currentStudent;
  }
}

export class CorruptedStudentError extends Error {
  constructor(studentId, detail) {
    super(`Student "${studentId}" data file is corrupted: ${detail}`);
    this.name = 'CorruptedStudentError';
    this.statusCode = 422;
    this.studentId = studentId;
  }
}

export function validateStudentId(id) {
  if (typeof id !== 'string' || !STUDENT_ID_REGEX.test(id) || WINDOWS_RESERVED_IDS.test(id)) {
    throw new ValidationError(
      'Invalid student id: must be 1-64 lowercase alphanumeric or hyphen characters'
    );
  }
  return id;
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function assertNonNegativeNumber(val, fieldName) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
    throw new ValidationError(`${fieldName} must be a finite non-negative number`);
  }
}

function assertPositiveNumber(val, fieldName) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
    throw new ValidationError(`${fieldName} must be a finite positive number`);
  }
}

function assertNonZeroNumber(val, fieldName) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val === 0) {
    throw new ValidationError(`${fieldName} must be a finite non-zero number`);
  }
}

function assertDateString(val, fieldName) {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    throw new ValidationError(`${fieldName} must be in YYYY-MM-DD format`);
  }
  const [y, m, d] = val.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
    throw new ValidationError(`${fieldName} must be a valid calendar date`);
  }
}

function assertString(val, fieldName) {
  if (typeof val !== 'string') {
    throw new ValidationError(`${fieldName} must be a string`);
  }
}

function assertNonEmptyString(val, fieldName) {
  assertString(val, fieldName);
  if (val.trim() === '') {
    throw new ValidationError(`${fieldName} must not be empty`);
  }
}

export function validateStudentSchema(data) {
  if (!isPlainObject(data)) {
    throw new ValidationError('Student payload must be a JSON object');
  }

  for (const section of ['meta', 'profile', 'roadmap', 'gaps', 'sessions', 'payments']) {
    if (!(section in data)) {
      throw new ValidationError(`Missing required top-level section: ${section}`);
    }
  }

  const { meta, profile, roadmap, gaps, sessions, payments } = data;

  if (!isPlainObject(meta)) throw new ValidationError('meta must be an object');
  validateStudentId(meta.id);
  if (typeof meta.schemaVersion !== 'number' || !Number.isInteger(meta.schemaVersion) || meta.schemaVersion < 1) {
    throw new ValidationError('meta.schemaVersion must be a positive integer');
  }
  assertString(meta.createdAt, 'meta.createdAt');
  assertString(meta.updatedAt, 'meta.updatedAt');

  if (!isPlainObject(profile)) throw new ValidationError('profile must be an object');
  assertString(profile.alias, 'profile.alias');
  if (profile.alias.trim() === '') {
    throw new ValidationError('profile.alias must not be empty');
  }
  assertString(profile.grade ?? '', 'profile.grade');
  assertString(profile.subject ?? '', 'profile.subject');
  assertString(profile.textbook ?? '', 'profile.textbook');
  assertString(profile.goal ?? '', 'profile.goal');
  assertString(profile.schedule ?? '', 'profile.schedule');
  assertNonNegativeNumber(profile.defaultRate, 'profile.defaultRate');
  if (typeof (profile.active ?? true) !== 'boolean') {
    throw new ValidationError('profile.active must be a boolean');
  }
  assertString(profile.notes ?? '', 'profile.notes');
  assertString(profile.materialDir ?? '', 'profile.materialDir');

  if (!Array.isArray(roadmap)) throw new ValidationError('roadmap must be an array');
  for (let i = 0; i < roadmap.length; i += 1) {
    const item = roadmap[i];
    if (!isPlainObject(item)) throw new ValidationError(`roadmap[${i}] must be an object`);
    assertNonEmptyString(item.id, `roadmap[${i}].id`);
    assertString(item.topic, `roadmap[${i}].topic`);
    if (item.topic.trim() === '') throw new ValidationError(`roadmap[${i}].topic must not be empty`);
    assertString(item.targetExamDate ?? '', `roadmap[${i}].targetExamDate`);
    if (!ROADMAP_STATUSES.has(item.status)) {
      throw new ValidationError(`roadmap[${i}].status is invalid: ${item.status}`);
    }
    if (!ROADMAP_MASTERIES.has(item.mastery)) {
      throw new ValidationError(`roadmap[${i}].mastery is invalid: ${item.mastery}`);
    }
    assertString(item.note ?? '', `roadmap[${i}].note`);
    assertString(item.updatedAt ?? '', `roadmap[${i}].updatedAt`);
  }

  if (!Array.isArray(gaps)) throw new ValidationError('gaps must be an array');
  for (let i = 0; i < gaps.length; i += 1) {
    const item = gaps[i];
    if (!isPlainObject(item)) throw new ValidationError(`gaps[${i}] must be an object`);
    assertNonEmptyString(item.id, `gaps[${i}].id`);
    assertString(item.title, `gaps[${i}].title`);
    if (item.title.trim() === '') throw new ValidationError(`gaps[${i}].title must not be empty`);
    assertString(item.detail ?? '', `gaps[${i}].detail`);
    if (!GAP_STATUSES.has(item.status)) {
      throw new ValidationError(`gaps[${i}].status is invalid: ${item.status}`);
    }
    assertString(item.createdAt ?? '', `gaps[${i}].createdAt`);
    if (item.resolvedAt !== null && item.resolvedAt !== undefined && typeof item.resolvedAt !== 'string') {
      throw new ValidationError(`gaps[${i}].resolvedAt must be a string or null`);
    }
  }

  if (!Array.isArray(sessions)) throw new ValidationError('sessions must be an array');
  for (let i = 0; i < sessions.length; i += 1) {
    const item = sessions[i];
    if (!isPlainObject(item)) throw new ValidationError(`sessions[${i}] must be an object`);
    assertNonEmptyString(item.id, `sessions[${i}].id`);
    assertDateString(item.date, `sessions[${i}].date`);
    if (!SESSION_STATUSES.has(item.status)) {
      throw new ValidationError(`sessions[${i}].status is invalid: ${item.status}`);
    }
    if (typeof item.billable !== 'boolean') {
      throw new ValidationError(`sessions[${i}].billable must be a boolean`);
    }
    assertNonNegativeNumber(item.rateApplied, `sessions[${i}].rateApplied`);
    assertString(item.quickNote ?? '', `sessions[${i}].quickNote`);
    assertString(item.topic ?? '', `sessions[${i}].topic`);
    assertString(item.homeworkStatus ?? '', `sessions[${i}].homeworkStatus`);
    assertString(item.mistakes ?? '', `sessions[${i}].mistakes`);
    assertString(item.nextPlan ?? '', `sessions[${i}].nextPlan`);
  }

  if (!Array.isArray(payments)) throw new ValidationError('payments must be an array');
  for (let i = 0; i < payments.length; i += 1) {
    const item = payments[i];
    if (!isPlainObject(item)) throw new ValidationError(`payments[${i}] must be an object`);
    assertNonEmptyString(item.id, `payments[${i}].id`);
    assertDateString(item.date, `payments[${i}].date`);
    assertPositiveNumber(item.amount, `payments[${i}].amount`);
    assertString(item.method ?? '', `payments[${i}].method`);
    assertString(item.note ?? '', `payments[${i}].note`);
  }

  if (data.adjustments !== undefined) {
    if (!Array.isArray(data.adjustments)) throw new ValidationError('adjustments must be an array');
    for (let i = 0; i < data.adjustments.length; i += 1) {
      const item = data.adjustments[i];
      if (!isPlainObject(item)) throw new ValidationError(`adjustments[${i}] must be an object`);
      assertNonEmptyString(item.id, `adjustments[${i}].id`);
      assertDateString(item.date, `adjustments[${i}].date`);
      assertNonZeroNumber(item.amount, `adjustments[${i}].amount`);
      assertNonEmptyString(item.reason, `adjustments[${i}].reason`);
    }
  }

  return data;
}

function getPaths(dataDir = DEFAULT_DATA_DIR) {
  const resolved = path.resolve(dataDir);
  return {
    dataDir: resolved,
    studentsDir: path.join(resolved, 'students'),
    backupsDir: path.join(resolved, 'backups'),
    corruptedDir: path.join(resolved, 'corrupted'),
  };
}

function getStudentFilePath(id, dataDir = DEFAULT_DATA_DIR) {
  const validId = validateStudentId(id);
  const { studentsDir } = getPaths(dataDir);
  const target = path.resolve(studentsDir, `${validId}.json`);
  const rel = path.relative(studentsDir, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ValidationError('Student path escapes students directory');
  }
  return target;
}

function getStudentBackupDir(id, dataDir = DEFAULT_DATA_DIR) {
  const validId = validateStudentId(id);
  const { backupsDir } = getPaths(dataDir);
  const target = path.resolve(backupsDir, validId);
  const rel = path.relative(backupsDir, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ValidationError('Backup path escapes backups directory');
  }
  return target;
}

function getStudentCorruptedDir(id, dataDir = DEFAULT_DATA_DIR) {
  const validId = validateStudentId(id);
  const { corruptedDir } = getPaths(dataDir);
  const target = path.resolve(corruptedDir, validId);
  const rel = path.relative(corruptedDir, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ValidationError('Corrupted backup path escapes corrupted directory');
  }
  return target;
}

export async function atomicWriteFile(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmpPath, content, 'utf8');
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    try {
      await fs.unlink(tmpPath);
    } catch {
      // Ignore cleanup errors on failed temp file
    }
    throw err;
  }
}

let backupSeq = 0;
const writeLocks = new Map();

function withFileLock(key, fn) {
  const prev = writeLocks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  writeLocks.set(key, tail);
  tail.finally(() => {
    if (writeLocks.get(key) === tail) {
      writeLocks.delete(key);
    }
  });
  return next;
}

function assertNotStale(expectedUpdatedAt, existingData) {
  if (expectedUpdatedAt === undefined) return;
  if (typeof expectedUpdatedAt !== 'string' || expectedUpdatedAt.trim() === '') {
    throw new ValidationError('expectedUpdatedAt must be a non-empty string');
  }
  if (expectedUpdatedAt !== existingData.meta?.updatedAt) {
    throw new ConflictError(
      `Optimistic lock conflict: expected updatedAt "${expectedUpdatedAt}", found "${existingData.meta?.updatedAt}"`,
      existingData
    );
  }
}

function nextTimestamp(previousIso) {
  const nowMs = Date.now();
  const prevMs = Date.parse(previousIso);
  const nextMs = Number.isFinite(prevMs) && nowMs <= prevMs ? prevMs + 1 : nowMs;
  return new Date(nextMs).toISOString();
}

async function createBackupFromRaw(id, rawContent, dataDir = DEFAULT_DATA_DIR, maxBackups = MAX_BACKUPS_PER_STUDENT) {
  const backupDir = getStudentBackupDir(id, dataDir);
  await fs.mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  backupSeq = (backupSeq + 1) % 10000;
  const seq = String(backupSeq).padStart(4, '0');
  const shortId = crypto.randomUUID().slice(0, 8);
  const filename = `${stamp}_${seq}_${shortId}.json`;
  const backupPath = path.join(backupDir, filename);
  await atomicWriteFile(backupPath, rawContent);

  const entries = await fs.readdir(backupDir, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith('.json'))
    .map((e) => e.name)
    .sort((a, b) => b.localeCompare(a));

  if (files.length > maxBackups) {
    const toDelete = files.slice(maxBackups);
    await Promise.all(toDelete.map((name) => fs.unlink(path.join(backupDir, name))));
  }

  return filename;
}

async function preserveCorruptedRaw(id, rawContent, dataDir = DEFAULT_DATA_DIR) {
  const targetDir = getStudentCorruptedDir(id, dataDir);
  await fs.mkdir(targetDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  backupSeq = (backupSeq + 1) % 10000;
  const seq = String(backupSeq).padStart(4, '0');
  const shortId = crypto.randomUUID().slice(0, 8);
  const filename = `${stamp}_${seq}_${shortId}.corrupted.json`;
  const targetPath = path.join(targetDir, filename);
  await atomicWriteFile(targetPath, rawContent);
  return filename;
}

export async function listStudentsWithErrors(options = {}) {
  const dataDir = options.dataDir ?? DEFAULT_DATA_DIR;
  const { studentsDir } = getPaths(dataDir);

  let entries;
  try {
    entries = await fs.readdir(studentsDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return { students: [], corrupted: [] };
    throw err;
  }

  const jsonFiles = entries
    .filter((e) => e.isFile() && e.name.endsWith('.json'))
    .map((e) => e.name)
    .sort();

  const students = [];
  const corrupted = [];
  for (const filename of jsonFiles) {
    try {
      const filePath = path.join(studentsDir, filename);
      const raw = await withFileLock(filePath, () => fs.readFile(filePath, 'utf8'));
      const parsed = JSON.parse(raw);
      validateStudentSchema(parsed);
      students.push(parsed);
    } catch (err) {
      corrupted.push({
        id: filename.replace(/\.json$/, ''),
        filename,
        error: err.message,
      });
    }
  }

  return { students, corrupted };
}

export async function listStudents(options = {}) {
  const { students } = await listStudentsWithErrors(options);
  return students;
}

export async function readStudent(id, options = {}) {
  const dataDir = options.dataDir ?? DEFAULT_DATA_DIR;
  const filePath = getStudentFilePath(id, dataDir);

  return withFileLock(filePath, async () => {
    let raw;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') {
        throw new NotFoundError(`Student "${id}" not found`);
      }
      throw err;
    }

    try {
      const parsed = JSON.parse(raw);
      validateStudentSchema(parsed);
      return parsed;
    } catch (err) {
      if (err instanceof SyntaxError || err instanceof ValidationError) {
        throw new CorruptedStudentError(id, err.message);
      }
      throw err;
    }
  });
}

export async function createStudent(studentData, options = {}) {
  const dataDir = options.dataDir ?? DEFAULT_DATA_DIR;
  const now = new Date().toISOString();

  const candidate = {
    meta: {
      id: studentData?.meta?.id,
      schemaVersion: 1,
      createdAt: now,
      updatedAt: now,
    },
    profile: {
      alias: studentData?.profile?.alias ?? '',
      grade: studentData?.profile?.grade ?? '',
      subject: studentData?.profile?.subject ?? 'Toán',
      textbook: studentData?.profile?.textbook ?? '',
      goal: studentData?.profile?.goal ?? '',
      schedule: studentData?.profile?.schedule ?? '',
      defaultRate: Number(studentData?.profile?.defaultRate ?? 0),
      active: studentData?.profile?.active ?? true,
      notes: studentData?.profile?.notes ?? '',
      materialDir: studentData?.profile?.materialDir ?? '',
    },
    roadmap: Array.isArray(studentData?.roadmap) ? studentData.roadmap : [],
    gaps: Array.isArray(studentData?.gaps) ? studentData.gaps : [],
    sessions: Array.isArray(studentData?.sessions) ? studentData.sessions : [],
    payments: Array.isArray(studentData?.payments) ? studentData.payments : [],
    adjustments: Array.isArray(studentData?.adjustments) ? studentData.adjustments : [],
  };

  validateStudentSchema(candidate);
  const filePath = getStudentFilePath(candidate.meta.id, dataDir);

  return withFileLock(filePath, async () => {
    try {
      await fs.access(filePath);
      throw new ConflictError(`Student "${candidate.meta.id}" already exists`);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }

    await atomicWriteFile(filePath, `${JSON.stringify(candidate, null, 2)}\n`);
    return candidate;
  });
}

export async function writeStudent(id, nextDataOrUpdater, options = {}) {
  const dataDir = options.dataDir ?? DEFAULT_DATA_DIR;
  const maxBackups = options.maxBackups ?? MAX_BACKUPS_PER_STUDENT;
  const expectedUpdatedAt = options.expectedUpdatedAt;
  const filePath = getStudentFilePath(id, dataDir);

  return withFileLock(filePath, async () => {
    let existingRaw;
    let existingData;
    try {
      existingRaw = await fs.readFile(filePath, 'utf8');
      existingData = JSON.parse(existingRaw);
      validateStudentSchema(existingData);
    } catch (err) {
      if (err.code === 'ENOENT') {
        throw new NotFoundError(`Student "${id}" not found`);
      }
      if (err instanceof SyntaxError || err instanceof ValidationError) {
        throw new CorruptedStudentError(id, err.message);
      }
      throw err;
    }

    assertNotStale(expectedUpdatedAt, existingData);

    const nextData =
      typeof nextDataOrUpdater === 'function' ? await nextDataOrUpdater(existingData) : nextDataOrUpdater;
    const now = nextTimestamp(existingData.meta?.updatedAt);
    const payload = {
      ...nextData,
      meta: {
        ...nextData.meta,
        id: validateStudentId(id),
        schemaVersion: existingData.meta?.schemaVersion ?? 1,
        createdAt: existingData.meta?.createdAt ?? now,
        updatedAt: now,
      },
    };

    validateStudentSchema(payload);
    await createBackupFromRaw(id, existingRaw, dataDir, maxBackups);
    await atomicWriteFile(filePath, `${JSON.stringify(payload, null, 2)}\n`);
    return payload;
  });
}

export async function listBackups(id, options = {}) {
  const dataDir = options.dataDir ?? DEFAULT_DATA_DIR;
  const backupDir = getStudentBackupDir(id, dataDir);

  let entries;
  try {
    entries = await fs.readdir(backupDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }

  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith('.json'))
    .map((e) => e.name)
    .sort((a, b) => b.localeCompare(a));

  const result = [];
  for (const filename of files) {
    const stat = await fs.stat(path.join(backupDir, filename));
    result.push({
      filename,
      size: stat.size,
      createdAt: stat.mtime.toISOString(),
    });
  }
  return result;
}

export async function restoreBackup(id, filename, options = {}) {
  const dataDir = options.dataDir ?? DEFAULT_DATA_DIR;
  const maxBackups = options.maxBackups ?? MAX_BACKUPS_PER_STUDENT;
  const validId = validateStudentId(id);
  const filePath = getStudentFilePath(validId, dataDir);
  const backupDir = getStudentBackupDir(validId, dataDir);

  if (typeof filename !== 'string' || !/^[a-zA-Z0-9._-]+\.json$/.test(filename)) {
    throw new ValidationError('Invalid backup filename');
  }

  const backupPath = path.resolve(backupDir, filename);
  const rel = path.relative(backupDir, backupPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ValidationError('Backup path escapes backup directory');
  }

  return withFileLock(filePath, async () => {
    let backupRaw;
    try {
      backupRaw = await fs.readFile(backupPath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') {
        throw new NotFoundError(`Backup "${filename}" not found`);
      }
      throw err;
    }

    let backupData;
    try {
      backupData = JSON.parse(backupRaw);
      validateStudentSchema(backupData);
    } catch (err) {
      if (err instanceof SyntaxError) {
        throw new ValidationError(`Backup "${filename}" contains invalid JSON: ${err.message}`);
      }
      throw err;
    }

    let existingRaw = null;
    let existingData = null;
    let existingCorrupted = false;

    try {
      existingRaw = await fs.readFile(filePath, 'utf8');
      try {
        existingData = JSON.parse(existingRaw);
        validateStudentSchema(existingData);
      } catch (err) {
        if (err instanceof SyntaxError || err instanceof ValidationError) {
          existingCorrupted = true;
        } else {
          throw err;
        }
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }

    if (existingData && !existingCorrupted) {
      assertNotStale(options.expectedUpdatedAt, existingData);
      await createBackupFromRaw(validId, existingRaw, dataDir, maxBackups);
    } else if (existingRaw !== null && existingCorrupted) {
      await preserveCorruptedRaw(validId, existingRaw, dataDir);
    }

    const now = nextTimestamp(existingData?.meta?.updatedAt);
    const payload = {
      ...backupData,
      meta: {
        ...backupData.meta,
        id: validId,
        schemaVersion: backupData.meta?.schemaVersion ?? 1,
        createdAt: existingData?.meta?.createdAt ?? backupData.meta?.createdAt ?? now,
        updatedAt: now,
      },
    };

    validateStudentSchema(payload);
    await atomicWriteFile(filePath, `${JSON.stringify(payload, null, 2)}\n`);
    return payload;
  });
}
