import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createCommandReceipt, sha256Canonical } from './receipt.mjs';

const WORKER_SCRIPT = fileURLToPath(new URL('./lane-worker.ps1', import.meta.url));
const DEFAULT_MAX_LANES = 4;
const HARD_MAX_LANES = 32;
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_BUFFER_CHARS = 1024 * 1024;

function isWithinRoot(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function escapePsLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function buildCommandCode(commandOrSpec) {
  if (typeof commandOrSpec === 'string') {
    return commandOrSpec;
  }
  if (commandOrSpec && typeof commandOrSpec === 'object') {
    if (typeof commandOrSpec.command === 'string') {
      return commandOrSpec.command;
    }
    if (typeof commandOrSpec.program === 'string' && commandOrSpec.program.length > 0) {
      const args = Array.isArray(commandOrSpec.args) ? commandOrSpec.args : [];
      const escapedArgs = args.map(escapePsLiteral).join(' ');
      return escapedArgs
        ? `& ${escapePsLiteral(commandOrSpec.program)} ${escapedArgs}`
        : `& ${escapePsLiteral(commandOrSpec.program)}`;
    }
  }
  throw new TypeError('Command must be a string or { command } or { program, args }');
}

class ManagedLane {
  constructor(pool, id, maxBufferChars) {
    this.pool = pool;
    this.id = id;
    this.workspaceRoot = pool.workspaceRoot;
    this.maxBufferChars = maxBufferChars;
    this.generation = 1;
    this.state = 'starting';
    this.alive = true;
    this.busy = false;
    this.currentRunId = null;
    this.runCount = 0;
    this.pending = new Map();

    // Cursor-tracked output buffers.
    this.stdoutBaseOffset = 0;
    this.stderrBaseOffset = 0;
    this.stdoutLog = '';
    this.stderrLog = '';
    this.stdoutCursor = 0;
    this.stderrCursor = 0;
    this.workerStderr = '';

    this.child = spawn(
      pool.pwshPath,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', WORKER_SCRIPT, '-WorkspaceRoot', this.workspaceRoot],
      {
        cwd: this.workspaceRoot,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    this.child.stderr.on('data', (chunk) => {
      this.workerStderr = (this.workerStderr + chunk.toString('utf8')).slice(-8192);
    });

    this.rl = createInterface({ input: this.child.stdout });
    this.rl.on('line', (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        this.workerStderr = (this.workerStderr + '\nprotocol: ' + line).slice(-8192);
        return;
      }
      const entry = this.pending.get(msg.id);
      if (entry) {
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      }
    });

    this.exited = new Promise((resolve) => {
      this.child.once('close', (code, signal) => resolve({ code, signal }));
    });

    const onFail = (reason) => {
      this.alive = false;
      this.busy = false;
      if (this.state !== 'closed') {
        this.state = 'failed';
      }
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.resolve({
          ok: false,
          uncertain: true,
          exit_code: null,
          stdout: '',
          stderr: String(reason),
        });
      }
      this.pending.clear();
    };

    this.child.on('error', (err) => onFail(`worker error: ${err.message}`));
    this.child.stdin.on('error', (err) => onFail(`worker stdin error: ${err.message}`));
    this.child.on('exit', (code, signal) => {
      if (this.state !== 'closed') {
        onFail(`worker exited (${code}, ${signal})`);
      }
    });

    this.state = 'idle';
  }

  _appendOutput(stdoutText, stderrText) {
    const outStart = this.stdoutCursor;
    const errStart = this.stderrCursor;

    if (stdoutText && stdoutText.length > 0) {
      const piece = this.stdoutLog.length > 0 ? '\n' + stdoutText : stdoutText;
      this.stdoutLog += piece;
      this.stdoutCursor += piece.length;
      if (this.stdoutLog.length > this.maxBufferChars) {
        const drop = this.stdoutLog.length - this.maxBufferChars;
        this.stdoutLog = this.stdoutLog.slice(drop);
        this.stdoutBaseOffset += drop;
      }
    }

    if (stderrText && stderrText.length > 0) {
      const piece = this.stderrLog.length > 0 ? '\n' + stderrText : stderrText;
      this.stderrLog += piece;
      this.stderrCursor += piece.length;
      if (this.stderrLog.length > this.maxBufferChars) {
        const drop = this.stderrLog.length - this.maxBufferChars;
        this.stderrLog = this.stderrLog.slice(drop);
        this.stderrBaseOffset += drop;
      }
    }

    return {
      stdout_cursor_start: outStart,
      stdout_cursor_end: this.stdoutCursor,
      stderr_cursor_start: errStart,
      stderr_cursor_end: this.stderrCursor,
    };
  }

  readOutput({ stdout_cursor = 0, stderr_cursor = 0 } = {}) {
    const outReq = Math.max(0, Number(stdout_cursor) || 0);
    const errReq = Math.max(0, Number(stderr_cursor) || 0);

    const outTruncated = outReq < this.stdoutBaseOffset;
    const errTruncated = errReq < this.stderrBaseOffset;

    const outSliceStart = Math.max(0, outReq - this.stdoutBaseOffset);
    const errSliceStart = Math.max(0, errReq - this.stderrBaseOffset);

    return {
      lane_id: this.id,
      stdout: this.stdoutLog.slice(outSliceStart),
      stderr: this.stderrLog.slice(errSliceStart),
      stdout_cursor: this.stdoutCursor,
      stderr_cursor: this.stderrCursor,
      truncated: outTruncated || errTruncated,
    };
  }

  sendOp(op, payload = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (!this.alive || this.busy) {
      return Promise.resolve({
        ok: false,
        uncertain: false,
        exit_code: null,
        stdout: '',
        stderr: 'LANE_UNAVAILABLE_OR_BUSY',
      });
    }
    this.busy = true;
    if (op === 'run') {
      this.state = 'running';
    }
    const id = randomUUID();
    return new Promise((resolve) => {
      const finish = (msg) => {
        this.busy = false;
        if (this.alive && this.state === 'running') {
          this.state = 'idle';
        }
        resolve(msg);
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.alive = false;
        this.state = 'failed';
        try {
          this.child.kill();
        } catch {
          // ignore kill error
        }
        finish({
          ok: false,
          uncertain: true,
          exit_code: null,
          stdout: '',
          stderr: `LANE_TIMEOUT after ${timeoutMs}ms`,
        });
      }, timeoutMs);

      this.pending.set(id, { timer, resolve: finish });
      this.child.stdin.write(JSON.stringify({ id, op, ...payload }) + '\n');
    });
  }

  async close() {
    if (this.state === 'closed') {
      return { lane_id: this.id, closed: true, exit_code: 0 };
    }
    this.state = 'closed';
    let closeRes = null;
    if (this.alive && !this.busy) {
      closeRes = await this.sendOp('close', {}, 3000);
      try {
        this.child.stdin.end();
      } catch {
        // ignore
      }
    } else {
      if (this.alive) {
        try {
          this.child.kill();
        } catch {
          // ignore
        }
      }
      closeRes = { ok: false, uncertain: this.busy };
    }

    let timer;
    const settled = await Promise.race([
      this.exited,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), 4000);
      }),
    ]);
    clearTimeout(timer);
    this.alive = false;
    this.rl.close();

    if (!settled) {
      try {
        this.child.kill();
      } catch {
        // ignore
      }
      return { lane_id: this.id, closed: false, uncertain: true, exit_code: null };
    }
    return {
      lane_id: this.id,
      closed: Boolean(closeRes?.ok || settled.code === 0),
      exit_code: settled.code,
    };
  }
}

