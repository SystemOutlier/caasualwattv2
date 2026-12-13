"""Deterministic Schema-Linking, Dynamic BIF JSON Schema (GBNF) Builder,
and Pre-Solver Symbolic Semantic Verifier for Strategy B5 & B6 (Cascade).

Grounded in 2024-2026 neuro-symbolic literature:
- Grammar-Constrained Decoding with flat llama.cpp-safe JSON Schema (no anyOf/$ref)
- Reasoning-First schema key ordering (autoregressive CoT before enum selection)
- Soft Schema-Linking (highlighting top-k candidate nodes + semantic anchors without over-filtering)
- Symbolic execution-independent invariant checks (counterfactual factual cause, evidence arity, lexical anchors)
"""
from __future__ import annotations

import re
from typing import Any

from .bif_engine import BifNetwork

# Concise domain-semantic anchors (used for soft schema-linking & conflict detection;
# generic CamelCase/token matching automatically handles any external BIF network).
KNOWN_NODE_ANCHORS: dict[str, dict[str, Any]] = {
    # Insurance (27 nodes)
    "GoodStudent": {
        "gloss": "whether the driver/customer is a good student (True/False)",
        "strong_phrases": ["good student", "not a good student"],
        "keywords": ["student", "good student"],
    },
    "Age": {
        "gloss": "driver age group (Adolescent/Adult/Senior) — NOT vehicle age",
        "strong_phrases": ["driver is senior", "driver is adult", "driver is adolescent", "elderly driver", "teenage driver"],
        "keywords": ["driver", "senior", "adult", "adolescent", "age"],
    },
    "VehicleYear": {
        "gloss": "car model year (Current/Older) — NOT driver age",
        "strong_phrases": ["current-year model", "current year model", "older model", "older car", "vehicle year"],
        "keywords": ["current-year", "older model", "model year", "vehicle year"],
    },
    "SocioEcon": {
        "gloss": "socio-economic status (Prole/Middle/UpperMiddle/Wealthy)",
        "strong_phrases": ["socio-economic", "socioeconomic", "wealthy", "upper-middle", "working-class"],
        "keywords": ["socio", "economic", "wealthy", "middle", "prole"],
    },
    "RiskAversion": {
        "gloss": "customer risk aversion (Psychopath/Adventurous/Normal/Cautious)",
        "strong_phrases": ["risk aversion", "cautious risk", "adventurous", "psychopath"],
        "keywords": ["risk", "aversion", "cautious", "adventurous", "psychopath"],
    },
    "DrivingSkill": {
        "gloss": "driver skill level (SubStandard/Normal/Expert) — NOT GoodStudent",
        "strong_phrases": ["driving skill", "substandard skill", "expert driver", "skill level"],
        "keywords": ["driving skill", "skill", "expert", "substandard"],
    },
    "DrivQuality": {
        "gloss": "driving quality (Poor/Normal/Excellent)",
        "strong_phrases": ["driving quality", "poor driving", "excellent driving"],
        "keywords": ["driving quality", "quality"],
    },
    "DrivHist": {
        "gloss": "driving history / past violations (Zero/One/Many)",
        "strong_phrases": ["driving history", "past accidents", "violations"],
        "keywords": ["history", "violations"],
    },
    "SeniorTrain": {
        "gloss": "senior driver training completed (True/False)",
        "strong_phrases": ["senior training", "driver training"],
        "keywords": ["training", "senior train"],
    },
    "MakeModel": {
        "gloss": "car category (SportsCar/Economy/FamilySedan/Luxury/SuperLuxury)",
        "strong_phrases": ["sports car", "family sedan", "super luxury", "economy car", "make and model"],
        "keywords": ["sports", "sedan", "economy", "luxury", "model"],
    },
    "CarValue": {
        "gloss": "market value of the car (FiveThou..Million) — NOT repair cost",
        "strong_phrases": ["car is worth", "car value", "value of the car", "worth five", "worth ten", "worth twenty", "worth fifty"],
        "keywords": ["worth", "value"],
    },
    "ThisCarCost": {
        "gloss": "repair/replacement cost for THIS car (Thousand/TenThou/HundredThou/Million)",
        "strong_phrases": ["repair cost for this car", "cost for this car", "this car cost"],
        "keywords": ["repair cost", "this car"],
    },
    "OtherCarCost": {
        "gloss": "cost of damage to the OTHER car (Thousand/TenThou/HundredThou/Million)",
        "strong_phrases": ["other car cost", "cost for the other car", "damage to the other car"],
        "keywords": ["other car cost", "other car"],
    },
    "OtherCar": {
        "gloss": "whether household owns another car (True/False)",
        "strong_phrases": ["owns another car", "another car", "household owns another"],
        "keywords": ["another car", "owns another"],
    },
    "MedCost": {
        "gloss": "medical cost (Thousand/TenThou/HundredThou/Million)",
        "strong_phrases": ["medical cost", "medical expenses"],
        "keywords": ["medical"],
    },
    "ILiCost": {
        "gloss": "injury liability cost (Thousand/TenThou/HundredThou/Million)",
        "strong_phrases": ["injury liability", "liability cost"],
        "keywords": ["injury", "liability"],
    },
    "PropCost": {
        "gloss": "total property cost (Thousand/TenThou/HundredThou/Million)",
        "strong_phrases": ["property cost", "total property"],
        "keywords": ["property"],
    },
    "Airbag": {
        "gloss": "whether the car has an airbag (True/False)",
        "strong_phrases": ["airbag", "air bag"],
        "keywords": ["airbag"],
    },
    "Antilock": {
        "gloss": "whether the car has antilock braking system / ABS (True/False)",
        "strong_phrases": ["antilock", "anti-lock", "braking system", "abs"],
        "keywords": ["antilock", "braking"],
    },
    "AntiTheft": {
        "gloss": "whether the car has an anti-theft device (True/False)",
        "strong_phrases": ["anti-theft", "antitheft", "anti theft"],
        "keywords": ["anti-theft", "antitheft"],
    },
    "Theft": {
        "gloss": "whether the car was stolen (True/False)",
        "strong_phrases": ["been stolen", "car is stolen", "was stolen", "car has been stolen", "theft"],
        "keywords": ["stolen", "theft"],
    },
    "Cushioning": {
        "gloss": "interior cushioning quality (Poor/Fair/Good/Excellent)",
        "strong_phrases": ["cushioning"],
        "keywords": ["cushioning"],
    },
    "RuggedAuto": {
        "gloss": "car ruggedness (EggShell/Football/Tank)",
        "strong_phrases": ["rugged", "eggshell", "tank"],
        "keywords": ["rugged", "eggshell", "football", "tank"],
    },
    "Accident": {
        "gloss": "accident severity (None/Mild/Moderate/Severe)",
        "strong_phrases": ["no accident", "severe accident", "moderate accident", "mild accident", "accident"],
        "keywords": ["accident"],
    },
    "ThisCarDam": {
        "gloss": "damage to THIS car (None/Mild/Moderate/Severe)",
        "strong_phrases": ["damage to this car", "this car damage", "damage to the car"],
        "keywords": ["damage to this car", "damage"],
    },
    "OtherCarDam": {
        "gloss": "damage to the OTHER car (None/Mild/Moderate/Severe)",
        "strong_phrases": ["damage to the other car", "other car damage"],
        "keywords": ["other car damage"],
    },
    "Mileage": {
        "gloss": "annual mileage (FiveThou/TwentyThou/FiftyThou/Domino)",
        "strong_phrases": ["mileage"],
        "keywords": ["mileage", "domino"],
    },
    "HomeBase": {
        "gloss": "home neighborhood safety (Secure/City/Suburb/Risk)",
        "strong_phrases": ["home base", "neighborhood", "suburb", "secure area"],
        "keywords": ["home", "suburb", "city", "secure"],
    },
    # Asia (8 nodes)
    "asia": {
        "gloss": "recent visit to Asia (yes/no)",
        "strong_phrases": ["visit asia", "visited asia", "trip to asia"],
        "keywords": ["asia", "visit"],
    },
    "tub": {
        "gloss": "tuberculosis (yes/no)",
        "strong_phrases": ["tuberculosis"],
        "keywords": ["tuberculosis", "tub"],
    },
    "smoke": {
        "gloss": "patient is a smoker (yes/no)",
        "strong_phrases": ["smoker", "smokes", "smoking"],
        "keywords": ["smoke", "smoker", "smoking"],
    },
    "lung": {
        "gloss": "lung cancer (yes/no)",
        "strong_phrases": ["lung cancer"],
        "keywords": ["lung", "cancer"],
    },
    "bronc": {
        "gloss": "bronchitis (yes/no)",
        "strong_phrases": ["bronchitis"],
        "keywords": ["bronchitis", "bronc"],
    },
    "either": {
        "gloss": "either tuberculosis or lung cancer (yes/no)",
        "strong_phrases": [
            "either tuberculosis or lung cancer",
            "neither tuberculosis nor lung cancer",
        ],
        "keywords": ["either", "neither"],
    },
    "xray": {
        "gloss": "positive chest X-ray (yes/no)",
        "strong_phrases": ["x-ray", "xray"],
        "keywords": ["xray", "x-ray"],
    },
    "dysp": {
        "gloss": "dyspnoea / shortness of breath (yes/no)",
        "strong_phrases": ["dyspnoea", "dyspnea", "shortness of breath"],
        "keywords": ["dyspnoea", "dyspnea", "breath"],
    },
}


