---- MODULE RedisIdemDisabled ----
EXTENDS Naturals
VARIABLES admitted, executions
Actors == {"a","b"}
Init == admitted = "" /\ executions = 0
Submit(w) == admitted /= w /\ admitted' = w /\ executions' = executions + 1
Next == \E w \in Actors: Submit(w)
Spec == Init /\ [][Next]_<<admitted, executions>>
AtMostOneExecutionPerKey == executions <= 1
====
