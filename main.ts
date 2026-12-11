// Entrypoint for the pump.fun 6h paper-sprint replay bot (tuned v2).
// The grader runs `node main.ts` and speaks agent-fun/replay/v2 over stdio;
// vendor/makefun-bot.ts is the kit SDK shim (byte-identical copy of the kit's
// sdk/ts/makefun-bot.ts); strategy.ts holds the original trading logic:
// small fresh-launch entries, repeated capped adds only into confirmed
// winners (reserve/buyer/flow gated, 45-slot spacing), +65% take-profit /
// trailing exits, and a min-size filler lane that keeps round trips ahead of
// the 20-coin guardrail pace.
// Deterministic and offline: no clock, no randomness, no network, stdlib
// only; identical batches always produce identical orders.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
