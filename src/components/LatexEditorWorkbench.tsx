import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  FileCode2,
  FolderOpen,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Search,
  Copy,
  Check,
  Download,
  Undo2,
  RotateCcw,
  FileText,
  Sparkles,
  BookOpen,
  Eye,
  Code2,
  Wand2,
  FolderArchive,
  LogOut,
  ExternalLink,
  ListChecks,
  ChevronRight,
  ChevronDown,
  FileCheck2,
  HardDrive,
  Cloud,
  Save,
  BookMarked,
  Maximize2,
  Minimize2
} from 'lucide-react';
import {
  clearDriveAccessToken,
  googleDriveSignIn,
  googleDriveSignOut,
  initDriveAuth
} from '../services/googleDriveAuth';
import { GoogleDriveExporter, type DriveExportArtifact } from './GoogleDriveExporter';
import { LatexVisualEditor } from './LatexVisualEditor';
import { LatexA4Preview } from './LatexA4Preview';
import {
  ChapterCompletenessPanel,
  FormulaAuditMatrixPanel,
  ValidationAndBibPanel
} from './ThesisScientificAuditPanels';
import {
  AUDIT_INSTRUCTION_PRESETS,
  DEFAULT_AUDIT_PRESET_IDS,
  ThesisAuditConfigPanel
} from './ThesisAuditConfigPanel';
import {
  applyLatexPatchToContent,
  buildAuditMarkdownReport,
  buildBibtexPatchesFile,
  buildConsolidatedLatexPatchesFile,
  buildOverleafProjectZipBlob,
  extractLatexOutline
} from '../utils/latexStudioEngine';
import {
  canUseNativeDirectoryPicker,
  fileToBase64,
  loadLocalPcFolderFromFileList,
  MAX_LOCAL_PDF_AUDIT_BYTES,
  pickLocalPcDirectoryWithFsa,
  readFromDirectoryHandle,
  saveModifiedFilesToLocalDirectory,
  type LocalDirectoryHandle,
  type LocalPcFolderLoadResult
} from '../utils/localPcFolderLoader';
import type {
  AuditInstructionPresetId,
  BibtexPatchItem,
  ChapterCompletenessItem,
  CompilerCapabilities,
  CompileDiagnostic,
  CompileResult,
  CustomGroundTruthFile,
  DriveFolderScanResult,
  FormulaAuditItem,
  LoadedDriveProjectPayload,
  ThesisAuditCategory,
  ThesisAuditFinding,
  ThesisAuditFocus,
  ThesisAuditReport,
  ThesisAuditSeverity,
  ThesisProjectSource
} from '../types/thesisAudit';

const DEFAULT_THESIS_DRIVE_URL =
  'https://drive.google.com/drive/folders/1vYs9w73fPXCMwrDPZ4BkGiBpBuit_qId?usp=sharing';

interface LatexEditorWorkbenchProps {
  lang: 'it' | 'en';
}

interface UndoSnapshot {
  changes: Array<{ file: string; previousContent: string | undefined }>;
  primaryFile: string;
  label: string;
  resolvedFindingIdsToUnset?: string[];
  appliedFormulaIdsToUnset?: string[];
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const LatexEditorWorkbench: React.FC<LatexEditorWorkbenchProps> = ({ lang }) => {
  const isIt = lang === 'it';

  // Source mode: Google Drive OR Local PC folder
  const [sourceMode, setSourceMode] = useState<ThesisProjectSource>('drive');
  const [localDirHandle, setLocalDirHandle] = useState<LocalDirectoryHandle | null>(null);
  const [localPdfFiles, setLocalPdfFiles] = useState<Record<string, File>>({});
  const [isLoadingLocalPc, setIsLoadingLocalPc] = useState(false);
  const [pendingDiskSaveConfirm, setPendingDiskSaveConfirm] = useState(false);
  const [isSavingToDisk, setIsSavingToDisk] = useState(false);

  // Auth State (Google Drive OAuth token strictly in memory)
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  // Host compiler capabilities
  const [capabilities, setCapabilities] = useState<CompilerCapabilities | null>(null);

  // Drive / Local folder & loaded project state
  const [folderInput, setFolderInput] = useState<string>(() => {
    return localStorage.getItem('casualwatt_thesis_drive_url') || DEFAULT_THESIS_DRIVE_URL;
  });
  const [scanResult, setScanResult] = useState<DriveFolderScanResult | null>(null);
  const [isScanningDrive, setIsScanningDrive] = useState(false);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);

  const [originalFiles, setOriginalFiles] = useState<Record<string, string>>({});
  const [workingFiles, setWorkingFiles] = useState<Record<string, string>>({});
  const [imageAssets, setImageAssets] = useState<Record<string, string>>({});
  const [selectedTexPaths, setSelectedTexPaths] = useState<string[]>([]);
  const [selectedPdfFileId, setSelectedPdfFileId] = useState<string>('');
  const [mainTexPath, setMainTexPath] = useState<string>('');
  const [activeFilePath, setActiveFilePath] = useState<string>('');

  // Studio view vs Audit view
  const [activeView, setActiveView] = useState<'studio' | 'audit'>('audit');
  const [editorMode, setEditorMode] = useState<'visual' | 'code'>('visual');
  const [sidebarSection, setSidebarSection] = useState<'files' | 'outline' | 'patches'>('files');
  const [undoStack, setUndoStack] = useState<UndoSnapshot[]>([]);
  const [highlightedLine, setHighlightedLine] = useState<number | null>(null);
  const [editorToast, setEditorToast] = useState<string | null>(null);

  // Compile & PDF Preview state
  const [compileResult, setCompileResult] = useState<CompileResult | null>(null);
  const [isCompiling, setIsCompiling] = useState(false);
  const [isFixingWarnings, setIsFixingWarnings] = useState(false);
  const [warningFixBanner, setWarningFixBanner] = useState<{
    text: string;
    tone: 'success' | 'warning' | 'info';
  } | null>(null);
  const [drivePdfBlobUrl, setDrivePdfBlobUrl] = useState<string | null>(null);
  const [isLoadingDrivePdf, setIsLoadingDrivePdf] = useState(false);