def _split_camel(name: str) -> list[str]:
    parts = re.findall(r"[A-Z]+(?=[A-Z][a-z]|\b)|[A-Z]?[a-z]+|[0-9]+", name)
    return [p.lower() for p in parts if len(p) >= 2]


def _normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", str(text or "").lower()).strip()


def link_query_to_bif_nodes(query: str, net: BifNetwork, top_k: int = 8) -> list[dict[str, Any]]:
    """Deterministic lexical/semantic schema-linker (<1ms, 0 LLM tokens).

    Scores every node in the active BIF network against the query so the prompt
    can highlight the most relevant candidate nodes + semantic anchors first
    (soft schema-linking: full catalog remains available to avoid over-filtering).
    """
    q_low = _normalize_text(query)
    q_tokens = set(re.findall(r"[a-z0-9]+", q_low))
    scored: list[tuple[float, dict[str, Any]]] = []

    for node_name in net.node_order:
        node = net.nodes[node_name]
        score = 0.0
        matched_signals: list[str] = []

        anchor = KNOWN_NODE_ANCHORS.get(node_name)
        if anchor:
            for phrase in anchor.get("strong_phrases", []):
                if phrase in q_low:
                    score += 5.0
                    matched_signals.append(phrase)
            for kw in anchor.get("keywords", []):
                if kw in q_low:
                    score += 1.6
                    if kw not in matched_signals:
                        matched_signals.append(kw)

        # Generic node-name matching (supports any BIF network including Sachs & custom uploads)
        if node_name.lower() in q_tokens or re.search(rf"\b{re.escape(node_name.lower())}\b", q_low):
            score += 4.5
            matched_signals.append(node_name)
        camel_parts = _split_camel(node_name)
        if camel_parts:
            hits = [p for p in camel_parts if p in q_tokens]
            if hits:
                score += 1.2 * (len(hits) / len(camel_parts))
                matched_signals.extend(h for h in hits if h not in matched_signals)

        # Distinctive state-name matches (skip overly generic True/False/yes/no/Normal/None)
        generic_states = {"true", "false", "yes", "no", "normal", "none", "low", "avg", "high"}
        for st in node.states:
            st_low = st.lower()
            if st_low in generic_states:
                continue
            st_spaced = " ".join(_split_camel(st))
            if st_low in q_tokens or (st_spaced and st_spaced in q_low):
                score += 1.0
                if st not in matched_signals:
                    matched_signals.append(f"state:{st}")

        if score > 0:
            scored.append(
                (
                    score,
                    {
                        "name": node_name,
                        "states": list(node.states),
                        "score": round(score, 2),
                        "gloss": anchor["gloss"] if anchor else f"BIF variable {node_name} ({'/'.join(node.states)})",
                        "matched": matched_signals[:4],
                    },
                )
            )

    scored.sort(key=lambda x: (-x[0], x[1]["name"]))
    return [item for _, item in scored[:top_k]]


