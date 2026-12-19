---- MODULE TaskLifecycle ----
EXTENDS Naturals
VARIABLES status, everCompleted, lastWasInterrupt
Statuses == {"queued","running","completed","failed","dead-letter","interrupted"}
Init == status = "queued" /\ everCompleted = FALSE /\ lastWasInterrupt = FALSE
MarkRunning == status' = "running" /\ lastWasInterrupt' = FALSE /\ UNCHANGED everCompleted
MarkCompleted == status' = "completed" /\ everCompleted' = TRUE /\ lastWasInterrupt' = FALSE
MarkFailed == status' = "failed" /\ lastWasInterrupt' = FALSE /\ UNCHANGED everCompleted
MarkDeadLetter == status' = "dead-letter" /\ lastWasInterrupt' = FALSE /\ UNCHANGED everCompleted
MarkRequeued == status' = "queued" /\ lastWasInterrupt' = FALSE /\ UNCHANGED everCompleted
ReconcileInterrupted == IF status = "running" THEN status' = "interrupted" /\ lastWasInterrupt' = TRUE /\ UNCHANGED everCompleted ELSE UNCHANGED <<status, everCompleted, lastWasInterrupt>>
Next == MarkRunning \/ MarkCompleted \/ MarkFailed \/ MarkDeadLetter \/ MarkRequeued \/ ReconcileInterrupted
Spec == Init /\ [][Next]_<<status, everCompleted, lastWasInterrupt>>
CompletedIsStable == ~everCompleted \/ status = "completed"
InterruptedIsStable == status /= "interrupted" \/ lastWasInterrupt
TypeOK == status \in Statuses
====
