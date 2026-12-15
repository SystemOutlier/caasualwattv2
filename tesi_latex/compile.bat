@echo off
REM ==============================================================================
REM Script di Compilazione per Windows — CasualWatt & NCAS
REM ==============================================================================

echo === [1/3] Compilazione Tesi Completa (Passo 1/2) ===
pdflatex -interaction=nonstopmode main_tesi.tex

echo === [2/3] Risoluzione Riferimenti e Indici (Passo 2/2) ===
pdflatex -interaction=nonstopmode main_tesi.tex

echo === [3/3] Compilazione Scheda di Presentazione (1 Pagina) ===
pdflatex -interaction=nonstopmode Presentazione_Una_Pagina_CasualWatt_NCAS.tex

echo ==========================================================
echo Compilazione completata con successo!
echo   - main_tesi.pdf
echo   - Presentazione_Una_Pagina_CasualWatt_NCAS.pdf
echo ==========================================================
pause