def build_b5_json_schema(net: BifNetwork) -> dict[str, Any]:
    """Build a flat, llama.cpp / Ollama GBNF-safe JSON Schema dynamically from the BIF network.

    Key design rules from 2025-2026 constrained decoding literature:
    1. 'reasoning' field is placed FIRST so autoregressive decoding aligns clauses before enums.
    2. Flat structure with zero anyOf/oneOf/$ref to avoid llama.cpp grammar compiler failures.
    3. Homogeneous string enums on 'label', 'input_pairs[].var', and 'target_var' eliminate
       invented variables and invalid labels at the logit-mask level.
    """
    node_names = list(net.node_order)
    return {
        "type": "object",
        "properties": {
            "reasoning": {
                "type": "string",
                "description": "Concise 1-2 sentence clause-to-variable alignment before committing to fields.",
            },
            "label": {
                "type": "string",
                "enum": ["backward_reasoning", "intervention", "coherence", "counterfactual"],
            },
            "input_pairs": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "var": {"type": "string", "enum": node_names},
                        "state": {"type": "string"},
                    },
                    "required": ["var", "state"],
                },
            },
            "target_var": {"type": "string", "enum": node_names},
            "target_state": {"type": "string"},
            "contrast_state": {
                "type": "string",
                "description": "For non-binary counterfactual PNS queries ('X=x1 rather than X=x0'), exact alternative state x0 of the cause variable; empty string otherwise.",
            },
        },
        "required": ["reasoning", "label", "input_pairs", "target_var", "target_state"],
    }


