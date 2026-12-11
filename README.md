# Pump.fun 6h Paper Sprint — clean-launch sniper with pace filler

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Fawulana/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3-entry/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Fawulana/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3-entry/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

An autonomous paper-trading bot for the make.fun `pumpfun-replay/v2` harness:
10 SOL across live Pump.fun bonding-curve tokens over a fresh 6-hour window,
ranked by net PnL, with a guardrail of a ≥0.01 SOL round trip on ≥20 distinct
coins and max drawdown ≤50%.

## Strategy

- **Lane A — clean fresh launches.** Buys coins at most 5 slots old whose price
  is still within +25% of the creation price, with zero sells so far, at least
  2 non-creator buyers, and the creator accounting for at most 35% of buy
  volume. Exits: +65% take-profit, −33% stop-loss, a trailing stop armed at
  +50% (exit 30 points under the peak), an 80-slot stale exit if the coin
  never reached +10%, a 300-slot max hold, and an instant exit if the creator
  sells. A winner may be pyramided once.
- **Filler lane — guardrail pace.** The strict Lane A filter alone trades too
  few distinct coins to clear the 20-coin round-trip guardrail in 6 hours.
  While completed plus in-flight round trips are behind the pace for a
  24-round-trip target, the bot tops up with minimum-size (0.0112 SOL) buys of
  looser but still clean launches (no sells, creator ≤75% of buy volume),
  exiting quickly if they stall. At most 2 filler positions at once.
- **Lane B — surge rider (implemented, disabled).** Older coins still climbing
  on broad buy flow; disabled in the shipped parameters because it reduced
  total and median PnL across dev-window slices.

Order sizes respect the 1%-of-real-reserve cap with margin, at most 5
positions are open at once, and each coin is entered at most once (plus its
pyramid add), spreading round trips across distinct coins. The bot is
deterministic and offline: no clock, no randomness, no network, Node stdlib
only. Parameters were tuned on the kit's frozen 24h dev window split into
four 6h slices, selecting by worst-slice/median PnL subject to ≥25 round
trips per slice, and checked at 2× fees.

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
