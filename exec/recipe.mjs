import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { batchRead, batchWrite, resolveScopedPath } from './batch-io.mjs';
import { TerminalLanePool } from './lanes.mjs';
import { createCommandReceipt, sha256Canonical } from './receipt.mjs';

export const EXECUTION_RECIPE_SCHEMA = 'asdf.exec.recipe/1';
const VALID_STEP_KINDS = new Set(['powershell', 'batch_read', 'batch_write']);

export class RecipeValidationError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'RecipeValidationError';
    this.code = code;
  }
}

/**
 * Validate an ExecutionRecipe against asdf.exec.recipe/1.
 * @param {object} recipe
 */
export function validateRecipe(recipe) {
  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) {
    throw new RecipeValidationError('INVALID_RECIPE', 'recipe must be an object');
  }
  if (recipe.schema !== EXECUTION_RECIPE_SCHEMA) {
    throw new RecipeValidationError(
      'INVALID_SCHEMA',
      `expected schema '${EXECUTION_RECIPE_SCHEMA}', got '${String(recipe.schema)}'`,
    );
  }
  if (typeof recipe.id !== 'string' || !recipe.id.trim()) {
    throw new RecipeValidationError('INVALID_RECIPE_ID', 'recipe.id must be a non-empty string');
  }
  if (!Number.isInteger(recipe.version) || recipe.version < 1) {
    throw new RecipeValidationError('INVALID_VERSION', 'recipe.version must be an integer >= 1');
  }
  if (typeof recipe.intent !== 'string') {
    throw new RecipeValidationError('INVALID_INTENT', 'recipe.intent must be a string');
  }
  if (typeof recipe.workspace_root !== 'string' || !recipe.workspace_root.trim()) {
    throw new RecipeValidationError(
      'INVALID_WORKSPACE_ROOT',
      'recipe.workspace_root must be a non-empty string',
    );
  }
  if (recipe.dry_run !== undefined && typeof recipe.dry_run !== 'boolean') {
    throw new RecipeValidationError('INVALID_DRY_RUN', 'recipe.dry_run must be a boolean');
  }
  if (!Array.isArray(recipe.steps) || recipe.steps.length === 0) {
    throw new RecipeValidationError('INVALID_STEPS', 'recipe.steps must be a non-empty array');
  }

  const seenIds = new Set();
  for (const step of recipe.steps) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) {
      throw new RecipeValidationError('INVALID_STEP', 'each step must be an object');
    }
    if (typeof step.id !== 'string' || !step.id.trim()) {
      throw new RecipeValidationError('INVALID_STEP_ID', 'step.id must be a non-empty string');
    }
    if (seenIds.has(step.id)) {
      throw new RecipeValidationError('DUPLICATE_STEP_ID', `duplicate step id: ${step.id}`);
    }
    seenIds.add(step.id);

    if (!VALID_STEP_KINDS.has(step.kind)) {
      throw new RecipeValidationError('INVALID_STEP_KIND', `unsupported step kind: ${String(step.kind)}`);
    }
    const deps = step.depends_on ?? [];
    if (!Array.isArray(deps) || deps.some((d) => typeof d !== 'string' || !d.trim())) {
      throw new RecipeValidationError(
        'INVALID_DEPENDS_ON',
        `step '${step.id}' depends_on must be an array of strings`,
      );
    }
    if (!step.payload || typeof step.payload !== 'object' || Array.isArray(step.payload)) {
      throw new RecipeValidationError(
        'INVALID_PAYLOAD',
        `step '${step.id}' payload must be an object`,
      );
    }
  }

  for (const step of recipe.steps) {
    const deps = step.depends_on ?? [];
    for (const dep of deps) {
      if (dep === step.id) {
        throw new RecipeValidationError('CYCLE_DETECTED', `step '${step.id}' depends on itself`);
      }
      if (!seenIds.has(dep)) {
        throw new RecipeValidationError(
          'MISSING_DEPENDENCY',
          `step '${step.id}' depends on unknown step '${dep}'`,
        );
      }
    }
  }
}

/**
 * Compute deterministic topological waves and execution order for a validated recipe.
 * Rejects cycles deterministically.
 * @param {object} recipe
 * @returns {{ waves: Array<Array<object>>, execution_order: string[], waveOf: Map<string, number>, recipe_sha256: string }}
 */
