"""Random quantum profiles → the style stage's Python engine (oracle) → parity fixture for the TS port.

    python3 parity_oracle.py <style_selection/engine dir> cases.json 60 20261202
    python3 parity_oracle.py <style_selection/engine dir> --worked-example <out dir>   # the §5 gold CSVs

The engine is the Python reference of the style report (v0.13, Beta scale). It is not in this repo; it lives in
the stage's deliverables (style_selection/engine). The fixture was produced with l2_bundle.py sha256 e18717207be1…
and s3_pooling.py sha256 7396200b0ea5…. The engine reads this repo's knowledge/style-selection/ (not its own
final/ copy), so the TS port and the oracle see the same data. Regenerate only when the engine or the datasets
change; the TS check is eval/style-parity.ts.

The fixture rests on practice cases PC01-PC19 and the Model A rows of ALRAZGAN2025_T4. Rows added later are live data
only, and the TS check leaves them out (ENGINE_CASE_IDS and ENGINE_MODEL_A_SOURCES in 12-style/knowledge.ts). To get
the same fixture again, run this script from a copy of knowledge/style-selection/ without those later rows.

Since 2026-12-06 the TS stage has no S0 and no structural fit: the quanta's weights w_q,c come from the stage 4.5
hand-off, the system weights are their mean (each quantum counts the same), and U_L1 = U_char. The engine still has
both, so this oracle runs it with η = 0 (an E7 row with default 0 is added to a temporary copy of
expert_parameters.csv, and the structural-fit directions are empty) and passes it the mean of the quanta's weights
as system weights. With η = 0, (1 − η)·U_char + η·SF is U_char exactly.
"""
import json
import os
import random
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, sys.argv[1])
import l2_bundle  # noqa: E402
from l2_bundle import run  # noqa: E402
from s3_pooling import Evidence  # noqa: E402

# Point the engine at the repo's datasets: it expects <root>/final/expert_parameters.csv and final/datasets/.
KNOWLEDGE = Path(__file__).resolve().parent.parent
_root = Path(tempfile.mkdtemp())
(_root / "final").mkdir()
_params = (KNOWLEDGE / "expert_parameters.csv").read_text(encoding="utf-8").rstrip("\r\n")
(_root / "final" / "expert_parameters.csv").write_text(
    _params + "\r\nE7,oracle,—,Share of structural fit in the L1 score (removed from the TS stage),eta,0,0,—,—,—,—\r\n",
    encoding="utf-8")
os.symlink(KNOWLEDGE, _root / "final" / "datasets")
l2_bundle.ROOT = _root
l2_bundle.COMP = KNOWLEDGE / "04_compatibility"
l2_bundle.load_directions = lambda: {}
NO_SIGNALS = {}


def system_weights(quanta):
    """w_c = (1/|Q|)·Σ_q w_q,c, as systemWeights in step.ts."""
    out = {}
    for w in quanta.values():
        for c, x in w.items():
            out[c] = out.get(c, 0) + x / len(quanta)
    return out


