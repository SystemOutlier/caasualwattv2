export type ThesisFileKind = 'tex' | 'bib' | 'style' | 'pdf' | 'image' | 'other';

export interface DriveThesisFile {
  id: string;
  name: string;
  relativePath: string;
  mimeType: string;
  sizeBytes: number | null;
  modifiedTime: string | null;
  webViewLink: string | null;
  kind: ThesisFileKind;
  isEditableText: boolean;
  localMatchPath: string | null;
}

export type ThesisProjectSource = 'drive' | 'local_pc';

export interface DriveFolderScanResult {
  source?: ThesisProjectSource;
  folderId: string;
  folderName: string;
  folderUrl: string;
  scannedAtUtc: string;
  totalFiles: number;
  texCount: number;
  pdfCount: number;
  bibCount: number;
  imageCount: number;
  suggestedMainTexPath: string | null;
  files: DriveThesisFile[];
  localReferenceFiles: string[];
  truncated: boolean;
}

export interface LoadedDriveProjectPayload {
  folderId: string;
  textFiles: Record<string, string>;
  imageAssets: Record<string, string>;
  warnings: string[];
}

export type GroundTruthSourceGroup = 'dataset' | 'thesis_ref' | 'documentation';

export interface GroundTruthSourceItem {
  id: string;
  label: string;
  relativePath: string;
  group: GroundTruthSourceGroup;
  sizeBytes: number;
  defaultSelected: boolean;
}

export interface CustomGroundTruthFile {
  id: string;
  name: string;
  content: string;
  sizeBytes: number;
}

export interface CompilerCapabilities {
  nativeCompilerAvailable: boolean;
  compilerName: 'pdflatex' | 'xelatex' | 'latexmk' | 'tectonic' | null;
  compilerVersion: string | null;
  localThesisFilesCount: number;
  localResultDatasetsCount: number;
  localReferenceFiles?: string[];
  groundTruthSources?: GroundTruthSourceItem[];
}

export interface StaticLatexDiagnostic {
  id: string;
  file: string;
  line: number | null;
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
}

export interface StaticAuditSummary {
  filesAnalyzed: number;
  totalLines: number;
  totalWordsApprox: number;
  labelsDefined: number;
  refsChecked: number;
  unresolvedRefs: string[];
  missingInputs: string[];
  unclosedEnvironments: string[];
  todoMarkersCount: number;
  equationsDetected?: number;
  bibKeysDefined?: number;
  citationsUsed?: number;
  unresolvedCitations?: string[];
  chaptersDetected?: string[];
  diagnostics: StaticLatexDiagnostic[];
}

export type ThesisAuditFocus =
  | 'full'
  | 'data_consistency'
  | 'outdated_and_missing'
  | 'latex_and_pdf'
  | 'scientific_formulas_and_refs';

export type AuditInstructionPresetId =
  | 'results_first_move_ops_appendix'
  | 'explain_all_formulas_why'
  | 'strict_citations_bibtex'
  | 'check_chapter_completeness'
  | 'verify_numbers_against_gt'
  | 'check_threats_reproducibility'
  | 'academic_italian_concise'
  | 'check_latex_tables_figures';

export type ThesisAuditCategory = 'error' | 'outdated' | 'missing' | 'latex_style' | 'process_bloat';

export type ThesisAuditSeverity = 'critical' | 'major' | 'minor';

export type LatexPatchAction = 'replace' | 'insert_after' | 'new_section';

export interface LatexPatchSpec {
  targetFile: string;
  action: LatexPatchAction;
  targetAnchor: string;
  originalSnippet: string;
  replacementLatex: string;
  integrationNote: string;
  appendixTargetFile?: string;
  appendixExtractLatex?: string;
}

export interface ThesisAuditFinding {
  id: string;
  category: ThesisAuditCategory;
  severity: ThesisAuditSeverity;
  title: string;
  file: string;
  sectionRef: string;
  lineHint: number | null;
  description: string;
  thesisQuote: string;
  referenceEvidence: string;
  academicImpact: string;
  patch: LatexPatchSpec | null;
}

