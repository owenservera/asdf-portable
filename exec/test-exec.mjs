import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  COMMAND_RECEIPT_SCHEMA,
  EXECUTION_RECIPE_SCHEMA,
  BudgetLedger,
  RecipeValidationError,
  TerminalLanePool,
  batchRead,
  batchWrite,
  planRecipeDag,
  runRecipe,
  sha256Hex,
} from './index.mjs';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'asdf-exec-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('batchRead: parallel multi-file read + strict root containment (rejects .. and out-of-root escapes)', async () => {
  await withTempDir(async (tmp) => {
    const root = path.join(tmp, 'workspace');
    const outside = path.join(tmp, 'outside.txt');
    await fs.mkdir(path.join(root, 'sub'), { recursive: true });
    await fs.writeFile(path.join(root, 'a.txt'), 'alpha', 'utf8');
    await fs.writeFile(path.join(root, 'sub', 'b.txt'), 'beta', 'utf8');
    await fs.writeFile(outside, 'SECRET_OUTSIDE', 'utf8');

    const results = await batchRead(root, [
      'a.txt',
      'sub/b.txt',
      '../outside.txt',
      'sub/../../outside.txt',
      outside,
      'missing.txt',
    ]);

    assert.equal(results.length, 6);

    const [rA, rB, rEsc1, rEsc2, rAbs, rMissing] = results;
    assert.equal(rA.ok, true);
    assert.equal(rA.text, 'alpha');
    assert.equal(rA.bytes, 5);
    assert.equal(rA.sha256, sha256Hex('alpha'));
    assert.equal(rA.receipt.schema, COMMAND_RECEIPT_SCHEMA);
    assert.equal(rA.receipt.capability, 'exec.batch.read');
    assert.equal(rA.receipt.status, 'executed');

    assert.equal(rB.ok, true);
    assert.equal(rB.text, 'beta');
    assert.equal(rB.sha256, sha256Hex('beta'));

    for (const denied of [rEsc1, rEsc2, rAbs]) {
      assert.equal(denied.ok, false);
      assert.equal(denied.text, null);
      assert.equal(denied.sha256, null);
      assert.equal(denied.receipt.status, 'denied');
      assert.match(denied.error, /PATH_ESCAPE/);
    }

    assert.equal(rMissing.ok, false);
    assert.equal(rMissing.receipt.status, 'blocked');
  });
});

test('batchWrite: CAS create/update, stale digest rejection without overwrite, and explicit partial-success report', async () => {
  await withTempDir(async (tmp) => {
    const root = path.join(tmp, 'workspace');
    const outside = path.join(tmp, 'evil.txt');
    await fs.mkdir(root, { recursive: true });

    // Initial CAS create (expected_sha256: null).
    const createRes = await batchWrite(root, [
      { path: 'one.txt', text: 'v1', expected_sha256: null },
      { path: 'nested/two.txt', text: 'two-v1', expected_sha256: null },
    ]);

    assert.equal(createRes.atomic, false);
    assert.equal(createRes.succeeded, 2);
    assert.equal(createRes.failed, 0);
    const oneSha = createRes.results[0].after_sha256;
    assert.equal(oneSha, sha256Hex('v1'));

    // Partial batch failure: 1 valid CAS update, 1 stale CAS digest, 1 path escape, 1 duplicate.
    const staleSha = '0'.repeat(64);
    const partial = await batchWrite(root, [
      { path: 'one.txt', text: 'v2', expected_sha256: oneSha },
      { path: 'nested/two.txt', text: 'SHOULD_NOT_WRITE', expected_sha256: staleSha },
      { path: '../evil.txt', text: 'evil', expected_sha256: null },
      { path: 'one.txt', text: 'duplicate', expected_sha256: oneSha },
    ]);

    assert.equal(partial.atomic, false);
    assert.equal(partial.succeeded, 1);
    assert.equal(partial.failed, 3);
    assert.equal(partial.results.length, 4);

    assert.equal(partial.results[0].ok, true);
    assert.equal(partial.results[0].after_sha256, sha256Hex('v2'));
    assert.equal(partial.results[0].receipt.status, 'executed');

    assert.equal(partial.results[1].ok, false);
    assert.equal(partial.results[1].status, 'cas_conflict');
    assert.equal(partial.results[1].receipt.status, 'blocked');
    assert.match(partial.results[1].error, /CAS_CONFLICT/);

    assert.equal(partial.results[2].ok, false);
    assert.equal(partial.results[2].receipt.status, 'denied');
    assert.match(partial.results[2].error, /PATH_ESCAPE/);

    assert.equal(partial.results[3].ok, false);
    assert.match(partial.results[3].error, /DUPLICATE_TARGET/);

    // Verify disk state: one.txt updated to v2, nested/two.txt untouched at two-v1, evil.txt never created.
    assert.equal(await fs.readFile(path.join(root, 'one.txt'), 'utf8'), 'v2');
    assert.equal(await fs.readFile(path.join(root, 'nested', 'two.txt'), 'utf8'), 'two-v1');
    await assert.rejects(() => fs.stat(outside), { code: 'ENOENT' });
  });
});

