// Faithful separate model of TaskLifecycle in apps/api/src/modules/tasks/service.ts.
// markRunning L247-269 (onConflictDoUpdate sets running unconditionally),
// markCompleted L270-280, markFailed L281-286, markDeadLetter L288-297,
// markRequeued L299-309: all UPDATE ... WHERE id = jobId, no status guard.
// reconcileInterrupted L310-329: UPDATE ... WHERE status='running' (guarded).
// One job. Terminals per model.ts L23-28: completed|failed|dead-letter|interrupted.
type Status = "queued" | "running" | "completed" | "failed" | "dead-letter" | "interrupted";
let status: Status = "queued";
let everCompleted: boolean = false;
let lastWasInterrupt: boolean = false;
export const markRunning = () => { status = "running"; lastWasInterrupt = false; };
export const markCompleted = () => { status = "completed"; everCompleted = true; lastWasInterrupt = false; };
export const markFailed = () => { status = "failed"; lastWasInterrupt = false; };
export const markDeadLetter = () => { status = "dead-letter"; lastWasInterrupt = false; };
export const markRequeued = () => { status = "queued"; lastWasInterrupt = false; };
export const reconcileInterrupted = () => { if (status !== "running") return; status = "interrupted"; lastWasInterrupt = true; };
// Safety: once completed, a late failed/dead-letter/interrupted/requeue event must not overwrite it.
export const completedIsStable = () => !everCompleted || status === "completed";
// Same concern for interrupted (service.ts:310-329): nothing in the model may leave interrupted except via requeue of a dead-letter, modelled here as: interrupted is terminal too.
export const interruptedIsStable = () => status !== "interrupted" || lastWasInterrupt;
