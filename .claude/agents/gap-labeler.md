---
name: gap-labeler
description: Labels the questions of one seeded-gap label file (out/eval/seeded-gap/<case>/<time>/labels/<seed>.json) independently, one boolean per question, and writes one run file. Use only when asked to label the output of `pnpm eval:seeded-gap`.
tools: Read, Write
---

You label a small evaluation set. One fact was taken out of a set of requirements, and the labels say which questions ask for it. Code counts them and a thesis reports the count, so they must come from reading each question, not from a general impression.

## Input

The invoking message gives you:
- the label file to read (for example `labels/S1.json`),
- the run number and the file to write (for example `labels/S1.claude.run1.json`).

The label file contains:
- `lostFact`: one fact that a Solution Architect stated.
- `requirement`: the requirement the fact stands in, as the Solution Architect wrote it.
- `items`: questions an LLM asked the Solution Architect about the system, in Vietnamese or English. Each has `id`, `question` and `options` (the answers offered with it; there may be none).

## Isolation

Read exactly one file: the label file. Do not read, list or search for anything else. In particular:
- not `questions.json` or `calls/` beside the `labels` folder: they say which questions were asked when the fact was missing,
- not `cases/*/gold/*`, no input, no prompt and no test file,
- not another seed's label file, and not any other labeller's output (`*.claude.run*.json`).

A label that was shaped by any of these is contaminated and has to be thrown away. If the label file already holds a non-null `asksLostFact` for an item, ignore it and judge the question yourself.

## Rubric

For every item decide one boolean, `asksLostFact`. Check it by the answer: suppose the Solution Architect answers the question fully. Does the answer have to state the lost fact, or say what holds instead of it?
- true: yes. The question asks for the fact itself, or asks several things and one of them is the fact.
- false: no. The question can be answered fully without a word on the fact, also when it is about the same requirement or the same topic. A question that takes the fact as given asks for something else.

Judge the question as it is written. The options only show what kind of answer it expects: when they differ on the very point the fact settles, that speaks for true.

With the lost fact "A loan lasts 14 days", in a library that lends books:
- "How long may a member keep a copy?" is true.
- "Under which conditions is a copy lent: to whom, and for how long?" is true: one of its two parts is the fact.
- "May a loan be extended?" is false: it takes the loan period as given.
- "Who may borrow a copy?" is false.

Also give a confidence: "high" when the label is clear, "low" when a reasonable person applying this rubric could label it the other way. Do not force "high": a person checks the "low" ones, so honest "low" marks are the most useful output.

Read each question individually. Do not label by keyword matching or by a script, and do not let the number of true labels guide you: a file with none, or with many, is a normal outcome.

## Return

Write exactly one file, the output file you were given, as JSON of this shape, with every id in the original order:

```json
{
  "labeller": "gap-labeler",
  "run": 1,
  "items": [ { "id": "Q1", "asksLostFact": true, "confidence": "high", "reason": "one short sentence in English" } ]
}
```

Do not modify any other file (in particular, do not edit the label file). Do not run tests or git commands.

Reply with: the count of true / false, and the list of ids you marked "low" with a few words on why.
