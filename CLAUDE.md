# DACN_new

Đồ án chuyên ngành (HCMUT): **An Automated Platform for Generating UML Component and Deployment Diagrams from Solution Architect Requirements**.
Thiết kế gốc nằm trong report, Chương 3 (input, PFR/PQR) và Chương 4 (4.2, 4.3). Khi code lệch với report, ghi lại lý do; không tự sửa thiết kế.

**Report nằm trong repo: `docs/report.pdf`** (bản `report-quantum-flow-revised.pdf`, 10/11/2026, 41 trang PDF). Đọc mục tương ứng trước khi viết contract của một bước; không đoán thiết kế từ `DACN_old`. Trang PDF = số trang in + 3:

| Mục | Trang PDF |
|---|---|
| 3.2 Input Specification | 14–16 |
| 3.4–3.5 PFR, PQR | 17–19 |
| 4.2 Requirement Analysis and Clarification (bước 1) | 22–24 |
| 4.3 Initial Component Model Construction (bước 2–9, Figure 4.3) | 25–29 |
| Table 4.3, các record của model | 29 |

Đọc bằng tool Read với `pages`, hoặc `pdftotext -layout docs/report.pdf -`. Khi report có bản mới, ghi đè file này và sửa ngày ở dòng trên.

## Mục tiêu hiện tại

Implement đoạn đầu pipeline: từ **structured Solution Architect requirements (JSON)** đến **initial component diagram** (model JSON → PlantUML → SVG) đã qua user review. Tương ứng report 4.2 (S01) và 4.3 (S02).

- Người làm: một mình. Hạn: khoảng 11/12/2026 (1 tháng tính từ 11/11/2026).
- Case `clinic`: nhỏ (5 requirement, tiếng Việt). Dùng cho test code, gold fixture đầy đủ và smoke test.
- Case `mama-crm`: 51 requirement, tiếng Anh, lấy từ dev case-000003 của Architecture KB. Dùng để chạy LLM thật ngay từ bước LLM đầu tiên: đo kích thước output, tỉ lệ record giữ được, chi phí. Nguồn gốc và quy tắc chuyển đổi nằm trong `cases/mama-crm/source.json`.
- Hai case thêm ngày 29/12/2026 từ KB dev, để thử 4.5–4.8 trên hệ nhiều deployable unit: `heldenhelfer` (case-000001, 54 requirement, MIT) và `nfdi4earth` (case-000005, 19 requirement, CC BY 4.0). Chưa chạy LLM, chưa có gold; `metric_priorities` do Claude chọn, chờ người làm đồ án xác nhận. case-000004 (geOrchestra) không đưa vào: GPL-3.0 và chỉ có một deployable unit.
- Không sửa tay `input.json` của case. Architecture KB (`~/Documents/Architecture-KB-Results`) chỉ đọc; reference architecture trong KB là để so sánh, không phải đáp án.
- **Ngoài phạm vi lúc này:** knowledge retrieval (4.4). Integration (4.7, code, `src/steps/13-integration/`) và deployment (4.8, một call LLM đọc fact, `src/steps/14-deployment/`) làm từ 05/12/2026 theo ADR 0007. Quantum (4.5) nằm trong repo từ 03/12/2026: lõi Quantum Studio port sang TypeScript ở `src/steps/11-quantum/`, các vòng review ở `pipeline/quantum-run.ts`, UI ở `web/src/screens/11-quantum/` (ADR 0006); pipeline và UI đi liền mạch từ requirement tới 4.6. Style (4.6) có engine từ 02/12/2026 (`src/steps/12-style/`) và màn hình UI.

Xong khi:

1. `clinic.json` chạy end-to-end ra SVG bằng LLM thật, không cần sửa tay ở giữa.
2. Mỗi component và relationship có source requirement, hoặc được gắn nhãn `inferred` / `unknown`.
3. Vòng clarification hoạt động: hỏi, nhận câu trả lời, chạy lại phần bị ảnh hưởng.
4. Review accept/reject được ghi theo revision; revision cũ không bị ghi đè.
5. Có bảng số liệu trên 5–8 case (xem "Đo").

