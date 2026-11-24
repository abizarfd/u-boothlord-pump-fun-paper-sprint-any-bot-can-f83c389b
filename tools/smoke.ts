// Smoke test: feed main.ts the wire protocol (hello + N batches + done) over
// stdin and check it answers every batch with a valid reply and exits 0.
// This exercises the real entrypoint (runBot), not just the strategy.
//
//   node tools/smoke.ts <kit dir> [batches=200]

import { spawnSync } from 'node:child_process';
import { loadDataset, makeHello, phaseSeed } from './sim.ts';

const COMP = 'u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b';
const kit = process.argv[2];
const n = Number(process.argv[3] ?? 200);
if (kit === undefined) {
  console.error('usage: node tools/smoke.ts <kit dir> [batches]');
  process.exit(2);
}
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed(COMP, 'dev', ds.sha256));
// The sim's batches are already in wire format; the harness would send them
// with marks/fills/account — the sim's Batch shape matches (marks/fills/account
// are filled by the harness; here we send empty marks/fills and the starting
// account, which is enough to exercise the wire loop).
const lines: string[] = [JSON.stringify(hello)];
const batches = ds.batches.slice(0, n);
for (const b of batches) {
  lines.push(
    JSON.stringify({
      type: 'batch',
      seq: b.slot,
      slot: b.slot,
      events: b.events,
      marks: [],
      fills: [],
      account: { cash_lamports: '10000000000', positions: [] },
    }),
  );
}
lines.push(
  JSON.stringify({
    type: 'done',
    seq: batches.length,
    account: { cash_lamports: '10000000000', positions: [] },
  }),
);
const input = lines.join('\n') + '\n';
const t0 = Date.now();
const r = spawnSync('node', ['main.ts'], {
  input,
  encoding: 'utf8',
  cwd: new URL('..', import.meta.url).pathname,
  timeout: 120_000,
  maxBuffer: 64 * 1024 * 1024,
});
const ms = Date.now() - t0;
console.log(`exit=${r.status} batches=${batches.length} ms=${ms}`);
console.log(`stderr: ${(r.stderr ?? '').trim().split('\n').slice(-3).join(' | ')}`);
const replies = (r.stdout ?? '').split('\n').filter((l) => l.length > 0);
console.log(`replies=${replies.length}`);
let bad = 0;
let orders = 0;
for (const line of replies) {
  try {
    const msg = JSON.parse(line);
    if (msg.type !== 'reply' || !Array.isArray(msg.orders)) bad++;
    else orders += msg.orders.length;
  } catch {
    bad++;
  }
}
console.log(`malformed replies=${bad} total orders=${orders}`);
if (r.status !== 0 || bad > 0 || replies.length !== batches.length) {
  console.error('SMOKE FAILED');
  process.exit(1);
}
console.log('SMOKE OK');
