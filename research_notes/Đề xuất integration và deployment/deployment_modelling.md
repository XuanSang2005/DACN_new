# Deployment modelling and deployment-diagram generation (report stage 4.8)

Scope: what a correct deployment model/diagram must respect (UML 2.5.1, C4, arc42), how to render it (PlantUML), intermediate and generated deployment artefacts (TOSCA, Docker Compose, Kubernetes), automated allocation and optimisation research, mapping requirement-level deployment constraints to decisions (including queueing-based sizing), and LLM-generated infrastructure with its failure modes and validators. Researched 05/12/2026.

Source-type labels used below: **[STD]** standard text (OMG, OASIS); **[RES]** peer-reviewed research or preprint; **[TOOL]** tool or vendor documentation; **[PRACT]** practitioner method (C4, arc42); **[SEC]** secondary/encyclopedic.

Project context (from the repo's own report, `docs/report.pdf`, Table 4.1 and Figure 4.1 text): stage 4.8 "Deployment generation" takes "Architectural proposal, component model, and deployment constraints" and outputs a "Deployment model and diagram, with links to the logical design"; the report says deployment modelling "specifies artifacts, execution environments, placement, and communication paths", and that the component and deployment diagrams are "the two primary architectural views". Results that depend on unresolved information are to be marked provisional.

---

## Q1. UML 2.5.1 deployment semantics, C4 deployment diagrams, arc42 deployment view

### Takeaway
UML 2.5.1 (Clause 19) uses a two-hop indirection: a **Component is manifested by an Artifact** (`«manifest»`), and the **Artifact is deployed to a Node** (`«deploy»`). The set of components "on" a node is *derived* (`/deployedElement`) and should never be asserted directly. Nodes nest only Nodes. CommunicationPaths link DeploymentTargets. DeploymentSpecifications attach only to deployments on ExecutionEnvironments that configure Components. C4 and arc42 use the same idea, "map software building blocks onto infrastructure per environment", with lighter notation.

### Cited Findings
**UML 2.5.1 (OMG formal/17-12-05), Clause 19 "Deployments" [STD]**. All quotes are from the spec text, pp. 653–667 — [OMG UML 2.5.1 PDF](https://www.omg.org/spec/UML/2.5.1/PDF)
- Purpose: the Deployments package "specifies constructs that can be used to define the execution architecture of systems and the assignment of software artifacts to system elements. A streamlined model of deployment, sufficient for the majority of modern applications, is provided"; more elaborate needs are to be met "through profiles or metamodels" (§19.1).
- **Deployment** (§19.5.4): "the allocation of an artifact or artifact instance to a deployment target. A component deployment is the deployment of one or more artifacts or artifact instances to a deployment target, optionally parameterized by a deployment specification." It specialises `Dependency`. `location : DeploymentTarget [1..1]` (client and owner), `deployedArtifact : DeployedArtifact [0..*]` (supplier), `configuration : DeploymentSpecification [0..*]`.
- **Type vs instance level** (§19.2.3): a Deployment can connect "kinds of DeploymentTargets to kinds of DeployedArtifacts" (type level, e.g. "application server" ↔ "order entry request handler"), or particular instances (e.g. "app-server1..3" hosting six "request handler" instances). A `Property` that functions as a part, and `InstanceSpecification`s representing nested Nodes or Artifacts, may also be deployment targets.
- **DeploymentTarget** (§19.5.6, abstract; specialisations `Node`, `InstanceSpecification`, `Property`): owns `deployment [0..*]` and has a *derived* `/deployedElement`, "the set of elements that are manifested in an Artifact that is involved in Deployment to a DeploymentTarget". The OCL derivation is: `deployment.deployedArtifact->select(oclIsKindOf(Artifact))->collect(oclAsType(Artifact).manifestation)->collect(utilizedElement)->asSet()`.
- **Artifact** (§19.5.1): "the specification of a physical piece of information that is used or produced by a software development process, or by deployment and operation of a system … An artifact is the source of a deployment to a node." It has the attribute `fileName : String [0..1]` ("file system name, universal resource locator"), owns `manifestation [0..*]`, and can have `nestedArtifact`s. Artifacts "may be multiply-instantiated so that different instances may be deployed to various DeploymentTargets, each with separate property values" (§19.3.3).
- Standard artifact stereotypes (Table 22.1, StandardProfile): «File», with subclasses «Document», «Executable», «Library», plus «Script» and «Source». Profiles may specialise them further (e.g. «jar» under «executable») (§19.3.3, Table 22.1).
- **Manifestation** (§19.5.9): "the concrete physical rendering of one or more model elements by an artifact". It specialises `Abstraction`, has `utilizedElement : PackageableElement [1..1]`, and is drawn as a dashed open arrow with «manifest» (§19.3.4). Profiles may refine it, e.g. «tool generated» vs «custom code».
- **Component → Artifact link** (§11.6.3.1): "A Component is modeled throughout the development life cycle and successively refined into deployment and run-time. A Component may be manifested by one or more Artifacts, and in turn, that Artifact may be deployed to its execution environment. A DeploymentSpecification may define values that parameterize the Component's execution."
- **Node** (§19.4.3, §19.5.10): "computational resource upon which artifacts may be deployed for execution. Nodes can be interconnected through communication paths". "The internal structure of Nodes can only consist of other Nodes." The OCL constraint `internal_structure` is `inv: part->forAll(oclIsKindOf(Node))`. Nodes "acquire a set of associated elements derived from the Manifestation relationships of the Artifacts deployed on them."
- **Device** (§19.5.7): "a physical computational resource with processing capability upon which artifacts may be deployed for execution. Devices may be complex (i.e., they may consist of other devices)". Example stereotypes: «application server», «client workstation», «mobile device», «embedded device» (§19.4.3).
- **ExecutionEnvironment** (§19.5.8): "a node that offers an execution environment for specific types of components that are deployed on it in the form of executable artifacts". Typically nested in a Device, and nestable itself ("a database ExecutionEnvironment might be nested in an operating system ExecutionEnvironment"). Example profile stereotypes: «OS», «workflow engine», «database system», «J2EE container» (§19.4.3).
- **CommunicationPath** (§19.5.2): "an association between two deployment targets, through which they are able to exchange signals and messages". The OCL constraint `association_ends` is `inv: endType->forAll(oclIsKindOf(DeploymentTarget))`. It is drawn as an ordinary association line (§19.4.4).
- **DeploymentSpecification** (§19.5.5, specialises Artifact): "a set of properties that determine execution parameters of a component artifact that is deployed on a node"; attributes `deploymentLocation`, `executionLocation`. "An artifact that reifies or implements deployment specification properties is a deployment descriptor." The spec gives two constraints:
  - `deployment_target`: `inv: deployment->forAll(location.oclIsKindOf(ExecutionEnvironment))`.
  - `deployed_elements`: `inv: deployment->forAll(location.deployedElement->forAll(oclIsKindOf(Component)))`.
  - Non-normative example stereotypes are «concurrencyMode» {thread, process, none} and «transactionMode» {transaction, nestedTransaction, none} (§19.2.3).
- **Notation** (§19.2.4, §19.4.4): nodes are drawn as a 3-D cube. Deployed elements may be drawn *inside* the cube without a label, *outside* with a dashed «deploy» arrow "generally drawn from DeployedArtifacts to the DeployedTargets", or as a textual list. Keywords: «device», «executionEnvironment», «artifact» (or a document icon), «deployment spec». Instance names are underlined (underlining may be omitted for artifact instances).

**C4 model deployment diagram [PRACT]** — [c4model.com, Deployment diagram](https://c4model.com/diagrams/deployment)
- Shows "how instances of software systems" are placed on infrastructure "within a single deployment environment" (e.g. production, staging, development); it is "based on the UML deployment diagram".
- Primary elements: deployment nodes, software system instances, container instances. Supporting elements: infrastructure nodes (DNS, load balancers, firewalls).
- Deployment nodes include physical servers, VMs, cloud platforms, Docker containers, and execution environments (database server, application server). "Deployment nodes can be nested."
- Audience: architects, developers, infrastructure and operations staff. Icons are allowed only if explained in the diagram key or legend.

**arc42 §7 Deployment View [PRACT]** — [docs.arc42.org/section-7](https://docs.arc42.org/section-7/)
- Describes the technical infrastructure and "the mapping of (software) building blocks to that infrastructure elements"; "Software does not run without hardware."
- Level 1 is an overview: distribution across locations, environments and computers, physical channels, rationale, quality and performance features, and the building-block→infrastructure mapping (tables allowed). Level 2 zooms into selected Level 1 nodes.
- Repeat the section for each environment (dev/test/prod). Use UML deployment diagrams (possibly nested) for complex infrastructure. Capture only the infrastructure needed to show where building blocks run.

### Inferences
- **Well-formedness checks implementable in code** (each maps to a spec constraint above): (W1) every node's nested children are Nodes, so an Artifact or Component is never a structural part of a Node and appears only via Deployment; (W2) every CommunicationPath end is a Node or another DeploymentTarget; (W3) every Deployment has exactly one target; (W4) a DeploymentSpecification is used only on a deployment whose target is an ExecutionEnvironment, and the configured deployed elements are Components; (W5) a Manifestation has exactly one utilizedElement; (W6) `deployedElement` of a node is *computed* from deployment + manifestation, never stored. For the pipeline: store `component → artifact` (manifest) and `artifact → node` (deploy), and let code derive "components per node".
- **Common modelling mistakes** (the spec does not list these as "mistakes"; they are the inverse of its constraints, and I found no authoritative "anti-pattern" catalogue): drawing a component directly inside a node or deploying a component without an artifact (UML 2.x makes artifacts the only deployable unit); nesting artifacts or components as Node *parts*; omitting CommunicationPaths and implying connectivity through component dependencies; mixing type-level and instance-level nodes in one diagram (e.g. "AppServer" and ":app-server-1"); communication paths that do not cover every component-level dependency crossing nodes; showing several environments in one diagram (C4 and arc42 both scope a diagram to one environment).
- **Traceability rule for 4.8**: each cross-node component interaction in the integrated architecture should be "carried" by at least one CommunicationPath between the nodes hosting the manifesting artifacts. That is the deployment analogue of the repo's "edge without source" finding, and a natural Tier-2 finding (non-blocking).
- C4's "container" (separately deployable or runnable unit) matches the UML Artifact + ExecutionEnvironment pair better than the UML Component. A quantum-level deployment unit can be rendered as one artifact (or a nested set) per C4 container.

### Gaps
- I did not find an authoritative, peer-reviewed catalogue of UML deployment-diagram modelling errors. The "common mistakes" list above is derived from spec constraints.
- The UML text has editorial inconsistencies: it uses "DeployedTarget" and "DeploymentArtifact" in places for DeploymentTarget and DeployedArtifact (§19.2.3–19.2.4). Use the classifier names from §19.5.

---

## Q2. PlantUML deployment-diagram capabilities and limits

### Takeaway
PlantUML can render every UML deployment construct well enough: nested `node`/`artifact`/`database`/`queue`/`cloud`, stereotypes, labelled links, dashed «deploy»/«manifest» arrows, and ports. Layout is delegated to Graphviz, though, so a generator controls structure and labels but not exact placement.

### Cited Findings
- Element keywords for deployment diagrams: `action, actor, agent, artifact, boundary, card, circle, cloud, collections, component, control, database, entity, file, folder, frame, hexagon, interface, label, node, package, person, process, queue, rectangle, stack, storage, usecase` — [PlantUML deployment diagram docs [TOOL]](https://plantuml.com/deployment-diagram)
- Nestable elements: `action, artifact, card, cloud, component, database, file, folder, frame, hexagon, node, package, process, queue, rectangle, stack, storage` (e.g. `cloud vpc { node ec2 { stack stack } }`). Aliases: `node Node1 as n1` — [PlantUML [TOOL]](https://plantuml.com/deployment-diagram)
- Links: `--`, `..`, `~~`, `==`, with a label after `:` (`node1 -- node2 : label1`). Many arrowheads (`-->`, `--*`, `--o`, `--+`, `--#`, `-->>`, `--0`, `--^`, `--(0`). Bracketed styles `-[dashed]->`, `-[dotted]->`, `-[hidden]->`, colour and thickness — [PlantUML [TOOL]](https://plantuml.com/deployment-diagram)
- Stereotypes: `node n <<device>>`, styled by `<style> .stereo {…}` or `skinparam … <<Stereo>>` — [PlantUML [TOOL]](https://plantuml.com/deployment-diagram)
- Ports: `port`, `portin`, `portout` inside a node (`node node { port p1 }` then `c --> p1`) — [PlantUML [TOOL]](https://plantuml.com/deployment-diagram)
- Layout: top-to-bottom by default, `left to right direction` available. The default engine is Graphviz, and `!pragma layout smetana` selects the built-in engine. Nesting declaration order matters and differs by engine (Graphviz: "Nested element first, then simple element"; Smetana reverses this). Mixing deployment elements into class or object diagrams requires `allowmixing` — [PlantUML [TOOL]](https://plantuml.com/deployment-diagram)

### Inferences
- **UML → PlantUML mapping a generator can use deterministically:** Device → `node X <<device>>`; ExecutionEnvironment → nested `node Y <<executionEnvironment>>` (or `<<container runtime>>`, `<<database system>>`); Artifact → `artifact a <<executable>>` (or `<<file>>`, `<<library>>`); a database schema artefact → `database` (or `artifact <<schema>>`) inside the DBMS execution environment; message broker → `queue` inside its execution environment; external or SaaS → `cloud`; CommunicationPath → solid `--` with protocol label (`: HTTPS/REST`, `: AMQP`); Deployment drawn outside a node → `a ..> n : <<deploy>>`; Manifestation → `a ..> c : <<manifest>>` (needs `component` elements in the same diagram, which PlantUML deployment syntax permits); DeploymentSpecification → `artifact spec <<deployment spec>>` with a dependency to the deployed artefact.
- Prefer **nesting** (artifact inside node) over «deploy» arrows. It is the UML-preferred notation (§19.2.4) and gives Graphviz fewer edges to route. Keep «manifest» arrows in a separate "component→artifact" view or a table if diagrams get dense.
- Limits that matter for automation: no guaranteed placement (use `-[hidden]-` links or `together {}` for hints); dense cross-cluster edges degrade Graphviz layout; nested-cluster layout depends on declaration order. The repo's existing `8-render` (PlantUML jar via child process) can be reused unchanged.

### Gaps
- PlantUML docs give no quantitative limits (max nodes or edges before layout degrades). This would need empirical testing on mama-crm-sized models.

---

## Q3. TOSCA, Docker Compose and Kubernetes as intermediate or generated deployment models; quantum → deployment unit

### Takeaway
TOSCA is the only *standard* deployment-topology language whose core concepts (node templates, typed relationships, requirement→capability fulfilment, placement policies, groups) line up with UML deployment, so it is a good conceptual model for the pipeline's internal deployment JSON. TOSCA 2.0 (OASIS Standard, 2025) dropped the normative types, though, so you would have to pick or author a profile. Docker Compose and Kubernetes manifests are better as *generated, tool-validatable* outputs than as the internal model.

### Cited Findings
**TOSCA 2.0 [STD]** — [OASIS TOSCA v2.0](https://docs.oasis-open.org/tosca/TOSCA/v2.0/TOSCA-v2.0.html); approval press release: [OASIS](https://www.oasis-open.org/?p=13225)
- Status: the document is stage "OS" dated 22 July 2025 and replaces TOSCA 1.0 and the Simple Profile in YAML v1.3 (editors Lauwers, Curescu). The OASIS press release reports approval as an OASIS Standard on 9 September 2025, so the two dates differ: the first is the document stage date, the second the announcement.
- Purpose: a language for describing "components and their relationships as a service topology" plus lifecycle management by orchestration, "agnostic to specific technological and commercial ecosystems".
- Service template: "captures the design of a entire system or service". Node template: "captures the design of an individual component". Relationship templates are unidirectional.
- "Capabilities represent features exposed by components that can be targeted by requirements of other components." "A requirement defined in one node template is fulfilled by establishing a relationship to a corresponding capability." A requirement with no explicit target is a "dangling requirement" that the processor fulfils at deployment time, optionally constrained by a `node_filter`.
- Substitution mapping: a node can be decomposed into a substituting service template with "the same façade".
- Design-time validation: a parser checks templates against types so that "many kinds of errors [are] flagged at service design time rather than at service deployment time".
- "TOSCA v2.0 removes the Simple Profile type definitions from the standard"; these are "now managed as an open source project".

**TOSCA Simple Profile in YAML v1.3 [STD]** (OASIS Standard, 26 February 2020) — [OASIS](https://docs.oasis-open.org/tosca/TOSCA-Simple-Profile-YAML/v1.3/TOSCA-Simple-Profile-YAML-v1.3.html)
- Normative types include `tosca.nodes.Compute` (host capability with `num_cpus`, `disk_size`, `mem_size`; os capability), `tosca.nodes.SoftwareComponent` (has a predefined `host` requirement "fulfilled by pointing to a node template of type tosca.nodes.Compute"), `tosca.nodes.DBMS` (e.g. `DBMS.MySQL`), `tosca.nodes.Container.Application` ("an application that requires Container-level virtualization technology"), `tosca.nodes.LoadBalancer`, and the relationships `tosca.relationships.HostedOn` and `tosca.relationships.ConnectsTo`.
- `tosca.policies.Placement` is "the default (root) TOSCA Policy Type definition that is used to govern placement of TOSCA nodes or groups of nodes". Groups (`tosca.groups.Root`, `members: [...]`) express components "scaled as a unit".

**Docker Compose [TOOL]** — [docker compose config](https://docs.docker.com/reference/cli/docker/compose/config/)
- `docker compose config` will "Parse, resolve and render compose file in canonical format" ("the actual data model to be applied on the Docker Engine"), merging `-f` files, interpolating variables, expanding short notation. `--quiet` means "Only validate the configuration, don't print anything"; `--format yaml|json`.

**Kubernetes placement constraints [TOOL]** — [Kubernetes: Assigning Pods to Nodes](https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/)
- `nodeSelector`: "Kubernetes only schedules the Pod onto nodes that have each of the labels you specify."
- Node affinity: `requiredDuringSchedulingIgnoredDuringExecution` ("The scheduler can't schedule the Pod unless the rule is met") vs `preferredDuringSchedulingIgnoredDuringExecution` ("…If a matching node is not available, the scheduler still schedules the Pod").
- Inter-pod affinity and anti-affinity: "this Pod should (or … should not) run in an X if that X is already running one or more Pods that meet rule Y", where X is a topology domain expressed by `topologyKey` (e.g. `kubernetes.io/hostname`, `topology.kubernetes.io/zone`). Caveat: these rules "require substantial amounts of processing … We do not recommend using them in clusters larger than several hundred nodes." Topology spread constraints control spreading "among failure-domains such as regions, zones, nodes".

**Validators [TOOL]**
- kubeconform validates manifests against "the official Kubernetes OpenAPI specifications" converted to JSON Schema. `-strict` rejects unknown properties and duplicated keys, `-kubernetes-version` pins the schema version, and CRDs need extra schema locations. Server-side or controller checks "are not covered"; use `kubectl --dry-run=server` for those — [kubeconform README](https://github.com/yannh/kubeconform)

### Inferences
- **Internal deployment model shape (TOSCA-inspired, flat, LLM-schema-friendly):** records `node {id, kind: device|executionEnvironment|cloudService|unknown, parentId?, stereotype, environment}`, `artifact {id, kind: executable|file|library|schema|config|unknown, manifests: componentId[]}`, `deployment {artifactId, nodeId, replicas?}`, `communicationPath {fromNodeId, toNodeId, protocol, carries: interactionId[]}`, `placementConstraint {kind: colocate|separate|pinToNode|zoneSpread|dataResidency, subjects[], sourceReqIds[], label: explicit|inferred|unknown}`. These map 1:1 onto UML (Q1) and onto TOSCA (`HostedOn` ≈ deploy-to-node or nesting, `ConnectsTo` ≈ communication path, `Placement` policy and groups ≈ placement constraints). This fits the repo rule "object flat, enum, one relationship declared once".
- **Quantum → deployment unit:** if a quantum is by definition independently deployable, the default mapping is one quantum = one deployable unit. That means one artifact set (one container image or service) whose components all manifest into it, one Deployment record (with replicas), and one TOSCA-like group or Kubernetes Deployment. Shared data stores that belong to one quantum go inside that quantum's unit or are pinned beside it. A store shared across quanta is a finding, since it contradicts quantum independence.
- **Generate → validate loop:** emit Compose (local or on-premise deployments) and/or Kubernetes YAML *from the internal model by deterministic code*, not by LLM. Run `docker compose config --quiet` and `kubeconform -strict` as Tier-0 checks. That gives a cheap, verifiable "deployability" signal for the report's evaluation without needing a real cluster.
- TOSCA 2.0's lack of normative types and thin TypeScript tooling make it a poor *runtime* dependency. Cite it as the design basis and borrow its vocabulary instead.

### Gaps
- I did not verify current TOSCA tooling in TypeScript/Node. Known parsers (e.g. the OpenStack `tosca-parser`) are Python and target TOSCA 1.x.
- I did not fetch the published Simple Profile project that holds TOSCA 2.0 normative types (its repository location is not stated in the excerpt read).
- I did not re-read a primary definition of "architecture quantum" (Ford, Richards et al.) in this session. Other notes in this folder should supply the citation.

---

## Q4. Model-driven deployment and allocation optimisation research

### Takeaway
Component-to-node allocation is the single most studied degree of freedom in software architecture optimisation. The canonical formulation is binary variables x(c,h) with location, co-location and anti-co-location constraints plus resource capacities, and a multi-objective QoS function. The search space is |H|^|C|, so most work uses metaheuristics (NSGA-II style EAs), with exact MIP/MINLP for small instances. Performance is predicted with queueing models (LQN, PCM simulation).

### Cited Findings
**Aleti, Buhnova, Grunske, Koziolek, Meedeniya, "Software Architecture Optimization Methods: A Systematic Literature Review", IEEE TSE 39(5):658–683, 2013, DOI 10.1109/TSE.2012.64 [RES]** — [author PDF mirror](https://romisatriawahono.net/lecture/rm/survey/software%20engineering/Software%20Architecture/Aleti%20-%20Software%20Architecture%20Optimization%20Methods%20-%202013.pdf); [KIT repository](https://publikationen.bibliothek.kit.edu/1000038227/153422745)
- The review covers 188 papers (1992–2011).
- "Allocation" is "a broader term to 'Deployment'". Allocation, hardware replication and hardware selection are "the most intensively studied degrees of freedom with 31, 21, and 20 percent". Next come software replication (18%), scheduling (17%), component selection (16%) and service selection (15%).
- For performance (the most frequent quality attribute), the most common degrees of freedom are allocation (44%), scheduling (30%) and service selection (24%).
- 26% of papers ignore constraints. Where constraints exist, the most common are cost (17%), performance (14%), weight (11%) and physical (7%); memory (5%) and reliability (4%) are rare. Constraint handling: prohibition 44%, penalty 19%, repair 5%; 32% describe no technique.
- Approximate methods (mostly metaheuristics, EAs prominent) account for 78%, and exact methods for 20%. Single-objective 39%, multi-objective 31%, multiple-to-single 27%. Design-time approaches (67%) far outnumber runtime ones (32%).
- Performance is evaluated with queueing networks, execution graphs and Markov chains; reliability with Markov chains and fault trees.
- Validation is weak: simple examples 27%, academic case studies 16%, industrial 16%, benchmark comparison 4%.

**Malek, Medvidovic, Mikic-Rakic, "An Extensible Framework for Improving a Distributed Software System's Deployment Architecture", IEEE TSE 38(1), 2012 [RES]** — [PDF](https://seal.ics.uci.edu/publications/2012TSE.pdf)
- Defines the deployment architecture as the "allocation of software components to hardware nodes", which "can have a significant impact on its quality of service".
- Model: hosts H with parameters (memory, CPU), components C with parameters (required memory), network links N (bandwidth, reliability), logical interaction links I (frequency, event size), services S, QoS dimensions Q, and users U with utility functions. DepSpace is the set of all mappings, with |DepSpace| = |H|^|C|.
- Constraints: parameter constraints `pcSatisfied` (e.g. memory, bandwidth). `loc(c,h)` says whether c may be deployed on h. `colloc(c1,c2)` is +1 if they must share a host, −1 if they must not (e.g. "primary and backup of the same service"), 0 if free.
- The objective maximises `overallUtil` (aggregate user utility across QoS dimensions such as availability and latency).
- Algorithms: MINLP and MIP with binary x(c,h) (|C|×|H| variables), plus greedy and genetic heuristics. The authors note "The problem space is exponential", so most algorithms are heuristic. Fixing components to hosts shrinks the exact search to ∏_c Σ_h loc(c,h).

**Becker, Koziolek, Reussner, "The Palladio component model for model-driven performance prediction", JSS 82(1):3–22, 2009, DOI 10.1016/j.jss.2008.03.066 [RES]** — [KIT listing](https://publikationen.bibliothek.kit.edu/1000007341/32662)
- The PCM separates component specifications, assembly, *resource environment* and *allocation* (the PCM technical report has "Resource Environment" and "Allocation" sections). Only headings were visible in this session; see the gap below.

**Martens, Koziolek, Becker, Reussner, "Automatically Improve Software Architecture Models for Performance, Reliability, and Cost Using Evolutionary Algorithms", ICPE 2010 (the PerOpteryx approach) [RES]** — [PDF](https://research.spec.org/icpe_proceedings/2010/p105.pdf)
- "Starting with a given initial architectural model, the approach iteratively modifies and evaluates architectural models … applies a multi-criteria genetic algorithm to software architectures modelled with the Palladio Component Model", predicting performance (PCM2LQN → LQN solver, or SimuCom simulation), reliability and cost.
- It searches for Pareto-optimal candidates and investigated "more than 1200 alternative design candidates" in a business information system case. The degrees of freedom explored include processor speed, number of servers, component allocation and component selection.

### Inferences
- For a thesis-scale TypeScript pipeline the realistic design is: **LLM proposes a placement (judgement) → code checks hard constraints (loc / colloc / capacity / residency) → code computes metrics (cross-node edge count, replicas from queueing, rough cost) → findings, not blocking.** Full NSGA-II search is out of proportion. A small exhaustive or greedy search is feasible for tiny cases: clinic-size systems with about 5 quanta and 2–3 node kinds give 3^5 = 243 candidates.
- The Malek formulation (`loc`, `colloc` ∈ {+1, −1, 0}, capacity) maps directly onto Kubernetes (`nodeSelector` and node affinity ≈ loc; pod affinity ≈ colloc=+1; anti-affinity or topology spread ≈ colloc=−1). That gives a citable bridge from the research model to generated manifests.
- Aleti's validation statistics give a framing for the report's evaluation chapter: most prior work is validated only on examples. Running the pipeline on 5–8 cases with requirement-traceable placement is a defensible contribution.

### Gaps
- I did not read the full PCM JSS paper or the PerOpteryx QoSA 2011 tactics paper (Koziolek, Koziolek, Reussner), so details of the PCM allocation semantics are unverified here.
- Descartes Modeling Language (Kounev et al.) and "ArchOptions" were not researched within the tool budget. I found no source for "ArchOptions" in this session.
- I found no 2020–2026 survey that updates Aleti et al. specifically for container or cloud placement. Such surveys likely exist in the cloud-scheduling literature but were not located.

---

## Q5. Mapping requirement-level deployment constraints to decisions; traceability; queueing-based sizing

### Takeaway
Requirement statements map to a small set of constraint kinds: residency or locality ("runs locally, data must not leave the premises" → pin to on-premise nodes, no `cloud` nodes for data-holding artifacts), capacity or performance (N users plus latency target → replicas via Little's law and M/M/c), availability (target → replicas ≥ 2 plus anti-affinity or zone spread), and security zoning. Each constraint should carry its source requirement IDs so that every node, artifact placement and replica count is traceable or labelled inferred/unknown.

### Cited Findings
- M/M/c [SEC]: utilisation ρ = λ/(cμ); stable iff ρ < 1. Erlang C probability of waiting C(c, a) with a = λ/μ: C = [(cρ)^c/c! · 1/(1−ρ)] / [Σ_{k=0}^{c−1}(cρ)^k/k! + (cρ)^c/c! · 1/(1−ρ)]. Mean response time W = C(c,a)/(cμ−λ) + 1/μ — [Wikipedia, M/M/c queue](https://en.wikipedia.org/wiki/M/M/c_queue)
- Queueing networks and LQN are the standard performance-evaluation models in architecture optimisation — [Aleti et al. 2013](https://romisatriawahono.net/lecture/rm/survey/software%20engineering/Software%20Architecture/Aleti%20-%20Software%20Architecture%20Optimization%20Methods%20-%202013.pdf); PerOpteryx uses LQN — [Martens et al. 2010](https://research.spec.org/icpe_proceedings/2010/p105.pdf)
- Location and co-location restrictions are first-class constraints in deployment optimisation — [Malek et al. 2012](https://seal.ics.uci.edu/publications/2012TSE.pdf). Kubernetes expresses them as required/preferred node affinity and pod (anti-)affinity — [Kubernetes docs](https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/)
- arc42 asks the deployment view to record the *rationale* and *quality/performance features* for the infrastructure structure and the building-block mapping — [arc42 §7](https://docs.arc42.org/section-7/)

### Inferences
- **Worked sizing example (my computation, not from a source):** "p95 ≤ 2 s at 50 concurrent users".
  - Assume think time Z = 10 s and a target response R ≈ 1 s. The interactive response-time law (Little's law, X = N/(R+Z)) gives λ ≈ 50/11 ≈ 4.55 req/s.
  - Assume mean service time S = 0.2 s, so μ = 5/s.
  - c = 1: ρ = 0.91, mean R = 2.2 s, which already fails the target.
  - c = 2: ρ = 0.455, C = 0.284, mean R ≈ 0.25 s.
  - c = 3: ρ = 0.30, C = 0.072, mean R ≈ 0.21 s.
  - For a percentile, FCFS M/M/c gives the standard result P(Wq > t) = C·e^{−(cμ−λ)t}. For c = 2 that puts p95(Wq) ≈ 0.32 s; adding p95 of exponential service (≈ 3S = 0.6 s) gives a conservative ≈ 0.92 s ≤ 2 s. So 2 replicas meet the target, and availability would require ≥ 2 anyway.
  - The service time S and think time Z are *not* in typical requirements. They must be asked of the Solution Architect or labelled `assumed` (as with the repo's `assumedAnswer` rule). Replica counts derived from them are therefore provisional, matching the report's "results that depend on unresolved information are marked as provisional".
  - The waiting-time tail formula is a textbook M/M/c result that I did not re-verify from a fetched source.
- **Constraint → decision table (proposal):**
  - "Data must not leave premises" → `dataResidency(onPremise)` on every artifact manifesting a component that stores or processes the data. No `cloud` node may host them. Communication paths to external SaaS that carry the data become findings.
  - "Runs locally / single clinic" → single Device with Compose-style execution environments. Target Docker Compose, not Kubernetes.
  - "N concurrent users + latency" → replicas via the M/M/c calculation above, recorded with inputs.
  - "Availability 99.9%" → replicas ≥ 2 for that quantum, `separate` (anti-affinity) constraint, plus a finding if a single DB node remains a single point of failure.
  - "Separate security zone / PII" → distinct node or network zone; the communication path carries a protocol and encryption label.
- **Traceability:** every node, deployment, communication path and constraint carries `sourceReqIds[]` plus a label `explicit | inferred | unknown`, mirroring the repo's component-level rule. Coverage metric for 4.8: the share of deployment-relevant requirements (PQR on performance, availability, locality, security) that are linked to at least one deployment record.

### Gaps
- I found no peer-reviewed method specifically for extracting deployment constraints from natural-language requirements into placement constraints. This may be covered by the requirements-engineering literature (NFR classification) but was not located within budget.
- I found no authoritative source mapping availability percentages to replica counts (this depends on per-replica availability assumptions, e.g. A_total = 1 − (1−A)^n for independent replicas, which is a standard parallel-system formula that I did not re-verify here).

---

## Q6. LLM-generated infrastructure (IaC) 2020–2026: results, failure modes, validation

### Takeaway
LLMs are weak at producing *intent-correct* infrastructure. On IaC-Eval, GPT-4 reached pass@1 of only 19.36%. Knowledge injection raises technical validity to about 75% but intent alignment plateaus (the "Correctness-Congruence Gap"). Generated Kubernetes and Compose files often have lint or YAML errors, placeholders and missing production concerns. For 4.8 this argues for **LLM-for-judgement, code-for-artefacts**, with tool validation as a gate.

### Cited Findings
- **IaC-Eval** (Kon et al., NeurIPS 2024 Datasets and Benchmarks) [RES]: 458 human-curated AWS Terraform scenarios, each with an NL description and an "infrastructure intent specification" used to check user intent. The best model (GPT-4) scored pass@1 = 19.36%, against 86.6% on EvalPlus (Python). Few-shot, chain-of-thought and multi-turn prompting gave "limited improvements" — [NeurIPS proceedings](https://proceedings.neurips.cc/paper_files/paper/2024/hash/f26b29298ae8acd94bd7e839688e329b-Abstract.html); [poster page](https://neurips.cc/virtual/2024/poster/97835)
- **Nekrasov, Fossati, Kumara, Tamburri, van den Heuvel, "IaC Generation with LLMs: An Error Taxonomy and A Study on Configuration Knowledge Injection", arXiv:2512.14792 (Dec 2025)** [RES, preprint]: extends IaC-Eval with cloud emulation and automated error analysis and proposes an error taxonomy. Baseline overall success was 27.1%. With structured configuration knowledge injection (naive RAG → Graph RAG with inter-resource dependency modelling), technical validation rose to 75.3% and overall success to 62.6%. Intent alignment "plateaued", which the authors call the "Correctness-Congruence Gap": LLMs become proficient "coders" but remain limited "architects" — [arXiv](https://arxiv.org/abs/2512.14792). The taxonomy categories and percentages were not visible on the abstract page.
- **Ueno & Uchiumi, "Migrating Existing Container Workload to Kubernetes — LLM Based Approach and Evaluation", arXiv:2408.11428 (ICSME 2024 industry track)** [RES]: LLM-generated manifests are generally accurate on simple specification gaps but omit comments, are inaccurate for "atypical inputs with unclear intentions", "frequently do not adhere to YAML specifications" and include placeholders needing manual editing. The paper cites a prior study in which 35.8% of 98 ChatGPT-generated manifests had lint errors — [arXiv](https://arxiv.org/html/2408.11428v1)
- **"Specification-Driven DevOps for Multi-Service Environments", arXiv:2607.25141 (2026)** [RES, preprint]: a frontier LLM produced Dockerfiles and Compose files that became operational, with one requiring a base-image fix. It "consistently omitted network segmentation, multi-stage builds, dependency-layer caching" and other production concerns — [arXiv](https://arxiv.org/pdf/2607.25141). This is a search summary; the full text was not read.
- Validators: `kubeconform -strict` (schema plus duplicate keys; no server-side semantics) — [kubeconform](https://github.com/yannh/kubeconform); `docker compose config --quiet` (parse, merge, interpolate, validate) — [Docker docs](https://docs.docker.com/reference/cli/docker/compose/config/)

### Inferences
- Failure modes to design against in 4.8: (F1) intent mismatch (wrong placement or missing constraint), which tools cannot catch, so trace every decision to a requirement and surface it for review; (F2) syntactic or schema errors and duplicate keys, solved by generating YAML from typed records in code and validating with kubeconform and compose config; (F3) placeholders and hallucinated images or resources, solved by never letting the LLM write image names or versions (code emits `<to-be-decided>` explicitly as `unknown`); (F4) omitted cross-cutting concerns (network segmentation, replicas, health checks), which become Tier-2 rules (e.g. a "quantum with availability PQR has replicas < 2" finding).
- The Graph-RAG result (dependency modelling raises validity) supports feeding the LLM the *integrated architecture graph* (quanta, interactions, data ownership) as structured context rather than prose, which is consistent with the repo's "enum-per-call" approach.
- An evaluation metric for the report: the "deployability" rate (generated Compose/K8s passes validators) plus a requirement→deployment trace rate. These are cheaper and more objective than intent judgement, which still needs a manual sample.

### Gaps
- Per-model IaC-Eval scores beyond GPT-4, and the Nekrasov et al. taxonomy categories, were not extracted (abstract pages only).
- I found no benchmark specifically for LLM generation of *UML deployment models* (as opposed to IaC) from requirements as of December 2026. The LLM-for-architecture landscape is covered by the sibling note `llm_architecture_sota.md` in this folder.
- Policy-as-code checks (OPA/Conftest, Kyverno, Checkov) were not researched within budget.
