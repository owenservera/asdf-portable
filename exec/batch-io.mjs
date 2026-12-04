import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createCommandReceipt, sha256Hex } from './receipt.mjs';

const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024; // 8 MiB
const DEFAULT_CONCURRENCY = 16;
const SHA256_RE = /^[a-f0-9]{64}$/i;

export class PathScopeError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'PathScopeError';
    this.code = code;
  }
}

function isWithinBase(base, candidate, allowEqual = false) {
  const rel = path.relative(base, candidate);
  if (rel === '') return allowEqual;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function resolveRootDir(rootDir) {
  if (typeof rootDir !== 'string' || !rootDir.trim()) {
    throw new PathScopeError('INVALID_ROOT', 'rootDir must be a non-empty string');
  }
  const realRoot = await fs.realpath(rootDir);
  const st = await fs.stat(realRoot);
  if (!st.isDirectory()) {
    throw new PathScopeError('INVALID_ROOT', 'rootDir must be a directory');
  }
  return realRoot;
}

async function findNearestExistingRealpath(targetPath) {
  let probe = targetPath;
  while (true) {
    try {
      return await fs.realpath(probe);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        const parent = path.dirname(probe);
        if (parent === probe) {
          throw new PathScopeError('PATH_OUTSIDE_ROOT', 'no existing ancestor inside root');
        }
        probe = parent;
        continue;
      }
      throw err;
    }
  }
}

/**
 * Strictly resolve a relative path within rootDir, rejecting '..', absolute/drive paths,
 * NUL bytes, and symlink/junction escapes outside rootDir.
 * @param {string} rootDir
 * @param {string} relPath
 * @param {{ forWrite?: boolean, resolvedRoot?: string }} [opts]
 * @returns {Promise<{ root: string, targetPath: string, relPath: string }>}
 */
export async function resolveScopedPath(rootDir, relPath, opts = {}) {
  const { forWrite = false, resolvedRoot = null } = opts;
  const base = resolvedRoot ?? (await resolveRootDir(rootDir));

  if (typeof relPath !== 'string' || !relPath) {
    throw new PathScopeError('INVALID_PATH', 'path must be a non-empty string');
  }
  if (relPath.includes('\0')) {
    throw new PathScopeError('INVALID_PATH', 'path contains NUL byte');
  }
  if (/^[a-zA-Z]:/.test(relPath) || path.isAbsolute(relPath) || relPath.startsWith('/') || relPath.startsWith('\\')) {
    throw new PathScopeError('PATH_ESCAPE', `absolute or drive-qualified path denied: ${relPath}`);
  }

  const segments = relPath.split(/[\\/]/);
  if (segments.some((seg) => seg === '..' || seg === '')) {
    throw new PathScopeError('PATH_ESCAPE', `disallowed path segment in: ${relPath}`);
  }

  const candidate = path.resolve(base, relPath);
  if (!isWithinBase(base, candidate, false)) {
    throw new PathScopeError('PATH_ESCAPE', `path escapes workspace root: ${relPath}`);
  }

  if (forWrite) {
    const parentReal = await findNearestExistingRealpath(path.dirname(candidate));
    if (!isWithinBase(base, parentReal, true)) {
      throw new PathScopeError('SYMLINK_ESCAPE', `parent directory resolves outside root: ${relPath}`);
    }
    try {
      const lst = await fs.lstat(candidate);
      if (lst.isSymbolicLink()) {
        throw new PathScopeError('SYMLINK_TARGET_DENIED', `cannot write through symlink: ${relPath}`);
      }
      if (lst.isDirectory()) {
        throw new PathScopeError('TARGET_IS_DIRECTORY', `target is a directory: ${relPath}`);
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  } else {
    let realTarget;
    try {
      realTarget = await fs.realpath(candidate);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        const parentReal = await findNearestExistingRealpath(path.dirname(candidate));
        if (!isWithinBase(base, parentReal, true)) {
          throw new PathScopeError('SYMLINK_ESCAPE', `parent directory resolves outside root: ${relPath}`);
        }
      }
      throw err;
    }
    if (!isWithinBase(base, realTarget, false)) {
      throw new PathScopeError('SYMLINK_ESCAPE', `target resolves outside root: ${relPath}`);
    }
    const lst = await fs.lstat(candidate);
    if (lst.isSymbolicLink() && !isWithinBase(base, realTarget, false)) {
      throw new PathScopeError('SYMLINK_ESCAPE', `symlink resolves outside root: ${relPath}`);
    }
  }

  return { root: base, targetPath: candidate, relPath };
}

async function runWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length || 1);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

