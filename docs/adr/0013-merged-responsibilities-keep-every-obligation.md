# ADR 0013: A merged responsibility keeps every obligation, and a stated rule never merges with an assumption

Status: Accepted · Date: 2026-12-26

## Context

Step 7 merges responsibilities that overlap. The one named in `intoResponsibilityId` stayed unchanged and the other was removed; its mappings were pointed at the one that stayed. The sentence of the one removed was gone.

Read from the 48 stored runs that had a restructure pass (90 different merges):

- in 21 merges a responsibility a requirement states (`explicit`) disappeared into one that is `inferred` or `unknown`; in 32 the one kept did not cite a requirement of the one removed;
- in both `clinic` runs of 2026-12-07 that hit the pass limit, pass 1 merged away the refusal pass 0 had added ("refuse to cancel an appointment that is not confirmed"), and the run ended with that same gap open;
- 14 merges joined a responsibility that rests on an assumed answer (`unknown`) with one that does not, which one `basis` cannot describe (ADR 0003).

An earlier version joined the sources but not the sentences, and a responsibility then cited a requirement its text did not mention (run 2026-11-18T17-03-00-342Z).

## Decision

1. **The LLM writes the merged sentence.** `mergeResponsibilities` carries `text`: what the one that stays says afterwards, stating every obligation of both. It takes the place of `reason`, so the answer has no more fields than before: Claude refuses a larger grammar (`PATCH_LISTS` in `contract.ts`). The reason in the change log is written by code: both sentences and the result.
2. **Code keeps what the sentence leaves out.** An original sentence that shares less than 60 % of its words with the merged one is kept next to it (`STEP7-MERGE-LEFT-OUT`). Several merges into one responsibility share one sentence: the fullest one given. Measured on 24 stored merges rewritten by `qwen3:4b`: a sentence that says both keeps at least 62 % of the words of each; one that drops a side keeps at most 50 % of it.
3. **Text, sources and basis change together.** The one kept cites the requirements of both, and is `explicit` when either was.
4. **A stated rule and an assumption stay apart.** Code turns such a merge into a decline of its issue, with the reason (`STEP7-MERGE-ASSUMPTION`).
5. **A later pass is told what earlier passes changed** (`Changed in earlier passes` in the prompt), and must not undo it.

## Consequences

- A merge can no longer drop an obligation silently. The cost is wording: when the LLM's sentence is poor, a responsibility holds two sentences.
- The 60 % line compares words, not meaning. It catches a dropped sentence, not a sentence that reuses the words and says something else.
- The prompt and schema of step 7 changed, so cached answers of that step do not replay.
- Checked on 2026-12-27 in 27 full runs (Claude Opus 5.5, Opus 5.6 and Sonnet 5.6, each shipped case three times): all 52 patch calls were answered at the first attempt, so the schema is accepted. The 25 merges they made lost no cited requirement and no `explicit` basis, and neither `STEP7-MERGE-LEFT-OUT` nor `STEP7-MERGE-ASSUMPTION` had to step in. All 185 responsibilities step 7 added were still stated in the final models.