if len(sys.argv) > 2 and sys.argv[2] == "--worked-example":
    import csv
    wdir = Path(sys.argv[3])
    we = json.loads((KNOWLEDGE / "worked-example" / "quanta.json").read_text(encoding="utf-8"))
    names = {q["id"]: f'{q["id"]} {q["label"]}' for q in we["quanta"]}
    qw = {names[q["id"]]: {c["name"]: c["weight"] for c in q["characteristics"]} for q in we["quanta"]}
    res = run(Evidence.load(KNOWLEDGE, _root / "final" / "expert_parameters.csv"), system_weights(qw), qw, NO_SIGNALS)
    with open(wdir / "worked_example_beta_L1.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["L1", "N", "U_L1", "flags"])
        for d in res["l1"]:
            w.writerow([d["style"], round(d["N"], 2), round(d["U_L1"], 3), ";".join(d["flags"])])
    with open(wdir / "worked_example_beta_L2.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["L1", "quantum", "style", "fit", "compat", "final", "runner_up", "flags"])
        for b in res["bundles"]:
            for q, r in b["quanta"].items():
                best, ru = r["best"], r["runner_up"]
                w.writerow([b["L1"], q, best["style"], round(best["fit"], 3), best["C"], round(best["final"], 3),
                            f"{ru['style']} ({ru['final']:.3f})", ";".join(r["flags"])])
    with open(wdir / "worked_example_beta_bundles.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["L1", "U_L1", "Q_mean_final", "B", "coherence", "distinct_L2_styles"])
        for b in res["bundles"]:
            w.writerow([b["L1"], round(b["U_L1"], 3), round(b["Q"], 3), round(b["B"], 3), round(b["coherence"], 3), b["distinct_L2"]])
    print(f"worked example → {wdir}")
    sys.exit(0)

OUT, N, SEED = sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 60, int(sys.argv[4]) if len(sys.argv) > 4 else 20261202
rnd = random.Random(SEED)

CHARS = ["deployability", "elasticity", "evolutionary", "fault_tolerance", "modularity", "overall_cost", "performance",
         "reliability", "scalability", "simplicity", "testability",
         "availability", "maintainability", "modifiability", "consistency", "security", "cost", "evolvability"]
SHAPES = ["event_stream", "plugin_variability", "request_response", "sequential_pipeline", "unknown"]
TEAMS = ["many_teams", "single_team", "small_team", "unknown"]
TOPO = ["database_per_service", "event_log", "in_memory_grid", "in_process", "queue_per_service", "shared", "unknown"]


def weights(k_min, k_max):
    names = rnd.sample(CHARS, rnd.randint(k_min, k_max))
    raw = [rnd.randint(1, 9) for _ in names]
    z = sum(raw)
    return {n: r / z for n, r in zip(names, raw)}


def maybe(d, key, values, p=0.6):
    if rnd.random() < p:
        d[key] = rnd.choice(values)


def profile():
    q = {}
    maybe(q, "workflow_shape", SHAPES)
    maybe(q, "team_scale", TEAMS)
    maybe(q, "data_topology", TOPO)
    maybe(q, "domain_complexity", ["low", "high"], 0.3)
    maybe(q, "complexity_manageable_as_monolith", [True, False], 0.3)
    if rnd.random() < 0.4:
        q["deployment_profile"] = {"independent_release_needed": rnd.choice([True, False]),
                                   "required_deployment_units": rnd.choice(["single", "multiple", "either"])}
    if rnd.random() < 0.4:
        q["scaling_profile"] = {"hotspot_share": rnd.choice([0.5, 0.8, 0.9]), "peak_to_avg": rnd.choice([2, 5, 10])}
    if rnd.random() < 0.4:
        q["data_profile"] = {"eventual_consistency_acceptable": rnd.choice([True, False]),
                             "shared_db_required": rnd.choice([True, False]),
                             "working_set_fits_memory": rnd.choice([True, False])}
    if rnd.random() < 0.2:
        q["change_profile"] = {"release_cadence": rnd.choice(["high", "low"])}
    return q


def py_ctx(q, org, system):
    """The engine reads case features at the top level and guideline paths under q./org./system."""
    ctx = {"q": q, "org": org, "system": system}
    for k in ("workflow_shape", "team_scale", "data_topology"):
        if k in q:
            ctx[k] = q[k]
    return ctx


ev = Evidence.load(KNOWLEDGE, _root / "final" / "expert_parameters.csv")
cases = []
for i in range(N):
    nq = rnd.randint(2, 6)
    ids = [f"Q{j + 1}" for j in range(nq)]
    org = {}
    maybe(org, "devops_maturity", ["low", "medium", "high"], 0.5)
    maybe(org, "team_count_for_q", [1, 3], 0.3)
    system = {}
    if rnd.random() < 0.3:
        system = {"greenfield": rnd.choice([True, False]), "current_style": rnd.choice(["layered", "n_tier", "microservices"])}
    sys_profile = profile()
    quanta = [{"id": q, "label": "", "characteristics": [{"name": n, "weight": w} for n, w in weights(1, 4).items()],
               "profile": profile()} for q in ids]

    edges = [{"from": rnd.choice(ids), "to": rnd.choice(ids), "mode": rnd.choice(["SYNC", "ASYNC", "UNKNOWN"])}
             for _ in range(rnd.randint(0, 3 * nq))]
    stores = [{"id": f"S{j}", "policy": rnd.choice(["KEEP_SHARED", "SPLITTABLE", "UNKNOWN"]),
               "quanta": sorted(set(rnd.sample(ids, rnd.randint(1, min(3, nq)))))} for j in range(rnd.randint(0, nq))]
    must = [{"id": f"M{j}", "quanta": [rnd.choice(ids), rnd.choice(ids)]} for j in range(rnd.randint(0, nq))]

    qw = {q["id"]: {c["name"]: c["weight"] for c in q["characteristics"]} for q in quanta}
    res = run(ev, system_weights(qw), qw, NO_SIGNALS,
              system_context=py_ctx(sys_profile, org, system),
              quanta_context={q["id"]: py_ctx(q["profile"], org, system) for q in quanta})

    expected = {
        "l1": [{"style": d["style"], "n": d["N"], "uL1": d["U_L1"],
                "lowEvidence": "LOW_EVIDENCE" in d["flags"]} for d in res["l1"]],
        "bundles": [{"l1": b["L1"], "q": b["Q"], "b": b["B"], "coherence": b["coherence"], "distinctL2": b["distinct_L2"],
                     "quanta": [{"quantumId": q, "best": r["best"]["style"], "fit": r["best"]["fit"], "c": r["best"]["C"],
                                 "final": r["best"]["final"], "runnerUp": r["runner_up"]["style"],
                                 "runnerUpFinal": r["runner_up"]["final"], "excluded": sorted(r["excluded"]),
                                 "flags": sorted(f for f in r["flags"])} for q, r in b["quanta"].items()]}
                    for b in res["bundles"]],
    }
    cases.append({"id": f"P{i + 1:03d}", "input": {
        "system": {"id": f"parity-{i + 1:03d}", "name": ""},
        "profile": sys_profile, "org": org, "facts": system,
        "quanta": quanta, "edges": edges, "stores": stores, "mustLinks": must}, "expected": expected})

with open(OUT, "w") as out:
    json.dump({"generator": "parity_oracle.py", "seed": SEED, "engine": "style_selection/engine (l2_bundle.run, v0.13 Beta scale, eta = 0, system weights = mean of the quanta's)",
               "cases": cases}, out, separators=(",", ":"))
    out.write("\n")
print(f"{len(cases)} cases → {OUT}")
