import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_BASE_DIR = path.resolve(__dirname, '..', '..');
export const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.doc',
  '.ppt',
  '.pptx',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
]);
export const DEFAULT_MAX_DEPTH = 4;

export class PathTraversalError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PathTraversalError';
    this.statusCode = 400;
  }
}

function isWithinBase(baseReal, targetReal) {
  const rel = path.relative(baseReal, targetReal);
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

export async function resolveMaterialDir(materialDir, baseDir = DEFAULT_BASE_DIR) {
  if (typeof materialDir !== 'string' || materialDir.trim() === '') {
    throw new PathTraversalError('materialDir must be a non-empty relative path');
  }

  const trimmed = materialDir.trim();
  if (path.isAbsolute(trimmed)) {
    throw new PathTraversalError('Absolute paths are not allowed for materialDir');
  }

  const segments = trimmed.split(/[\\/]+/);
  if (segments.some((seg) => seg === '..')) {
    throw new PathTraversalError('Path traversal ("..") is not allowed in materialDir');
  }

  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, trimmed);
  if (!isWithinBase(resolvedBase, candidate)) {
    throw new PathTraversalError('Resolved materialDir escapes base directory');
  }

  const realBase = await fs.realpath(resolvedBase);
  let exists = true;
  let realTarget = candidate;

  try {
    realTarget = await fs.realpath(candidate);
  } catch (err) {
    if (err.code === 'ENOENT') {
      exists = false;
    } else {
      throw err;
    }
  }

  if (exists && !isWithinBase(realBase, realTarget)) {
    throw new PathTraversalError('Resolved symlink target escapes base directory');
  }

  return { exists, realBase, realTarget, materialDir: trimmed };
}

export async function scanMaterialFiles(materialDir, options = {}) {
  const baseDir = options.baseDir ?? DEFAULT_BASE_DIR;
  const maxDepth = Number.isInteger(options.maxDepth) && options.maxDepth >= 0 ? options.maxDepth : DEFAULT_MAX_DEPTH;

  const { exists, realTarget } = await resolveMaterialDir(materialDir, baseDir);
  if (!exists) {
    return { exists: false, root: materialDir, files: [] };
  }

  const stat = await fs.stat(realTarget);
  if (!stat.isDirectory()) {
    return { exists: false, root: materialDir, files: [] };
  }

  const files = [];

  async function walk(currentDir, depth) {
    if (depth > maxDepth) return;
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) {
          await walk(fullPath, depth + 1);
        }
        continue;
      }
      if (!entry.isFile()) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext)) continue;

      const fileStat = await fs.stat(fullPath);
      const relPath = path.relative(realTarget, fullPath).split(path.sep).join('/');
      const normalizedRelPath = relPath.normalize('NFC');
      const firstSegment = normalizedRelPath.split('/')[0]?.toLowerCase() ?? '';
      files.push({
        name: entry.name.normalize('NFC'),
        relativePath: normalizedRelPath,
        ext,
        size: fileStat.size,
        mtime: fileStat.mtime.toISOString(),
        group: firstSegment === 'bai_soan' ? 'authored' : 'original',
      });
    }
  }

  await walk(realTarget, 0);
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'vi'));

  return { exists: true, root: materialDir, files };
}