export function planRecipeDag(recipe) {
  validateRecipe(recipe);

  const stepsById = new Map();
  const inDegree = new Map();
  const dependents = new Map();

  for (const step of recipe.steps) {
    const normalized = {
      ...structuredClone(step),
      depends_on: [...new Set(step.depends_on ?? [])],
    };
    stepsById.set(normalized.id, normalized);
    inDegree.set(normalized.id, normalized.depends_on.length);
    dependents.set(normalized.id, []);
  }

  for (const step of stepsById.values()) {
    for (const dep of step.depends_on) {
      dependents.get(dep).push(step.id);
    }
  }

  let ready = [...stepsById.values()]
    .filter((s) => inDegree.get(s.id) === 0)
    .map((s) => s.id)
    .sort();

  const waves = [];
  const execution_order = [];
  const waveOf = new Map();
  let processed = 0;

  while (ready.length > 0) {
    const waveIdx = waves.length;
    const waveSteps = ready.map((id) => stepsById.get(id));
    waves.push(waveSteps);

    const nextReady = [];
    for (const id of ready) {
      waveOf.set(id, waveIdx);
      execution_order.push(id);
      processed++;
      for (const childId of dependents.get(id)) {
        const nextDeg = inDegree.get(childId) - 1;
        inDegree.set(childId, nextDeg);
        if (nextDeg === 0) {
          nextReady.push(childId);
        }
      }
    }
    ready = nextReady.sort();
  }

  if (processed !== stepsById.size) {
    const stuck = [...stepsById.keys()].filter((id) => !waveOf.has(id)).sort();
    throw new RecipeValidationError(
      'CYCLE_DETECTED',
      `dependency cycle involving steps: ${stuck.join(', ')}`,
    );
  }

  const recipe_sha256 = sha256Canonical({
    schema: recipe.schema,
    id: recipe.id,
    version: recipe.version,
    intent: recipe.intent,
    steps: [...stepsById.values()].sort((a, b) => a.id.localeCompare(b.id)),
  });

  return {
    waves,
    execution_order,
    waveOf,
    stepsById,
    dependents,
    recipe_sha256,
  };
}

async function preflightStep(workspaceRoot, step, requestId, principal, grantRef, generation) {
  if (step.kind === 'batch_read') {
    const paths = step.payload.paths;
    if (!Array.isArray(paths)) {
      const reason = 'INVALID_PAYLOAD: batch_read payload.paths must be an array';
      return {
        ok: false,
        status: 'denied',
        receipt: createCommandReceipt({
          request_id: requestId,
          principal,
          grant_ref: grantRef,
          capability: 'exec.batch.read',
          target_fence: { workspace_root: workspaceRoot, step_id: step.id, generation },
          status: 'denied',
          reason,
        }),
        reason,
      };
    }
    for (const p of paths) {
      try {
        await resolveScopedPath(workspaceRoot, p, { forWrite: false, resolvedRoot: workspaceRoot });
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          const reason = err instanceof Error ? err.message : String(err);
          return {
            ok: false,
            status: 'denied',
            receipt: createCommandReceipt({
              request_id: requestId,
              principal,
              grant_ref: grantRef,
              capability: 'exec.batch.read',
              target_fence: { workspace_root: workspaceRoot, step_id: step.id, path: p, generation },
              status: 'denied',
              reason,
            }),
            reason,
          };
        }
      }
    }
  } else if (step.kind === 'batch_write') {
    const items = step.payload.items;
    if (!Array.isArray(items)) {
      const reason = 'INVALID_PAYLOAD: batch_write payload.items must be an array';
      return {
        ok: false,
        status: 'denied',
        receipt: createCommandReceipt({
          request_id: requestId,
          principal,
          grant_ref: grantRef,
          capability: 'exec.batch.write',
          target_fence: { workspace_root: workspaceRoot, step_id: step.id, generation },
          status: 'denied',
          reason,
        }),
        reason,
      };
    }
    for (const item of items) {
      try {
        await resolveScopedPath(workspaceRoot, item?.path, {
          forWrite: true,
          resolvedRoot: workspaceRoot,
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          status: 'denied',
          receipt: createCommandReceipt({
            request_id: requestId,
            principal,
            grant_ref: grantRef,
            capability: 'exec.batch.write',
            target_fence: {
              workspace_root: workspaceRoot,
              step_id: step.id,
              path: String(item?.path ?? ''),
              generation,
            },
            status: 'denied',
            reason,
          }),
          reason,
        };
      }
    }
  } else if (step.kind === 'powershell') {
    const hasCommand =
      typeof step.payload.command === 'string' ||
      (typeof step.payload.program === 'string' && step.payload.program.length > 0);
    if (!hasCommand) {
      const reason = 'INVALID_PAYLOAD: powershell step requires payload.command or payload.program';
      return {
        ok: false,
        status: 'denied',
        receipt: createCommandReceipt({
          request_id: requestId,
          principal,
          grant_ref: grantRef,
          capability: 'exec.lane.run',
          target_fence: { workspace_root: workspaceRoot, step_id: step.id, generation },
          status: 'denied',
          reason,
        }),
        reason,
      };
    }
  }

  const capability =
    step.kind === 'powershell'
      ? 'exec.lane.run'
      : step.kind === 'batch_read'
        ? 'exec.batch.read'
        : 'exec.batch.write';

  return {
    ok: true,
    status: 'dry_run',
    receipt: createCommandReceipt({
      request_id: requestId,
      principal,
      grant_ref: grantRef,
      capability,
      target_fence: { workspace_root: workspaceRoot, step_id: step.id, generation },
      status: 'admitted',
      reason: 'dry_run: zero-effect preflight',
    }),
    reason: null,
  };
}

