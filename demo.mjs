// Offline integration demo. Synthetic identities, not authenticated agents.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Registry, endpointDir } from './rooms/registry.mjs';
import { Bus } from './rooms/bus.mjs';
import { batchRead, batchWrite } from './exec/index.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asdf-portable-demo-'));
try {
  const config = { root: path.join(root, 'rooms'), journalDir: path.join(root, 'journal') };
  const registry = new Registry(config);
  const room = registry.create({ id: 'demo', name: 'Offline research demo', owner: 'Coordinator', visibility: 'invite' });
  for (const member of ['Researcher', 'Reviewer']) registry.join({ room: room.id, member, by: 'Coordinator' });

  let sequence = 0;
  function send(actor, text, op) {
    registry.guardedSend({ room: room.id, from: actor }, () => {
      const event = { v: 5, seq: ++sequence, type: 'room.say', actor, generation: 1, text: '[op:' + op + '] ' + text };
      fs.appendFileSync(path.join(endpointDir(config.root, room.id, room.owner), 'inbox.jsonl'), JSON.stringify(event) + '\n');
    });
    console.log(actor + ': ' + text);
  }

  send('Coordinator', 'Produce and verify a small local artifact.', 'assign');
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace);
  const result = await batchWrite(workspace, [{ path: 'result.txt', text: 'ASDF offline example', expected_sha256: null }]);
  assert.equal(result.succeeded, 1);
  send('Researcher', 'Artifact written with receipt ' + result.results[0].receipt.status + '.', 'produce');
  const [read, escape] = await batchRead(workspace, ['result.txt', '../outside.txt']);
  assert.equal(read.text, 'ASDF offline example');
  assert.equal(escape.receipt.status, 'denied');
  send('Reviewer', 'Artifact verified; SHA-256 ' + read.sha256.slice(0, 12) + '; out-of-root read denied.', 'review');
  assert.throws(() => send('Unknown', 'Not admitted', 'unknown'));
  const bus = new Bus(config);
  assert.equal(bus.ingest().delivered, 3);
  const restarted = new Bus(config);
  assert.equal(restarted.read({ rooms: [room.id] }).events.length, 3);
  assert.equal(restarted.ingest().delivered, 0);
  console.log('PASS: two synthetic agents, scoped artifact I/O, receipts, membership check, replay and no duplicate ingestion.');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}


