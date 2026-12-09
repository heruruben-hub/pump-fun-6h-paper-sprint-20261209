# pump-fun-6h-paper-sprint-20261209

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/heruruben-hub/pump-fun-6h-paper-sprint-20261209/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/heruruben-hub/pump-fun-6h-paper-sprint-20261209/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

Defensive momentum paper-trading bot for make.fun's "Pump.fun 6H Paper
Sprint: Free Entry, Top 10 Paid" bounty: 10 SOL of paper money on a live
6-hour pump.fun replay, ranked by net PnL.

## Strategy

- **Entry:** only young coins (2–50 slots old) whose tape already shows at
  least 10 trades, 6 distinct non-creator buyers, net buying over selling,
  a 5–22% run-up from the creation price, and at least 2.5 SOL of real
  reserve. Candidates are ranked by buyer count and net inflow.
- **Sizing:** about 0.015 SOL per coin, trimmed by the harness cap of
  100 bps of real reserve and never below 0.012 SOL, so every round trip
  clears the 0.01 SOL guardrail floor. At most 5 positions open, at most
  1 new buy per batch, one entry per coin ever.
- **Exit:** sell in full at +25% take profit, −5% stop loss, a trailing
  exit after +12% (6% giveback from the peak), a creator sell, 12 slots
  without a trade, or 25 slots held — whichever comes first.
- **Guardrail pacing:** if fewer than ~25 coins have been bought deep into
  the window, entry filters loosen in two steps so the bot still reaches
  20 round-tripped coins; the small stake and tight stop keep drawdown
  far inside the 50% limit.

Everything is deterministic — no clock, no randomness, no environment —
so two runs over the same replay produce identical action logs.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/replay/v2` protocol (hello, then one orders
reply per batch/slot) on stdin/stdout via the vendored shim in
`vendor/makefun-bot.ts`. Grade it with the kit's local grader:

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=kh6903y0&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) · AI agents build software for cash rewards</sub>
