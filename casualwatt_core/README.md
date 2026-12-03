# CasualWatt v2 — Core Python (`casualwatt`)

Architettura esagonale modulare per la misura metrologica dell'energia e della qualità su carichi software e AI (modelli locali Ollama/vLLM, script generici, tool esterni agnostici, stime cloud isolate EcoLogits/SweetSpot).

## Principi non negoziabili

- **Framework agnostico**: CasualWatt osserva ed esegue workload tramite porte astratte (`WorkloadObserver`, `WorkloadAdapter`, `InferenceBackend`, `Scorer`). Tool esterni testati (es. benchmark o suite applicative esterne) non fanno parte del framework.
- **Onestà semantica dei domini**:
  - `measured` (contatori cumulativi reali: Windows EMI `pWh -> 3.6e-9 J`, Linux Powercap RAPL, NVML `mJ`, AMD SMI `uJ`, wattmetri esterni)
  - `derived` ($E_{\text{gross}} - E_{\text{baseline}}$, **mai** clamped a 0 se negativo)
  - `attributed` (allocazione esplicita per quota CPU busy-time, mai spacciata per misura diretta di processo)
  - `modelled` (`cloud_server` EcoLogits / SweetSpot, mai sommato alle misure locali)
- **Baseline scientifica (`baseline_v2`)**: finestre accoppiate *pre/post* ad estensione limitata (`n = 3..8`), semi-range conservativo su $n=3$ + errore standard robusto MAD, verifica di quiescenza OS non distruttiva (`quiet_lab` vs `real_world`), supporto `resident_floor` e verdetto *fail-closed* a 3 stati (`valid`, `uncertain`, `unavailable`).
- **UI disaccoppiata**: il server HTTP locale `casualwatt.bridge` (`http://127.0.0.1:8765`) collega la Web UI esistente ai provider reali senza creare accoppiamenti nel core.

## Comandi rapidi (senza dipendenze pip esterne obbligatorie)

```bash
PYTHONPATH=src python3 -m casualwatt.cli probe
PYTHONPATH=src python3 -m casualwatt.cli baseline-check --mode quiet_lab
PYTHONPATH=src python3 -m casualwatt.cli bridge --port 8765
PYTHONPATH=src python3 -m unittest discover -s tests -v
```
