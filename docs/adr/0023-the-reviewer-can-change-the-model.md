# ADR 0023: The reviewer can change the model of a finished run

Status: Accepted · Date: 2026-12-29 · Amends ADR 0002 (point 4: what the reviewer makes is stored in one write), 0003 (a comment answers the questions it names), 0013 and 0015 (a comment is an issue too)

## Context

The Solution Architect could accept or reject the last revision of the loop. The comment of a rejection was stored and reached no step. The only way on was a new run, and the same answers give the same model. On `mama-crm` that takes about 13 minutes and 2.3 US dollars, one restructure pass about 2 minutes and 0.4.

Report 4.3.6 has it otherwise: "Structural feedback returns to step 7 and then steps 5–6" (also PFR-09).

## Decision

1. **The reviewer makes the next revision of the same run.** A run is still built once: a second build of it is refused, as before. Earlier revisions stay with their drawing, their decisions and their later stages; the new one needs its own acceptance before stage 4.5. `revisionSource` (`pipeline/revision-artefacts.ts`) is the one place that knows what made a revision.
2. **By hand, without a model call.** A list of edits is applied whole or not at all, with one finding per edit that does not fit (`STEP9-…`). `explicit` needs a requirement; without one the record is `inferred`. Steps 5 and 6 are carried over by code, and code judges nothing: where one of the responsibilities that carried a requirement is gone, or something a covered scenario rests on, `covered` is taken back and becomes an open issue. Everything else the edits touched keeps its status and is marked as judged before them (`judgedBeforeEdit`).
3. **From a comment, with one pass of step 7** whose only issue is the comment (source `reviewer`, ids `SA1`, `SA2`, …), then the recheck of steps 5 and 6 as in the loop, then the drawing. No further pass. The comment is an instruction of the person who decides: declined only when it contradicts a requirement, asked about only when a business fact is missing. These rules are in the prompt only when there is such an issue, so every other prompt is the same as before and its cached answers replay.
4. **What a comment says is an answer of the Solution Architect** (`pipeline/comment.ts`). Its words go with every call of its pass, every later one, and stages 4.4 and 4.8. A question it names by id is answered by it: it is closed, and what was assumed for it is no longer sent. One it does not name stays open, since code does not guess which one is meant. The scenarios, concerns and mappings it names are judged again.
5. **A pass undoes nothing by accident.** What earlier passes settled, changed and took out was only in the memory of the loop. It is read back from what each pass the model rests on has stored (`pipeline/revision-state.ts`), the reviewer's edits included, so no id is given out twice.
6. **A comment never costs the run.** Its job stores the revision in one write at the end. Until then the summary keeps the one it writes over, and whoever sees the job end without a revision puts that back with the reason (`revisionFailed`, `store/run-end.ts`). Stopped, crashed, no answer in any step, declined, asked about, or not drawn: the run is what it was. One that could not begin does not count against the daily limit (ADR 0022).

## Consequences

- An edit by hand that closes a gap does not close its issue, because nobody has judged it. The issue says so. The next comment has all marked records judged again, and boundaries proposed again when an edit moved an operation.
- Step 7 has no list that rewords a record, and the provider refuses a larger schema (`PATCH_LISTS`). So on a comment the lists that add a responsibility or a dependency may also name one of the model, which is then said anew in place, and what rests on it is judged again. Still only by hand: the name and purpose of a component, the mode of a dependency, removing a responsibility. Nothing changes the actors of an operation, which step 2 wrote. The pass declines such a part, and the review card and the list of revisions say what was not carried out.
- A comment may ask for the merge ADR 0013 refuses a pass, of a stated responsibility with one that rests on an assumption. What is left rests on the assumption.
- Nothing checks an edit by hand against the requirements. Stage 4.4's model review can be asked to.
- A comment costs one call when it is declined or asked about, and two to six when it makes a revision. Sent again after an error it is the same call, so what was answered already replays (unless the run was built with `--fresh`); after an answer it has the next number and is asked anew. What a comment that made no revision asked and answered stays under `9-review/comments/`.
- The evaluation counts the passes of the loop only.
- On a live model (Claude Sonnet 5.6, copies of a `clinic` run, 2026-12-29; README, Evaluation) the same comment ran three times, with 4 calls and 0.15 US dollars each. Until a dependency could be said anew one issue stayed open for it, and until a responsibility could one contradicted the comment. The third run left neither.