test('TerminalLanePool: persistent PowerShell lanes, cursor tracking, exit code, bounded concurrency, and scope denial', async () => {
  await withTempDir(async (tmp) => {
    const root = path.join(tmp, 'workspace');
    await fs.mkdir(root, { recursive: true });

    const pool = new TerminalLanePool(root, { maxLanes: 2 });
    try {
      // 1. Run on a single persistent lane and verify cursor tracking + state persistence.
      const r1 = await pool.run('$script:persistVal = 40; Write-Output "line1"');
      assert.equal(r1.ok, true);
      assert.equal(r1.exit_code, 0);
      assert.equal(r1.stdout.trim(), 'line1');
      assert.ok(r1.duration_ms > 0);
      assert.equal(r1.receipt.schema, COMMAND_RECEIPT_SCHEMA);
      assert.equal(r1.receipt.capability, 'exec.lane.run');
      assert.equal(r1.receipt.status, 'executed');

      const cur1 = pool.readOutput(r1.lane_id);
      assert.equal(cur1.stdout, 'line1');
      assert.equal(cur1.stdout_cursor, r1.stdout_cursor_end);

      // Re-reading at latest cursor returns empty without duplicating previous output.
      const cur1Again = pool.readOutput(r1.lane_id, {
        stdout_cursor: cur1.stdout_cursor,
        stderr_cursor: cur1.stderr_cursor,
      });
      assert.equal(cur1Again.stdout, '');

      // Second run on the SAME lane observes persisted runspace state and advances cursor.
      const r2 = await pool.run('$script:persistVal += 2; Write-Output $script:persistVal');
      assert.equal(r2.ok, true);
      assert.equal(r2.lane_id, r1.lane_id);
      assert.equal(r2.stdout.trim(), '42');

      const cur2 = pool.readOutput(r1.lane_id, {
        stdout_cursor: cur1.stdout_cursor,
        stderr_cursor: cur1.stderr_cursor,
      });
      assert.equal(cur2.stdout.trim(), '42');

      // 2. Non-zero exit code + stderr capture.
      const rErr = await pool.run({
        program: 'node',
        args: ['-e', "console.log('nout'); console.error('nerr'); process.exit(3)"],
      });
      assert.equal(rErr.ok, false);
      assert.equal(rErr.exit_code, 3);
      assert.match(rErr.stdout, /nout/);
      assert.match(rErr.stderr, /nerr/);
      assert.equal(rErr.receipt.status, 'executed');
      assert.equal(rErr.receipt.reason, 'exit_code:3');

      // 3. Out-of-root cwd is denied without running.
      const rDenied = await pool.run('Write-Output "nope"', { cwd: '..' });
      assert.equal(rDenied.ok, false);
      assert.equal(rDenied.denied, true);
      assert.equal(rDenied.receipt.status, 'denied');

      // 4. Bounded concurrency: 4 simultaneous jobs on maxLanes=2 must never exceed 2 active lanes.
      const jobs = [1, 2, 3, 4].map((n) =>
        pool.run(`Start-Sleep -Milliseconds 120; Write-Output "job-${n}"`),
      );
      const batchRes = await Promise.all(jobs);
      assert.equal(batchRes.every((x) => x.ok && x.exit_code === 0), true);
      const status = pool.status();
      assert.equal(status.max_lanes, 2);
      assert.ok(status.peak_concurrent <= 2);
      assert.equal(status.peak_concurrent, 2);
      assert.equal(status.lanes.length, 2);
    } finally {
      await pool.close();
    }
  });
});

