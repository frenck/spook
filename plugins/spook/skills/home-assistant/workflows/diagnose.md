# Diagnose a failure

Anchor the report to an expected event, local time and affected target. Match the trace to that occurrence and its configuration. Compare the loaded version with the [owning source](source.md) when behavior looks outdated. Keep the original trace before changing anything.

| Evidence                | Next question                                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| No matching trace       | Was the automation loaded and enabled? Was a trace retained? Did the input actually cross the threshold or stay valid for the duration?      |
| Triggered, then stopped | Which condition evaluated false at that instant? Check trigger ID, time zone, unavailable inputs and branch ordering.                        |
| Run aborted or queued   | Did a second trigger restart it, a reload interrupt a wait or a concurrency limit reject the run?                                            |
| Action reached          | Inspect rendered fields, expanded targets, errors and subsequent state changes. Another automation may have immediately reversed the result. |
| Duplicate effect        | Compare trigger contexts, overlapping targets, duplicate definitions and downstream scripts before adding a cooldown.                        |

Use the [testing and traces guide](../references/guide-testing.md). If offered, narrow the search with `spook__automation_runs` or `spook__diagnose_automation`. A missing trace alone proves little. Current sensor values cannot establish yesterday's conditions.

For example, a notification at 08:00 reads the correct weather now but showed “unknown” this morning. Compare the trace's rendered message with sensor availability at 08:00. If the sensor initialized late, decide whether to skip, wait with a deadline or send a fallback. Retest the missing-value path.

Separate observations from hypotheses. If evidence is missing, give the smallest discriminating check. Running actions manually can operate devices and bypass the real trigger context.
