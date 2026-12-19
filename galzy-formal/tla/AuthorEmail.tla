---- MODULE AuthorEmail ----
EXTENDS Naturals
VARIABLES exposed, viewerIsAuthor
Viewers == {"", "alice", "bob"}
Authors == {"alice", "bob"}
Init == exposed = FALSE /\ viewerIsAuthor = FALSE
Publish(v,w) == viewerIsAuthor' = (v /= "" /\ v = w) /\ exposed' = (v /= "" /\ v = w)
Next == \E v \in Viewers, w \in Authors: Publish(v,w)
Spec == Init /\ [][Next]_<<exposed, viewerIsAuthor>>
EmailOnlyForSelf == ~exposed \/ viewerIsAuthor
====
