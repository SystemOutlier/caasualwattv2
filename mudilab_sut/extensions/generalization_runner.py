"""Paired generalization campaign runner & CasualWatt energy wrapper for:
- Continuous SCM (`scm_continuous`)
- Symbolic SMT / Z3 (`smt_constraints`)

Supports strategies:
  * C0_direct_llm (zero-tool baseline)
  * B3_py_single_pass (unconstrained JSON + solver)
  * B5_py_constrained_verified (schema-linking + GBNF/llguidance JSON Schema +
    reasoning-first + deterministic semantic verifier + max 1 micro-repair)

Supports local execution via Ollama (`/api/chat`) or `llama-server` (`/v1/chat/completions`),
optional CasualWatt Sensor Bridge wrapping, and exact paired McNemar statistics.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
import re
import time
from typing import Any, Callable
import urllib.error
import urllib.request

from mudilab_sut.extensions.continuous_scm import (
    ContinuousSCM,
    evaluate_scm_prediction,
    execute_scm_tool,
)
from mudilab_sut.extensions.generalization_suites import (
    build_scm_json_schema,
    build_smt_json_schema,
    compile_llm_smt_spec_to_problem,
    link_scm_variables,
    link_smt_variables,
    load_scm_benchmark,
    load_smt_benchmark,
)
from mudilab_sut.extensions.smt_constraints import (
    ConstraintProblem,
    evaluate_smt_prediction,
    solve_constraint_problem,
)
from mudilab_sut.fixed_core.normalizer import strip_thinking_blocks

GEN_STRATEGIES: dict[str, dict[str, str]] = {
    "C0_direct_llm": {
        "track": "C0",
        "title": "C0 · Baseline Diretta LLM (Zero-Tool)",
        "description": "Il modello risponde direttamente senza invocare il solver SCM/SMT.",
    },
    "B3_py_single_pass": {
        "track": "B",
        "title": "B3 · JSON Single-Pass + Solver",
        "description": "Singola estrazione JSON non vincolata da grammatica, eseguita dal solver deterministico.",
    },
    "B5_py_constrained_verified": {
        "track": "B",
        "title": "B5 · GBNF/llguidance + Verificatore Simbolico",
        "description": "Schema-linking deterministico, JSON Schema piatto (GBNF/llguidance), reasoning-first e micro-repair pre-solver.",
    },
}


def _http_json(url: str, payload: dict[str, Any] | None = None, *, timeout_s: float = 120.0) -> dict[str, Any]:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"},
        method="GET" if payload is None else "POST",
    )
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _call_llm_chat(
    *,
    backend: str,
    host: str,
    model: str,
    messages: list[dict[str, str]],
    json_mode: bool = False,
    json_schema: dict[str, Any] | None = None,
    no_think: bool = True,
    num_predict: int = 512,
    temperature: float = 0.0,
    timeout_s: float = 120.0,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    if backend == "llamacpp":
        url = f"{host.rstrip('/')}/v1/chat/completions"
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": num_predict,
        }
        if no_think:
            payload["chat_template_kwargs"] = {"enable_thinking": False}
        if json_schema is not None:
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "ncas_gen_schema", "strict": True, "schema": json_schema},
            }
        elif json_mode:
            payload["response_format"] = {"type": "json_object"}
        try:
            data = _http_json(url, payload, timeout_s=timeout_s)
        except urllib.error.HTTPError as exc:
            if exc.code == 400 and "chat_template_kwargs" in payload:
                payload.pop("chat_template_kwargs", None)
                data = _http_json(url, payload, timeout_s=timeout_s)
            else:
                raise
        dt_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        choices = data.get("choices") or [{}]
        msg = choices[0].get("message") or {}
        usage = data.get("usage") or {}
        return {
            "content": msg.get("content", ""),
            "prompt_tokens": int(usage.get("prompt_tokens") or 0),
            "completion_tokens": int(usage.get("completion_tokens") or 0),
            "latency_ms": dt_ms,
        }

    # Default: Ollama /api/chat
    url = f"{host.rstrip('/')}/api/chat"
    payload = {
        "model": model,
        "messages": messages,
        "stream": False,
        "keep_alive": "10m",
        "options": {"temperature": temperature, "num_predict": num_predict, "num_ctx": 4096},
    }
    if no_think:
        payload["think"] = False
    if json_schema is not None:
        payload["format"] = json_schema
    elif json_mode:
        payload["format"] = "json"
    try:
        data = _http_json(url, payload, timeout_s=timeout_s)
    except urllib.error.HTTPError as exc:
        if exc.code == 400:
            if "think" in payload:
                payload.pop("think", None)
            elif json_schema is not None:
                payload["format"] = "json"
            data = _http_json(url, payload, timeout_s=timeout_s)
        else:
            raise
    dt_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    msg = data.get("message") or {}
    return {
        "content": msg.get("content", ""),
        "prompt_tokens": int(data.get("prompt_eval_count") or 0),
        "completion_tokens": int(data.get("eval_count") or 0),
        "latency_ms": dt_ms,
    }


def _extract_json_obj(raw: str) -> dict[str, Any]:
    cleaned = strip_thinking_blocks(raw or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE | re.DOTALL).strip()
    try:
        obj = json.loads(cleaned)
        if isinstance(obj, dict):
            return obj
    except Exception:
        pass
    m = re.search(r"\{[\s\S]*\}", cleaned)
    if m:
        obj = json.loads(m.group(0))
        if isinstance(obj, dict):
            return obj
    raise ValueError(f"Unable to parse JSON object from LLM output: {cleaned[:200]}")


# ---------------------------------------------------------------------------
# Semantic Pre-Solver Verifiers (Track B5)
# ---------------------------------------------------------------------------

def verify_scm_extraction_semantics(
    parsed: dict[str, Any],
    scm: ContinuousSCM,
) -> tuple[bool, list[str], list[str]]:
    issues: list[str] = []
    hints: list[str] = []
    label = str(parsed.get("label") or "").strip()
    if label not in ("backward_reasoning", "intervention", "coherence", "counterfactual"):
        issues.append(f"Invalid label '{label}'")
        hints.append("label MUST be one of backward_reasoning, intervention, coherence, counterfactual.")

    target_var = str(parsed.get("target_var") or "").strip()
    if target_var not in scm.nodes:
        issues.append(f"Unknown target_var '{target_var}'")
        hints.append(f"target_var MUST be one of {list(scm.topological_order)}.")

    input_pairs = parsed.get("input_pairs") or []
    if not isinstance(input_pairs, list) or len(input_pairs) == 0:
        issues.append("input_pairs is empty")
        hints.append("Extract observed evidence / intervened do() variables into input_pairs.")
    else:
        for item in input_pairs:
            vn = str((item or {}).get("var") or "")
            if vn not in scm.nodes:
                issues.append(f"Unknown variable '{vn}' in input_pairs")

    if label == "counterfactual":
        fp = parsed.get("factual_pairs") or []
        if not isinstance(fp, list) or len(fp) == 0:
            issues.append("Counterfactual requires non-empty factual_pairs (observed world) separate from input_pairs (do action)")
            hints.append("Put ALL factually observed variables in factual_pairs, and ONLY the counterfactual do() variable in input_pairs.")

    if label == "coherence":
        if parsed.get("proposed_target_value") is None:
            issues.append("Coherence query requires proposed_target_value")
            hints.append("Put the numeric target value being checked for compatibility in proposed_target_value.")

    return (len(issues) == 0, issues, hints)


def verify_smt_extraction_semantics(
    parsed: dict[str, Any],
    template: ConstraintProblem,
) -> tuple[bool, list[str], list[str]]:
    issues: list[str] = []
    hints: list[str] = []
    qt = str(parsed.get("query_type") or "").strip()
    if qt not in ("check_sat", "find_model", "optimize", "verify_assignment"):
        issues.append(f"Invalid query_type '{qt}'")

    vars_decl = parsed.get("variables") or []
    if not isinstance(vars_decl, list) or len(vars_decl) == 0:
        issues.append("variables list is empty")
        hints.append(f"Declare all problem variables: {list(template.variables.keys())}.")
    else:
        declared = {str(v.get("name")) for v in vars_decl if isinstance(v, dict)}
        missing = sorted(set(template.variables.keys()) - declared)
        if missing:
            issues.append(f"Missing variable declarations: {missing}")
            hints.append(f"Include declarations and bounds for missing variables: {missing}.")

    cons = parsed.get("constraints") or []
    if not isinstance(cons, list) or len(cons) == 0:
        issues.append("constraints list is empty")
        hints.append("Formalize EVERY constraint in the problem using linear/implies/or/xor/all_different items.")

    if qt == "optimize":
        sense = str(parsed.get("objective_sense") or "none").lower()
        terms = parsed.get("objective_terms") or []
        if sense not in ("minimize", "maximize") or not terms:
            issues.append("optimize query requires objective_sense ('minimize'|'maximize') and non-empty objective_terms")
            hints.append("Specify objective_sense and objective_terms for the optimization target.")

    if qt == "verify_assignment":
        cand = parsed.get("candidate_assignment") or []
        if not isinstance(cand, list) or len(cand) == 0:
            issues.append("verify_assignment requires candidate_assignment")
            hints.append("Extract each variable assignment into candidate_assignment.")

    return (len(issues) == 0, issues, hints)


# ---------------------------------------------------------------------------
# Single-Task & Interactive Probe Execution
# ---------------------------------------------------------------------------

def probe_generalization_task(
    *,
    suite_type: str,
    task_id: str | None = None,
    custom_payload: dict[str, Any] | None = None,
    backend: str = "auto",
) -> dict[str, Any]:
    """Run deterministic oracle solver directly on a benchmark task or custom problem."""
    if suite_type == "scm_continuous":
        if custom_payload is not None:
            scm = ContinuousSCM.from_dict(custom_payload["scm"])
            q = custom_payload["query"]
            res = execute_scm_tool(
                scm,
                label=q["label"],
                input_vars=q.get("input_vars") or {},
                target_var=q["target_var"],
                proposed_target_value=q.get("proposed_target_value"),
                threshold=q.get("threshold"),
                factual_evidence=q.get("factual_evidence"),
            )
            return {"suiteType": suite_type, "result": res, "scmSha256": scm.canonical_sha256()}

        bundle = load_scm_benchmark()
        task = next((t for t in bundle["tasks"] if t["taskId"] == task_id), None)
        if not task:
            raise ValueError(f"Unknown SCM task '{task_id}'")
        scm = ContinuousSCM.from_dict(bundle["models"][task["variant"]][task["scmId"]])
        res = execute_scm_tool(
            scm,
            label=task["expectedLabel"],
            input_vars=task["inputVars"],
            target_var=task["targetVar"],
            proposed_target_value=task.get("proposedTargetValue"),
            threshold=task.get("threshold"),
            factual_evidence=task.get("factualEvidence"),
        )
        return {"suiteType": suite_type, "task": task, "result": res}

    if suite_type == "smt_constraints":
        if custom_payload is not None:
            prob = ConstraintProblem.from_dict(custom_payload["problem"])
            res = solve_constraint_problem(prob, backend=backend)
            return {"suiteType": suite_type, "result": res, "problemSha256": prob.canonical_sha256()}

        bundle = load_smt_benchmark()
        task = next((t for t in bundle["tasks"] if t["taskId"] == task_id), None)
        if not task:
            raise ValueError(f"Unknown SMT task '{task_id}'")
        prob = ConstraintProblem.from_dict(bundle["problems"][task["variant"]][task["problemId"]])
        res = solve_constraint_problem(prob, backend=backend)
        return {"suiteType": suite_type, "task": task, "result": res}

    raise ValueError(f"Unsupported suite_type '{suite_type}'")


def _pairs_to_dict(pairs: list[Any] | None) -> dict[str, float]:
    out: dict[str, float] = {}
    for item in pairs or []:
        if isinstance(item, dict) and item.get("var") and item.get("value") is not None:
            out[str(item["var"]).strip()] = float(item["value"])
    return out


def run_scm_task(
    *,
    task: dict[str, Any],
    scm: ContinuousSCM,
    strategy_id: str,
    model: str,
    backend: str = "ollama",
    host: str = "http://localhost:11434",
    no_think: bool = True,
    llm_caller: Callable[..., dict[str, Any]] | None = None,
) -> dict[str, Any]:
    caller = llm_caller or _call_llm_chat
    if strategy_id not in GEN_STRATEGIES:
        raise ValueError(f"Unknown strategy '{strategy_id}'")

    t0 = time.perf_counter()
    prompt_tokens = 0
    completion_tokens = 0
    steps: list[dict[str, Any]] = []
    repairs = 0

    if strategy_id == "C0_direct_llm":
        sys_msg = (
            "You are a causal reasoning assistant answering WITHOUT external tools.\n"
            "Given the continuous Structural Causal Model below, compute the answer mathematically.\n"
            "- For conditional expectation, intervention, or counterfactual queries, end with 'Final answer: <number>'.\n"
            "- For coherence queries, explicitly write 'Final decision: compatible' or 'Final decision: non_compatibile'.\n\n"
            f"{scm.describe_compact()}"
        )
        res = caller(
            backend=backend,
            host=host,
            model=model,
            messages=[{"role": "system", "content": sys_msg}, {"role": "user", "content": task["query"]}],
            json_mode=False,
            no_think=no_think,
            num_predict=600,
        )
        prompt_tokens += res["prompt_tokens"]
        completion_tokens += res["completion_tokens"]
        steps.append({"step": "c0_direct", "latency_ms": res["latency_ms"], "preview": res["content"][:280]})
        verdict = evaluate_scm_prediction(
            expected_label=task["expectedLabel"],
            expected_value=task.get("expectedValue"),
            expected_decision=task.get("expectedDecision"),
            raw_response=res["content"],
            tool_called=False,
            require_tool=False,
        )
        return {
            "taskId": task["taskId"],
            "suiteType": "scm_continuous",
            "strategyId": strategy_id,
            "model": model,
            "backend": backend,
            "verdict": verdict,
            "promptTokens": prompt_tokens,
            "completionTokens": completion_tokens,
            "latencyMs": round((time.perf_counter() - t0) * 1000.0, 2),
            "repairs": 0,
            "steps": steps,
        }

    # Track B3 or B5
    is_b5 = strategy_id == "B5_py_constrained_verified"
    schema = build_scm_json_schema(scm) if is_b5 else None
    linked = link_scm_variables(scm, task["query"])
    linking_str = ", ".join(f"{r['var']} [{r['unit']}]" for r in linked) or "(all nodes)"

    sys_prompt = (
        "You extract structured parameters for a deterministic Continuous SCM Solver.\n"
        "Classify the causal branch (`backward_reasoning`, `intervention`, `coherence`, or `counterfactual`) "
        "and map every variable/number accurately:\n"
        "- For `counterfactual`, put factual observations in `factual_pairs` and the hypothetical do() intervention in `input_pairs`.\n"
        "- For `coherence`, put conditioning observations in `input_pairs`, target variable in `target_var`, and tested value in `proposed_target_value`.\n"
        "- If the query asks for P(Y > threshold | ...), put the numeric cutoff in `threshold`.\n\n"
        f"{scm.describe_compact()}\n\n"
        "Return ONLY valid JSON with keys: reasoning, label, input_pairs ([{var, value}]), "
        "factual_pairs ([{var, value}]), target_var, proposed_target_value, threshold."
    )
    user_prompt = (
        f"Linked candidate nodes: {linking_str}\nQuery: {task['query']}"
        if is_b5
        else task["query"]
    )
    res = caller(
        backend=backend,
        host=host,
        model=model,
        messages=[{"role": "system", "content": sys_prompt}, {"role": "user", "content": user_prompt}],
        json_mode=True,
        json_schema=schema,
        no_think=no_think,
        num_predict=450,
    )
    prompt_tokens += res["prompt_tokens"]
    completion_tokens += res["completion_tokens"]
    steps.append({"step": "extract_json", "latency_ms": res["latency_ms"], "preview": res["content"][:280]})

    parsed: dict[str, Any] = {}
    parse_err: str | None = None
    try:
        parsed = _extract_json_obj(res["content"])
    except Exception as exc:
        parse_err = str(exc)

    if is_b5:
        ok_sem, issues, hints = (False, [parse_err or "invalid JSON"], ["Return valid JSON matching schema."]) if parse_err else verify_scm_extraction_semantics(parsed, scm)
        if not ok_sem:
            repairs = 1
            repair_user = (
                f"Linked candidate nodes: {linking_str}\n"
                f"PREVIOUS OUTPUT FAILED VERIFICATION:\n- " + "\n- ".join(issues) +
                ("\nRULES:\n- " + "\n- ".join(hints) if hints else "") +
                f"\nQuery: {task['query']}"
            )
            res2 = caller(
                backend=backend,
                host=host,
                model=model,
                messages=[{"role": "system", "content": sys_prompt}, {"role": "user", "content": repair_user}],
                json_mode=True,
                json_schema=schema,
                no_think=no_think,
                num_predict=450,
            )
            prompt_tokens += res2["prompt_tokens"]
            completion_tokens += res2["completion_tokens"]
            steps.append({"step": "b5_micro_repair", "latency_ms": res2["latency_ms"], "issues": issues})
            try:
                parsed = _extract_json_obj(res2["content"])
                parse_err = None
            except Exception as exc2:
                parse_err = str(exc2)

    if parse_err or not parsed:
        verdict = evaluate_scm_prediction(
            expected_label=task["expectedLabel"],
            expected_value=task.get("expectedValue"),
            expected_decision=task.get("expectedDecision"),
            tool_called=False,
            require_tool=True,
        )
        verdict["failure_category"] = "json_parse_error"
    else:
        pred_label = str(parsed.get("label") or "").strip()
        pred_in = _pairs_to_dict(parsed.get("input_pairs"))
        pred_fact = _pairs_to_dict(parsed.get("factual_pairs"))
        pred_target = str(parsed.get("target_var") or "").strip()
        prop_val = parsed.get("proposed_target_value")
        thresh = parsed.get("threshold")
        try:
            tool_out = execute_scm_tool(
                scm,
                label=pred_label,
                input_vars=pred_in,
                target_var=pred_target,
                proposed_target_value=None if prop_val is None else float(prop_val),
                threshold=None if thresh is None else float(thresh),
                factual_evidence=pred_fact or None,
            )
            verdict = evaluate_scm_prediction(
                expected_label=task["expectedLabel"],
                expected_value=task.get("expectedValue"),
                expected_decision=task.get("expectedDecision"),
                expected_input=task.get("inputVars"),
                expected_factual=task.get("factualEvidence"),
                expected_target_var=task.get("targetVar"),
                predicted_label=pred_label,
                predicted_input=pred_in,
                predicted_factual=pred_fact or None,
                predicted_target_var=pred_target,
                predicted_value=None if pred_label == "coherence" else float(tool_out["answer"]),
                predicted_decision=str(tool_out["answer"]) if pred_label == "coherence" else None,
                tool_called=True,
                require_tool=True,
            )
        except Exception as exc:
            verdict = evaluate_scm_prediction(
                expected_label=task["expectedLabel"],
                expected_value=task.get("expectedValue"),
                expected_decision=task.get("expectedDecision"),
                expected_input=task.get("inputVars"),
                expected_factual=task.get("factualEvidence"),
                expected_target_var=task.get("targetVar"),
                predicted_label=pred_label,
                predicted_input=pred_in,
                predicted_factual=pred_fact or None,
                predicted_target_var=pred_target,
                tool_called=True,
                require_tool=True,
            )
            verdict["failure_category"] = "solver_execution_error"
            verdict["notes"].append(str(exc))

    return {
        "taskId": task["taskId"],
        "suiteType": "scm_continuous",
        "strategyId": strategy_id,
        "model": model,
        "backend": backend,
        "verdict": verdict,
        "promptTokens": prompt_tokens,
        "completionTokens": completion_tokens,
        "latencyMs": round((time.perf_counter() - t0) * 1000.0, 2),
        "repairs": repairs,
        "steps": steps,
    }


def run_smt_task(
    *,
    task: dict[str, Any],
    problem: ConstraintProblem,
    strategy_id: str,
    model: str,
    backend: str = "ollama",
    host: str = "http://localhost:11434",
    no_think: bool = True,
    llm_caller: Callable[..., dict[str, Any]] | None = None,
) -> dict[str, Any]:
    caller = llm_caller or _call_llm_chat
    if strategy_id not in GEN_STRATEGIES:
        raise ValueError(f"Unknown strategy '{strategy_id}'")

    t0 = time.perf_counter()
    prompt_tokens = 0
    completion_tokens = 0
    steps: list[dict[str, Any]] = []
    repairs = 0

    if strategy_id == "C0_direct_llm":
        sys_msg = (
            "You are a symbolic constraint reasoning assistant answering WITHOUT an SMT/Z3 solver.\n"
            "Determine satisfiability (`SAT` or `UNSAT`), a satisfying assignment (if `find_model` or `optimize`), "
            "and optimal objective value (if `optimize`), or `VALID_SAT` / `INVALID_UNSAT` (if `verify_assignment`).\n"
            'Return concise JSON: {"status": "SAT"|"UNSAT", "model": {...}, "objective_value": number|null}.'
        )
        res = caller(
            backend=backend,
            host=host,
            model=model,
            messages=[{"role": "system", "content": sys_msg}, {"role": "user", "content": task["query"]}],
            json_mode=False,
            no_think=no_think,
            num_predict=600,
        )
        prompt_tokens += res["prompt_tokens"]
        completion_tokens += res["completion_tokens"]
        steps.append({"step": "c0_direct", "latency_ms": res["latency_ms"], "preview": res["content"][:280]})
        verdict = evaluate_smt_prediction(
            problem=problem,
            expected_status=task["expectedStatus"],
            expected_objective=task.get("expectedObjective"),
            raw_response=res["content"],
            tool_called=False,
            require_tool=False,
        )
        return {
            "taskId": task["taskId"],
            "suiteType": "smt_constraints",
            "strategyId": strategy_id,
            "model": model,
            "backend": backend,
            "verdict": verdict,
            "promptTokens": prompt_tokens,
            "completionTokens": completion_tokens,
            "latencyMs": round((time.perf_counter() - t0) * 1000.0, 2),
            "repairs": 0,
            "steps": steps,
        }

    is_b5 = strategy_id == "B5_py_constrained_verified"
    schema = build_smt_json_schema(problem) if is_b5 else None
    linked = link_smt_variables(problem, task["query"])
    var_hint = ", ".join(f"{r['var']}:{r['type']}" for r in linked)

    sys_prompt = (
        "You formalize natural-language constraint problems into declarative SMT JSON for an exact solver.\n"
        f"Allowed variable names for this problem: {list(problem.variables.keys())}.\n"
        "Formalization rules:\n"
        "- Declare every variable with its `var_type` ('int'|'bool'|'real') and bounds `min`/`max` (use null for booleans).\n"
        "- Encode EVERY constraint in `constraints` using items with `kind`:\n"
        "  * 'linear': `terms`: [{var, coef}], `op` ('<='|'<'|'>='|'>'|'=='|'!='), `rhs` (number). For boolean b==true use [{var:b, coef:1}], op:'==', rhs:1.\n"
        "  * 'implies': `if_atom` and `then_atom`, each {terms, op, rhs}.\n"
        "  * 'or' or 'xor': `atoms`: list of {terms, op, rhs}.\n"
        "  * 'all_different': `vars`: [var1, var2, ...].\n"
        "- If optimizing, set `objective_sense` ('minimize'|'maximize') and `objective_terms` ([{var, coef}]).\n"
        "- If verifying an assignment, set `candidate_assignment` ([{var, num_val, bool_val}]).\n"
        'Return ONLY valid JSON with keys: reasoning, query_type, variables, constraints, objective_sense, objective_terms, candidate_assignment.'
    )
    user_prompt = (
        f"Linked variables: {var_hint}\nProblem: {task['query']}"
        if is_b5
        else task["query"]
    )
    res = caller(
        backend=backend,
        host=host,
        model=model,
        messages=[{"role": "system", "content": sys_prompt}, {"role": "user", "content": user_prompt}],
        json_mode=True,
        json_schema=schema,
        no_think=no_think,
        num_predict=750,
    )
    prompt_tokens += res["prompt_tokens"]
    completion_tokens += res["completion_tokens"]
    steps.append({"step": "formalize_json", "latency_ms": res["latency_ms"], "preview": res["content"][:280]})

    parsed: dict[str, Any] = {}
    parse_err: str | None = None
    try:
        parsed = _extract_json_obj(res["content"])
    except Exception as exc:
        parse_err = str(exc)

    if is_b5:
        ok_sem, issues, hints = (False, [parse_err or "invalid JSON"], ["Return valid JSON matching schema."]) if parse_err else verify_smt_extraction_semantics(parsed, problem)
        if not ok_sem:
            repairs = 1
            repair_user = (
                f"Linked variables: {var_hint}\n"
                "PREVIOUS FORMALIZATION TRIGGERED VERIFIER DIAGNOSTICS:\n- " + "\n- ".join(issues) +
                ("\nRULES:\n- " + "\n- ".join(hints) if hints else "") +
                f"\nProblem: {task['query']}"
            )
            res2 = caller(
                backend=backend,
                host=host,
                model=model,
                messages=[{"role": "system", "content": sys_prompt}, {"role": "user", "content": repair_user}],
                json_mode=True,
                json_schema=schema,
                no_think=no_think,
                num_predict=750,
            )
            prompt_tokens += res2["prompt_tokens"]
            completion_tokens += res2["completion_tokens"]
            steps.append({"step": "b5_micro_repair", "latency_ms": res2["latency_ms"], "issues": issues})
            try:
                parsed = _extract_json_obj(res2["content"])
                parse_err = None
            except Exception as exc2:
                parse_err = str(exc2)

    if parse_err or not parsed:
        verdict = evaluate_smt_prediction(
            problem=problem,
            expected_status=task["expectedStatus"],
            expected_objective=task.get("expectedObjective"),
            tool_called=False,
            require_tool=True,
        )
        verdict["failure_category"] = "json_parse_error"
    else:
        try:
            compiled = compile_llm_smt_spec_to_problem(parsed, fallback_template=problem)
            sol = solve_constraint_problem(compiled)
            verdict = evaluate_smt_prediction(
                problem=problem,
                expected_status=task["expectedStatus"],
                expected_objective=task.get("expectedObjective"),
                predicted_status=sol["status"],
                predicted_model=sol.get("model"),
                predicted_objective=sol.get("objective_value"),
                predicted_problem_spec=parsed,
                tool_called=True,
                require_tool=True,
            )
        except Exception as exc:
            verdict = evaluate_smt_prediction(
                problem=problem,
                expected_status=task["expectedStatus"],
                expected_objective=task.get("expectedObjective"),
                predicted_problem_spec=parsed,
                tool_called=True,
                require_tool=True,
            )
            verdict["failure_category"] = "solver_execution_error"
            verdict["notes"].append(str(exc))

    return {
        "taskId": task["taskId"],
        "suiteType": "smt_constraints",
        "strategyId": strategy_id,
        "model": model,
        "backend": backend,
        "verdict": verdict,
        "promptTokens": prompt_tokens,
        "completionTokens": completion_tokens,
        "latencyMs": round((time.perf_counter() - t0) * 1000.0, 2),
        "repairs": repairs,
        "steps": steps,
    }


def _exact_mcnemar(b: int, c: int) -> float:
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    tail = sum(math.comb(n, i) for i in range(k + 1)) / (2.0 ** n)
    return min(1.0, 2.0 * tail)


def _with_bridge_energy(
    bridge_url: str | None,
    label: str,
    fn: Callable[[], dict[str, Any]],
) -> dict[str, Any]:
    if not bridge_url:
        out = fn()
        out["energyJoules"] = None
        out["energySource"] = "unmeasured"
        return out

    base = bridge_url.rstrip("/")
    session_started = False
    try:
        _http_json(f"{base}/api/session/start", {"label": label, "source": "ncas_generalization"}, timeout_s=5.0)
        session_started = True
    except Exception:
        session_started = False

    out = fn()
    energy_j: float | None = None
    quality = "unknown"
    if session_started:
        try:
            stop_res = _http_json(f"{base}/api/session/stop", {}, timeout_s=10.0)
            meas = stop_res.get("measurement") or stop_res
            if meas.get("energy_joules") is not None:
                energy_j = float(meas["energy_joules"])
            quality = str(meas.get("quality_status") or "ok")
        except Exception:
            energy_j = None
    out["energyJoules"] = round(energy_j, 4) if energy_j is not None else None
    out["energySource"] = "casualwatt_bridge" if energy_j is not None else "bridge_unavailable"
    out["energyQuality"] = quality
    return out


def run_paired_campaign(
    *,
    suite_type: str,
    strategies: list[str],
    model: str,
    backend: str = "ollama",
    host: str = "http://localhost:11434",
    split: str = "held-out",
    variant: str = "all",
    limit: int | None = None,
    no_think: bool = True,
    bridge_url: str | None = None,
    llm_caller: Callable[..., dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Run paired strategies across a filtered subset of SCM or SMT generalization tasks."""
    if suite_type == "scm_continuous":
        bundle = load_scm_benchmark()
    elif suite_type == "smt_constraints":
        bundle = load_smt_benchmark()
    else:
        raise ValueError(f"Unsupported suite_type '{suite_type}'")

    tasks = list(bundle["tasks"])
    if split != "all":
        tasks = [t for t in tasks if t["split"] == split]
    if variant != "all":
        tasks = [t for t in tasks if t["variant"] == variant]
    if limit is not None and limit > 0:
        tasks = tasks[:limit]

    runs: list[dict[str, Any]] = []
    for strat in strategies:
        for task in tasks:
            def _exec_one(s: str = strat, t: dict[str, Any] = task) -> dict[str, Any]:
                if suite_type == "scm_continuous":
                    scm = ContinuousSCM.from_dict(bundle["models"][t["variant"]][t["scmId"]])
                    return run_scm_task(
                        task=t,
                        scm=scm,
                        strategy_id=s,
                        model=model,
                        backend=backend,
                        host=host,
                        no_think=no_think,
                        llm_caller=llm_caller,
                    )
                prob = ConstraintProblem.from_dict(bundle["problems"][t["variant"]][t["problemId"]])
                return run_smt_task(
                    task=t,
                    problem=prob,
                    strategy_id=s,
                    model=model,
                    backend=backend,
                    host=host,
                    no_think=no_think,
                    llm_caller=llm_caller,
                )

            trace = _with_bridge_energy(bridge_url, f"{suite_type}::{strat}::{task['taskId']}", _exec_one)
            trace["variant"] = task["variant"]
            trace["split"] = task["split"]
            runs.append(trace)

    # Aggregate summary per strategy & base-vs-variant breakdown
    summary_by_strategy: dict[str, Any] = {}
    by_strat: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in runs:
        by_strat[r["strategyId"]].append(r)

    for strat, items in by_strat.items():
        n = len(items)
        correct = sum(1 for r in items if r["verdict"]["overall_correct"])
        latencies = [float(r["latencyMs"]) for r in items]
        energies = [float(r["energyJoules"]) for r in items if r.get("energyJoules") is not None]
        tot_e = sum(energies) if energies else None
        ecpc = (tot_e / correct) if (tot_e is not None and correct > 0) else None

        by_var: dict[str, dict[str, Any]] = {}
        for v_key in sorted({r["variant"] for r in items}):
            sub = [r for r in items if r["variant"] == v_key]
            sc = sum(1 for r in sub if r["verdict"]["overall_correct"])
            by_var[v_key] = {
                "n": len(sub),
                "correct": sc,
                "accuracy": round(sc / len(sub), 4) if sub else 0.0,
            }

        summary_by_strategy[strat] = {
            "n": n,
            "correct": correct,
            "accuracy": round(correct / n, 4) if n else 0.0,
            "meanLatencyMs": round(sum(latencies) / n, 2) if n else 0.0,
            "totalEnergyJ": round(tot_e, 4) if tot_e is not None else None,
            "ecpcJoulesPerCorrect": round(ecpc, 4) if ecpc is not None else None,
            "repairsTotal": sum(int(r.get("repairs") or 0) for r in items),
            "byVariant": by_var,
        }

    # Paired McNemar comparisons across every ordered pair of strategies
    pairwise_mcnemar: list[dict[str, Any]] = []
    strat_maps = {
        s: {r["taskId"]: bool(r["verdict"]["overall_correct"]) for r in items}
        for s, items in by_strat.items()
    }
    for i in range(len(strategies)):
        for j in range(i + 1, len(strategies)):
            sa, sb = strategies[i], strategies[j]
            ma, mb = strat_maps.get(sa, {}), strat_maps.get(sb, {})
            shared = sorted(set(ma.keys()) & set(mb.keys()))
            b = sum(1 for tid in shared if ma[tid] and not mb[tid])
            c = sum(1 for tid in shared if not ma[tid] and mb[tid])
            pairwise_mcnemar.append({
                "strategyA": sa,
                "strategyB": sb,
                "nPaired": len(shared),
                "aOnlyCorrect": b,
                "bOnlyCorrect": c,
                "pValueExact": round(_exact_mcnemar(b, c), 6),
            })

    return {
        "suiteType": suite_type,
        "suiteId": bundle["suiteId"],
        "oracleVersion": bundle["oracleVersion"],
        "model": model,
        "backend": backend,
        "split": split,
        "variant": variant,
        "strategies": strategies,
        "summaryByStrategy": summary_by_strategy,
        "pairwiseMcNemar": pairwise_mcnemar,
        "runs": runs,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="NCAS Continuous SCM & Symbolic SMT Generalization Runner")
    parser.add_argument("--suite", choices=["scm_continuous", "smt_constraints"], required=True)
    parser.add_argument("--probe", default="", help="Run deterministic oracle probe on a specific taskId (no LLM)")
    parser.add_argument("--strategies", default="C0_direct_llm,B3_py_single_pass,B5_py_constrained_verified")
    parser.add_argument("--model", default="qwen3.5:4b")
    parser.add_argument("--backend", choices=["ollama", "llamacpp"], default="ollama")
    parser.add_argument("--host", default="http://localhost:11434")
    parser.add_argument("--split", choices=["dev", "held-out", "all"], default="held-out")
    parser.add_argument("--variant", choices=["base", "perturbed", "isomorphic", "all"], default="all")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--bridge-url", default="")
    parser.add_argument("--out", default="")
    args = parser.parse_args(argv)

    if args.probe:
        out = probe_generalization_task(suite_type=args.suite, task_id=args.probe)
        print(json.dumps(out, indent=2))
        return 0

    strats = [s.strip() for s in args.strategies.split(",") if s.strip()]
    report = run_paired_campaign(
        suite_type=args.suite,
        strategies=strats,
        model=args.model,
        backend=args.backend,
        host=args.host,
        split=args.split,
        variant=args.variant,
        limit=args.limit or None,
        bridge_url=args.bridge_url.strip() or None,
    )
    txt = json.dumps(report, indent=2)
    if args.out:
        Path(args.out).write_text(txt, encoding="utf-8")
    print(txt)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
