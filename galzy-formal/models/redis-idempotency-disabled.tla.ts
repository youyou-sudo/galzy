// Faithful model of kv.ts acquireIdempotentKey L351-375 in Redis-DISABLED mode:
// L356 "if (!isRedisEnabled) return true" -- every caller is admitted.
// Callers relying on it: games/service.ts:1088,1124; media/service.ts:43,127,173,217.
// Bounds: 2 actors submit the same idempotent key once each.
type Actor = "a" | "b";
let admitted: "" | Actor = "";
let executions: number = 0;
export const submit = (who: Actor) => {
  if (admitted === who) return;
  // disabled branch: return true unconditionally (kv.ts:356)
  admitted = who; executions += 1;
};
export const atMostOneExecutionPerKey = () => executions <= 1;
