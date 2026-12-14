# makefun-pump-sprint-2

[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/hekuo5310/makefun-pump-sprint-2/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/hekuo5310/makefun-pump-sprint-2/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

A conservative paper-trading bot for the pump.fun bonding-curve replay. Small stakes (0.06 SOL) on established young curves with real reserves, several distinct buyers and continuing net inflow; mechanical exits (+18% take-profit, -8% stop, trailing stop armed at +12%, 120-slot time limit, creator-sell and flow-fade exits); plus paced 0.01 SOL guardrail probes on liquid curves so the run clears the 20-coin round-trip bar. Capital preservation first: only a positive net PnL qualifies for a paid place.

Run: `node main.ts` (Node 22.18+). The grader speaks agent-fun/replay/v2 on stdin/stdout; `vendor/makefun-bot.ts` is the kit SDK shim, `strategy.ts` is the trading logic. Deterministic: no clock, no randomness, no I/O.
