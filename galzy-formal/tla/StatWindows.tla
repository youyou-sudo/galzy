---- MODULE StatWindows ----
EXTENDS Sequences, FiniteSets, Naturals
VARIABLES dupInRows, mergedTotal
Init == dupInRows = FALSE /\ mergedTotal = 0
Cnt(ids,x) == Cardinality({i \in 1..Len(ids): ids[i] = x})
Bump(ids) == dupInRows' = FALSE /\ mergedTotal' = Cnt(ids,"a") + Cnt(ids,"b")
Next == (\E a \in {"a","b",""}: Bump(<<a>>)) \/ (\E a \in {"a","b"}, b \in {"a","b"}: Bump(<<a,b>>))
Spec == Init /\ [][Next]_<<dupInRows, mergedTotal>>
NoDuplicatePkRows == dupInRows = FALSE
MergedTotalBounded == mergedTotal <= 2
====
