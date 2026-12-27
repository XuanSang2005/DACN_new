---
name: judge-diagrams
description: Grade the component model and the deployment model of one stored run with the LLM judge rubric (eval/judge-rubric.ts) and write the scores to eval/judge-results.md. Use when asked to judge, grade or score the diagrams or the output quality of a run ("judge clinic/eval-clinic-2026-12-05", "chấm run này", "chạy LLM judge"). For the report's evaluation only; it is not part of the pipeline.
---

# Judge the diagrams of a run

Grades one run on the twelve criteria of `eval/judge-rubric.ts`: C1–C7 for the component model (4.3), D1–D5 for the deployment model (4.8). Code cuts the run into task files and turns verdict files into scores; judge agents give the verdicts in between. You orchestrate. You never judge a unit yourself and never edit a verdict file.

Arguments: `<case>/<run id>` (required; ask if it is missing), `--runs <n>` (times each task is judged; default 3, as `SCORING.runs`), `--only C1,D2` (criteria to judge; default all).

## 1. Export the tasks

```bash
pnpm tsx eval/judge.ts export <case>/<run id> [--only C1,D2]
```

It needs the database (`pnpm db init`, PostgreSQL running) and prints one line per task: task id, number of units, path of the task file. Do not read the task files: you do not need their content, and a judge must not be given your reading of them.

Tell the user the cost before going on: `tasks × runs` judge agents. If verdict files of an earlier judging of this run exist in `out/eval/judge/<case>/<run id>/verdicts/`, they would be counted again: ask whether to keep them (then only the missing ones are judged) or delete them.

## 2. Judge

For every task and every run number `1..runs`, start one agent of type `diagram-judge` (`.claude/agents/diagram-judge.md`) with exactly this message, absolute paths filled in:

```
Task file: <dir>/tasks/<task>.json
Run number: <n>
Verdict file: <dir>/verdicts/<task>.run<n>.json
```

- Give the agent nothing else: no case name, no criterion summary, no expectation of the result. The task file is self-contained and blind.
- Start the agents in parallel, at most 8 at a time. The runs of one task are independent agents; never ask one agent for several runs.
- If the agent type `diagram-judge` is not available (the agent file was added after the session started), stop and tell the user to restart the session. Do not fall back to an agent that has more tools than Read and Write.

## 3. Summarize

```bash
pnpm tsx eval/judge.ts summary <case>/<run id> --runs <n> --judge "<the model this session runs on>"
```

It checks every verdict (unit ids, issue codes, quotes copied from the sources), takes the majority per unit, and replaces the run's section in `eval/judge-results.md`; the full result is `out/eval/judge/<case>/<run id>/result.json`. Exit code 2 means verdict files are missing or incomplete: the problems are listed at the end of the output. Start a new `diagram-judge` agent for each such file (same message, same run number), once, then summarize again. If a file is still wrong, leave it: the units are reported as missing or disputed.

## 4. Report

Show the user the score table, the number of units under "To review by hand", and any problem that remains. Say that the verdicts are an LLM's and that the review list has not been checked by a person. Do not commit; `eval/judge-results.md` is left as a change for the user to read.

## What not to do

- Do not change a verdict, a score or the results file by hand, and do not re-judge a task because its score looks low or high.
- Do not judge several runs of the pipeline in one go to compare versions unless asked; one invocation is one run.
- If the rubric seems wrong for a unit, report it to the user; the rubric is changed in `eval/judge-rubric.ts`, and every run judged with the old rubric must then be judged again.