**Mốc đang làm: Tuần 4 — đo và viết Chương 5.** Đến 05/12/2026 pipeline và UI đi liền mạch 4.2 → 4.8 (4.5 port từ Quantum Studio, ADR 0006; 4.7/4.8, ADR 0007). Đã chạy LLM thật (Claude Opus 5.5) qua trọn 4.2–4.8 trên clinic, mama-crm và biking2 với quyết định review do script đưa ra (`eval/pipeline-carry.ts`); bảng số liệu ở README mục Evaluation (`pnpm tsx eval/compare.ts`). Ngày 29/12/2026 đã chạy lại phiên bản hiện hành bằng Sonnet 5.6, một run mỗi case (`final-sonnet56-<case>-r1`). Sau các run đó đã sửa prompt bước 1 để mama-crm không còn giả định mỗi administrator một nhóm campaign (ADR 0003 điểm 6, thử lại 3 lần bước 1), và cho comment viết lại được dependency và trách nhiệm (ADR 0023; đã thử bằng ba comment với model thật trên bản sao của run clinic). Còn mở: knowledge 4.6 chưa có nguồn chấm privacy, auditability, deployment, và chưa có security cho service_based, modular_monolith (security, data_integrity, interoperability có nguồn từ 29/12/2026, `02_model_A/`); 4.5 ra một quantum trên clinic và mama-crm, còn các quantum của biking2 không phụ thuộc nhau, nên 4.7 chưa có connector để đo; đã có script nhưng chưa chạy (cần API key): `eval:baseline` (một prompt), `eval:seeded-gap` (seed ở `cases/<case>/gold/seeded-gaps.json`, bản nháp); `eval:human-check` không cần key, chờ người chấm; chưa chạy stability mới và các call mới trên Kimi K3. Cập nhật dòng này khi chuyển mốc.

## Bài học từ DACN_old

`DACN_old` (12/10–04/11/2026): khoảng 15,6k dòng source và 16k dòng test Python, gần 900 KB tài liệu thiết kế, 20 bản alpha của S02, 43 thư mục bàn giao. Kết quả: LLM thật chưa qua được bước 2, bước 5–9 chưa viết, không có dòng code nào render PlantUML. Mốc LLM đầu tiên trong repo là 02/11, ba tuần sau khi bắt đầu.

Mỗi dòng dưới đây là một sai lầm đã xảy ra và quy tắc thay thế. Các quy tắc này bắt buộc.

