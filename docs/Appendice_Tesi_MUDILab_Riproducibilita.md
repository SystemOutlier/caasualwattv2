# Appendice di Riproducibilità e Guida Operativa — Campagna Locale Windows 11 (MUDILab)

> Versione leggibile in Markdown del sorgente LaTeX `docs/Appendice_Tesi_MUDILab_Riproducibilita.tex`, pronta da usare come guida operativa passo-passo quando eseguirai la campagna sul tuo PC.

---

## 1. Inventario dei Test Automatizzati

| Modulo / Suite | Comando di Verifica | Stato | Copertura Principale |
| :--- | :--- | :---: | :--- |
| `mudilab_sut` | `python3 -m unittest discover -s mudilab_sut/tests` | **17/17** | Oracolo `pgmpy`, invarianti `do`/controfattuali, hash SHA-256, schema B1–B3 |
| `casualwatt_core` | `python3 -m unittest discover -s casualwatt_core/tests` | **106/106** | Telemetria EMI/RAPL/NVML, isolamento domini, ECPC, Wilson CI, McNemar |
| Generatore Tesi | `python3 -m py_compile scripts/generate_mudilab_thesis_pack.py` | **OK** | Rigenerazione deterministica LaTeX + SVG |
| Campaign Runner | `python3 -m py_compile scripts/run_mudilab_live_campaign.py` | **OK** | Supporto duale `cloud_model` / `local_ollama`, checkpoint e `--resume` |
| Build Web / TS | `npm run build && npm run lint` | **OK** | Integrità SPA React/TypeScript e route `/api/mudilab/*` |

---

## 2. Hash Crittografici SHA-256 Certificati (`mudilab-oracle/2.1.1`)

| Suite | Artefatto | SHA-256 |
| :--- | :--- | :--- |
| `insurance_161` | Benchmark CSV (161 task) | `91a5a809d1262a7347bbc4d5d83f8a3135d01a26bab2d5cb02defcc643cbffe1` |
| `insurance_161` | Rete Base (`.bif`) | `39f9e706e9208e720a55a98b6811188b33a7292335a53373a9343a0c7065dab4` |
| `insurance_161` | Rete Perturbata Dirichlet (`.bif`) | `8b572235b98da1c3716b68a7ad20bd17d80a12bcb8f92c8aee15ec1e5e780443` |
| `asia_bnlearn` | Benchmark CSV | `8eb60ba46ab7bf6c003323a5eb2449d58103afd998a6541c52dcea4bc913d5a4` |
| `asia_bnlearn` | Rete Base (`.bif`) | `9f770c96940dc4d860b581602120790ac538983b30b28d38631b8184dc7b5f89` |
| `asia_bnlearn` | Rete Perturbata Dirichlet (`.bif`) | `a8c36c71334311e63691d46d198f27d9a932fdad26a81ae0eaefb1cd9ab3f6d1` |
| `sachs_bnlearn` | Benchmark CSV | `713ccfe4349f9c0b98235739bd73855b2beb2148d9be4f391569380464b7f7cb` |
| `sachs_bnlearn` | Rete Base (`.bif`) | `b7bd3931192f9e529f0f88bba15fca6cc61ba3c805d5c8ae57eba57ed3b332ec` |
| `sachs_bnlearn` | Rete Perturbata Dirichlet (`.bif`) | `4159c0d819ea00ccd623ac98d1c2d8fb478a76f996833bf1b07f504d366a8d50` |

> La cartella `mudilab_sut/original_ref/` è mantenuta in sola lettura e non viene mai modificata.

---

## 3. Protocollo Operativo per la Campagna Locale sul Tuo PC Windows 11

### Step 1 — Quiescenza dell'host
- PC collegato alla rete elettrica (AC) con profilo energetico stabile.
- Chiudi browser, schede pesanti, sincronizzazioni cloud (OneDrive/Dropbox) e aggiornamenti in background.
- Attendi ~60 secondi a riposo prima di avviare la campagna.

### Step 2 — Verifica modelli in Ollama
Assicurati che Ollama sia attivo su `http://localhost:11434` e che i modelli siano già scaricati:
```powershell
ollama list
# Se manca qualche modello:
ollama pull llama3.2:3b-instruct-q4_K_M
ollama pull qwen2.5:7b
ollama pull llama3.1:8b
```

### Step 3 — Avvio CasualWatt + Sensor Bridge hardware
Avvia il server CasualWatt (`npm run dev` sulla porta `3000`) e il Sensor Bridge Windows EMI, poi controlla che la telemetria hardware CPU sia attiva (nell'interfaccia o via `http://127.0.0.1:3000/api/hardware/status`).

### Step 4 — Lancio campagna locale Ollama (sequenziale + checkpoint automatico)
In **PowerShell** dalla root del progetto:
```powershell
python scripts/run_mudilab_live_campaign.py `
  --base-url http://127.0.0.1:3000 `
  --provider local_ollama `
  --target local_ollama `
  --ollama-host http://localhost:11434 `
  --models llama3.2:3b-instruct-q4_K_M qwen2.5:7b llama3.1:8b `
  --suites insurance_161:2 asia_bnlearn:1 sachs_bnlearn:1 `
  --workers 1 --delay 2.0 --timeout 180 --resume `
  --out docs/results/mudilab_live_local_pc.json
```
*(Se la sessione si interrompe o vuoi metterla in pausa con `Ctrl+C`, rilanciando esattamente lo stesso comando grazie a `--resume` riparte dal checkpoint senza rifare i run già completati. Per una prima prova rapida puoi iniziare con `--suites insurance_161:1 asia_bnlearn:1` o un singolo modello.)*

### Step 5 — Rigenerazione automatica di tutte le tabelle LaTeX e figure SVG
Appena la campagna locale finisce, esegui questo unico comando:
```powershell
python scripts/generate_mudilab_thesis_pack.py `
  --inputs docs/results/mudilab_live_insurance_161.json `
           docs/results/mudilab_live_asia_sachs.json `
           docs/results/mudilab_live_local_pc.json `
  --out-dir docs/tesi_mudilab
```
Questo rigenera automaticamente:
- `docs/tesi_mudilab/tabelle_tesi_mudilab.tex`
- `docs/tesi_mudilab/figura_pareto_cloud.svg`, `figura_base_vs_perturbata_cloud.svg`, `figura_errori_cloud.svg`
- `docs/tesi_mudilab/figura_pareto_locale_cpu.svg`, `figura_errori_locale_cpu.svg`
- `docs/tesi_mudilab/riepilogo_statistico_mudilab.json`

---

## 4. Checklist di Sicurezza e Consegna Finale

- [ ] **Ruota/revoca `NVIDIA_API_KEY`** su `build.nvidia.com` (e ogni altra chiave temporanea usata in sviluppo).
- [ ] Verifica che `.env` sia ignorato da Git (`git check-ignore -v .env`) e non committato; lascia nel repo solo `.env.example` senza segreti.
- [ ] Verifica che `mudilab_sut/original_ref/` non abbia modifiche (`git status mudilab_sut/original_ref`).
- [ ] Ricompila la tesi LaTeX dopo l'ultima esecuzione di `generate_mudilab_thesis_pack.py` verificando l'assenza di riferimenti `??`.
