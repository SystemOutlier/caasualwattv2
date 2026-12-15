import React, { useMemo, useRef, useState } from 'react';
import {
  SlidersHorizontal,
  Database,
  Upload,
  X,
  ChevronDown,
  ChevronRight,
  FileText,
  BookOpen,
  FileJson
} from 'lucide-react';
import type {
  AuditInstructionPresetId,
  CustomGroundTruthFile,
  GroundTruthSourceGroup,
  GroundTruthSourceItem
} from '../types/thesisAudit';

export interface AuditPresetMeta {
  id: AuditInstructionPresetId;
  labelIt: string;
  labelEn: string;
  descIt: string;
  descEn: string;
}

export const AUDIT_INSTRUCTION_PRESETS: AuditPresetMeta[] = [
  {
    id: 'results_first_move_ops_appendix',
    labelIt: 'Focus sui risultati (fasi operative → Appendice)',
    labelEn: 'Results-first focus (move operational steps to Appendix)',
    descIt: 'Sintetizza la cronaca del lavoro svolto nei capitoli e sposta i dettagli operativi in Appendice.',
    descEn: 'Trim work-log prose in main chapters and move operational details to Appendix.'
  },
  {
    id: 'explain_all_formulas_why',
    labelIt: 'Formule: simboli, perché e validazione',
    labelEn: 'Formulas: symbols, rationale & validation',
    descIt: 'Controlla che ogni formula definisca simboli/unità, motivi il perché e sia validata scientificamente.',
    descEn: 'Verify every equation defines symbols/units, explains why it is used, and has validation.'
  },
  {
    id: 'strict_citations_bibtex',
    labelIt: 'Verifica citazioni, fonti e patch BibTeX',
    labelEn: 'Strict citation audit & BibTeX patches',
    descIt: 'Segnala affermazioni o strumenti senza fonte, chiavi \\cite rotte e genera voci BibTeX pronte.',
    descEn: 'Flag uncited claims or broken \\cite keys and generate ready-to-append BibTeX entries.'
  },
  {
    id: 'check_chapter_completeness',
    labelIt: 'Completezza capitoli e attualità',
    labelEn: 'Chapter completeness & recency',
    descIt: 'Verifica se mancano capitoli/sezioni importanti o se parti della tesi sono superate.',
    descEn: 'Check for missing core thesis chapters/sections or outdated sections.'
  },
  {
    id: 'verify_numbers_against_gt',
    labelIt: 'Coerenza numerica con Ground Truth',
    labelEn: 'Cross-check numbers against Ground Truth',
    descIt: 'Confronta metriche, run, Joule, ECPC, p-value e tabelle con i dataset selezionati.',
    descEn: 'Verify metrics, run counts, Joules, ECPC, p-values, and tables against selected datasets.'
  },
  {
    id: 'check_threats_reproducibility',
    labelIt: 'Minacce alla validità e riproducibilità',
    labelEn: 'Threats to validity & reproducibility',
    descIt: 'Valuta controllo baseline, significatività statistica, anti-contaminazione e limiti.',
    descEn: 'Audit baseline control, statistical significance, anti-contamination, and limitations.'
  },
  {
    id: 'academic_italian_concise',
    labelIt: 'Stile accademico chiaro e rigoroso',
    labelEn: 'Clear & rigorous academic prose',
    descIt: 'Segnala frasi vaghe, ridondanze o tono colloquiale proponendo riscritture precise.',
    descEn: 'Flag vague phrasing, redundancy, or informal tone with crisp academic rewrites.'
  },
  {
    id: 'check_latex_tables_figures',
    labelIt: 'Qualità LaTeX, tabelle e riferimenti',
    labelEn: 'LaTeX quality, tables & cross-refs',
    descIt: 'Controlla \\ref, \\label, ambienti, leggibilità tabelle booktabs e impaginazione.',
    descEn: 'Check \\ref/\\label consistency, environments, booktabs tables, and layout.'
  }
];

export const DEFAULT_AUDIT_PRESET_IDS: AuditInstructionPresetId[] = [
  'results_first_move_ops_appendix',
  'explain_all_formulas_why',
  'strict_citations_bibtex',
  'check_chapter_completeness',
  'verify_numbers_against_gt',
  'check_threats_reproducibility'
];

