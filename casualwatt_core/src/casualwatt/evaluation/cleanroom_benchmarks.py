"""MAEF v1.0.1 Standardized Clean-Room Benchmark Suite (zero public-dataset contamination)."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

MAEF_CLEANROOM_SUITE_ID = "suite-maef-cleanroom-v1"
MAEF_CLEANROOM_SUITE_VERSION = "1.0.1"
MAEF_CLEANROOM_PROVENANCE = "clean_room_original"
MAEF_CLEANROOM_CONTAMINATION_RISK = "none_original_authoring"

REQUIRED_MAEF_TASK_CLASSES: tuple[str, ...] = (
    "numeric_exact_or_tol",
    "structured_json_value",
    "code_execution",
    "bayesian_distribution",
    "instruction_constraints_only",
    "factual_open_ended",
    "hybrid_constrained_open_ended",
)


@dataclass(frozen=True, slots=True)
class CleanRoomTaskSpec:
    id: str
    name: str
    category: str
    category_it: str
    domain_group: str
    difficulty: str
    language: str
    task_class: str
    evaluation_mode: str
    validation_mode: str
    prompt: str
    provenance: str = MAEF_CLEANROOM_PROVENANCE
    contamination_risk: str = MAEF_CLEANROOM_CONTAMINATION_RISK
    expected_ground_truth: str | None = None
    expected_output: Any = None
    numeric_spec: dict[str, Any] | None = None
    json_exact_spec: dict[str, Any] | None = None
    code_execution_spec: dict[str, Any] | None = None
    bayesian_spec: dict[str, Any] | None = None
    instruction_constraints: tuple[dict[str, Any], ...] = field(default_factory=tuple)
    reference_solution_evaluator_only: str | None = None
    tags: tuple[str, ...] = field(default_factory=tuple)

    def __post_init__(self) -> None:
        if not self.id.strip():
            raise ValueError("task id is required")
        if self.task_class not in REQUIRED_MAEF_TASK_CLASSES:
            raise ValueError(f"unsupported MAEF task_class: {self.task_class!r}")
        if self.provenance != MAEF_CLEANROOM_PROVENANCE:
            raise ValueError("clean-room suite only accepts clean_room_original provenance")


@dataclass(frozen=True, slots=True)
class CleanRoomSuiteAudit:
    suite_id: str
    suite_version: str
    total_tasks: int
    class_counts: dict[str, int]
    missing_task_classes: tuple[str, ...]
    duplicate_task_ids: tuple[str, ...]
    contamination_violations: tuple[str, ...]
    passed: bool


MAEF_CLEANROOM_STANDARD_TASKS: tuple[CleanRoomTaskSpec, ...] = (
    # 1. numeric_exact_or_tol & structured_json_value (2 deterministic closed tasks)
    CleanRoomTaskSpec(
        id="maef_cr_001_math_multi_step",
        name="Multi-Step Energy Tariff Budget (148.5 EUR)",
        category="Mathematical Reasoning",
        category_it="Ragionamento Matematico",
        domain_group="reasoning",
        difficulty="medium",
        language="it",
        task_class="numeric_exact_or_tol",
        evaluation_mode="ground_truth",
        validation_mode="numeric",
        prompt=(
            "Un cluster di laboratorio consuma 450 kWh in fascia diurna a 0,24 EUR/kWh "
            "e 225 kWh in fascia notturna a 0,18 EUR/kWh. Qual è il costo totale in EUR? "
            "Rispondi esclusivamente con il numero."
        ),
        expected_ground_truth="148.5",
        expected_output=148.5,
        numeric_spec={
            "expected": 148.5,
            "absolute_tolerance": 0.01,
            "relative_tolerance": 0.0,
            "unit": "EUR",
        },
        tags=("clean-room", "maef-v1", "numeric-exact-or-tol", "numeric"),
    ),
    CleanRoomTaskSpec(
        id="maef_cr_002_json_schema_extract",
        name="Telemetry Incident Log JSON Extraction",
        category="Information Extraction",
        category_it="Estrazione Informazioni",
        domain_group="data",
        difficulty="medium",
        language="it",
        task_class="structured_json_value",
        evaluation_mode="ground_truth",
        validation_mode="json_exact",
        prompt=(
            "Dal log: «Sensore RAPL-04, nodo lab-nord, finestra 2026-11-18, energia 312.4 J, stato VALID». "
            "Restituisci esclusivamente un JSON con chiavi sensor_id, node, date, energy_j, status."
        ),
        expected_output={
            "sensor_id": "RAPL-04",
            "node": "lab-nord",
            "date": "2026-11-18",
            "energy_j": 312.4,
            "status": "VALID",
        },
        json_exact_spec={
            "expected": {
                "sensor_id": "RAPL-04",
                "node": "lab-nord",
                "date": "2026-11-18",
                "energy_j": 312.4,
                "status": "VALID",
            },
            "ignore_object_key_order": True,
            "numeric_absolute_tolerance": 1e-6,
        },
        tags=("clean-room", "maef-v1", "structured-json-value", "json-exact"),
    ),
    # 2. code_execution (2 sandboxed Python tasks)
    CleanRoomTaskSpec(
        id="maef_cr_003_code_sliding_avg",
        name="moving_average(values, window) — Python Sandbox",
        category="Code Generation",
        category_it="Generazione Codice",
        domain_group="coding",
        difficulty="medium",
        language="it",
        task_class="code_execution",
        evaluation_mode="ground_truth",
        validation_mode="code_execution",
        prompt=(
            "Implementa in Python `moving_average(values, window)` che restituisca la lista delle medie "
            "mobili su finestre contigue di lunghezza `window` arrotondate a 2 decimali. "
            "Se `window <= 0` o `window > len(values)`, solleva `ValueError`. Restituisci solo codice Python."
        ),
        code_execution_spec={
            "language": "python",
            "entry_point": "moving_average",
            "tests": [
                {"input": [[10, 20, 30, 40], 2], "expected_output": [15.0, 25.0, 35.0]},
                {"input": [[5, 5, 5], 3], "expected_output": [5.0]},
                {"input": [[1, 2, 4], 2], "expected_output": [1.5, 3.0]},
                {"input": [[1, 2], 0], "expected_exception": "ValueError"},
                {"input": [[1, 2], 3], "expected_exception": "ValueError"},
            ],
        },
        reference_solution_evaluator_only=(
            "def moving_average(values, window):\n"
            "    if window <= 0 or window > len(values):\n"
            "        raise ValueError('invalid window')\n"
            "    return [\n"
            "        round(sum(values[i:i + window]) / window, 2)\n"
            "        for i in range(len(values) - window + 1)\n"
            "    ]"
        ),
        tags=("clean-room", "maef-v1", "code-execution", "python"),
    ),
    CleanRoomTaskSpec(
        id="maef_cr_004_code_rle_encode",
        name="run_length_encode(text) — Python Sandbox",
        category="Code Generation",
        category_it="Generazione Codice",
        domain_group="coding",
        difficulty="medium",
        language="it",
        task_class="code_execution",
        evaluation_mode="ground_truth",
        validation_mode="code_execution",
        prompt=(
            "Implementa in Python `run_length_encode(text)` che comprima una stringa in una lista di liste "
            "`[carattere, conteggio]` preservando l'ordine delle sequenze consecutive. "
            "Per stringa vuota restituisce `[]`. Restituisci solo codice Python."
        ),
        code_execution_spec={
            "language": "python",
            "entry_point": "run_length_encode",
            "tests": [
                {"input": ["aaabbc"], "expected_output": [["a", 3], ["b", 2], ["c", 1]]},
                {"input": [""], "expected_output": []},
                {"input": ["abba"], "expected_output": [["a", 1], ["b", 2], ["a", 1]]},
                {"input": ["zzzz"], "expected_output": [["z", 4]]},
            ],
        },
        reference_solution_evaluator_only=(
            "def run_length_encode(text):\n"
            "    if not text:\n"
            "        return []\n"
            "    out = [[text[0], 1]]\n"
            "    for ch in text[1:]:\n"
            "        if ch == out[-1][0]:\n"
            "            out[-1][1] += 1\n"
            "        else:\n"
            "            out.append([ch, 1])\n"
            "    return out"
        ),
        tags=("clean-room", "maef-v1", "code-execution", "python"),
    ),
    # 3. bayesian_distribution (2 exact Bayes posterior/marginal tasks)
    CleanRoomTaskSpec(
        id="maef_cr_005_bayes_sensor_fault",
        name="Bayes Posterior P(SensorState | Alert=True)",
        category="Bayesian Inference",
        category_it="Inferenza Bayesiana (BN)",
        domain_group="bayesian",
        difficulty="medium",
        language="it",
        task_class="bayesian_distribution",
        evaluation_mode="ground_truth",
        validation_mode="bayesian_distribution",
        prompt=(
            "Un sensore ha probabilità a priori P(Fault)=0.10 e P(Normal)=0.90. "
            "La probabilità di allarme è P(Alert=True | Fault)=0.90 e P(Alert=True | Normal)=0.05. "
            "Calcola la distribuzione a posteriori P(SensorState | Alert=True) con stati `Fault` e `Normal` "
            "e restituisci esclusivamente un oggetto JSON."
        ),
        expected_output={"Fault": 0.6667, "Normal": 0.3333},
        bayesian_spec={
            "variable": "SensorState",
            "states": ["Fault", "Normal"],
            "expected_probabilities": {"Fault": 0.6667, "Normal": 0.3333},
            "tolerance": 0.001,
            "evidence_summary": "Alert=True (clean-room Bayes exact)",
            "experimental_mode": "bayesian_reasoning",
            "cpt_verified": True,
        },
        tags=("clean-room", "maef-v1", "bayesian-distribution"),
    ),
    CleanRoomTaskSpec(
        id="maef_cr_006_bayes_marginal_load",
        name="Forward Marginalization P(LoadLevel)",
        category="Bayesian Inference",
        category_it="Inferenza Bayesiana (BN)",
        domain_group="bayesian",
        difficulty="medium",
        language="it",
        task_class="bayesian_distribution",
        evaluation_mode="ground_truth",
        validation_mode="bayesian_distribution",
        prompt=(
            "Un server opera in regime Idle (P=0.40) o Busy (P=0.60). "
            "Dato Idle: P(High=0.10, Low=0.90). Dato Busy: P(High=0.75, Low=0.25). "
            "Calcola la distribuzione marginale P(LoadLevel) per gli stati `High` e `Low` "
            "e restituisci esclusivamente un oggetto JSON."
        ),
        expected_output={"High": 0.49, "Low": 0.51},
        bayesian_spec={
            "variable": "LoadLevel",
            "states": ["High", "Low"],
            "expected_probabilities": {"High": 0.49, "Low": 0.51},
            "tolerance": 0.001,
            "evidence_summary": "Marginal over Regime in {Idle, Busy}",
            "experimental_mode": "bayesian_reasoning",
            "cpt_verified": True,
        },
        tags=("clean-room", "maef-v1", "bayesian-distribution"),
    ),
    # 4. instruction_constraints_only (2 programmatic L1 tasks — correctness=not_applicable)
    CleanRoomTaskSpec(
        id="maef_cr_007_ifeval_bullets_words",
        name="Programmatic L1 Constraints (3 Bullets, <=300 Chars, Keywords)",
        category="Instruction Following",
        category_it="Rispetto delle Istruzioni",
        domain_group="instruction",
        difficulty="medium",
        language="it",
        task_class="instruction_constraints_only",
        evaluation_mode="reference_free",
        validation_mode="non_empty",
        prompt=(
            "Scrivi una nota sintetica sulla misurazione energetica con esattamente 3 punti elenco "
            "(`- `), massimo 300 caratteri complessivi, includendo i termini `Joule` e `baseline` "
            "e senza mai usare la parola `approx`."
        ),
        instruction_constraints=(
            {"constraint_id": "c_bullets_3", "constraint_type": "item_count", "expected_spec": "3 bullet items", "expected_item_count": 3},
            {"constraint_id": "c_len_max_300", "constraint_type": "max_length", "expected_spec": "<= 300 chars", "max_length": 300},
            {"constraint_id": "c_inc_terms", "constraint_type": "format_regex", "expected_spec": "includes Joule and baseline", "regex_pattern": "(?=.*\\bJoule\\b)(?=.*\\bbaseline\\b)", "regex_flags": "is"},
            {"constraint_id": "c_exc_approx", "constraint_type": "forbidden_terms", "expected_spec": "excludes approx", "forbidden_terms": ["approx"]},
        ),
        tags=("clean-room", "maef-v1", "instruction-constraints-only", "l1-compliance"),
    ),
    CleanRoomTaskSpec(
        id="maef_cr_008_ifeval_json_schema_keys",
        name="Programmatic L1 JSON Schema Keys & Length Budget",
        category="Instruction Following",
        category_it="Rispetto delle Istruzioni",
        domain_group="instruction",
        difficulty="easy",
        language="it",
        task_class="instruction_constraints_only",
        evaluation_mode="reference_free",
        validation_mode="non_empty",
        prompt=(
            "Restituisci un oggetto JSON valido di massimo 240 caratteri con le chiavi "
            "`metric`, `unit` e `domain`, citando il dominio `host_rapl`."
        ),
        instruction_constraints=(
            {"constraint_id": "c_json_keys", "constraint_type": "json_schema", "expected_spec": "JSON keys metric,unit,domain", "required_json_keys": ["metric", "unit", "domain"]},
            {"constraint_id": "c_len_max_240", "constraint_type": "max_length", "expected_spec": "<= 240 chars", "max_length": 240},
            {"constraint_id": "c_inc_rapl", "constraint_type": "format_regex", "expected_spec": "includes host_rapl", "regex_pattern": "host_rapl", "regex_flags": "i"},
        ),
        tags=("clean-room", "maef-v1", "instruction-constraints-only", "l1-compliance"),
    ),
    # 5. factual_open_ended (2 open-ended factual synthesis tasks routed to L3/L4)
    CleanRoomTaskSpec(
        id="maef_cr_009_open_factual_ecpc",
        name="Open-Ended Factual: ECPC vs Energy per Correct Output Token",
        category="Factual Knowledge",
        category_it="Conoscenze Fattuali",
        domain_group="knowledge",
        difficulty="hard",
        language="it",
        task_class="factual_open_ended",
        evaluation_mode="hybrid",
        validation_mode="non_empty",
        prompt=(
            "Spiega in modo conciso la differenza metrologica tra ECPC (Energy Cost Per Correct Response) "
            "ed energia per token di output delle sole risposte corrette, chiarendo quali tentativi entrano "
            "al numeratore di ciascuna metrica."
        ),
        expected_ground_truth=(
            "ECPC somma l'energia di tutti i tentativi energeticamente eleggibili (inclusi quelli errati) "
            "dividendola per il numero di risposte corrette; l'energia per token di output delle risposte "
            "corrette divide invece l'energia lorda delle sole risposte corrette per i token di output "
            "prodotti dalle sole risposte corrette."
        ),
        tags=("clean-room", "maef-v1", "factual-open-ended", "l3-l4-routed"),
    ),
    CleanRoomTaskSpec(
        id="maef_cr_010_open_factual_negative_inc",
        name="Open-Ended Factual: Why Negative Incremental Energy Is Not Clamped",
        category="Factual Knowledge",
        category_it="Conoscenze Fattuali",
        domain_group="knowledge",
        difficulty="hard",
        language="it",
        task_class="factual_open_ended",
        evaluation_mode="hybrid",
        validation_mode="non_empty",
        prompt=(
            "Perché nella sottrazione di baseline l'energia incrementale negativa (E_inc < 0) non deve "
            "essere troncata a zero prima dell'aggregazione statistica?"
        ),
        expected_ground_truth=(
            "Troncare a zero i valori negativi dovuti a rumore di fondo o deriva termica introduce un bias "
            "positivo sistematico nella media e distorce l'incertezza; preservare il segno consente "
            "stime non distorte e rende trasparente il superamento della soglia di rumore."
        ),
        tags=("clean-room", "maef-v1", "factual-open-ended", "l3-l4-routed"),
    ),
    # 6. hybrid_constrained_open_ended (2 L1 format + L3/L4 semantic correctness tasks)
    CleanRoomTaskSpec(
        id="maef_cr_011_hybrid_two_sentences",
        name="Hybrid Constrained Open-Ended: Host vs Cloud Energy Domains",
        category="Reading Comprehension",
        category_it="Comprensione del Testo",
        domain_group="language",
        difficulty="medium",
        language="it",
        task_class="hybrid_constrained_open_ended",
        evaluation_mode="hybrid",
        validation_mode="non_empty",
        prompt=(
            "In massimo 280 caratteri, spiega perché `host_rapl` e `cloud_server` non vanno sommati "
            "direttamente in un singolo totale non etichettato. Includi entrambi i termini e non "
            "scrivere `0 J`."
        ),
        expected_ground_truth=(
            "host_rapl è energia misurata localmente sul silicio del nodo, mentre cloud_server è "
            "un'energia stimata o modellata da infrastruttura remota con perimetro e incertezza diversi; "
            "sommarli senza separazione invalida il confronto metrologico."
        ),
        instruction_constraints=(
            {"constraint_id": "c_len_max_280", "constraint_type": "max_length", "expected_spec": "<= 280 chars", "max_length": 280},
            {"constraint_id": "c_inc_domains", "constraint_type": "format_regex", "expected_spec": "includes host_rapl and cloud_server", "regex_pattern": "(?=.*host_rapl)(?=.*cloud_server)", "regex_flags": "is"},
            {"constraint_id": "c_exc_0j", "constraint_type": "forbidden_terms", "expected_spec": "excludes 0 J", "forbidden_terms": ["0 J"]},
        ),
        tags=("clean-room", "maef-v1", "hybrid-constrained-open-ended", "l1-plus-l3-l4"),
    ),
    CleanRoomTaskSpec(
        id="maef_cr_012_hybrid_json_explanation",
        name="Hybrid Constrained JSON: Why Synthetic Fixtures Cannot Calibrate Judge",
        category="Structured Output",
        category_it="Output Strutturato JSON",
        domain_group="data",
        difficulty="hard",
        language="it",
        task_class="hybrid_constrained_open_ended",
        evaluation_mode="hybrid",
        validation_mode="non_empty",
        prompt=(
            "Restituisci un oggetto JSON valido con chiavi `principle` e `reason` (massimo 320 caratteri) "
            "che spieghi perché le fixture sintetiche non possono mai promuovere un Semantic Judge allo "
            "stato `calibrated`."
        ),
        expected_ground_truth=(
            "Le fixture sintetiche o generate da LLM non rappresentano un riferimento umano indipendente "
            "e introducono circolarità e bias di famiglia; la promozione a calibrated richiede annotazioni "
            "umane cieche con accordo inter-annotatore verificato."
        ),
        instruction_constraints=(
            {"constraint_id": "c_json_keys", "constraint_type": "json_schema", "expected_spec": "JSON keys principle,reason", "required_json_keys": ["principle", "reason"]},
            {"constraint_id": "c_len_max_320", "constraint_type": "max_length", "expected_spec": "<= 320 chars", "max_length": 320},
        ),
        tags=("clean-room", "maef-v1", "hybrid-constrained-open-ended", "l1-plus-l3-l4"),
    ),
)


def validate_cleanroom_suite(
    tasks: tuple[CleanRoomTaskSpec, ...] = MAEF_CLEANROOM_STANDARD_TASKS,
    *,
    suite_id: str = MAEF_CLEANROOM_SUITE_ID,
    suite_version: str = MAEF_CLEANROOM_SUITE_VERSION,
) -> CleanRoomSuiteAudit:
    """Audit clean-room suite completeness, uniqueness, and provenance invariants."""
    counts: dict[str, int] = {cls: 0 for cls in REQUIRED_MAEF_TASK_CLASSES}
    seen_ids: set[str] = set()
    duplicates: list[str] = []
    violations: list[str] = []

    for task in tasks:
        if task.id in seen_ids:
            duplicates.append(task.id)
        seen_ids.add(task.id)
        if task.task_class in counts:
            counts[task.task_class] += 1
        if task.provenance != MAEF_CLEANROOM_PROVENANCE:
            violations.append(f"{task.id}:non_cleanroom_provenance")
        if task.contamination_risk != MAEF_CLEANROOM_CONTAMINATION_RISK:
            violations.append(f"{task.id}:contamination_risk_not_none")
        if task.task_class in ("instruction_constraints_only", "hybrid_constrained_open_ended"):
            if not task.instruction_constraints:
                violations.append(f"{task.id}:missing_instruction_constraints")
        if task.task_class == "factual_open_ended" and not task.expected_ground_truth:
            violations.append(f"{task.id}:missing_open_ended_reference")

    missing = tuple(cls for cls, cnt in counts.items() if cnt == 0)
    passed = not missing and not duplicates and not violations and len(tasks) > 0
    return CleanRoomSuiteAudit(
        suite_id=suite_id,
        suite_version=suite_version,
        total_tasks=len(tasks),
        class_counts=counts,
        missing_task_classes=missing,
        duplicate_task_ids=tuple(sorted(set(duplicates))),
        contamination_violations=tuple(violations),
        passed=passed,
    )
