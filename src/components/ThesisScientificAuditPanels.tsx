import React, { useState } from 'react';
import katex from 'katex';
import {
  BookMarked,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FilePlus2,
  FlaskConical,
  Plus,
  Sigma,
  AlertCircle,
  AlertTriangle,
  Wand2
} from 'lucide-react';
import type {
  BibtexPatchItem,
  ChapterCompletenessItem,
  CitationAuditItem,
  FormulaAuditItem,
  ScientificValidationCheck,
  StaticAuditSummary
} from '../types/thesisAudit';

function renderFormulaHtml(latexExpression: string): string {
  const cleaned = latexExpression
    .trim()
    .replace(/^\\\[|\\\]$/g, '')
    .replace(/^\$\$|\$\$$/g, '')
    .replace(/^\$|\$$/g, '')
    .trim();
  if (!cleaned) return '';
  try {
    return katex.renderToString(cleaned, {
      displayMode: false,
      throwOnError: false,
      strict: 'ignore',
      trust: false
    });
  } catch {
    return '';
  }
}

/* ========================================================================== */
/* 1. CHAPTER COMPLETENESS PANEL                                              */
/* ========================================================================== */

interface ChapterCompletenessPanelProps {
  items: ChapterCompletenessItem[];
  lang: 'it' | 'en';
  copiedId: string | null;
  workingFiles: Record<string, string>;
  onCopyText: (id: string, text: string) => void;
  onOpenFile: (file: string) => void;
  onInsertSkeleton: (item: ChapterCompletenessItem) => void;
}