  // Audit state
  const [auditFocus, setAuditFocus] = useState<ThesisAuditFocus>('full');
  const [includeGroundTruth, setIncludeGroundTruth] = useState<boolean>(true);
  const [isAuditConfigOpen, setIsAuditConfigOpen] = useState<boolean>(true);
  const [selectedAuditPresets, setSelectedAuditPresets] = useState<AuditInstructionPresetId[]>(() => {
    try {
      const saved = localStorage.getItem('casualwatt_audit_presets_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const validIds = new Set(AUDIT_INSTRUCTION_PRESETS.map((p) => p.id));
          return parsed.filter((id): id is AuditInstructionPresetId => typeof id === 'string' && validIds.has(id as AuditInstructionPresetId));
        }
      }
    } catch {
      // ignore invalid storage
    }
    return DEFAULT_AUDIT_PRESET_IDS;
  });
  const [customAuditInstructions, setCustomAuditInstructions] = useState<string>(() => {
    try {
      return localStorage.getItem('casualwatt_audit_custom_instructions_v1') || '';
    } catch {
      return '';
    }
  });
  const [selectedGroundTruthIds, setSelectedGroundTruthIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('casualwatt_audit_gt_ids_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.filter((id): id is string => typeof id === 'string');
        }
      }
    } catch {
      // ignore invalid storage
    }
    return [];
  });
  const [customGroundTruthFiles, setCustomGroundTruthFiles] = useState<CustomGroundTruthFile[]>([]);
  const [isRunningAudit, setIsRunningAudit] = useState(false);
  const [auditStageLabel, setAuditStageLabel] = useState<string>('');
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditReport, setAuditReport] = useState<ThesisAuditReport | null>(null);
  const [auditSubTab, setAuditSubTab] = useState<'overview' | 'findings' | 'formulas' | 'validation_bib'>('overview');
  const [resolvedFindingIds, setResolvedFindingIds] = useState<Record<string, boolean>>({});
  const [appliedFormulaIds, setAppliedFormulaIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Findings filters
  const [categoryFilter, setCategoryFilter] = useState<'all' | ThesisAuditCategory>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | ThesisAuditSeverity>('all');
  const [fileFilter, setFileFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [expandedFindings, setExpandedFindings] = useState<Record<string, boolean>>({});
  const [showDriveExportDrawer, setShowDriveExportDrawer] = useState(false);
  const [expandedStudioPane, setExpandedStudioPane] = useState<'none' | 'editor' | 'preview'>('none');

  const codeTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const localFolderInputRef = useRef<HTMLInputElement | null>(null);
  const editorPopoutBlobUrlRef = useRef<string | null>(null);
  const hasAutoScannedRef = useRef(false);

  const attachDirInputRef = useCallback((el: HTMLInputElement | null) => {
    localFolderInputRef.current = el;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, []);

  const showToast = useCallback((msg: string) => {
    setEditorToast(msg);
    window.setTimeout(() => {
      setEditorToast((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  // Init Firebase Auth listener
  useEffect(() => {
    const unsub = initDriveAuth(
      (signedInUser, accessToken) => {
        setUser(signedInUser);
        setToken(accessToken);
        setNeedsAuth(false);
        setIsCheckingAuth(false);
      },
      () => {
        setUser(null);
        setToken(null);
        setNeedsAuth(true);
        setIsCheckingAuth(false);
      }
    );
    return unsub;
  }, []);

  // Fetch compiler capabilities & Ground Truth catalog once
  useEffect(() => {
    fetch('/api/thesis-audit/capabilities')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: CompilerCapabilities | null) => {
        if (!data) return;
        setCapabilities(data);
        const catalog = data.groundTruthSources || [];
        if (catalog.length > 0) {
          const validIds = new Set(catalog.map((s) => s.id));
          let hasSaved = false;
          try {
            hasSaved = localStorage.getItem('casualwatt_audit_gt_ids_v1') !== null;
          } catch {
            hasSaved = false;
          }
          setSelectedGroundTruthIds((prev) => {
            if (!hasSaved) {
              return catalog.filter((s) => s.defaultSelected).map((s) => s.id);
            }
            return prev.filter((id) => validIds.has(id));
          });
        }
      })
      .catch(() => undefined);
  }, []);

  // Persist user audit instruction presets & custom instructions
  useEffect(() => {
    try {
      localStorage.setItem('casualwatt_audit_presets_v1', JSON.stringify(selectedAuditPresets));
    } catch {
      // ignore storage quota
    }
  }, [selectedAuditPresets]);

  useEffect(() => {
    try {
      localStorage.setItem('casualwatt_audit_custom_instructions_v1', customAuditInstructions);
    } catch {
      // ignore storage quota
    }
  }, [customAuditInstructions]);

  const handleChangeSelectedGroundTruthIds = useCallback((next: string[]) => {
    setSelectedGroundTruthIds(next);
    try {
      localStorage.setItem('casualwatt_audit_gt_ids_v1', JSON.stringify(next));
    } catch {
      // ignore storage quota
    }
  }, []);

  const handleAddCustomGroundTruthFiles = useCallback(
    (incoming: CustomGroundTruthFile[]) => {
      setCustomGroundTruthFiles((prev) => {
        const merged = [...prev, ...incoming].slice(0, 8);
        return merged;
      });
      setIncludeGroundTruth(true);
      showToast(
        isIt
          ? `Aggiunte ${incoming.length} fonti Ground Truth dal PC.`
          : `Added ${incoming.length} custom Ground Truth file(s) from PC.`
      );
    },
    [isIt, showToast]
  );

  const handleRemoveCustomGroundTruthFile = useCallback((id: string) => {
    setCustomGroundTruthFiles((prev) => prev.filter((f) => f.id !== id));
  }, []);

  // Cleanup Drive PDF & popout object URLs on unmount or change
  useEffect(() => {
    return () => {
      if (drivePdfBlobUrl) URL.revokeObjectURL(drivePdfBlobUrl);
    };
  }, [drivePdfBlobUrl]);

  useEffect(() => {
    return () => {
      if (editorPopoutBlobUrlRef.current) {
        URL.revokeObjectURL(editorPopoutBlobUrlRef.current);
        editorPopoutBlobUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (expandedStudioPane === 'none') return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpandedStudioPane('none');
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [expandedStudioPane]);

  const handleTokenExpired = useCallback(() => {
    clearDriveAccessToken();
    setToken(null);
    setNeedsAuth(true);
    setAuthNotice(
      isIt
        ? 'La sessione Google Drive è scaduta. Accedi nuovamente per continuare.'
        : 'Your Google Drive session expired. Please sign in again to continue.'
    );
  }, [isIt]);

  const handleSignIn = async () => {
    setIsLoggingIn(true);
    setAuthNotice(null);
    try {
      const res = await googleDriveSignIn();
      setUser(res.user);
      setToken(res.accessToken);
      setNeedsAuth(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setAuthNotice(
        msg ||
          (isIt
            ? 'Accesso Google annullato o bloccato. Consenti i popup e riprova.'
            : 'Google sign-in was cancelled or blocked. Allow pop-ups and try again.')
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = async () => {
    await googleDriveSignOut();
    setUser(null);
    setToken(null);
    setNeedsAuth(true);
    if (sourceMode === 'drive') {
      setScanResult(null);
      setOriginalFiles({});
      setWorkingFiles({});
      setImageAssets({});
      setCompileResult(null);
    }
    hasAutoScannedRef.current = false;
  };

  const handleCompileProject = useCallback(
    async (
      overrideMain?: string,
      overrideFiles?: Record<string, string>,
      overrideAssets?: Record<string, string>
    ): Promise<CompileResult | null> => {
      const targetMain = overrideMain || mainTexPath || activeFilePath;
      const filesMap = overrideFiles || workingFiles;
      const assetsMap = overrideAssets || imageAssets;
      if (!targetMain || !filesMap[targetMain]) return null;

      setIsCompiling(true);
      try {
        const res = await fetch('/api/thesis-audit/compile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mainFile: targetMain,
            files: filesMap,
            assets: assetsMap
          })
        });
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || `Compilazione fallita (HTTP ${res.status})`);
        }
        const data = (await res.json()) as CompileResult;
        setCompileResult(data);
        return data;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(msg);
        return null;
      } finally {
        setIsCompiling(false);
      }
    },
    [activeFilePath, imageAssets, mainTexPath, showToast, workingFiles]
  );

  const handleScanAndLoadDriveFolder = useCallback(
    async (explicitToken?: string) => {
      const activeToken = explicitToken || token;
      if (!activeToken) {
        handleTokenExpired();
        return;
      }
      localStorage.setItem('casualwatt_thesis_drive_url', folderInput.trim());
      setIsScanningDrive(true);
      setDriveError(null);
      setAuditError(null);

      try {
        const scanRes = await fetch('/api/thesis-audit/drive/scan', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${activeToken}`
          },
          body: JSON.stringify({ folderInput: folderInput.trim() })
        });

        if (scanRes.status === 401) {
          handleTokenExpired();
          return;
        }
        if (!scanRes.ok) {
          const errJson = await scanRes.json().catch(() => ({}));
          throw new Error(errJson.error || `Impossibile leggere la cartella Drive (HTTP ${scanRes.status})`);
        }

        const scanData: DriveFolderScanResult = {
          ...((await scanRes.json()) as DriveFolderScanResult),
          source: 'drive'
        };
        setSourceMode('drive');
        setLocalDirHandle(null);
        setLocalPdfFiles({});
        setPendingDiskSaveConfirm(false);
        setScanResult(scanData);

        const texPaths = scanData.files.filter((f) => f.kind === 'tex' || f.kind === 'bib').map((f) => f.relativePath);
        setSelectedTexPaths(texPaths);

        const pdfs = scanData.files.filter((f) => f.kind === 'pdf');
        const mainPdf =
          pdfs.find((p) => /main|tesi|thesis/i.test(p.name)) || pdfs[0] || null;
        setSelectedPdfFileId(mainPdf ? mainPdf.id : '');
        setDrivePdfBlobUrl(null);

        // Restore saved audit & resolved checklist for this Drive folder if present
        try {
          const savedReportRaw = localStorage.getItem(`casualwatt_thesis_audit_${scanData.folderId}`);
          if (savedReportRaw) {
            setAuditReport(JSON.parse(savedReportRaw) as ThesisAuditReport);
          } else {
            setAuditReport(null);
          }
          const savedResolvedRaw = localStorage.getItem(`casualwatt_thesis_resolved_${scanData.folderId}`);
          setResolvedFindingIds(savedResolvedRaw ? (JSON.parse(savedResolvedRaw) as Record<string, boolean>) : {});
        } catch {
          setAuditReport(null);
          setResolvedFindingIds({});
        }

        // Load all editable text files + small figure images from Drive
        const filesToLoad = scanData.files.filter(
          (f) => f.kind === 'tex' || f.kind === 'bib' || f.kind === 'style' || f.kind === 'image'
        );

        if (filesToLoad.length === 0) {
          setOriginalFiles({});
          setWorkingFiles({});
          setImageAssets({});
          setMainTexPath('');
          setActiveFilePath('');
          return;
        }

        setIsLoadingFiles(true);
        const loadRes = await fetch('/api/thesis-audit/drive/load-project', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${activeToken}`
          },
          body: JSON.stringify({
            folderId: scanData.folderId,
            files: filesToLoad.map((f) => ({
              id: f.id,
              relativePath: f.relativePath,
              mimeType: f.mimeType,
              kind: f.kind
            }))
          })
        });

        if (loadRes.status === 401) {
          handleTokenExpired();
          return;
        }
        if (!loadRes.ok) {
          const errJson = await loadRes.json().catch(() => ({}));
          throw new Error(errJson.error || `Errore caricamento file da Drive (HTTP ${loadRes.status})`);
        }

        const loaded = (await loadRes.json()) as LoadedDriveProjectPayload;
        setOriginalFiles(loaded.textFiles);
        setImageAssets(loaded.imageAssets);

        // Merge any saved local edits for this folder
        let mergedWorking = { ...loaded.textFiles };
        try {
          const savedDraftRaw = localStorage.getItem(`casualwatt_thesis_draft_${scanData.folderId}`);
          if (savedDraftRaw) {
            const draftMap = JSON.parse(savedDraftRaw) as Record<string, string>;
            for (const [k, v] of Object.entries(draftMap)) {
              if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(mergedWorking, k)) {
                mergedWorking[k] = v;
              }
            }
          }
        } catch {
          // ignore corrupted draft
        }

        setWorkingFiles(mergedWorking);
        setUndoStack([]);

        const loadedKeys = Object.keys(mergedWorking);
        const mainCandidate =
          (scanData.suggestedMainTexPath && mergedWorking[scanData.suggestedMainTexPath]
            ? scanData.suggestedMainTexPath
            : loadedKeys.find((k) => /\\documentclass\b/.test(mergedWorking[k] || ''))) ||
          loadedKeys.find((k) => k.endsWith('.tex')) ||
          loadedKeys[0] ||
          '';

        setMainTexPath(mainCandidate);
        setActiveFilePath(mainCandidate);

        if (mainCandidate) {
          void handleCompileProject(mainCandidate, mergedWorking, loaded.imageAssets);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setDriveError(msg);
      } finally {
        setIsScanningDrive(false);
        setIsLoadingFiles(false);
      }
    },
    [folderInput, handleCompileProject, handleTokenExpired, token]
  );

  // Load & activate a local PC thesis folder (via File System Access API or webkitdirectory input)
  const applyLoadedLocalPcProject = useCallback(
    (loaded: LocalPcFolderLoadResult) => {
      const scanData = loaded.scanResult;
      setSourceMode('local_pc');
      setScanResult(scanData);
      setLocalDirHandle(loaded.directoryHandle);
      setLocalPdfFiles(loaded.pdfFilesById);
      setPendingDiskSaveConfirm(false);
      setDriveError(null);
      setAuditError(null);

      const texPaths = scanData.files.filter((f) => f.kind === 'tex' || f.kind === 'bib').map((f) => f.relativePath);
      setSelectedTexPaths(texPaths);

      const pdfs = scanData.files.filter((f) => f.kind === 'pdf');
      const mainPdf = pdfs.find((p) => /main|tesi|thesis/i.test(p.name)) || pdfs[0] || null;
      setSelectedPdfFileId(mainPdf ? mainPdf.id : '');

      // Instant local PDF preview object URL without network upload
      setDrivePdfBlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        if (mainPdf && loaded.pdfFilesById[mainPdf.id]) {
          return URL.createObjectURL(loaded.pdfFilesById[mainPdf.id]);
        }
        return null;
      });

      // Restore saved audit & resolved checklist for this local folder
      try {
        const savedReportRaw = localStorage.getItem(`casualwatt_thesis_audit_${scanData.folderId}`);
        setAuditReport(savedReportRaw ? (JSON.parse(savedReportRaw) as ThesisAuditReport) : null);
        const savedResolvedRaw = localStorage.getItem(`casualwatt_thesis_resolved_${scanData.folderId}`);
        setResolvedFindingIds(savedResolvedRaw ? (JSON.parse(savedResolvedRaw) as Record<string, boolean>) : {});
      } catch {
        setAuditReport(null);
        setResolvedFindingIds({});
      }

      setOriginalFiles(loaded.textFiles);
      setImageAssets(loaded.imageAssets);

      let mergedWorking = { ...loaded.textFiles };
      try {
        const savedDraftRaw = localStorage.getItem(`casualwatt_thesis_draft_${scanData.folderId}`);
        if (savedDraftRaw) {
          const draftMap = JSON.parse(savedDraftRaw) as Record<string, string>;
          for (const [k, v] of Object.entries(draftMap)) {
            if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(mergedWorking, k)) {
              mergedWorking[k] = v;
            }
          }
        }
      } catch {
        // ignore corrupted draft
      }

      setWorkingFiles(mergedWorking);
      setUndoStack([]);

      const loadedKeys = Object.keys(mergedWorking);
      const mainCandidate =
        (scanData.suggestedMainTexPath && mergedWorking[scanData.suggestedMainTexPath]
          ? scanData.suggestedMainTexPath
          : loadedKeys.find((k) => /\\documentclass\b/.test(mergedWorking[k] || ''))) ||
        loadedKeys.find((k) => k.endsWith('.tex')) ||
        loadedKeys[0] ||
        '';

      setMainTexPath(mainCandidate);
      setActiveFilePath(mainCandidate);

      if (mainCandidate) {
        void handleCompileProject(mainCandidate, mergedWorking, loaded.imageAssets);
      }

      showToast(
        isIt
          ? `Cartella PC "${scanData.folderName}" collegata (${scanData.texCount} .tex, ${scanData.pdfCount} .pdf).`
          : `Local PC folder "${scanData.folderName}" loaded (${scanData.texCount} .tex, ${scanData.pdfCount} .pdf).`
      );
    },
    [handleCompileProject, isIt, showToast]
  );

  const handleSelectLocalPcFolder = useCallback(async () => {
    const localRefs = capabilities?.localReferenceFiles || [];
    if (canUseNativeDirectoryPicker()) {
      setIsLoadingLocalPc(true);
      setDriveError(null);
      try {
        const loaded = await pickLocalPcDirectoryWithFsa(localRefs);
        applyLoadedLocalPcProject(loaded);
        return;
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        // Fallback to universal webkitdirectory picker on iframe/SecurityError
        if (err instanceof DOMException && err.name === 'SecurityError') {
          localFolderInputRef.current?.click();
          return;
        }
        setDriveError(err instanceof Error ? err.message : String(err));
        return;
      } finally {
        setIsLoadingLocalPc(false);
      }
    }
    // Universal iframe-safe OS folder picker
    localFolderInputRef.current?.click();
  }, [applyLoadedLocalPcProject, capabilities?.localReferenceFiles]);

  const handleLocalFolderInputChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;
      setIsLoadingLocalPc(true);
      setDriveError(null);
      try {
        const loaded = await loadLocalPcFolderFromFileList(files, capabilities?.localReferenceFiles || []);
        applyLoadedLocalPcProject(loaded);
      } catch (err: unknown) {
        setDriveError(err instanceof Error ? err.message : 'Impossibile leggere la cartella locale.');
      } finally {
        setIsLoadingLocalPc(false);
        e.target.value = '';
      }
    },
    [applyLoadedLocalPcProject, capabilities?.localReferenceFiles]
  );

  const handleReloadLocalPcFolder = useCallback(async () => {
    if (!localDirHandle) {
      void handleSelectLocalPcFolder();
      return;
    }
    setIsLoadingLocalPc(true);
    setDriveError(null);
    try {
      const loaded = await readFromDirectoryHandle(localDirHandle, capabilities?.localReferenceFiles || []);
      applyLoadedLocalPcProject(loaded);
    } catch (err: unknown) {
      setDriveError(err instanceof Error ? err.message : 'Ricaricamento cartella locale non riuscito.');
    } finally {
      setIsLoadingLocalPc(false);
    }
  }, [applyLoadedLocalPcProject, capabilities?.localReferenceFiles, handleSelectLocalPcFolder, localDirHandle]);

  const handleConfirmSaveToLocalPc = async () => {
    if (!localDirHandle) return;
    const filesToWrite: Record<string, string> = {};
    for (const [k, v] of Object.entries(workingFiles)) {
      if (originalFiles[k] !== undefined && originalFiles[k] !== v) {
        filesToWrite[k] = v;
      }
    }
    if (Object.keys(filesToWrite).length === 0) {
      setPendingDiskSaveConfirm(false);
      return;
    }

    setIsSavingToDisk(true);
    setPendingDiskSaveConfirm(false);
    setDriveError(null);
    try {
      const res = await saveModifiedFilesToLocalDirectory(localDirHandle, filesToWrite);
      setOriginalFiles((prev) => ({ ...prev, ...filesToWrite }));
      showToast(
        isIt
          ? `Salvati ${res.savedCount} file modificati direttamente nella cartella PC.`
          : `Saved ${res.savedCount} edited file(s) directly to your local PC folder.`
      );
    } catch (err: unknown) {
      setDriveError(err instanceof Error ? err.message : 'Salvataggio su cartella locale non riuscito.');
    } finally {
      setIsSavingToDisk(false);
    }
  };

  // Auto-scan the pre-filled thesis Drive folder once authenticated (only when in Drive mode)
  useEffect(() => {
    if (sourceMode === 'drive' && !needsAuth && token && !hasAutoScannedRef.current) {
      hasAutoScannedRef.current = true;
      void handleScanAndLoadDriveFolder(token);
    }
  }, [sourceMode, needsAuth, token, handleScanAndLoadDriveFolder]);

  // Persist working drafts per folder when modified
  useEffect(() => {
    if (!scanResult?.folderId) return;
    const modifiedOnly: Record<string, string> = {};
    for (const [k, v] of Object.entries(workingFiles)) {
      if (originalFiles[k] !== undefined && originalFiles[k] !== v) {
        modifiedOnly[k] = v;
      }
    }
    try {
      if (Object.keys(modifiedOnly).length > 0) {
        localStorage.setItem(`casualwatt_thesis_draft_${scanResult.folderId}`, JSON.stringify(modifiedOnly));
      } else {
        localStorage.removeItem(`casualwatt_thesis_draft_${scanResult.folderId}`);
      }
    } catch {
      // ignore quota limits
    }
  }, [originalFiles, scanResult?.folderId, workingFiles]);

  // Keyboard shortcut Ctrl+S / Cmd+S to recompile inside Studio view
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && activeView === 'studio') {
        e.preventDefault();
        void handleCompileProject();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeView, handleCompileProject]);

  const handleLoadDrivePdf = async () => {
    if (!selectedPdfFileId) return;

    // Local PC PDF: build instant object URL directly from the selected File
    if (sourceMode === 'local_pc') {
      const localFile = localPdfFiles[selectedPdfFileId];
      if (!localFile) return;
      if (drivePdfBlobUrl) URL.revokeObjectURL(drivePdfBlobUrl);
      setDrivePdfBlobUrl(URL.createObjectURL(localFile));
      return;
    }

    if (!token) return;
    setIsLoadingDrivePdf(true);
    try {
      const res = await fetch(`/api/thesis-audit/drive/file/${encodeURIComponent(selectedPdfFileId)}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.status === 401) {
        handleTokenExpired();
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (drivePdfBlobUrl) URL.revokeObjectURL(drivePdfBlobUrl);
      setDrivePdfBlobUrl(URL.createObjectURL(blob));
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Errore nel caricamento del PDF da Drive.');
    } finally {
      setIsLoadingDrivePdf(false);
    }
  };

  const handleFixAllLatexWarnings = async () => {
    if (isFixingWarnings || Object.keys(workingFiles).length === 0) return;
    const beforeDiagsCount = compileResult?.diagnostics.length ?? 0;
    setIsFixingWarnings(true);
    setWarningFixBanner(null);
    try {
      const res = await fetch('/api/thesis-audit/fix-warnings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mainFile: mainTexPath || activeFilePath,
          files: workingFiles,
          diagnostics: compileResult?.diagnostics || [],
          rawLog: compileResult?.rawLog || '',
          lang
        })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        ok: boolean;
        updatedFiles: Record<string, string>;
        changedFiles: string[];
        appliedFixes: Array<{ file: string; reason: string }>;
        phase2Note?: string | null;
        summary: string;
      };

      if (!data.changedFiles || data.changedFiles.length === 0) {
        const msg =
          data.summary ||
          (isIt
            ? 'Nessuna modifica automatica applicata sui file caricati.'
            : 'No automatic changes applied to loaded files.');
        setWarningFixBanner({ text: msg, tone: data.phase2Note ? 'warning' : 'info' });
        showToast(msg);
        return;
      }

      const undoChanges = data.changedFiles.map((file) => ({
        file,
        previousContent: workingFiles[file]
      }));
      const primaryChanged = data.changedFiles[0] || mainTexPath;

      setUndoStack((prev) => [
        {
          changes: undoChanges,
          primaryFile: primaryChanged,
          label: isIt ? 'Sistema Warning LaTeX' : 'Fix LaTeX Warnings'
        },
        ...prev.slice(0, 24)
      ]);

      const nextFiles = { ...workingFiles, ...data.updatedFiles };
      setWorkingFiles(nextFiles);

      const newFiles = data.changedFiles.filter((f) => workingFiles[f] === undefined);
      if (newFiles.length > 0) {
        setSelectedTexPaths((prev) => {
          const merged = [...prev];
          for (const f of newFiles) {
            if (!merged.includes(f)) merged.push(f);
          }
          return merged;
        });
      }

      if (primaryChanged) setActiveFilePath(primaryChanged);
      const recompiled = await handleCompileProject(mainTexPath || primaryChanged, nextFiles, imageAssets);
      const afterDiagsCount = recompiled?.diagnostics.length ?? 0;

      const deltaMsg = isIt
        ? `${data.summary} Avvisi: ${beforeDiagsCount} → ${afterDiagsCount}.${data.phase2Note ? ` ${data.phase2Note}` : ''}`
        : `${data.summary} Diagnostics: ${beforeDiagsCount} → ${afterDiagsCount}.${data.phase2Note ? ` ${data.phase2Note}` : ''}`;

      setWarningFixBanner({
        text: deltaMsg,
        tone: afterDiagsCount === 0 || afterDiagsCount < beforeDiagsCount ? 'success' : 'warning'
      });
      showToast(deltaMsg);
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : isIt
            ? 'Errore durante la correzione automatica dei warning LaTeX.'
            : 'Failed to auto-fix LaTeX warnings.';
      setWarningFixBanner({ text: msg, tone: 'warning' });
      showToast(msg);
    } finally {
      setIsFixingWarnings(false);
    }
  };

  const handleRunAudit = async () => {
    if (!scanResult) return;
    if (sourceMode === 'drive' && !token) {
      handleTokenExpired();
      return;
    }

    const texPayload = selectedTexPaths
      .filter((p) => typeof workingFiles[p] === 'string')
      .map((relativePath) => ({ relativePath, content: workingFiles[relativePath] }));

    if (texPayload.length === 0 && !selectedPdfFileId) {
      setAuditError(
        isIt
          ? 'Seleziona almeno un file .tex o un PDF dalla cartella prima di avviare la verifica.'
          : 'Select at least one .tex or .pdf file before running the audit.'
      );
      return;
    }

    setIsRunningAudit(true);
    setAuditError(null);
    let baseStageText = isIt
      ? '1/3 · Controlli statici LaTeX, BibTeX e ground truth locale...'
      : '1/3 · Running static LaTeX/BibTeX checks & loading local ground truth...';
    setAuditStageLabel(baseStageText);

    try {
      const selectedPdfMeta = scanResult.files.find((f) => f.id === selectedPdfFileId) || null;
      let inlinePdfBase64: string | null = null;

      if (sourceMode === 'local_pc' && selectedPdfMeta) {
        const localFile = localPdfFiles[selectedPdfMeta.id];
        if (localFile) {
          if (localFile.size <= MAX_LOCAL_PDF_AUDIT_BYTES) {
            inlinePdfBase64 = await fileToBase64(localFile);
          } else {
            showToast(
              isIt
                ? `Il PDF "${localFile.name}" supera 15 MB: la verifica procederà sui sorgenti .tex.`
                : `PDF "${localFile.name}" exceeds 15 MB: auditing .tex sources only.`
            );
          }
        }
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/x-ndjson, application/json'
      };
      if (token && sourceMode === 'drive') {
        headers.Authorization = `Bearer ${token}`;
      }

      const res = await fetch('/api/thesis-audit/analyze', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          folderId: scanResult.folderId,
          folderName: scanResult.folderName,
          focus: auditFocus,
          includeGroundTruth,
          instructionPresets: selectedAuditPresets,
          customInstructions: customAuditInstructions.trim(),
          selectedGroundTruthIds,
          customGroundTruthFiles: customGroundTruthFiles.map(({ name, content }) => ({ name, content })),
          lang,
          streamProgress: true,
          texFiles: texPayload,
          allDrivePaths: scanResult.files.map((f) => f.relativePath),
          pdfFileId: sourceMode === 'drive' ? selectedPdfMeta?.id || null : null,
          inlinePdfBase64,
          pdfFileName: selectedPdfMeta?.name || null
        })
      });

      if (res.status === 401 && sourceMode === 'drive') {
        handleTokenExpired();
        return;
      }
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        if (res.status === 502 || res.status === 504) {
          throw new Error(
            isIt
              ? 'Timeout del gateway (HTTP 502/504) durante la verifica: riprova tra qualche secondo oppure esegui la verifica sui soli file .tex senza il PDF allegato.'
              : 'Gateway timeout (HTTP 502/504) during audit: please retry shortly or run on .tex sources without attaching the PDF.'
          );
        }
        if (res.status === 503) {
          throw new Error(
            errJson.error ||
              (isIt
                ? 'I server Gemini stanno registrando un picco temporaneo di traffico (503). Riprova tra 20-30 secondi.'
                : 'Gemini servers are experiencing high demand (503). Please retry in 20-30 seconds.')
          );
        }
        throw new Error(errJson.error || `Verifica tesi fallita (HTTP ${res.status})`);
      }

      let report: ThesisAuditReport | null = null;
      const contentType = res.headers.get('content-type') || '';

      if (contentType.includes('application/x-ndjson') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        const processLine = (line: string) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          let evt: {
            type?: string;
            message?: string;
            elapsedSec?: number;
            charsReceived?: number;
            report?: ThesisAuditReport;
            error?: string;
            status?: number;
          };
          try {
            evt = JSON.parse(trimmed);
          } catch {
            return;
          }
          if (evt.type === 'status' && evt.message) {
            baseStageText = evt.message;
            setAuditStageLabel(baseStageText);
          } else if (evt.type === 'heartbeat') {
            const sec = typeof evt.elapsedSec === 'number' ? evt.elapsedSec : 0;
            const kb =
              typeof evt.charsReceived === 'number' && evt.charsReceived > 0
                ? ` · ${(evt.charsReceived / 1024).toFixed(1)} KB`
                : '';
            setAuditStageLabel(`${baseStageText} (${sec}s${kb})`);
          } else if (evt.type === 'result' && evt.report) {
            report = evt.report;
          } else if (evt.type === 'error') {
            if (evt.status === 401 && sourceMode === 'drive') {
              handleTokenExpired();
            }
            throw new Error(evt.error || 'Errore durante la verifica della tesi.');
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n');
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            processLine(part);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          processLine(buffer);
        }
      } else {
        report = (await res.json()) as ThesisAuditReport;
      }

      if (!report) {
        throw new Error(
          isIt
            ? 'La connessione si è interrotta prima del completamento del report. Clicca "Riprova Verifica".'
            : 'Connection ended before the audit report completed. Click "Retry Audit".'
        );
      }

      setAuditReport(report);
      setAuditSubTab('overview');
      setAppliedFormulaIds({});
      setActiveView('audit');
      try {
        localStorage.setItem(`casualwatt_thesis_audit_${scanResult.folderId}`, JSON.stringify(report));
      } catch {
        // ignore storage quota
      }
      showToast(
        isIt
          ? `Verifica completata (${report.modelUsed}): ${report.findings.length} riscontri, ${report.formulaAudit?.length ?? 0} formule e ${report.bibtexPatches?.length ?? 0} patch .bib.`
          : `Audit complete (${report.modelUsed}): ${report.findings.length} findings, ${report.formulaAudit?.length ?? 0} formulas, ${report.bibtexPatches?.length ?? 0} .bib patches.`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setAuditError(msg);
    } finally {
      setIsRunningAudit(false);
      setAuditStageLabel('');
    }
  };

  const toggleResolved = (findingId: string) => {
    setResolvedFindingIds((prev) => {
      const next = { ...prev, [findingId]: !prev[findingId] };
      if (scanResult?.folderId) {
        try {
          localStorage.setItem(`casualwatt_thesis_resolved_${scanResult.folderId}`, JSON.stringify(next));
        } catch {
          // ignore
        }
      }
      return next;
    });
  };

  const resolveTargetFileKey = useCallback(
    (requestedPath: string): string | null => {
      const keys = Object.keys(workingFiles);
      if (keys.length === 0) return null;
      const clean = requestedPath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
      const exact = keys.find((k) => k.toLowerCase() === clean);
      if (exact) return exact;
      const base = clean.split('/').pop() || '';
      const byBase = keys.find((k) => k.toLowerCase().endsWith(`/${base}`) || k.toLowerCase() === base);
      if (byBase) return byBase;
      return mainTexPath || keys[0];
    },
    [mainTexPath, workingFiles]
  );

  const handleApplyPatchToEditor = (finding: ThesisAuditFinding) => {
    if (!finding.patch) return;
    const targetKey = resolveTargetFileKey(finding.patch.targetFile || finding.file);
    if (!targetKey || typeof workingFiles[targetKey] !== 'string') {
      showToast(
        isIt
          ? `File "${finding.patch.targetFile}" non presente nei sorgenti caricati.`
          : `Target file "${finding.patch.targetFile}" not loaded.`
      );
      return;
    }

    const currentContent = workingFiles[targetKey];
    const applied = applyLatexPatchToContent(currentContent, finding.patch);
    if (!applied.ok) {
      showToast(applied.message);
      return;
    }

    const undoChanges: Array<{ file: string; previousContent: string | undefined }> = [
      { file: targetKey, previousContent: currentContent }
    ];
    const nextFiles: Record<string, string> = { ...workingFiles, [targetKey]: applied.updatedContent };
    let appendixNote = '';

    // Two-part patch (process_bloat): also move technical operational details into Appendix file
    const appendixExtract = finding.patch.appendixExtractLatex?.trim();
    if (appendixExtract) {
      const requestedAppendix = (finding.patch.appendixTargetFile || '').trim();
      const existingAppendixKey = Object.keys(nextFiles).find(
        (k) =>
          (requestedAppendix && k.toLowerCase() === requestedAppendix.toLowerCase()) ||
          /appendic/i.test(k)
      );
      const appendixKey =
        existingAppendixKey || requestedAppendix || 'capitoli/appendice_dettagli_operativi.tex';

      if (appendixKey !== targetKey) {
        const prevAppendix = nextFiles[appendixKey];
        undoChanges.push({ file: appendixKey, previousContent: prevAppendix });

        if (prevAppendix === undefined) {
          nextFiles[appendixKey] =
            `% Appendice tecnica generata automaticamente dall'Audit CasualWatt\n` +
            `\\chapter{Dettagli Operativi e Implementativi}\n\\label{app:dettagli_operativi}\n\n` +
            appendixExtract +
            '\n';
          setSelectedTexPaths((prev) => (prev.includes(appendixKey) ? prev : [...prev, appendixKey]));
        } else {
          const endDocIdx = prevAppendix.lastIndexOf('\\end{document}');
          nextFiles[appendixKey] =
            endDocIdx !== -1
              ? prevAppendix.slice(0, endDocIdx).trimEnd() +
                '\n\n' +
                appendixExtract +
                '\n\n' +
                prevAppendix.slice(endDocIdx)
              : prevAppendix.trimEnd() + '\n\n' + appendixExtract + '\n';
        }
        appendixNote = isIt ? ` + dettagli spostati in ${appendixKey}` : ` + details moved to ${appendixKey}`;
      }
    }

    setUndoStack((prev) => [
      { changes: undoChanges, primaryFile: targetKey, label: finding.title },
      ...prev.slice(0, 24)
    ]);

    setWorkingFiles(nextFiles);
    setActiveFilePath(targetKey);
    setHighlightedLine(applied.lineNumber);
    setActiveView('studio');
    setEditorMode('code');

    setResolvedFindingIds((prev) => {
      const next = { ...prev, [finding.id]: true };
      if (scanResult?.folderId) {
        try {
          localStorage.setItem(`casualwatt_thesis_resolved_${scanResult.folderId}`, JSON.stringify(next));
        } catch {
          // ignore
        }
      }
      return next;
    });

    showToast(`${applied.message} (${targetKey}:${applied.lineNumber})${appendixNote}`);
    void handleCompileProject(mainTexPath || targetKey, nextFiles, imageAssets);
  };

  const handleApplyFormulaPatch = (formula: FormulaAuditItem) => {
    const patchCode = formula.suggestedPatchLatex.trim();
    if (!patchCode) return;
    const targetKey = resolveTargetFileKey(formula.file || mainTexPath);
    if (!targetKey || typeof workingFiles[targetKey] !== 'string') {
      showToast(
        isIt
          ? `File "${formula.file}" non trovato nei sorgenti caricati.`
          : `Target file "${formula.file}" not loaded.`
      );
      return;
    }

    const currentContent = workingFiles[targetKey];
    let updatedContent: string;
    let lineNumber: number;

    if (formula.lineHint && formula.lineHint > 0) {
      const lines = currentContent.split('\n');
      const insertIdx = Math.min(formula.lineHint, lines.length);
      lines.splice(insertIdx, 0, '', `% Patch Formula: ${formula.name}`, patchCode, '');
      updatedContent = lines.join('\n');
      lineNumber = insertIdx + 2;
    } else {
      const endDocIdx = currentContent.lastIndexOf('\\end{document}');
      if (endDocIdx !== -1) {
        updatedContent =
          currentContent.slice(0, endDocIdx).trimEnd() +
          `\n\n% Patch Formula: ${formula.name}\n` +
          patchCode +
          '\n\n' +
          currentContent.slice(endDocIdx);
        lineNumber = currentContent.slice(0, endDocIdx).split('\n').length + 2;
      } else {
        updatedContent = currentContent.trimEnd() + `\n\n% Patch Formula: ${formula.name}\n` + patchCode + '\n';
        lineNumber = currentContent.split('\n').length + 2;
      }
    }

    setUndoStack((prev) => [
      {
        changes: [{ file: targetKey, previousContent: currentContent }],
        primaryFile: targetKey,
        label: `Formula: ${formula.name}`
      },
      ...prev.slice(0, 24)
    ]);

    const nextFiles = { ...workingFiles, [targetKey]: updatedContent };
    setWorkingFiles(nextFiles);
    setAppliedFormulaIds((prev) => ({ ...prev, [formula.id]: true }));
    setActiveFilePath(targetKey);
    setHighlightedLine(lineNumber);
    setActiveView('studio');
    setEditorMode('code');
    showToast(
      isIt
        ? `Patch formula "${formula.name}" inserita in ${targetKey}:${lineNumber}`
        : `Formula patch "${formula.name}" inserted in ${targetKey}:${lineNumber}`
    );
    void handleCompileProject(mainTexPath || targetKey, nextFiles, imageAssets);
  };

  const handleInsertChapterSkeleton = (chapter: ChapterCompletenessItem) => {
    const skeleton = chapter.suggestedLatexSkeleton.trim();
    if (!skeleton) return;

    const existingKey =
      chapter.foundInFile && workingFiles[chapter.foundInFile] !== undefined
        ? chapter.foundInFile
        : null;

    const hasChaptersDir = Object.keys(workingFiles).some((k) => k.startsWith('capitoli/'));
    const slug = chapter.expectedSection
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'nuova_sezione';

    const targetKey = existingKey || (hasChaptersDir ? `capitoli/${slug}.tex` : `${slug}.tex`);
    const prevContent = workingFiles[targetKey];

    const updatedContent =
      prevContent === undefined
        ? `% Scheletro generato dall'Audit CasualWatt: ${chapter.expectedSection}\n\n${skeleton}\n`
        : (() => {
            const endDocIdx = prevContent.lastIndexOf('\\end{document}');
            return endDocIdx !== -1
              ? prevContent.slice(0, endDocIdx).trimEnd() + '\n\n' + skeleton + '\n\n' + prevContent.slice(endDocIdx)
              : prevContent.trimEnd() + '\n\n' + skeleton + '\n';
          })();

    setUndoStack((prev) => [
      {
        changes: [{ file: targetKey, previousContent: prevContent }],
        primaryFile: targetKey,
        label: `Scheletro: ${chapter.expectedSection}`
      },
      ...prev.slice(0, 24)
    ]);

    const nextFiles = { ...workingFiles, [targetKey]: updatedContent };
    setWorkingFiles(nextFiles);
    if (prevContent === undefined) {
      setSelectedTexPaths((prev) => (prev.includes(targetKey) ? prev : [...prev, targetKey]));
    }
    setActiveFilePath(targetKey);
    setHighlightedLine(1);
    setActiveView('studio');
    setEditorMode('code');
    showToast(
      prevContent === undefined
        ? isIt
          ? `Creato nuovo file ${targetKey} (ricorda \\input{${targetKey.replace(/\.tex$/, '')}} nel main).`
          : `Created ${targetKey} (add \\input{${targetKey.replace(/\.tex$/, '')}} to main).`
        : isIt
          ? `Scheletro "${chapter.expectedSection}" accodato in ${targetKey}.`
          : `Skeleton "${chapter.expectedSection}" appended to ${targetKey}.`
    );
    void handleCompileProject(mainTexPath || targetKey, nextFiles, imageAssets);
  };

  const handleAppendBibtexEntries = (entries: BibtexPatchItem[]) => {
    if (entries.length === 0) return;
    const existingBibFile = Object.keys(workingFiles).find((k) => k.toLowerCase().endsWith('.bib'));
    const targetBibKey = existingBibFile || 'bibliografia.bib';
    const prevContent = workingFiles[targetBibKey];
    const currentText = prevContent ?? '';

    const toAppend = entries.filter((item) => {
      const key = item.citeKey.trim();
      if (!key) return false;
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return !new RegExp(`@\\w+\\s*\\{\\s*${escaped}\\s*,`, 'i').test(currentText);
    });

    if (toAppend.length === 0) {
      showToast(isIt ? 'Tutte le chiavi BibTeX selezionate sono già presenti nel .bib.' : 'All selected BibTeX keys already exist.');
      return;
    }

    const appendedBlock = toAppend
      .map((item) => `% ${item.reason}\n${item.bibtexEntry.trim()}`)
      .join('\n\n');

    const updatedContent = currentText.trim()
      ? currentText.trimEnd() + '\n\n' + appendedBlock + '\n'
      : `% Bibliografia integrata dall'Audit Scientifico CasualWatt\n\n` + appendedBlock + '\n';

    setUndoStack((prev) => [
      {
        changes: [{ file: targetBibKey, previousContent: prevContent }],
        primaryFile: targetBibKey,
        label: `BibTeX (+${toAppend.length})`
      },
      ...prev.slice(0, 24)
    ]);

    const nextFiles = { ...workingFiles, [targetBibKey]: updatedContent };
    setWorkingFiles(nextFiles);
    if (prevContent === undefined) {
      setSelectedTexPaths((prev) => (prev.includes(targetBibKey) ? prev : [...prev, targetBibKey]));
    }
    showToast(
      isIt
        ? `${toAppend.length} voci BibTeX aggiunte a ${targetBibKey} (Annulla disponibile nello Studio).`
        : `Appended ${toAppend.length} BibTeX entries to ${targetBibKey}.`
    );
  };

  const pendingSuggestionsSummary = useMemo(() => {
    if (!auditReport) {
      return { findingCount: 0, formulaCount: 0, bibCount: 0, total: 0 };
    }
    const findingCount = auditReport.findings.filter(
      (f) => !resolvedFindingIds[f.id] && Boolean(f.patch?.replacementLatex?.trim())
    ).length;

    const formulaCount = (auditReport.formulaAudit || []).filter(
      (fm) => fm.status !== 'verified' && !appliedFormulaIds[fm.id] && Boolean(fm.suggestedPatchLatex?.trim())
    ).length;

    const existingBibFile = Object.keys(workingFiles).find((k) => k.toLowerCase().endsWith('.bib'));
    const currentBibText = existingBibFile ? workingFiles[existingBibFile] ?? '' : '';
    const bibCount = (auditReport.bibtexPatches || []).filter((item) => {
      const key = item.citeKey.trim();
      if (!key) return false;
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return !new RegExp(`@\\w+\\s*\\{\\s*${escaped}\\s*,`, 'i').test(currentBibText);
    }).length;

    return {
      findingCount,
      formulaCount,
      bibCount,
      total: findingCount + formulaCount + bibCount
    };
  }, [auditReport, resolvedFindingIds, appliedFormulaIds, workingFiles]);

  const handleApplyAllSuggestions = () => {
    if (!auditReport) return;

    const nextFiles: Record<string, string> = { ...workingFiles };
    const touchedOriginals = new Map<string, string | undefined>();
    const createdFiles: string[] = [];
    const modifiedFilesInBatch = new Set<string>();
    const newlyResolvedFindings: string[] = [];
    const newlyAppliedFormulas: string[] = [];

    let appliedFindingsCount = 0;
    let appendixMovedCount = 0;
    let appliedFormulasCount = 0;
    let appendedBibCount = 0;
    let skippedCount = 0;
    let firstTouchedFile = '';

    const recordOriginal = (fileKey: string) => {
      if (!touchedOriginals.has(fileKey)) {
        touchedOriginals.set(fileKey, workingFiles[fileKey]);
      }
    };

    // 1. Apply all pending LaTeX finding patches (including two-part Appendix moves)
    for (const finding of auditReport.findings) {
      if (resolvedFindingIds[finding.id] || !finding.patch?.replacementLatex?.trim()) continue;
      const targetKey = resolveTargetFileKey(finding.patch.targetFile || finding.file || mainTexPath);
      if (!targetKey || typeof nextFiles[targetKey] !== 'string') {
        skippedCount += 1;
        continue;
      }

      const applied = applyLatexPatchToContent(nextFiles[targetKey], finding.patch);
      if (!applied.ok) {
        skippedCount += 1;
        continue;
      }

      recordOriginal(targetKey);
      nextFiles[targetKey] = applied.updatedContent;
      modifiedFilesInBatch.add(targetKey);
      if (!firstTouchedFile) firstTouchedFile = targetKey;
      newlyResolvedFindings.push(finding.id);
      appliedFindingsCount += 1;

      const appendixExtract = finding.patch.appendixExtractLatex?.trim();
      if (appendixExtract) {
        const requestedAppendix = (finding.patch.appendixTargetFile || '').trim();
        const existingAppendixKey = Object.keys(nextFiles).find(
          (k) =>
            (requestedAppendix && k.toLowerCase() === requestedAppendix.toLowerCase()) ||
            /appendic/i.test(k)
        );
        const appendixKey =
          existingAppendixKey || requestedAppendix || 'capitoli/appendice_dettagli_operativi.tex';

        if (appendixKey !== targetKey) {
          recordOriginal(appendixKey);
          const prevAppendix = nextFiles[appendixKey];
          if (prevAppendix === undefined) {
            nextFiles[appendixKey] =
              `% Appendice tecnica generata automaticamente dall'Audit CasualWatt\n` +
              `\\chapter{Dettagli Operativi e Implementativi}\n\\label{app:dettagli_operativi}\n\n` +
              appendixExtract +
              '\n';
            createdFiles.push(appendixKey);
          } else {
            const endDocIdx = prevAppendix.lastIndexOf('\\end{document}');
            nextFiles[appendixKey] =
              endDocIdx !== -1
                ? prevAppendix.slice(0, endDocIdx).trimEnd() +
                  '\n\n' +
                  appendixExtract +
                  '\n\n' +
                  prevAppendix.slice(endDocIdx)
                : prevAppendix.trimEnd() + '\n\n' + appendixExtract + '\n';
          }
          modifiedFilesInBatch.add(appendixKey);
          appendixMovedCount += 1;
        }
      }
    }

    // 2. Apply all pending non-verified Formula patches
    for (const formula of auditReport.formulaAudit || []) {
      const patchCode = formula.suggestedPatchLatex?.trim();
      if (formula.status === 'verified' || appliedFormulaIds[formula.id] || !patchCode) continue;
      const targetKey = resolveTargetFileKey(formula.file || mainTexPath);
      if (!targetKey || typeof nextFiles[targetKey] !== 'string') {
        skippedCount += 1;
        continue;
      }

      recordOriginal(targetKey);
      const currentContent = nextFiles[targetKey];
      let updatedContent: string;

      if (!modifiedFilesInBatch.has(targetKey) && formula.lineHint && formula.lineHint > 0) {
        const lines = currentContent.split('\n');
        const insertIdx = Math.min(formula.lineHint, lines.length);
        lines.splice(insertIdx, 0, '', `% Patch Formula: ${formula.name}`, patchCode, '');
        updatedContent = lines.join('\n');
      } else {
        const endDocIdx = currentContent.lastIndexOf('\\end{document}');
        if (endDocIdx !== -1) {
          updatedContent =
            currentContent.slice(0, endDocIdx).trimEnd() +
            `\n\n% Patch Formula: ${formula.name}\n` +
            patchCode +
            '\n\n' +
            currentContent.slice(endDocIdx);
        } else {
          updatedContent = currentContent.trimEnd() + `\n\n% Patch Formula: ${formula.name}\n` + patchCode + '\n';
        }
      }

      nextFiles[targetKey] = updatedContent;
      modifiedFilesInBatch.add(targetKey);
      if (!firstTouchedFile) firstTouchedFile = targetKey;
      newlyAppliedFormulas.push(formula.id);
      appliedFormulasCount += 1;
    }

    // 3. Append all pending BibTeX entries
    if ((auditReport.bibtexPatches?.length ?? 0) > 0) {
      const existingBibFile = Object.keys(nextFiles).find((k) => k.toLowerCase().endsWith('.bib'));
      const targetBibKey = existingBibFile || 'bibliografia.bib';
      const currentText = nextFiles[targetBibKey] ?? '';
      const toAppend = (auditReport.bibtexPatches || []).filter((item) => {
        const key = item.citeKey.trim();
        if (!key) return false;
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return !new RegExp(`@\\w+\\s*\\{\\s*${escaped}\\s*,`, 'i').test(currentText);
      });

      if (toAppend.length > 0) {
        recordOriginal(targetBibKey);
        if (nextFiles[targetBibKey] === undefined) {
          createdFiles.push(targetBibKey);
        }
        const appendedBlock = toAppend
          .map((item) => `% ${item.reason}\n${item.bibtexEntry.trim()}`)
          .join('\n\n');
        nextFiles[targetBibKey] = currentText.trim()
          ? currentText.trimEnd() + '\n\n' + appendedBlock + '\n'
          : `% Bibliografia integrata dall'Audit Scientifico CasualWatt\n\n` + appendedBlock + '\n';
        if (!firstTouchedFile) firstTouchedFile = targetBibKey;
        appendedBibCount = toAppend.length;
      }
    }

    if (touchedOriginals.size === 0) {
      showToast(
        isIt
          ? 'Nessun suggerimento pendente applicabile ai file attualmente caricati.'
          : 'No pending suggestions applicable to the currently loaded files.'
      );
      return;
    }

    const undoChanges = Array.from(touchedOriginals.entries()).map(([file, previousContent]) => ({
      file,
      previousContent
    }));

    setUndoStack((prev) => [
      {
        changes: undoChanges,
        primaryFile: firstTouchedFile || mainTexPath,
        label: isIt ? 'Applica Tutti i Suggerimenti' : 'Apply All Suggestions',
        resolvedFindingIdsToUnset: newlyResolvedFindings,
        appliedFormulaIdsToUnset: newlyAppliedFormulas
      },
      ...prev.slice(0, 24)
    ]);

    setWorkingFiles(nextFiles);
    if (createdFiles.length > 0) {
      setSelectedTexPaths((prev) => {
        const merged = [...prev];
        for (const f of createdFiles) {
          if (!merged.includes(f)) merged.push(f);
        }
        return merged;
      });
    }

    if (newlyResolvedFindings.length > 0) {
      setResolvedFindingIds((prev) => {
        const next = { ...prev };
        for (const id of newlyResolvedFindings) next[id] = true;
        if (scanResult?.folderId) {
          try {
            localStorage.setItem(`casualwatt_thesis_resolved_${scanResult.folderId}`, JSON.stringify(next));
          } catch {
            // ignore
          }
        }
        return next;
      });
    }

    if (newlyAppliedFormulas.length > 0) {
      setAppliedFormulaIds((prev) => {
        const next = { ...prev };
        for (const id of newlyAppliedFormulas) next[id] = true;
        return next;
      });
    }

    if (firstTouchedFile) setActiveFilePath(firstTouchedFile);
    setHighlightedLine(null);
    setActiveView('studio');
    setEditorMode('code');

    const parts: string[] = [];
    if (appliedFindingsCount > 0) {
      parts.push(
        isIt
          ? `${appliedFindingsCount} patch testo${appendixMovedCount > 0 ? ` (${appendixMovedCount} in appendice)` : ''}`
          : `${appliedFindingsCount} text patches${appendixMovedCount > 0 ? ` (${appendixMovedCount} to appendix)` : ''}`
      );
    }
    if (appliedFormulasCount > 0) {
      parts.push(isIt ? `${appliedFormulasCount} formule` : `${appliedFormulasCount} formulas`);
    }
    if (appendedBibCount > 0) {
      parts.push(isIt ? `${appendedBibCount} voci BibTeX` : `${appendedBibCount} BibTeX entries`);
    }
    const skipSuffix =
      skippedCount > 0
        ? isIt
          ? ` (${skippedCount} saltati: file non selezionato)`
          : ` (${skippedCount} skipped: file not loaded)`
        : '';

    showToast(
      isIt
        ? `Applicati ${parts.join(', ')} su ${touchedOriginals.size} file${skipSuffix}. Usa "Annulla" per tornare indietro o "Salva su PC" / "Scarica ZIP" per salvare.`
        : `Applied ${parts.join(', ')} across ${touchedOriginals.size} files${skipSuffix}. Use "Undo" to revert or Save/Export to persist.`
    );
    void handleCompileProject(mainTexPath || firstTouchedFile, nextFiles, imageAssets);
  };

  const handleUndo = () => {
    const [latest, ...rest] = undoStack;
    if (!latest) return;
    const nextFiles = { ...workingFiles };
    for (const ch of latest.changes) {
      if (ch.previousContent === undefined) {
        delete nextFiles[ch.file];
      } else {
        nextFiles[ch.file] = ch.previousContent;
      }
    }
    setWorkingFiles(nextFiles);
    setUndoStack(rest);
    if (latest.resolvedFindingIdsToUnset && latest.resolvedFindingIdsToUnset.length > 0) {
      setResolvedFindingIds((prev) => {
        const next = { ...prev };
        for (const id of latest.resolvedFindingIdsToUnset!) delete next[id];
        if (scanResult?.folderId) {
          try {
            localStorage.setItem(`casualwatt_thesis_resolved_${scanResult.folderId}`, JSON.stringify(next));
          } catch {
            // ignore
          }
        }
        return next;
      });
    }
    if (latest.appliedFormulaIdsToUnset && latest.appliedFormulaIdsToUnset.length > 0) {
      setAppliedFormulaIds((prev) => {
        const next = { ...prev };
        for (const id of latest.appliedFormulaIdsToUnset!) delete next[id];
        return next;
      });
    }
    if (nextFiles[latest.primaryFile] !== undefined) {
      setActiveFilePath(latest.primaryFile);
    } else if (mainTexPath && nextFiles[mainTexPath] !== undefined) {
      setActiveFilePath(mainTexPath);
    }
    const touchedNames = latest.changes.map((c) => c.file).join(', ');
    showToast(isIt ? `Annullata modifica (${touchedNames})` : `Undid change (${touchedNames})`);
    void handleCompileProject(mainTexPath || latest.primaryFile, nextFiles, imageAssets);
  };

  const handleResetActiveFile = () => {
    if (!activeFilePath || originalFiles[activeFilePath] === undefined) return;
    setUndoStack((prev) => [
      {
        changes: [{ file: activeFilePath, previousContent: workingFiles[activeFilePath] }],
        primaryFile: activeFilePath,
        label: 'Reset to original'
      },
      ...prev.slice(0, 24)
    ]);
    const nextFiles = { ...workingFiles, [activeFilePath]: originalFiles[activeFilePath] };
    setWorkingFiles(nextFiles);
    showToast(isIt ? `Ripristinato originale per ${activeFilePath}` : `Reset ${activeFilePath} to original`);
    void handleCompileProject(mainTexPath || activeFilePath, nextFiles, imageAssets);
  };

  const handleCopyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1800);
    } catch {
      showToast(isIt ? 'Copia negli appunti non riuscita.' : 'Clipboard copy failed.');
    }
  };

  const handleJumpToLine = useCallback(
    (file: string, line: number | null) => {
      const resolved = resolveTargetFileKey(file);
      if (resolved) setActiveFilePath(resolved);
      setActiveView('studio');
      setEditorMode('code');
      if (line && line > 0) {
        setHighlightedLine(line);
        window.setTimeout(() => {
          const ta = codeTextareaRef.current;
          if (!ta || !resolved) return;
          const content = workingFiles[resolved] || '';
          const lines = content.split('\n');
          let charOffset = 0;
          for (let i = 0; i < Math.min(line - 1, lines.length); i++) {
            charOffset += lines[i].length + 1;
          }
          ta.focus();
          ta.setSelectionRange(charOffset, charOffset + (lines[line - 1]?.length || 0));
          const approxScroll = Math.max(0, (line - 6) * 20);
          ta.scrollTop = approxScroll;
        }, 60);
      }
    },
    [resolveTargetFileKey, workingFiles]
  );

  const handleJumpToDiagnostic = (diag: CompileDiagnostic) => {
    handleJumpToLine(diag.file, diag.line);
  };

  const handleDownloadOverleafZip = async () => {
    const markdown = auditReport ? buildAuditMarkdownReport(auditReport) : undefined;
    const bibtexPatchesContent = auditReport ? buildBibtexPatchesFile(auditReport) : undefined;
    const blob = await buildOverleafProjectZipBlob(workingFiles, imageAssets, markdown, bibtexPatchesContent);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(scanResult?.folderName || 'CasualWatt_Tesi').replace(/[^A-Za-z0-9_-]/g, '_')}_Overleaf.zip`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadTextFile = (fileName: string, content: string, mime = 'text/plain;charset=utf-8') => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleOpenEditorInNewTab = (e: React.MouseEvent<HTMLAnchorElement>) => {
    const escapeHtml = (s: string) =>
      s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const revokePrev = () => {
      if (editorPopoutBlobUrlRef.current) {
        URL.revokeObjectURL(editorPopoutBlobUrlRef.current);
        editorPopoutBlobUrlRef.current = null;
      }
    };

    // In Visual mode: if native compiled PDF is available, open the native PDF directly in a new tab;
    // otherwise open the rendered A4 + KaTeX Visual document cleanly in a new tab.
    if (editorMode === 'visual') {
      if (compileResult?.pdfBase64) {
        try {
          const binary = atob(compileResult.pdfBase64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          revokePrev();
          const pdfUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
          editorPopoutBlobUrlRef.current = pdfUrl;
          e.currentTarget.href = pdfUrl;
          return;
        } catch {
          // fall back to HTML A4 sheet
        }
      }
      if (drivePdfBlobUrl && !activeFilePath) {
        e.currentTarget.href = drivePdfBlobUrl;
        return;
      }
      const sheetEl = document.getElementById('latex-a4-printable-sheet');
      const headStyles = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
        .map((el) => el.outerHTML)
        .join('\n');
      const safeTitle = escapeHtml(activeFilePath || mainTexPath || 'Visual Editor');
      const bodyMarkup = sheetEl
        ? sheetEl.outerHTML
        : `<pre style="white-space:pre-wrap;font-family:Georgia,serif;line-height:1.7;">${escapeHtml(activeContent)}</pre>`;
      const visualHtml = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeTitle} — Visual Editor</title>
${headStyles}
<style>
  body { margin: 0; background: #0f172a; padding: 24px 16px 48px; }
  .bar { max-width: 794px; margin: 0 auto 16px; display: flex; align-items: center; justify-content: space-between; color: #e2e8f0; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 13px; }
  .btn { background: #10b981; color: #020617; border: 0; border-radius: 8px; padding: 7px 14px; font-weight: 700; font-size: 12px; cursor: pointer; }
  .wrap { display: flex; justify-content: center; }
  #latex-a4-printable-sheet { transform: none !important; }
  @media print { .bar { display: none !important; } body { background: #fff; padding: 0; } #latex-a4-printable-sheet { box-shadow: none !important; border: 0 !important; } }
</style>
</head>
<body>
  <div class="bar">
    <span><strong>${safeTitle}</strong> · Visual Editor</span>
    <button class="btn" onclick="window.print()">${isIt ? 'Stampa / Salva PDF' : 'Print / Save PDF'}</button>
  </div>
  <div class="wrap">${bodyMarkup}</div>
</body>
</html>`;
      revokePrev();
      const url = URL.createObjectURL(new Blob([visualHtml], { type: 'text/html;charset=utf-8' }));
      editorPopoutBlobUrlRef.current = url;
      e.currentTarget.href = url;
      return;
    }

    // In LaTeX Code mode: open a crisp, line-numbered full-screen code viewer in a new tab
    const safeFile = escapeHtml(activeFilePath || mainTexPath || 'documento.tex');
    const lines = (activeContent || '').split('\n');
    const numberedRows = lines
      .map(
        (line, idx) =>
          `<div class="ln"><span class="no">${idx + 1}</span><span class="tx">${escapeHtml(line) || '&nbsp;'}</span></div>`
      )
      .join('');
    const jsonRawForCopy = JSON.stringify(activeContent || '').replace(/<\/script/gi, '<\\/script');
    const codeHtml = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeFile} — Codice LaTeX</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #020617; color: #e2e8f0; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  header { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 20px; background: #0f172a; border-bottom: 1px solid #1e293b; font-family: ui-sans-serif, system-ui, sans-serif; }
  .meta { font-size: 13px; color: #f8fafc; font-weight: 600; }
  .sub { font-size: 12px; color: #94a3b8; margin-left: 10px; font-weight: 400; }
  .actions { display: flex; gap: 8px; }
  button { background: #1e293b; color: #f8fafc; border: 1px solid #334155; border-radius: 7px; padding: 6px 12px; font-size: 12px; font-weight: 600; cursor: pointer; }
  button.primary { background: #10b981; color: #020617; border-color: #10b981; }
  main { padding: 14px 0 40px; overflow-x: auto; font-size: 13px; line-height: 1.55; }
  .ln { display: flex; padding: 0 16px; }
  .ln:hover { background: rgba(30, 41, 59, 0.55); }
  .no { width: 52px; flex-shrink: 0; text-align: right; padding-right: 16px; color: #475569; user-select: none; font-variant-numeric: tabular-nums; }
  .tx { white-space: pre; color: #f1f5f9; }
</style>
</head>
<body>
  <header>
    <div><span class="meta">${safeFile}</span><span class="sub">${lines.length} ${isIt ? 'righe' : 'lines'}</span></div>
    <div class="actions">
      <button id="copyBtn" class="primary">${isIt ? 'Copia LaTeX' : 'Copy LaTeX'}</button>
      <button id="dlBtn">${isIt ? 'Scarica file' : 'Download'}</button>
    </div>
  </header>
  <main>${numberedRows}</main>
  <script>
    const raw = ${jsonRawForCopy};
    document.getElementById('copyBtn').onclick = async () => {
      try { await navigator.clipboard.writeText(raw); document.getElementById('copyBtn').textContent = '${isIt ? 'Copiato!' : 'Copied!'}'; } catch {}
    };
    document.getElementById('dlBtn').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([raw], { type: 'application/x-tex;charset=utf-8' }));
      a.download = ${JSON.stringify((activeFilePath || 'documento.tex').split('/').pop() || 'documento.tex')};
      a.click();
    };
  </script>
</body>
</html>`;
    revokePrev();
    const codeUrl = URL.createObjectURL(new Blob([codeHtml], { type: 'text/html;charset=utf-8' }));
    editorPopoutBlobUrlRef.current = codeUrl;
    e.currentTarget.href = codeUrl;
  };

  const outlineItems = useMemo(() => extractLatexOutline(workingFiles), [workingFiles]);

  const modifiedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const [k, v] of Object.entries(workingFiles)) {
      if (originalFiles[k] !== v) set.add(k);
    }
    return set;
  }, [originalFiles, workingFiles]);

  const existingBibKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const [path, content] of Object.entries(workingFiles)) {
      if (!path.toLowerCase().endsWith('.bib')) continue;
      const re = /@\w+\s*\{\s*([^,\s]+)\s*,/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(content)) !== null) {
        if (m[1]) keys.add(m[1].trim());
      }
    }
    return keys;
  }, [workingFiles]);

  const filteredFindings = useMemo(() => {
    if (!auditReport) return [];
    const q = searchQuery.trim().toLowerCase();
    return auditReport.findings.filter((f) => {
      if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;
      if (severityFilter !== 'all' && f.severity !== severityFilter) return false;
      if (fileFilter !== 'all' && f.file !== fileFilter) return false;
      if (q) {
        const hay = `${f.title} ${f.description} ${f.file} ${f.sectionRef} ${f.thesisQuote} ${f.referenceEvidence}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [auditReport, categoryFilter, fileFilter, searchQuery, severityFilter]);

  const findingCounts = useMemo(() => {
    const list = auditReport?.findings || [];
    return {
      total: list.length,
      error: list.filter((f) => f.category === 'error').length,
      outdated: list.filter((f) => f.category === 'outdated').length,
      missing: list.filter((f) => f.category === 'missing').length,
      process_bloat: list.filter((f) => f.category === 'process_bloat').length,
      latex_style: list.filter((f) => f.category === 'latex_style').length,
      resolved: list.filter((f) => resolvedFindingIds[f.id]).length
    };
  }, [auditReport, resolvedFindingIds]);

  const driveExportArtifacts = useMemo<DriveExportArtifact[]>(() => {
    const list: DriveExportArtifact[] = [];
    if (auditReport) {
      list.push({
        id: 'audit-md',
        label: isIt ? 'Report Audit (.md)' : 'Audit Report (.md)',
        fileName: `Audit_Tesi_${auditReport.folderName.replace(/[^A-Za-z0-9_-]/g, '_')}.md`,
        mimeType: 'text/markdown;charset=utf-8',
        description: 'Report completo di verifica scientifica e valutazione tesi generato da CasualWatt Editor LaTeX.',
        getContent: () => buildAuditMarkdownReport(auditReport)
      });
      list.push({
        id: 'patches-tex',
        label: isIt ? 'Pacchetto Patch (.tex)' : 'LaTeX Patches (.tex)',
        fileName: `Patch_Tesi_${auditReport.folderName.replace(/[^A-Za-z0-9_-]/g, '_')}.tex`,
        mimeType: 'application/x-tex;charset=utf-8',
        description: 'Snippet e patch LaTeX pronte da integrare nella tesi.',
        getContent: () => buildConsolidatedLatexPatchesFile(auditReport)
      });
      if ((auditReport.bibtexPatches?.length ?? 0) > 0) {
        list.push({
          id: 'patches-bib',
          label: isIt ? 'Patch BibTeX (.bib)' : 'BibTeX Patches (.bib)',
          fileName: `Patch_BibTeX_${auditReport.folderName.replace(/[^A-Za-z0-9_-]/g, '_')}.bib`,
          mimeType: 'application/x-bibtex;charset=utf-8',
          description: 'Voci BibTeX suggerite per validare scientificamente formule, standard e bibliografia.',
          getContent: () => buildBibtexPatchesFile(auditReport)
        });
      }
    }
    if (activeFilePath && workingFiles[activeFilePath]) {
      list.push({
        id: 'active-tex',
        label: `${isIt ? 'File corrente' : 'Active file'} (${activeFilePath.split('/').pop()})`,
        fileName: activeFilePath.split('/').pop() || 'documento.tex',
        mimeType: 'application/x-tex;charset=utf-8',
        description: `Revisione bozza LaTeX di ${activeFilePath}`,
        getContent: () => workingFiles[activeFilePath]
      });
    }
    return list;
  }, [activeFilePath, auditReport, isIt, workingFiles]);

  const selectedPdfMeta = useMemo(
    () => scanResult?.files.find((f) => f.id === selectedPdfFileId) || null,
    [scanResult, selectedPdfFileId]
  );

  // =========================================================================
  // Auth Checking Loading Screen (only while checking initial Drive session)
  // =========================================================================
  if (isCheckingAuth && sourceMode === 'drive') {
    return (
      <div className="min-h-[520px] flex flex-col items-center justify-center gap-3 text-slate-400">
        <RefreshCw className="w-6 h-6 animate-spin text-emerald-400" />
        <p className="text-sm">{isIt ? 'Verifica sessione Google Drive...' : 'Checking Google Drive session...'}</p>
      </div>
    );
  }

  // =========================================================================
  // Entry Connect Screen: Choose Google Drive OR Local PC Folder (zero mock data)
  // =========================================================================
  if (needsAuth && sourceMode === 'drive' && !scanResult) {
    return (
      <section className="max-w-3xl mx-auto my-8 bg-slate-900 border border-slate-800 rounded-xl p-8 sm:p-10 space-y-8">
        <input
          ref={attachDirInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => void handleLocalFolderInputChange(e)}
        />

        <div className="space-y-3">
          <div className="text-xs font-mono text-emerald-400">
            Google Drive · Cartella Locale PC · LaTeX WYSIWYM · Gemini 4
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            {isIt ? 'Editor LaTeX & Verifica Tesi' : 'LaTeX Editor & Thesis Audit'}
          </h1>
          <p className="text-sm text-slate-300 leading-relaxed max-w-2xl">
            {isIt
              ? 'Apri la cartella della tesi direttamente da Google Drive oppure seleziona una cartella locale sul tuo PC (senza login Google) per verificare errori, sezioni superate ed elementi mancanti, modificare i file .tex in Visual Editor o Codice e ricompilare l’anteprima A4.'
              : 'Open your thesis folder directly from Google Drive or pick a local folder on your PC (no Google login required) to audit errors, outdated sections, and missing content, edit .tex files in Visual or Code mode, and recompile an A4 preview.'}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 py-6 border-y border-slate-800 text-xs">
          <div className="space-y-1.5">
            <div className="font-semibold text-white">
              {isIt ? 'Google Drive o Cartella PC' : 'Google Drive or Local PC'}
            </div>
            <p className="text-slate-400 leading-relaxed">
              {isIt
                ? 'Carica ricorsivamente file .tex, .bib, figure e PDF compilati sia dalla tua cartella Drive sia dal disco del computer.'
                : 'Recursively loads .tex, .bib, figures, and compiled PDFs from either Google Drive or your computer.'}
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="font-semibold text-white">
              {isIt ? 'Audit & Patch LaTeX' : 'Audit & LaTeX Patches'}
            </div>
            <p className="text-slate-400 leading-relaxed">
              {isIt
                ? 'Controlli statici LaTeX + analisi Gemini 4 incrociata con i dataset certificati del workspace locale.'
                : 'Deterministic LaTeX checks + Gemini 4 analysis cross-checked against local verified datasets.'}
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="font-semibold text-white">
              {isIt ? 'Visual Editor & Ricompila' : 'Visual Editor & Recompile'}
            </div>
            <p className="text-slate-400 leading-relaxed">
              {isIt
                ? 'Editor WYSIWYM/Codice stile Overleaf con formule KaTeX, ricompilazione A4 ed export ZIP.'
                : 'Overleaf-style WYSIWYM/Code editor with KaTeX equations, A4 recompile, and Overleaf ZIP export.'}
            </p>
          </div>
        </div>

        {(authNotice || driveError) && (
          <div className="flex items-start gap-2.5 px-4 py-3 rounded-lg bg-rose-950/40 border border-rose-500/30 text-xs text-rose-200">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{authNotice || driveError}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Cloud className="w-4 h-4 text-emerald-400" />
                <span>Google Drive</span>
              </div>
              <p className="text-xs text-slate-400">
                {isIt ? 'Cartella preimpostata:' : 'Default folder:'}{' '}
                <span className="font-mono text-slate-300">1vYs9w73...qId</span>
              </p>
            </div>
            <button
              type="button"
              onClick={handleSignIn}
              disabled={isLoggingIn}
              className="gsi-material-button w-full inline-flex items-center justify-center gap-2.5 bg-white text-slate-900 px-4 py-2.5 rounded-lg font-semibold text-xs shadow hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              {isLoggingIn ? (
                <RefreshCw className="w-4 h-4 animate-spin text-slate-900" />
              ) : (
                <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" className="w-4 h-4">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                  <path fill="none" d="M0 0h48v48H0z" />
                </svg>
              )}
              <span>{isIt ? 'Accedi con Google Drive' : 'Sign in with Google Drive'}</span>
            </button>
          </div>

          <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <HardDrive className="w-4 h-4 text-emerald-400" />
                <span>{isIt ? 'Cartella Locale sul PC' : 'Local PC Folder'}</span>
              </div>
              <p className="text-xs text-slate-400">
                {isIt
                  ? 'Seleziona direttamente la cartella della tesi dal tuo computer.'
                  : 'Pick your thesis folder directly from your computer.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSelectLocalPcFolder()}
              disabled={isLoadingLocalPc}
              className="w-full inline-flex items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-4 py-2.5 rounded-lg font-bold text-xs transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              {isLoadingLocalPc ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <FolderOpen className="w-4 h-4" />
              )}
              <span>{isIt ? 'Apri Cartella dal PC' : 'Open Folder from PC'}</span>
            </button>
          </div>
        </div>
      </section>
    );
  }

  // =========================================================================
  // Authenticated Editor LaTeX & Thesis Audit Workspace
  // =========================================================================
  const activeContent = activeFilePath ? workingFiles[activeFilePath] ?? '' : '';
  const activeLines = activeContent.split('\n');
  const isActiveDirty = Boolean(activeFilePath && modifiedPaths.has(activeFilePath));

  return (
    <div className="space-y-5">
      <input
        ref={attachDirInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => void handleLocalFolderInputChange(e)}
      />

      {/* Top Studio Header & Source Bar (Google Drive | Local PC Folder) */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-lg font-bold text-white tracking-tight">Editor LaTeX</h1>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="text-xs text-slate-300 font-medium">
                {scanResult
                  ? scanResult.folderName
                  : sourceMode === 'local_pc'
                    ? isIt
                      ? 'Seleziona una cartella dal PC'
                      : 'Select a local PC folder'
                    : isIt
                      ? 'Collega la cartella Google Drive'
                      : 'Connect Google Drive folder'}
              </span>
              {capabilities && (
                <>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span className="text-xs font-mono text-slate-400">
                    {capabilities.nativeCompilerAvailable
                      ? `${capabilities.compilerName} nativo`
                      : isIt
                        ? 'Motore A4 + KaTeX'
                        : 'A4 + KaTeX Engine'}
                  </span>
                </>
              )}
            </div>
            <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2">
              <span>
                {sourceMode === 'local_pc'
                  ? isIt
                    ? 'Cartella locale sul PC'
                    : 'Local PC folder'
                  : user?.email || (isIt ? 'Google Drive non connesso' : 'Google Drive not connected')}
              </span>
              {scanResult && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{scanResult.texCount} .tex</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{scanResult.pdfCount} .pdf</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {modifiedPaths.size} {isIt ? 'modificati in bozza' : 'draft edits'}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Primary View Switcher & Global Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-1 text-xs">
              <button
                type="button"
                onClick={() => setActiveView('audit')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  activeView === 'audit' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                <span>{isIt ? 'Audit & Valutazione' : 'Audit & Evaluation'}</span>
                {auditReport && (
                  <span className="font-mono text-[11px] text-emerald-400 tabular-nums">
                    ({auditReport.findings.length})
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveView('studio')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  activeView === 'studio' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <FileCode2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>{isIt ? 'Studio Editor & Ricompila' : 'Editor Studio & Recompile'}</span>
              </button>
            </div>

            {Object.keys(workingFiles).length > 0 && (
              <button
                type="button"
                onClick={() => void handleDownloadOverleafZip()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 hover:border-slate-600 text-xs font-semibold text-slate-200 cursor-pointer whitespace-nowrap"
              >
                <FolderArchive className="w-3.5 h-3.5 text-emerald-400" />
                <span>{isIt ? 'ZIP Overleaf' : 'Overleaf ZIP'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowDriveExportDrawer((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-800 hover:border-slate-700 text-xs font-medium text-slate-300 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isIt ? 'Esporta su Drive' : 'Save to Drive'}</span>
            </button>

            {user && token && (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                title={isIt ? 'Disconnetti Google Drive' : 'Sign out of Google Drive'}
                className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-slate-800 hover:border-slate-700 text-xs text-slate-400 hover:text-white cursor-pointer whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{isIt ? 'Esci' : 'Sign out'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Source Switcher + Active Source Controls (Google Drive OR Local PC) */}
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center gap-2.5 pt-3 border-t border-slate-800/80">
          {/* Segmented Source Selector */}
          <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-xs shrink-0 self-start">
            <button
              type="button"
              onClick={() => setSourceMode('drive')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                sourceMode === 'drive' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Cloud className="w-3.5 h-3.5 text-emerald-400" />
              <span>Google Drive</span>
            </button>
            <button
              type="button"
              onClick={() => setSourceMode('local_pc')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                sourceMode === 'local_pc' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
              <span>{isIt ? 'Cartella PC' : 'Local PC'}</span>
            </button>
          </div>

          {sourceMode === 'drive' ? (
            token ? (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 flex-1">
                <div className="relative flex-1">
                  <FolderOpen className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={folderInput}
                    onChange={(e) => setFolderInput(e.target.value)}
                    placeholder="https://drive.google.com/drive/folders/..."
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleScanAndLoadDriveFolder()}
                    disabled={isScanningDrive || isLoadingFiles}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-60 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isScanningDrive || isLoadingFiles ? 'animate-spin' : ''}`} />
                    <span>
                      {isScanningDrive
                        ? isIt
                          ? 'Scansione Drive...'
                          : 'Scanning Drive...'
                        : isLoadingFiles
                          ? isIt
                            ? 'Caricamento file...'
                            : 'Loading files...'
                          : isIt
                            ? 'Sincronizza Drive'
                            : 'Sync Drive'}
                    </span>
                  </button>
                  {scanResult?.source === 'drive' && scanResult.folderUrl && (
                    <a
                      href={scanResult.folderUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-800 hover:border-slate-700 text-xs text-slate-300 hover:text-white whitespace-nowrap"
                    >
                      <span>Drive</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 flex-1 bg-slate-950/70 border border-slate-800 rounded-lg px-3.5 py-2 text-xs">
                <span className="text-slate-400">
                  {isIt
                    ? 'Accedi con Google per collegare la cartella Drive della tesi.'
                    : 'Sign in with Google to connect your Drive thesis folder.'}
                </span>
                <button
                  type="button"
                  onClick={handleSignIn}
                  disabled={isLoggingIn}
                  className="inline-flex items-center justify-center gap-2 bg-white text-slate-900 px-3.5 py-1.5 rounded-md font-semibold text-xs hover:bg-slate-100 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {isLoggingIn && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isIt ? 'Accedi con Google' : 'Sign in with Google'}</span>
                </button>
              </div>
            )
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 flex-1 bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-1.5">
              <div className="flex items-center gap-2 text-xs text-slate-300 min-w-0">
                <FolderOpen className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="truncate font-mono">
                  {scanResult?.source === 'local_pc'
                    ? scanResult.folderName
                    : isIt
                      ? 'Nessuna cartella PC selezionata'
                      : 'No local PC folder selected'}
                </span>
                {scanResult?.source === 'local_pc' && !localDirHandle && (
                  <span className="hidden xl:inline text-[11px] text-slate-500 truncate">
                    · {isIt ? 'Esporta le modifiche con ZIP Overleaf' : 'Export edits via Overleaf ZIP'}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleSelectLocalPcFolder()}
                  disabled={isLoadingLocalPc}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  {isLoadingLocalPc ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FolderOpen className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {scanResult?.source === 'local_pc'
                      ? isIt
                        ? 'Cambia Cartella PC'
                        : 'Change PC Folder'
                      : isIt
                        ? 'Scegli Cartella dal PC'
                        : 'Choose PC Folder'}
                  </span>
                </button>

                {localDirHandle && (
                  <button
                    type="button"
                    onClick={() => void handleReloadLocalPcFolder()}
                    disabled={isLoadingLocalPc}
                    title={isIt ? 'Ricarica i file aggiornati dal disco' : 'Reload updated files from disk'}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLocalPc ? 'animate-spin' : ''}`} />
                    <span>{isIt ? 'Ricarica' : 'Reload'}</span>
                  </button>
                )}

                {localDirHandle && modifiedPaths.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setPendingDiskSaveConfirm(true)}
                    disabled={isSavingToDisk}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>
                      {isSavingToDisk
                        ? isIt
                          ? 'Salvataggio...'
                          : 'Saving...'
                        : isIt
                          ? `Salva su PC (${modifiedPaths.size})`
                          : `Save to PC (${modifiedPaths.size})`}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Explicit confirmation strip before writing modified files back to Local PC folder */}
        {pendingDiskSaveConfirm && localDirHandle && modifiedPaths.size > 0 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-lg bg-amber-950/35 border border-amber-500/35 text-xs">
            <div className="text-amber-100">
              {isIt ? (
                <>
                  Confermi la scrittura di <strong className="text-white">{modifiedPaths.size} file modificati</strong> nella
                  cartella locale <span className="font-mono text-emerald-300">{localDirHandle.name}</span>?
                </>
              ) : (
                <>
                  Confirm writing <strong className="text-white">{modifiedPaths.size} modified file(s)</strong> to local folder{' '}
                  <span className="font-mono text-emerald-300">{localDirHandle.name}</span>?
                </>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setPendingDiskSaveConfirm(false)}
                className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold cursor-pointer"
              >
                {isIt ? 'Annulla' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmSaveToLocalPc()}
                className="px-3.5 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold cursor-pointer"
              >
                {isIt ? 'Conferma e Salva su PC' : 'Confirm & Save to PC'}
              </button>
            </div>
          </div>
        )}

        {driveError && (
          <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-lg bg-rose-950/40 border border-rose-500/30 text-xs text-rose-200">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{driveError}</span>
          </div>
        )}

        {editorToast && (
          <div className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-emerald-950/50 border border-emerald-500/35 text-xs text-emerald-200">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{editorToast}</span>
          </div>
        )}
      </div>

      {/* Optional Non-Destructive Drive Export Drawer */}
      {showDriveExportDrawer && (
        <GoogleDriveExporter
          lang={lang}
          artifacts={driveExportArtifacts}
          contextLabel="Editor LaTeX"
          emptyMessage={
            isIt
              ? 'Esegui una verifica o carica almeno un file .tex per salvare un report o una bozza su Drive.'
              : 'Run an audit or load at least one .tex file to export to Drive.'
          }
          className="mb-0"
        />
      )}

      {/* =================================================================== */}
      {/* VIEW 1: AUDIT & VALUTAZIONE TESI                                    */}
      {/* =================================================================== */}
      {activeView === 'audit' && (
        <div className="space-y-6">
          {/* Files Selection & Audit Launch Bar */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-base font-bold text-white">
                  {sourceMode === 'local_pc'
                    ? isIt
                      ? 'Verifica & Valutazione della Tesi (Cartella Locale PC)'
                      : 'Thesis Verification & Evaluation (Local PC Folder)'
                    : isIt
                      ? 'Verifica & Valutazione della Tesi su Google Drive'
                      : 'Thesis Verification & Evaluation (Google Drive)'}
                </h2>
                <p className="text-xs text-slate-400">
                  {isIt
                    ? 'Verifica attualità, completezza dei capitoli, focus sui risultati (spostando i dettagli operativi in Appendice), spiegazione e validazione di tutte le formule, citazioni e patch BibTeX/LaTeX.'
                    : 'Audits thesis currency, chapter completeness, results-first focus (moving operational steps to Appendix), formula rationale & validation, citations, and BibTeX/LaTeX patches.'}
                </p>
              </div>

              <button
                type="button"
                onClick={() => void handleRunAudit()}
                disabled={isRunningAudit || isScanningDrive || isLoadingFiles || !scanResult}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {isRunningAudit ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>{isIt ? 'Verifica in corso...' : 'Auditing...'}</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>{isIt ? 'Avvia Verifica Tesi' : 'Run Thesis Audit'}</span>
                  </>
                )}
              </button>
            </div>

            {/* Audit Configuration Controls */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-slate-800/80 text-xs">
              <div className="space-y-1.5">
                <label className="block font-semibold text-slate-300">
                  {isIt ? 'Ambito dell’audit' : 'Audit Focus'}
                </label>
                <select
                  value={auditFocus}
                  onChange={(e) => setAuditFocus(e.target.value as ThesisAuditFocus)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
                >
                  <option value="full">
                    {isIt
                      ? 'Completo (Risultati, Formule, Validazione, Capitoli & Fasi)'
                      : 'Full Scientific Audit (Results, Formulas, Validation, Chapters & Scope)'}
                  </option>
                  <option value="scientific_formulas_and_refs">
                    {isIt
                      ? 'Rigore Scientifico, Formule & Bibliografia'
                      : 'Scientific Rigor, Formulas & References'}
                  </option>
                  <option value="data_consistency">
                    {isIt ? 'Coerenza Numerica & Dati Sperimentali' : 'Numerical & Experimental Data Consistency'}
                  </option>
                  <option value="outdated_and_missing">
                    {isIt ? 'Attualità, Capitoli Mancanti & Sintesi Fasi' : 'Currency, Missing Chapters & Operational Trim'}
                  </option>
                  <option value="latex_and_pdf">
                    {isIt ? 'Sintassi LaTeX, Riferimenti & PDF' : 'LaTeX Syntax, Cross-References & PDF'}
                  </option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block font-semibold text-slate-300">
                  {isIt ? 'PDF compilato da confrontare (opzionale)' : 'Compiled PDF to compare (optional)'}
                </label>
                <select
                  value={selectedPdfFileId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedPdfFileId(nextId);
                    if (sourceMode === 'local_pc' && nextId && localPdfFiles[nextId]) {
                      setDrivePdfBlobUrl((prev) => {
                        if (prev) URL.revokeObjectURL(prev);
                        return URL.createObjectURL(localPdfFiles[nextId]);
                      });
                    } else {
                      setDrivePdfBlobUrl(null);
                    }
                  }}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
                >
                  <option value="">{isIt ? 'Solo sorgenti .tex (senza PDF)' : 'LaTeX sources only (no PDF)'}</option>
                  {(scanResult?.files || [])
                    .filter((f) => f.kind === 'pdf')
                    .map((pdf) => (
                      <option key={pdf.id} value={pdf.id}>
                        {pdf.relativePath} ({formatBytes(pdf.sizeBytes)})
                      </option>
                    ))}
                </select>
              </div>

              <div className="flex items-end pb-0.5">
                <div className="w-full flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                  <label className="flex items-center gap-2 cursor-pointer select-none min-w-0">
                    <input
                      type="checkbox"
                      checked={includeGroundTruth}
                      onChange={(e) => setIncludeGroundTruth(e.target.checked)}
                      className="accent-emerald-500 rounded shrink-0"
                    />
                    <span className="text-slate-200 font-semibold truncate">
                      {isIt ? 'Ground Truth attiva' : 'Ground Truth active'}
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setIsAuditConfigOpen((prev) => !prev)}
                    className="text-[11px] font-medium text-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer whitespace-nowrap tabular-nums"
                  >
                    {includeGroundTruth
                      ? `${selectedGroundTruthIds.length + customGroundTruthFiles.length} ${isIt ? 'fonti' : 'sources'}`
                      : isIt
                        ? 'Disattivata'
                        : 'Off'}
                  </button>
                </div>
              </div>
            </div>

            {/* Configurable Audit Instructions & Ground Truth Selector */}
            <ThesisAuditConfigPanel
              lang={lang}
              isOpen={isAuditConfigOpen}
              onToggleOpen={() => setIsAuditConfigOpen((prev) => !prev)}
              selectedPresets={selectedAuditPresets}
              onChangePresets={setSelectedAuditPresets}
              customInstructions={customAuditInstructions}
              onChangeCustomInstructions={setCustomAuditInstructions}
              includeGroundTruth={includeGroundTruth}
              onToggleIncludeGroundTruth={setIncludeGroundTruth}
              availableGroundTruthSources={capabilities?.groundTruthSources || []}
              selectedGroundTruthIds={selectedGroundTruthIds}
              onChangeSelectedGroundTruthIds={handleChangeSelectedGroundTruthIds}
              customGroundTruthFiles={customGroundTruthFiles}
              onAddCustomGroundTruthFiles={handleAddCustomGroundTruthFiles}
              onRemoveCustomGroundTruthFile={handleRemoveCustomGroundTruthFile}
            />

            {/* Progress / Error / File Table */}
            {isRunningAudit && (
              <div className="px-4 py-3.5 rounded-lg bg-slate-950 border border-emerald-500/30 space-y-2">
                <div className="flex items-center gap-2.5 text-xs text-emerald-300 font-medium">
                  <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
                  <span>{auditStageLabel}</span>
                </div>
                <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                  <div className="h-full w-2/3 bg-emerald-500/80 animate-pulse rounded-full" />
                </div>
              </div>
            )}

            {auditError && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-lg bg-rose-950/40 border border-rose-500/30 text-xs text-rose-200">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{auditError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRunAudit()}
                  disabled={isRunningAudit}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-100 font-semibold cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{isIt ? 'Riprova Verifica' : 'Retry Audit'}</span>
                </button>
              </div>
            )}

            {/* Scanned Drive Files Inventory Table */}
            {isScanningDrive || isLoadingFiles ? (
              <div className="space-y-2 py-2">
                {[1, 2, 3, 4].map((row) => (
                  <div key={row} className="h-9 rounded-md bg-slate-800/50 animate-pulse" />
                ))}
              </div>
            ) : scanResult && scanResult.files.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>
                    {isIt
                      ? `File individuati in "${scanResult.folderName}" (${selectedTexPaths.length} selezionati per l’audit)`
                      : `Files discovered in "${scanResult.folderName}" (${selectedTexPaths.length} selected for audit)`}
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedTexPaths(
                          scanResult.files
                            .filter((f) => f.kind === 'tex' || f.kind === 'bib')
                            .map((f) => f.relativePath)
                        )
                      }
                      className="text-emerald-400 hover:underline cursor-pointer"
                    >
                      {isIt ? 'Seleziona tutti i .tex' : 'Select all .tex'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedTexPaths([])}
                      className="text-slate-400 hover:text-white cursor-pointer"
                    >
                      {isIt ? 'Deseleziona' : 'Clear'}
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto border border-slate-800 rounded-lg">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                        <th className="py-2 px-3 w-9" />
                        <th className="py-2 px-3 font-semibold">{isIt ? 'File su Drive' : 'Drive File'}</th>
                        <th className="py-2 px-3 font-semibold">{isIt ? 'Tipo' : 'Type'}</th>
                        <th className="py-2 px-3 font-semibold text-right">{isIt ? 'Dimensione' : 'Size'}</th>
                        <th className="py-2 px-3 font-semibold">{isIt ? 'Ultima modifica' : 'Modified'}</th>
                        <th className="py-2 px-3 font-semibold">{isIt ? 'Corrispondenza locale' : 'Local match'}</th>
                        <th className="py-2 px-3 text-right font-semibold">{isIt ? 'Azioni' : 'Actions'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scanResult.files
                        .filter((f) => f.kind === 'tex' || f.kind === 'bib' || f.kind === 'pdf')
                        .map((file) => {
                          const isEditable = file.kind === 'tex' || file.kind === 'bib';
                          const checked = selectedTexPaths.includes(file.relativePath);
                          return (
                            <tr
                              key={file.id}
                              className="border-b border-slate-800/60 last:border-b-0 hover:bg-slate-800/35"
                            >
                              <td className="py-2 px-3">
                                {isEditable ? (
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setSelectedTexPaths((prev) =>
                                        prev.includes(file.relativePath)
                                          ? prev.filter((p) => p !== file.relativePath)
                                          : [...prev, file.relativePath]
                                      )
                                    }
                                    className="accent-emerald-500"
                                  />
                                ) : (
                                  <FileText className="w-3.5 h-3.5 text-slate-500" />
                                )}
                              </td>
                              <td className="py-2 px-3 font-mono text-slate-200">
                                {file.relativePath}
                                {mainTexPath === file.relativePath && (
                                  <span className="ml-2 text-[11px] font-sans text-emerald-400">
                                    · Main
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 font-mono text-slate-400 uppercase">{file.kind}</td>
                              <td className="py-2 px-3 font-mono text-slate-400 text-right tabular-nums">
                                {formatBytes(file.sizeBytes)}
                              </td>
                              <td className="py-2 px-3 font-mono text-slate-400 tabular-nums">
                                {file.modifiedTime ? new Date(file.modifiedTime).toLocaleDateString('it-IT') : '—'}
                              </td>
                              <td className="py-2 px-3 text-slate-400 font-mono">
                                {file.localMatchPath || (isIt ? 'Solo su Drive' : 'Drive only')}
                              </td>
                              <td className="py-2 px-3 text-right">
                                {isEditable && workingFiles[file.relativePath] !== undefined ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setActiveFilePath(file.relativePath);
                                      setActiveView('studio');
                                    }}
                                    className="text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer whitespace-nowrap"
                                  >
                                    {isIt ? 'Apri in Editor' : 'Open in Editor'}
                                  </button>
                                ) : file.kind === 'pdf' ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedPdfFileId(file.id);
                                      setActiveView('studio');
                                    }}
                                    className="text-slate-300 hover:text-white cursor-pointer whitespace-nowrap"
                                  >
                                    {isIt ? 'Usa come PDF' : 'Use as PDF'}
                                  </button>
                                ) : null}
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="py-8 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-lg">
                {isIt
                  ? 'Nessun file .tex o .pdf trovato nella cartella Google Drive indicata. Verifica il link o i permessi di condivisione.'
                  : 'No .tex or .pdf files found in the specified Google Drive folder.'}
              </div>
            )}
          </div>

          {/* ================================================================= */}
          {/* AUDIT RESULTS: EXECUTIVE SUMMARY, EVALUATION MATRIX & PATCHES     */}
          {/* ================================================================= */}
          {auditReport && (
            <div className="space-y-6">
              {/* Executive Verdict + Export Strip */}
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-5">
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="space-y-2 max-w-3xl">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`font-semibold ${
                          auditReport.readinessStatus === 'ready'
                            ? 'text-emerald-400'
                            : auditReport.readinessStatus === 'minor_revisions'
                              ? 'text-amber-400'
                              : 'text-rose-400'
                        }`}
                      >
                        {auditReport.readinessStatus === 'ready'
                          ? isIt
                            ? 'Stato: Pronta per la consegna'
                            : 'Status: Ready for submission'
                          : auditReport.readinessStatus === 'minor_revisions'
                            ? isIt
                              ? 'Stato: Revisioni mirate consigliate'
                              : 'Status: Minor revisions recommended'
                            : isIt
                              ? 'Stato: Revisioni sostanziali necessarie'
                              : 'Status: Major revisions required'}
                      </span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="text-slate-400 font-mono">
                        {new Date(auditReport.generatedAtUtc).toLocaleString('it-IT')}
                      </span>
                      {auditReport.includedPdfName && (
                        <>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <span className="text-slate-400 font-mono">PDF: {auditReport.includedPdfName}</span>
                        </>
                      )}
                    </div>
                    <h2 className="text-xl font-bold text-white">
                      {isIt ? 'Valutazione Complessiva della Tesi' : 'Overall Thesis Evaluation'}
                    </h2>
                    <p className="text-sm text-slate-200 leading-relaxed">{auditReport.executiveSummary}</p>
                    <p className="text-xs text-slate-400 leading-relaxed">{auditReport.readinessRationale}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleApplyAllSuggestions}
                      disabled={pendingSuggestionsSummary.total === 0}
                      title={
                        isIt
                          ? `Applica in un clic ${pendingSuggestionsSummary.findingCount} patch testo/appendice, ${pendingSuggestionsSummary.formulaCount} formule e ${pendingSuggestionsSummary.bibCount} voci BibTeX (reversibile con Annulla)`
                          : `Apply ${pendingSuggestionsSummary.findingCount} text/appendix patches, ${pendingSuggestionsSummary.formulaCount} formulas, and ${pendingSuggestionsSummary.bibCount} BibTeX entries in one click (reversible with Undo)`
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap tabular-nums"
                    >
                      <Wand2 className="w-3.5 h-3.5" />
                      <span>
                        {pendingSuggestionsSummary.total > 0
                          ? isIt
                            ? `Applica Tutti i Suggerimenti (${pendingSuggestionsSummary.total})`
                            : `Apply All Suggestions (${pendingSuggestionsSummary.total})`
                          : isIt
                            ? 'Tutti i Suggerimenti Applicati'
                            : 'All Suggestions Applied'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleDownloadTextFile(
                          `Audit_Tesi_${auditReport.folderName.replace(/[^A-Za-z0-9_-]/g, '_')}.md`,
                          buildAuditMarkdownReport(auditReport),
                          'text/markdown;charset=utf-8'
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 hover:border-slate-600 text-xs font-semibold text-slate-200 cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Report .md</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleDownloadTextFile(
                          `Patch_LaTeX_${auditReport.folderName.replace(/[^A-Za-z0-9_-]/g, '_')}.tex`,
                          buildConsolidatedLatexPatchesFile(auditReport),
                          'application/x-tex;charset=utf-8'
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 hover:border-slate-600 text-xs font-semibold text-slate-200 cursor-pointer whitespace-nowrap"
                    >
                      <FileCode2 className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Patch .tex</span>
                    </button>
                    {(auditReport.bibtexPatches?.length ?? 0) > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          handleDownloadTextFile(
                            `Patch_BibTeX_${auditReport.folderName.replace(/[^A-Za-z0-9_-]/g, '_')}.bib`,
                            buildBibtexPatchesFile(auditReport),
                            'application/x-bibtex;charset=utf-8'
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 hover:border-slate-600 text-xs font-semibold text-slate-200 cursor-pointer whitespace-nowrap"
                      >
                        <BookMarked className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Patch .bib</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Deterministic Static Checks Summary Strip (tabular-nums) */}
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-4 pt-4 border-t border-slate-800 text-xs">
                  <div>
                    <div className="text-slate-400">{isIt ? 'File analizzati' : 'Files'}</div>
                    <div className="text-base font-bold font-mono text-white tabular-nums">
                      {auditReport.staticSummary.filesAnalyzed}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">{isIt ? 'Parole stimate' : 'Approx. words'}</div>
                    <div className="text-base font-bold font-mono text-white tabular-nums">
                      {auditReport.staticSummary.totalWordsApprox.toLocaleString('it-IT')}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">{isIt ? 'Errori / Critici' : 'Errors'}</div>
                    <div className={`text-base font-bold font-mono tabular-nums ${findingCounts.error > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                      {findingCounts.error}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">{isIt ? 'Superate / Mancanti' : 'Outdated / Missing'}</div>
                    <div className={`text-base font-bold font-mono tabular-nums ${findingCounts.outdated + findingCounts.missing > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                      {findingCounts.outdated + findingCounts.missing}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">{isIt ? 'Fasi → Appendice' : 'Steps → Appendix'}</div>
                    <div className={`text-base font-bold font-mono tabular-nums ${findingCounts.process_bloat > 0 ? 'text-amber-300' : 'text-emerald-400'}`}>
                      {findingCounts.process_bloat}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">{isIt ? 'Formule verificate' : 'Formulas audited'}</div>
                    <div className="text-base font-bold font-mono text-white tabular-nums">
                      {auditReport.formulaAudit?.length ?? 0}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">{isIt ? 'Patch integrate' : 'Resolved'}</div>
                    <div className="text-base font-bold font-mono text-emerald-400 tabular-nums">
                      {findingCounts.resolved}/{findingCounts.total}
                    </div>
                  </div>
                </div>

                {/* Static LaTeX issues highlight if any */}
                {(auditReport.staticSummary.missingInputs.length > 0 ||
                  auditReport.staticSummary.unresolvedRefs.length > 0 ||
                  (auditReport.staticSummary.unresolvedCitations?.length ?? 0) > 0 ||
                  auditReport.staticSummary.unclosedEnvironments.length > 0 ||
                  auditReport.staticSummary.todoMarkersCount > 0) && (
                  <div className="pt-4 border-t border-slate-800/80 text-xs space-y-1.5 text-slate-300">
                    <div className="font-semibold text-white">
                      {isIt ? 'Verifiche statiche LaTeX & Bibliografia (deterministiche)' : 'Deterministic LaTeX & Bibliography checks'}
                    </div>
                    <div className="flex flex-wrap gap-x-5 gap-y-1 font-mono text-[11px] text-slate-400 tabular-nums">
                      <span>\input mancanti: {auditReport.staticSummary.missingInputs.length}</span>
                      <span>\ref non risolti: {auditReport.staticSummary.unresolvedRefs.length}</span>
                      <span>\cite non risolte: {auditReport.staticSummary.unresolvedCitations?.length ?? 0}</span>
                      <span>Ambienti non chiusi: {auditReport.staticSummary.unclosedEnvironments.length}</span>
                      <span>Marcatori TODO/??: {auditReport.staticSummary.todoMarkersCount}</span>
                    </div>
                  </div>
                )}

                {/* 4-Tab Scientific Audit Sub-Navigation */}
                <div className="pt-4 border-t border-slate-800 flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      [
                        'overview',
                        isIt
                          ? `Panoramica & Capitoli (${auditReport.chapterCompleteness?.length ?? 0})`
                          : `Overview & Chapters (${auditReport.chapterCompleteness?.length ?? 0})`
                      ],
                      [
                        'findings',
                        isIt
                          ? `Riscontri & Sintesi Fasi (${findingCounts.total})`
                          : `Findings & Trim Steps (${findingCounts.total})`
                      ],
                      [
                        'formulas',
                        isIt
                          ? `Matrice Formule (${auditReport.formulaAudit?.length ?? 0})`
                          : `Formula Matrix (${auditReport.formulaAudit?.length ?? 0})`
                      ],
                      [
                        'validation_bib',
                        isIt
                          ? `Validazione & Bibliografia (${(auditReport.bibtexPatches?.length ?? 0)} .bib)`
                          : `Validation & Bibliography (${(auditReport.bibtexPatches?.length ?? 0)} .bib)`
                      ]
                    ] as const
                  ).map(([tabId, label]) => (
                    <button
                      key={tabId}
                      type="button"
                      onClick={() => setAuditSubTab(tabId)}
                      className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                        auditSubTab === tabId
                          ? 'bg-emerald-500 text-slate-950'
                          : 'bg-slate-950 border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* SUB-TAB 1: OVERVIEW, CHAPTER COMPLETENESS & ACADEMIC EVALUATION */}
              {auditSubTab === 'overview' && (
                <div className="space-y-6">
                  <ChapterCompletenessPanel
                    items={auditReport.chapterCompleteness || []}
                    lang={lang}
                    copiedId={copiedId}
                    workingFiles={workingFiles}
                    onCopyText={(id, text) => void handleCopyText(id, text)}
                    onOpenFile={(file) => {
                      setActiveFilePath(file);
                      setActiveView('studio');
                    }}
                    onInsertSkeleton={handleInsertChapterSkeleton}
                  />

                  {/* Academic Evaluation Matrix */}
                  {auditReport.evaluationMatrix.length > 0 && (
                    <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
                      <h3 className="text-base font-bold text-white">
                        {isIt ? 'Matrice di Valutazione Accademica' : 'Academic Evaluation Matrix'}
                      </h3>
                      <div className="divide-y divide-slate-800">
                        {auditReport.evaluationMatrix.map((crit) => {
                          const statusColor =
                            crit.status === 'strong'
                              ? 'text-emerald-400'
                              : crit.status === 'acceptable'
                                ? 'text-sky-400'
                                : crit.status === 'needs_revision'
                                  ? 'text-amber-400'
                                  : 'text-rose-400';
                          const statusLabel =
                            crit.status === 'strong'
                              ? isIt
                                ? 'Solido'
                                : 'Strong'
                              : crit.status === 'acceptable'
                                ? isIt
                                  ? 'Adeguato'
                                  : 'Acceptable'
                                : crit.status === 'needs_revision'
                                  ? isIt
                                    ? 'Da revisionare'
                                    : 'Needs revision'
                                  : isIt
                                    ? 'Lacuna critica'
                                    : 'Critical gap';

                          return (
                            <div key={crit.id} className="py-4 first:pt-0 last:pb-0 grid grid-cols-1 lg:grid-cols-12 gap-4">
                              <div className="lg:col-span-3 space-y-1">
                                <div className="text-sm font-semibold text-white">{crit.label}</div>
                                <div className={`text-xs font-semibold ${statusColor}`}>{statusLabel}</div>
                              </div>
                              <div className="lg:col-span-9 space-y-2 text-xs">
                                <p className="text-slate-200 leading-relaxed">{crit.summary}</p>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                                  {crit.strengths.length > 0 && (
                                    <div className="space-y-1">
                                      <div className="font-semibold text-emerald-400">
                                        {isIt ? 'Punti di forza' : 'Strengths'}
                                      </div>
                                      <ul className="space-y-1 text-slate-300 list-disc pl-4">
                                        {crit.strengths.map((s, idx) => (
                                          <li key={idx}>{s}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                  {crit.weaknesses.length > 0 && (
                                    <div className="space-y-1">
                                      <div className="font-semibold text-amber-400">
                                        {isIt ? 'Aspetti da correggere' : 'Areas to improve'}
                                      </div>
                                      <ul className="space-y-1 text-slate-300 list-disc pl-4">
                                        {crit.weaknesses.map((w, idx) => (
                                          <li key={idx}>{w}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Missing Topics Checklist */}
                  {auditReport.missingTopicsChecklist.length > 0 && (
                    <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-3">
                      <h3 className="text-sm font-bold text-white flex items-center gap-2">
                        <ListChecks className="w-4 h-4 text-emerald-400" />
                        <span>{isIt ? 'Checklist Elementi Mancanti da Integrare' : 'Missing Content Checklist'}</span>
                      </h3>
                      <ul className="space-y-2 text-xs text-slate-300 list-disc pl-5">
                        {auditReport.missingTopicsChecklist.map((item, idx) => (
                          <li key={idx} className="leading-relaxed">
                            {item}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* SUB-TAB 2: FINDINGS, PROCESS BLOAT -> APPENDIX & READY LATEX PATCHES */}
              {auditSubTab === 'findings' && (
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-5">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <h3 className="text-base font-bold text-white">
                        {isIt ? 'Riscontri Dettagliati, Sintesi Fasi & Patch LaTeX' : 'Detailed Findings, Operational Trim & LaTeX Patches'}
                      </h3>
                      <p className="text-xs text-slate-400">
                        {isIt
                          ? 'Per le sezioni troppo focalizzate sulle fasi operative ("Fasi → Appendice"), clicca "Sintetizza & Sposta in Appendice" per snellire il capitolo principale e trasferire i dettagli in Appendice in un solo clic.'
                          : 'For operational work-log sections ("Steps → Appendix"), click "Summarize & Move to Appendix" to streamline the main chapter and relocate details in one click.'}
                      </p>
                    </div>

                    {/* Category Segmented Filter */}
                    <div className="flex flex-wrap items-center gap-1 bg-slate-950 border border-slate-800 rounded-lg p-1 text-xs">
                      {(
                        [
                          ['all', isIt ? `Tutti (${findingCounts.total})` : `All (${findingCounts.total})`],
                          ['error', isIt ? `Errori (${findingCounts.error})` : `Errors (${findingCounts.error})`],
                          ['process_bloat', isIt ? `Fasi → App. (${findingCounts.process_bloat})` : `Steps → App. (${findingCounts.process_bloat})`],
                          ['outdated', isIt ? `Superate (${findingCounts.outdated})` : `Outdated (${findingCounts.outdated})`],
                          ['missing', isIt ? `Mancanti (${findingCounts.missing})` : `Missing (${findingCounts.missing})`],
                          ['latex_style', `LaTeX (${findingCounts.latex_style})`]
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setCategoryFilter(id)}
                          className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                            categoryFilter === id
                              ? 'bg-slate-800 text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Secondary filters: Search, Severity, File */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 text-xs">
                    <div className="relative flex-1">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder={isIt ? 'Cerca per sezione, numero, formula, errore o file...' : 'Search findings...'}
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <select
                      value={severityFilter}
                      onChange={(e) => setSeverityFilter(e.target.value as 'all' | ThesisAuditSeverity)}
                      className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200"
                    >
                      <option value="all">{isIt ? 'Tutte le severità' : 'All severities'}</option>
                      <option value="critical">{isIt ? 'Solo Critici' : 'Critical only'}</option>
                      <option value="major">{isIt ? 'Solo Maggiori' : 'Major only'}</option>
                      <option value="minor">{isIt ? 'Solo Minori' : 'Minor only'}</option>
                    </select>
                    <select
                      value={fileFilter}
                      onChange={(e) => setFileFilter(e.target.value)}
                      className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-200"
                    >
                      <option value="all">{isIt ? 'Tutti i file' : 'All files'}</option>
                      {Array.from(new Set(auditReport.findings.map((f) => f.file))).map((file) => (
                        <option key={file} value={file}>
                          {file}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Findings List */}
                  <div className="divide-y divide-slate-800">
                    {filteredFindings.length === 0 ? (
                      <div className="py-10 text-center text-xs text-slate-400">
                        {isIt ? 'Nessun riscontro corrisponde ai filtri selezionati.' : 'No findings match the current filters.'}
                      </div>
                    ) : (
                      filteredFindings.map((finding) => {
                        const isResolved = Boolean(resolvedFindingIds[finding.id]);
                        const isPatchOpen = expandedFindings[finding.id] !== false;
                        const hasAppendixMove = Boolean(finding.patch?.appendixExtractLatex?.trim());
                        const severityColor =
                          finding.severity === 'critical'
                            ? 'text-rose-400'
                            : finding.severity === 'major'
                              ? 'text-amber-400'
                              : 'text-slate-300';
                        const catLabel =
                          finding.category === 'error'
                            ? isIt
                              ? 'Errore'
                              : 'Error'
                            : finding.category === 'process_bloat'
                              ? isIt
                                ? 'Fasi → Appendice'
                                : 'Steps → Appendix'
                              : finding.category === 'outdated'
                                ? isIt
                                  ? 'Sezione superata'
                                  : 'Outdated'
                                : finding.category === 'missing'
                                  ? isIt
                                    ? 'Mancante da integrare'
                                    : 'Missing'
                                  : 'LaTeX & Stile';

                        return (
                          <div key={finding.id} className={`py-5 first:pt-2 last:pb-0 space-y-3 ${isResolved ? 'opacity-70' : ''}`}>
                            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                  <span className={`font-semibold uppercase tracking-wide ${severityColor}`}>
                                    {finding.severity}
                                  </span>
                                  <span className="text-slate-600" aria-hidden="true">·</span>
                                  <span
                                    className={`font-medium ${
                                      finding.category === 'process_bloat' ? 'text-amber-300' : 'text-slate-300'
                                    }`}
                                  >
                                    {catLabel}
                                  </span>
                                  <span className="text-slate-600" aria-hidden="true">·</span>
                                  <button
                                    type="button"
                                    onClick={() => handleJumpToLine(finding.file, finding.lineHint)}
                                    className="font-mono text-emerald-400 hover:underline cursor-pointer tabular-nums"
                                  >
                                    {finding.file}
                                    {finding.lineHint ? `:${finding.lineHint}` : ''}
                                  </button>
                                  {finding.sectionRef && (
                                    <>
                                      <span className="text-slate-600" aria-hidden="true">·</span>
                                      <span className="text-slate-400">{finding.sectionRef}</span>
                                    </>
                                  )}
                                </div>
                                <h4 className="text-sm font-bold text-white">{finding.title}</h4>
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => toggleResolved(finding.id)}
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap ${
                                    isResolved
                                      ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                                      : 'border-slate-800 text-slate-300 hover:border-slate-700'
                                  }`}
                                >
                                  <FileCheck2 className="w-3.5 h-3.5" />
                                  <span>{isResolved ? (isIt ? 'Integrata' : 'Resolved') : isIt ? 'Segna integrata' : 'Mark resolved'}</span>
                                </button>
                              </div>
                            </div>

                            <p className="text-xs text-slate-200 leading-relaxed">{finding.description}</p>

                            {(finding.thesisQuote || finding.referenceEvidence) && (
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                                {finding.thesisQuote && (
                                  <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-1">
                                    <div className="text-[11px] font-semibold text-slate-400">
                                      {isIt ? 'Estratto rilevato nella tesi' : 'Quoted from thesis'}
                                    </div>
                                    <p className="font-mono text-[11px] text-rose-200/90 whitespace-pre-wrap break-words">
                                      {finding.thesisQuote}
                                    </p>
                                  </div>
                                )}
                                {finding.referenceEvidence && (
                                  <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-1">
                                    <div className="text-[11px] font-semibold text-slate-400">
                                      {isIt ? 'Evidenza di riferimento / Ground Truth' : 'Reference evidence'}
                                    </div>
                                    <p className="text-emerald-200/90 leading-relaxed">{finding.referenceEvidence}</p>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Ready-to-Integrate LaTeX Patch Section (with optional 2-part Appendix move) */}
                            {finding.patch && finding.patch.replacementLatex.trim() && (
                              <div className="pt-1 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedFindings((prev) => ({ ...prev, [finding.id]: !isPatchOpen }))
                                    }
                                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400 hover:text-emerald-300 cursor-pointer"
                                  >
                                    {isPatchOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                    <span>
                                      {hasAppendixMove
                                        ? isIt
                                          ? `Sintesi capitolo (${finding.patch.targetFile}) + Spostamento in Appendice (${finding.patch.appendixTargetFile || 'appendice_dettagli_operativi.tex'})`
                                          : `Chapter summary (${finding.patch.targetFile}) + Move to Appendix`
                                        : `${isIt ? 'Patch LaTeX pronta' : 'Ready LaTeX Patch'} · ${finding.patch.targetFile} (${finding.patch.action})`}
                                    </span>
                                  </button>

                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => void handleCopyText(finding.id, finding.patch!.replacementLatex)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-800 hover:border-slate-700 text-xs text-slate-200 cursor-pointer whitespace-nowrap"
                                    >
                                      {copiedId === finding.id ? (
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
                                      onClick={() => handleApplyPatchToEditor(finding)}
                                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap"
                                    >
                                      <Wand2 className="w-3.5 h-3.5" />
                                      <span>
                                        {hasAppendixMove
                                          ? isIt
                                            ? 'Sintetizza & Sposta in Appendice'
                                            : 'Summarize & Move to Appendix'
                                          : isIt
                                            ? 'Applica nell’Editor'
                                            : 'Apply in Editor'}
                                      </span>
                                    </button>
                                  </div>
                                </div>

                                {isPatchOpen && (
                                  <div className="space-y-2.5">
                                    {finding.patch.integrationNote && (
                                      <p className="text-[11px] text-slate-400">{finding.patch.integrationNote}</p>
                                    )}
                                    <div className={hasAppendixMove ? 'grid grid-cols-1 lg:grid-cols-2 gap-3' : ''}>
                                      <div className="space-y-1">
                                        {hasAppendixMove && (
                                          <div className="text-[11px] font-semibold text-emerald-400">
                                            {isIt
                                              ? `Testo sintetico (Risultati) → ${finding.patch.targetFile}`
                                              : `Concise text (Results) → ${finding.patch.targetFile}`}
                                          </div>
                                        )}
                                        <pre className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-xs font-mono text-emerald-200 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                                          {finding.patch.replacementLatex}
                                        </pre>
                                      </div>

                                      {hasAppendixMove && (
                                        <div className="space-y-1">
                                          <div className="text-[11px] font-semibold text-amber-300">
                                            {isIt
                                              ? `Dettagli operativi → ${finding.patch.appendixTargetFile || 'capitoli/appendice_dettagli_operativi.tex'}`
                                              : `Operational details → ${finding.patch.appendixTargetFile || 'capitoli/appendice_dettagli_operativi.tex'}`}
                                          </div>
                                          <pre className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-xs font-mono text-amber-200/95 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                                            {finding.patch.appendixExtractLatex}
                                          </pre>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {/* SUB-TAB 3: FORMULA AUDIT MATRIX */}
              {auditSubTab === 'formulas' && (
                <FormulaAuditMatrixPanel
                  items={auditReport.formulaAudit || []}
                  equationsDetected={auditReport.staticSummary.equationsDetected}
                  lang={lang}
                  copiedId={copiedId}
                  appliedFormulaIds={appliedFormulaIds}
                  onCopyText={(id, text) => void handleCopyText(id, text)}
                  onJumpToLine={handleJumpToLine}
                  onApplyFormulaPatch={handleApplyFormulaPatch}
                />
              )}

              {/* SUB-TAB 4: SCIENTIFIC VALIDATION, CITATIONS & BIBTEX PATCHES */}
              {auditSubTab === 'validation_bib' && (
                <ValidationAndBibPanel
                  staticSummary={auditReport.staticSummary}
                  scientificValidation={auditReport.scientificValidation || []}
                  citationAudit={auditReport.citationAudit || []}
                  bibtexPatches={auditReport.bibtexPatches || []}
                  existingBibKeys={existingBibKeys}
                  lang={lang}
                  copiedId={copiedId}
                  onCopyText={(id, text) => void handleCopyText(id, text)}
                  onJumpToFile={(file) => handleJumpToLine(file, null)}
                  onAppendBibtexEntries={handleAppendBibtexEntries}
                  onDownloadBibFile={() =>
                    handleDownloadTextFile(
                      `Patch_BibTeX_${auditReport.folderName.replace(/[^A-Za-z0-9_-]/g, '_')}.bib`,
                      buildBibtexPatchesFile(auditReport),
                      'application/x-bibtex;charset=utf-8'
                    )
                  }
                />
              )}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* VIEW 2: STUDIO EDITOR LATEX (OVERLEAF-STYLE 3-PANE WORKSPACE)       */}
      {/* =================================================================== */}
      {activeView === 'studio' && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[760px]">
          {/* LEFT PANE: File Tree, Document Outline & Pending Patch Queue */}
          <aside className="lg:col-span-3 border-b lg:border-b-0 lg:border-r border-slate-800 bg-slate-950/70 flex flex-col max-h-[780px]">
            <div className="flex items-center border-b border-slate-800 p-1.5 gap-1 text-xs shrink-0">
              <button
                type="button"
                onClick={() => setSidebarSection('files')}
                className={`flex-1 py-1.5 rounded-md font-medium cursor-pointer ${
                  sidebarSection === 'files' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {isIt ? 'File' : 'Files'}
              </button>
              <button
                type="button"
                onClick={() => setSidebarSection('outline')}
                className={`flex-1 py-1.5 rounded-md font-medium cursor-pointer ${
                  sidebarSection === 'outline' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {isIt ? 'Indice' : 'Outline'}
              </button>
              <button
                type="button"
                onClick={() => setSidebarSection('patches')}
                className={`flex-1 py-1.5 rounded-md font-medium cursor-pointer tabular-nums ${
                  sidebarSection === 'patches' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Patch ({auditReport ? auditReport.findings.filter((f) => !resolvedFindingIds[f.id] && f.patch).length : 0})
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2.5 space-y-1 text-xs">
              {sidebarSection === 'files' && (
                <>
                  {Object.keys(workingFiles).length === 0 ? (
                    <div className="py-8 text-center text-slate-500 px-2">
                      {isIt ? 'Nessun file .tex caricato.' : 'No .tex files loaded.'}
                    </div>
                  ) : (
                    Object.keys(workingFiles)
                      .sort()
                      .map((relPath) => {
                        const active = relPath === activeFilePath;
                        const dirty = modifiedPaths.has(relPath);
                        const isMain = relPath === mainTexPath;
                        return (
                          <div
                            key={relPath}
                            className={`group flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-lg transition-colors ${
                              active ? 'bg-emerald-500/15 text-emerald-300' : 'text-slate-300 hover:bg-slate-900'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setActiveFilePath(relPath);
                                setHighlightedLine(null);
                              }}
                              className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                            >
                              <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-80" />
                              <span className="font-mono text-[11.5px] truncate">{relPath}</span>
                              {dirty && <span className="text-amber-400 font-bold" title="Modificato in bozza">*</span>}
                            </button>
                            {relPath.endsWith('.tex') && (
                              <button
                                type="button"
                                onClick={() => {
                                  setMainTexPath(relPath);
                                  void handleCompileProject(relPath, workingFiles, imageAssets);
                                }}
                                title={isIt ? 'Imposta come Main document da ricompilare' : 'Set as Main document'}
                                className={`text-[10px] font-mono px-1.5 py-0.5 rounded cursor-pointer shrink-0 ${
                                  isMain
                                    ? 'text-emerald-400 font-bold'
                                    : 'text-slate-500 opacity-0 group-hover:opacity-100 hover:text-white'
                                }`}
                              >
                                {isMain ? 'MAIN' : 'Set Main'}
                              </button>
                            )}
                          </div>
                        );
                      })
                  )}
                </>
              )}

              {sidebarSection === 'outline' && (
                <>
                  {outlineItems.length === 0 ? (
                    <div className="py-8 text-center text-slate-500 px-2">
                      {isIt ? 'Nessun capitolo o sezione rilevata.' : 'No sections detected.'}
                    </div>
                  ) : (
                    outlineItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleJumpToLine(item.file, item.line)}
                        style={{ paddingLeft: `${8 + item.level * 12}px` }}
                        className="w-full text-left py-1.5 pr-2 rounded-md hover:bg-slate-900 text-slate-300 hover:text-white flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className={`truncate ${item.level === 0 ? 'font-semibold text-white' : ''}`}>
                          {item.title}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500 shrink-0 tabular-nums">
                          :{item.line}
                        </span>
                      </button>
                    ))
                  )}
                </>
              )}

              {sidebarSection === 'patches' && (
                <>
                  {!auditReport ? (
                    <div className="py-8 text-center text-slate-500 space-y-2 px-2">
                      <p>{isIt ? 'Esegui prima una verifica nella vista Audit.' : 'Run an audit first to see patches.'}</p>
                      <button
                        type="button"
                        onClick={() => setActiveView('audit')}
                        className="text-emerald-400 hover:underline font-medium cursor-pointer"
                      >
                        {isIt ? 'Vai ad Audit & Valutazione' : 'Go to Audit & Evaluation'}
                      </button>
                    </div>
                  ) : (
                    <>
                      {pendingSuggestionsSummary.total > 0 && (
                        <button
                          type="button"
                          onClick={handleApplyAllSuggestions}
                          className="w-full mb-2 inline-flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] cursor-pointer tabular-nums"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>
                            {isIt
                              ? `Applica Tutti (${pendingSuggestionsSummary.total})`
                              : `Apply All (${pendingSuggestionsSummary.total})`}
                          </span>
                        </button>
                      )}
                      {auditReport.findings
                        .filter((f) => f.patch && f.patch.replacementLatex.trim())
                        .map((f) => {
                          const done = Boolean(resolvedFindingIds[f.id]);
                          return (
                            <div
                              key={f.id}
                              className={`p-2.5 rounded-lg border border-slate-800 space-y-1.5 ${
                                done ? 'opacity-55 bg-slate-950/30' : 'bg-slate-900/60'
                              }`}
                            >
                              <div className="text-[11px] font-semibold text-white leading-snug">{f.title}</div>
                              <div className="text-[10px] font-mono text-slate-400 truncate">{f.patch!.targetFile}</div>
                              <button
                                type="button"
                                onClick={() => handleApplyPatchToEditor(f)}
                                className="w-full py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 font-semibold text-[11px] cursor-pointer"
                              >
                                {done ? (isIt ? 'Riapplica Patch' : 'Re-apply Patch') : isIt ? 'Applica ora' : 'Apply now'}
                              </button>
                            </div>
                          );
                        })}
                    </>
                  )}
                </>
              )}
            </div>
          </aside>

          {/* CENTER PANE: Dual-Mode Editor (Visual WYSIWYM | LaTeX Code) */}
          <div
            className={
              expandedStudioPane === 'editor'
                ? 'fixed inset-4 z-50 flex flex-col rounded-xl border border-slate-700 bg-slate-950 shadow-2xl overflow-hidden'
                : 'lg:col-span-5 flex flex-col border-b lg:border-b-0 border-slate-800 max-h-[780px]'
            }
          >
            {/* Editor Mode Switcher Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-800 bg-slate-900/95 shrink-0">
              <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setEditorMode('visual')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-semibold cursor-pointer whitespace-nowrap ${
                    editorMode === 'visual' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Visual Editor</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEditorMode('code')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-semibold cursor-pointer whitespace-nowrap ${
                    editorMode === 'code' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Code2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{isIt ? 'Codice LaTeX' : 'LaTeX Code'}</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={undoStack.length === 0}
                  title={isIt ? 'Annulla ultima patch/modifica' : 'Undo last patch'}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-800 hover:border-slate-700 disabled:opacity-40 text-xs text-slate-300 cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">{isIt ? 'Annulla' : 'Undo'}</span>
                </button>
                {isActiveDirty && (
                  <button
                    type="button"
                    onClick={handleResetActiveFile}
                    title={isIt ? 'Ripristina versione originale' : 'Reset to original'}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-800 hover:border-slate-700 text-xs text-amber-300 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span className="hidden xl:inline">Reset</span>
                  </button>
                )}
                <a
                  href="#open-editor-tab"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={handleOpenEditorInNewTab}
                  title={
                    editorMode === 'visual'
                      ? isIt
                        ? 'Apri Visual Editor / PDF nativo in una nuova scheda'
                        : 'Open Visual Editor / Native PDF in a new tab'
                      : isIt
                        ? 'Apri Codice LaTeX in una nuova scheda'
                        : 'Open LaTeX Code in a new tab'
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-800 hover:border-slate-700 text-xs text-slate-200 hover:text-white cursor-pointer whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="hidden 2xl:inline">{isIt ? 'Nuova scheda' : 'New tab'}</span>
                </a>
                <button
                  type="button"
                  onClick={() => setExpandedStudioPane((p) => (p === 'editor' ? 'none' : 'editor'))}
                  title={
                    expandedStudioPane === 'editor'
                      ? isIt
                        ? 'Riduci schermata (Esc)'
                        : 'Exit fullscreen (Esc)'
                      : isIt
                        ? 'Espandi editor a schermo intero'
                        : 'Expand editor fullscreen'
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-800 hover:border-slate-700 text-xs text-slate-300 hover:text-white cursor-pointer"
                >
                  {expandedStudioPane === 'editor' ? (
                    <Minimize2 className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            {/* Active file sub-bar */}
            <div className="px-3 py-1.5 border-b border-slate-800/70 bg-slate-950 text-[11px] font-mono text-slate-400 flex items-center justify-between gap-2 shrink-0">
              <span className="truncate text-slate-300">
                {activeFilePath || (isIt ? 'Nessun file selezionato' : 'No file selected')}
              </span>
              <span className="shrink-0 tabular-nums">
                {activeLines.length} {isIt ? 'righe' : 'lines'}
                {isActiveDirty ? ` · ${isIt ? 'modificato' : 'edited'}` : ''}
                {highlightedLine ? ` · L${highlightedLine}` : ''}
              </span>
            </div>

            {/* Editor Body */}
            <div className="flex-1 min-h-0 overflow-hidden">
              {!activeFilePath ? (
                <div className="h-full flex flex-col items-center justify-center text-slate-500 gap-2 p-6 text-xs">
                  <BookOpen className="w-7 h-7 text-slate-600" />
                  <span>{isIt ? 'Seleziona un file .tex dalla barra laterale per iniziare.' : 'Select a .tex file from the sidebar.'}</span>
                </div>
              ) : editorMode === 'visual' && activeFilePath.endsWith('.tex') ? (
                <LatexVisualEditor
                  lang={lang}
                  source={activeContent}
                  onChangeSource={(nextLatex) =>
                    setWorkingFiles((prev) => ({ ...prev, [activeFilePath]: nextLatex }))
                  }
                />
              ) : (
                <div className="flex h-full bg-slate-950 overflow-hidden">
                  {/* Line number gutter */}
                  <div
                    aria-hidden="true"
                    className="select-none py-3 px-2.5 text-right font-mono text-[11px] leading-[20px] text-slate-600 bg-slate-950 border-r border-slate-900 overflow-hidden tabular-nums shrink-0"
                  >
                    {activeLines.slice(0, 2500).map((_, idx) => (
                      <div
                        key={idx}
                        className={highlightedLine === idx + 1 ? 'text-emerald-400 font-bold' : ''}
                      >
                        {idx + 1}
                      </div>
                    ))}
                  </div>
                  <textarea
                    ref={codeTextareaRef}
                    value={activeContent}
                    spellCheck={false}
                    onChange={(e) =>
                      setWorkingFiles((prev) => ({ ...prev, [activeFilePath]: e.target.value }))
                    }
                    className="flex-1 h-full bg-slate-950 text-slate-100 font-mono text-xs leading-[20px] p-3 focus:outline-none resize-none overflow-auto whitespace-pre"
                  />
                </div>
              )}
            </div>
          </div>

          {/* RIGHT PANE: Overleaf-Style Recompile & A4 / Native PDF Preview */}
          <div
            className={
              expandedStudioPane === 'preview'
                ? 'fixed inset-4 z-50 flex flex-col rounded-xl border border-slate-700 bg-slate-950 shadow-2xl overflow-hidden'
                : 'lg:col-span-4 max-h-[780px] flex flex-col'
            }
          >
            <LatexA4Preview
              lang={lang}
              compileResult={compileResult}
              isCompiling={isCompiling}
              isFixingWarnings={isFixingWarnings}
              isExpanded={expandedStudioPane === 'preview'}
              resolvedFallbackLatex={workingFiles[mainTexPath] || activeContent}
              imageAssets={imageAssets}
              drivePdfBlobUrl={drivePdfBlobUrl}
              drivePdfName={selectedPdfMeta?.name || null}
              originalPdfLabel={
                sourceMode === 'local_pc'
                  ? isIt
                    ? 'PDF Locale'
                    : 'Local PDF'
                  : isIt
                    ? 'PDF Drive'
                    : 'Drive PDF'
              }
              isLoadingDrivePdf={isLoadingDrivePdf}
              onRecompile={() => void handleCompileProject()}
              onFixAllWarnings={() => void handleFixAllLatexWarnings()}
              warningFixBanner={warningFixBanner}
              onDismissFixBanner={() => setWarningFixBanner(null)}
              onToggleExpand={() => setExpandedStudioPane((p) => (p === 'preview' ? 'none' : 'preview'))}
              onJumpToDiagnostic={handleJumpToDiagnostic}
              onLoadDrivePdf={selectedPdfFileId ? () => void handleLoadDrivePdf() : undefined}
            />
          </div>
        </div>
      )}
    </div>
  );
};