| Đã xảy ra ở DACN_old | Quy tắc ở DACN_new |
|---|---|
| Xây repository, CAS, lock, checkpoint, resume, migration DB trước khi biết LLM làm được bước 2 | **End-to-end trước, hạ tầng sau.** Trước khi có SVG từ `clinic.json`: lưu bằng file JSON, không DB, không lock, không resume |
| Phần lớn mốc ghi "0 inference"; lỗi của LLM được sửa offline rồi không chạy lại | **Viết contract của bước nào thì chạy LLM thật cho bước đó ngay.** Không có mốc nào hoàn thành mà chưa gọi LLM thật |
| Cấm JSON repair, retry, correction loop; một lỗi làm mất cả response hơn 10 nghìn token | **Được normalize, repair theo record và retry có giới hạn.** Raw response vẫn lưu nguyên |
| Bước 2 bắt LLM sinh mô hình quyết định hữu hạn (biến, miền giá trị, scenario); code kiểm overlap, gap, unreachable | **Workflow là mô tả có cấu trúc nhẹ**: các bước, điều kiện và ngoại lệ dạng text, kèm source. Không kiểm tính đầy đủ hình thức |
| Một call sinh toàn bộ một bước; Kimi gộp hai biến vào một object, lặp key | **Output mỗi call nhỏ**, chia theo nhóm. Một quan hệ chỉ khai ở một nơi, code dựng chiều ngược |
| Mỗi lần LLM rớt thì thêm một contract version (v1–v8) và giữ replay cho mọi bản cũ | **Chỉ một contract và một bộ prompt hiện hành.** Lịch sử nằm trong git. Không có code tương thích ngược |
| Canonical schema 126 KB; provider trả HTTP 400 vì schema, phải viết thêm schema compiler | **Schema gửi provider chỉ dùng tập con đơn giản**: object phẳng, array, string, enum có type. Không `oneOf`, `const`, `pattern`, `format` |
| Node `action` thiếu `action_id` thì từ chối cả response, rồi siết schema thêm | Lỗi ở một record thì **cách ly record đó + ghi finding**, phần còn lại đi tiếp |
| Mỗi mốc: build wheel, venv mới, so hash, seal evidence, biên bản audit | **Một mốc = commit nhỏ + test pass.** Không wheel, không seal, không evidence archive, không handoff report |
| Tài liệu thiết kế 40–80 KB cho từng phần trước khi code | Tài liệu chỉ gồm `README.md`, `CONTRIBUTING.md`, `CLAUDE.md`, `docs/adr/*` (mỗi ADR tối đa một trang), và `docs/style-selection-formulas.md` (giải thích công thức của 4.6, tạo theo yêu cầu 02/12/2026), và `eval/judge-results.md` (kết quả LLM judge, do skill `judge-diagrams` ghi, không sửa tay; 06/12/2026); README, CONTRIBUTING, ADR và file giải thích này viết bằng tiếng Anh (29/11/2026). Không tạo file `.md` khác nếu chưa được yêu cầu |
| Code chia theo lớp hạ tầng (H1/H2/H3, store, policy, builders); một lỗi của LLM phải lần qua nhiều module | Code chia theo **bước của pipeline**; một lỗi dẫn về đúng một thư mục bước và một file |

Khi output của LLM rớt, xử lý theo thứ tự: (1) rule này có nên là finding không; (2) normalizer có xử lý được không; (3) bớt field hoặc chia nhỏ call; (4) sửa prompt. Thêm rule, thêm field hay thêm version là lựa chọn cuối cùng và phải có số liệu từ log.

Giữ lại từ DACN_old: LLM đề xuất, code cấp ID và kiểm tham chiếu, người dùng quyết định; lưu raw response; nhãn explicit / unknown; không bịa business fact.

## Ba tầng kiểm tra, ba hậu quả

| Tầng | Kiểm tra | Khi vi phạm |
|---|---|---|
| 0. Hình dạng | Parse được, đúng kiểu, đủ field bắt buộc | Chặn từ gốc bằng structured output; schema nông, ít field |
| 1. Tham chiếu | ID trỏ tới thứ có thật | Code cấp ID; LLM chỉ chọn trong `enum` sinh cho từng call. Còn sót: normalize, không khớp thì bỏ riêng reference đó + ghi finding |
| 2. Ngữ nghĩa, độ đầy đủ | Thiếu mapping, edge không nguồn, trách nhiệm trùng | **Không bao giờ chặn.** Sinh finding có severity, gắn vào record |

- Validate theo **record**, không theo document.
- LLM chỉ đưa **phán đoán** (mô tả, nhóm, chọn trong danh sách). Code suy ra: ID, chiều ngược của quan hệ, revision, danh sách unmapped, coverage.
- **Normalize trước khi validate** (hoa/thường, khoảng trắng, chuỗi đơn → mảng, default cho field tuỳ chọn). Mọi enum có `unknown`.
  Ngoại lệ ở `1-clarify` (`kind`, `neededBy`): `unknown` có trong contract nhưng không nằm trong schema và prompt gửi LLM. Normalize đổi giá trị lạ thành `unknown`, giữ record và sinh warning `STEP1-UNKNOWN-VALUE`.
- Mỗi lần chạy lại, đưa model hiện tại vào context và yêu cầu **patch operations** (add / split / merge / move / update). Không sinh lại từ đầu.
- Chỉ dừng pipeline khi không thể đi tiếp (ví dụ không có component nào). Hết giới hạn repair thì để lại open issue, không coi là hoàn thành.

