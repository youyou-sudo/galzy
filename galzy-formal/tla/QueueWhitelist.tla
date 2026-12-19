---- MODULE QueueWhitelist ----
EXTENDS Sequences
VARIABLES lastQ, lastT, accepted
Queues == {"vndb","kungal","meili","cloudreve","metrics","bogus"}
Types == {"vndb-full","kungal-delta","meili-game","cloudreve-sync","queue-log-prune","bogus"}
Whitelist(q) == CASE q = "vndb" -> {"vndb-full"} [] q = "kungal" -> {"kungal-delta"} [] q = "meili" -> {"meili-game"} [] q = "cloudreve" -> {"cloudreve-sync"} [] q = "metrics" -> {"queue-log-prune"} [] OTHER -> {}
Init == lastQ = "" /\ lastT = "" /\ accepted = FALSE
Enqueue(q,t) == lastQ' = q /\ lastT' = t /\ accepted' = (t \in Whitelist(q))
Next == \E q \in Queues, t \in Types: Enqueue(q,t)
Spec == Init /\ [][Next]_<<lastQ, lastT, accepted>>
AcceptedImpliesWhitelisted == ~accepted \/ (lastT \in Whitelist(lastQ))
====
