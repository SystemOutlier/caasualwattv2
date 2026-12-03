# Workload evaluation v2

`EvaluationRecord` stores a task outcome independently from energy acquisition.
It requires run/workload/task IDs, dataset revision and split, scorer/version,
an outcome, and a reference to the raw output artifact. `abstained` and
`excluded` are distinct; an exclusion requires a reason. Continuous scores keep
their declared unit and are not converted implicitly to binary correctness.
Adjudication can refer to separately stored artifacts. The canonical store
appends these records separately from measurement results and verifies that all
referenced output/adjudication artifacts already exist in the same run.

`summarize_evaluations()` joins to `MeasurementResult` only on the exact pair
`(run_id, workload_id)`. It reports both `accuracy_scored` (correct / correct
plus incorrect) and `accuracy_all_attempts` (correct / correct plus incorrect
plus abstained); excluded items are outside both denominators. The caller must
choose `gross_energy` or `incremental_energy`. Missing selected energy blocks
the aggregate, and mixed energy method/domain blocks a combined total. The
function reports mean energy per eligible request and total energy divided by
the count of correct outcomes as energy per correct answer. If no answer is
correct, the latter is undefined.

The summary also exposes two-sided 95% Wilson score intervals for both
accuracy denominators. These intervals describe binomial item sampling only;
they do not account for clustered or paired items, between-run/hardware
variability, or scorer uncertainty. Those require design-aware bootstrap or
paired analyses and remain outside this summary API.

The contract does not invoke a scorer or judge and cannot change a stored
measurement. Tests use synthetic records and show software behavior only.


## Paired inference extension (architecture v2)

The pure analysis primitive `architecture_v2.paired_statistics.compare_paired_candidates()`
implements a paired percentile bootstrap that resamples whole task clusters and
preserves candidate/replicate pairing. It reports paired differences for scored
accuracy, all-attempt accuracy, scoring coverage, mean energy per attempt, and
energy per correct answer. The seed and number of resamples are part of the
result, and intervals expose their valid/undefined resample fraction.

The input contract requires equal task IDs and replicate IDs for both candidates
and one common energy method/domain. Abstentions remain energy-bearing attempts
and lower scoring coverage. ECPC is undefined for zero correct outcomes; its
bootstrap interval is suppressed when undefined resamples exceed the configured
tolerance. This module does not currently perform hierarchical resampling over
hardware/session clusters, integrate scorer adjudication, or render a report.
Its deterministic tests use synthetic observations and do not validate energy
accuracy or experimental repeatability.
