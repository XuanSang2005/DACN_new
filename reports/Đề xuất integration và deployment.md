# Kiểm tra bằng code, triển khai có truy vết: đề xuất 4.7 và 4.8

**Kết luận chính:** 4.7 nên là một **bước kiểm tra tất định, không gọi LLM**. Bước này dựng các connector giữa quantum từ dữ liệu 4.5 đã duyệt, rồi chạy ba họ kiểm tra có tên trong tài liệu: **reflexion** (convergence / divergence / absence, Murphy et al. 1995), **architectural mismatch** theo feature của style (Garlan et al. 1995; Abd-Allah 1996), và **quality-attribute scenario** theo từ vựng ATAM (risk, sensitivity point, trade-off point). Mọi finding được Solution Architect xử lý theo revision. 4.8 nên sinh deployment model theo đúng **chuỗi hai bước manifest → deploy của UML 2.5.1**: component được manifest vào artifact, artifact được deploy lên node. Code suy ra artifact, node, communication path và "component nào chạy trên node nào". LLM chỉ được dùng **đúng một call nhỏ** để rút *deployment fact* từ constraint và NFR, mỗi fact kèm requirement nguồn. Placement do rule cộng với người duyệt quyết định. Cuối cùng là PlantUML → SVG và kiểm tra lại bằng code. Thiết kế này có ba điểm mạnh. Mỗi kiểm tra có tên và có trích dẫn. Số liệu đo được mà không cần LLM judge. Lập luận "LLM đề xuất, code kiểm, người quyết định" khớp với kết quả thực nghiệm mới nhất: LLM viết IaC chỉ đạt **pass@1 19,36%** trên IaC-Eval ([Kon et al., NeurIPS 2024](https://proceedings.neurips.cc/paper_files/paper/2024/hash/f26b29298ae8acd94bd7e839688e329b-Abstract.html)). Phần lõi cần khoảng **4,5–5,5 ngày** trên khoảng 6 ngày còn lại tới 11/12/2026. Vì vậy đề xuất này **vi phạm trực tiếp** quy tắc "tuần 4: đo, viết Chương 5, không thêm tính năng" ([CLAUDE.md](../CLAUDE.md)), và cũng vi phạm dòng phạm vi đang ghi 4.7/4.8 là "làm sau". Nếu làm, bạn phải quyết trước ba việc: chấp nhận đổi thời gian viết Chương 5 lấy hai stage mới, ghi ADR 0007, và chọn một case có connector giữa các quantum để demo. Lý do của việc thứ ba: run clinic duy nhất đã qua 4.6 có **0 connector giữa các quantum**.

## Report chỉ ràng buộc bằng sáu câu, nên phần còn lại phải dựa trên tài liệu học thuật

`docs/report.pdf` trong repo **không có mục 4.6, 4.7, 4.8 hay 4.9**: mục lục dừng ở "4.5 Quantum Identification and Profiling". Những gì report nói về hai stage này gồm Figure 4.1, Table 4.1, §3.3, PFR-07/08/10 và PQR-01/02 ([report.pdf](../docs/report.pdf)). Table 4.1 ghi input và output của từng stage. Input của 4.7 là "quantum relationships, local style proposals, and system-wide requirements", output là "an architectural proposal and a record of checks and unresolved issues". Input của 4.8 là "architectural proposal, component model, and deployment constraints", output là "deployment model and diagram, with links to the logical design". PFR-07 yêu cầu kiểm "cross-quantum interactions, shared constraints, and relevant end-to-end quality scenarios", và mọi conflict phải "resolved or explicitly marked as outstanding". PFR-08 yêu cầu suy ra "artifacts, execution environments, placement, and communication paths", kiểm tham chiếu và **consistency với component model**, đồng thời giữ các quyết định còn thiếu thông tin ở trạng thái **provisional**. PQR-02 đòi hai view "must agree on the relevant responsibilities and interactions". §3.3.1 cấm giả định "every logical component requires a separate service or server". §3.5 cấm chọn cloud, DB hay container platform khi requirement không nêu. §3.6 nói rõ provisioning hạ tầng **không** phải chức năng bắt buộc ([report.pdf](../docs/report.pdf)). Hệ quả là thiết kế dưới đây vừa phải có ADR riêng, vừa cần một mục mới trong Chương 4, giống cách 4.5 được đưa vào repo bằng ADR 0006 và commit `984cb7c`.

Khoảng trống đó lại là lợi thế: mỗi yêu cầu của PFR-07/08 đều có sẵn một khung lý thuyết. Bảng dưới đây là xương sống học thuật của đề xuất.

| Yêu cầu trong report | Khung lý thuyết | Biến thành gì trong code |
|---|---|---|
| PFR-07 "cross-quantum interactions" | Quantum và synchronous connascence: gọi đồng bộ buộc hai bên có cùng operational characteristic trong suốt cuộc gọi ([ghi chú Fundamentals ch.7](https://the-evise.github.io/fundamentals-of-software-architecture/chapter-7-scope-of-architecture-characteristics.html)). Ba chiều communication / consistency / coordination tạo ra 8 saga ([Hard Parts ch.12](https://www.oreilly.com/library/view/software-architecture-the/9781492086888/ch12.html)) | Record `Connector` với ba enum; rule cho sync connector giữa hai quantum có profile khác nhau |
| PFR-07, ghép các style cục bộ | Architectural mismatch: các giả định ngầm về component, connector, cấu trúc toàn cục ([Garlan, Allen, Ockerbloom 1995](https://john.cs.olemiss.edu/~hcc/csci555/notes/localcopy/ArchitecturalMismatch.pdf)); phát hiện mismatch dựa trên feature ([Gacek & Gamble 2008](https://zenodo.org/records/7000236/files/jucs_article_29048.pdf)) | Tra bảng feature của style ở hai đầu connector, kèm gợi ý "bridge" (adapter, mediator, broker) |
| PFR-07 "end-to-end quality scenarios" | ATAM: utility tree, risk, sensitivity point, trade-off point ([SEI ATAM](https://www.sei.cmu.edu/library/atam-method-for-architecture-evaluation)) | Mỗi kiểm tra được ghi dưới dạng risk / non-risk / sensitivity / trade-off, gắn với scenario của bước 5 và characteristic của bước 6 |
| PQR-02, hai view phải khớp | Reflexion model: convergence / divergence / absence ([Murphy, Notkin, Sullivan 1995](https://www.cs.ubc.ca/~murphy/papers/rm/fse95.html)) | So connector (dự kiến) với communication path (thực có); so edge do người duyệt ở 4.5 với relationship của 4.3 |
| PFR-07, "record of checks" | Fitness function: "objective integrity assessment of some architectural characteristic(s)" ([BEA ch.2](https://oreilly.com/library/view/building-evolutionary-architectures/9781491986356/ch02.html)) | Mỗi rule `STEP13-*`/`STEP14-*` là một design-time fitness function |
| PFR-08 artifacts / nodes / paths | UML 2.5.1 Clause 19: Manifestation, Deployment, Node, ExecutionEnvironment, CommunicationPath ([OMG UML 2.5.1](https://www.omg.org/spec/UML/2.5.1/PDF)) | Record phẳng; kiểm well-formedness theo các ràng buộc OCL của spec |
| §3.3.1, một diagram cho mỗi môi trường | C4 deployment diagram ([c4model.com](https://c4model.com/diagrams/deployment)); arc42 §7 ([arc42](https://docs.arc42.org/section-7/)) | Mỗi diagram có đúng một frame `environment.*` |
| Placement theo constraint | Bài toán allocation: loc / colloc / capacity ([Malek et al., TSE 2012](https://seal.ics.uci.edu/publications/2012TSE.pdf)); SLR 188 bài ([Aleti et al., TSE 2013](https://romisatriawahono.net/lecture/rm/survey/software%20engineering/Software%20Architecture/Aleti%20-%20Software%20Architecture%20Optimization%20Methods%20-%202013.pdf)) | `PlacementConstraint` lấy từ fact; code kiểm vi phạm |
| Từ vựng triển khai trung lập với nhà cung cấp | TOSCA 2.0, OASIS Standard 2025 ([OASIS](https://docs.oasis-open.org/tosca/TOSCA/v2.0/TOSCA-v2.0.html)) | Mượn khái niệm HostedOn ≈ deploy, ConnectsTo ≈ path, Placement policy. Không dùng TOSCA làm runtime |

Có hai điểm trong repo khiến khung lý thuyết này rẻ hơn dự kiến. Thứ nhất, `knowledge/style-selection/04_compatibility/style_features.csv` **đã mã hoá đúng bảy conceptual feature của Abd-Allah**: dynamism, supported_data_transfers, triggering_capability, concurrency, distribution, layering, encapsulation. Mỗi dòng ghi nguồn "Abd-Allah (1996) … s.6.3 Table 6" ([style_features.csv](../knowledge/style-selection/04_compatibility/style_features.csv)). Như vậy kiểm tra mismatch ở 4.7 là tra bảng trên dữ liệu đã có trích dẫn, không cần phát minh. Thứ hai, 4.6 luôn ghi giả định `QUANTUM_IS_DEPLOYMENT_UNIT` ([12-style/step.ts](../src/steps/12-style/step.ts)). Giả định này khớp với định nghĩa quantum là "independently deployable artifact" ([tóm tắt Hard Parts](https://www.besthub.dev/articles/architecture-quantum-defining-the-scope-of-architectural-characteristics-in-distributed-systems-5f2f090c96f7)), nên nó là mặc định tự nhiên cho 4.8: **mỗi quantum được manifest thành một artifact triển khai được**. Cách này cũng thoả §3.3.1, vì số đơn vị triển khai bằng số quantum, không phải số component.

Về định vị: cả hai SLR năm 2025 đều xếp **conformance checking** và **cloud-native/deployment** vào nhóm ít được nghiên cứu ([Schmid et al. 2025](https://arxiv.org/abs/2505.16697)). Các ghi chú nghiên cứu cũng không tìm thấy công trình nào sinh **UML deployment diagram** từ requirement bằng LLM. Luận văn có thể nói "chúng tôi không tìm thấy công trình trước", nhưng không được nói "chưa có ai làm".

## 4.7 là bước tất định: ba họ kiểm tra trên connector, LLM đứng ngoài

### Record và nguồn dữ liệu, toàn bộ đã có trong run

Đặt bước ở `src/steps/13-integration/`. Đánh số 13 là theo tiền lệ của 12-style: số của bước phải đứng sau 10-llm-review và 11-quantum ([12-style/contract.ts](../src/steps/12-style/contract.ts)). Phần điều phối nằm ở `src/pipeline/integration-run.ts`, viết theo khuôn `style-run.ts`. Input lấy hoàn toàn từ những gì run đã lưu:

- `confirmedQuantum()`. Hàm này từ chối với lỗi `QuantumRefused` khi selection đã STALE ([quantum-run.ts](../src/pipeline/quantum-run.ts)).
- `QuantumProblem` đã duyệt, gồm edge có mode SYNC/ASYNC/UNKNOWN và store có policy ([11-quantum/contract.ts](../src/steps/11-quantum/contract.ts)).
- Decision của 4.6, nếu có.
- `model.json` của revision đã accept, scenario của bước 5, characteristic của bước 6 (**kể cả** những characteristic `architectural: false` mà `style-profile.ts` đã lọc bỏ), mapping của bước 4, và constraint/NFR của `0-input`.

Code cấp mọi ID.

| Record | Field chính | Ai tạo |
|---|---|---|
| `IntegratedQuantum` | `id Q1…`, `componentIds`, `name` (ghép tên thành viên), `style: Style \| unknown`, `styleSource: approved_bundle \| none`, `distribution` (lấy từ `style_features.csv`) | Code |
| `Connector` | `id X1…`, `fromQuantum`, `toQuantum`, `communication` (lấy từ mode), `consistency`, `coordination`, `kind: call \| message \| shared_data \| unknown`, `relationshipIds`, `edgeIds`, `storeIds`, `sourceRequirementIds`, `basis` | Code. Mỗi cặp (from, to, kind) chỉ khai một lần, chiều ngược do code dựng |
| `SystemObligation` | `requirementId`, `kind: NFR \| CONSTRAINT`, `scope: quanta[] \| system`, `status: assigned \| unassigned \| deployment \| unknown`, `characteristicIds` | Code, từ mapping bước 4 và bước 6 |
| `ScenarioCheck` | `scenarioId`, `quantaPath`, `crossings`, `syncCrossings`, `status` | Code, chiếu scenario bước 5 lên quantum |
| `CheckRecord` (dạng ATAM) | `findingId`, `atamKind: risk \| non_risk \| sensitivity_point \| tradeoff_point`, `scenarioOrCharacteristicIds`, `affects` | Code phân loại finding |
| `Resolution`, `IntegrationDecision` | `resolved_by_change` (quay lại 4.3, 4.5 hoặc 4.6) hoặc `accepted_outstanding` kèm comment; `HUMAN_APPROVED \| HUMAN_REJECTED`; `inputDigest` | Người, append-only |

Field `consistency` và `coordination` được suy ra một cách bảo thủ. `atomic` khi connector chạm một store có policy KEEP_SHARED. `orchestrated` khi trong một scenario, một quantum khởi phát connector tới từ hai quantum trở lên. Những trường hợp còn lại là `unknown`. Ba enum này cho code tra ra ô saga tương ứng. Riêng bảng xếp hạng coupling, complexity và scalability của 8 saga hiện chỉ có từ một nguồn thứ cấp ([DEV Community](https://dev.to/randazraik/designing-distributed-systems-sagas-and-trade-offs-2o0p)). Bạn phải đối chiếu với sách *Hard Parts* trước khi đưa bảng đó vào luận văn.

### Ba họ kiểm tra, mỗi rule một trích dẫn

**Reflexion.** Phải nói trung thực ở đây: nếu connector được suy ra từ chính các relationship, phép so sánh "relationship với connector" luôn ra convergence và không chứng minh được gì. Reflexion chỉ có nghĩa khi so hai nguồn độc lập. Nguồn độc lập thứ nhất là edge mà người duyệt đã sửa trong Quantum Studio (4.5) so với relationship của revision 4.3. Mode bị đổi hoặc edge bị bỏ sinh `STEP13-DIVERGENCE` / `STEP13-ABSENCE`. Nguồn thứ hai là các bước đi trong walkthrough của scenario bước 5 vượt ranh giới quantum mà không có connector nào chở. Nguồn có giá trị nhất là phép so ở 4.8: connector so với communication path, trình bày ở phần sau. Cách làm này dùng đúng ba khái niệm của Murphy và cộng sự: convergence là "expected and found", divergence là "found but not expected", absence là "expected but not found" ([RMTool](https://www.cs.ubc.ca/~murphy/software/rmtool/rms.html)). Khác biệt là phép so chạy ở mức model thay vì mức code. Ở mức model, theo SLR, đây là chỗ LLM-for-architecture còn bỏ trống ([Schmid et al.](https://arxiv.org/abs/2505.16697)).

**Mismatch và coupling.** Các rule thuộc họ này:

- `STEP13-SYNC-CONNASCENCE`: sync connector giữa hai quantum có tập characteristic khác nhau. Theo Richards & Ford, hai quantum như vậy thực chất dính nhau ở runtime.
- `STEP13-SYNC-CYCLE`: dùng lại `cycles()` có sẵn ở [core/graph.ts](../src/core/graph.ts).
- `STEP13-SHARED-STORE-ACROSS-QUANTA`: store KEEP_SHARED hoặc UNKNOWN bị nhiều quantum dùng chung, trái với tính độc lập của quantum.
- `STEP13-STYLE-FEATURE-MISMATCH`: so `supported_data_transfers` và `triggering_capability` ở hai đầu connector. Ví dụ một connector ASYNC đi vào quantum có style chỉ hỗ trợ gọi trong process.
- `STEP13-STYLE-PAIR-NOTE`: trích nguyên văn các check có trạng thái note/risk trong `compatibility_checks.json` cho cặp L1|L2.
- `STEP13-HORROR-STORY`: async + atomic + choreographed, anti-pattern có tên trong *Hard Parts*.

Mỗi finding mismatch kèm một gợi ý bridge lấy từ danh mục năm 1995: wrapper, mediator, smart connector, negotiated interface ([Garlan et al. 1995](https://john.cs.olemiss.edu/~hcc/csci555/notes/localcopy/ArchitecturalMismatch.pdf)). Gợi ý chỉ là chữ. Nếu cần thêm component bridge, việc đó quay về bước 7 của 4.3, vì model chỉ được sửa bằng patch có người duyệt.

**Quality scenario và obligation.** Các rule thuộc họ này:

- `STEP13-SYNC-CHAIN`: scenario đi qua từ hai sync connector trở lên trong khi có NFR về thời gian đáp ứng, ví dụ R3 của clinic. Code ghi đây là *sensitivity point*.
- `STEP13-TRADEOFF-POINT`: một connector chịu tác động của từ hai characteristic khác quality trở lên, ví dụ performance và security. Cách hiểu này dựa trên định nghĩa của SEI: trade-off point là tham số ảnh hưởng nhiều quality attribute theo các hướng khác nhau ([SEI ATAM report](https://www.sei.cmu.edu/documents/629/2000_005_001_13706.pdf)).
- `STEP13-UNASSIGNED-OBLIGATION`: một NFR hoặc constraint không thuộc quantum nào và cũng không thuộc phạm vi deployment.
- `STEP13-OPEN-QUESTION`.
- `STEP13-UNKNOWN-MODE`.
- `STEP13-NO-SOURCE-CONNECTOR`.
- `STEP13-NO-APPROVED-STYLE`: warning, đánh dấu proposal là provisional.
- `STEP13-STALE-QUANTA`: rule blocking duy nhất, giống 4.6.

Định nghĩa sensitivity point và trade-off point phải được đối chiếu nguyên văn trong CMU/SEI-2000-TR-004 trước khi trích. Luận văn nên viết "sinh artefact theo từ vựng ATAM cho một buổi review nhẹ", **không** viết "thực hiện ATAM". ATAM cần stakeholder và nhiều ngày đánh giá ([SEI](https://www.sei.cmu.edu/library/atam-method-for-architecture-evaluation)).

### Vì sao 4.7 không gọi LLM, và đây là luận điểm chứ không phải thiếu sót

Bằng chứng thực nghiệm đều nghiêng về một phía. LLM "produce plausible configurations but frequently miss critical constraints" ([Sahu et al. 2026, Assistants, Not Architects](https://arxiv.org/abs/2604.25506)). Trên ground truth của chuyên gia, LLM viết design rationale chỉ đạt **precision 0,27, recall 0,63–0,72** ([Zhou et al., TOSEM 2025](https://arxiv.org/abs/2504.20781)). Gộp các thiết kế sinh độc lập còn làm giảm structural coherence ([arXiv:2606.01490](https://arxiv.org/html/2606.01490)). Mọi kiểm tra của 4.7 đều quyết định được trên dữ liệu có cấu trúc, nên đưa LLM vào chỉ thêm dao động. Repo đã đo được 88–96% nhãn trùng nhau giữa các lần chạy ([CLAUDE.md](../CLAUDE.md)). Đặt LLM ở 4.7 là một add-on tuỳ chọn: LLM đề xuất risk/trade-off dạng ứng viên, rồi đo tỉ lệ được người chấp nhận (xem phần add-on).

### Điểm dừng cho người và quy tắc của revision

Mỗi finding có hai lối xử lý. "Resolved by change" dẫn ngược về 4.3 (bước 7), 4.5 (round mới) hoặc 4.6 (decision mới). "Accepted as outstanding" thì bắt buộc có comment. Sau đó là một quyết định `HUMAN_APPROVED`/`HUMAN_REJECTED` cho cả integration revision. Hệ thống từ chối approve khi còn finding blocking. Approve khi còn mục outstanding thì được ghi là provisional. Đúng như PFR-07 đòi: "resolved or explicitly marked as outstanding before the proposal is accepted". `decisions.json` chỉ ghi thêm và khoá theo `digestOf(input)` ([core/digest.ts](../src/core/digest.ts)), nên đổi bất cứ gì ở thượng nguồn sẽ làm decision thành STALE, như ở 4.5. Artefact nằm dưới `13-integration/rev-<n>/`: `input.json, output.json, findings.json, resolutions.json, decisions.json, proposals/<hash>.json`, cùng `system.puml/svg` nếu làm add-on diagram.

## 4.8 suy ra deployment theo UML 2.5.1, LLM chỉ đọc fact

### Hai bước manifest → deploy làm xương sống của contract

UML 2.5.1 nói rõ: "A Component may be manifested by one or more Artifacts, and in turn, that Artifact may be deployed to its execution environment" (§11.6.3.1). Tập phần tử trên một node, `/deployedElement`, là thuộc tính **derived** theo OCL `deployment.deployedArtifact → manifestation → utilizedElement` (§19.5.6). Theo ràng buộc `internal_structure`, node chỉ được chứa node (§19.5.10). Hai đầu của một CommunicationPath phải là DeploymentTarget (§19.5.2) ([OMG UML 2.5.1](https://www.omg.org/spec/UML/2.5.1/PDF)). Contract đặt ở `src/steps/14-deployment/contract.ts` vì vậy **chỉ lưu hai quan hệ, manifest và deploy**. Code tự tính "component nào chạy trên node nào", đúng nguyên tắc của repo: một quan hệ chỉ khai ở một nơi, chiều ngược do code dựng.

| Record | Field chính | Ai tạo |
|---|---|---|
| `DeploymentFact` | `id F1…`, `requirementId` (enum), `kind: runtime \| operating_system \| database_product \| isolation \| location \| data_residency \| client \| scaling \| availability \| load \| none`, `appliesTo` (enum: `system`, các Q, các store), `statement`, `basis` | **LLM** (1 call), normalize theo record |
| `Environment` | `id ENV1`, `kind: local \| production \| unspecified`, `factIds` (một frame cho mỗi diagram, theo C4/arc42) | Code từ fact |
| `Node` | `id N1…`, `kind: physical_host \| virtual_machine \| container \| client_device \| external_node \| managed_database_service \| unknown` (từ vựng của KB PUML profile), `parentId`, `factIds`, `basis` | Code từ fact, người sửa được |
| `Artifact` | `id A1…`, `kind: deployable_unit \| data_store \| client_app \| external`, `manifests: componentIds`, `dataIds`, `quantumId` | Code: một artifact cho mỗi quantum, một cho mỗi nhóm store, một cho mỗi external system |
| `Deployment` | `artifactId`, `nodeId`, `basis` | Code theo rule mặc định, người sửa trong placement editor |
| `CommunicationPath` | `id P1…`, `fromNodeId`, `toNodeId`, `connectorIds` (của 4.7), `protocol` (`unknown` nếu không có fact nêu), `crossesBoundary` | Code chiếu connector qua placement; connector trong cùng node thì không sinh path |
| `PlacementEdit`, `DeploymentDecision` | Chỉnh sửa của người (append-only); `HUMAN_APPROVED \| HUMAN_REJECTED`, `modelDigest` | Người |

Rule placement mặc định là bảo thủ, theo mô hình loc/colloc của Malek et al. ([TSE 2012](https://seal.ics.uci.edu/publications/2012TSE.pdf)). Không có fact nào thì mọi artifact nằm trên **một** node `unknown` trong environment `unspecified`, kèm `STEP14-PLACEMENT-ASSUMED`. Chỉ tách node khi có fact `isolation` (ví dụ CON-010 của mama-crm: "Every MaMa-CRM campaign instance shall be operable in its own virtual machine") hoặc khi L2 style của quantum có `distribution: multiple_nodes`. Rule `data_residency` (R5 của clinic: "dữ liệu lịch hẹn không gửi ra ngoài") cấm path rời environment khi path đó mang store hoặc connector chạm dữ liệu liên quan. Ví dụ và số requirement lấy từ [cases/clinic/input.json](../cases/clinic/input.json) và [cases/mama-crm/input.json](../cases/mama-crm/input.json).

### Một call LLM, schema năm field

Call `deployment-facts` nhận constraint, NFR, operating condition, các characteristic bước 6 thuộc nhóm deployment/performance/scalability/availability/security, và các câu hỏi `neededBy: later` của bước 1. Những câu hỏi này hiện bị *park* và chưa bao giờ được chuyển xuống dưới ([pipeline/answers.ts](../src/pipeline/answers.ts)). Ví dụ là I7 của clinic, "Tải dự kiến khi vận hành là bao nhiêu?". Output là một mảng `facts`, mỗi phần tử năm field, nằm gọn trong tập con schema an toàn và dưới trần 8 list mà Claude biên dịch được ([7-restructure/contract.ts](../src/steps/7-restructure/contract.ts)). Prompt cấm nêu sản phẩm, cloud hay protocol nào mà văn bản không nói (theo §3.5 và ADR 0005). "Oracle Database" được phép, vì CON-003 nói đúng như vậy. Normalize giữ lại record có id hợp lệ, bỏ reference lạ kèm `STEP14-UNKNOWN-REF`, và đổi `kind` lạ thành `unknown` kèm warning, đúng mẫu của bước 1. **Placement không bao giờ do LLM chọn.** Đây là bài học trực tiếp từ IaC: biết thêm kiến thức cấu hình có thể đưa technical validity lên 75,3%, nhưng intent alignment "plateaued" ([Nekrasov et al. 2025](https://arxiv.org/abs/2512.14792)). LLM thành "coder" giỏi trước khi thành "architect".

### Ba tầng kiểm tra cho deployment

Tầng tham chiếu và well-formedness lấy thẳng từ OCL của UML:

- node chỉ chứa node;
- hai đầu path là node;
- mỗi deployment có đúng một target;
- `deployedElement` luôn được tính, không bao giờ được lưu;
- `STEP14-DANGLING-REF`.

Tầng consistency (PQR-02):

- `STEP14-COMPONENT-NOT-DEPLOYED`;
- `STEP14-COMPONENT-IN-SEVERAL-ARTIFACTS`;
- `STEP14-UNPLACED-ARTIFACT`;
- **reflexion giữa 4.7 và 4.8**: `STEP14-CONNECTOR-WITHOUT-PATH` (absence: connector nối hai node khác nhau mà không có path) và `STEP14-PATH-WITHOUT-CONNECTOR` (divergence).

Tầng constraint:

- `STEP14-DATA-LEAVES-ENVIRONMENT`;
- `STEP14-CONSTRAINT-UNRESOLVED`: một constraint `must` có fact nhưng không node hay artifact nào phản ánh;
- `STEP14-FACT-WITHOUT-SOURCE`;
- `STEP14-PROVISIONAL`: placement dựa trên `assumedAnswer` hoặc fact `unknown`, đúng nghĩa "provisional" của PFR-08 và ADR 0003.

Chỉ hai rule là blocking: `STEP14-NO-NODES` và `STEP14-RENDER-FAILED`.

### Render: PlantUML theo profile của KB, ưu tiên lồng nhau

Generator sinh PlantUML theo một tập con của `ARCH_KB_PUML_PROFILE_V1_1`: một frame `environment.*`, `node … <<node.kind>>`, `artifact … <<instance-of:Qk>>` và quan hệ `NETWORK(protocols=unknown, logical=X1)`. Chọn profile này vì cả năm dev case của KB đều có `deployment.puml` viết theo nó. Nhờ đó so sánh cấu trúc với reference là khả thi, và từ vựng có nguồn bên ngoài thay vì do mình tự đặt. Artifact được vẽ **lồng trong** node thay vì dùng mũi tên «deploy». UML coi đây là cách ký hiệu ưu tiên (§19.2.4), và Graphviz cũng phải route ít cạnh hơn ([PlantUML deployment](https://plantuml.com/deployment-diagram)). Hàm kiểm SVG hiện tại của bước 8 đếm `<g class="entity">` theo alias phẳng và gắn với PlantUML 1.2026.10 ([8-render/rules.ts](../src/steps/8-render/rules.ts)). Hàm này chưa chắc dùng được với node lồng nhau, nên **phải spike render thử trước khi viết rule**. Các bước lại không được import lẫn nhau, nên `renderSvg` hoặc phải chép sang `14-deployment/render.ts`, hoặc phải chuyển vào `src/core/plantuml.ts`. Cả hai đường đều cần bạn đồng ý.

### Kết quả dự kiến trên case thật

Với clinic, kết quả dự kiến gồm:

- `ENV1 local`, suy ra từ R5;
- một node host (`unknown`, hoặc `physical_host` nếu người duyệt chọn);
- artifact `A1` (Q1 = C1) và `A2` (Q2 = C2+C3+C4), cùng các artifact data store;
- không path nào rời environment, nên R5 không sinh finding;
- R3 (p95 ≤ 2 giây) được ghi thành fact performance nhưng không kiểm chứng được, vì §3.6 đòi hệ thống chạy thật.

Với mama-crm, dự kiến có:

- node VM cho mỗi campaign (CON-010) chứa runtime và một data store Oracle (CON-003);
- node `client_device` dùng để cấu hình (CON-012);
- external node cho Mandator/Partner nếu model có các `external_system` đó.

Kết quả này đặt cạnh `deployment.puml` tham chiếu của KB case-000003. Bản tham chiếu gồm InDAC Physical Server ⊃ Campaign VM ⊃ {Runtime, Oracle DB}, Configuration Workstation, và hai external node.

## Phần lõi trước, add-on xếp theo giá trị trên công sức

Phần lõi bắt buộc gồm bốn khối. Thứ nhất là 4.7, tất định, xuất bảng (connector, obligation, scenario check, finding kèm nhãn ATAM) và có resolve/approve. Thứ hai là 4.8, gồm call fact, dẫn xuất bằng code, placement editor, PlantUML/SVG, ba tầng kiểm tra và approve. Thứ ba là traceability end-to-end trong dữ liệu. Thứ tư là một màn hình cho mỗi stage, theo khuôn 12 file nhỏ của `web/src/screens/12-style/`. Bảng dưới gom các phần chia giữa code và LLM, các điểm người duyệt, và artefact.

| Stage | Code | LLM | Người duyệt | Artefact chính |
|---|---|---|---|---|
| 4.7 | Dựng connector, suy saga, chạy mọi rule, phân loại ATAM, tính digest | Không có (add-on A6 là tuỳ chọn) | Resolve hoặc giữ outstanding từng finding; approve/reject integration revision | `13-integration/rev-n/{input,output,findings,resolutions,decisions}.json`, `proposals/<hash>.json` |
| 4.8 | Artifact, node, deploy mặc định, path, `deployedElement`, mọi rule, PlantUML, so SVG | 1 call `deployment-facts` | Chấp nhận/sửa từng fact; sửa placement; trả lời câu hỏi `later`; approve/reject | `14-deployment/rev-n/facts/{input,request,raw,normalized,output,findings}.json` + `attempts.jsonl`; `model.json, findings.json, placements.json, decisions.json, deployment.puml/svg` |

Các add-on được xếp hạng theo tỉ lệ giữa giá trị (có trích dẫn, có số liệu) và số ngày công:

| Hạng | Add-on | Giá trị | Công | Neo học thuật và rủi ro |
|---|---|---|---|---|
| 1 | **Baseline zero-shot**: một prompt "sinh deployment PlantUML từ requirement này", chấm bằng đúng bộ rule `STEP14-*` | Rất cao: cho thấy pipeline thêm được gì, đúng cách FDE-Bench so với baseline tự hành | 0,5 ngày, 3–4 call | [FDE-Bench](https://arxiv.org/abs/2609.27571): kỹ sư điều khiển agent đạt 92%, agent tự chạy 72%. Rủi ro thấp |
| 2 | **Traceability drill-down**: click node → artifact → component → requirement/AC, mỗi cạnh có nhãn explicit/inferred/unknown | Cao, khớp "Xong khi" mục 2 và PQR-01 | 0,5–1 ngày | Dữ liệu đã có sẵn. Rủi ro thấp |
| 3 | **System architecture diagram của 4.7**: mỗi quantum một `package`, nhãn «L2 style» hoặc «style unknown», connector ghi kind/mode | Cao: UI đã dành sẵn trạm "System architecture" ([stages.ts](../web/src/pipeline/stages.ts)) | 0,5 ngày, dùng lại generator đã chép | Bị trùng lặp code nếu chọn chép |
| 4 | **What-if sizing M/M/c**: nhập λ, S, Z rồi tính ρ, R trung bình, p95 xấp xỉ và số replica | Trực quan; dựa trên Palladio | 1 ngày | Công thức [M/M/c](https://en.wikipedia.org/wiki/M/M/c_queue); [Palladio](https://www.sciencedirect.com/science/article/abs/pii/S0164121208001015). Phải ghi là "ước lượng thô, provisional", vì S và Z không có trong requirement |
| 5 | **Saga cell + Horror Story check** trên connector | Trung bình–cao | 0,5 ngày | Bảng rating cần đối chiếu sách |
| 6 | **LLM đề xuất risk/trade-off dạng ứng viên** cho từng scenario xuyên quantum; đo tỉ lệ được chấp nhận | Trung bình: có số liệu kiểu ATAM-agent | 1 ngày, phải chạy live clinic ×3 | [Kakran et al. 2026](https://arxiv.org/abs/2611.23278); [Capilla et al. 2025](https://arxiv.org/abs/2506.00150). Bằng chứng mới là preprint |
| 7 | **Tìm vét cạn allocation** (clinic: 3^k ứng viên) theo loc/colloc, so lời giải ít node nhất với placement của người | Trung bình: "LLM/người vs solver" | 1 ngày | [Malek et al.](https://seal.ics.uci.edu/publications/2012TSE.pdf); [Kepler](https://arxiv.org/abs/2604.25506) |
| 8 | **Phác thảo docker-compose** sinh bằng code từ model, kiểm bằng `docker compose config --quiet` | Trung bình | 0,5–1 ngày | [Docker docs](https://docs.docker.com/reference/cli/docker/compose/config/). Va chạm §3.6 và §3.5 (Docker là một container platform). Chỉ làm nếu có fact justify, và ghi đây là phác thảo |
| 9 | ADR tự sinh cho mỗi quyết định; TOSCA export | Thấp | 0,5–1 ngày | [Dhar et al., ICSA 2024](https://arxiv.org/abs/2403.01709). Không đáng làm lúc này |

## Đo bằng rule có tên, và nói trước những gì số liệu không chứng minh

Đo theo cách repo đang làm: đếm finding theo rule ID, tính tỉ lệ truy vết, đo ổn định qua 3 lần chạy, ghi chi phí mỗi call ([README.md](../README.md)). Bổ sung thêm hai loại đối chiếu mà tài liệu khuyến nghị: precision/recall trên gold viết tay ([Zhou et al.](https://arxiv.org/abs/2504.20781)), và kiểm tra bằng chương trình không dùng LLM judge ([FDE-Bench](https://arxiv.org/abs/2609.27571)).

| Metric | Stage | Cách tính | Lưu ý |
|---|---|---|---|
| Connector traceability | 4.7 | % connector có ≥ 1 source requirement | Tương đương "unsupported edges" |
| Obligation coverage | 4.7 | % NFR/constraint được gán cho quantum, cho system, hoặc chuyển xuống 4.8 | |
| Reflexion counts | 4.7, 4.8 | Số convergence/divergence/absence | |
| Finding theo rule; outcome của người | 4.7, 4.8 | Số finding mỗi rule; tỉ lệ resolved so với outstanding | Có thể đối chiếu chéo với flag của 4.6 |
| Deployment-decision traceability | 4.8 | % node/artifact/path là `explicit` kèm fact id, so với `inferred`/`unknown` | PQR-01 |
| Constraint satisfaction | 4.8 | % constraint `must` liên quan deployment không còn `CONSTRAINT-UNRESOLVED` | Clinic có 1 (R5); mama-crm có 6 |
| Fact extraction P/R | 4.8 | So với `gold/14-deployment.labels.json` gán nhãn tay | Có thể dùng agent `gold-labeler` để có nhãn độc lập thứ hai |
| Stability | 4.8 | Jaccard của tập (requirementId, kind) qua 3 lần chạy | |
| Agreement với KB | 4.8 | Overlap multiset node-kind, recall external node, có DB artifact không, environment kind | Ghi là "agreement", không ghi là accuracy |
| So với baseline | 4.8 | Số vi phạm rule và % phần tử không truy vết được, giữa pipeline và zero-shot | Add-on 1 |
| Render và chi phí | 4.8 | Tỉ lệ render thành công, số `RENDER-MISMATCH`, số call, token, giây | 4.7 = 0 call; 4.8 = 1 call |

Các mối đe doạ tới validity phải nêu thẳng.

**Construct validity.** Rule do chính tác giả viết, nên đo "không vi phạm rule" nghĩa là đo sự nhất quán với chính thiết kế của mình. "100% component được deploy đúng một lần" đúng theo cách xây dựng, nên phải trình bày như một **invariant**, không như một kết quả.

**Internal validity.** Gold và nhãn fact do một người viết, cũng là người thiết kế, nên có single-annotator bias. Có thể giảm bằng một lượt gán nhãn độc lập.

**External validity.** Clinic chỉ có 5 requirement. Các case KB là kiến trúc *đã được tài liệu hoá*. Bản thân `deployment` của mama-crm trong KB mang trạng thái `historical_canonical_diagram_not_reaudited_in_format_migration`. Id logic trong reference cũng không khớp với `reference/model.json`, nên chỉ so được ở mức node-kind.

**Conclusion validity.** LLM dao động giữa các lần chạy, chỉ có 3 lần chạy, và kết quả phụ thuộc model (Kimi K3 hay Claude).

**Nguồn.** Phần *Hard Parts* và *Fundamentals* hiện chỉ có qua bản tóm tắt thứ cấp, vì trang O'Reilly trả về 403. Phần lớn công trình LLM-for-architecture 2025–2026 vẫn là preprint ([Schmid et al.](https://arxiv.org/abs/2505.16697)). Phải trích chúng làm động cơ, không làm bằng chứng kiểm chứng.

## Đề xuất này đụng kế hoạch ở năm chỗ, và có tám quyết định phải chốt

Phải nói trung thực rằng thiết kế trên **xung đột với chính kế hoạch của dự án** ở năm điểm.

1. Dòng phạm vi trong CLAUDE.md vẫn ghi "Ngoài phạm vi lúc này: … integration (4.7), deployment diagram (4.8); thiết kế 4.7/4.8 làm sau". Kế hoạch 4 tuần ghi tuần 4 là "Đo, dự phòng, viết Chương 5. Không thêm tính năng" ([CLAUDE.md](../CLAUDE.md)).
2. "Xong khi" mục 5, bảng số liệu trên 5–8 case, vẫn chưa xong, và mỗi giờ dành cho 4.7/4.8 là một giờ lấy từ bảng đó.
3. Report không có văn bản 4.7/4.8, nên ngoài code còn phải viết thêm hai mục Chương 4.
4. Quy tắc thư mục bước cấm thêm loại file nếu chưa hỏi, mà `generate.ts`/`render.ts` cho bước 13/14 cần được phép (tiền lệ là bước 8 và 12).
5. Dữ liệu hiện có không đủ để demo. Run clinic duy nhất đã qua 4.6 (`2026-12-03T06-52-12-853Z`) có selection `[[C1],[C2,C3,C4]]`. Cả hai edge REL2 (C2→C4) và REL3 (C3→C4) đều nằm **bên trong** Q2, nên 4.7 trên run này có **0 connector**, và mọi rule về connector đều rỗng. 4.6 của run cũng ra `INCOMPATIBLE`/`HUMAN_REJECTED`. Mama-crm và biking2 chưa có revision nào được accept ([dacn_fit, truy vấn DB 05/12](../research_notes/Đề%20xuất%20integration%20và%20deployment/dacn_fit.md)).

Theo ước tính ngoại suy từ tốc độ làm 4.5/4.6, vốn là port từ code có sẵn nên nhanh hơn thiết kế mới, lịch khả thi như sau:

| Ngày | Việc | Kết quả |
|---|---|---|
| 05–06/12 | ADR 0007 (một trang, cho cả 4.7 và 4.8); sửa dòng phạm vi; spike render PlantUML deployment lồng nhau; chốt cách dùng lại renderer | SVG thử; quyết định chép hay chuyển vào `core` |
| 07/12 | `13-integration`: contract, rules, test trên fixture dựng từ run clinic (thêm một fixture tay có connector) | Test pass |
| 08/12 | `integration-run.ts`, routes, màn hình 4.7 | Demo 4.7 |
| 09/12 | `14-deployment`: contract, dẫn xuất, rules, generate/render, call fact chạy live clinic ×3 và mama-crm ×1 | Live pass |
| 10/12 | Placement editor, màn hình diagram; chạy 4.4→4.8 trên một case có connector | Demo end-to-end |
| 11/12 | Số liệu, viết mục 4.7/4.8 và Chương 5 | Không còn ngày dự phòng |

Phương án **cắt an toàn** gồm: 4.7 chỉ xuất bảng (khoảng 1,5 ngày), 4.8 dạng 4.8-A (fact nhập tay qua form, không LLM, khoảng 2–2,5 ngày), call LLM chỉ thêm nếu còn thời gian. Cách này để lại khoảng 2 ngày cho đo và viết. Cái giá là yếu đi chữ "Automated" trong tên đề tài ở đúng stage cuối.

| Quyết định | Lựa chọn | Khuyến nghị |
|---|---|---|
| D1. Có làm 4.7/4.8 trước 11/12 không | (a) lõi đầy đủ; (b) cắt an toàn; (c) chỉ viết thiết kế trong Chương 4, ghi là future work | (b) nếu bảng 5–8 case chưa có số; (a) nếu số đã đủ |
| D2. Case để demo 4.7 | (a) chạy lại 4.5 trên clinic và chọn (hoặc chỉnh tay, `modified: true`) một selection tách C4 thành quantum riêng, để REL2/REL3 thành 2 sync connector; guard 4.5 sẽ báo syncCross, và đó lại là input tốt cho `STEP13-SYNC-CONNASCENCE`; (b) đưa mama-crm hoặc biking2 qua 4.4–4.6; (c) fixture viết tay | (a) cho demo, (b) cho số liệu nếu kịp |
| D3. 4.7 có đòi style HUMAN_APPROVED không | (a) đòi; (b) chấp nhận `unknown` + `STEP13-NO-APPROVED-STYLE` + provisional | (b). Nếu chọn (a), clinic không chạy được |
| D4. Dùng lại renderer | Chép `render.ts` vào bước 14, hoặc chuyển vào `src/core/plantuml.ts` | Chuyển vào core: ít trùng lặp, nhưng cần sửa quy ước "core là pure code" |
| D5. LLM trong 4.8 | Có call fact, hoặc chỉ form | Có call: rủi ro thấp (5 field, 1 call) và giữ được claim "automated" |
| D6. Add-on nào | Theo bảng xếp hạng | Chỉ làm 1 và 2 nếu lõi xong trước 10/12 |
| D7. Model cho live run | Kimi K3 (3 request/phút) hoặc Claude qua endpoint tương thích | Kimi làm chuẩn, Claude ×1 để báo độ phụ thuộc model |
| D8. Lệch so với report | Viết mục 4.7/4.8 mới, nói rõ report gốc chỉ có Table 4.1 và PFR-07/08 | Bắt buộc, theo quy tắc "khi code lệch report, ghi lại lý do" |

## Kết luận

Sau khi tổng hợp, điểm mạnh nhất của đề xuất không nằm ở chỗ "LLM sinh deployment diagram". Nó nằm ở chỗ **hai stage cuối gần như không cần LLM, và có thể bảo vệ lựa chọn đó bằng tài liệu**. Reflexion, mismatch theo feature, ATAM vocabulary và ngữ nghĩa manifest → deploy của UML đều là các phép kiểm tất định có tên tuổi. Repo lại đã sở hữu đúng dữ liệu chúng cần, kể cả bảng bảy feature của Abd-Allah. LLM chỉ còn làm việc đọc văn bản tự do thành fact có nguồn, đúng chỗ mà nghiên cứu IaC cho thấy máy còn yếu ở "intent" chứ không yếu ở cú pháp. Một diagram mà mỗi node dẫn ngược về một câu requirement, và mọi chỗ không dẫn được đều bị gắn cờ provisional, có giá trị hơn một diagram đẹp mà không truy vết được.

Rủi ro thật nằm ở dữ liệu và lịch, không nằm ở kỹ thuật. Một 4.7 chạy trên run có 0 connector chỉ chứng minh code không lỗi, chưa chứng minh được giá trị. Mỗi ngày làm stage mới cũng là một ngày bớt đi cho bảng số liệu mà mục "Xong khi" đòi. Vì vậy trước khi viết dòng code nào, nên chốt D1 và D2. Nếu chưa có một run nào có connector giữa các quantum và có số liệu 5–8 case, phương án đúng là cắt an toàn, hoặc trình bày 4.7/4.8 như thiết kế có căn cứ trong Chương 4.