/**
 * Execute an ExecutionRecipe DAG deterministically with parallel independent steps,
 * dependent join barriers, dry-run zero-effect preflight, and per-step CommandReceipts.
 *
 * @param {object} recipe
 * @param {{ pool?: TerminalLanePool, maxConcurrency?: number, principal?: string, grant_ref?: string, generation?: number, request_id?: string, budget?: { ledger: object, fleet_id: string, agent_id: string, packet_id: string, estimated_cost_usd: number|null, paid?: boolean, actual_cost_usd?: number } }} [options]
 */
export async function runRecipe(recipe, options = {}) {
  const plan = planRecipeDag(recipe);
  const dryRun = options.dry_run !== undefined ? Boolean(options.dry_run) : Boolean(recipe.dry_run);
  const principal = options.principal ?? 'host:exec';
  const grantRef = options.grant_ref ?? 'grant:workspace-scoped';
  const generation = options.generation ?? 1;
  const runRequestId = options.request_id ?? randomUUID();

  const workspaceRoot = await fs.realpath(recipe.workspace_root);
  const runT0 = performance.now();
  const runStartedAt = new Date().toISOString();

  // Dry-run zero-effect preflight: no lane spawn, no PowerShell execution, no file writes.
  if (dryRun) {
    const stepResults = {};
    const receipts = [];
    let allOk = true;

    for (const stepId of plan.execution_order) {
      const step = plan.stepsById.get(stepId);
      const reqId = `${runRequestId}:step:${stepId}`;
      const pre = await preflightStep(
        workspaceRoot,
        step,
        reqId,
        principal,
        grantRef,
        generation,
      );
      if (!pre.ok) allOk = false;
      stepResults[stepId] = {
        id: stepId,
        kind: step.kind,
        depends_on: step.depends_on,
        wave: plan.waveOf.get(stepId),
        status: pre.status,
        ok: pre.ok,
        started_at: runStartedAt,
        finished_at: runStartedAt,
        started_ms: 0,
        finished_ms: 0,
        duration_ms: 0,
        artifact_sha256: null,
        receipt: pre.receipt,
        output: { dry_run: true, would_execute: pre.ok, reason: pre.reason },
      };
      receipts.push(pre.receipt);
    }

    const finishedAt = new Date().toISOString();
    const runSha = sha256Canonical({
      recipe_sha256: plan.recipe_sha256,
      dry_run: true,
      ok: allOk,
    });

    return {
      ok: allOk,
      dry_run: true,
      recipe_id: recipe.id,
      version: recipe.version,
      intent: recipe.intent,
      workspace_root: workspaceRoot,
      recipe_sha256: plan.recipe_sha256,
      run_sha256: runSha,
      waves: plan.waves.map((w) => w.map((s) => s.id)),
      execution_order: plan.execution_order,
      steps: stepResults,
      receipts,
      artifacts: [],
      started_at: runStartedAt,
      finished_at: finishedAt,
      duration_ms: Number((performance.now() - runT0).toFixed(3)),
      receipt: createCommandReceipt({
        request_id: runRequestId,
        principal,
        grant_ref: grantRef,
        capability: 'exec.recipe.run',
        target_fence: { workspace_root: workspaceRoot, recipe_id: recipe.id, generation },
        status: allOk ? 'admitted' : 'denied',
        reason: 'dry_run: zero-effect preflight',
        observed_at: finishedAt,
        evidence_sha256: runSha,
      }),
    };
  }

  // Optional nested budget reserve-before-dispatch enforcement.
  let budgetReservation = null;
  if (options.budget) {
    const b = options.budget;
    budgetReservation = b.ledger.reserve({
      reservation_id: `${runRequestId}:budget`,
      fleet_id: b.fleet_id,
      agent_id: b.agent_id,
      packet_id: b.packet_id,
      estimated_cost_usd: b.estimated_cost_usd,
      paid: b.paid ?? true,
    });
    if (!budgetReservation.allowed) {
      const finishedAt = new Date().toISOString();
      return {
        ok: false,
        dry_run: false,
        blocked: true,
        budget: budgetReservation,
        recipe_id: recipe.id,
        version: recipe.version,
        intent: recipe.intent,
        workspace_root: workspaceRoot,
        recipe_sha256: plan.recipe_sha256,
        run_sha256: null,
        waves: plan.waves.map((w) => w.map((s) => s.id)),
        execution_order: plan.execution_order,
        steps: {},
        receipts: [],
        artifacts: [],
        started_at: runStartedAt,
        finished_at: finishedAt,
        duration_ms: Number((performance.now() - runT0).toFixed(3)),
        receipt: createCommandReceipt({
          request_id: runRequestId,
          principal,
          grant_ref: grantRef,
          capability: 'exec.recipe.run',
          target_fence: { workspace_root: workspaceRoot, recipe_id: recipe.id, generation },
          status: 'blocked',
          reason: budgetReservation.reason,
          observed_at: finishedAt,
        }),
      };
    }
  }

  const hasPowershellSteps = [...plan.stepsById.values()].some((s) => s.kind === 'powershell');
  const maxConcurrency = Math.max(1, options.maxConcurrency ?? options.pool?.maxLanes ?? 4);
  const ownsPool = !options.pool && hasPowershellSteps;
  const pool =
    options.pool ??
    (hasPowershellSteps
      ? new TerminalLanePool(workspaceRoot, {
          maxLanes: maxConcurrency,
          principal,
          grant_ref: grantRef,
        })
      : null);

  const stepResults = {};
  const completed = new Set();
  const inFlight = new Map();

  async function executeSingleStep(step) {
    const reqId = `${runRequestId}:step:${step.id}`;
    const startedAt = new Date().toISOString();
    const t0 = performance.now();
    const startedMs = Number((t0 - runT0).toFixed(3));

    // Check whether all dependencies succeeded.
    const failedDep = step.depends_on.find((depId) => !stepResults[depId]?.ok);
    if (failedDep) {
      const finishedAt = new Date().toISOString();
      const finishedMs = Number((performance.now() - runT0).toFixed(3));
      const reason = `DEPENDENCY_FAILED: upstream step '${failedDep}' did not succeed`;
      const capability =
        step.kind === 'powershell'
          ? 'exec.lane.run'
          : step.kind === 'batch_read'
            ? 'exec.batch.read'
            : 'exec.batch.write';
      return {
        id: step.id,
        kind: step.kind,
        depends_on: step.depends_on,
        wave: plan.waveOf.get(step.id),
        status: 'skipped',
        ok: false,
        started_at: startedAt,
        finished_at: finishedAt,
        started_ms: startedMs,
        finished_ms: finishedMs,
        duration_ms: 0,
        artifact_sha256: null,
        receipt: createCommandReceipt({
          request_id: reqId,
          principal,
          grant_ref: grantRef,
          capability,
          target_fence: { workspace_root: workspaceRoot, step_id: step.id, generation },
          status: 'blocked',
          reason,
          observed_at: finishedAt,
        }),
        output: { skipped: true, reason },
      };
    }

    try {
      if (step.kind === 'powershell') {
        const res = await pool.run(step.payload, {
          cwd: step.payload.cwd,
          timeout_ms: step.payload.timeout_ms,
          lane_id: step.payload.lane_id,
          request_id: reqId,
          principal,
          grant_ref: grantRef,
        });
        const finishedAt = new Date().toISOString();
        const t1 = performance.now();
        const artifactSha = sha256Canonical({
          step_id: step.id,
          exit_code: res.exit_code,
          stdout: res.stdout,
          stderr: res.stderr,
        });
        return {
          id: step.id,
          kind: step.kind,
          depends_on: step.depends_on,
          wave: plan.waveOf.get(step.id),
          status: res.ok ? 'succeeded' : 'failed',
          ok: res.ok,
          started_at: startedAt,
          finished_at: finishedAt,
          started_ms: startedMs,
          finished_ms: Number((t1 - runT0).toFixed(3)),
          duration_ms: Number((t1 - t0).toFixed(3)),
          artifact_sha256: artifactSha,
          receipt: res.receipt,
          output: res,
        };
      }

      if (step.kind === 'batch_read') {
        const results = await batchRead(workspaceRoot, step.payload.paths, {
          request_id: reqId,
          principal,
          grant_ref: grantRef,
          generation,
        });
        const finishedAt = new Date().toISOString();
        const t1 = performance.now();
        const ok = results.every((r) => r.ok);
        const artifactSha = sha256Canonical(
          results.map((r) => ({ path: r.path, ok: r.ok, sha256: r.sha256, bytes: r.bytes })),
        );
        return {
          id: step.id,
          kind: step.kind,
          depends_on: step.depends_on,
          wave: plan.waveOf.get(step.id),
          status: ok ? 'succeeded' : 'failed',
          ok,
          started_at: startedAt,
          finished_at: finishedAt,
          started_ms: startedMs,
          finished_ms: Number((t1 - runT0).toFixed(3)),
          duration_ms: Number((t1 - t0).toFixed(3)),
          artifact_sha256: artifactSha,
          receipt: createCommandReceipt({
            request_id: reqId,
            principal,
            grant_ref: grantRef,
            capability: 'exec.batch.read',
            target_fence: { workspace_root: workspaceRoot, step_id: step.id, generation },
            status: ok ? 'executed' : 'blocked',
            reason: ok ? null : 'ONE_OR_MORE_READS_FAILED',
            observed_at: finishedAt,
            evidence_sha256: artifactSha,
          }),
          output: { results },
        };
      }

      if (step.kind === 'batch_write') {
        const res = await batchWrite(workspaceRoot, step.payload.items, {
          request_id: reqId,
          principal,
          grant_ref: grantRef,
          generation,
        });
        const finishedAt = new Date().toISOString();
        const t1 = performance.now();
        const ok = res.failed === 0;
        const artifactSha = sha256Canonical(
          res.results.map((r) => ({
            path: r.path,
            ok: r.ok,
            before_sha256: r.before_sha256,
            after_sha256: r.after_sha256,
          })),
        );
        return {
          id: step.id,
          kind: step.kind,
          depends_on: step.depends_on,
          wave: plan.waveOf.get(step.id),
          status: ok ? 'succeeded' : 'failed',
          ok,
          started_at: startedAt,
          finished_at: finishedAt,
          started_ms: startedMs,
          finished_ms: Number((t1 - runT0).toFixed(3)),
          duration_ms: Number((t1 - t0).toFixed(3)),
          artifact_sha256: artifactSha,
          receipt: createCommandReceipt({
            request_id: reqId,
            principal,
            grant_ref: grantRef,
            capability: 'exec.batch.write',
            target_fence: { workspace_root: workspaceRoot, step_id: step.id, generation },
            status: ok ? 'executed' : 'blocked',
            reason: ok ? null : `PARTIAL_OR_FAILED_BATCH_WRITE: failed=${res.failed}`,
            observed_at: finishedAt,
            evidence_sha256: artifactSha,
          }),
          output: res,
        };
      }

      throw new Error(`Unsupported step kind: ${step.kind}`);
    } catch (err) {
      const finishedAt = new Date().toISOString();
      const t1 = performance.now();
      const msg = err instanceof Error ? err.message : String(err);
      return {
        id: step.id,
        kind: step.kind,
        depends_on: step.depends_on,
        wave: plan.waveOf.get(step.id),
        status: 'failed',
        ok: false,
        started_at: startedAt,
        finished_at: finishedAt,
        started_ms: startedMs,
        finished_ms: Number((t1 - runT0).toFixed(3)),
        duration_ms: Number((t1 - t0).toFixed(3)),
        artifact_sha256: null,
        receipt: createCommandReceipt({
          request_id: reqId,
          principal,
          grant_ref: grantRef,
          capability: `exec.step.${step.kind}`,
          target_fence: { workspace_root: workspaceRoot, step_id: step.id, generation },
          status: 'blocked',
          reason: msg,
          observed_at: finishedAt,
        }),
        output: { error: msg },
      };
    }
  }

  try {
    const totalSteps = plan.stepsById.size;
    const orderedIds = plan.execution_order;

    while (completed.size < totalSteps) {
      // Find all ready steps not yet completed or in-flight.
      const readyIds = orderedIds.filter(
        (id) =>
          !completed.has(id) &&
          !inFlight.has(id) &&
          plan.stepsById.get(id).depends_on.every((depId) => completed.has(depId)),
      );

      for (const id of readyIds) {
        if (inFlight.size >= maxConcurrency) break;
        const step = plan.stepsById.get(id);
        const promise = executeSingleStep(step).then((res) => {
          stepResults[id] = res;
          completed.add(id);
          inFlight.delete(id);
          return id;
        });
        inFlight.set(id, promise);
      }

      if (inFlight.size === 0) {
        throw new Error('DAG scheduler stalled unexpectedly');
      }
      await Promise.race(inFlight.values());
    }
  } finally {
    if (ownsPool && pool) {
      await pool.close().catch(() => {});
    }
  }

  const allOk = plan.execution_order.every((id) => stepResults[id]?.ok === true);
  const receipts = plan.execution_order.map((id) => stepResults[id].receipt);
  const artifacts = plan.execution_order
    .filter((id) => stepResults[id].artifact_sha256)
    .map((id) => ({
      step_id: id,
      kind: stepResults[id].kind,
      sha256: stepResults[id].artifact_sha256,
    }));

  if (budgetReservation && options.budget) {
    const b = options.budget;
    const actualCost =
      b.actual_cost_usd !== undefined ? b.actual_cost_usd : (b.estimated_cost_usd ?? 0);
    budgetReservation = b.ledger.settle(budgetReservation.reservation_id, actualCost);
  }

  const finishedAt = new Date().toISOString();
  const runSha = sha256Canonical({
    recipe_sha256: plan.recipe_sha256,
    ok: allOk,
    artifacts,
  });

  return {
    ok: allOk,
    dry_run: false,
    recipe_id: recipe.id,
    version: recipe.version,
    intent: recipe.intent,
    workspace_root: workspaceRoot,
    recipe_sha256: plan.recipe_sha256,
    run_sha256: runSha,
    waves: plan.waves.map((w) => w.map((s) => s.id)),
    execution_order: plan.execution_order,
    steps: stepResults,
    receipts,
    artifacts,
    budget: budgetReservation,
    started_at: runStartedAt,
    finished_at: finishedAt,
    duration_ms: Number((performance.now() - runT0).toFixed(3)),
    receipt: createCommandReceipt({
      request_id: runRequestId,
      principal,
      grant_ref: grantRef,
      capability: 'exec.recipe.run',
      target_fence: { workspace_root: workspaceRoot, recipe_id: recipe.id, generation },
      status: allOk ? 'executed' : 'blocked',
      reason: allOk ? null : 'ONE_OR_MORE_STEPS_FAILED',
      observed_at: finishedAt,
      evidence_sha256: runSha,
    }),
  };
}
