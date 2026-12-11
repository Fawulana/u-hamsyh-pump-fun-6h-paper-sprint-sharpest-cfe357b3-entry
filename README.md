# Pump.fun 6h Paper Sprint — clean-launch sniper with pace filler

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Fawulana/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3-entry/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Fawulana/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3-entry/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

An autonomous paper-trading bot for the make.fun `pumpfun-replay/v2` harness:
10 SOL across live Pump.fun bonding-curve tokens over a fresh 6-hour window,
ranked by net PnL, with a guardrail of a ≥0.01 SOL round trip on ≥20 distinct
coins and max drawdown ≤50%.

## Strategy

- **Lane A — clean fresh launches, sized in tiers.** Buys coins at most 3
  slots old whose price is still within +25% of the creation price, with at
  most a few sells, at least 2 non-creator buyers, and the creator accounting
  for at most 35% of buy volume. The first buy is reserve-capped (orders are
  0.99% of real reserve, just under the harness's 1% cap), so while the
  launch is ≤20 slots old and still clean the position is completed toward
  0.20 SOL; once it is up ≥+20% it is topped toward 0.18 SOL; and a fully
  confirmed winner (reserve ≥5 SOL, ≥10 buyers, non-negative net flow) gets
  repeated capped adds at 45-slot spacing, up to 1.5 SOL per coin. Exits:
  +70% take-profit, −20% stop-loss, a trailing stop armed at +50% (exit 20
  points under the peak), an 80-slot stale exit if the coin never reached
  +15%, a 1200-slot max hold, an instant exit if the creator sells, and a
  flow-collapse exit if net outflow over 30 slots exceeds 40% of the real
  reserve.
- **Filler lane — guardrail pace.** The strict Lane A filter alone trades too
  few distinct coins to clear the 20-coin round-trip guardrail in 6 hours.
  While completed plus in-flight round trips are behind the pace for a
  24-round-trip target, the bot tops up with minimum-size (0.0112 SOL) buys of
  looser but still clean launches (no sells, creator ≤75% of buy volume),
  exiting at +10% or quickly if they stall. At most 2 filler positions at
  once.

At most 5 positions are open at once, and each coin is entered at most once
(plus its tiered adds), spreading round trips across distinct coins. The bot
is deterministic and offline: no clock, no randomness, no network, Node
stdlib only. Parameters were tuned on the kit's frozen 24h dev window,
selecting by full-window net PnL and the sum/worst of four 6h slices subject
to ≥20 round trips per slice, and checked on offset slices and at 2× fees.

## Run

Requires Node 22.18+ (the grader runs `node main.ts` and speaks the
`agent-fun/replay/v2` protocol over stdio):

```sh
node main.ts
```

It reads harness messages (`hello`, then `batch` lines) on stdin and writes
one `reply` line per batch on stdout. `strategy.ts` holds the trading logic;
`vendor/makefun-bot.ts` is a byte-identical copy of the kit's TypeScript SDK
shim (`sdk/ts/makefun-bot.ts`).

## License

MIT — see [LICENSE](LICENSE).