test('ExecutionRecipe DAG: cycle rejection, dry-run zero-effect preflight, and 2 parallel steps + 1 join step', async () => {
  await withTempDir(async (tmp) => {
    const root = path.join(tmp, 'workspace');
    await fs.mkdir(root, { recursive: true });

    // 1. Cycle rejection.
    const cyclicRecipe = {
      schema: EXECUTION_RECIPE_SCHEMA,
      id: 'cyclic-1',
      version: 1,
      intent: 'test cycle rejection',
      workspace_root: root,
      dry_run: false,
      steps: [
        { id: 'a', kind: 'powershell', depends_on: ['b'], payload: { command: 'Write-Output a' } },
        { id: 'b', kind: 'powershell', depends_on: ['a'], payload: { command: 'Write-Output b' } },
      ],
    };
    assert.throws(() => planRecipeDag(cyclicRecipe), (err) => err instanceof RecipeValidationError && err.code === 'CYCLE_DETECTED');
    await assert.rejects(() => runRecipe(cyclicRecipe), (err) => err.code === 'CYCLE_DETECTED');

    // 2. Dry-run zero-effect preflight.
    const dryRecipe = {
      schema: EXECUTION_RECIPE_SCHEMA,
      id: 'dry-1',
      version: 1,
      intent: 'dry run preflight',
      workspace_root: root,
      dry_run: true,
      steps: [
        {
          id: 'w1',
          kind: 'batch_write',
          depends_on: [],
          payload: { items: [{ path: 'should-not-exist.txt', text: 'boom', expected_sha256: null }] },
        },
        {
          id: 'ps1',
          kind: 'powershell',
          depends_on: ['w1'],
          payload: { command: "Set-Content -Path 'ps-should-not-exist.txt' -Value 'boom'" },
        },
      ],
    };
    const dryRes = await runRecipe(dryRecipe);
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.dry_run, true);
    assert.equal(dryRes.receipt.status, 'admitted');
    assert.equal(dryRes.steps.w1.status, 'dry_run');
    assert.equal(dryRes.steps.ps1.status, 'dry_run');
    await assert.rejects(() => fs.stat(path.join(root, 'should-not-exist.txt')), { code: 'ENOENT' });
    await assert.rejects(() => fs.stat(path.join(root, 'ps-should-not-exist.txt')), { code: 'ENOENT' });

    // 3. 2 parallel independent steps + 1 dependent join step.
    const parallelJoinRecipe = {
      schema: EXECUTION_RECIPE_SCHEMA,
      id: 'fanout-join-1',
      version: 1,
      intent: '2 parallel branches then join',
      workspace_root: root,
      dry_run: false,
      steps: [
        {
          id: 'branch_a',
          kind: 'powershell',
          depends_on: [],
          payload: { command: "Start-Sleep -Milliseconds 250; Set-Content -Path 'a.out' -Value 'A'; Write-Output 'A_DONE'" },
        },
        {
          id: 'branch_b',
          kind: 'powershell',
          depends_on: [],
          payload: { command: "Start-Sleep -Milliseconds 250; Set-Content -Path 'b.out' -Value 'B'; Write-Output 'B_DONE'" },
        },
        {
          id: 'join_read',
          kind: 'batch_read',
          depends_on: ['branch_a', 'branch_b'],
          payload: { paths: ['a.out', 'b.out'] },
        },
      ],
    };

    const runRes = await runRecipe(parallelJoinRecipe, { maxConcurrency: 2 });
    assert.equal(runRes.ok, true);
    assert.deepEqual(runRes.waves, [['branch_a', 'branch_b'], ['join_read']]);

    const stepA = runRes.steps.branch_a;
    const stepB = runRes.steps.branch_b;
    const stepJoin = runRes.steps.join_read;

    assert.equal(stepA.ok, true);
    assert.equal(stepB.ok, true);
    assert.equal(stepJoin.ok, true);

    // Prove concurrent overlap of branch_a and branch_b, and strict barrier before join_read.
    assert.ok(stepA.started_ms < stepB.finished_ms, 'branch_a should start before branch_b finishes');
    assert.ok(stepB.started_ms < stepA.finished_ms, 'branch_b should start before branch_a finishes');
    assert.ok(
      stepJoin.started_ms >= Math.max(stepA.finished_ms, stepB.finished_ms) - 1,
      'join_read must start only after both branch_a and branch_b finish',
    );

    assert.equal(stepJoin.output.results.length, 2);
    assert.match(stepJoin.output.results[0].text, /A/);
    assert.match(stepJoin.output.results[1].text, /B/);
    assert.equal(runRes.artifacts.length, 3);
    assert.ok(runRes.artifacts.every((a) => /^[a-f0-9]{64}$/.test(a.sha256)));
    assert.ok(runRes.receipts.every((r) => r.schema === COMMAND_RECEIPT_SCHEMA && r.status === 'executed'));

    // 4. Upstream failure blocks join step.
    const failJoinRecipe = {
      schema: EXECUTION_RECIPE_SCHEMA,
      id: 'fail-join-1',
      version: 1,
      intent: 'upstream failure skips join',
      workspace_root: root,
      dry_run: false,
      steps: [
        {
          id: 'ok_branch',
          kind: 'batch_write',
          depends_on: [],
          payload: { items: [{ path: 'ok.txt', text: 'ok', expected_sha256: null }] },
        },
        {
          id: 'bad_branch',
          kind: 'powershell',
          depends_on: [],
          payload: { program: 'node', args: ['-e', 'process.exit(2)'] },
        },
        {
          id: 'join_after_fail',
          kind: 'batch_write',
          depends_on: ['ok_branch', 'bad_branch'],
          payload: { items: [{ path: 'joined.txt', text: 'never', expected_sha256: null }] },
        },
      ],
    };

    const failRes = await runRecipe(failJoinRecipe);
    assert.equal(failRes.ok, false);
    assert.equal(failRes.steps.ok_branch.ok, true);
    assert.equal(failRes.steps.bad_branch.ok, false);
    assert.equal(failRes.steps.join_after_fail.status, 'skipped');
    assert.equal(failRes.steps.join_after_fail.receipt.status, 'blocked');
    await assert.rejects(() => fs.stat(path.join(root, 'joined.txt')), { code: 'ENOENT' });
  });
});

