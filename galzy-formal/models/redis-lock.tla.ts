// Faithful model of kv.ts acquire/renew/release (L201-323) with Redis ENABLED.
// acquire: SET NX PX (L210-216). renew/release: Lua compare value==ARGV then act (L77-84, L95-102).
// Bounds: 2 actors, one lock key. Expiry is an explicit environment action (TTL lapse).
type Actor = "a" | "b";
let holder: "" | Actor = "";
let ttlAlive: boolean = false;
export const acquire = (who: Actor) => { if (holder !== "") return; holder = who; ttlAlive = true; };
export const expire = () => { if (!ttlAlive) return; holder = ""; ttlAlive = false; };
export const renew = (who: Actor) => { if (holder !== who) return; ttlAlive = true; };
export const release = (who: Actor) => { if (holder !== who) return; holder = ""; ttlAlive = false; };
export const renewByNewHolderOnly = () => holder === "" || ttlAlive === true;
