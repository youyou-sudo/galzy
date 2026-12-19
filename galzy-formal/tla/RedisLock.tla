---- MODULE RedisLock ----
EXTENDS Naturals
VARIABLES holder, ttlAlive
Actors == {"a","b"}
Init == holder = "" /\ ttlAlive = FALSE
Acquire(w) == holder = "" /\ holder' = w /\ ttlAlive' = TRUE
Expire == ttlAlive = TRUE /\ holder' = "" /\ ttlAlive' = FALSE
Renew(w) == holder = w /\ ttlAlive' = TRUE /\ holder' = holder
Release(w) == holder = w /\ holder' = "" /\ ttlAlive' = FALSE
Next == (\E w \in Actors: Acquire(w) \/ Renew(w) \/ Release(w)) \/ Expire
Spec == Init /\ [][Next]_<<holder, ttlAlive>>
RenewByNewHolderOnly == holder = "" \/ ttlAlive = TRUE
====