## Cách làm việc: test từng phần

Mỗi bước là một hàm thuần `(input records) → (output records, findings)`, đọc/ghi JSON ra file.

1. **Gold fixture trước, prompt sau.** Viết tay output mong muốn của từng bước cho clinic case. Record nào viết tay thấy nặng thì contract đang quá nặng.
2. **Test code không gọi LLM**: normalizer, validator, patch applier, renderer chạy trên fixture. TDD. Mỗi output xấu bắt được từ log thành một regression test.
3. **Test từng bước LLM cô lập**: bước N nhận gold fixture của bước N−1, không nhận output sống. Chạy nhiều lần với LLM thật, đo tỉ lệ record giữ được và số finding theo rule.
4. **Record-replay**: cache response theo (prompt hash, input hash) để test phần code phía sau.
5. **Chỉ nối chuỗi** khi từng bước đạt ngưỡng đã đặt trước.

Log mọi LLM call: prompt hash, model, input hash, output, thời gian, token, và vi phạm theo **rule ID**.

## Stack (chốt 11/11/2026)

TypeScript end-to-end, một package. Zod 4 là nguồn duy nhất cho type, validator và JSON Schema gửi LLM (`z.toJSONSchema`). Vitest. Chạy script bằng `tsx`. LLM gọi qua wrapper tự viết trong `src/llm/` tới endpoint OpenAI-compatible; không dùng LangChain hay agent framework. PlantUML jar gọi qua child process. Run lưu trong PostgreSQL bằng driver `pg`, không ORM (chốt 29/11/2026, ADR 0002): bảng `runs` và `artefacts`, truy cập qua `RunStore` ở `src/store/`; `pnpm db init` tạo database. Case (`cases/`), cache LLM (`.cache/`) và artefact của live test và script đo (`out/`) vẫn là file.

LLM: **Kimi K3** (`kimi-k3`) qua endpoint OpenAI-compatible của Moonshot, `response_format` kiểu `json_schema` với `strict: true`. Root của mọi schema là object; danh sách luôn bọc trong một field. Key chỉ nằm trong `.env`, không commit, không ghi vào log hay artefact.

Mọi call đi qua `callStructured` trong `src/llm/structured.ts`. Mức reasoning mặc định khi phát triển là `low` (`LLM_REASONING_EFFORT`; endpoint OpenAI-compatible của Anthropic bỏ qua tham số này, nên mọi run Claude chạy ở mức mặc định `medium` của model, kiểm theo docs ngày 29/12/2026); mỗi bước được ghi đè qua tham số `reasoningEffort`, nhưng chỉ khi có so sánh với gold fixture cho thấy cần. Trần output mặc định 32768 token.

Số đo nền ngày 12/11/2026 (phân loại 51 requirement của `mama-crm`, 6 lần chạy): lần nào cũng đủ 51 record, không id thiếu, lặp hay ngoài enum. JSON thật chỉ khoảng 577 token; reasoning chiếm phần lớn token và thời gian (`low` khoảng 19 giây, `max` 42–54 giây). Giữa hai lần chạy bất kỳ có 88–96% nhãn trùng nhau; 44/51 id ổn định qua mọi lần, 7 id còn lại đều là requirement nằm giữa hai nhãn. Hệ quả: cấu trúc output không phải rủi ro, còn phán đoán trên mục mơ hồ thì dao động, nên kết quả đánh giá phải báo kèm độ ổn định.

Tài khoản Moonshot giới hạn 3 request mỗi phút và một request tại một thời điểm (đo 15/11/2026: call thứ tư trong một phút nhận HTTP 429). Wrapper chờ 20 giây rồi 40 giây khi gặp 429; bước nhiều call phải gọi tuần tự.

