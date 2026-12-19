---- MODULE TimeWindow ----
EXTENDS Naturals, Integers
VARIABLES bumpOffset, readThreshold
Days == 0..6
Eff(d) == IF d = 1 THEN -7 ELSE 0
Init == bumpOffset = 0 /\ readThreshold = 0
BumpOn(d) == bumpOffset' = Eff(d) /\ readThreshold' = Eff(IF d = 6 THEN 0 ELSE d + 1)
Next == \E d \in Days: BumpOn(d)
Spec == Init /\ [][Next]_<<bumpOffset, readThreshold>>
BumpCountedNextDay == readThreshold <= bumpOffset
BumpWindowIsOwnOrPrevMonday == bumpOffset = 0 \/ bumpOffset = -7
====
