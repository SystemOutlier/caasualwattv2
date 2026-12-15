# Pacchetto Ufficiale LaTeX — Tesi di Laurea Magistrale in Informatica
## CasualWatt: A Comparative Energy Analysis of Causal LLM-Based Agent Frameworks

**Candidato:** Massimo Danilo Giuliana (Matricola 719086)  
**Relatore:** Prof. Davide Elio Ciucci  
**Correlatrice:** Dott.ssa Gloria Lopiano  
**Ateneo:** Università degli Studi di Milano-Bicocca — Dipartimento di Informatica, Sistemistica e Comunicazione  
**Anno Accademico:** 2025/2026 — **Sessione:** Febbraio 2027  

---

## 📁 Struttura della Cartella

Questa cartella è stata organizzata in modo completamente autonomo e modulare: non ha dipendenze esterne ed è pronta per la compilazione immediata sia su **Overleaf** che su PC locale (**TeX Live, MiKTeX, MacTeX**).

```text
tesi_latex/
├── main_tesi.tex                         # File principale di ingresso (Main Document)
├── logo_bicocca.png                      # Logo ufficiale Università degli Studi di Milano-Bicocca
├── logo_bicocca.svg                      # Versione vettoriale SVG del logo
├── main_tesi.pdf                         # PDF compilato completo (82 pagine)
│
├── capitoli/                             # Moduli LaTeX dei capitoli, tabelle e appendici
│   ├── tabelle_tesi_casualwatt_definitive.tex                   # Tabelle sperimentali 1-12
│   ├── Capitoli_Tesi_Definitivi_Risultati_Discussione_Conclusioni.tex  # Cap. 1-4 e Glossario
│   ├── Capitolo_Tesi_MUDILab_Validita_e_Conclusioni.tex         # Cap. NCAS e minacce alla validità
│   ├── tabelle_tesi_mudilab.tex                                 # Tabelle numeriche NCAS/MUDILab
│   ├── Appendice_Tesi_Test_e_Protocolli.tex                     # Appendice A (106 test CasualWatt)
│   ├── Appendice_Tesi_MUDILab_Riproducibilita.tex               # Appendice B (42 test NCAS)
│   └── Glossario_Tesi_CasualWatt_NCAS.tex                       # Modulo definizioni e glossario
│
├── figure/                               # Grafici e diagrammi vettoriali in formato PDF
│   ├── fig_arch_1_sistema_casualwatt_ncas.pdf
│   ├── fig_arch_2_pipeline_b5_b6_dual_engine.pdf
│   ├── fig_exp_1_pareto_ablazione_b5.pdf
│   ├── fig_exp_2_confronto_c0_track_a_b.pdf
│   ├── fig_exp_3_kv_cache_e_gbnf_vs_llguidance.pdf
│   ├── fig_exp_4_errori_e_overthinking_controfattuali.pdf
│   ├── figura_base_vs_perturbata_cloud.pdf
│   ├── figura_errori_cloud.pdf
│   ├── figura_errori_locale_cpu.pdf
│   ├── figura_pareto_cloud.pdf
│   └── figura_pareto_locale_cpu.pdf
│
├── Presentazione_Una_Pagina_CasualWatt_NCAS.tex  # Scheda sintetica di presentazione (1 pag. A4)
├── Presentazione_Una_Pagina_CasualWatt_NCAS.pdf  # PDF compilato della scheda (1 pagina esatta)
│
├── compile.sh                            # Script di compilazione per Linux / macOS
├── compile.bat                           # Script di compilazione per Windows
├── Makefile                              # Target make per compilazione e pulizia
└── README_COMPILAZIONE.md                # Questo documento di istruzioni
```

---

## 🚀 Come Compilare la Tesi

### Opzione A: Su Overleaf (Consigliata per la condivisione)
1. Accedi a [Overleaf](https://www.overleaf.com).
2. Clicca su **New Project** $\rightarrow$ **Upload Project**.
3. Carica il file `CasualWatt_Tesi_LaTeX.zip`.
4. Nel pannello a sinistra, assicurati che il file selezionato come **Main document** sia `main_tesi.tex`.
5. Premi **Recompile** (oppure `Ctrl + Enter`). Il documento si compilerà all'istante senza alcun errore né avviso bloccante.

### Opzione B: Su Linux / macOS (da terminale)
Apri il terminale all'interno di questa cartella ed esegui:
```bash
chmod +x compile.sh
./compile.sh
```
oppure manualmente tramite `pdflatex`:
```bash
pdflatex -interaction=nonstopmode main_tesi.tex
pdflatex -interaction=nonstopmode main_tesi.tex
```
*(Nota: il doppio passaggio è standard in LaTeX per risolvere numerazioni, indice generale, elenco figure ed elenco tabelle).*

### Opzione C: Su Windows (da Prompt dei comandi o PowerShell)
Fai doppio clic sul file `compile.bat` oppure esegui da riga di comando:
```cmd
compile.bat
```

### Opzione D: Con `make`
```bash
make        # Compila sia la tesi che la presentazione
make clean  # Rimuove i file ausiliari (.aux, .log, .toc, ecc.)
```

---

## 📄 Scheda di Presentazione (1 Pagina)
Per compilare separatamente la scheda sintetica di presentazione di una pagina A4 per il docente relatore:
```bash
pdflatex Presentazione_Una_Pagina_CasualWatt_NCAS.tex
```
Il file `Presentazione_Una_Pagina_CasualWatt_NCAS.pdf` generato rispetta rigorosamente il limite di una singola pagina A4 con formattazione a 9pt, tabelle ridimensionate con `resizebox` e tre pilastri di validazione sperimentale.

---

## 📦 Pacchetti LaTeX Utilizzati
Tutti i pacchetti utilizzati fanno parte delle distribuzioni standard TeX Live / MiKTeX:
- `report`, `geometry`, `inputenc` (utf8), `fontenc` (T1), `babel` (italian)
- `lmodern`, `microtype` (tipografia professionale a font vettoriali Type 1)
- `amsmath`, `amssymb`, `amsfonts`
- `booktabs`, `tabularx`, `longtable`, `multirow`, `array`
- `graphicx`, `listings`, `xcolor`, `hyperref`
