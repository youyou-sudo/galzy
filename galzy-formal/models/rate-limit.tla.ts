// Faithful model of views/service.ts hitViewRateLimit L28-44 and kv.ts incrKv L148-158.
// INCR and EXPIRE are TWO separate awaited calls (views L37-39; kv L151-152).
// A crash / swallowed error between them (catch->false, views L41-43) leaves a counter with no TTL.
// Bounds: limit lowered 200 -> 2 (structure identical); 1 key, counter created then maybe expired.
let count: number = 0;
let hasTtl: boolean = false;
let crashed: boolean = false;
export const incr = () => { if (crashed) return; count += 1; };
export const expireStep = () => { if (crashed || count === 0) return; hasTtl = true; };
export const crashBetween = () => { if (count === 0 || hasTtl) return; crashed = true; };
export const counterAlwaysHasTtlOnceCreated = () => count === 0 || hasTtl;
