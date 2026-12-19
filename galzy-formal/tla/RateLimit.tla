---- MODULE RateLimit ----
EXTENDS Naturals
VARIABLES count, hasTtl, crashed
Init == count = 0 /\ hasTtl = FALSE /\ crashed = FALSE
IncrSmall == ~crashed /\ count < 3 /\ count' = count + 1 /\ hasTtl' = hasTtl /\ crashed' = crashed
IncrBig == ~crashed /\ count >= 3 /\ count' = count /\ hasTtl' = hasTtl /\ crashed' = crashed
Incr == IncrSmall \/ IncrBig
ExpireStep == ~crashed /\ count > 0 /\ hasTtl' = TRUE /\ count' = count /\ crashed' = crashed
CrashBetween == count > 0 /\ ~hasTtl /\ crashed' = TRUE /\ count' = count /\ hasTtl' = hasTtl
Next == Incr \/ ExpireStep \/ CrashBetween
Spec == Init /\ [][Next]_<<count, hasTtl, crashed>>
CounterAlwaysHasTtlOnceCreated == count = 0 \/ hasTtl
====
