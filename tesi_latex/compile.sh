#!/usr/bin/env bash
# ==============================================================================
# Script di Compilazione per Linux e macOS — CasualWatt & NCAS
# ==============================================================================
set -e

echo "=== [1/3] Compilazione Tesi Completa (Passo 1/2) ==="
pdflatex -interaction=nonstopmode main_tesi.tex

echo "=== [2/3] Risoluzione Riferimenti e Indici (Passo 2/2) ==="
pdflatex -interaction=nonstopmode main_tesi.tex

echo "=== [3/3] Compilazione Scheda di Presentazione (1 Pagina) ==="
pdflatex -interaction=nonstopmode Presentazione_Una_Pagina_CasualWatt_NCAS.tex

echo "=========================================================="
echo "✅ Compilazione completata con successo!"
echo "   - main_tesi.pdf (Tesi completa)"
echo "   - Presentazione_Una_Pagina_CasualWatt_NCAS.pdf (Scheda 1 pag)"
echo "=========================================================="
