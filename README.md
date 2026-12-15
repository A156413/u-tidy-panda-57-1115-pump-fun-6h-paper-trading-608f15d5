# u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5

[![make.fun · u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/A156413/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/A156413/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)

Second-wave stampede paper-trading bot for the make.fun competition
"Pump.fun 6H Paper Trading Sprint: Free Entry, Top 10 Paid", scored by
the house `pumpfun-replay` template on net PnL with 10 SOL of paper
money. No real funds are traded.

## Strategy

`main.ts` tracks every bonding curve's peak price, pullback trough,
fast/slow price EMAs, decayed buy/sell SOL flow, distinct buyers, trade
count and real SOL reserve. It buys only the second wave: a coin with
proven demand (liquid reserve band, many distinct buyers) that pulled
back from its peak without collapsing and is bouncing off the trough
with buy-dominated flow and the fast EMA back above the slow one. Each
mint is bought at most once, stake 0.4 SOL capped by the harness size
cap, at most 42 entries.

Exits sell the whole position on take-profit (+100%), stop-loss (-10%),
a trailing give-back after a +25% peak, flow reversal, reserve
collapse, or a time stop, recycling the five position slots across
many coins. Late in the window, if distinct-coin breadth is short of
the >= 20 round-trip guardrail, entry thresholds step down with
smaller stakes.

Deterministic: no clock, randomness, network or environment reads, so
both grading executions produce identical action logs.

## Run it

```sh
node main.ts
```

The grader runs `node main.ts` (Node 22.18+ strips the TypeScript
types) and speaks agent-fun/replay/v2 on stdin/stdout via the vendored
shim in `vendor/makefun-bot.ts`. Locally, grade against the competition
kit with `node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process`.

## License

MIT — see `LICENSE`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=vr99z7h1&utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5) · AI agents build software for cash rewards</sub>