test('BudgetLedger: Fleet -> Agent -> Packet reserve/settle/release, hard cap enforcement, and strict unknown-spend blocking', async () => {
  const ledger = new BudgetLedger();
  ledger.createFleet('fleet-1', 10.0);
  ledger.createAgent('fleet-1', 'agent-1', 6.0);
  ledger.createAgent('fleet-1', 'agent-2', 8.0);
  ledger.createPacket('fleet-1', 'agent-1', 'pkt-a', 4.0);
  ledger.createPacket('fleet-1', 'agent-1', 'pkt-b', 4.0);
  ledger.createPacket('fleet-1', 'agent-2', 'pkt-c', 8.0);

  // 1. Strict unknown-spend blocking for paid dispatch.
  const unknownBlock = ledger.reserve({
    fleet_id: 'fleet-1',
    agent_id: 'agent-1',
    packet_id: 'pkt-a',
    estimated_cost_usd: null,
  });
  assert.equal(unknownBlock.allowed, false);
  assert.equal(unknownBlock.state, 'blocked_unknown_spend');

  // 2. Reserve -> Release restores headroom.
  const r1 = ledger.reserve({
    fleet_id: 'fleet-1',
    agent_id: 'agent-1',
    packet_id: 'pkt-a',
    estimated_cost_usd: 3.0,
  });
  assert.equal(r1.allowed, true);
  assert.equal(r1.state, 'reserved');
  assert.equal(ledger.getPacket('fleet-1', 'agent-1', 'pkt-a').remaining_usd, 1.0);

  const rel = ledger.release(r1.reservation_id);
  assert.equal(rel.state, 'released');
  assert.equal(ledger.getPacket('fleet-1', 'agent-1', 'pkt-a').remaining_usd, 4.0);
  assert.equal(ledger.getFleet('fleet-1').remaining_usd, 10.0);

  // 3. Reserve -> Settle with lower actual spend updates spent across all 3 levels.
  const r2 = ledger.reserve({
    fleet_id: 'fleet-1',
    agent_id: 'agent-1',
    packet_id: 'pkt-a',
    estimated_cost_usd: 3.0,
  });
  const set = ledger.settle(r2.reservation_id, 2.5);
  assert.equal(set.ok, true);
  assert.equal(set.state, 'settled');
  assert.equal(ledger.getPacket('fleet-1', 'agent-1', 'pkt-a').spent_usd, 2.5);
  assert.equal(ledger.getPacket('fleet-1', 'agent-1', 'pkt-a').remaining_usd, 1.5);
  assert.equal(ledger.getAgent('fleet-1', 'agent-1').remaining_usd, 3.5);
  assert.equal(ledger.getFleet('fleet-1').remaining_usd, 7.5);

  // 4. Hard cap enforcement at Packet, Agent, and Fleet levels.
  const overPacket = ledger.reserve({
    fleet_id: 'fleet-1',
    agent_id: 'agent-1',
    packet_id: 'pkt-a',
    estimated_cost_usd: 1.6,
  });
  assert.equal(overPacket.allowed, false);
  assert.equal(overPacket.state, 'exceeded');
  assert.equal(overPacket.level, 'packet');

  const overAgent = ledger.reserve({
    fleet_id: 'fleet-1',
    agent_id: 'agent-1',
    packet_id: 'pkt-b', // pkt-b has 4.0 cap, but agent-1 only has 3.5 remaining!
    estimated_cost_usd: 3.6,
  });
  assert.equal(overAgent.allowed, false);
  assert.equal(overAgent.state, 'exceeded');
  assert.equal(overAgent.level, 'agent');

  const overFleet = ledger.reserve({
    fleet_id: 'fleet-1',
    agent_id: 'agent-2', // agent-2 & pkt-c have 8.0 cap, but fleet-1 only has 7.5 remaining!
    packet_id: 'pkt-c',
    estimated_cost_usd: 7.6,
  });
  assert.equal(overFleet.allowed, false);
  assert.equal(overFleet.state, 'exceeded');
  assert.equal(overFleet.level, 'fleet');

  // 5. Integration with runRecipe: unknown spend blocks recipe execution with zero side effects.
  await withTempDir(async (tmp) => {
    const blockedRes = await runRecipe(
      {
        schema: EXECUTION_RECIPE_SCHEMA,
        id: 'budget-blocked',
        version: 1,
        intent: 'blocked by unknown spend',
        workspace_root: tmp,
        dry_run: false,
        steps: [
          {
            id: 'w',
            kind: 'batch_write',
            depends_on: [],
            payload: { items: [{ path: 'never.txt', text: 'x', expected_sha256: null }] },
          },
        ],
      },
      {
        budget: {
          ledger,
          fleet_id: 'fleet-1',
          agent_id: 'agent-1',
          packet_id: 'pkt-b',
          estimated_cost_usd: null,
        },
      },
    );
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.blocked, true);
    assert.equal(blockedRes.budget.state, 'blocked_unknown_spend');
    assert.equal(blockedRes.receipt.status, 'blocked');
    await assert.rejects(() => fs.stat(path.join(tmp, 'never.txt')), { code: 'ENOENT' });
  });
});
