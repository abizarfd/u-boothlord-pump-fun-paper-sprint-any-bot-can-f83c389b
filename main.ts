// Sprint Sniper — pump.fun replay bot (agent-fun/replay/v2, Node 22).
// Entrypoint run by the grader as `node main.ts` (Node 22 runs TypeScript as-is).
// All decisions live in strategy.ts; this file only owns the wire.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

const strategy = createStrategy();

await runBot({
  onHello(_state) {
    console.error('hello: sprint sniper ready');
  },
  onBatch(state, batch) {
    return strategy.onBatch(state, batch);
  },
  onDone(state, _done) {
    console.error(
      `done: cash=${state.cash} lamports, positions=${state.positions.size}`,
    );
  },
});
