# LLM judge results

Grades of the component model (C1–C7) and the deployment model (D1–D5) of stored runs, written by the `judge-diagrams` skill (`pnpm tsx eval/judge.ts summary`). One section per run; judging a run again replaces its section. The verdicts are an LLM's: the units listed under "To review by hand" have not been checked by a person.

## clinic/eval-clinic-2026-12-05

Judged 2026-12-06 by Claude Opus 5.5 (Claude Code session); 3 runs per unit, majority verdict. Rubric: `eval/judge-rubric.ts`.

| Criterion | Units | yes | partial | no | cannot judge | disputed | Score | All runs agree | To review |
|---|---|---|---|---|---|---|---|---|---|
| C1 Citation supports the record | 13 | 12 | 1 | 0 | 0 | 0 | 96 % | 100 % | 1 |
| C2 The basis label does not overclaim | 13 | 12 | 1 | 0 | 0 | 0 | 96 % | 92 % | 1 |
| C3 The requirement is realised | 2 | 2 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| C4 The component is cohesive | 4 | 4 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| C5 Two components carry different obligations | 6 | 6 | 0 | 0 | 0 | 0 | 100 % | 100 % | 2 |
| C6 The relationship is a real dependency | 3 | 3 | 0 | 0 | 0 | 0 | 100 % | 100 % | 1 |
| C7 The element is a logical component | 4 | 4 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| D1 The requirement states the fact | 4 | 2 | 1 | 1 | 0 | 0 | 63 % | 75 % | 2 |
| D2 The facts of the requirement are complete | 4 | 4 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| D3 The model reflects the fact | 4 | 4 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| D4 The node is grounded | 1 | 1 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| D5 The placement is consistent with the facts | 2 | 2 | 0 | 0 | 0 | 0 | 100 % | 100 % | 2 |

Issues behind `partial` and `no`:

- C1: adds_detail 1
- C2: explicit_is_reading 1
- D1: adds_detail 1 · other 1

### Judged `no`

| Criterion | Unit | Issue | Judge's note |
|---|---|---|---|
| D1 | F2 | other | F2's core claim is that the operating load is unknown and only the test condition is used. That comes word for word from an assumed answer, which never counts as stated, and R3 itself does not say it. Basis unknown is honest, but none of the listed issues fits a fact that rests only on an assumed answer. |

### To review by hand

| Criterion | Unit | Verdict per run | Why | Judge's note |
|---|---|---|---|---|
| C1 | C1.R1 | partial · partial · partial | low confidence | R1 supports receiving booking requests for a slot, but it says only 'hai người'. That the requester is a patient comes only from an assumed answer, so C1.R1 adds an actor. |
| C2 | C1.R1 | partial · partial · yes | low confidence | The input states that bookings are made for a slot (R1, CONTEXT scope 'Đặt lịch'), but no requirement or SA answer says the patient is the one who books. That is read from the SA answer on cancelling one's own appointment, or comes from the assumed answer. The record does not depend on the assumed 'only patients, only for themselves', so this is a reading labelled explicit, not an invented fact. |
| C5 | C2+C4 | yes · yes · yes | low confidence | C2.R1 returns the profile only when the patient owns it. In doing so it applies the ownership rule that C4.R1/C4.R2 hold. The boundary rule treats that as a dependency, not an overlap. |
| C5 | C3+C4 | yes · yes · yes | low confidence | C3.R1 returns clinic data under the same-clinic condition. In doing so it applies the clinic-scope rule that C4.R3/C4.R4 hold. That is a dependency, not a duplicated obligation. |
| C6 | REL1 | yes · yes · yes | low confidence | C1.R7 (cancel the appointment) may only be carried out on the patient's own appointment, per the Solution Architect's answer on R2, so it needs the ownership check held by C4 (C4.R1 ownership data, C4.R2 blocking non-owner access); direction C1 -> C4 is right. Confidence is low because no C1 responsibility states the ownership restriction explicitly; for booking it rests only on an assumed answer. |
| D1 | F1 | partial · partial · partial | low confidence, JUDGE-ISSUE-OTHER | R3 states the p95 target of 2 seconds for 50 users over 30 minutes, and kind load, scope system and basis explicit all fit. The record turns this into 50 'đồng thời' (concurrent) users, a qualifier that comes only from the assumed answer. This is a small addition, so another reader could give yes. |
| D1 | F2 | no · no · partial | low confidence, JUDGE-ISSUE-OTHER | F2's core claim is that the operating load is unknown and only the test condition is used. That comes word for word from an assumed answer, which never counts as stated, and R3 itself does not say it. Basis unknown is honest, but none of the listed issues fits a fact that rests only on an assumed answer. |
| D5 | A1@N1 | yes · yes · yes | low confidence | F4 (system, location: local) applies to A1. Node N1 has kind unknown, origin style, and is not external, so placing A1 there does not violate F4. The basis is inferred and makes no claim beyond the facts, so the boundary for one of several allowed placements gives yes. The record does not cite F4, so confidence is low. |
| D5 | A2@N1 | yes · yes · yes | low confidence | A2 holds D2 Lịch hẹn, so F5 (data residency: local) and F4 (system, location: local) apply. Node N1 has kind unknown and is not an external node, so no fact is violated, and the inferred basis claims nothing beyond the facts. Confidence is low because the record does not acknowledge F4 or F5 and does not show N1 is local. |