export const ChapterCompletenessPanel: React.FC<ChapterCompletenessPanelProps> = ({
  items,
  lang,
  copiedId,
  workingFiles,
  onCopyText,
  onOpenFile,
  onInsertSkeleton
}) => {
  const isIt = lang === 'it';
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  if (items.length === 0) return null;

  const counts = {
    present: items.filter((i) => i.status === 'present').length,
    partial: items.filter((i) => i.status === 'partial').length,
    outdated: items.filter((i) => i.status === 'outdated').length,
    missing: items.filter((i) => i.status === 'missing').length
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-base font-bold text-white">
            {isIt ? 'Mappa Completezza & Attualità Capitoli' : 'Chapter Completeness & Currency Map'}
          </h3>
          <p className="text-xs text-slate-400">
            {isIt
              ? 'Verifica la presenza dei capitoli e delle sezioni essenziali di una tesi scientifica e individua le parti mancanti o non aggiornate.'
              : 'Checks essential thesis chapters and sections to spot missing or outdated components.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
          <span className="text-emerald-400 font-semibold">
            {counts.present} {isIt ? 'presenti' : 'present'}
          </span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className="text-sky-400 font-semibold">
            {counts.partial} {isIt ? 'parziali' : 'partial'}
          </span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className="text-amber-400 font-semibold">
            {counts.outdated} {isIt ? 'superati' : 'outdated'}
          </span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className="text-rose-400 font-semibold">
            {counts.missing} {isIt ? 'mancanti' : 'missing'}
          </span>
        </div>
      </div>

      <div className="divide-y divide-slate-800">
        {items.map((item) => {
          const statusColor =
            item.status === 'present'
              ? 'text-emerald-400'
              : item.status === 'partial'
                ? 'text-sky-400'
                : item.status === 'outdated'
                  ? 'text-amber-400'
                  : 'text-rose-400';
          const statusLabel =
            item.status === 'present'
              ? isIt
                ? 'Presente e attuale'
                : 'Present & current'
              : item.status === 'partial'
                ? isIt
                  ? 'Parziale'
                  : 'Partial'
                : item.status === 'outdated'
                  ? isIt
                    ? 'Non aggiornato'
                    : 'Outdated'
                  : isIt
                    ? 'Mancante'
                    : 'Missing';

          const hasSkeleton = Boolean(item.suggestedLatexSkeleton && item.suggestedLatexSkeleton.trim());
          const isOpen = Boolean(expandedIds[item.id]);
          const canOpenFoundFile = Boolean(item.foundInFile && workingFiles[item.foundInFile] !== undefined);

          return (
            <div key={item.id} className="py-4 first:pt-1 last:pb-0 space-y-2.5">
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className={`font-semibold ${statusColor}`}>{statusLabel}</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-sm font-bold text-white">{item.expectedSection}</span>
                    {item.foundInFile && (
                      <>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        {canOpenFoundFile ? (
                          <button
                            type="button"
                            onClick={() => onOpenFile(item.foundInFile)}
                            className="font-mono text-emerald-400 hover:underline cursor-pointer"
                          >
                            {item.foundInFile}
                          </button>
                        ) : (
                          <span className="font-mono text-slate-400">{item.foundInFile}</span>
                        )}
                      </>
                    )}
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">{item.assessment}</p>
                </div>

                {hasSkeleton && item.status !== 'present' && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedIds((prev) => ({ ...prev, [item.id]: !isOpen }))
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-800 hover:border-slate-700 text-xs text-slate-300 cursor-pointer whitespace-nowrap"
                    >
                      {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      <span>{isIt ? 'Scheletro LaTeX' : 'LaTeX Skeleton'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onCopyText(`ch_${item.id}`, item.suggestedLatexSkeleton)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-800 hover:border-slate-700 text-xs text-slate-200 cursor-pointer whitespace-nowrap"
                    >
                      {copiedId === `ch_${item.id}` ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          <span>{isIt ? 'Copiato' : 'Copied'}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>{isIt ? 'Copia' : 'Copy'}</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onInsertSkeleton(item)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      <FilePlus2 className="w-3.5 h-3.5" />
                      <span>{isIt ? 'Inserisci nell’Editor' : 'Insert in Editor'}</span>
                    </button>
                  </div>
                )}
              </div>

              {hasSkeleton && isOpen && (
                <pre className="bg-slate-950 border border-slate-800 rounded-lg p-3.5 text-[11px] font-mono text-emerald-200/95 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                  {item.suggestedLatexSkeleton}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/* ========================================================================== */
/* 2. FORMULA AUDIT MATRIX PANEL                                              */
/* ========================================================================== */

interface FormulaAuditMatrixPanelProps {
  items: FormulaAuditItem[];
  equationsDetected?: number;
  lang: 'it' | 'en';
  copiedId: string | null;
  appliedFormulaIds: Record<string, boolean>;
  onCopyText: (id: string, text: string) => void;
  onJumpToLine: (file: string, line: number | null) => void;
  onApplyFormulaPatch: (item: FormulaAuditItem) => void;
}

export const FormulaAuditMatrixPanel: React.FC<FormulaAuditMatrixPanelProps> = ({
  items,
  equationsDetected,
  lang,
  copiedId,
  appliedFormulaIds,
  onCopyText,
  onJumpToLine,
  onApplyFormulaPatch
}) => {
  const isIt = lang === 'it';
  const [expandedPatches, setExpandedPatches] = useState<Record<string, boolean>>({});

  const verifiedCount = items.filter((i) => i.status === 'verified').length;
  const needsActionCount = items.length - verifiedCount;

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Sigma className="w-4 h-4 text-emerald-400" />
            <h3 className="text-base font-bold text-white">
              {isIt ? 'Matrice Formule, Spiegazione del "Perché" & Validazione' : 'Formula Audit Matrix & Scientific Validation'}
            </h3>
          </div>
          <p className="text-xs text-slate-400">
            {isIt
              ? 'Verifica che ogni formula usata nel progetto sia scritta correttamente, con simboli/unità definiti, motivazione esplicita e validazione scientifica.'
              : 'Audits every key equation for notation clarity, rationale ("why"), and scientific validation.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
          {typeof equationsDetected === 'number' && (
            <>
              <span className="text-slate-300">
                {equationsDetected} {isIt ? 'equazioni rilevate' : 'equations detected'}
              </span>
              <span className="text-slate-600" aria-hidden="true">·</span>
            </>
          )}
          <span className="text-emerald-400 font-semibold">
            {verifiedCount} {isIt ? 'verificate' : 'verified'}
          </span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className={needsActionCount > 0 ? 'text-amber-400 font-semibold' : 'text-slate-400'}>
            {needsActionCount} {isIt ? 'da integrare/chiarire' : 'need action'}
          </span>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-lg">
          {isIt
            ? 'Nessuna voce nella matrice formule per questo audit. Riavvia la verifica con l’ambito "Completo" o "Rigore Scientifico, Formule & Bibliografia".'
            : 'No formula audit entries in this report. Re-run with Full or Scientific Rigor focus.'}
        </div>
      ) : (
        <div className="divide-y divide-slate-800">
          {items.map((fm) => {
            const html = renderFormulaHtml(fm.latexExpression);
            const hasPatch = Boolean(fm.suggestedPatchLatex && fm.suggestedPatchLatex.trim());
            const isPatchOpen = expandedPatches[fm.id] !== false;
            const isApplied = Boolean(appliedFormulaIds[fm.id]);

            const statusColor =
              fm.status === 'verified'
                ? 'text-emerald-400'
                : fm.status === 'needs_explanation'
                  ? 'text-amber-400'
                  : 'text-rose-400';

            const statusLabel =
              fm.status === 'verified'
                ? isIt
                  ? 'Verificata'
                  : 'Verified'
                : fm.status === 'needs_explanation'
                  ? isIt
                    ? 'Spiegazione incompleta'
                    : 'Needs explanation'
                  : fm.status === 'missing_formula'
                    ? isIt
                      ? 'Formula mancante'
                      : 'Missing formula'
                    : isIt
                      ? 'Incoerente / Errata'
                      : 'Inconsistent';

            const checkText = (ok: boolean, label: string) => (
              <span className={`inline-flex items-center gap-1 ${ok ? 'text-emerald-400' : 'text-rose-400'}`}>
                {ok ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : <AlertCircle className="w-3.5 h-3.5 shrink-0" />}
                <span>
                  {label}: <strong>{ok ? (isIt ? 'Sì' : 'Yes') : 'No'}</strong>
                </span>
              </span>
            );

            return (
              <div key={fm.id} className={`py-5 first:pt-1 last:pb-0 space-y-3 ${isApplied ? 'opacity-75' : ''}`}>
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className={`font-semibold ${statusColor}`}>{statusLabel}</span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <h4 className="text-sm font-bold text-white">{fm.name}</h4>
                      {fm.file && (
                        <>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() => onJumpToLine(fm.file, fm.lineHint)}
                            className="font-mono text-emerald-400 hover:underline cursor-pointer tabular-nums"
                          >
                            {fm.file}
                            {fm.lineHint ? `:${fm.lineHint}` : ''}
                          </button>
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                      {checkText(fm.symbolsDefined, isIt ? 'Simboli & Unità' : 'Symbols & Units')}
                      {checkText(fm.whyExplained, isIt ? 'Motivazione ("Perché")' : 'Rationale ("Why")')}
                      {checkText(fm.scientificallyValidated, isIt ? 'Validazione scientifica' : 'Scientific validation')}
                    </div>
                  </div>

                  {isApplied && (
                    <span className="text-xs font-semibold text-emerald-400 whitespace-nowrap">
                      {isIt ? 'Patch applicata' : 'Patch applied'}
                    </span>
                  )}
                </div>

                {/* Rendered KaTeX Formula Box */}
                {fm.latexExpression && (
                  <div className="bg-slate-950 border border-slate-800 rounded-lg px-4 py-3 overflow-x-auto">
                    {html ? (
                      <div
                        className="text-slate-100 text-sm"
                        dangerouslySetInnerHTML={{ __html: html }}
                      />
                    ) : (
                      <code className="text-xs font-mono text-emerald-200">{fm.latexExpression}</code>
                    )}
                  </div>
                )}

                <p className="text-xs text-slate-200 leading-relaxed">{fm.critique}</p>

                {hasPatch && (
                  <div className="space-y-2 pt-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedPatches((prev) => ({ ...prev, [fm.id]: !isPatchOpen }))
                        }
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400 hover:text-emerald-300 cursor-pointer"
                      >
                        {isPatchOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        <span>{isIt ? 'Patch LaTeX formula + spiegazione scientifica' : 'Formula + explanation LaTeX patch'}</span>
                      </button>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onCopyText(`fm_${fm.id}`, fm.suggestedPatchLatex)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-800 hover:border-slate-700 text-xs text-slate-200 cursor-pointer whitespace-nowrap"
                        >
                          {copiedId === `fm_${fm.id}` ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                              <span>{isIt ? 'Copiata' : 'Copied'}</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>{isIt ? 'Copia LaTeX' : 'Copy LaTeX'}</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onApplyFormulaPatch(fm)}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>{isIt ? 'Applica Patch Formula' : 'Apply Formula Patch'}</span>
                        </button>
                      </div>
                    </div>

                    {isPatchOpen && (
                      <pre className="bg-slate-950 border border-slate-800 rounded-lg p-3.5 text-[11px] font-mono text-emerald-200/95 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                        {fm.suggestedPatchLatex}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

/* ========================================================================== */
/* 3. SCIENTIFIC VALIDATION, CITATIONS & BIBTEX PATCHES PANEL                 */
/* ========================================================================== */

interface ValidationAndBibPanelProps {
  staticSummary: StaticAuditSummary;
  scientificValidation: ScientificValidationCheck[];
  citationAudit: CitationAuditItem[];
  bibtexPatches: BibtexPatchItem[];
  existingBibKeys: Set<string>;
  lang: 'it' | 'en';
  copiedId: string | null;
  onCopyText: (id: string, text: string) => void;
  onJumpToFile: (file: string) => void;
  onAppendBibtexEntries: (entries: BibtexPatchItem[]) => void;
  onDownloadBibFile: () => void;
}

export const ValidationAndBibPanel: React.FC<ValidationAndBibPanelProps> = ({
  staticSummary,
  scientificValidation,
  citationAudit,
  bibtexPatches,
  existingBibKeys,
  lang,
  copiedId,
  onCopyText,
  onJumpToFile,
  onAppendBibtexEntries,
  onDownloadBibFile
}) => {
  const isIt = lang === 'it';
  const unresolvedCites = staticSummary.unresolvedCitations || [];
  const pendingBibPatches = bibtexPatches.filter((b) => !existingBibKeys.has(b.citeKey));

  return (
    <div className="space-y-6">
      {/* Static Deterministic Citation & Formula Telemetry Strip */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-bold text-white">
              {isIt ? 'Verifiche Deterministiche Bibliografia & Equazioni' : 'Deterministic Bibliography & Equation Checks'}
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums text-slate-300">
            <span>
              {staticSummary.bibKeysDefined ?? 0} {isIt ? 'chiavi .bib definite' : '.bib keys defined'}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span>
              {staticSummary.citationsUsed ?? 0} {isIt ? '\\cite nei .tex' : '\\cite in .tex'}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className={unresolvedCites.length > 0 ? 'text-rose-400 font-semibold' : 'text-emerald-400 font-semibold'}>
              {unresolvedCites.length} {isIt ? '\\cite non risolte' : 'unresolved \\cite'}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span>
              {staticSummary.equationsDetected ?? 0} {isIt ? 'equazioni' : 'equations'}
            </span>
          </div>
        </div>

        {unresolvedCites.length > 0 && (
          <div className="pt-2 border-t border-slate-800/80 text-xs text-rose-300 font-mono">
            <span className="font-sans font-semibold text-rose-400 mr-2">
              {isIt ? 'Chiavi \\cite mancanti dal .bib:' : 'Missing \\cite keys:'}
            </span>
            {unresolvedCites.join(', ')}
          </div>
        )}
      </div>

      {/* Scientific Validation Pillars */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
        <div className="space-y-1">
          <h3 className="text-base font-bold text-white">
            {isIt ? 'Validazione Scientifica del Progetto e dei Risultati' : 'Scientific Validation of Project & Results'}
          </h3>
          <p className="text-xs text-slate-400">
            {isIt
              ? 'Verifica il rigore sperimentale: baseline, significatività statistica, validità metrologica, riproducibilità e minacce alla validità.'
              : 'Checks experimental rigor: baselines, statistical significance, metrological validity, reproducibility, and threats to validity.'}
          </p>
        </div>

        {scientificValidation.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-lg">
            {isIt
              ? 'Nessun pilastro di validazione presente in questo report. Avvia un nuovo audit completo.'
              : 'No validation pillars in this report. Run a fresh full audit.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {scientificValidation.map((sv) => {
              const statusColor =
                sv.status === 'validated'
                  ? 'text-emerald-400'
                  : sv.status === 'partial'
                    ? 'text-amber-400'
                    : 'text-rose-400';
              const statusLabel =
                sv.status === 'validated'
                  ? isIt
                    ? 'Validato'
                    : 'Validated'
                  : sv.status === 'partial'
                    ? isIt
                      ? 'Parziale'
                      : 'Partial'
                    : isIt
                      ? 'Rigore carente'
                      : 'Missing rigor';

              return (
                <div
                  key={sv.id}
                  className="bg-slate-950 border border-slate-800 rounded-lg p-4 space-y-2 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <h4 className="text-sm font-bold text-white">{sv.pillar}</h4>
                    <span className={`font-semibold whitespace-nowrap ${statusColor}`}>{statusLabel}</span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">
                    <span className="text-slate-400 font-semibold">{isIt ? 'Evidenza: ' : 'Evidence: '}</span>
                    {sv.evidence}
                  </p>
                  {sv.gap && (
                    <p className="text-amber-200/90 leading-relaxed">
                      <span className="text-amber-400 font-semibold">{isIt ? 'Gap da colmare: ' : 'Gap: '}</span>
                      {sv.gap}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Citations & Documentation Audit */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
        <div className="space-y-1">
          <h3 className="text-base font-bold text-white">
            {isIt ? 'Verifica Citazioni, Riferimenti e Documentazione' : 'Citations, References & Documentation Audit'}
          </h3>
          <p className="text-xs text-slate-400">
            {isIt
              ? 'Individua affermazioni prive di fonte, standard/datasheet non citati e chiavi \\cite rotte.'
              : 'Flags unsupported claims, uncited standards/datasheets, and broken \\cite keys.'}
          </p>
        </div>

        {citationAudit.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-lg">
            {isIt
              ? 'Nessuna criticità sulle citazioni rilevata in questo report.'
              : 'No citation issues reported in this audit.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-800">
            {citationAudit.map((cit) => {
              const issueColor =
                cit.issueType === 'broken_cite_key'
                  ? 'text-rose-400'
                  : cit.issueType === 'missing_citation'
                    ? 'text-amber-400'
                    : 'text-sky-400';
              const issueLabel =
                cit.issueType === 'broken_cite_key'
                  ? isIt
                    ? '\\cite non risolta'
                    : 'Broken \\cite key'
                  : cit.issueType === 'missing_citation'
                    ? isIt
                      ? 'Citazione mancante'
                      : 'Missing citation'
                    : isIt
                      ? 'Documentazione debole'
                      : 'Weak documentation';

              return (
                <div key={cit.id} className="py-4 first:pt-1 last:pb-0 space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <AlertTriangle className={`w-3.5 h-3.5 shrink-0 ${issueColor}`} />
                    <span className={`font-semibold ${issueColor}`}>{issueLabel}</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => onJumpToFile(cit.file)}
                      className="font-mono text-emerald-400 hover:underline cursor-pointer"
                    >
                      {cit.file}
                    </button>
                    {cit.sectionRef && (
                      <>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="text-slate-400">{cit.sectionRef}</span>
                      </>
                    )}
                    {cit.citeKey && (
                      <>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <code className="font-mono text-slate-200">\cite{`{${cit.citeKey}}`}</code>
                      </>
                    )}
                  </div>
                  <p className="text-slate-200 leading-relaxed">{cit.claim}</p>
                  <p className="text-slate-400 leading-relaxed">
                    <strong className="text-slate-300">{isIt ? 'Azione consigliata: ' : 'Recommendation: '}</strong>
                    {cit.recommendation}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Ready-to-Apply BibTeX Patches */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <BookMarked className="w-4 h-4 text-emerald-400" />
              <h3 className="text-base font-bold text-white">
                {isIt
                  ? `Patch BibTeX Pronte (${bibtexPatches.length})`
                  : `Ready BibTeX Patches (${bibtexPatches.length})`}
              </h3>
            </div>
            <p className="text-xs text-slate-400">
              {isIt
                ? 'Voci bibliografiche primarie (paper, standard, datasheet) pronte da accodare al file .bib del progetto con supporto Annulla.'
                : 'Primary references (papers, standards, datasheets) ready to append to your project .bib file with 1-click Undo.'}
            </p>
          </div>

          {bibtexPatches.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onDownloadBibFile}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 hover:border-slate-600 text-xs font-semibold text-slate-200 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-emerald-400" />
                <span>{isIt ? 'Scarica .bib' : 'Download .bib'}</span>
              </button>
              <button
                type="button"
                disabled={pendingBibPatches.length === 0}
                onClick={() => onAppendBibtexEntries(pendingBibPatches)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  {pendingBibPatches.length > 0
                    ? isIt
                      ? `Aggiungi tutte al .bib (${pendingBibPatches.length})`
                      : `Append all to .bib (${pendingBibPatches.length})`
                    : isIt
                      ? 'Tutte già nel .bib'
                      : 'All already in .bib'}
                </span>
              </button>
            </div>
          )}
        </div>

        {bibtexPatches.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-lg">
            {isIt
              ? 'Nessuna patch BibTeX proposta in questo audit.'
              : 'No BibTeX patches suggested in this audit.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-800">
            {bibtexPatches.map((bib) => {
              const alreadyInBib = existingBibKeys.has(bib.citeKey);
              return (
                <div key={bib.id} className="py-4 first:pt-1 last:pb-0 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <code className="font-mono font-semibold text-emerald-400">@{bib.citeKey}</code>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="text-sm font-bold text-white">{bib.title}</span>
                      </div>
                      <p className="text-xs text-slate-300 leading-relaxed">{bib.reason}</p>
                      {bib.suggestedInlineCiteContext && (
                        <p className="text-xs text-slate-400">
                          <span className="font-semibold text-slate-300">
                            {isIt ? 'Uso consigliato: ' : 'Suggested cite: '}
                          </span>
                          <span className="font-mono text-[11px]">{bib.suggestedInlineCiteContext}</span>
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onCopyText(`bib_${bib.id}`, bib.bibtexEntry)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-800 hover:border-slate-700 text-xs text-slate-200 cursor-pointer whitespace-nowrap"
                      >
                        {copiedId === `bib_${bib.id}` ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            <span>{isIt ? 'Copiata' : 'Copied'}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>{isIt ? 'Copia BibTeX' : 'Copy BibTeX'}</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={alreadyInBib}
                        onClick={() => onAppendBibtexEntries([bib])}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold whitespace-nowrap ${
                          alreadyInBib
                            ? 'bg-emerald-950/50 border border-emerald-500/35 text-emerald-300 cursor-default'
                            : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 cursor-pointer'
                        }`}
                      >
                        {alreadyInBib ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{isIt ? 'Già nel .bib' : 'In .bib'}</span>
                          </>
                        ) : (
                          <>
                            <Plus className="w-3.5 h-3.5" />
                            <span>{isIt ? 'Aggiungi al .bib' : 'Append to .bib'}</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  <pre className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-[11px] font-mono text-emerald-200/95 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                    {bib.bibtexEntry}
                  </pre>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