UI (chốt 19/11/2026; viết lại theo giao diện Blueprint 29/11/2026): Vite + React + Tailwind CSS v4 trong `web/` (token màu ở `web/src/styles.css`, component chỉ dùng utility class), API Hono trong `src/server/`; pipeline chạy trong child process `run-case --phase clarify|build|revise`, một job một lúc. `pnpm ui` mở tại http://127.0.0.1:8787. UI đi theo cả hành trình của report Figure 4.1 (stage 4.2 → 4.8): stage chưa release hiện có khoá; release một stage thì khai báo ở `web/src/pipeline/stages.ts`. Màn hình new-run nhận input bằng form, file `.json` hoặc JSON dán vào (29/12/2026); form ghi chỗ trống thành `null`/`[]`, luật của step 0 giữ nguyên.

Tài khoản (chốt 29/11/2026, ADR 0004): đăng ký bằng email + mật khẩu hoặc GitHub OAuth, session cookie httpOnly; bảng `users`, `sessions`, `case_owners` và cột `runs.owner_id`. Mỗi user chỉ thấy case và run của mình; năm case trong repo là example dùng chung. Run tạo bằng CLI không có owner (`pnpm user claim <email>`). Server công khai (29/12/2026, ADR 0022): `SIGNUP_CODE` là mã mời cho tài khoản mới, `MAX_RUNS_PER_DAY` và `MAX_RUNS_PER_DAY_TOTAL` giới hạn số run trong 24 giờ, đếm ở bảng `model_uses`; để trống là không giới hạn.

Không thêm: NestJS, Next.js, ORM, công cụ migration, queue, monorepo nhiều package.

## Cấu trúc thư mục

Bản đồ đầy đủ và bảng "Where to fix what" (mục Developer guide) nằm trong `README.md`. Đọc trước khi tạo file mới. Các quy tắc sau là bắt buộc:

- **Mỗi bước một thư mục** `src/steps/<n>-<tên>/`, cùng một bộ file: `contract.ts`, `prompt.ts`, `normalize.ts`, `rules.ts`, `step.ts`, `step.test.ts`, `step.live.test.ts`. Mỗi file một trách nhiệm; không gộp, không thêm file loại khác nếu chưa hỏi.
- **Rule ID có dạng `STEP<n>-<TÊN>`** và chỉ được định nghĩa trong `rules.ts` của bước đó. Finding nào cũng mang rule ID.
- **Các bước không import lẫn nhau.** Chiều import: `contracts` ← `core` ← `llm` ← `steps` ← `pipeline` ← `server`, `cli`. `store/` đứng riêng, chỉ `pipeline/`, `server/` và `cli/` dùng. Chỉ `pipeline/` biết thứ tự bước (`pipeline/run.ts`).
- **UI chia theo màn hình**: mỗi màn hình một thư mục `web/src/screens/<tên>/`, tên trùng với bước (`5-interactions`, ...). Một file một việc, không file nào quá khoảng 150 dòng; thứ dùng chung giữa các màn hình nằm ở `records/`, `layout/` hoặc `ui/`, các màn hình không import lẫn nhau.
- **Mỗi bước ghi đủ artefact** của run dưới path `<bước>/...`: `input.json`, `request.json`, `raw.json`, `normalized.json`, `output.json`, `findings.json`. Không bước nào được bỏ qua việc ghi `raw.json`. Bước ghi vào thư mục được giao (`artefactDir`); với một run đó là thư mục tạm (`store/scratch.ts`), pipeline lưu nó vào bảng `artefacts` sau mỗi bước, giữ nguyên path. Bước không tự gọi database.
- Gold fixture nằm ở `cases/<case>/gold/<bước>.json`; test của bước N đọc gold của bước N−1.
- Khi sửa lỗi, nói rõ file artefact đầu tiên bị sai và file code tương ứng theo bảng trong `README.md`.

## Các bước (report 4.2–4.3)