interface ThesisAuditConfigPanelProps {
  lang: 'it' | 'en';
  isOpen: boolean;
  onToggleOpen: () => void;
  selectedPresets: AuditInstructionPresetId[];
  onChangePresets: (next: AuditInstructionPresetId[]) => void;
  customInstructions: string;
  onChangeCustomInstructions: (val: string) => void;
  includeGroundTruth: boolean;
  onToggleIncludeGroundTruth: (val: boolean) => void;
  availableGroundTruthSources: GroundTruthSourceItem[];
  selectedGroundTruthIds: string[];
  onChangeSelectedGroundTruthIds: (next: string[]) => void;
  customGroundTruthFiles: CustomGroundTruthFile[];
  onAddCustomGroundTruthFiles: (files: CustomGroundTruthFile[]) => void;
  onRemoveCustomGroundTruthFile: (id: string) => void;
}

function formatShortSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const ThesisAuditConfigPanel: React.FC<ThesisAuditConfigPanelProps> = ({
  lang,
  isOpen,
  onToggleOpen,
  selectedPresets,
  onChangePresets,
  customInstructions,
  onChangeCustomInstructions,
  includeGroundTruth,
  onToggleIncludeGroundTruth,
  availableGroundTruthSources,
  selectedGroundTruthIds,
  onChangeSelectedGroundTruthIds,
  customGroundTruthFiles,
  onAddCustomGroundTruthFiles,
  onRemoveCustomGroundTruthFile
}) => {
  const isIt = lang === 'it';
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [gtSearch, setGtSearch] = useState('');

  const groupedSources = useMemo(() => {
    const q = gtSearch.trim().toLowerCase();
    const filtered = availableGroundTruthSources.filter(
      (s) => !q || s.label.toLowerCase().includes(q) || s.relativePath.toLowerCase().includes(q)
    );
    const groups: Record<GroundTruthSourceGroup, GroundTruthSourceItem[]> = {
      thesis_ref: [],
      dataset: [],
      documentation: []
    };
    for (const s of filtered) {
      groups[s.group].push(s);
    }
    return groups;
  }, [availableGroundTruthSources, gtSearch]);

  const togglePreset = (id: AuditInstructionPresetId) => {
    if (selectedPresets.includes(id)) {
      onChangePresets(selectedPresets.filter((p) => p !== id));
    } else {
      onChangePresets([...selectedPresets, id]);
    }
  };

  const toggleGtId = (id: string) => {
    if (selectedGroundTruthIds.includes(id)) {
      onChangeSelectedGroundTruthIds(selectedGroundTruthIds.filter((x) => x !== id));
    } else {
      onChangeSelectedGroundTruthIds([...selectedGroundTruthIds, id]);
    }
  };

  const handleUploadCustomGt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const loaded: CustomGroundTruthFile[] = [];
    for (const file of Array.from(files).slice(0, 8)) {
      if (file.size > 1_500_000) continue;
      try {
        const text = await file.text();
        loaded.push({
          id: `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          content: text.slice(0, 25_000),
          sizeBytes: file.size
        });
      } catch {
        // skip unreadable file
      }
    }
    if (loaded.length > 0) {
      onAddCustomGroundTruthFiles(loaded);
      if (!includeGroundTruth) onToggleIncludeGroundTruth(true);
    }
    e.target.value = '';
  };

  const totalSelectedGt = includeGroundTruth
    ? selectedGroundTruthIds.length + customGroundTruthFiles.length
    : 0;

  const groupMeta: Array<{
    key: GroundTruthSourceGroup;
    title: string;
    icon: React.ReactNode;
  }> = [
    {
      key: 'thesis_ref',
      title: isIt ? 'Tesi di riferimento locale' : 'Local reference thesis',
      icon: <BookOpen className="w-3.5 h-3.5 text-emerald-400" />
    },
    {
      key: 'dataset',
      title: isIt ? 'Dataset sperimentali (docs/results)' : 'Experimental datasets (docs/results)',
      icon: <FileJson className="w-3.5 h-3.5 text-sky-400" />
    },
    {
      key: 'documentation',
      title: isIt ? 'Documentazione metodologica (docs)' : 'Methodological docs (docs)',
      icon: <FileText className="w-3.5 h-3.5 text-amber-400" />
    }
  ];

  return (
    <div className="border border-slate-800 rounded-xl bg-slate-950/60 overflow-hidden">
      {/* Collapsible Header Summary */}
      <button
        type="button"
        onClick={onToggleOpen}
        className="w-full flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-left hover:bg-slate-900/60 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 text-xs font-semibold text-white">
          {isOpen ? (
            <ChevronDown className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
          )}
          <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>
            {isIt
              ? 'Istruzioni personalizzate & Fonti Ground Truth'
              : 'Custom Audit Instructions & Ground Truth Sources'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
          <span className="text-slate-300">
            {selectedPresets.length}/{AUDIT_INSTRUCTION_PRESETS.length} {isIt ? 'criteri' : 'criteria'}
          </span>
          <span aria-hidden="true">·</span>
          <span className={customInstructions.trim() ? 'text-emerald-400' : 'text-slate-500'}>
            {customInstructions.trim()
              ? isIt
                ? 'istruzioni libere attive'
                : 'custom prompt active'
              : isIt
                ? 'nessuna nota libera'
                : 'no custom note'}
          </span>
          <span aria-hidden="true">·</span>
          <span className={totalSelectedGt > 0 ? 'text-emerald-400' : 'text-slate-500'}>
            Ground Truth: {totalSelectedGt} {isIt ? 'fonti' : 'sources'}
          </span>
        </div>
      </button>

      {isOpen && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 p-4 border-t border-slate-800 text-xs">
          {/* LEFT 7 COLS: Selectable Generic Criteria + Free-Text Custom Instructions */}
          <div className="lg:col-span-7 space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-200">
                  {isIt ? 'Criteri selezionabili per la verifica' : 'Selectable audit directives'}
                </span>
                <div className="flex items-center gap-3 text-[11px]">
                  <button
                    type="button"
                    onClick={() => onChangePresets(AUDIT_INSTRUCTION_PRESETS.map((p) => p.id))}
                    className="text-emerald-400 hover:underline cursor-pointer"
                  >
                    {isIt ? 'Tutti' : 'All'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangePresets(DEFAULT_AUDIT_PRESET_IDS)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    Default
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangePresets([])}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    {isIt ? 'Nessuno' : 'None'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {AUDIT_INSTRUCTION_PRESETS.map((preset) => {
                  const active = selectedPresets.includes(preset.id);
                  return (
                    <label
                      key={preset.id}
                      title={isIt ? preset.descIt : preset.descEn}
                      className={`flex items-start gap-2.5 p-2.5 rounded-lg border transition-colors cursor-pointer select-none ${
                        active
                          ? 'bg-emerald-500/10 border-emerald-500/35 text-slate-100'
                          : 'bg-slate-900/50 border-slate-800 text-slate-400 hover:border-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={active}
                        onChange={() => togglePreset(preset.id)}
                        className="mt-0.5 accent-emerald-500 rounded shrink-0"
                      />
                      <span className="space-y-0.5 leading-snug">
                        <span className="block font-semibold text-[11.5px] text-slate-100">
                          {isIt ? preset.labelIt : preset.labelEn}
                        </span>
                        <span className="block text-[10.5px] text-slate-400">
                          {isIt ? preset.descIt : preset.descEn}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Free-text custom instructions */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="audit-custom-instructions" className="font-semibold text-slate-200">
                  {isIt ? 'Istruzioni personalizzate libere (opzionale)' : 'Custom free-text instructions (optional)'}
                </label>
                {customInstructions.trim() && (
                  <button
                    type="button"
                    onClick={() => onChangeCustomInstructions('')}
                    className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
                  >
                    {isIt ? 'Svuota' : 'Clear'}
                  </button>
                )}
              </div>
              <textarea
                id="audit-custom-instructions"
                rows={3}
                value={customInstructions}
                onChange={(e) => onChangeCustomInstructions(e.target.value)}
                maxLength={4000}
                placeholder={
                  isIt
                    ? 'Es. Verifica con particolare rigore il Capitolo 4 sui confronti energetici, controlla che ogni tabella riporti n e intervallo di confidenza, ignora il frontespizio, usa un registro adatto a una tesi magistrale in Informatica...'
                    : 'e.g. Focus closely on Chapter 4 energy comparisons, ensure every table reports sample size and 95% CI, ignore the title page...'
                }
                className="w-full bg-slate-900 border border-slate-800 rounded-lg p-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 resize-y leading-relaxed"
              />
              <div className="flex justify-between text-[10.5px] text-slate-500">
                <span>
                  {isIt
                    ? 'Queste indicazioni hanno priorità alta durante la generazione di riscontri, formule e patch.'
                    : 'These instructions receive high priority when generating findings, formulas, and patches.'}
                </span>
                <span className="font-mono tabular-nums">{customInstructions.length}/4000</span>
              </div>
            </div>
          </div>

          {/* RIGHT 5 COLS: Ground Truth Source Selector */}
          <div className="lg:col-span-5 flex flex-col space-y-3 lg:border-l lg:border-slate-800 lg:pl-5">
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 font-semibold text-slate-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeGroundTruth}
                  onChange={(e) => onToggleIncludeGroundTruth(e.target.checked)}
                  className="accent-emerald-500 rounded"
                />
                <Database className="w-3.5 h-3.5 text-emerald-400" />
                <span>{isIt ? 'Fonti Ground Truth' : 'Ground Truth Sources'}</span>
              </label>

              {includeGroundTruth && (
                <div className="flex items-center gap-2.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      onChangeSelectedGroundTruthIds(
                        availableGroundTruthSources.filter((s) => s.defaultSelected).map((s) => s.id)
                      )
                    }
                    className="text-emerald-400 hover:underline cursor-pointer"
                  >
                    Default
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeSelectedGroundTruthIds(availableGroundTruthSources.map((s) => s.id))}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    {isIt ? 'Tutte' : 'All'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeSelectedGroundTruthIds([])}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    {isIt ? 'Nessuna' : 'None'}
                  </button>
                </div>
              )}
            </div>

            <div className={includeGroundTruth ? 'space-y-2.5 flex-1 flex flex-col' : 'opacity-45 pointer-events-none space-y-2.5'}>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={gtSearch}
                  onChange={(e) => setGtSearch(e.target.value)}
                  placeholder={isIt ? 'Filtra dataset o documenti...' : 'Filter datasets or docs...'}
                  className="flex-1 bg-slate-900 border border-slate-800 rounded-md px-2.5 py-1.5 text-[11px] text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".json,.csv,.md,.txt,.tex,.bib"
                  onChange={(e) => void handleUploadCustomGt(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title={
                    isIt
                      ? 'Carica file di riferimento dal tuo PC (.json, .csv, .md, .txt, .tex)'
                      : 'Add custom reference files from your PC (.json, .csv, .md, .txt, .tex)'
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-700 hover:border-emerald-500/60 bg-slate-900 text-[11px] font-semibold text-slate-200 hover:text-white cursor-pointer whitespace-nowrap"
                >
                  <Upload className="w-3 h-3 text-emerald-400" />
                  <span>{isIt ? '+ File PC' : '+ PC File'}</span>
                </button>
              </div>

              {/* Custom uploaded Ground Truth files from PC */}
              {customGroundTruthFiles.length > 0 && (
                <div className="space-y-1 p-2 rounded-lg bg-emerald-500/5 border border-emerald-500/25">
                  <div className="text-[10.5px] font-semibold text-emerald-300">
                    {isIt ? 'Fonti personalizzate dal tuo PC' : 'Custom files from your PC'}
                  </div>
                  {customGroundTruthFiles.map((cf) => (
                    <div
                      key={cf.id}
                      className="flex items-center justify-between gap-2 text-[11px] text-slate-200 font-mono"
                    >
                      <span className="truncate">{cf.name}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-slate-500 text-[10px] tabular-nums">
                          {formatShortSize(cf.sizeBytes)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onRemoveCustomGroundTruthFile(cf.id)}
                          className="text-slate-400 hover:text-rose-400 cursor-pointer"
                          aria-label={`Remove ${cf.name}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Grouped workspace Ground Truth checklist */}
              <div className="max-h-64 overflow-y-auto border border-slate-800 rounded-lg divide-y divide-slate-800/80 bg-slate-900/40">
                {availableGroundTruthSources.length === 0 ? (
                  <div className="p-3 text-[11px] text-slate-500">
                    {isIt
                      ? 'Nessuna fonte locale rilevata nel workspace. Puoi caricare file Ground Truth dal tuo PC.'
                      : 'No local workspace sources detected. You can upload Ground Truth files from your PC.'}
                  </div>
                ) : (
                  groupMeta.map(({ key, title, icon }) => {
                    const items = groupedSources[key];
                    if (items.length === 0) return null;
                    return (
                      <div key={key} className="p-2.5 space-y-1.5">
                        <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-slate-400 uppercase tracking-wider">
                          {icon}
                          <span>{title}</span>
                          <span className="font-mono text-slate-500">({items.length})</span>
                        </div>
                        <div className="space-y-1">
                          {items.map((item) => {
                            const checked = selectedGroundTruthIds.includes(item.id);
                            return (
                              <label
                                key={item.id}
                                className="flex items-center justify-between gap-2 px-1.5 py-1 rounded hover:bg-slate-800/60 cursor-pointer select-none"
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleGtId(item.id)}
                                    className="accent-emerald-500 rounded shrink-0"
                                  />
                                  <span
                                    className={`truncate text-[11px] font-mono ${
                                      checked ? 'text-slate-100' : 'text-slate-400'
                                    }`}
                                    title={item.relativePath}
                                  >
                                    {item.label}
                                  </span>
                                </span>
                                <span className="text-[10px] font-mono text-slate-500 shrink-0 tabular-nums">
                                  {formatShortSize(item.sizeBytes)}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
