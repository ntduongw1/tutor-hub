import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_DATA_DIR,
  ValidationError,
  NotFoundError,
  ConflictError,
  CorruptedStudentError,
  validateStudentId,
  listStudentsWithErrors,
  readStudent,
  createStudent,
  writeStudent,
  listBackups,
  restoreBackup,
} from './lib/storage.mjs';
import { calculateLedger } from './lib/tuition.mjs';
import { DEFAULT_BASE_DIR, PathTraversalError, scanMaterialFiles } from './lib/scanner.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function parseOptionalBoolean(val, fallback, fieldName) {
  if (val === undefined) return fallback;
  if (typeof val !== 'boolean') {
    throw new ValidationError(`${fieldName} must be a boolean`);
  }
  return val;
}

function extractHostname(hostHeader) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (raw.startsWith('[')) {
    const endIdx = raw.indexOf(']');
    return endIdx === -1 ? '' : raw.slice(0, endIdx + 1);
  }
  return raw.split(':')[0];
}

function validateWriteRequest(req) {
  const originHeader = req.headers.origin;
  if (originHeader !== undefined) {
    let parsed;
    try {
      parsed = new URL(originHeader);
    } catch {
      return { status: 403, error: 'Cross-origin write request blocked' };
    }
    if (parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
      return { status: 403, error: 'Cross-origin write request blocked' };
    }
  }

  const mediaType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return { status: 415, error: 'Content-Type must be application/json' };
  }

  return null;
}

async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;
  const maxBytes = 2 * 1024 * 1024;

  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      throw new ValidationError('Request body too large');
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError('Invalid JSON request body');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ValidationError('Request body must be a JSON object');
  }
  return parsed;
}

function getTodayDateString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getExpectedUpdatedAt(req, body) {
  if (body && 'expectedUpdatedAt' in body && body.expectedUpdatedAt !== undefined) {
    if (typeof body.expectedUpdatedAt !== 'string' || body.expectedUpdatedAt.trim() === '') {
      throw new ValidationError('expectedUpdatedAt must be a non-empty string');
    }
    return body.expectedUpdatedAt;
  }
  const ifMatch = req.headers['if-match'];
  if (typeof ifMatch === 'string' && ifMatch.trim() !== '') {
    return ifMatch.replace(/^"|"$/g, '').trim();
  }
  return undefined;
}

function summarizeStudent(student) {
  const ledger = calculateLedger(student);
  const openGapsCount = student.gaps.filter((g) => g.status === 'open').length;
  return {
    id: student.meta.id,
    meta: student.meta,
    profile: student.profile,
    ledger,
    openGapsCount,
    roadmapCount: student.roadmap.length,
  };
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ValidationError('Invalid URL encoding');
  }
}

function parseStrictNumber(value, fieldName, fallback) {
  if (value === undefined) {
    if (fallback !== undefined) return fallback;
    throw new ValidationError(`${fieldName} is required`);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ValidationError(`${fieldName} must be a valid number`);
  }
  return value;
}

function parseOptionalString(value, fallback, fieldName) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string') {
    throw new ValidationError(`${fieldName} must be a string`);
  }
  return value;
}