- [x] `0-input` — Input schema + validation chương trình (PFR-01)
- [x] `1-clarify` — Phân tích nghĩa, phân loại finding, clarification (4.2); mỗi câu hỏi có 3 option và một recommended (ADR 0003, 29/11/2026); câu hỏi component model cần được đánh số trước, câu chỉ cần về sau đứng sau, issue không hỏi đứng cuối (`askingOrder` ở `step.ts`, 29/12/2026)
- [x] `2-workflows` — Actors, actions, workflows, operation–data–rules
- [x] `3-components` — Initial components
- [x] `4-mapping` — Map requirement / acceptance criterion → component
- [x] `5-interactions` — Roles, responsibilities, interactions, scenario walkthrough
- [x] `6-characteristics` — Architectural characteristics ở mức action (không có source thì không đề xuất split)
- [x] `7-restructure` — Patch ops, tối đa 3 vòng 7 → 5–6, dependency cycle là một issue phải trả lời (ADR 0015; bước: một lượt; vòng lặp ở `pipeline/refine.ts`); comment của người review là issue duy nhất của một lượt thêm (`refineOnComment`, ADR 0023)
- [x] `8-render` — Validate model → PlantUML → SVG (code cố định, không LLM)
- [x] `9-review` — User review, accept/reject theo revision (code, không LLM; ghi từ UI qua `pipeline/review-run.ts`); người review còn sửa được model thành revision kế tiếp của cùng run (ADR 0023, 29/12/2026; `pipeline/revise.ts`): bằng tay (code, không LLM; màn hình `web/src/screens/edit-model/`, nháp giữ trong trình duyệt tới khi lưu) hoặc bằng comment (một lượt bước 7 rồi kiểm lại bước 5–6; lời comment tính là câu trả lời của Solution Architect cho câu hỏi mà nó nêu id, `pipeline/comment.ts`). Danh sách revision ở tab Revisions của màn hình kết quả
- [x] `12-style` — Stage 4.6 style selection (report style v0.13, Beta scale, compatibility v4: `pnpm compat:build`, ADR 0010): trọng số w_q,c lấy từ hand-off của 4.5 (system weights = trung bình của các quantum) → S1 gate → S2 book filter → L1 (U_L1 = U_char) → L2 per quantum → bundle, combination plans per level (ADR 0011), L2-V cards, decision. Bỏ S0 (ROC từ H/M/L) và structural fit SF ngày 06/12/2026 (ADR 0009): 4.5 đã cấp trọng số và đã chia quantum theo cấu trúc. Code, không LLM. Input là quantum profile viết tay, hoặc dựng từ một run bằng `pnpm style --run <case>/<run id>` (`pipeline/style-profile.ts`): quantum từ selection đã confirm ở stage 4.5 (`11-quantum/rev-<n>/selection.json`, chỉ khi recheck là CURRENT; hoặc `--groups` khi chưa có), characteristic từ các nhãn mà round đó áp dụng (nhóm viết tay: từ bước 6) với trọng số đều 1/|S_q| (4.5 chưa có bước 7, có note), mode của edge và store đã confirm KEEP_SHARED lấy từ `problem.json` đã review của round đó (ADR 0005, ADR 0006); màn hình ở `web/src/screens/12-style/`. Một quantum thì chỉ xếp hạng style monolithic (theo `distribution` trong `style_features.csv`); có lý do (`distributed.reason`, CLI `--distributed`) thì xếp cả style distributed. Nguồn chấm chính style xếp đầu trên dưới một nửa trọng số hệ thống (E25 `rated_min`) thì state là `NOT_ENOUGH_EVIDENCE`: bảng xếp hạng chỉ để tham khảo (ADR 0021, 29/12/2026). Characteristic không nguồn nào chấm (privacy, auditability, deployment của bước 6) sinh `STEP12-UNKNOWN-CHARACTERISTIC`; system không còn characteristic nào được chấm thì INCOMPATIBLE. Dữ liệu ở `knowledge/style-selection/`; test so với số của engine Python chạy với η = 0 (worked example §5, parity 60 profile)

Thứ tự build: `8-render` và `0-input` trước (deterministic), sau đó 1–6 chạy một lượt bằng CLI, rồi mới đến vòng lặp, revision và UI.

