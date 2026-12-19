// Direct check importing the real whitelist: libs/queue/types.ts L29-53.
import { isValidTask, QUEUE_TASKS, queueTaskTypes } from "../../apps/api/src/libs/queue/types.ts";
type Q = "galzy:vndb-sync" | "galzy:kungal-sync" | "galzy:meili-index" | "galzy:cloudreve-sync" | "galzy:metrics" | "bogus";
type T = "vndb-full" | "kungal-delta" | "meili-game" | "cloudreve-sync" | "queue-log-prune" | "bogus";
let lastQueue: string = "";
let lastType: string = "";
let accepted: boolean = false;
export const enqueue = (q: Q, t: T) => {
  lastQueue = q; lastType = t;
  accepted = isValidTask(q, t);
};
export const acceptedImpliesWhitelisted = () => !accepted || isValidTask(lastQueue, lastType);
export const whitelistNonEmpty = () => Object.values(QUEUE_TASKS).every((xs) => xs.length > 0) && queueTaskTypes(QUEUE.vndbSync).includes("vndb-full");