/**
 * Managed persistent PowerShell / command terminal lane pool with workspace root scope,
 * bounded concurrency, stdout/stderr cursor tracking, and Host CommandReceipt envelopes.
 */
export class TerminalLanePool {
  /**
   * @param {string} workspaceRoot
   * @param {{ maxLanes?: number, defaultTimeoutMs?: number, maxBufferChars?: number, pwshPath?: string, principal?: string, grant_ref?: string }} [options]
   */
  constructor(workspaceRoot, options = {}) {
    if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
      throw new TypeError('workspaceRoot must be a non-empty string');
    }
    const maxLanes = options.maxLanes ?? DEFAULT_MAX_LANES;
    if (!Number.isInteger(maxLanes) || maxLanes < 1 || maxLanes > HARD_MAX_LANES) {
      throw new RangeError(`maxLanes must be an integer between 1 and ${HARD_MAX_LANES}`);
    }
    this.rawWorkspaceRoot = workspaceRoot;
    this.workspaceRoot = null; // resolved asynchronously on first use / init()
    this.maxLanes = maxLanes;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxBufferChars = options.maxBufferChars ?? DEFAULT_MAX_BUFFER_CHARS;
    this.pwshPath = options.pwshPath ?? 'pwsh';
    this.principal = options.principal ?? 'host:exec';
    this.grantRef = options.grant_ref ?? 'grant:workspace-scoped';