export interface AcademicEvaluationCriterion {
  id: string;
  label: string;
  status: 'strong' | 'acceptable' | 'needs_revision' | 'critical_gap';
  summary: string;
  strengths: string[];
  weaknesses: string[];
}

export interface ChapterCompletenessItem {
  id: string;
  expectedSection: string;
  status: 'present' | 'partial' | 'outdated' | 'missing';
  foundInFile: string;
  assessment: string;
  suggestedLatexSkeleton: string;
}

export interface FormulaAuditItem {
  id: string;
  name: string;
  latexExpression: string;
  file: string;
  lineHint: number | null;
  symbolsDefined: boolean;
  whyExplained: boolean;
  scientificallyValidated: boolean;
  status: 'verified' | 'needs_explanation' | 'missing_formula' | 'inconsistent';
  critique: string;
  suggestedPatchLatex: string;
}

export interface ScientificValidationCheck {
  id: string;
  pillar: string;
  status: 'validated' | 'partial' | 'missing_rigor';
  evidence: string;
  gap: string;
}

export interface CitationAuditItem {
  id: string;
  claim: string;
  file: string;
  sectionRef: string;
  issueType: 'missing_citation' | 'broken_cite_key' | 'weak_documentation';
  citeKey: string;
  recommendation: string;
}

export interface BibtexPatchItem {
  id: string;
  citeKey: string;
  title: string;
  reason: string;
  bibtexEntry: string;
  suggestedInlineCiteContext: string;
}

export interface ThesisAuditReport {
  reportId: string;
  generatedAtUtc: string;
  folderId: string;
  folderName: string;
  focus: ThesisAuditFocus;
  modelUsed: string;
  includedPdfName: string | null;
  includedGroundTruth: boolean;
  executiveSummary: string;
  readinessStatus: 'ready' | 'minor_revisions' | 'major_revisions';
  readinessRationale: string;
  evaluationMatrix: AcademicEvaluationCriterion[];
  staticSummary: StaticAuditSummary;
  findings: ThesisAuditFinding[];
  missingTopicsChecklist: string[];
  groundTruthHighlightsUsed: string[];
  chapterCompleteness?: ChapterCompletenessItem[];
  formulaAudit?: FormulaAuditItem[];
  scientificValidation?: ScientificValidationCheck[];
  citationAudit?: CitationAuditItem[];
  bibtexPatches?: BibtexPatchItem[];
}

export type CompileEngineKind = 'native_pdflatex' | 'browser_typeset_a4';

export interface CompileDiagnostic {
  file: string;
  line: number | null;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface CompileResult {
  ok: boolean;
  engine: CompileEngineKind;
  compilerLabel: string;
  compiledAtUtc: string;
  durationMs: number;
  mainFile: string;
  pdfBase64: string | null;
  resolvedLatex: string;
  diagnostics: CompileDiagnostic[];
  rawLog: string;
  filesIncluded: string[];
}

export type VisualLatexBlockType =
  | 'chapter'
  | 'section'
  | 'subsection'
  | 'subsubsection'
  | 'abstract'
  | 'paragraph'
  | 'math_display'
  | 'list'
  | 'table'
  | 'raw_latex';

export interface VisualLatexTableData {
  caption: string;
  label: string;
  columnSpec: string;
  headers: string[];
  rows: string[][];
  environment: 'tabular' | 'tabularx';
  widthSpec?: string;
}

export interface VisualLatexBlock {
  id: string;
  type: VisualLatexBlockType;
  content: string;
  starred?: boolean;
  label?: string;
  listStyle?: 'itemize' | 'enumerate';
  listItems?: string[];
  mathEnv?: 'bracket' | 'equation' | 'align';
  tableData?: VisualLatexTableData;
  rawPrefix?: string;
  rawSuffix?: string;
}

export interface LatexOutlineItem {
  id: string;
  level: 0 | 1 | 2 | 3;
  command: 'chapter' | 'section' | 'subsection' | 'subsubsection';
  title: string;
  file: string;
  line: number;
}