async function serveStatic(res, urlPath, publicDir, method = 'GET') {
  const cleanPath = urlPath === '/' ? '/index.html' : urlPath;
  const decoded = safeDecodeURIComponent(cleanPath);
  if (decoded.includes('\0')) {
    sendJson(res, 400, { error: 'Invalid path' });
    return;
  }
  const target = path.resolve(publicDir, `.${decoded}`);
  const rel = path.relative(publicDir, target);

  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  try {
    const stat = await fs.stat(target);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    const ext = path.extname(target).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = await fs.readFile(target);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(method === 'HEAD' ? undefined : content);
  } catch (err) {
    if (err.code === 'ENOENT') {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    throw err;
  }
}

export function createAppServer(options = {}) {
  const dataDir = options.dataDir ?? DEFAULT_DATA_DIR;
  const baseDir = options.baseDir ?? DEFAULT_BASE_DIR;
  const publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR;

  return http.createServer(async (req, res) => {
    try {
      const hostHeader = req.headers.host;
      if (hostHeader !== undefined && !LOOPBACK_HOSTS.has(extractHostname(hostHeader))) {
        sendJson(res, 403, { error: 'Forbidden host' });
        return;
      }

      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const method = req.method || 'GET';

      if (!pathname.startsWith('/api/')) {
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        await serveStatic(res, pathname, publicDir, method);
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        const guardErr = validateWriteRequest(req);
        if (guardErr) {
          sendJson(res, guardErr.status, { error: guardErr.error });
          return;
        }
      }

      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, timestamp: new Date().toISOString() });
        return;
      }

      if (method === 'GET' && pathname === '/api/students') {
        const { students, corrupted } = await listStudentsWithErrors({ dataDir });
        sendJson(res, 200, { students: students.map(summarizeStudent), corrupted });
        return;
      }

      if (method === 'POST' && pathname === '/api/students') {
        const body = await readJsonBody(req);
        const created = await createStudent(body, { dataDir });
        sendJson(res, 201, { student: created, ledger: calculateLedger(created) });
        return;
      }

      const studentMatch = pathname.match(/^\/api\/students\/([^/]+)$/);
      if (studentMatch) {
        const id = safeDecodeURIComponent(studentMatch[1]);
        if (method === 'GET') {
          const student = await readStudent(id, { dataDir });
          sendJson(res, 200, { student, ledger: calculateLedger(student) });
          return;
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          if (body.sessions !== undefined || body.payments !== undefined || body.adjustments !== undefined) {
            throw new ValidationError('Use /sessions, /payments, and /adjustments endpoints to modify ledger entries');
          }
          if (body.profile !== undefined && (!body.profile || typeof body.profile !== 'object' || Array.isArray(body.profile))) {
            throw new ValidationError('profile must be an object');
          }
          const expectedUpdatedAt = getExpectedUpdatedAt(req, body);
          const saved = await writeStudent(
            id,
            (existing) => ({
              ...existing,
              profile: body.profile !== undefined ? { ...existing.profile, ...body.profile } : existing.profile,
              roadmap: body.roadmap !== undefined ? body.roadmap : existing.roadmap,
              gaps: body.gaps !== undefined ? body.gaps : existing.gaps,
            }),
            { dataDir, expectedUpdatedAt }
          );
          sendJson(res, 200, { student: saved, ledger: calculateLedger(saved) });
          return;
        }
      }

      const sessionsMatch = pathname.match(/^\/api\/students\/([^/]+)\/sessions$/);
      if (sessionsMatch && method === 'POST') {
        const id = safeDecodeURIComponent(sessionsMatch[1]);
        const body = await readJsonBody(req);
        const expectedUpdatedAt = getExpectedUpdatedAt(req, body);

        let newSession;
        const saved = await writeStudent(
          id,
          (existing) => {
            const status = body.status ?? 'taught';
            const billable = parseOptionalBoolean(body.billable, status !== 'cancelled', 'billable');
            const rateApplied = parseStrictNumber(body.rateApplied, 'rateApplied', Number(existing.profile.defaultRate ?? 0));
            const now = new Date().toISOString();

            newSession = {
              id: `ses_${crypto.randomUUID().slice(0, 8)}`,
              date: body.date !== undefined ? body.date : getTodayDateString(),
              status,
              billable,
              rateApplied,
              quickNote: parseOptionalString(body.quickNote, '', 'quickNote'),
              topic: parseOptionalString(body.topic, '', 'topic'),
              homeworkStatus: parseOptionalString(body.homeworkStatus, '', 'homeworkStatus'),
              mistakes: parseOptionalString(body.mistakes, '', 'mistakes'),
              nextPlan: parseOptionalString(body.nextPlan, '', 'nextPlan'),
              createdAt: now,
              updatedAt: now,
            };

            return {
              ...existing,
              sessions: [...existing.sessions, newSession],
            };
          },
          { dataDir, expectedUpdatedAt }
        );
        sendJson(res, 201, { session: newSession, student: saved, ledger: calculateLedger(saved) });
        return;
      }

      const sessionItemMatch = pathname.match(/^\/api\/students\/([^/]+)\/sessions\/([^/]+)$/);
      if (sessionItemMatch && (method === 'PUT' || method === 'DELETE')) {
        const id = safeDecodeURIComponent(sessionItemMatch[1]);
        const sessionId = safeDecodeURIComponent(sessionItemMatch[2]);
        const body = await readJsonBody(req);
        const expectedUpdatedAt = getExpectedUpdatedAt(req, body);

        if (method === 'PUT') {
          let updatedSession;
          const saved = await writeStudent(
            id,
            (existing) => {
              const idx = existing.sessions.findIndex((s) => s.id === sessionId);
              if (idx === -1) {
                throw new NotFoundError(`Session "${sessionId}" not found`);
              }
              const prev = existing.sessions[idx];
              const status = body.status !== undefined ? body.status : prev.status;
              const fallbackBillable = body.status !== undefined ? status !== 'cancelled' : prev.billable;
              const billable = parseOptionalBoolean(body.billable, fallbackBillable, 'billable');
              updatedSession = {
                ...prev,
                date: body.date !== undefined ? body.date : prev.date,
                status,
                billable,
                rateApplied: parseStrictNumber(body.rateApplied, 'rateApplied', prev.rateApplied),
                quickNote: parseOptionalString(body.quickNote, prev.quickNote, 'quickNote'),
                topic: parseOptionalString(body.topic, prev.topic, 'topic'),
                homeworkStatus: parseOptionalString(body.homeworkStatus, prev.homeworkStatus, 'homeworkStatus'),
                mistakes: parseOptionalString(body.mistakes, prev.mistakes, 'mistakes'),
                nextPlan: parseOptionalString(body.nextPlan, prev.nextPlan, 'nextPlan'),
                updatedAt: new Date().toISOString(),
              };

              const sessions = [...existing.sessions];
              sessions[idx] = updatedSession;
              return { ...existing, sessions };
            },
            { dataDir, expectedUpdatedAt }
          );
          sendJson(res, 200, { session: updatedSession, student: saved, ledger: calculateLedger(saved) });
          return;
        }

        const saved = await writeStudent(
          id,
          (existing) => {
            const exists = existing.sessions.some((s) => s.id === sessionId);
            if (!exists) {
              throw new NotFoundError(`Session "${sessionId}" not found`);
            }
            return { ...existing, sessions: existing.sessions.filter((s) => s.id !== sessionId) };
          },
          { dataDir, expectedUpdatedAt }
        );
        sendJson(res, 200, { student: saved, ledger: calculateLedger(saved) });
        return;
      }

      const paymentsMatch = pathname.match(/^\/api\/students\/([^/]+)\/payments$/);
      if (paymentsMatch && method === 'POST') {
        const id = safeDecodeURIComponent(paymentsMatch[1]);
        const body = await readJsonBody(req);
        const expectedUpdatedAt = getExpectedUpdatedAt(req, body);

        let newPayment;
        const saved = await writeStudent(
          id,
          (existing) => {
            newPayment = {
              id: `pay_${crypto.randomUUID().slice(0, 8)}`,
              date: body.date !== undefined ? body.date : getTodayDateString(),
              amount: parseStrictNumber(body.amount, 'amount'),
              method: parseOptionalString(body.method, 'Chuyển khoản', 'method'),
              note: parseOptionalString(body.note, '', 'note'),
              createdAt: new Date().toISOString(),
            };
            return { ...existing, payments: [...existing.payments, newPayment] };
          },
          { dataDir, expectedUpdatedAt }
        );
        sendJson(res, 201, { payment: newPayment, student: saved, ledger: calculateLedger(saved) });
        return;
      }

      const paymentItemMatch = pathname.match(/^\/api\/students\/([^/]+)\/payments\/([^/]+)$/);
      if (paymentItemMatch && method === 'DELETE') {
        const id = safeDecodeURIComponent(paymentItemMatch[1]);
        const paymentId = safeDecodeURIComponent(paymentItemMatch[2]);
        const body = await readJsonBody(req);
        const expectedUpdatedAt = getExpectedUpdatedAt(req, body);
        const saved = await writeStudent(
          id,
          (existing) => {
            const exists = existing.payments.some((p) => p.id === paymentId);
            if (!exists) {
              throw new NotFoundError(`Payment "${paymentId}" not found`);
            }
            return { ...existing, payments: existing.payments.filter((p) => p.id !== paymentId) };
          },
          { dataDir, expectedUpdatedAt }
        );
        sendJson(res, 200, { student: saved, ledger: calculateLedger(saved) });
        return;
      }

      const adjustmentsMatch = pathname.match(/^\/api\/students\/([^/]+)\/adjustments$/);
      if (adjustmentsMatch && method === 'POST') {
        const id = safeDecodeURIComponent(adjustmentsMatch[1]);
        const body = await readJsonBody(req);
        const expectedUpdatedAt = getExpectedUpdatedAt(req, body);

        let newAdjustment;
        const saved = await writeStudent(
          id,
          (existing) => {
            const now = new Date().toISOString();
            newAdjustment = {
              id: `adj_${crypto.randomUUID().slice(0, 8)}`,
              date: body.date !== undefined ? body.date : getTodayDateString(),
              amount: parseStrictNumber(body.amount, 'amount'),
              reason: parseOptionalString(body.reason, '', 'reason').trim(),
              createdAt: now,
              updatedAt: now,
            };
            return { ...existing, adjustments: [...(existing.adjustments ?? []), newAdjustment] };
          },
          { dataDir, expectedUpdatedAt }
        );
        sendJson(res, 201, { adjustment: newAdjustment, student: saved, ledger: calculateLedger(saved) });
        return;
      }

      const adjustmentItemMatch = pathname.match(/^\/api\/students\/([^/]+)\/adjustments\/([^/]+)$/);
      if (adjustmentItemMatch && (method === 'PUT' || method === 'DELETE')) {
        const id = safeDecodeURIComponent(adjustmentItemMatch[1]);
        const adjustmentId = safeDecodeURIComponent(adjustmentItemMatch[2]);
        const body = await readJsonBody(req);
        const expectedUpdatedAt = getExpectedUpdatedAt(req, body);

        if (method === 'PUT') {
          let updatedAdjustment;
          const saved = await writeStudent(
            id,
            (existing) => {
              const currentList = existing.adjustments ?? [];
              const idx = currentList.findIndex((a) => a.id === adjustmentId);
              if (idx === -1) {
                throw new NotFoundError(`Adjustment "${adjustmentId}" not found`);
              }
              const prev = currentList[idx];
              updatedAdjustment = {
                ...prev,
                date: body.date !== undefined ? body.date : prev.date,
                amount: parseStrictNumber(body.amount, 'amount', prev.amount),
                reason: parseOptionalString(body.reason, prev.reason, 'reason').trim(),
                updatedAt: new Date().toISOString(),
              };
              const adjustments = [...currentList];
              adjustments[idx] = updatedAdjustment;
              return { ...existing, adjustments };
            },
            { dataDir, expectedUpdatedAt }
          );
          sendJson(res, 200, { adjustment: updatedAdjustment, student: saved, ledger: calculateLedger(saved) });
          return;
        }

        const saved = await writeStudent(
          id,
          (existing) => {
            const currentList = existing.adjustments ?? [];
            const exists = currentList.some((a) => a.id === adjustmentId);
            if (!exists) {
              throw new NotFoundError(`Adjustment "${adjustmentId}" not found`);
            }
            return { ...existing, adjustments: currentList.filter((a) => a.id !== adjustmentId) };
          },
          { dataDir, expectedUpdatedAt }
        );
        sendJson(res, 200, { student: saved, ledger: calculateLedger(saved) });
        return;
      }

      const backupsMatch = pathname.match(/^\/api\/students\/([^/]+)\/backups$/);
      if (backupsMatch && method === 'GET') {
        const id = validateStudentId(safeDecodeURIComponent(backupsMatch[1]));
        const backups = await listBackups(id, { dataDir });
        sendJson(res, 200, { backups });
        return;
      }

      const restoreMatch = pathname.match(/^\/api\/students\/([^/]+)\/backups\/restore$/);
      if (restoreMatch && method === 'POST') {
        const id = safeDecodeURIComponent(restoreMatch[1]);
        const body = await readJsonBody(req);
        const expectedUpdatedAt = getExpectedUpdatedAt(req, body);
        const restored = await restoreBackup(id, body.filename, { dataDir, expectedUpdatedAt });
        sendJson(res, 200, { student: restored, ledger: calculateLedger(restored) });
        return;
      }

      const filesMatch = pathname.match(/^\/api\/students\/([^/]+)\/files$/);
      if (filesMatch && method === 'GET') {
        const id = safeDecodeURIComponent(filesMatch[1]);
        const student = await readStudent(id, { dataDir });
        if (!student.profile.materialDir) {
          sendJson(res, 200, { exists: false, root: '', files: [] });
          return;
        }
        const result = await scanMaterialFiles(student.profile.materialDir, { baseDir });
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: 'API endpoint not found' });
    } catch (err) {
      if (err instanceof ConflictError) {
        sendJson(res, 409, {
          error: err.message,
          currentUpdatedAt: err.currentUpdatedAt,
          student: err.currentStudent,
          ledger: err.currentStudent ? calculateLedger(err.currentStudent) : null,
        });
        return;
      }
      if (err instanceof CorruptedStudentError) {
        sendJson(res, 422, {
          error: err.message,
          corrupted: true,
          studentId: err.studentId,
        });
        return;
      }
      if (err instanceof ValidationError || err instanceof PathTraversalError) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      if (err instanceof NotFoundError) {
        sendJson(res, 404, { error: err.message });
        return;
      }
      console.error('[server error]', err);
      sendJson(res, 500, { error: 'Internal server error' });
    }
  });
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  const port = Number(process.env.PORT) || 4310;
  const host = '127.0.0.1';
  const dataDir = process.env.DATA_DIR || DEFAULT_DATA_DIR;
  const server = createAppServer({ dataDir });
  server.listen(port, host, () => {
    console.log(`Tutor Hub đang chạy tại http://${host}:${port}`);
  });
}