    this.lanes = new Map();
    this.queue = [];
    this.laneSeq = 0;
    this.activeCount = 0;
    this.peakConcurrent = 0;
    this.totalRuns = 0;
    this.closed = false;
  }

  async init() {
    if (this.workspaceRoot) return this.workspaceRoot;
    const real = await fs.realpath(this.rawWorkspaceRoot);
    const st = await fs.stat(real);
    if (!st.isDirectory()) {
      throw new Error(`workspaceRoot is not a directory: ${this.rawWorkspaceRoot}`);
    }
    this.workspaceRoot = real;
    return real;
  }

  async warm(count = 1) {
    await this.init();
    if (this.closed) throw new Error('TerminalLanePool is closed');
    if (!Number.isInteger(count) || count < 1 || count > this.maxLanes) {
      throw new RangeError(`warm count must be between 1 and ${this.maxLanes}`);
    }
    const spawned = [];
    while (this.lanes.size < count) {
      const lane = this._createLane();
      spawned.push(lane.sendOp('ping', {}, this.defaultTimeoutMs).then((res) => ({ lane_id: lane.id, ...res })));
    }
    return Promise.all(spawned);
  }

  _createLane() {
    const id = `lane-${++this.laneSeq}`;
    const lane = new ManagedLane(this, id, this.maxBufferChars);
    this.lanes.set(id, lane);
    return lane;
  }

  async _resolveScopedCwd(cwd) {
    const root = await this.init();
    if (cwd == null) return { ok: true, cwd: root };
    if (typeof cwd !== 'string' || !cwd.trim()) {
      return { ok: false, error: 'INVALID_CWD: cwd must be a non-empty string' };
    }
    const resolved = path.isAbsolute(cwd) ? path.resolve(cwd) : path.resolve(root, cwd);
    let real;
    try {
      real = await fs.realpath(resolved);
    } catch (err) {
      return { ok: false, error: `INVALID_CWD: ${err.message}` };
    }
    if (!isWithinRoot(root, real)) {
      return { ok: false, error: `PATH_ESCAPE: cwd '${cwd}' is outside workspace root '${root}'` };
    }
    return { ok: true, cwd: real };
  }

  _pickAvailableLane(targetLaneId = null) {
    // Prune dead lanes that are not currently queued/referenced.
    for (const [id, lane] of this.lanes.entries()) {
      if (!lane.alive && !lane.busy && id !== targetLaneId) {
        this.lanes.delete(id);
      }
    }

    if (targetLaneId) {
      const target = this.lanes.get(targetLaneId);
      if (!target) {
        return { error: `UNKNOWN_LANE: ${targetLaneId}` };
      }
      if (!target.alive) {
        return { error: `LANE_DEAD: ${targetLaneId}` };
      }
      if (!target.busy) return { lane: target };
      return { lane: null };
    }

    for (const lane of this.lanes.values()) {
      if (lane.alive && !lane.busy) {
        return { lane };
      }
    }

    if (this.lanes.size < this.maxLanes) {
      return { lane: this._createLane() };
    }

    return { lane: null };
  }

  _drainQueue() {
    if (this.closed || this.queue.length === 0) return;

    for (let i = 0; i < this.queue.length; i++) {
      const job = this.queue[i];
      const pick = this._pickAvailableLane(job.laneId);
      if (pick.error) {
        this.queue.splice(i, 1);
        i--;
        job.reject(new Error(pick.error));
        continue;
      }
      if (pick.lane) {
        this.queue.splice(i, 1);
        i--;
        this._executeOnLane(pick.lane, job).then(job.resolve, job.reject);
      }
    }
  }

  async _executeOnLane(lane, job) {
    const {
      code,
      cwd,
      timeoutMs,
      requestId,
      principal,
      grantRef,
      runId,
    } = job;

    this.activeCount++;
    if (this.activeCount > this.peakConcurrent) {
      this.peakConcurrent = this.activeCount;
    }
    this.totalRuns++;
    lane.currentRunId = runId;
    lane.runCount++;

    const startedAt = new Date().toISOString();
    const t0 = performance.now();

    try {
      const res = await lane.sendOp('run', { code, cwd }, timeoutMs);
      const durationMs = Number((performance.now() - t0).toFixed(3));
      const finishedAt = new Date().toISOString();
      const stdout = typeof res.stdout === 'string' ? res.stdout : '';
      const stderr = typeof res.stderr === 'string' ? res.stderr : '';
      const cursors = lane._appendOutput(stdout, stderr);

      const uncertain = Boolean(res.uncertain);
      const exitCode = res.exit_code === undefined ? (res.ok ? 0 : 1) : res.exit_code;
      const ok = !uncertain && exitCode === 0 && Boolean(res.ok);

      const evidencePayload = {
        run_id: runId,
        lane_id: lane.id,
        exit_code: exitCode,
        stdout,
        stderr,
      };
      const evidenceSha = sha256Canonical(evidencePayload);

      const status = uncertain ? 'uncertain' : res.denied ? 'denied' : 'executed';
      const reason = uncertain
        ? stderr || 'uncertain execution'
        : exitCode !== 0
          ? `exit_code:${exitCode}`
          : null;

      const receipt = createCommandReceipt({
        request_id: requestId,
        principal,
        grant_ref: grantRef,
        capability: 'exec.lane.run',
        target_fence: {
          workspace_root: this.workspaceRoot,
          lane_id: lane.id,
          generation: lane.generation,
        },
        status,
        reason,
        observed_at: finishedAt,
        evidence_sha256: evidenceSha,
      });

      return {
        run_id: runId,
        lane_id: lane.id,
        pid: res.pid ?? lane.child.pid ?? null,
        ok,
        uncertain,
        exit_code: exitCode,
        stdout,
        stderr,
        ...cursors,
        duration_ms: durationMs,
        worker_ms: res.ms ?? null,
        started_at: startedAt,
        finished_at: finishedAt,
        cwd: res.cwd ?? cwd,
        evidence_sha256: evidenceSha,
        receipt,
      };
    } finally {
      lane.currentRunId = null;
      this.activeCount--;
      this._drainQueue();
    }
  }

  /**
   * Execute a PowerShell command or { program, args } on a managed persistent lane.
   * Bounded by pool maxLanes concurrency; enforces workspaceRoot containment.
   * @param {string | { command?: string, program?: string, args?: string[] }} commandOrSpec
   * @param {{ cwd?: string, timeout_ms?: number, lane_id?: string, request_id?: string, principal?: string, grant_ref?: string }} [opts]
   */
  async run(commandOrSpec, opts = {}) {
    await this.init();
    if (this.closed) {
      throw new Error('TerminalLanePool is closed');
    }

    const requestId = opts.request_id ?? randomUUID();
    const runId = opts.run_id ?? randomUUID();
    const principal = opts.principal ?? this.principal;
    const grantRef = opts.grant_ref ?? this.grantRef;
    const timeoutMs = opts.timeout_ms ?? this.defaultTimeoutMs;
    const laneId = opts.lane_id ?? null;

    const code = buildCommandCode(commandOrSpec);
    const cwdCheck = await this._resolveScopedCwd(opts.cwd);
    if (!cwdCheck.ok) {
      const now = new Date().toISOString();
      const receipt = createCommandReceipt({
        request_id: requestId,
        principal,
        grant_ref: grantRef,
        capability: 'exec.lane.run',
        target_fence: {
          workspace_root: this.workspaceRoot,
          lane_id: laneId ?? 'unassigned',
          generation: 1,
        },
        status: 'denied',
        reason: cwdCheck.error,
        observed_at: now,
      });
      return {
        run_id: runId,
        lane_id: null,
        pid: null,
        ok: false,
        uncertain: false,
        denied: true,
        exit_code: null,
        stdout: '',
        stderr: cwdCheck.error,
        stdout_cursor_start: 0,
        stdout_cursor_end: 0,
        stderr_cursor_start: 0,
        stderr_cursor_end: 0,
        duration_ms: 0,
        worker_ms: null,
        started_at: now,
        finished_at: now,
        cwd: null,
        evidence_sha256: null,
        receipt,
      };
    }

    const job = {
      code,
      cwd: cwdCheck.cwd,
      timeoutMs,
      laneId,
      requestId,
      runId,
      principal,
      grantRef,
    };

    const pick = this._pickAvailableLane(laneId);
    if (pick.error) {
      throw new Error(pick.error);
    }
    if (pick.lane) {
      return this._executeOnLane(pick.lane, job);
    }

    return new Promise((resolve, reject) => {
      this.queue.push({ ...job, resolve, reject });
    });
  }

  /**
   * Read incremental stdout/stderr from a lane starting at the given cursors.
   */
  readOutput(laneId, cursors = {}) {
    const lane = this.lanes.get(laneId);
    if (!lane) {
      throw new Error(`Unknown lane: ${laneId}`);
    }
    return lane.readOutput(cursors);
  }

  status() {
    return {
      workspace_root: this.workspaceRoot ?? this.rawWorkspaceRoot,
      max_lanes: this.maxLanes,
      active_count: this.activeCount,
      peak_concurrent: this.peakConcurrent,
      queued: this.queue.length,
      total_runs: this.totalRuns,
      closed: this.closed,
      lanes: [...this.lanes.values()].map((l) => ({
        lane_id: l.id,
        pid: l.child.pid ?? null,
        state: l.state,
        alive: l.alive,
        busy: l.busy,
        generation: l.generation,
        current_run_id: l.currentRunId,
        run_count: l.runCount,
        stdout_cursor: l.stdoutCursor,
        stderr_cursor: l.stderrCursor,
      })),
    };
  }

  async closeLane(laneId) {
    const lane = this.lanes.get(laneId);
    if (!lane) {
      throw new Error(`Unknown lane: ${laneId}`);
    }
    const res = await lane.close();
    this.lanes.delete(laneId);
    return res;
  }

  async close() {
    this.closed = true;
    while (this.queue.length > 0) {
      const job = this.queue.shift();
      job.reject(new Error('TerminalLanePool closed while job was queued'));
    }
    const results = await Promise.all([...this.lanes.values()].map((l) => l.close()));
    this.lanes.clear();
    return results;
  }
}
