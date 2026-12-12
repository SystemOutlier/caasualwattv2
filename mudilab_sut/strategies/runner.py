"""Black-box MUDILab strategy runner implementing Track A (LLM calls tools) vs Track B (Python calls tools).

Zero silent fallbacks:
- Track A (`A1_llm_tools_fixed`, `A2_llm_tools_typed`): uses native Ollama `/api/chat` tool-calling
  (avoiding the legacy `/v1` transport drop). If the model does not invoke `cau_inference`,
  the run is recorded as `tool_not_called` (never silently converted to Track B).
- Track B (`B1_py_number_only`, `B2_py_explained`, `B3_py_single_pass`): Python deterministically
  validates/normalizes the extracted dictionary and invokes `cau_inference`.

Can be invoked standalone via CLI as an external workload wrapped by CasualWatt:
  PYTHONPATH=. python3 -m mudilab_sut.strategies.runner --strategy B1_py_number_only --model llama3.2:3b --query "..."
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
from typing import Any
import urllib.error
import urllib.request

from mudilab_sut.fixed_core.bif_engine import BifNetwork, load_bif_file
from mudilab_sut.fixed_core.evaluator import ORACLE_VERSION, evaluate_prediction
from mudilab_sut.fixed_core.normalizer import canonicalize_label, normalize_translation
from mudilab_sut.fixed_core.tools_fixed import DEFAULT_BIF_PATH, cau_inference, read_graph

STRATEGIES: dict[str, dict[str, Any]] = {
    "C0_direct_llm": {
        "track": "C0",
        "tool_caller": "none",
        "title": "C0 · Senza MUDILab (LLM Diretto Zero-Tool)",
        "description": "Baseline diretta senza invocazione di tool causali: il modello risponde direttamente con la sola descrizione compatta della rete.",
    },
    "A1_llm_tools_fixed": {
        "track": "A",
        "tool_caller": "llm",
        "title": "A1 · LLM Tool-Calling (Original Fixed)",
        "description": "Il modello invoca nativamente read_graph() e cau_inference() tramite /api/chat con le correzioni minime di firma.",
    },
    "A2_llm_tools_typed": {
        "track": "A",
        "tool_caller": "llm",
        "title": "A2 · LLM Tool-Calling (Typed & Guided)",
        "description": "Il modello invoca tool tipizzati senza eval(), con catalogo compatto dei nodi BIF e disambiguazione delle coppie critiche.",
    },
    "B1_py_number_only": {
        "track": "B",
        "tool_caller": "python",
        "title": "B1 · Python-Orchestrated (2-Step Solo Numero)",
        "description": "Il modello classifica ed estrae JSON strutturato; Python normalizza gli stati e invoca cau_inference senza prosa finale.",
    },
    "B2_py_explained": {
        "track": "B",
        "tool_caller": "python",
        "title": "B2 · Python-Orchestrated (3-Step + Spiegazione)",
        "description": "Come B1 ma aggiunge il terzo passo di spiegazione causale per isolare il costo energetico della prosa in J/corretta.",
    },
    "B3_py_single_pass": {
        "track": "B",
        "tool_caller": "python",
        "title": "B3 · Python-Orchestrated (Single-Pass + Auto-Repair)",
        "description": "Una sola chiamata JSON estrae etichetta, input e output; Python normalizza e tenta 1 riparazione tracciata solo se necessario.",
    },
}

CLASSIFIER_PROMPT = (
    "You are an expert in causal relationships.\n"
    "Classify the user task with EXACTLY ONE of these 4 labels:\n"
    "- backward_reasoning: conditional probability of a variable given observed evidence (e.g. 'Given that X, how likely is it that Y?').\n"
    "- intervention: probability of Y after intervening / setting / forcing variable X (e.g. 'If we intervene / set X to ..., what is the probability of Y?').\n"
    "- coherence: checking whether conditions/evidences are compatible or conflicting with a target state.\n"
    "- counterfactual: counterfactual 'what if X had been A rather than B' probability bound.\n"
    "Reply ONLY with the single label word."
)

DISAMBIGUATION_HINT = (
    "Disambiguation rules for Insurance BN:\n"
    "- 'damage to this car' -> ThisCarDam (NOT Accident); 'accident severity / no accident' -> Accident.\n"
    "- 'driving quality' -> DrivQuality (Poor/Normal/Excellent); 'driving skill' -> DrivingSkill (SubStandard/Normal/Expert).\n"
    "- 'repair cost for this car' -> ThisCarCost; 'other car repair cost' -> OtherCarCost; 'injury liability cost' -> ILiCost; 'medical cost' -> MedCost; 'total property cost' -> PropCost.\n"
    "- Always use exact BIF variable names and canonical state names."
)


def _ollama_chat(
    host: str,
    model: str,
    messages: list[dict[str, Any]],
    *,
    tools: list[dict[str, Any]] | None = None,
    json_mode: bool = False,
    no_think: bool = True,
    num_predict: int = 512,
    temperature: float = 0.0,
    timeout_s: float | None = None,
) -> dict[str, Any]:
    url = f"{host.rstrip('/')}/api/chat"
    eff_predict = (
        int(num_predict)
        if no_think
        else (1024 if num_predict <= 128 else (1536 if num_predict <= 384 else max(int(num_predict), 2048)))
    )
    eff_timeout = float(timeout_s) if timeout_s is not None else (90.0 if no_think else 150.0)
    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "stream": False,
        "keep_alive": "10m",
        "options": {"temperature": temperature, "num_predict": eff_predict, "num_ctx": 4096},
    }
    if no_think:
        payload["think"] = False
    if tools:
        payload["tools"] = tools
    if json_mode:
        payload["format"] = "json"
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=eff_timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 400 and "think" in payload:
            payload.pop("think", None)
            req2 = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers={"Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(req2, timeout=eff_timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        else:
            raise
    dt_ms = (time.perf_counter() - t0) * 1000.0
    msg = data.get("message", {})
    return {
        "content": msg.get("content", ""),
        "tool_calls": msg.get("tool_calls", []) or [],
        "prompt_tokens": int(data.get("prompt_eval_count") or 0),
        "completion_tokens": int(data.get("eval_count") or 0),
        "eval_count": data.get("eval_count"),
        "done_reason": data.get("done_reason"),
        "latency_ms": round(dt_ms, 2),
    }


def _typed_tools_schema(net: BifNetwork) -> list[dict[str, Any]]:
    return [
        {
            "type": "function",
            "function": {
                "name": "read_graph",
                "description": "Inspect the Bayesian Network nodes, legal states, and causal arcs. Takes no arguments.",
                "parameters": {"type": "object", "properties": {}, "required": []},
            },
        },
        {
            "type": "function",
            "function": {
                "name": "cau_inference",
                "description": "Run exact causal inference on the active Bayesian Network.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "label": {
                            "type": "string",
                            "enum": ["backward_reasoning", "intervention", "coherence", "counterfactual"],
                        },
                        "input_vars": {
                            "type": "object",
                            "description": "Dictionary of evidence or intervention variable -> exact BIF state.",
                        },
                        "output_var": {"type": "string", "description": "Target variable name from the BIF network."},
                        "output_val": {"type": "string", "description": "Target state name from the BIF network."},
                    },
                    "required": ["label", "input_vars", "output_var", "output_val"],
                },
            },
        },
    ]


def run_strategy(
    *,
    strategy_id: str,
    query: str,
    model: str,
    ollama_host: str = "http://localhost:11434",
    bif_path: str | Path = DEFAULT_BIF_PATH,
    task_meta: dict[str, Any] | None = None,
    no_think: bool = True,
) -> dict[str, Any]:
    if strategy_id not in STRATEGIES:
        raise ValueError(f"Unknown strategy '{strategy_id}'. Valid: {list(STRATEGIES)}")

    net = load_bif_file(bif_path)
    meta = STRATEGIES[strategy_id]
    steps: list[dict[str, Any]] = []
    tool_calls_log: list[dict[str, Any]] = []
    total_prompt_tokens = 0
    total_completion_tokens = 0
    t_start = time.perf_counter()

    predicted_label = ""
    predicted_input: dict[str, str] = {}
    predicted_target_var = ""
    predicted_target_state = ""
    tool_result: dict[str, Any] | None = None
    final_answer = ""
    pre_tool_failure = ""
    adjustments: list[str] = []
    raw_tool_calls_all: list[Any] = []

    if meta["track"] == "C0":
        direct_sys = (
            "You are a causal reasoning assistant answering WITHOUT any external computational tools.\n"
            "Given the Bayesian Network structure below, answer the user's question directly and concisely:\n"
            "- For conditional probability or intervention queries, state the final decimal probability in [0, 1] (e.g., 0.2117).\n"
            "- For coherence queries, explicitly state whether the evidences are 'strongly compatible' or 'NOT strongly compatible' AND give the decimal probability.\n"
            "- For counterfactual queries, provide the exact probability interval [lower, upper] in [0, 1].\n\n"
            f"{net.describe_compact()}"
        )
        res = _ollama_chat(
            ollama_host,
            model,
            [{"role": "system", "content": direct_sys}, {"role": "user", "content": query}],
            no_think=no_think,
            num_predict=512,
        )
        total_prompt_tokens += res["prompt_tokens"]
        total_completion_tokens += res["completion_tokens"]
        final_answer = res["content"]
        steps.append({
            "name": "direct_zero_tool_llm",
            "latency_ms": res["latency_ms"],
            "prompt_tokens": res["prompt_tokens"],
            "completion_tokens": res["completion_tokens"],
            "eval_count": res.get("eval_count"),
            "done_reason": res.get("done_reason"),
            "tool_invocation_mode": "none",
            "output_preview": (res["content"] or "")[:300],
        })
    elif meta["track"] == "A":
        # Track A: Model decides and invokes tools natively via Ollama /api/chat
        tools = _typed_tools_schema(net)
        sys_prompt = (
            "You are an expert in causal inference on a Bayesian Network.\n"
            "You MUST call `cau_inference` with ALL 4 required arguments: "
            "label ('backward_reasoning' | 'intervention' | 'coherence' | 'counterfactual'), "
            "input_vars (exact {Var: State} dict), output_var (exact variable), output_val (exact state).\n"
            "Call `read_graph` first if you need to check node names or states.\n"
        )
        if strategy_id == "A2_llm_tools_typed":
            sys_prompt += "\n" + net.describe_compact() + "\n" + DISAMBIGUATION_HINT

        messages: list[dict[str, Any]] = [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": query},
        ]

        for turn in range(3):
            res = _ollama_chat(ollama_host, model, messages, tools=tools, no_think=no_think)
            total_prompt_tokens += res["prompt_tokens"]
            total_completion_tokens += res["completion_tokens"]
            raw_tool_calls_all.extend(res["tool_calls"])
            step_mode = "native_tool_call" if res["tool_calls"] else "none"
            steps.append({
                "name": f"llm_tool_turn_{turn + 1}",
                "latency_ms": res["latency_ms"],
                "prompt_tokens": res["prompt_tokens"],
                "completion_tokens": res["completion_tokens"],
                "eval_count": res.get("eval_count"),
                "done_reason": res.get("done_reason"),
                "tool_invocation_mode": step_mode,
                "output_preview": (res["content"] or "")[:300],
                "tool_calls_count": len(res["tool_calls"]),
            })
            if not res["tool_calls"]:
                final_answer = res["content"]
                break

            messages.append({"role": "assistant", "content": res["content"], "tool_calls": res["tool_calls"]})
            for tc in res["tool_calls"]:
                fn = tc.get("function", {})
                fname = fn.get("name", "")
                raw_args = fn.get("arguments", {})
                if isinstance(raw_args, str):
                    try:
                        raw_args = json.loads(raw_args)
                    except Exception:
                        raw_args = {}

                if fname == "read_graph":
                    gtxt = read_graph(bif_path)
                    tool_calls_log.append({
                        "caller": "llm",
                        "invocation_mode": "native_tool_call",
                        "name": "read_graph",
                        "args": {},
                        "raw_tool_call": tc,
                        "ok": True,
                    })
                    messages.append({"role": "tool", "content": gtxt})
                elif fname == "cau_inference":
                    if not isinstance(raw_args, dict):
                        raw_args = {}
                    raw_lbl = raw_args.get("label", "")
                    lbl = "" if isinstance(raw_lbl, (dict, list)) else str(raw_lbl)
                    in_v = raw_args.get("input_vars") if raw_args.get("input_vars") is not None else raw_args.get("input")
                    if in_v is None:
                        in_v = {}
                    out_obj = raw_args.get("output") if isinstance(raw_args.get("output"), dict) else {}
                    out_v = raw_args.get("output_var") if raw_args.get("output_var") is not None else (next(iter(out_obj.keys())) if out_obj else None)
                    raw_out_s = raw_args.get("output_val")
                    out_s = raw_out_s if raw_out_s is not None else (next(iter(out_obj.values())) if out_obj else None)
                    out = cau_inference(
                        lbl,
                        input_vars=in_v,
                        output_var=out_v,
                        output_val=out_s,
                        network=net,
                    )
                    predicted_label = canonicalize_label(lbl)
                    if out.get("normalized_input"):
                        predicted_input = out["normalized_input"]
                    elif isinstance(in_v, dict):
                        predicted_input = {
                            str(k): (json.dumps(v) if isinstance(v, (dict, list)) else ("" if v is None else str(v)))
                            for k, v in in_v.items()
                        }
                    else:
                        predicted_input = {}
                    if out.get("normalized_output"):
                        predicted_target_var, predicted_target_state = next(iter(out["normalized_output"].items()))
                    else:
                        predicted_target_var = "" if isinstance(out_v, (dict, list)) or out_v is None else str(out_v)
                        predicted_target_state = "" if isinstance(out_s, (dict, list)) or out_s is None else str(out_s)
                    adjustments.extend(out.get("adjustments", []))
                    tool_result = out
                    tool_calls_log.append({
                        "caller": "llm",
                        "invocation_mode": "native_tool_call",
                        "name": "cau_inference",
                        "args": raw_args,
                        "raw_tool_call": tc,
                        "ok": bool(out.get("ok")),
                        "error": out.get("error"),
                    })
                    messages.append({"role": "tool", "content": json.dumps(out)})
                    if out.get("ok"):
                        pre_tool_failure = ""
                        final_answer = out.get("answer", "")
                    else:
                        pre_tool_failure = str(out.get("failure_category") or "")
                else:
                    tool_calls_log.append({
                        "caller": "llm",
                        "invocation_mode": "native_tool_call",
                        "name": fname,
                        "args": raw_args,
                        "raw_tool_call": tc,
                        "ok": False,
                        "error": "Unknown tool",
                    })
                    messages.append({"role": "tool", "content": f"Error: unknown tool '{fname}'"})

            if tool_result and tool_result.get("ok"):
                break
    else:
        # Track B: Python orchestrates and calls `cau_inference` deterministically
        catalog = net.describe_compact()
        if strategy_id == "B3_py_single_pass":
            prompt = (
                f"{CLASSIFIER_PROMPT}\n\n{catalog}\n{DISAMBIGUATION_HINT}\n\n"
                'IMPORTANT: In "input" and "output", use the ACTUAL network variable names as JSON keys and their exact state names as values '
                '(NEVER write literal keys like "Var", "State", "TargetVar", or "TargetState").\n'
                '"label" MUST be exactly one of: "backward_reasoning", "intervention", "coherence", "counterfactual".\n'
                'Return ONLY valid JSON: {"label": "<one_of_4_labels>", "input": {"<VariableName>": "<StateName>"}, "output": {"<TargetVariableName>": "<TargetStateName>"}}\n'
                f"Query: {query}"
            )
            res = _ollama_chat(ollama_host, model, [{"role": "user", "content": prompt}], json_mode=True, no_think=no_think, num_predict=384)
            total_prompt_tokens += res["prompt_tokens"]
            total_completion_tokens += res["completion_tokens"]
            steps.append({
                "name": "single_pass_extract",
                "latency_ms": res["latency_ms"],
                "prompt_tokens": res["prompt_tokens"],
                "completion_tokens": res["completion_tokens"],
                "output_preview": res["content"][:300],
            })
            norm = normalize_translation(res["content"], net)
            if not norm.ok:
                # Tracked single schema-repair retry
                repair_prompt = (
                    f"Your previous JSON failed validation: {'; '.join(norm.errors)}.\n"
                    f"Use ONLY legal variable and state names from:\n{catalog}\n"
                    f"Original query: {query}\n"
                    'NEVER write literal keys like "Var" or "TargetVar". '
                    'Return ONLY corrected JSON {"label": "<one_of_4_labels>", "input": {"<VariableName>": "<StateName>"}, "output": {"<TargetVariableName>": "<TargetStateName>"}}.'
                )
                rep = _ollama_chat(ollama_host, model, [{"role": "user", "content": repair_prompt}], json_mode=True, no_think=no_think, num_predict=384)
                total_prompt_tokens += rep["prompt_tokens"]
                total_completion_tokens += rep["completion_tokens"]
                steps.append({
                    "name": "schema_auto_repair",
                    "latency_ms": rep["latency_ms"],
                    "prompt_tokens": rep["prompt_tokens"],
                    "completion_tokens": rep["completion_tokens"],
                    "output_preview": rep["content"][:300],
                })
                norm = normalize_translation(rep["content"], net)
            predicted_label = norm.canonical_label
        else:
            # B1 / B2: 2-step Classify + Extract
            cls_res = _ollama_chat(
                ollama_host,
                model,
                [{"role": "system", "content": CLASSIFIER_PROMPT}, {"role": "user", "content": query}],
                no_think=no_think,
                num_predict=96,
            )
            total_prompt_tokens += cls_res["prompt_tokens"]
            total_completion_tokens += cls_res["completion_tokens"]
            predicted_label = canonicalize_label(cls_res["content"])
            steps.append({
                "name": "classificator",
                "latency_ms": cls_res["latency_ms"],
                "prompt_tokens": cls_res["prompt_tokens"],
                "completion_tokens": cls_res["completion_tokens"],
                "output_preview": predicted_label,
            })

            ext_prompt = (
                f"Extract the query variables using ONLY this Bayesian Network vocabulary:\n{catalog}\n"
                f"{DISAMBIGUATION_HINT}\n"
                'IMPORTANT: Use the ACTUAL network variable names as JSON keys and their exact state names as values '
                '(NEVER write literal keys like "Var", "State", "TargetVar", or "TargetState").\n'
                'Return ONLY valid JSON: {"input": {"<VariableName>": "<StateName>"}, "output": {"<TargetVariableName>": "<TargetStateName>"}}\n'
                f"Task label: {predicted_label}\nQuery: {query}"
            )
            ext_res = _ollama_chat(ollama_host, model, [{"role": "user", "content": ext_prompt}], json_mode=True, no_think=no_think, num_predict=384)
            total_prompt_tokens += ext_res["prompt_tokens"]
            total_completion_tokens += ext_res["completion_tokens"]
            steps.append({
                "name": "translator",
                "latency_ms": ext_res["latency_ms"],
                "prompt_tokens": ext_res["prompt_tokens"],
                "completion_tokens": ext_res["completion_tokens"],
                "output_preview": ext_res["content"][:300],
            })
            norm = normalize_translation(ext_res["content"], net, raw_label=predicted_label)
            if norm.canonical_label:
                predicted_label = norm.canonical_label

        adjustments.extend(norm.adjustments)
        if norm.ok:
            predicted_input = norm.input_vars
            predicted_target_var = norm.output_var
            predicted_target_state = norm.output_val
            out = cau_inference(
                predicted_label,
                input_vars=predicted_input,
                output_var=predicted_target_var,
                output_val=predicted_target_state,
                network=net,
            )
            tool_result = out
            tool_calls_log.append({
                "caller": "python",
                "invocation_mode": "python_orchestrated_call",
                "name": "cau_inference",
                "args": {"label": predicted_label, "input_vars": predicted_input, "output_var": predicted_target_var, "output_val": predicted_target_state},
                "ok": bool(out.get("ok")),
                "error": out.get("error"),
            })
            final_answer = out.get("answer", "")

            if strategy_id == "B2_py_explained" and out.get("ok"):
                exp_res = _ollama_chat(
                    ollama_host,
                    model,
                    [{
                        "role": "user",
                        "content": (
                            f"Question: {query}\nExact causal engine result: {final_answer}\n"
                            "Provide a concise 2-sentence causal justification repeating the exact computed number."
                        ),
                    }],
                    no_think=no_think,
                    num_predict=384,
                )
                total_prompt_tokens += exp_res["prompt_tokens"]
                total_completion_tokens += exp_res["completion_tokens"]
                steps.append({
                    "name": "causal_explainer",
                    "latency_ms": exp_res["latency_ms"],
                    "prompt_tokens": exp_res["prompt_tokens"],
                    "completion_tokens": exp_res["completion_tokens"],
                    "output_preview": exp_res["content"][:300],
                })
                final_answer = f"{final_answer}\n\n{exp_res['content']}"
        else:
            pre_tool_failure = norm.failure_category or "grounding_validation_failed"
            final_answer = f"Pre-tool validation failed: {'; '.join(norm.errors)}"

    elapsed_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
    verdict_dict = None
    if task_meta:
        is_direct = meta["track"] == "C0"
        v = evaluate_prediction(
            ramo=task_meta["ramo"],
            expected_label=task_meta["etichetta_attesa"],
            expected_input=task_meta.get("evidence") or task_meta.get("intervention") or {},
            expected_target_var=task_meta["target_variable"],
            expected_target_state=task_meta["target_state"],
            expected_probability=task_meta.get("expected_probability"),
            expected_lower=task_meta.get("expected_lower"),
            expected_upper=task_meta.get("expected_upper"),
            expected_decision=task_meta.get("expected_decision"),
            predicted_label=predicted_label,
            predicted_input=predicted_input,
            predicted_target_var=predicted_target_var,
            predicted_target_state=predicted_target_state,
            predicted_probability=(tool_result or {}).get("probability"),
            predicted_lower=(tool_result or {}).get("lower"),
            predicted_upper=(tool_result or {}).get("upper"),
            predicted_decision=(tool_result or {}).get("decision"),
            predicted_text=final_answer,
            tool_invoked=any(tc["name"] == "cau_inference" for tc in tool_calls_log),
            tool_error=(tool_result or {}).get("error"),
            pre_tool_failure_category=pre_tool_failure,
            require_tool=not is_direct,
            require_label=not is_direct,
        )
        verdict_dict = v.__dict__

    cau_calls = [tc for tc in tool_calls_log if tc.get("name") == "cau_inference"]
    if meta["track"] == "C0" or not cau_calls:
        tool_invocation_mode = "none"
    else:
        tool_invocation_mode = str(cau_calls[-1].get("invocation_mode") or "none")

    return {
        "strategy_id": strategy_id,
        "track": meta["track"],
        "tool_caller": meta["tool_caller"],
        "tool_invocation_mode": tool_invocation_mode,
        "raw_tool_calls": raw_tool_calls_all,
        "oracle_version": ORACLE_VERSION,
        "model": model,
        "query": query,
        "network_name": net.name,
        "network_sha256": net.sha256,
        "predicted_label": predicted_label,
        "predicted_input": predicted_input,
        "predicted_target": {predicted_target_var: predicted_target_state} if predicted_target_var else {},
        "adjustments": adjustments,
        "tool_calls": tool_calls_log,
        "tool_result": tool_result,
        "final_answer": final_answer,
        "steps": steps,
        "total_latency_ms": elapsed_ms,
        "total_prompt_tokens": total_prompt_tokens,
        "total_completion_tokens": total_completion_tokens,
        "verdict": verdict_dict,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run MUDILab black-box strategy.")
    parser.add_argument("--strategy", required=True, choices=list(STRATEGIES))
    parser.add_argument("--model", required=True)
    parser.add_argument("--query", required=True)
    parser.add_argument("--host", default="http://localhost:11434")
    parser.add_argument("--bif", default=str(DEFAULT_BIF_PATH))
    parser.add_argument("--allow-think", action="store_true", help="Allow <think> reasoning blocks on reasoning models.")
    args = parser.parse_args()
    out = run_strategy(
        strategy_id=args.strategy,
        query=args.query,
        model=args.model,
        ollama_host=args.host,
        bif_path=args.bif,
        no_think=not args.allow_think,
    )
    print(json.dumps(out, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