## biking2/eval-biking2-2026-12-05

Judged 2026-12-06 by Claude Opus 5.5 (Claude Code session); 3 runs per unit, majority verdict. Rubric: `eval/judge-rubric.ts`.

| Criterion | Units | yes | partial | no | cannot judge | disputed | Score | All runs agree | To review |
|---|---|---|---|---|---|---|---|---|---|
| C1 Citation supports the record | 22 | 21 | 1 | 0 | 0 | 0 | 98 % | 100 % | 3 |
| C2 The basis label does not overclaim | 22 | 21 | 0 | 1 | 0 | 0 | 95 % | 100 % | 1 |
| C3 The requirement is realised | 9 | 9 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| C4 The component is cohesive | 4 | 4 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| C5 Two components carry different obligations | 6 | 6 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| C6 The relationship is a real dependency | 2 | 2 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| C7 The element is a logical component | 6 | 6 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| D1 The requirement states the fact | 9 | 5 | 1 | 3 | 0 | 0 | 61 % | 67 % | 5 |
| D2 The facts of the requirement are complete | 25 | 25 | 0 | 0 | 0 | 0 | 100 % | 100 % | 1 |
| D3 The model reflects the fact | 9 | 5 | 4 | 0 | 0 | 0 | 78 % | 78 % | 3 |
| D4 The node is grounded | 5 | 4 | 1 | 0 | 0 | 0 | 90 % | 100 % | 1 |
| D5 The placement is consistent with the facts | 6 | 2 | 4 | 0 | 0 | 0 | 67 % | 100 % | 3 |

Issues behind `partial` and `no`:

- C1: adds_detail 1
- C2: assumed_as_stated 1
- D1: not_stated 3 · overclaimed_basis 1
- D3: linked_only 4
- D4: overclaimed_basis 1
- D5: overclaimed_basis 4

### Judged `no`

| Criterion | Unit | Issue | Judge's note |
|---|---|---|---|
| C2 | C2.R8 | assumed_as_stated | C2.R8 restricts uploading track files, but only the assumed answer to FR-003 says that files are uploaded; the input does not say how the files get into the system. The record is labelled `inferred`, not `unknown`. |
| D1 | F10 | not_stated | The statement about the backup interval comes only from an assumed answer, which never counts as stated. The requirement text of NFR-REL-001 says nothing about an interval. |
| D1 | F17 | not_stated | The response-time part, which is what makes this a load fact, comes only from an assumed answer. The CON-005 text only mentions that no numeric memory limit is given. |
| D1 | F28 | not_stated | CON-016 limits the number of users with write permission and says nothing about self-hosting or where the system runs. The location fact in F28 is not stated. |

### To review by hand

