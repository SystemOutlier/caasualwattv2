# Benchmark, accuratezza e robustezza del valutatore v2

**Tipo:** specifica valutazione (ADD v2 §6.3–6.4, ambiti 3–4).
**Baseline:** worktree `architecture/rebuild-v2` (`d484f822c`).
**Data:** 2 dicembre 2026.
**Stato:** documento di progettazione. Il record `evaluation.py` esiste; backend,
harness e scorer v2 sono previsti per Fase F.

> Principio: la valutazione della qualità è **indipendente** dall'acquisition
> energetica (ADR-010, `AGENTS.md` regola 8). Join energia/qualità solo su
> `(run_id, workload_id)` (`evaluation.py:131-138`).

## 1. Backend di inferenza sostituibili (ambito 3)

Porta prevista `InferenceBackend.run(request) -> InferenceOutcome` (Fase F):

- **Ollama** (locale) — adapter primario;
- **API cloud** — provider remoti;
- altri runtime.

Il misuratore non conosce il modello: osserva il workload, non lo possiede
(`workload.py:26-68`).

## 2. Benchmark e scoring

- **LM Evaluation Harness** (EleutherAI) come adapter di benchmark standard
  (`architettura software.md` §5.6, §13).
- **Benchmark personalizzati**: test in italiano, ground truth strutturato (es.
  pyAgrum per quesiti probabilistici), workflow multi-agente (MudiLab/Insurance).
- **Scoring indipendente**: Accuracy, Exact Match, F1, Pass@1, instruction
  compliance; human review dove serve.
- **Multi-agente e tool-using**: costo dell'intera traiettoria (chiamate e
  strumenti), non solo la singola risposta (`casualwatt_revisione_teorica.md:73`).

`EvaluationRecord` (`evaluation.py:20-81`) registra: `scorer_id`/`scorer_version`,
`dataset_id`/`dataset_revision`/`split`, `outcome`
(`correct`/`incorrect`/`abstained`/`excluded`), `score`, `exclusion_reason`,
riferimenti di adjudication (artifact ID).

## 3. Telemetria per run

Token input/output, latenza, **TTFT**, throughput (tokens/s), energia, costo
monetario. Energia per token con conteggio token **effettivo** (input+output) per
evitare confronti impropri fra modelli con risposte di lunghezza diversa
(`architettura software.md` §9).

## 4. Analisi

- Accuratezza con intervallo di Wilson 95% a livello di item
  (`evaluation.py:149-164`).
- Energia per richiesta, energia per risposta corretta (**ECPC**, indefinito con
  zero risposte corrette — `pareto.py:40-41`).
- Confronto appaiato bootstrap task-clustered, seed `20261202`, 4000 resample
  (`paired_statistics.py:90-96`).
- Frontiera di Pareto su accuratezza/copertura/energia-per-corretta, senza score
  composito arbitrario (`pareto.py:51-92`).

## 5. Distinzione benchmark vs generalizzazione (ADR-020)

L'accuratezza sul benchmark è una stima campionaria su quel task set. La
**generalizzazione** a una popolazione più ampia richiede task clusterati, run
ripetute e incertezza del giudice analizzati separatamente. L'unità statistica è
il **task**, non la riga (ADR-014).

## 6. Robustezza del valutatore (ambito 4, ADR-019)

Proprietà richieste allo scorer v2:

| Proprietà | Comportamento |
|---|---|
| Negazioni e ambiguità | risposta contraddittoria/ambigua → outcome non forzato |
| Ground truth validato | riferimento non valido → `None`, non accuratezza inventata |
| Tool call verificabili | tool non verificabile → riga `indeterminate` |
| Confidenza euristica vs calibrata | euristica dichiarata come tale, mai come probabilità calibrata |
| Valori non finiti | NaN/inf rifiutati, non entrano negli aggregati |
| Intervalli di confidenza | Wilson per accuratezza; bootstrap a cluster per task |
| Tracciabilità | metodo, versione, argomenti tool, ragione del verdetto registrati |

Il criterio robusto legacy (`robust_evaluator.py`) resta **secondario**; il
riferimento ufficiale resta il criterio delle misure pubblicate.

## 7. Verifica

- Join su `(run_id, workload_id)`; misure incomplete/invalid non in aggregati
  (`evaluation.py:173-180`); ECPC indefinito a zero corrette; replay da artefatti;
  test sui rami di robustezza.

## 8. Fonti

- LM Evaluation Harness: progetto software (EleutherAI).
- Ardito et al. (2019) G–H–D–A: ricerca/linee guida — riferimento metodologico,
  non certificazione.
- ISO 50006/50015/GUM: standard — riferimento concettuale, non conformità
  dichiarata (`casualwatt_revisione_teorica.md:220`).
- Corpus `ricerche/*`: fonte interna, citata file:riga.