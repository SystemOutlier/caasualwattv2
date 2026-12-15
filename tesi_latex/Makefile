# Makefile per la Tesi di Laurea Magistrale CasualWatt & NCAS

.PHONY: all tesi presentazione clean

all: tesi presentazione

tesi:
	pdflatex -interaction=nonstopmode main_tesi.tex
	pdflatex -interaction=nonstopmode main_tesi.tex

presentazione:
	pdflatex -interaction=nonstopmode Presentazione_Una_Pagina_CasualWatt_NCAS.tex

clean:
	rm -f *.aux *.log *.out *.toc *.lof *.lot *.fls *.fdb_latexmk capitoli/*.aux