def _lark_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')


def build_b5_llguidance_lark_grammar(net: BifNetwork) -> str:
    """Compile a BIF-specific Lark CFG grammar for llama-server + llguidance.

    Key advantages over flat JSON Schema (GBNF):
    1. Syntactically couples EVERY (var, state) pair in input_pairs AND (target_var, target_state)
       so an SLM cannot pair node A with a state belonging to node B at the logit-mask level.
    2. Reasoning-First key ordering with bounded length (<= 240 chars) prevents runaway thinking.
    3. Enables llguidance fast-forward tokens on structural JSON syntax in llama.cpp.
    """
    pair_rules: list[str] = []
    target_rules: list[str] = []
    for idx, node_name in enumerate(net.node_order):
        node = net.nodes[node_name]
        esc_node = _lark_escape(node_name)
        states_alt = " | ".join(f'"{_lark_escape(st)}"' for st in node.states)
        pair_rules.append(
            f'pair_{idx}: "{{\\"var\\":\\"{esc_node}\\",\\"state\\":\\"" ({states_alt}) "\\"}}"'
        )
        target_rules.append(
            f'target_{idx}: "\\"target_var\\":\\"{esc_node}\\",\\"target_state\\":\\"" ({states_alt}) "\\""'
        )

    all_pairs = " | ".join(f"pair_{i}" for i in range(len(net.node_order)))
    all_targets = " | ".join(f"target_{i}" for i in range(len(net.node_order)))
    all_states_unique: list[str] = []
    for node_name in net.node_order:
        for st in net.nodes[node_name].states:
            if st not in all_states_unique:
                all_states_unique.append(st)
    contrast_alt = " | ".join(f'"{_lark_escape(st)}"' for st in all_states_unique)

    lines = [
        'start: "{\\"reasoning\\":\\"" REASONING "\\",\\"label\\":\\"" LABEL "\\",\\"input_pairs\\":[" pair_list "]," target [",\\"contrast_state\\":\\"" contrast_val "\\""] "}"',
        'REASONING: /[^"\\\\\\n\\r\\t]{1,240}/',
        'LABEL: "backward_reasoning" | "intervention" | "coherence" | "counterfactual"',
        'pair_list: [pair ("," pair)*]',
        f"pair: {all_pairs}",
        f"target: {all_targets}",
        f'contrast_val: "" | {contrast_alt}',
        *pair_rules,
        *target_rules,
    ]
    return "\n".join(lines) + "\n"


def _extract_counterfactual_clauses(query: str) -> tuple[str, str] | None:
    """Split a counterfactual query into (factual_observed_clause, hypothetical_clause)."""
    q = str(query or "")
    # Pattern 1: "We observed that <FACTUAL>. What would ... if the world had been such that <HYP>?"
    m = re.search(
        r"we observed that\s+(?P<fact>.+?)(?:\.\s*|\?\s*)what would.+?(?:if the world had been such that|had (?:the )?world been such that|if)\s+(?P<hyp>.+?)[\?\.]?$",
        q,
        flags=re.I | re.S,
    )
    if m:
        return m.group("fact").strip(), m.group("hyp").strip()
    # Pattern 2: "Given that we observed <FACTUAL>, what would ... if <HYP>"
    m2 = re.search(
        r"observed(?:\s+that)?\s+(?P<fact>.+?)[,\.]\s*what would.+?if\s+(?P<hyp>.+?)[\?\.]?$",
        q,
        flags=re.I | re.S,
    )
    if m2:
        return m2.group("fact").strip(), m2.group("hyp").strip()
    return None


