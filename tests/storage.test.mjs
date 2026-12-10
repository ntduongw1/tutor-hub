import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  ValidationError,
  NotFoundError,
  ConflictError,
  CorruptedStudentError,
  validateStudentId,
  validateStudentSchema,
  createStudent,
  readStudent,
  writeStudent,
  listStudents,
  listStudentsWithErrors,
  listBackups,
  restoreBackup,
} from '../lib/storage.mjs';

async function withTempDataDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tutor-hub-storage-'));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function makeSampleStudent(id = 'test-hs') {
  return {
    meta: {
      id,
      schemaVersion: 1,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    profile: {
      alias: 'Học sinh Test',
      grade: '9',
      subject: 'Toán',
      textbook: 'KNTT',
      goal: 'Thi vào 10',
      schedule: 'T3 19:00',
      defaultRate: 300000,
      active: true,
      notes: '',
      materialDir: 'Toán 9',
    },
    roadmap: [],
    gaps: [],
    sessions: [],
    payments: [],
  };
}

describe('storage.mjs', () => {
  it('rejects invalid student IDs and path traversal attempts', () => {
    for (const badId of ['', '../evil', 'a/b', 'a\\b', 'TestHS', '.hidden', 'a..b', 'con', 'nul', 'aux', 'prn', 'com1', 'lpt1']) {
      assert.throws(() => validateStudentId(badId), ValidationError);
    }
    assert.equal(validateStudentId('minh-toan-10'), 'minh-toan-10');
  });

  it('validates student schema strictly', () => {
    const valid = makeSampleStudent();
    assert.deepEqual(validateStudentSchema(valid), valid);

    const missingPayments = { ...valid };
    delete missingPayments.payments;
    assert.throws(() => validateStudentSchema(missingPayments), ValidationError);

    const badRoadmap = {
      ...valid,
      roadmap: [
        {
          id: 'r1',
          topic: 'Hàm số',
          targetExamDate: '',
          status: 'INVALID_STATUS',
          mastery: 'Chưa đánh giá',
          note: '',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    };
    assert.throws(() => validateStudentSchema(badRoadmap), ValidationError);
  });

  it('creates, reads, lists, and atomically writes students', async () => {
    await withTempDataDir(async (dataDir) => {
      const created = await createStudent(makeSampleStudent('hs-1'), { dataDir });
      assert.equal(created.meta.id, 'hs-1');

      const readBack = await readStudent('hs-1', { dataDir });
      assert.equal(readBack.profile.alias, 'Học sinh Test');

      const list = await listStudents({ dataDir });
      assert.equal(list.length, 1);

      await assert.rejects(() => readStudent('missing-hs', { dataDir }), NotFoundError);
    });
  });

  it('enforces optimistic locking (409 Conflict) on stale updatedAt', async () => {
    await withTempDataDir(async (dataDir) => {
      const created = await createStudent(makeSampleStudent('hs-lock'), { dataDir });
      const firstUpdate = await writeStudent(
        'hs-lock',
        { ...created, profile: { ...created.profile, notes: 'v1' } },
        { dataDir, expectedUpdatedAt: created.meta.updatedAt }
      );
      assert.notEqual(firstUpdate.meta.updatedAt, created.meta.updatedAt);

      await assert.rejects(
        () =>
          writeStudent(
            'hs-lock',
            { ...created, profile: { ...created.profile, notes: 'stale' } },
            { dataDir, expectedUpdatedAt: created.meta.updatedAt }
          ),
        (err) => err instanceof ConflictError && err.statusCode === 409
      );
    });
  });

  it('rotates backups and restores previous version safely', async () => {
    await withTempDataDir(async (dataDir) => {
      let current = await createStudent(makeSampleStudent('hs-bak'), { dataDir });

      for (let i = 1; i <= 5; i += 1) {
        current = await writeStudent(
          'hs-bak',
          { ...current, profile: { ...current.profile, notes: `rev-${i}` } },
          { dataDir, expectedUpdatedAt: current.meta.updatedAt, maxBackups: 3 }
        );
      }

      const backups = await listBackups('hs-bak', { dataDir });
      assert.equal(backups.length, 3);

      const oldestKept = backups[backups.length - 1].filename;
      const restored = await restoreBackup('hs-bak', oldestKept, {
        dataDir,
        expectedUpdatedAt: current.meta.updatedAt,
        maxBackups: 3,
      });

      assert.equal(restored.profile.notes, 'rev-2');
      assert.notEqual(restored.meta.updatedAt, current.meta.updatedAt);
    });
  });

  it('isolates corrupted JSON files, preserves corrupted raw copy, and restores from valid backup', async () => {
    await withTempDataDir(async (dataDir) => {
      await createStudent(makeSampleStudent('hs-good'), { dataDir });
      const badInit = await createStudent(makeSampleStudent('hs-bad'), { dataDir });
      await writeStudent(
        'hs-bad',
        { ...badInit, profile: { ...badInit.profile, notes: 'before-corruption' } },
        { dataDir, expectedUpdatedAt: badInit.meta.updatedAt }
      );

      const badPath = path.join(dataDir, 'students', 'hs-bad.json');
      await fs.writeFile(badPath, '{ broken json !!!', 'utf8');

      const listed = await listStudentsWithErrors({ dataDir });
      assert.equal(listed.students.length, 1);
      assert.equal(listed.students[0].meta.id, 'hs-good');
      assert.equal(listed.corrupted.length, 1);
      assert.equal(listed.corrupted[0].id, 'hs-bad');

      await assert.rejects(() => readStudent('hs-bad', { dataDir }), CorruptedStudentError);

      const backups = await listBackups('hs-bad', { dataDir });
      assert.equal(backups.length, 1);

      const restored = await restoreBackup('hs-bad', backups[0].filename, { dataDir });
      assert.equal(restored.meta.id, 'hs-bad');
      assert.equal(restored.profile.alias, 'Học sinh Test');

      const corruptedDir = path.join(dataDir, 'corrupted', 'hs-bad');
      const preserved = await fs.readdir(corruptedDir);
      assert.equal(preserved.length, 1);
      const preservedRaw = await fs.readFile(path.join(corruptedDir, preserved[0]), 'utf8');
      assert.equal(preservedRaw, '{ broken json !!!');

      const afterList = await listStudentsWithErrors({ dataDir });
      assert.equal(afterList.students.length, 2);
      assert.equal(afterList.corrupted.length, 0);
    });
  });

  it('rejects concurrent duplicate createStudent calls and invalid calendar dates', async () => {
    await withTempDataDir(async (dataDir) => {
      const badDate = makeSampleStudent('hs-bad-date');
      badDate.sessions = [{ id: 's1', date: '2026-99-99', status: 'taught', billable: true, rateApplied: 200000 }];
      await assert.rejects(() => createStudent(badDate, { dataDir }), ValidationError);

      const feb30 = makeSampleStudent('hs-feb30');
      feb30.payments = [{ id: 'p1', date: '2026-02-30', amount: 200000 }];
      await assert.rejects(() => createStudent(feb30, { dataDir }), ValidationError);

      const results = await Promise.allSettled([
        createStudent(makeSampleStudent('hs-race'), { dataDir }),
        createStudent(makeSampleStudent('hs-race'), { dataDir }),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof ConflictError);
    });
  });

  it('enforces server-owned meta on create, validates expectedUpdatedAt types, supports async updaters, and locks list reads', async () => {
    await withTempDataDir(async (dataDir) => {
      const input = makeSampleStudent('hs-meta');
      input.meta.schemaVersion = 99;
      input.meta.updatedAt = 'bogus';
      const created = await createStudent(input, { dataDir });
      assert.equal(created.meta.schemaVersion, 1);
      assert.notEqual(created.meta.updatedAt, 'bogus');

      for (const badToken of [null, 123, '']) {
        await assert.rejects(
          () => writeStudent('hs-meta', (s) => s, { dataDir, expectedUpdatedAt: badToken }),
          ValidationError
        );
      }

      const asyncUpdated = await writeStudent(
        'hs-meta',
        async (s) => {
          await Promise.resolve();
          return { ...s, profile: { ...s.profile, notes: 'async-ok' } };
        },
        { dataDir, expectedUpdatedAt: created.meta.updatedAt }
      );
      assert.equal(asyncUpdated.profile.notes, 'async-ok');

      const ops = Array.from({ length: 20 }, (_, i) =>
        i % 2 === 0
          ? writeStudent('hs-meta', (s) => ({ ...s, profile: { ...s.profile, notes: `w-${i}` } }), { dataDir })
          : listStudentsWithErrors({ dataDir })
      );
      const results = await Promise.all(ops);
      const listResults = results.filter((r) => r && Array.isArray(r.students));
      assert.equal(listResults.length, 10);
      assert.ok(listResults.every((r) => r.corrupted.length === 0 && r.students.length === 1));
    });
  });

  it('validates optional adjustments while preserving compatibility for legacy payloads', () => {
    const legacy = makeSampleStudent('hs-legacy');
    assert.deepEqual(validateStudentSchema(legacy), legacy);

    const withAdj = {
      ...legacy,
      adjustments: [{ id: 'adj_1', date: '2026-12-09', amount: 500000, reason: 'Nợ 2 buổi cũ' }],
    };
    assert.deepEqual(validateStudentSchema(withAdj), withAdj);

    assert.throws(
      () =>
        validateStudentSchema({
          ...legacy,
          adjustments: [{ id: 'adj_0', date: '2026-12-09', amount: 0, reason: 'Không hợp lệ' }],
        }),
      ValidationError
    );

    assert.throws(
      () =>
        validateStudentSchema({
          ...legacy,
          adjustments: [{ id: 'adj_blank', date: '2026-12-09', amount: -100000, reason: '   ' }],
        }),
      ValidationError
    );
  });
});