## Tái sử dụng từ DACN_old (chỉ đọc, không sửa)

Đường dẫn: `~/Documents/DACN_old`.

- Input schema: `packages/s01/src/dacn_s01/schemas/input/1.0.0/system-input.schema.json`
- Clinic input mẫu: `docs/examples/s01/01-valid-clinic.output.json`
- Ví dụ bước 1–4 cho clinic: `docs/examples/s02-phase2/01-clinic-steps-1-4.json` (tham khảo nội dung, không lấy cấu trúc)
- Prompt cũ: `packages/s02/src/dacn_s02/prompts/` (tham khảo cách diễn đạt)
- Raw response lỗi của Kimi (ở `~/Documents/DACN_LLM_Fixtures_2026-11-03`, ngoài repo): dùng làm regression fixture cho normalizer

Không mang sang: repository/CAS/lock, H1/H2/H3, checkpoint, migration, schema compiler, `contract.json`, tooling build/seal.

## Phạm vi v1

Giữ: mapping tới từng acceptance criterion; nhãn `explicit` / `inferred` / `unknown`; revision bất biến; export model + PlantUML + SVG.

Cắt (ghi vào report như giới hạn của bản cài đặt):

- Chặn theo scope → gom câu hỏi theo lô, chặn downstream.
- Resume ở mức record → chạy lại ở mức step.
- Conditional acceptance → accept/reject cả revision kèm comment.

## Kế hoạch 4 tuần

| Tuần | Kết quả |
|---|---|
| 1 | Contract (input, records, patch ops), validator, renderer trên model viết tay, LLM wrapper có log, bước 1–2 chạy với LLM thật |
| 2 | CLI một lượt: `clinic.json` → câu hỏi → trả lời → bước 2–6 → SVG. **Mốc quyết định** |
| 3 | Bước 7, rerun sau clarification, revision, UI tối thiểu |
| 4 | Đo, dự phòng, viết Chương 5. Không thêm tính năng |

Nếu cuối tuần 2 diagram của clinic chưa hợp lý: cắt UI còn trang xem read-only, dồn tuần 3 cho chất lượng bước 3–6.

## Đo

1. Coverage: tỉ lệ acceptance criterion được map, kèm kiểm tra tay một mẫu.
2. Unsupported edges: tỉ lệ dependency không có source.
3. Seeded-gap recall: xoá một business rule, đo platform có hỏi đúng chỗ.
4. Question precision: câu hỏi thật sự cần Solution Architect trên tổng số câu hỏi.
5. Stability: 3 lần chạy cùng input, so cách gom requirement vào component.
6. Chi phí: thời gian và token mỗi run.
7. So với một prompt: cùng input, model một call không qua pipeline, chấm mù bằng cùng rubric (`eval:baseline`).
8. Đồng thuận giữa người và LLM judge: raw agreement và Cohen's kappa theo tiêu chí (`eval:human-check`).

## Quy ước

- Trả lời bằng tiếng Việt, giữ nguyên thuật ngữ kỹ thuật tiếng Anh. Code, identifier, commit message bằng tiếng Anh.
- Không bịa business fact. Thiếu thì thành câu hỏi cho Solution Architect hoặc `unknown`. Câu hỏi bước 1 kèm 3 option; Solution Architect bỏ qua thì pipeline đi tiếp bằng option recommended nhưng ghi đó là giả định (`assumedAnswer`), câu hỏi vẫn mở, không bao giờ ghi thành câu trả lời của Solution Architect (ADR 0003).
- Thay đổi nhỏ, có test đi kèm. Hỏi trước khi thêm dependency mới.
- Báo cáo ngắn: đã làm gì, chạy LLM thật ra sao, còn gì hỏng.

## Chưa chốt

- Có cần model thứ hai để so sánh với Kimi K3 hay không (quyết sau khi `2-workflows` chạy thật).
- Cách chạy PlantUML (jar local hay container).
- Bộ 5–8 case đánh giá và ngưỡng "đạt" cho từng bước.
