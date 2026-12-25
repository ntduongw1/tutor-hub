import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createAppServer } from '../server.mjs';

async function withTestServer(fn) {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tutor-hub-http-'));
  const dataDir = path.join(tmpRoot, 'data');
  const baseDir = path.join(tmpRoot, 'materials');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(baseDir, { recursive: true });

  const server = createAppServer({ dataDir, baseDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    await fn({ baseUrl, dataDir, baseDir });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

async function reqJson(baseUrl, pathname, options = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data, res };
}

describe('server.mjs HTTP API', () => {
  it('serves static index.html, handles HEAD, and rejects malformed URLs with 400', async () => {
    await withTestServer(async ({ baseUrl }) => {
      const getRes = await fetch(`${baseUrl}/`);
      assert.equal(getRes.status, 200);
      const html = await getRes.text();
      assert.ok(html.includes('Tutor Hub'));

      const headRes = await fetch(`${baseUrl}/`, { method: 'HEAD' });
      assert.equal(headRes.status, 200);

      const badUrl = await reqJson(baseUrl, '/api/students/%ZZ');
      assert.equal(badUrl.status, 400);

      const health = await reqJson(baseUrl, '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.data.ok, true);
    });
  });

  it('supports full student, session, payment, roadmap/gaps, backup/restore, and 409 lock lifecycle', async () => {
    await withTestServer(async ({ baseUrl, baseDir }) => {
      const matDir = path.join(baseDir, 'Toán 9');
      await fs.mkdir(matDir, { recursive: true });
      await fs.writeFile(path.join(matDir, 'Đề kiểm tra.pdf'), 'pdf');

      // 1. Create student
      const created = await reqJson(baseUrl, '/api/students', {
        method: 'POST',
        body: JSON.stringify({
          meta: { id: 'hs-http-1' },
          profile: { alias: 'An', grade: '9', defaultRate: 300000, materialDir: 'Toán 9' },
        }),
      });
      assert.equal(created.status, 201);
      let updatedAt = created.data.student.meta.updatedAt;

      // 2. Reject invalid profile type in PUT
      const badProfile = await reqJson(baseUrl, '/api/students/hs-http-1', {
        method: 'PUT',
        body: JSON.stringify({ expectedUpdatedAt: updatedAt, profile: 'not-an-object' }),
      });
      assert.equal(badProfile.status, 400);

      // 3. Reject empty rateApplied in session POST
      const badRate = await reqJson(baseUrl, '/api/students/hs-http-1/sessions', {
        method: 'POST',
        body: JSON.stringify({ expectedUpdatedAt: updatedAt, date: '2026-12-08', status: 'taught', rateApplied: '' }),
      });
      assert.equal(badRate.status, 400);

      // 4. Add taught session + cancelled session
      const quickNote = 'Đã ôn phân số – cần luyện thêm phép chia.';
      const ses1 = await reqJson(baseUrl, '/api/students/hs-http-1/sessions', {
        method: 'POST',
        body: JSON.stringify({
          expectedUpdatedAt: updatedAt,
          date: '2026-12-08',
          status: 'taught',
          quickNote,
        }),
      });
      assert.equal(ses1.status, 201);
      assert.equal(ses1.data.session.billable, true);
      assert.equal(ses1.data.session.rateApplied, 300000);
      assert.equal(ses1.data.ledger.balance, 300000);
      const staleUpdatedAt = updatedAt;
      updatedAt = ses1.data.student.meta.updatedAt;

      const readBack = await reqJson(baseUrl, '/api/students/hs-http-1');
      assert.equal(readBack.status, 200);
      assert.equal(readBack.data.student.meta.id, 'hs-http-1');
      const savedSession = readBack.data.student.sessions.find((session) => session.id === ses1.data.session.id);
      assert.ok(savedSession);
      assert.equal(savedSession.quickNote, quickNote);

      // 5. Stale expectedUpdatedAt triggers 409 Conflict
      const conflict = await reqJson(baseUrl, '/api/students/hs-http-1/sessions', {
        method: 'POST',
        body: JSON.stringify({
          expectedUpdatedAt: staleUpdatedAt,
          date: '2026-12-08',
          status: 'taught',
        }),
      });
      assert.equal(conflict.status, 409);

      // 6. Edit session to cancelled -> billable becomes false
      const sesEdit = await reqJson(baseUrl, `/api/students/hs-http-1/sessions/${ses1.data.session.id}`, {
        method: 'PUT',
        body: JSON.stringify({ expectedUpdatedAt: updatedAt, status: 'cancelled' }),
      });
      assert.equal(sesEdit.status, 200);
      assert.equal(sesEdit.data.session.billable, false);
      assert.equal(sesEdit.data.ledger.totalCharged, 0);
      updatedAt = sesEdit.data.student.meta.updatedAt;

      // 7. Edit session back to makeup -> billable becomes true, then add payment
      const sesMakeup = await reqJson(baseUrl, `/api/students/hs-http-1/sessions/${ses1.data.session.id}`, {
        method: 'PUT',
        body: JSON.stringify({ expectedUpdatedAt: updatedAt, status: 'makeup' }),
      });
      assert.equal(sesMakeup.status, 200);
      assert.equal(sesMakeup.data.ledger.balance, 300000);
      updatedAt = sesMakeup.data.student.meta.updatedAt;

      const pay1 = await reqJson(baseUrl, '/api/students/hs-http-1/payments', {
        method: 'POST',
        body: JSON.stringify({ expectedUpdatedAt: updatedAt, date: '2026-12-08', amount: 500000 }),
      });
      assert.equal(pay1.status, 201);
      assert.equal(pay1.data.ledger.balance, -200000);
      assert.equal(pay1.data.ledger.status, 'prepaid');
      updatedAt = pay1.data.student.meta.updatedAt;

      // 8. Delete payment & session
      const delPay = await reqJson(baseUrl, `/api/students/hs-http-1/payments/${pay1.data.payment.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ expectedUpdatedAt: updatedAt }),
      });
      assert.equal(delPay.status, 200);
      assert.equal(delPay.data.ledger.balance, 300000);
      updatedAt = delPay.data.student.meta.updatedAt;

      // 9. Update roadmap & gaps via PUT
      const rmPut = await reqJson(baseUrl, '/api/students/hs-http-1', {
        method: 'PUT',
        body: JSON.stringify({
          expectedUpdatedAt: updatedAt,
          roadmap: [
            {
              id: 'rm_1',
              topic: 'Căn bậc hai',
              targetExamDate: '',
              status: 'Đang học',
              mastery: 'Cần hướng dẫn',
              note: '',
              updatedAt: new Date().toISOString(),
            },
          ],
          gaps: [
            {
              id: 'gap_1',
              title: 'Quên ĐKXĐ',
              detail: '',
              status: 'open',
              createdAt: new Date().toISOString(),
              resolvedAt: null,
            },
          ],
        }),
      });
      assert.equal(rmPut.status, 200);
      assert.equal(rmPut.data.student.roadmap.length, 1);
      assert.equal(rmPut.data.student.gaps.length, 1);
      updatedAt = rmPut.data.student.meta.updatedAt;

      // 10. List & restore backup
      const backupsRes = await reqJson(baseUrl, '/api/students/hs-http-1/backups');
      assert.equal(backupsRes.status, 200);
      assert.ok(backupsRes.data.backups.length >= 2);

      const oldest = backupsRes.data.backups[backupsRes.data.backups.length - 1].filename;
      const restoreRes = await reqJson(baseUrl, '/api/students/hs-http-1/backups/restore', {
        method: 'POST',
        body: JSON.stringify({ filename: oldest, expectedUpdatedAt: updatedAt }),
      });
      assert.equal(restoreRes.status, 200);
      assert.equal(restoreRes.data.student.sessions.length, 0);

      // 11. Scan files endpoint
      const filesRes = await reqJson(baseUrl, '/api/students/hs-http-1/files');
      assert.equal(filesRes.status, 200);
      assert.equal(filesRes.data.exists, true);
      assert.equal(filesRes.data.files.length, 1);
      assert.equal(filesRes.data.files[0].name, 'Đề kiểm tra.pdf');
    });
  });

  it('recovers corrupted student JSON via backups/restore without blocking healthy students', async () => {
    await withTestServer(async ({ baseUrl, dataDir }) => {
      await reqJson(baseUrl, '/api/students', {
        method: 'POST',
        body: JSON.stringify({
          meta: { id: 'hs-healthy' },
          profile: { alias: 'An Lành', grade: '8', defaultRate: 250000 },
        }),
      });
      const badCreate = await reqJson(baseUrl, '/api/students', {
        method: 'POST',
        body: JSON.stringify({
          meta: { id: 'hs-corrupt' },
          profile: { alias: 'Bình', grade: '9', defaultRate: 300000 },
        }),
      });
      const updated = await reqJson(baseUrl, '/api/students/hs-corrupt', {
        method: 'PUT',
        body: JSON.stringify({
          expectedUpdatedAt: badCreate.data.student.meta.updatedAt,
          profile: { notes: 'saved-v1' },
        }),
      });
      assert.equal(updated.status, 200);

      await fs.writeFile(path.join(dataDir, 'students', 'hs-corrupt.json'), '{"meta": broken', 'utf8');

      const listRes = await reqJson(baseUrl, '/api/students');
      assert.equal(listRes.status, 200);
      assert.equal(listRes.data.students.length, 1);
      assert.equal(listRes.data.students[0].id, 'hs-healthy');
      assert.equal(listRes.data.corrupted.length, 1);
      assert.equal(listRes.data.corrupted[0].id, 'hs-corrupt');

      const readBad = await reqJson(baseUrl, '/api/students/hs-corrupt');
      assert.equal(readBad.status, 422);
      assert.equal(readBad.data.corrupted, true);

      const backupsRes = await reqJson(baseUrl, '/api/students/hs-corrupt/backups');
      assert.equal(backupsRes.status, 200);
      assert.equal(backupsRes.data.backups.length, 1);

      const restoreRes = await reqJson(baseUrl, '/api/students/hs-corrupt/backups/restore', {
        method: 'POST',
        body: JSON.stringify({ filename: backupsRes.data.backups[0].filename }),
      });
      assert.equal(restoreRes.status, 200);
      assert.equal(restoreRes.data.student.profile.alias, 'Bình');

      const listAfter = await reqJson(baseUrl, '/api/students');
      assert.equal(listAfter.status, 200);
      assert.equal(listAfter.data.students.length, 2);
      assert.equal(listAfter.data.corrupted.length, 0);
    });
  });

  it('blocks untrusted Origin/Content-Type and rejects invalid calendar dates or non-boolean billable', async () => {
    await withTestServer(async ({ baseUrl }) => {
      const crossOrigin = await reqJson(baseUrl, '/api/students', {
        method: 'POST',
        headers: { Origin: 'https://untrusted.example' },
        body: JSON.stringify({ meta: { id: 'hs-x' }, profile: { alias: 'An', defaultRate: 200000 } }),
      });
      assert.equal(crossOrigin.status, 403);

      const wrongType = await reqJson(baseUrl, '/api/students', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ meta: { id: 'hs-x' }, profile: { alias: 'An', defaultRate: 200000 } }),
      });
      assert.equal(wrongType.status, 415);

      const created = await reqJson(baseUrl, '/api/students', {
        method: 'POST',
        body: JSON.stringify({ meta: { id: 'hs-val' }, profile: { alias: 'An', defaultRate: 200000 } }),
      });
      assert.equal(created.status, 201);
      const updatedAt = created.data.student.meta.updatedAt;

      const badBillable = await reqJson(baseUrl, '/api/students/hs-val/sessions', {
        method: 'POST',
        body: JSON.stringify({ expectedUpdatedAt: updatedAt, date: '2026-12-08', billable: 'false' }),
      });
      assert.equal(badBillable.status, 400);

      const badDate = await reqJson(baseUrl, '/api/students/hs-val/sessions', {
        method: 'POST',
        body: JSON.stringify({ expectedUpdatedAt: updatedAt, date: '2026-99-99', status: 'taught' }),
      });
      assert.equal(badDate.status, 400);

      const badContentType = await reqJson(baseUrl, '/api/students', {
        method: 'POST',
        headers: { 'Content-Type': 'application/jsonfoo' },
        body: JSON.stringify({ meta: { id: 'hs-ct' }, profile: { alias: 'An', defaultRate: 200000 } }),
      });
      assert.equal(badContentType.status, 415);

      for (const nonObjBody of ['null', '[]', '"str"']) {
        const res = await reqJson(baseUrl, '/api/students/hs-val', {
          method: 'PUT',
          body: nonObjBody,
        });
        assert.equal(res.status, 400);
      }

      const putSessions = await reqJson(baseUrl, '/api/students/hs-val', {
        method: 'PUT',
        body: JSON.stringify({ expectedUpdatedAt: updatedAt, sessions: [] }),
      });
      assert.equal(putSessions.status, 400);

      const evilHostStatus = await new Promise((resolve, reject) => {
        const u = new URL(baseUrl);
        const r = http.request(
          { hostname: u.hostname, port: u.port, path: '/api/students', method: 'GET', headers: { Host: 'evil.com' } },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          }
        );
        r.on('error', reject);
        r.end();
      });
      assert.equal(evilHostStatus, 403);

      const parallelPayments = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          reqJson(baseUrl, '/api/students/hs-val/payments', {
            method: 'POST',
            body: JSON.stringify({ date: '2026-12-08', amount: 100000 + i }),
          })
        )
      );
      assert.ok(parallelPayments.every((r) => r.status === 201));

      const afterParallel = await reqJson(baseUrl, '/api/students/hs-val');
      assert.equal(afterParallel.status, 200);
      assert.equal(afterParallel.data.student.payments.length, 8);
    });
  });

  it('rejects null bytes in static paths and invalid expectedUpdatedAt, string, number, or empty date fields', async () => {
    await withTestServer(async ({ baseUrl }) => {
      const nullPath = await fetch(`${baseUrl}/%00`);
      assert.equal(nullPath.status, 400);

      const created = await reqJson(baseUrl, '/api/students', {
        method: 'POST',
        body: JSON.stringify({ meta: { id: 'hs-strict' }, profile: { alias: 'An', defaultRate: 200000 } }),
      });
      assert.equal(created.status, 201);

      for (const badToken of [null, 123]) {
        const putRes = await reqJson(baseUrl, '/api/students/hs-strict', {
          method: 'PUT',
          body: JSON.stringify({ expectedUpdatedAt: badToken, profile: { notes: 'x' } }),
        });
        assert.equal(putRes.status, 400);

        const sesRes = await reqJson(baseUrl, '/api/students/hs-strict/sessions', {
          method: 'POST',
          body: JSON.stringify({ expectedUpdatedAt: badToken, date: '2026-12-09' }),
        });
        assert.equal(sesRes.status, 400);
      }

      const badPayAmount = await reqJson(baseUrl, '/api/students/hs-strict/payments', {
        method: 'POST',
        body: JSON.stringify({ date: '2026-12-09', amount: true }),
      });
      assert.equal(badPayAmount.status, 400);

      const badPayMethod = await reqJson(baseUrl, '/api/students/hs-strict/payments', {
        method: 'POST',
        body: JSON.stringify({ date: '2026-12-09', amount: 100000, method: { a: 1 } }),
      });
      assert.equal(badPayMethod.status, 400);

      const emptyPayDate = await reqJson(baseUrl, '/api/students/hs-strict/payments', {
        method: 'POST',
        body: JSON.stringify({ date: '', amount: 100000 }),
      });
      assert.equal(emptyPayDate.status, 400);

      const badSesNote = await reqJson(baseUrl, '/api/students/hs-strict/sessions', {
        method: 'POST',
        body: JSON.stringify({ date: '2026-12-09', quickNote: { a: 1 } }),
      });
      assert.equal(badSesNote.status, 400);

      const emptySesDate = await reqJson(baseUrl, '/api/students/hs-strict/sessions', {
        method: 'POST',
        body: JSON.stringify({ date: '', status: 'taught' }),
      });
      assert.equal(emptySesDate.status, 400);

      const spaceRate = await reqJson(baseUrl, '/api/students/hs-strict/sessions', {
        method: 'POST',
        body: JSON.stringify({ date: '2026-12-09', rateApplied: ' ' }),
      });
      assert.equal(spaceRate.status, 400);

      for (const badAmount of ['0x10', ' ']) {
        const res = await reqJson(baseUrl, '/api/students/hs-strict/payments', {
          method: 'POST',
          body: JSON.stringify({ date: '2026-12-09', amount: badAmount }),
        });
        assert.equal(res.status, 400);
      }
    });
  });

  it('supports manual tuition adjustments CRUD, optimistic lock, and rejects invalid adjustment inputs', async () => {
    await withTestServer(async ({ baseUrl }) => {
      const created = await reqJson(baseUrl, '/api/students', {
        method: 'POST',
        body: JSON.stringify({ meta: { id: 'hs-adj' }, profile: { alias: 'Bean', defaultRate: 250000 } }),
      });
      assert.equal(created.status, 201);
      let updatedAt = created.data.student.meta.updatedAt;

      const putAdjBlocked = await reqJson(baseUrl, '/api/students/hs-adj', {
        method: 'PUT',
        body: JSON.stringify({ expectedUpdatedAt: updatedAt, adjustments: [] }),
      });
      assert.equal(putAdjBlocked.status, 400);

      for (const badPayload of [
        { date: '2026-12-10', amount: 0, reason: 'Không hợp lệ' },
        { date: '2026-12-10', amount: true, reason: 'Sai kiểu' },
        { date: '2026-12-10', amount: 250000, reason: '   ' },
      ]) {
        const badRes = await reqJson(baseUrl, '/api/students/hs-adj/adjustments', {
          method: 'POST',
          body: JSON.stringify({ expectedUpdatedAt: updatedAt, ...badPayload }),
        });
        assert.equal(badRes.status, 400);
      }

      const adjCreate = await reqJson(baseUrl, '/api/students/hs-adj/adjustments', {
        method: 'POST',
        body: JSON.stringify({
          expectedUpdatedAt: updatedAt,
          date: '2026-12-10',
          amount: 500000,
          reason: 'Nợ 2 buổi cũ',
        }),
      });
      assert.equal(adjCreate.status, 201);
      assert.equal(adjCreate.data.ledger.totalAdjusted, 500000);
      assert.equal(adjCreate.data.ledger.balance, 500000);
      const staleToken = updatedAt;
      updatedAt = adjCreate.data.student.meta.updatedAt;

      const adjConflict = await reqJson(baseUrl, `/api/students/hs-adj/adjustments/${adjCreate.data.adjustment.id}`, {
        method: 'PUT',
        body: JSON.stringify({ expectedUpdatedAt: staleToken, amount: 250000 }),
      });
      assert.equal(adjConflict.status, 409);

      const adjUpdate = await reqJson(baseUrl, `/api/students/hs-adj/adjustments/${adjCreate.data.adjustment.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          expectedUpdatedAt: updatedAt,
          amount: -250000,
          reason: 'Điều chỉnh giảm 1 buổi',
        }),
      });
      assert.equal(adjUpdate.status, 200);
      assert.equal(adjUpdate.data.ledger.totalAdjusted, -250000);
      assert.equal(adjUpdate.data.ledger.balance, -250000);
      assert.equal(adjUpdate.data.ledger.status, 'prepaid');
      updatedAt = adjUpdate.data.student.meta.updatedAt;

      const adjDelete = await reqJson(baseUrl, `/api/students/hs-adj/adjustments/${adjCreate.data.adjustment.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ expectedUpdatedAt: updatedAt }),
      });
      assert.equal(adjDelete.status, 200);
      assert.equal(adjDelete.data.ledger.totalAdjusted, 0);
      assert.equal(adjDelete.data.ledger.balance, 0);
    });
  });
});