def _select_relevant_subclause(clause: str, node_name: str) -> str:
    """When an observed counterfactual clause joins cause and outcome ('A and that B'),
    pick the sub-clause referring to node_name (falling back to the first sub-clause)
    so negations in the outcome clause ('there was no accident') do not pollute cause polarity.
    """
    parts = [p.strip() for p in re.split(r"\band\s+that\b", clause, flags=re.I) if p.strip()]
    if len(parts) <= 1:
        return clause
    anchor = KNOWN_NODE_ANCHORS.get(node_name) or {}
    terms = [
        *(anchor.get("strong_phrases") or []),
        *(anchor.get("keywords") or []),
        node_name.lower(),
        *_split_camel(node_name),
    ]
    best_part = parts[0]
    best_hits = -1
    for part in parts:
        p_low = _normalize_text(part)
        hits = sum(1 for t in terms if t and t in p_low)
        if hits > best_hits:
            best_hits = hits
            best_part = part
    return best_part


def _estimate_binary_polarity(clause: str, node_name: str, states: list[str]) -> str | None:
    """Infer expected binary state ('True'/'False' or 'yes'/'no' or 'Current'/'Older') from a single clause."""
    c = _normalize_text(_select_relevant_subclause(clause, node_name))
    st_set = set(states)

    # Specialized binary pairs in Insurance
    if st_set == {"Current", "Older"}:
        if "older" in c:
            return "Older"
        if "current" in c:
            return "Current"
        return None

    pos_state = "True" if "True" in st_set else ("yes" if "yes" in st_set else None)
    neg_state = "False" if "False" in st_set else ("no" if "no" in st_set else None)
    if not pos_state or not neg_state:
        return None

    # Look for negation patterns specifically in the cause sub-clause
    neg_patterns = [
        r"\bhas no\b",
        r"\bhave no\b",
        r"\bhas not\b",
        r"\bhave not\b",
        r"\bhad not\b",
        r"\bwithout\b",
        r"\bdoes not\b",
        r"\bdid not\b",
        r"\bis not\b",
        r"\bwas not\b",
        r"\bnot a\b",
        r"\bnot been\b",
        r"\bno\s+(?:airbag|antilock|anti-lock|anti-theft|antitheft|accident|theft|smoke|smoking|asia|tuberculosis|cancer|bronchitis)\b",
        r"\bnon-smoker\b",
        r"\bneither\b",
        r"\bnot\s+(?:stolen|equipped|present|trained|completed)\b",
    ]
    for pat in neg_patterns:
        if re.search(pat, c):
            return neg_state
    return pos_state


def _estimate_evidence_clause_count(query: str, canonical_label: str) -> int:
    q = _normalize_text(query)
    if canonical_label == "counterfactual":
        return 1
    # Extract the conditioning/intervention portion
    cond_part = ""
    if canonical_label in ("backward_reasoning", "coherence"):
        m = re.search(r"(?:given that|assuming that|knowing that|given)\s+(.+?)(?:,|\?|$)", q)
        if m:
            cond_part = m.group(1)
    elif canonical_label == "intervention":
        m = re.search(r"(?:intervene(?: to make it so)?(?: that)?|force|set|mandate)\s+(.+?)(?:,|\?|$)", q)
        if m:
            cond_part = m.group(1)
    if not cond_part:
        return 1
    # Count explicit "and that" / "and the" / "and " clause conjunctions (avoiding "make and model" or "anti-theft")
    cleaned = cond_part.replace("make and model", "makemodel")
    explicit_and_that = len(re.findall(r"\band\s+that\b", cleaned))
    if explicit_and_that >= 1:
        return 1 + explicit_and_that
    explicit_and_clause = len(re.findall(r"\band\s+(?:the|a|an|there|he|she|it|this|that)\b", cleaned))
    if explicit_and_clause >= 1:
        return 1 + explicit_and_clause
    return 1