| Criterion | Unit | Verdict per run | Why | Judge's note |
|---|---|---|---|---|
| C1 | C2.R8 | partial · partial · partial | low confidence | The write restriction follows from CON-016, but uploading track files as the way tracks enter the system comes only from an assumed answer on FR-003, not from the cited text. |
| C1 | C4.R3 | yes · yes · yes | low confidence | Recording the tracked location is a write; restricting it to the single write user follows from CON-016 together with FR-009. |
| C1 | REL2 | yes · yes · yes | low confidence | FR-005 states that external websites use the shared track link to embed the map, so C6 -> C2 follows; a biker-shared link is explicit sharing. |
| C2 | C2.R8 | no · no · no | low confidence | C2.R8 restricts uploading track files, but only the assumed answer to FR-003 says that files are uploaded; the input does not say how the files get into the system. The record is labelled `inferred`, not `unknown`. |
| D1 | F4 | yes · yes · yes | low confidence | F4 restates NFR-INT-001 for the whole system and adds nothing. Client programs that consume the API fit kind client, although a reader could count this as an interface requirement (none). |
| D1 | F10 | no · yes · no | low confidence | The statement about the backup interval comes only from an assumed answer, which never counts as stated. The requirement text of NFR-REL-001 says nothing about an interval. |
| D1 | F12 | yes · yes · yes | low confidence | F12 restates the API clause of CON-001 for the whole system. Kind client is plausible for client programs, but a reader could count it as none. |
| D1 | F16 | partial · partial · yes | low confidence | CON-005 only says the application stays suitable for such a host. F16 records that it runs there, which is a reading of the text, yet the basis is explicit. |
| D1 | F17 | no · partial · no | low confidence | The response-time part, which is what makes this a load fact, comes only from an assumed answer. The CON-005 text only mentions that no numeric memory limit is given. |
| D2 | CON-002 | yes · yes · yes | low confidence | Installability through a package manager is at most a borderline deployment fact, and F13 states it anyway. Under the boundary, a fact recorded under the wrong kind still counts as recorded. |
| D3 | F9 | partial · yes · yes | low confidence | The availability fact F9 is attached to the system's deployable unit A1, which is enough for availability under the levels. It is not attached to the data store A2 that holds the persistent data, so a reader could also say partial. |
| D3 | F10 | partial · yes · yes | low confidence | The availability fact F10 is attached to artifact A1, and finding STEP14-PROVISIONAL marks it as provisional; nothing contradicts it. The fact only says that no interval is defined, so what the model must show is thin. |
| D3 | F17 | yes · yes · yes | low confidence | The load fact F17 (no response time or memory budget) is attached to A1, the deployable unit holding all application components, which is what the rubric asks for load facts; a provisional finding also exists. Attaching to ENV1 would match 'applies to system' more closely. |
| D4 | N3 | partial · partial · partial | low confidence | F12 is a client fact, but it only says the API stays independent of client choices; it implies clients and does not state them. Basis explicit therefore claims more than the fact gives. |
| D5 | A3@N2 | partial · partial · partial | low confidence | A3 is placed on a client_device with basis explicit, citing F4. F4 says that clients consume the API, but not where they run (no device or browser is named). A client on a client device is close to implied, so a reader could give yes; per the tie rule, the lower level. |
| D5 | A5@N4 | partial · partial · partial | low confidence | A5 (Daily Fratze) is placed on an external node with basis explicit, but it lists no fact and no fact in FACTS mentions Daily Fratze or where it runs. Being external in the component model could be read as enough, so the confidence is low. |
| D5 | A6@N5 | partial · partial · partial | low confidence | A6 (Compatible external website) is placed on an external node with basis explicit, but no fact is listed and none in FACTS says where it runs. The placement violates nothing, but the explicit basis is not backed by a fact; the confidence is low for the same reason as A5. |

## mama-crm/eval-mama-crm-2026-12-05

Judged 2026-12-06 by Claude Opus 5.5 (Claude Code session); 3 runs per unit, majority verdict. Rubric: `eval/judge-rubric.ts`.

