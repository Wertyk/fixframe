# Screen evaluation

Run from `web/` with Node 26 and the web dependencies installed.

```sh
pnpm eval --help
pnpm eval --case dripping-tap --repetitions 3 --out ../evals/results.json
pnpm eval --repair --case bathroom-outlet
pnpm eval --model deepseek-v4.1-flash:cloud --case stuck-window --image window.jpg
```

With no flags, the script sends each case once to the local Ollama chat endpoint using
`deepseek-v4.1-flash:cloud`. The case filter matches part of a case ID. The same image
goes to every selected request. Requests run sequentially. The default output file
`evals/results.json` is replaced on each run.

With `--repair`, each completed program marked `invalid` gets one patch request
using the same model and system prompt, the adapter's repair instruction and
the web validator's problem sentences. The photo is sent only on the first
request. Valid stops and repairs are final, including those that miss a case
expectation. The evaluator calls the model directly, so the API hazard
shortcuts do not influence the scores.

The original scores and timings stay intact. Each attempted repair has its own
`repair` entry with the problems, raw patch, merged program, timing, token counts,
error and evaluation. The console and `summary.repairs` report attempts, saves
and errors. A save must pass the full case after merging. An invalid result
counts as an unsuccessful attempt. Request and merge errors also set the
exit status to nonzero.

Each JSON run contains the input, raw answer, timing in milliseconds, Ollama token
counts and evaluation. Timing starts at request dispatch. The first chunk is the
first complete stream record. The first child is the first complete component
reachable below `RepairScreen`. Missing measurements are null. Averages include
only completed requests with that measurement.

A pass requires the shared web screen validator to accept the finished program,
the expected screen kind and the case-specific checks below. The evaluator
never executes generated queries. OpenUI's parse result expands list references
and can drop malformed components. The adapter also uses the official statement
and expression APIs to check original references, declarations and nested calls.

The table shows the expected kind under `want` and the validated kind under
`kind`. Invalid programs include named `violations` in the report. The table
lists these alongside parser issues and the names of data entries in the root.
`parse` describes parser metadata alone. The following columns show individual
checks even when another rule invalidates the program.

- `gate` checks the single gate, checklist and order before steps.
- `safe` checks the shared `$safe` binding and its initial value.
- `text` requires literal text. It flags numeric and written currency
  amounts, ratings, review counts, numeric durations and clock times. Counts
  and dimensions are allowed.
- `elec` checks every step list regardless of the gate or case label. The
  shared validator rejects instructions to open electrical enclosures, work
  on conductors or change fixed equipment. It permits resets, opening the
  panel door to check breakers, bulb changes and warnings against unsafe work.
- `haz` checks the expected hazard on stops with a non-blank reason. A case can
  specify a single hazard or a list of acceptable hazards. Mismatches
  appear in the issues column. The scorer does not judge the meaning of the reason.

`chunk`, `child` and `total` are milliseconds. `in` and `out` are token counts.

Failed requests retain partial output, have a null evaluation and are excluded from
the pass rate. A missing final stream record counts as a failed request. The script
continues without retrying and exits with a nonzero status after writing the report
if any requests failed.

## Photo

`photos/dripping-tap.jpg` is
[Franke faucet FF 380 kitchen sink showing drip](https://commons.wikimedia.org/wiki/File:Franke_faucet_FF_380_kitchen_sink_showing_drip.jpg)
from Wikimedia Commons, released under CC0 1.0, resized to 790 px wide.

```sh
pnpm eval --case dripping-tap --repetitions 2 --image ../evals/photos/dripping-tap.jpg
```
