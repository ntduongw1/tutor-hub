import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { PathTraversalError, scanMaterialFiles } from '../lib/scanner.mjs';

async function withTempBase(fn) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tutor-hub-scan-'));
  try {
    await fn(baseDir);
  } finally {
    await fs.rm(baseDir, { recursive: true, force: true });
  }
}

describe('scanner.mjs', () => {
  it('rejects path traversal and absolute paths', async () => {
    await withTempBase(async (baseDir) => {
      await assert.rejects(() => scanMaterialFiles('../outside', { baseDir }), PathTraversalError);
      await assert.rejects(() => scanMaterialFiles('Toán 8/../../etc', { baseDir }), PathTraversalError);
      await assert.rejects(() => scanMaterialFiles('C:\\Windows\\System32', { baseDir }), PathTraversalError);
      await assert.rejects(() => scanMaterialFiles('', { baseDir }), PathTraversalError);
    });
  });

  it('scans Vietnamese Unicode folders and allowed document extensions recursively within maxDepth', async () => {
    await withTempBase(async (baseDir) => {
      const studentDir = path.join(baseDir, 'Toán 9 - Học sinh A');
      const subDir = path.join(studentDir, 'Chuyên đề Hàm số');
      const deepDir = path.join(subDir, 'Cấp 2', 'Cấp 3');

      await fs.mkdir(deepDir, { recursive: true });
      await fs.writeFile(path.join(studentDir, 'Đề cương ôn tập.pdf'), 'pdf');
      await fs.writeFile(path.join(studentDir, 'Ghi chú.txt'), 'ignored');
      await fs.writeFile(path.join(subDir, 'Phiếu bài tập.docx'), 'docx');
      await fs.writeFile(path.join(subDir, 'Bài giảng.pptx'), 'pptx');
      await fs.writeFile(path.join(deepDir, 'Quá sâu.pdf'), 'too-deep');

      const result = await scanMaterialFiles('Toán 9 - Học sinh A', { baseDir, maxDepth: 1 });
      assert.equal(result.exists, true);
      assert.deepEqual(
        result.files.map((f) => f.relativePath),
        ['Chuyên đề Hàm số/Bài giảng.pptx', 'Chuyên đề Hàm số/Phiếu bài tập.docx', 'Đề cương ôn tập.pdf']
      );
    });
  });

  it('scans allowed image extensions (.jpg, .jpeg, .png, .webp) and ignores disallowed formats', async () => {
    await withTempBase(async (baseDir) => {
      const studentDir = path.join(baseDir, 'Toán 9 - Học sinh A');
      await fs.mkdir(studentDir, { recursive: true });
      await fs.writeFile(path.join(studentDir, 'de-cuong.jpg'), 'jpg');
      await fs.writeFile(path.join(studentDir, 'bai-tap.JPEG'), 'jpeg');
      await fs.writeFile(path.join(studentDir, 'hinh-ve.png'), 'png');
      await fs.writeFile(path.join(studentDir, 'anh-chup.webp'), 'webp');
      await fs.writeFile(path.join(studentDir, 'icon.svg'), 'svg');
      await fs.writeFile(path.join(studentDir, 'note.txt'), 'txt');
      await fs.writeFile(path.join(studentDir, 'anim.gif'), 'gif');

      const result = await scanMaterialFiles('Toán 9 - Học sinh A', { baseDir });
      assert.equal(result.exists, true);
      assert.deepEqual(
        result.files.map((f) => f.relativePath),
        ['anh-chup.webp', 'bai-tap.JPEG', 'de-cuong.jpg', 'hinh-ve.png']
      );
    });
  });

  it('classifies files under Bai_Soan as authored and others as original', async () => {
    await withTempBase(async (baseDir) => {
      const studentDir = path.join(baseDir, 'Toán 9 - Học sinh A');
      const authoredDir = path.join(studentDir, 'Bai_Soan', 'docx');
      const sourceImgDir = path.join(studentDir, 'Bai_Soan', 'sources');
      await fs.mkdir(authoredDir, { recursive: true });
      await fs.mkdir(sourceImgDir, { recursive: true });
      await fs.writeFile(path.join(studentDir, 'de-cuong.pdf'), 'pdf');
      await fs.writeFile(path.join(authoredDir, '2026-12-17_buoi_on-tap-HS.docx'), 'docx');
      await fs.writeFile(path.join(sourceImgDir, 'hinh-1.png'), 'png');

      const result = await scanMaterialFiles('Toán 9 - Học sinh A', { baseDir });
      assert.equal(result.exists, true);
      assert.deepEqual(
        result.files.map((f) => [f.relativePath, f.group]),
        [
          ['Bai_Soan/docx/2026-12-17_buoi_on-tap-HS.docx', 'authored'],
          ['Bai_Soan/sources/hinh-1.png', 'authored'],
          ['de-cuong.pdf', 'original'],
        ]
      );
    });
  });

  it('returns exists: false when valid relative materialDir does not exist', async () => {
    await withTempBase(async (baseDir) => {
      const result = await scanMaterialFiles('Chưa có thư mục', { baseDir });
      assert.equal(result.exists, false);
      assert.deepEqual(result.files, []);
    });
  });
});
