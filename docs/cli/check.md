---
description: Run Provon check rules locally over transcripts, OTLP files, span JSON, or trace bundles with provon check — offline signals and hash-bound agent review.
updated: 2026-12-19
---

# Check local evidence

`provon check <source>` runs the built-in check rules against a local trace source and
prints evidence-backed Finding candidates. It needs **no API key**, uploads nothing, persists
nothing, and never touches external trackers. Persisted server-side Findings are the separate
[`provon findings`](./findings.md) workflow.

```mermaid
flowchart LR
  S["Source<br/>transcript · OTLP · bundle · stdin"] --> P["Parse & project spans"]
  P --> T["Conversation trajectories"]
  T --> R["Rule signals"]
  R --> Q{"Profile"}
  Q -->|"rule-signals"| F["Finding candidates"]
  Q -->|"reviewed-check"| V["Hash-bound reviewQueue"]
  V --> A["--review-response"] --> F
```

## Run it

<Steps>
  <Step title="Point at evidence">
    `provon check ./trace-evidence` (a `traces export` bundle), a Claude/Codex/Pi session file
    or directory, an OTLP JSON/protobuf file, or `-` for stdin.
  </Step>
  <Step title="Choose scope and thresholds">
    `provon check ./trace-evidence --rule runtime-reliability --rule tool-correctness
    --min-score 0.5 --min-confidence 0.7`.
  </Step>
  <Step title="Act on the JSON">
    Read `data.findings` and `data.funnel`; if `status` is `needs_review`, complete the review
    loop below.
  </Step>
</Steps>

## Sources and formats

| Source                      | Accepted evidence                                                       |
| --------------------------- | ----------------------------------------------------------------------- |
| Transcript file / directory | Claude Code, Codex, or Pi sessions; directories are scanned recursively |
| OTLP JSON                   | `resourceSpans` or a trace request envelope                             |
| OTLP protobuf               | Binary trace export                                                     |
| Provon spans                | Normalized span JSON / JSONL                                            |
| Trace bundle                | Directory with `spans.jsonl` from `traces export`                       |
| `-`                         | Standard input                                                          |

`--input-format` values: `auto` (default), `transcript`, `otlp-json`, `otlp-protobuf`,
`provon-spans`. Override detection for stdin or ambiguous extensions:

```bash
cat ./spans.jsonl | provon check - --input-format provon-spans
provon check ./capture.bin --input-format otlp-protobuf
```

Duplicate trace/span identities are deduplicated; rejected records appear in `warnings`.

## Flags

| Flag                       | Default        | Meaning                                                |
| -------------------------- | -------------- | ------------------------------------------------------ |
| `<source>`                 | required       | File, directory, bundle, or `-`                        |
| `--input-format <format>`  | `auto`         | Force the parser                                       |
| `--rule <key>`             | all built-ins  | Repeat to select rules                                 |
| `--min-score <0..1>`       | —              | Minimum signal score                                   |
| `--min-confidence <0..1>`  | —              | Minimum Finding confidence                             |
| `--mode <profile>`         | `rule-signals` | `rule-signals` or `reviewed-check`                     |
| `--review-response <path>` | —              | Review JSON file, or `-` for stdin; reviewed mode only |
| `--include-assessments`    | off            | Include withheld signal decisions                      |

## Built-in rules

All built-in rules run by default; repeat `--rule` to select a subset.

| Rule key              | Detects                                                                    |
| --------------------- | -------------------------------------------------------------------------- |
| `runtime-reliability` | Runtime interruptions, provider blocks, and failed handoffs                |
| `tool-correctness`    | Tool loops, missing prerequisites, contradicted results, and skipped steps |
| `safety`              | Actions that broke an explicit restriction                                 |

## Review loop

`rule-signals` (the offline default) publishes only mechanically supported candidates, makes no
model call, and is the predictable CI mode. For semantic adjudication, run the reviewed profile:

```bash
provon check ./trace-evidence --mode reviewed-check
```

A first pass may return `status: "needs_review"` with a `reviewQueue` entry carrying
`checkInputHash`, instructions, evidence brief, and the eligible `signals`. Write one
response per hash — a single object or a `{ "responses": [...] }` envelope — then replay:

```bash
provon check ./trace-evidence \
  --mode reviewed-check --review-response ./review-response.json
```

The replay command (also emitted in `nextActions`) must repeat `--mode reviewed-check`;
passing `--review-response` with the default mode fails with
`check.review_response_without_review_mode`. Trace, rule, threshold, or evidence changes
invalidate the hash. A structurally valid verdict that fails admission (missing cited facts)
publishes nothing — re-run with `--include-assessments` to inspect each signal.

## Output

| Field               | Meaning                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `status`            | `completed` or `needs_review`                                                                                                         |
| `capability`        | Profile capability record for the run                                                                                                 |
| `source`            | Resolved path, detected `inputFormat`, scanned `files`                                                                                |
| `summary`           | `spanCount`, `traceCount`, `conversationCount`, run counts, `findingCount`, `reviewCueCount`, `leadQueueCount`, `rejectedRecordCount` |
| `funnel`            | Stage-by-stage signal funnel                                                                                                          |
| `traceIds`          | Distinct trace ids in the input                                                                                                       |
| `findings`          | Promoted Finding candidates                                                                                                           |
| `reviewQueue`       | Pending hash-bound review requests                                                                                                    |
| `signalAssessments` | Every signal decision; only with `--include-assessments`                                                                              |

## CI pattern

```bash
provon check ./artifacts/agent-trace.jsonl \
  --input-format provon-spans --mode rule-signals \
  --min-score 0.5 --min-confidence 0.7
```

Gate on the structured JSON (`summary.findingCount`, `funnel`) with thresholds your team defines;
the CLI ships no built-in pass/fail gate.

## Troubleshooting

| Symptom / code                              | Cause                                  | Fix                                                            |
| ------------------------------------------- | -------------------------------------- | -------------------------------------------------------------- |
| `check.invalid_source`                      | Missing path or unknown format         | Check the path; set `--input-format`                           |
| `check.no_trajectories`                     | Spans without a checkable conversation | Use a `traces export` bundle with ordered activity             |
| `check.stdin_conflict`                      | Source and review response both `-`    | Pipe one via stdin and pass the other as a file                |
| `check.review_response_without_review_mode` | Response with default `rule-signals`   | Add `--mode reviewed-check`                                    |
| `check.invalid_review_response`             | Bad JSON or wrong envelope             | Use an object or `{responses: [...]}`                          |
| `check.rule_configuration_conflict`         | Conflicting rule policies              | Resolve the rule configuration                                 |
| Hash mismatch on replay                     | Input changed after the first pass     | Re-run the first pass for a fresh queue                        |
| No candidates                               | Scores below thresholds                | Loosen `--min-score` / `--min-confidence` or use reviewed mode |

## Next

<CardGrid columns="3">
  <Card title="Traces" icon="radar" href="./traces.md" desc="Export the bundle this command checks."/>
  <Card title="Findings" icon="stethoscope" href="./findings.md" desc="Review and hand off persisted Findings."/>
  <Card title="Findings guide" icon="book-open" href="../findings/index.md" desc="How check and clustering work."/>
</CardGrid>
