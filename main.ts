// Entrypoint: the grader runs `node /bot/main.ts` and speaks the
// agent-fun/replay/v2 protocol on stdin/stdout. The vendored shim owns the
// wire; strategy.ts holds the trading logic. Every decision is a pure
// function of the batches received: no clock, no randomness, no I/O.

import { runBot } from './vendor/makefun-bot.ts';
import { Strategy } from './strategy.ts';

const strategy = new Strategy();

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