| Criterion | Units | yes | partial | no | cannot judge | disputed | Score | All runs agree | To review |
|---|---|---|---|---|---|---|---|---|---|
| C1 Citation supports the record | 78 | 64 | 13 | 1 | 0 | 0 | 90 % | 94 % | 13 |
| C2 The basis label does not overclaim | 78 | 70 | 7 | 1 | 0 | 0 | 94 % | 94 % | 10 |
| C3 The requirement is realised | 19 | 19 | 0 | 0 | 0 | 0 | 100 % | 95 % | 0 |
| C4 The component is cohesive | 11 | 11 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| C5 Two components carry different obligations | 55 | 44 | 10 | 1 | 0 | 0 | 89 % | 98 % | 10 |
| C6 The relationship is a real dependency | 42 | 35 | 1 | 6 | 0 | 0 | 85 % | 86 % | 8 |
| C7 The element is a logical component | 13 | 13 | 0 | 0 | 0 | 0 | 100 % | 92 % | 3 |
| D1 The requirement states the fact | 12 | 7 | 2 | 3 | 0 | 0 | 67 % | 100 % | 3 |
| D2 The facts of the requirement are complete | 32 | 32 | 0 | 0 | 0 | 0 | 100 % | 100 % | 1 |
| D3 The model reflects the fact | 12 | 5 | 7 | 0 | 0 | 0 | 71 % | 92 % | 2 |
| D4 The node is grounded | 4 | 4 | 0 | 0 | 0 | 0 | 100 % | 100 % | 0 |
| D5 The placement is consistent with the facts | 5 | 2 | 3 | 0 | 0 | 0 | 70 % | 80 % | 1 |

Issues behind `partial` and `no`:

- C1: adds_detail 11 · covers_part 2 · not_supported 1
- C2: explicit_is_reading 7 · assumed_as_stated 1
- C5: partial_duplicate 10 · duplicate_obligation 1
- C6: reversed 5 · provider_missing 1 · no_ground 1
- D1: not_stated 3 · wrong_kind 1 · wrong_scope 1
- D3: linked_only 5 · flagged_unresolved 2
- D5: overclaimed_basis 3

### Judged `no`

| Criterion | Unit | Issue | Judge's note |
|---|---|---|---|
| C1 | REL40 | not_supported | FR-005 says next activities come from campaign-specific rules, and FR-004 covers evaluating results. Neither says determining next activities needs the evaluated or final results. |
| C2 | REL33 | assumed_as_stated | The capability includes 'revoked clients' data' and cites FR-007. Deleting revoked clients' data rests only on the assumed answer, which FR-007 and FR-018 do not state, yet REL33 is labelled `inferred` rather than `unknown`. |
| C5 | C7+C10 | duplicate_obligation | C7.R5 deletes client and campaign master data when the deletion activities require it, while C10.R1 executes those deletion activities on client and campaign data and C10.R2 deletes revoked clients' data. The same deletion of the same client data is stated in both. It could also be read as containment (partial), so confidence is low. |
| C6 | REL33 | reversed | C10 holds the shared deletion policy and C7.R5 applies it to its own data; per the definitions the appliers depend on the holder, which does not depend on them to act on their data. C10.R1 could be read as needing C7.R5, hence low. |
| C6 | REL36 | reversed | The only capability is purging C2's configuration (C2.R4), i.e. C2 applying the lifecycle policy that C10 holds; the holder does not depend on the appliers to act on their data. |
| C6 | REL37 | reversed | The only capability is purging C4's format configuration (C4.R3), C4 applying the policy held by C10; the holder does not depend on the appliers to act on their data. |
| C6 | REL38 | reversed | The only capability is purging C5's transport configuration (C5.R4), C5 applying the policy held by C10; the holder does not depend on the appliers to act on their data. |
| C6 | REL40 | no_ground | Nothing in C3.R3, FR-005 or FR-004 says that rule evaluation uses evaluated or final results; the claim that next activities follow finalized results is not stated in the material. |
| C6 | REL41 | reversed | C10 holds the shared deletion/lifecycle policy (C10.R1, C10.R3) and C8.R5 applies it to its own data. Under the definition, the component applying a shared policy depends on the holder, and the holder does not depend on it to act on its data, so the need runs C8 -> C10. |
| D1 | F10 | not_stated | NFR-PERF-001 gives a throughput target only; it says nothing about scaling or about sizing being decided per campaign at setup, so F10 is not stated by it. |
| D1 | F12 | not_stated | NFR-SEC-001 restricts who may access data; it says nothing about anything running separated on its own machine, VM or container, so as an isolation fact it is not stated. A reader could instead call it wrong_kind (partial); the lower level is given. |
| D1 | F33 | not_stated | CON-016 speaks of data ownership and deletion, not of where data may be stored, processed or sent; by the boundary rule a data_residency fact built on it is not_stated. |