async function readDigestOrNull(targetPath) {
  try {
    const buf = await fs.readFile(targetPath);
    return sha256Hex(buf);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Parallel scoped multi-file read with strict root containment and per-item CommandReceipt.
 * @param {string} rootDir
 * @param {string[]} relPaths
 * @param {{ concurrency?: number, maxFileBytes?: number, principal?: string, grant_ref?: string, generation?: number, request_id?: string }} [options]
 * @returns {Promise<Array<{ path: string, ok: boolean, sha256: string|null, bytes: number, text: string|null, error: string|null, receipt: object }>>}
 */
export async function batchRead(rootDir, relPaths, options = {}) {
  if (!Array.isArray(relPaths)) {
    throw new TypeError('relPaths must be an array');
  }
  const base = await resolveRootDir(rootDir);
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const principal = options.principal ?? 'host:exec';
  const grantRef = options.grant_ref ?? 'grant:workspace-scoped';
  const generation = options.generation ?? 1;
  const batchReqId = options.request_id ?? randomUUID();

  return runWithConcurrency(relPaths, concurrency, async (relPath, idx) => {
    const requestId = `${batchReqId}:read:${idx}`;
    try {
      const { targetPath } = await resolveScopedPath(base, relPath, {
        forWrite: false,
        resolvedRoot: base,
      });
      const buf = await fs.readFile(targetPath);
      if (buf.length > maxFileBytes) {
        const msg = `FILE_TOO_LARGE: ${buf.length} bytes exceeds limit ${maxFileBytes}`;
        return {
          path: relPath,
          ok: false,
          sha256: null,
          bytes: buf.length,
          text: null,
          error: msg,
          receipt: createCommandReceipt({
            request_id: requestId,
            principal,
            grant_ref: grantRef,
            capability: 'exec.batch.read',
            target_fence: { workspace_root: base, path: relPath, generation },
            status: 'blocked',
            reason: msg,
          }),
        };
      }
      const sha256 = sha256Hex(buf);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
      return {
        path: relPath,
        ok: true,
        sha256,
        bytes: buf.length,
        text,
        error: null,
        receipt: createCommandReceipt({
          request_id: requestId,
          principal,
          grant_ref: grantRef,
          capability: 'exec.batch.read',
          target_fence: { workspace_root: base, path: relPath, generation },
          status: 'executed',
          reason: null,
          evidence_sha256: sha256,
        }),
      };
    } catch (err) {
      const isDenied = err instanceof PathScopeError;
      const msg = err instanceof Error ? err.message : String(err);
      return {
        path: typeof relPath === 'string' ? relPath : String(relPath),
        ok: false,
        sha256: null,
        bytes: 0,
        text: null,
        error: msg,
        receipt: createCommandReceipt({
          request_id: requestId,
          principal,
          grant_ref: grantRef,
          capability: 'exec.batch.read',
          target_fence: { workspace_root: base, path: String(relPath), generation },
          status: isDenied ? 'denied' : 'blocked',
          reason: msg,
        }),
      };
    }
  });
}

/**
 * Per-item CAS batch write with explicit partial-success reporting.
 * Never claims false multi-file atomicity (`atomic: false`).
 * @param {string} rootDir
 * @param {Array<{ path: string, text?: string, content?: string, expected_sha256: string|null }>} items
 * @param {{ concurrency?: number, maxFileBytes?: number, principal?: string, grant_ref?: string, generation?: number, request_id?: string }} [options]
 * @returns {Promise<{ atomic: false, results: Array<object>, succeeded: number, failed: number }>}
 */
export async function batchWrite(rootDir, items, options = {}) {
  if (!Array.isArray(items)) {
    throw new TypeError('items must be an array');
  }
  const base = await resolveRootDir(rootDir);
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const principal = options.principal ?? 'host:exec';
  const grantRef = options.grant_ref ?? 'grant:workspace-scoped';
  const generation = options.generation ?? 1;
  const batchReqId = options.request_id ?? randomUUID();

  // Pre-validate containment and deduplicate target paths deterministically before parallel write.
  const seenTargets = new Set();
  const prepared = await Promise.all(
    items.map(async (item, idx) => {
      const requestId = `${batchReqId}:write:${idx}`;
      const relPath = item?.path;
      const text = item?.text !== undefined ? item.text : item?.content;
      const rawExpected = item?.expected_sha256;

      if (typeof text !== 'string') {
        return {
          idx,
          requestId,
          relPath: String(relPath ?? ''),
          preError: { status: 'denied', message: 'INVALID_PAYLOAD: text must be a string' },
        };
      }

      let expectedSha = null;
      if (rawExpected === null) {
        expectedSha = null;
      } else if (typeof rawExpected === 'string' && SHA256_RE.test(rawExpected)) {
        expectedSha = rawExpected.toLowerCase();
      } else {
        return {
          idx,
          requestId,
          relPath: String(relPath ?? ''),
          preError: {
            status: 'denied',
            message: 'INVALID_EXPECTED_SHA256: expected_sha256 must be null or 64-char hex sha256',
          },
        };
      }

      try {
        const { targetPath } = await resolveScopedPath(base, relPath, {
          forWrite: true,
          resolvedRoot: base,
        });
        const normKey = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
        if (seenTargets.has(normKey)) {
          return {
            idx,
            requestId,
            relPath,
            preError: { status: 'denied', message: `DUPLICATE_TARGET: ${relPath}` },
          };
        }
        seenTargets.add(normKey);

        const buf = Buffer.from(text, 'utf8');
        if (buf.length > maxFileBytes) {
          return {
            idx,
            requestId,
            relPath,
            preError: {
              status: 'blocked',
              message: `FILE_TOO_LARGE: ${buf.length} bytes exceeds limit ${maxFileBytes}`,
            },
          };
        }

        return { idx, requestId, relPath, targetPath, buf, expectedSha, preError: null };
      } catch (err) {
        const isDenied = err instanceof PathScopeError;
        return {
          idx,
          requestId,
          relPath: typeof relPath === 'string' ? relPath : String(relPath ?? ''),
          preError: {
            status: isDenied ? 'denied' : 'blocked',
            message: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }),
  );

  const results = await runWithConcurrency(prepared, concurrency, async (entry) => {
    if (entry.preError) {
      return {
        path: entry.relPath,
        ok: false,
        status: entry.preError.status,
        expected_sha256: null,
        before_sha256: null,
        after_sha256: null,
        bytes: 0,
        error: entry.preError.message,
        receipt: createCommandReceipt({
          request_id: entry.requestId,
          principal,
          grant_ref: grantRef,
          capability: 'exec.batch.write',
          target_fence: { workspace_root: base, path: entry.relPath, generation },
          status: entry.preError.status,
          reason: entry.preError.message,
        }),
      };
    }

    const { requestId, relPath, targetPath, buf, expectedSha } = entry;
    let tmpPath = null;
    try {
      const beforeSha = await readDigestOrNull(targetPath);
      if (beforeSha !== expectedSha) {
        const msg = `CAS_CONFLICT: expected ${expectedSha ?? 'null'} but found ${beforeSha ?? 'null'}`;
        return {
          path: relPath,
          ok: false,
          status: 'cas_conflict',
          expected_sha256: expectedSha,
          before_sha256: beforeSha,
          after_sha256: beforeSha,
          bytes: 0,
          error: msg,
          receipt: createCommandReceipt({
            request_id: requestId,
            principal,
            grant_ref: grantRef,
            capability: 'exec.batch.write',
            target_fence: { workspace_root: base, path: relPath, generation },
            status: 'blocked',
            reason: msg,
            evidence_sha256: beforeSha,
          }),
        };
      }

      const dir = path.dirname(targetPath);
      await fs.mkdir(dir, { recursive: true });
      // Re-verify parent realpath after mkdir to guard against race-induced symlink substitution.
      const realParent = await fs.realpath(dir);
      if (!isWithinBase(base, realParent, true)) {
        throw new PathScopeError('SYMLINK_ESCAPE', `directory resolved outside root: ${relPath}`);
      }

      tmpPath = path.join(dir, `.asdf-cas-${randomUUID()}.tmp`);
      await fs.writeFile(tmpPath, buf, { flag: 'wx' });

      // Second CAS check immediately prior to atomic rename.
      const recheckSha = await readDigestOrNull(targetPath);
      if (recheckSha !== expectedSha) {
        const msg = `CAS_CONFLICT: concurrent modification on ${relPath}`;
        return {
          path: relPath,
          ok: false,
          status: 'cas_conflict',
          expected_sha256: expectedSha,
          before_sha256: recheckSha,
          after_sha256: recheckSha,
          bytes: 0,
          error: msg,
          receipt: createCommandReceipt({
            request_id: requestId,
            principal,
            grant_ref: grantRef,
            capability: 'exec.batch.write',
            target_fence: { workspace_root: base, path: relPath, generation },
            status: 'blocked',
            reason: msg,
            evidence_sha256: recheckSha,
          }),
        };
      }

      await fs.rename(tmpPath, targetPath);
      tmpPath = null;

      const afterSha = await readDigestOrNull(targetPath);
      const expectedAfter = sha256Hex(buf);
      if (afterSha !== expectedAfter) {
        const msg = `POST_WRITE_DIGEST_MISMATCH: expected ${expectedAfter}, observed ${afterSha}`;
        return {
          path: relPath,
          ok: false,
          status: 'uncertain',
          expected_sha256: expectedSha,
          before_sha256: beforeSha,
          after_sha256: afterSha,
          bytes: buf.length,
          error: msg,
          receipt: createCommandReceipt({
            request_id: requestId,
            principal,
            grant_ref: grantRef,
            capability: 'exec.batch.write',
            target_fence: { workspace_root: base, path: relPath, generation },
            status: 'uncertain',
            reason: msg,
            evidence_sha256: afterSha,
          }),
        };
      }

      return {
        path: relPath,
        ok: true,
        status: 'written',
        expected_sha256: expectedSha,
        before_sha256: beforeSha,
        after_sha256: afterSha,
        bytes: buf.length,
        error: null,
        receipt: createCommandReceipt({
          request_id: requestId,
          principal,
          grant_ref: grantRef,
          capability: 'exec.batch.write',
          target_fence: { workspace_root: base, path: relPath, generation },
          status: 'executed',
          reason: null,
          evidence_sha256: afterSha,
        }),
      };
    } catch (err) {
      const isDenied = err instanceof PathScopeError;
      const msg = err instanceof Error ? err.message : String(err);
      return {
        path: relPath,
        ok: false,
        status: isDenied ? 'denied' : 'failed',
        expected_sha256: expectedSha,
        before_sha256: null,
        after_sha256: null,
        bytes: 0,
        error: msg,
        receipt: createCommandReceipt({
          request_id: requestId,
          principal,
          grant_ref: grantRef,
          capability: 'exec.batch.write',
          target_fence: { workspace_root: base, path: relPath, generation },
          status: isDenied ? 'denied' : 'blocked',
          reason: msg,
        }),
      };
    } finally {
      if (tmpPath) {
        await fs.rm(tmpPath, { force: true }).catch(() => {});
      }
    }
  });

  const succeeded = results.filter((r) => r.ok).length;
  const failed = results.length - succeeded;

  return {
    atomic: false,
    results,
    succeeded,
    failed,
  };
}