def verify_semantic_invariants(
    *,
    query: str,
    canonical_label: str,
    input_vars: dict[str, str],
    output_var: str,
    output_val: str,
    net: BifNetwork,
    raw_input_pairs: list[dict[str, Any]] | None = None,
    contrast_state: str | None = None,
) -> dict[str, Any]:
    """Zero-energy deterministic semantic self-check executed BEFORE returning the final answer.

    Checks 8 black-box, ground-truth-free structural invariants:
    1. Counterfactual Factual-Cause Consistency (Tian-Pearl PNS observed factual cause).
    2. Evidence Arity Coverage (detects dropping clauses from multi-clause queries).
    3. High-Precision Lexical Anchor Consistency (detects substituting unrelated nodes).
    4. Branch Marker Sanity (explicit intervention/coherence/counterfactual cues vs label).
    5. Extra Ungrounded Variable Detection (detects hallucinated variables with zero query grounding).
    6. Duplicate / Conflicting Evidence & Target-in-Input Guard.
    7. Query-Clause Target/Evidence Role-Swap Guard for coherence queries.
    8. Non-Binary Counterfactual Pairwise Contrast Check (Li & Pearl 2024 `contrast_state`).
    """
    warnings: list[str] = []
    repair_hints: list[str] = []
    q_low = _normalize_text(query)

    # Check 1: Counterfactual factual-cause polarity invariant
    if canonical_label == "counterfactual" and len(input_vars) == 1:
        cause_var, cause_state = next(iter(input_vars.items()))
        clauses = _extract_counterfactual_clauses(query)
        if clauses and cause_var in net.nodes:
            fact_clause, hyp_clause = clauses
            states = list(net.nodes[cause_var].states)
            fact_pol = _estimate_binary_polarity(fact_clause, cause_var, states)
            hyp_pol = _estimate_binary_polarity(hyp_clause, cause_var, states)
            if fact_pol and hyp_pol and fact_pol != hyp_pol and cause_state == hyp_pol:
                warnings.append(
                    f"counterfactual_hypothetical_flip: extracted {cause_var}={cause_state} matches hypothetical clause "
                    f"instead of observed factual clause ({cause_var}={fact_pol})."
                )
                repair_hints.append(
                    f"COUNTERFACTUAL CONVENTION: For Tian-Pearl PNS, input_pairs MUST contain the OBSERVED/FACTUAL "
                    f"state from 'We observed that ...' ({cause_var}={fact_pol}), NOT the hypothetical flipped state ({cause_state})."
                )

    # Check 2: Evidence arity check for multi-clause conditioning/coherence/intervention
    expected_clauses = _estimate_evidence_clause_count(query, canonical_label)
    if canonical_label in ("backward_reasoning", "coherence", "intervention") and expected_clauses >= 2:
        if len(input_vars) < expected_clauses:
            warnings.append(
                f"evidence_arity_shortfall: query contains ~{expected_clauses} observed/intervened clauses, "
                f"but only {len(input_vars)} variable(s) extracted in input_pairs."
            )
            repair_hints.append(
                f"Check that ALL {expected_clauses} clauses in the query are included in input_pairs (do not omit any evidence)."
            )

    # Check 3: High-precision unambiguous lexical anchor conflict
    used_vars = set(input_vars.keys()) | ({output_var} if output_var else set())
    high_precision_checks: list[tuple[str, list[str]]] = [
        ("GoodStudent", ["good student"]),
        ("Antilock", ["antilock", "anti-lock"]),
        ("AntiTheft", ["anti-theft", "antitheft"]),
        ("Airbag", ["airbag", "air bag"]),
        ("Cushioning", ["cushioning"]),
        ("OtherCar", ["owns another car", "household owns another"]),
        ("SocioEcon", ["socio-economic", "socioeconomic"]),
        ("RiskAversion", ["risk aversion"]),
        ("MedCost", ["medical cost"]),
        ("ILiCost", ["injury liability"]),
        ("PropCost", ["property cost"]),
        ("ThisCarCost", ["repair cost for this car"]),
        ("asia", ["visit asia", "visited asia"]),
        ("tub", ["tuberculosis"]),
        ("bronc", ["bronchitis"]),
        ("xray", ["x-ray", "xray"]),
        ("dysp", ["dyspnoea", "dyspnea", "shortness of breath"]),
    ]
    q_check3 = q_low
    if "either" in used_vars and "either" in net.nodes:
        q_check3 = q_check3.replace("either tuberculosis or lung cancer", " ")
        q_check3 = q_check3.replace("neither tuberculosis nor lung cancer", " ")
    for node_name, phrases in high_precision_checks:
        if node_name not in net.nodes:
            continue
        if any(p in q_check3 for p in phrases) and node_name not in used_vars:
            warnings.append(
                f"lexical_anchor_missing: query explicitly mentions '{phrases[0]}' -> expected BIF variable '{node_name}', "
                f"but extracted variables were {sorted(used_vars)}."
            )
            repair_hints.append(
                f"The query explicitly refers to '{phrases[0]}', which maps directly to BIF variable '{node_name}' "
                f"(allowed states: {list(net.nodes[node_name].states)}). Replace any mis-mapped variable with '{node_name}'."
            )

    # Check 4: Branch marker sanity (e.g. "intervene" in query but classified as backward_reasoning)
    if re.search(r"\bintervene\b|\bdo\(", q_low) and canonical_label != "intervention":
        warnings.append(
            f"branch_marker_conflict: query contains explicit intervention marker but label='{canonical_label}'."
        )
        repair_hints.append("The query asks for an active intervention ('intervene') -> label MUST be 'intervention'.")
    elif re.search(r"\bis it coherent\b|\bcompatible\b", q_low) and canonical_label != "coherence":
        warnings.append(
            f"branch_marker_conflict: query asks for coherence/compatibility but label='{canonical_label}'."
        )
        repair_hints.append("The query asks for coherence/compatibility -> label MUST be 'coherence'.")
    elif (
        re.search(r"\bwhat would\b.+\bhad been\b", q_low)
        or re.search(
            r"\btian[- ]pearl\b|\bli[- ]pearl\b|\bpns\b|\bprobability of necessity and sufficiency\b|\bnecessary and sufficient\b",
            q_low,
        )
    ) and canonical_label != "counterfactual":
        warnings.append(
            f"branch_marker_conflict: query has counterfactual/PNS form but label='{canonical_label}'."
        )
        repair_hints.append(
            "The query asks for a counterfactual / Probability of Necessity and Sufficiency (PNS) -> label MUST be 'counterfactual' (NOT 'intervention')."
        )

    # Check 5: Extra ungrounded variable detection (catches hallucinated variables absent from query)
    all_linked = link_query_to_bif_nodes(query, net, top_k=len(net.node_order))
    linked_scores = {item["name"]: float(item["score"]) for item in all_linked}
    for var_name in input_vars.keys():
        if var_name in net.nodes and linked_scores.get(var_name, 0.0) <= 0.0:
            warnings.append(
                f"extra_ungrounded_variable: extracted input variable '{var_name}' has zero lexical/semantic grounding in the query."
            )
            repair_hints.append(
                f"Variable '{var_name}' is NOT mentioned anywhere in the query. Remove '{var_name}' from input_pairs and keep only variables explicitly stated in the query."
            )

    # Check 6: Duplicate / conflicting evidence & target-in-input conflict
    if output_var and output_var in input_vars:
        warnings.append(
            f"target_in_input_conflict: target variable '{output_var}' also appears inside input_pairs."
        )
        repair_hints.append(
            f"Do NOT include target variable '{output_var}' in input_pairs; input_pairs must contain only the conditioning/intervened evidence variables."
        )
    if isinstance(raw_input_pairs, list) and len(raw_input_pairs) >= 2:
        seen_raw: dict[str, set[str]] = {}
        for item in raw_input_pairs:
            if not isinstance(item, dict):
                continue
            v = str(item.get("var") or "").strip()
            s = str(item.get("state") or "").strip()
            if not v:
                continue
            seen_raw.setdefault(v, set()).add(s)
        for v, states_seen in seen_raw.items():
            if len(states_seen) > 1:
                warnings.append(
                    f"duplicate_or_conflicting_evidence: variable '{v}' appears with conflicting states {sorted(states_seen)} in input_pairs."
                )
                repair_hints.append(
                    f"Variable '{v}' was listed multiple times with conflicting states {sorted(states_seen)}. Keep a single consistent state for '{v}'."
                )

    # Check 7: Query-clause target/evidence role-swap guard for coherence & structured queries
    if output_var and output_var in net.nodes:
        ev_clause: str | None = None
        tgt_clause: str | None = None
        m_compat = re.search(
            r"\bcompatible\s+when\s+(?P<ev>.+?)\s+and\s+we\s+test\s+whether\s+(?P<tgt>.+?)[\?\.]?$",
            q_low,
        )
        if m_compat:
            ev_clause = m_compat.group("ev").strip()
            tgt_clause = m_compat.group("tgt").strip()
        else:
            m_coh = re.search(
                r"\bis it coherent that\s+(?P<tgt>.+?)\s+given that\s+(?P<ev>.+?)[\?\.]?$",
                q_low,
            )
            if m_coh:
                tgt_clause = m_coh.group("tgt").strip()
                ev_clause = m_coh.group("ev").strip()
        if ev_clause and tgt_clause:
            tgt_scores = {
                item["name"]: float(item["score"])
                for item in link_query_to_bif_nodes(tgt_clause, net, top_k=len(net.node_order))
            }
            ev_scores = {
                item["name"]: float(item["score"])
                for item in link_query_to_bif_nodes(ev_clause, net, top_k=len(net.node_order))
            }
            out_tgt_score = tgt_scores.get(output_var, 0.0)
            out_ev_score = ev_scores.get(output_var, 0.0)
            best_tgt_node = max(tgt_scores.items(), key=lambda kv: kv[1])[0] if tgt_scores else None
            best_tgt_score = tgt_scores.get(best_tgt_node, 0.0) if best_tgt_node else 0.0
            if out_tgt_score <= 0.0 and out_ev_score > 0.0 and best_tgt_node and best_tgt_score > 0.0 and best_tgt_node != output_var:
                warnings.append(
                    f"target_evidence_role_swap: extracted target_var '{output_var}' appears in the evidence clause, "
                    f"while the target test clause refers to '{best_tgt_node}'."
                )
                repair_hints.append(
                    f"COHERENCE ROLE SWAP: Put the evidence variable '{output_var}' in 'input_pairs', "
                    f"and set 'target_var' to '{best_tgt_node}' (from the test/coherent clause) WITHOUT duplicating '{best_tgt_node}' in 'input_pairs'."
                )

    # Check 8: Non-binary counterfactual pairwise contrast_state check (Li & Pearl 2024)
    if canonical_label == "counterfactual" and len(input_vars) == 1:
        cause_var, cause_state = next(iter(input_vars.items()))
        if cause_var in net.nodes and len(net.nodes[cause_var].states) > 2:
            allowed_alts = [st for st in net.nodes[cause_var].states if st != cause_state]
            cs_clean = str(contrast_state or "").strip()
            # Try extracting expected contrast state from explicit '(rather than ...)' clause
            expected_alt_from_query: str | None = None
            m_rt = re.search(r"rather\s+than\s+([^\)\.\?\n]+)", str(query or ""), flags=re.I)
            if m_rt:
                rt_clause = m_rt.group(1)
                for st in allowed_alts:
                    if re.search(rf"\b{re.escape(st)}\b", rt_clause, flags=re.I):
                        expected_alt_from_query = st
                        break
            if not cs_clean:
                warnings.append(
                    f"nonbinary_contrast_state_missing: cause '{cause_var}' is non-binary "
                    f"(states={list(net.nodes[cause_var].states)}), so Li & Pearl (2024) pairwise PNS "
                    f"requires explicit 'contrast_state' (e.g. one of {allowed_alts})."
                )
                hint_target = f"'{expected_alt_from_query}'" if expected_alt_from_query else f"one of {allowed_alts}"
                repair_hints.append(
                    f"NON-BINARY PNS CONTRAST: Because '{cause_var}' has {len(net.nodes[cause_var].states)} states, "
                    f"you MUST include \"contrast_state\": {hint_target} matching the 'rather than ...' alternative state."
                )
            elif expected_alt_from_query and cs_clean != expected_alt_from_query:
                warnings.append(
                    f"nonbinary_contrast_state_mismatch: extracted contrast_state='{cs_clean}' "
                    f"does not match query 'rather than' state '{expected_alt_from_query}' for '{cause_var}'."
                )
                repair_hints.append(
                    f"Set \"contrast_state\" to \"{expected_alt_from_query}\" (from the 'rather than ...' clause for '{cause_var}')."
                )

    confidence = max(0.0, round(1.0 - 0.35 * len(warnings), 2))
    return {
        "ok": len(warnings) == 0,
        "warnings": warnings,
        "repairHints": repair_hints,
        "confidenceScore": confidence,
        "needsRepair": len(warnings) > 0,
        "needsCascade": len(warnings) > 0,
    }


def prepare_b5_context(query: str, net: BifNetwork) -> dict[str, Any]:
    """Prepare the full B5 Constrained + Soft Schema-Linking bundle for server/browser execution."""
    linked = link_query_to_bif_nodes(query, net, top_k=8)
    schema = build_b5_json_schema(net)
    lark_grammar = build_b5_llguidance_lark_grammar(net)
    linking_lines = [
        f"- {n['name']} {n['states']}: {n['gloss']}"
        for n in linked
    ]
    return {
        "ok": True,
        "networkName": net.name,
        "networkSha256": net.sha256,
        "jsonSchema": schema,
        "llguidanceGrammar": lark_grammar,
        "linkedNodes": linked,
        "linkingBlock": "\n".join(linking_lines),
    }