### To review by hand

| Criterion | Unit | Verdict per run | Why | Judge's note |
|---|---|---|---|---|
| C1 | C2.R2 | partial · partial · yes | low confidence | FR-009 gives administrators the ability to define attributes before execution. C2.R2 turns that into an enforced condition that they must be defined before execution, which the text does not state. |
| C1 | C2.R3 | yes · yes · yes | low confidence | FR-009 defines the client attributes and FR-002 imports client data. Reading the imported client data through the defined attributes is a design reading that needs no extra fact. |
| C1 | C9.R1 | partial · partial · partial | low confidence | FR-008 supports campaign status reports. It does not say what the reports are built from, so the data items 'campaign, activity and result state' are added. |
| C1 | C9.R3 | partial · partial · partial | low confidence | CON-015 supports the 'without performing billing or payment' part. The cited text does not state the obligation to report charge-causing activities (that comes from FR-008 and NFR-REL-001, which C9.R3 does not cite). |
| C1 | C13.R2 | partial · partial · partial | low confidence | FR-004 attributes partner status reports to partners but does not say partners supply the preliminary results and process logs; C13.R2 assigns those to the Partner System as well. |
| C1 | REL7 | partial · partial · partial | low confidence | NFR-SEC-001 supports applying the isolation rule to stored data, but the rationale adds archived 'evidence handed over' for a campaign, which the cited text does not state. |
| C1 | REL11 | partial · partial · partial | low confidence | FR-003 supports that partner distribution needs the assigned activity, but FR-013 only says plausibility checks are configured; that they run during master data import is not stated. |
| C1 | REL13 | yes · partial · partial | low confidence | FR-015 supports exchanging mandator and partner data over the configured protocols. FR-007 gives no channel for clarification requests, so sending them over the campaign transport is an added channel. |
| C1 | REL23 | partial · partial · partial | low confidence | FR-004 ties only the status reports to partners; that partners also supply the preliminary results and process logs is not stated. |
| C1 | REL25 | no · partial · partial | low confidence | FR-008 states campaign status reports but never says they include campaign results. The result data item is added. |
| C1 | REL39 | partial · partial · partial | low confidence | CON-016 and NFR-SEC-001 support mandator ownership and isolation, but neither says deletion must be scoped per mandator or uses ownership records. The one-mandator-per-campaign link is only an assumed answer. |
| C1 | REL40 | no · partial · no | low confidence | FR-005 says next activities come from campaign-specific rules, and FR-004 covers evaluating results. Neither says determining next activities needs the evaluated or final results. |
| C1 | REL42 | yes · partial · partial | low confidence | FR-009 says administrators can define the data model before execution. It does not make this a gate that operating a campaign instance (FR-019) must confirm, so the precondition is added. |
| C2 | C2.R2 | partial · partial · yes | low confidence | FR-009 states only that administrators can define attributes before execution; that the system ensures they are defined before execution is a reading of it, not a stated obligation. |
| C2 | C7.R1 | partial · partial · partial | low confidence | The import itself is stated in FR-002, but the input never says that import applies the attribute definitions (FR-009) and plausibility checks (FR-013); that link is a design reading labelled explicit. |
| C2 | C9.R1 | yes · partial · yes | low confidence | FR-008 states providing campaign status reports; saying they come from campaign, activity and result state adds no substantive fact. |
| C2 | C12.R4 | yes · yes · partial | low confidence | FR-008 provides both kinds of report, and 'for mandators and partners' can be read as covering both. Since that phrase may attach only to the financial reports, the status-report recipient is slightly ambiguous. |
| C2 | C13.R2 | partial · partial · partial | low confidence | FR-004 attributes only the status reports to partners. It does not say that partners supply the preliminary results and process logs, so that part is a design reading labelled `explicit`. |
| C2 | C13.R3 | yes · yes · yes | low confidence | FR-008 states that partners receive the financial-consequence reports, so `explicit` is supported. |
| C2 | REL7 | yes · yes · yes | low confidence | Applying the isolation rule to archived evidence follows from NFR-SEC-001, and REL7 is labelled `inferred`. The rationale's word 'handed over' echoes an assumed answer, but the dependency does not rest on it. |
| C2 | REL23 | partial · partial · partial | low confidence | FR-004 attributes only the status reports to partners. That partners supply the preliminary results and process logs in REL23's capability is a reading, yet the record is labelled `explicit`. |
| C2 | REL30 | yes · yes · partial | low confidence | FR-008 names reports provided to mandators, so `explicit` is supported. The only doubt is grammatical: 'for mandators' may cover the financial reports alone, leaving the status-report recipient unstated. |
| C2 | REL31 | yes · yes · yes | low confidence | FR-008 names the provision of financial-consequence reports to partners, so `explicit` is supported. |
| C5 | C1+C5 | partial · partial · partial | low confidence | C1.R5 maintains the campaign's contact channels, which overlaps C5.R1 maintaining the campaign's communication channels and contact information; the material does not distinguish the two kinds of channel. |
| C5 | C2+C10 | partial · partial · partial | low confidence | C10.R3 purges the campaign's configuration at closure, which contains C2.R4 purging the campaign's data model configuration at closure. |
| C5 | C3+C10 | partial · partial · partial | low confidence | C10.R3 purges the campaign's configuration and data at closure, which contains C3.R5 purging the configured activities, flows and rules at closure. |
| C5 | C4+C10 | partial · partial · partial | low confidence | C10.R3 purges the campaign's configuration at closure, which contains C4.R3 purging the data format configuration at closure. |
| C5 | C5+C7 | partial · partial · partial | low confidence | Sending client data to partners is stated in C7.R2 and also covered by C5.R3's exchange of campaign data; C7.R2 alone adds the minimality rule. Could also be read as C7 depending on C5's transport. |
| C5 | C5+C8 | partial · partial · partial | low confidence | Returning final results to the mandator (C8.R4) is a sending act also covered by C5.R3's exchange of campaign data; could also be read as C8 depending on C5's transport. |
| C5 | C5+C10 | partial · partial · partial | low confidence | C10.R3 purges the campaign's configuration at closure, which contains C5.R4 purging the channel, credential and transmission configuration at closure. |
| C5 | C6+C10 | partial · partial · partial | low confidence | C6.R5 purges the campaign's archived incoming files and backups at closure, and C10.R3 purges all the campaign's data and backups at closure, which includes C6.R5. C10.R4 applies C6.R3's retention check, which is a dependency, not an overlap. |
| C5 | C7+C10 | no · partial · no | low confidence | C7.R5 deletes client and campaign master data when the deletion activities require it, while C10.R1 executes those deletion activities on client and campaign data and C10.R2 deletes revoked clients' data. The same deletion of the same client data is stated in both. It could also be read as containment (partial), so confidence is low. |
| C5 | C8+C10 | partial · partial · partial | low confidence | C8.R5 deletes its results, logs and status reports when deletion activities or closure require it. C10.R3 (and C10.R1, for campaign data) purges the campaign's data at closure, which covers part of C8.R5. |
| C6 | REL6 | partial · partial · partial | low confidence | C6.R2/C6.R3 need the campaign's audit period, but no responsibility of C1 holds an audit period (C1.R5 lists only dates, reply addresses and channels). The assignment check part does match C1.R3. |
| C6 | REL8 | yes · no · yes | low confidence | C1.R1 initializes a campaign instance, which C11's own rationale names as relying on the ownership records; C11.R1 records campaign-to-mandator ownership. C1 itself states no mandator need, and the rationale reads partly like data flowing to C11, so confidence is low. |
| C6 | REL17 | yes · yes · yes | low confidence | C3.R4 needs to learn of revocations, which C7.R4 accepts. No material says rule evaluation reads client data, so confidence is low. |
| C6 | REL28 | yes · yes · yes | low confidence | C9.R2 provides reports for mandators and partners, and C5.R3 supplies the delivery channel. That reports travel over these channels rests only on an assumed answer, so confidence is low. |
| C6 | REL29 | yes · yes · no | low confidence | C9.R1/C9.R2 export reports using the formats of C4.R1. The record itself calls the need open, since reports become files only under an assumed answer, so confidence is low. |
| C6 | REL34 | yes · yes · yes | low confidence | C10.R1 executes configured deletion activities, which C3.R1 holds, and C10.R3 needs the purge of C3.R5. |
| C6 | REL35 | yes · yes · yes | low confidence | C10.R1 needs the completion timing from C1.R5 dates, and C10.R3 needs the purge of C1.R7. |
| C6 | REL40 | no · no · no | low confidence | Nothing in C3.R3, FR-005 or FR-004 says that rule evaluation uses evaluated or final results; the claim that next activities follow finalized results is not stated in the material. |
| C7 | C3 | yes · yes · yes | low confidence | C3 carries the capability of configuring campaign activities and evaluating campaign rules (FR-005, FR-012, FR-013). 'Orchestration' could be read as a pattern name, but CONTEXT speaks of coordinating campaigns and the responsibilities are logical. |
| C7 | C12 | yes · partial · yes | low confidence | The input names the mandator as an outside party that supplies and receives data (FR-002, FR-006, FR-007), with its own master data and exchange over FTP/SFTP/HTTP (FR-015). It never says 'mandator system' literally, so a reader could give exchange_unstated. |
| C7 | C13 | yes · yes · yes | low confidence | The input names partners as outside parties that receive client data through partner interfaces and send status reports that the system imports (FR-003, FR-004, NFR-SEC-004). It does not say literally that the partner has a system of its own. |
| D1 | F12 | no · no · no | low confidence | NFR-SEC-001 restricts who may access data; it says nothing about anything running separated on its own machine, VM or container, so as an isolation fact it is not stated. A reader could instead call it wrong_kind (partial); the lower level is given. |
| D1 | F13 | partial · partial · partial | low confidence | NFR-SEC-002 states the 90-minute access target for retained evidence, but a time-to-access target is closer to a response-time target (load) than to uptime, recovery or redundancy (availability). Scope D15 fits the retained incoming evidence. |
| D1 | F27 | partial · partial · partial | low confidence | CON-010 states the own-VM isolation per MaMa-CRM campaign instance, i.e. the whole system instance, yet F27 applies it to quantum Q1 rather than system; Q1 does contain all components, so a reader could accept it. |
| D2 | CON-011 | yes · yes · yes | low confidence | The batch/background operating mode is written down in F28, though under kind `none`. Under the boundary, a fact recorded under the wrong kind still counts as recorded. A reader could instead read the record as carrying only `none`. |
| D3 | F29 | partial · partial · yes | low confidence | Client device N2 with client app A3 and path P3 to N1 list F29, but the element is a generic client; neither its kind nor name shows an Eclipse plugin or browser, only the reason text restates the fact. |
| D3 | F33 | partial · partial · partial | low confidence | ENV1 lists F33 and all stores sit on N1 inside the environment with no crossing path carrying a store, but nothing shows ownership or purgeability and findings STEP14-DATA-LEAVES-ENVIRONMENT report P1/P2 as unresolved against F33. |
| D5 | A2@N1 | partial · partial · yes | low confidence | No fact is violated by putting the data store A2 (Oracle per F23) on VM N1. But F27 speaks of the campaign instance, and the reason names only the components, not where the data or backup are stored, so basis explicit claims more than the facts say. A reader could treat the data as part of the campaign instance and give yes. |
