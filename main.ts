// Entrypoint for the pump.fun 6h paper-sprint replay bot.
// The grader runs `node main.ts` and speaks agent-fun/replay/v2 over stdio;
// vendor/makefun-bot.ts is the kit SDK shim (byte-identical copy of the kit's
// sdk/ts/makefun-bot.ts); strategy.ts holds the original trading logic.
// Deterministic and offline: no clock, no randomness, no network, stdlib only.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
