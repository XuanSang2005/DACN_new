# ADR 0003: Questions to the Solution Architect have 3 options; a skipped question proceeds with the recommended option, recorded as an assumption

Status: Accepted · Date: 2026-11-29 · Amended 2026-12-27 and 2026-12-29 (point 6)

## Context

Step 1 (`1-clarify`) asked open-ended questions: 8 on the clinic run, 12 on mama-crm. Every answer had to be typed, and for a question left blank the pipeline continued without that information. The project author wanted ready-made answers to choose from, and runs that do not lack information when a question is skipped.

Report 4.2.2 states: "The platform must not infer these answers from general design knowledge. [...] A timeout or retry limit does not count as an answer or approval", and 4.2.4: "blocked responsibilities are not treated as confirmed".

## Decision

1. **Each step 1 question carries exactly 3 options** proposed by the LLM, which marks one option as **recommended**. The Solution Architect picks an option, or "Other" to write their own answer. Either way the answer is text, so the shape of `answers.json` does not change.
2. **When the Solution Architect skips a question, the pipeline proceeds with the recommended option**, passing it to steps 2–7 as an assumed answer, kept apart from the Solution Architect's answers (`pipeline/answers.ts`).
3. **An automatically chosen option is an assumption, not the Solution Architect's answer.** The question stays in `openQuestions` of `model.json`, with an `assumedAnswer`; the diagram and the review screen still flag the components it touches. So results based on an assumption are not treated as confirmed, as the report asks.
4. **No assumption when uncertain.** Without a valid recommended option, the question stays open as before. An answer to a question worded differently (an `answers.json` written against an earlier step 1) closes no question: the open questions that share a requirement with it list it under `possiblyAnswered`. The assumption is withheld only where it is clear which question the answer settles: a question whose requirements all lie within that answer's and that is the only open one on them (changed 2026-12-05).
5. **Applies to step 1 only.** Questions of steps 6 and 7 get no option and no assumption. They are open questions of the model beside those of step 1, with the components and requirements they are about: `RQ1`, `RQ2`, … from step 7, and the id of the characteristic (`CH…`) from step 6, which is told what is asked already and does not ask it again.
6. **Option 1 is the least answer that agrees with the whole input** (amended 2026-12-27). It adds nothing the input does not name, no link or assignment either; it forbids nothing the input does not forbid (what is left out is not offered, rather than prohibited); it denies nothing the input states or calls optional. Only on who may do something is it strict: the fewest actors, limited to their own records only when the input says whose a record is. A word like "authorised" says who holds a permission; it divides no records among them (added 2026-12-29). The recommended option is the first of these: one that satisfies both statements of a conflict; one the input states or directly implies; option 1.
   Why: option 1 is what gets assumed, and as "the fewest actors, each only on their own records" it added facts nobody had stated, or denied the input. All 10 `mama-crm` runs of 2026-12-27 assumed "only the campaigns explicitly assigned to that administrator", an assignment no requirement names, and 6 a ban on configuration changes during execution. Of 10 `biking2` runs, 2 hid a location the context offers to share, and 6 took 90 percent coverage where 95 satisfies both requirements.

The contract adds `options` and `recommended` (`"1"` to `"3"` or `"none"`; code converts it to an index), with three rules, none blocking: `STEP1-OPTIONS` (fewer than 3), `STEP1-NO-RECOMMENDATION`, `STEP1-OPTIONS-WITHOUT-QUESTION`.

## Deviation from the report

The report does not say that questions have options, and does not let the platform infer answers on its own. The implementation deviates at point 2. This is accepted because the source of the assumption is recorded, it is never recorded as the Solution Architect's answer, and the question stays open until the Solution Architect answers. Chapter 4 of the report needs a paragraph describing this as a "provisional result based on flagged assumptions".

## Consequences

- Steps 2–7 receive the two kinds of answers in separate sections. A record that exists only because of an assumption, or that carries a detail only because of one, has `basis` `unknown`, never `explicit` (an operation of step 2 is judged by its action only). When both kinds shared one section, the assumption "nhân viên tạo slot" (staff create the slots) produced a component with an `explicit` responsibility.
- An assumed answer that only says that something is not offered, not limited or not needed adds nothing to the model, no prohibition either. In 14 of 20 `clinic` and `biking2` runs of 2026-12-27 one had become a responsibility ("Does not allow a submitted odometer reading to be corrected").
- Only the prompt keeps point 6; code cannot check it. One run per case with Claude Sonnet 5.6 (2026-12-29): the two `biking2` cases came out right and no run banned configuration changes, but `mama-crm` still assumed that an administrator may access only the campaigns they are authorized for. With the sentence on such words, none of three more runs of step 1 assumes it, and `clinic` still limits patients to their own appointments.
- Questions with `neededBy: later` are assumed too and show `assumedAnswer` in `openQuestions`, but are not passed to steps 2–7: such an answer (for example a peak load) is a fabricated fact, not used for component modelling.
- The number of open questions on the diagram drops only when the Solution Architect answers, not when an assumption is used.
- Old runs without `options`: the UI shows a free-text answer box, and the pipeline assumes nothing.
