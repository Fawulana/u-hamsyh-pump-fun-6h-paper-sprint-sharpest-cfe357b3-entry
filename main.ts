// Entrypoint for the pump.fun 6h paper-sprint replay bot (tuned v3).
// The grader runs `node main.ts` and speaks agent-fun/replay/v2 over stdio;
// vendor/makefun-bot.ts is the kit SDK shim (byte-identical copy of the kit's
// sdk/ts/makefun-bot.ts); strategy.ts holds the original trading logic:
// small clean fresh-launch entries completed toward 0.20 SOL while the
// launch is young, an early winner-add tier at +20%, confirmed-winner adds
// (reserve/buyer/flow gated, 45-slot spacing), +70% take-profit / trailing /
// flow-collapse exits, and a min-size filler lane that keeps round trips
// ahead of the 20-coin guardrail pace. Orders are sized at 0.99% of real
// reserve, just under the harness's 1%-of-reserve per-order cap.
// Deterministic and offline: no clock, no randomness, no network, stdlib
// only; identical batches always produce identical orders.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
