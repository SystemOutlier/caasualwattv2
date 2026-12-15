import express, { Express, Request, Response } from 'express';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import type {
  AuditInstructionPresetId,
  CompilerCapabilities,
  CompileDiagnostic,
  CompileResult,
  DriveFolderScanResult,
  DriveThesisFile,
  GroundTruthSourceItem,
  LoadedDriveProjectPayload,
  StaticAuditSummary,
  StaticLatexDiagnostic,
  ThesisAuditFocus,
  ThesisAuditReport,
  ThesisFileKind
} from '../types/thesisAudit';

const execFileAsync = promisify(execFile);

const DRIVE_ID_REGEX = /^[A-Za-z0-9_-]{8,120}$/;
const MAX_SCAN_FILES = 250;
const MAX_SCAN_DEPTH = 5;
const MAX_TEXT_FILE_BYTES = 1_500_000; // 1.5 MB per .tex/.bib file
const MAX_PDF_MULTIMODAL_BYTES = 18_000_000; // 18 MB PDF cap for Gemini multimodal
const MAX_IMAGE_ASSET_BYTES = 3_000_000; // 3 MB per image asset for preview

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
  });
}

function extractBearerToken(req: Request): string | null {
  const header = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return null;
  const token = match[1].trim();
  if (token.length < 10 || token.length > 4096 || /\s/.test(token)) return null;
  return token;
}

export function extractDriveFolderId(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (DRIVE_ID_REGEX.test(trimmed)) return trimmed;

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'drive.google.com' && host !== 'docs.google.com') return null;

    const folderMatch = /\/folders\/([A-Za-z0-9_-]{8,120})/.exec(parsed.pathname);
    if (folderMatch?.[1]) return folderMatch[1];

    const idParam = parsed.searchParams.get('id');
    if (idParam && DRIVE_ID_REGEX.test(idParam)) return idParam;
  } catch {
    return null;
  }
  return null;
}

function classifyThesisFile(name: string, mimeType: string): { kind: ThesisFileKind; isEditableText: boolean } {
  const lower = name.toLowerCase();
  if (lower.endsWith('.tex') || lower.endsWith('.ltx')) return { kind: 'tex', isEditableText: true };
  if (lower.endsWith('.bib')) return { kind: 'bib', isEditableText: true };
  if (lower.endsWith('.cls') || lower.endsWith('.sty') || lower.endsWith('.bst')) {
    return { kind: 'style', isEditableText: true };
  }
  if (lower.endsWith('.pdf') || mimeType === 'application/pdf') return { kind: 'pdf', isEditableText: false };
  if (
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.svg') ||
    lower.endsWith('.webp') ||
    mimeType.startsWith('image/')
  ) {
    return { kind: 'image', isEditableText: false };
  }
  return { kind: 'other', isEditableText: false };
}

function sanitizeRelativePath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!normalized || normalized.length > 260) return null;
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg.includes('\0') || /[<>:"|?*]/.test(seg)) {
      return null;
    }
  }
  return segments.join('/');
}

async function listLocalReferenceFiles(): Promise<string[]> {
  const baseDir = path.resolve(process.cwd(), 'tesi_latex');
  if (!fsSync.existsSync(baseDir)) return [];

  const collected: string[] = [];
  const walk = async (dir: string, prefix: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.resolve(dir, entry.name);
      if (!full.startsWith(baseDir + path.sep)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (/\.(tex|bib|pdf|cls|sty)$/i.test(entry.name)) {
        collected.push(rel);
      }
    }
  };
  await walk(baseDir, '');
  return collected.sort();
}

const DEFAULT_CANONICAL_RESULT_DATASETS = new Set<string>([
  'ncas_frozen_heldout_summary.json',
  'ncas_gen_scm_continuous_all_qwen35_4b.json',
  'ncas_gen_smt_constraints_all_qwen35_4b.json',
  'mudilab_paired_summary.json'
]);

async function listAvailableGroundTruthSources(): Promise<GroundTruthSourceItem[]> {
  const sources: GroundTruthSourceItem[] = [];
  const tesiDir = path.resolve(process.cwd(), 'tesi_latex');
  const docsDir = path.resolve(process.cwd(), 'docs');
  const docsResultsDir = path.resolve(docsDir, 'results');

  // 1. Local reference thesis (tesi_latex/)
  const mainTexPath = path.resolve(tesiDir, 'main_tesi.tex');
  if (mainTexPath.startsWith(tesiDir + path.sep) && fsSync.existsSync(mainTexPath)) {
    const stat = await fs.stat(mainTexPath).catch(() => null);
    sources.push({
      id: 'thesis_ref:main_tesi',
      label: 'Abstract & struttura main_tesi.tex',
      relativePath: 'tesi_latex/main_tesi.tex',
      group: 'thesis_ref',
      sizeBytes: stat?.size ?? 0,
      defaultSelected: true
    });
  }

  const capDir = path.resolve(tesiDir, 'capitoli');
  if (capDir.startsWith(tesiDir + path.sep) && fsSync.existsSync(capDir)) {
    const capFiles = (await fs.readdir(capDir).catch(() => [])).filter((f) => f.endsWith('.tex')).sort();
    if (capFiles.length > 0) {
      let totalSize = 0;
      for (const f of capFiles) {
        const full = path.resolve(capDir, f);
        if (!full.startsWith(capDir + path.sep)) continue;
        const st = await fs.stat(full).catch(() => null);
        totalSize += st?.size ?? 0;
      }
      sources.push({
        id: 'thesis_ref:capitoli',
        label: `Inventario capitoli locali (${capFiles.length} file .tex)`,
        relativePath: 'tesi_latex/capitoli/*.tex',
        group: 'thesis_ref',
        sizeBytes: totalSize,
        defaultSelected: true
      });
    }
  }

  // 2. Experimental datasets in docs/results/ (.json & .csv)
  if (fsSync.existsSync(docsResultsDir)) {
    const entries = await fs.readdir(docsResultsDir, { withFileTypes: true }).catch(() => []);
    const datasetFiles = entries
      .filter((e) => e.isFile() && /\.(json|csv)$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => {
        const aDef = DEFAULT_CANONICAL_RESULT_DATASETS.has(a) ? 0 : 1;
        const bDef = DEFAULT_CANONICAL_RESULT_DATASETS.has(b) ? 0 : 1;
        if (aDef !== bDef) return aDef - bDef;
        return a.localeCompare(b);
      });

    for (const fileName of datasetFiles) {
      const full = path.resolve(docsResultsDir, fileName);
      if (!full.startsWith(docsResultsDir + path.sep)) continue;
      const st = await fs.stat(full).catch(() => null);
      sources.push({
        id: `dataset:${fileName}`,
        label: fileName,
        relativePath: `docs/results/${fileName}`,
        group: 'dataset',
        sizeBytes: st?.size ?? 0,
        defaultSelected: DEFAULT_CANONICAL_RESULT_DATASETS.has(fileName)
      });
    }
  }

  // 3. Methodological & reference documentation in docs/ (.md & .tex)
  if (fsSync.existsSync(docsDir)) {
    const entries = await fs.readdir(docsDir, { withFileTypes: true }).catch(() => []);
    const docFiles = entries
      .filter((e) => e.isFile() && /\.(md|tex)$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));

    for (const fileName of docFiles) {
      const full = path.resolve(docsDir, fileName);
      if (!full.startsWith(docsDir + path.sep)) continue;
      const st = await fs.stat(full).catch(() => null);
      sources.push({
        id: `doc:${fileName}`,
        label: fileName,
        relativePath: `docs/${fileName}`,
        group: 'documentation',
        sizeBytes: st?.size ?? 0,
        defaultSelected: false
      });
    }
  }

  return sources;
}

let cachedCompiler: CompilerCapabilities | null = null;

async function detectHostCompilerCapabilities(): Promise<CompilerCapabilities> {
  const [localThesisFiles, groundTruthSources] = await Promise.all([
    listLocalReferenceFiles(),
    listAvailableGroundTruthSources()
  ]);
  const localResultDatasetsCount = groundTruthSources.filter((s) => s.group === 'dataset').length;

  if (cachedCompiler) {
    return {
      ...cachedCompiler,
      localThesisFilesCount: localThesisFiles.length,
      localResultDatasetsCount,
      localReferenceFiles: localThesisFiles,
      groundTruthSources
    };
  }

  const candidates: Array<'pdflatex' | 'xelatex' | 'latexmk' | 'tectonic'> = [
    'pdflatex',
    'latexmk',
    'xelatex',
    'tectonic'
  ];

  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ['--version'], {
        timeout: 2500,
        maxBuffer: 64 * 1024
      });
      const firstLine = String(stdout || '').split(/\r?\n/)[0]?.trim() || bin;
      cachedCompiler = {
        nativeCompilerAvailable: true,
        compilerName: bin,
        compilerVersion: firstLine,
        localThesisFilesCount: localThesisFiles.length,
        localResultDatasetsCount,
        localReferenceFiles: localThesisFiles,
        groundTruthSources
      };
      return cachedCompiler;
    } catch {
      // Try next binary
    }
  }

  cachedCompiler = {
    nativeCompilerAvailable: false,
    compilerName: null,
    compilerVersion: null,
    localThesisFilesCount: localThesisFiles.length,
    localResultDatasetsCount,
    localReferenceFiles: localThesisFiles,
    groundTruthSources
  };
  return cachedCompiler;
}

async function driveJsonFetch<T>(url: string, accessToken: string): Promise<{ ok: true; data: T } | { ok: false; status: number; message: string }> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20_000)
  });

  if (!res.ok) {
    let message = `Google Drive API error (HTTP ${res.status})`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) message = errJson.error.message;
    } catch {
      // ignore json parse error
    }
    return { ok: false, status: res.status, message };
  }

  const data = (await res.json()) as T;
  return { ok: true, data };
}

interface RawDriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
}

async function scanDriveFolderRecursive(
  folderId: string,
  accessToken: string,
  localRefs: string[]
): Promise<{
  ok: true;
  folderName: string;
  folderUrl: string;
  files: DriveThesisFile[];
  truncated: boolean;
} | { ok: false; status: number; message: string }> {
  const folderMetaUrl =
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}` +
    `?fields=id,name,mimeType,webViewLink&supportsAllDrives=true`;
  const folderMeta = await driveJsonFetch<{ id: string; name: string; mimeType: string; webViewLink?: string }>(
    folderMetaUrl,
    accessToken
  );
  if (!folderMeta.ok) return folderMeta;

  if (folderMeta.data.mimeType !== 'application/vnd.google-apps.folder') {
    return {
      ok: false,
      status: 400,
      message: 'The provided Google Drive link points to a file rather than a folder.'
    };
  }

  const localRefByBasename = new Map<string, string>();
  for (const ref of localRefs) {
    localRefByBasename.set(path.posix.basename(ref).toLowerCase(), ref);
  }

  const files: DriveThesisFile[] = [];
  let truncated = false;

  const visitFolder = async (currentId: string, prefix: string, depth: number): Promise<{ ok: true } | { ok: false; status: number; message: string }> => {
    if (depth > MAX_SCAN_DEPTH || files.length >= MAX_SCAN_FILES) {
      truncated = true;
      return { ok: true };
    }

    let pageToken: string | undefined;
    do {
      const query = `'${currentId}' in parents and trashed = false`;
      const params = new URLSearchParams({
        q: query,
        fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink)',
        pageSize: '100',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        orderBy: 'folder,name'
      });
      if (pageToken) params.set('pageToken', pageToken);

      const listRes = await driveJsonFetch<{ nextPageToken?: string; files?: RawDriveFileItem[] }>(
        `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
        accessToken
      );
      if (!listRes.ok) return listRes;

      const items = listRes.data.files || [];
      for (const item of items) {
        if (files.length >= MAX_SCAN_FILES) {
          truncated = true;
          return { ok: true };
        }
        const safeName = item.name.replace(/[\\/]/g, '_');
        const relPath = prefix ? `${prefix}/${safeName}` : safeName;

        if (item.mimeType === 'application/vnd.google-apps.folder') {
          const sub = await visitFolder(item.id, relPath, depth + 1);
          if (!sub.ok) return sub;
          continue;
        }

        const { kind, isEditableText } = classifyThesisFile(item.name, item.mimeType);
        const sizeNum = item.size ? Number(item.size) : null;
        const localMatch =
          localRefs.find((r) => r.toLowerCase() === relPath.toLowerCase()) ||
          localRefByBasename.get(item.name.toLowerCase()) ||
          null;

        files.push({
          id: item.id,
          name: item.name,
          relativePath: relPath,
          mimeType: item.mimeType,
          sizeBytes: Number.isFinite(sizeNum) ? sizeNum : null,
          modifiedTime: item.modifiedTime || null,
          webViewLink: item.webViewLink || `https://drive.google.com/file/d/${item.id}/view`,
          kind,
          isEditableText,
          localMatchPath: localMatch
        });
      }

      pageToken = listRes.data.nextPageToken;
    } while (pageToken);

    return { ok: true };
  };

  const walkRes = await visitFolder(folderId, '', 0);
  if (!walkRes.ok) return walkRes;

  return {
    ok: true,
    folderName: folderMeta.data.name,
    folderUrl: folderMeta.data.webViewLink || `https://drive.google.com/drive/folders/${folderId}`,
    files,
    truncated
  };
}

function chooseSuggestedMainTex(files: DriveThesisFile[], textContents?: Record<string, string>): string | null {
  const texFiles = files.filter((f) => f.kind === 'tex');
  if (texFiles.length === 0) return null;

  if (textContents) {
    for (const tf of texFiles) {
      const content = textContents[tf.relativePath] || '';
      if (/\\documentclass\b/.test(content) && /\\begin\{document\}/.test(content)) {
        return tf.relativePath;
      }
    }
  }

  const prioritized = texFiles.find((f) =>
    /^(main(_tesi)?|tesi|thesis|root|index)\.tex$/i.test(f.name)
  );
  if (prioritized) return prioritized.relativePath;

  const topLevel = texFiles.find((f) => !f.relativePath.includes('/'));
  return topLevel ? topLevel.relativePath : texFiles[0].relativePath;
}

async function downloadDriveFileBuffer(
  fileId: string,
  accessToken: string,
  maxBytes: number
): Promise<{ ok: true; buffer: Buffer; contentType: string } | { ok: false; status: number; message: string }> {
  if (!DRIVE_ID_REGEX.test(fileId)) {
    return { ok: false, status: 400, message: 'Invalid Google Drive file ID.' };
  }
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(30_000)
  });

  if (!res.ok) {
    let message = `Drive download failed (HTTP ${res.status})`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) message = errJson.error.message;
    } catch {
      // ignore
    }
    return { ok: false, status: res.status, message };
  }

  const contentLength = Number(res.headers.get('content-length') || '0');
  if (contentLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      message: `File exceeds maximum allowed size (${Math.round(maxBytes / 1_000_000)} MB).`
    };
  }

  const arrayBuf = await res.arrayBuffer();
  if (arrayBuf.byteLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      message: `File exceeds maximum allowed size (${Math.round(maxBytes / 1_000_000)} MB).`
    };
  }

  return {
    ok: true,
    buffer: Buffer.from(arrayBuf),
    contentType: res.headers.get('content-type') || 'application/octet-stream'
  };
}

function stripLatexComments(line: string): string {
  let out = '';
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '%' && (i === 0 || line[i - 1] !== '\\')) {
      break;
    }
    out += line[i];
  }
  return out;
}

export function runStaticLatexAnalysis(
  texFiles: Array<{ relativePath: string; content: string }>,
  allKnownPaths: string[]
): StaticAuditSummary {
  const diagnostics: StaticLatexDiagnostic[] = [];
  const labels = new Set<string>();
  const refs: Array<{ key: string; file: string; line: number }> = [];
  const bibKeys = new Set<string>();
  const citations: Array<{ key: string; file: string; line: number }> = [];
  const chaptersDetected: string[] = [];
  const missingInputs: string[] = [];
  const unclosedEnvironments: string[] = [];

  const knownLowerSet = new Set(allKnownPaths.map((p) => p.toLowerCase()));
  const knownTexLowerSet = new Set(texFiles.map((f) => f.relativePath.toLowerCase()));
  let totalLines = 0;
  let totalWordsApprox = 0;
  let todoMarkersCount = 0;
  let equationsDetected = 0;
  let diagIdx = 0;

  const pushDiag = (
    file: string,
    line: number | null,
    severity: 'error' | 'warning' | 'info',
    code: string,
    message: string
  ) => {
    diagnostics.push({ id: `st-${++diagIdx}`, file, line, severity, code, message });
  };

  // First pass: harvest all BibTeX keys from .bib files
  for (const tf of texFiles) {
    if (!tf.relativePath.toLowerCase().endsWith('.bib')) continue;
    for (const m of tf.content.matchAll(/@[a-zA-Z]+\s*\{\s*([^,\s}]+)\s*,/g)) {
      bibKeys.add(m[1].trim());
    }
  }

  for (const tf of texFiles) {
    const isBibFile = tf.relativePath.toLowerCase().endsWith('.bib');
    const lines = tf.content.split(/\r?\n/);
    totalLines += lines.length;
    if (isBibFile) continue;

    const envStack: Array<{ name: string; line: number }> = [];

    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1;
      const rawLine = lines[i];
      const clean = stripLatexComments(rawLine);

      // Approximate word count outside pure commands
      const plainWords = clean
        .replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, ' ')
        .replace(/[{}[\]$\\]/g, ' ')
        .trim();
      if (plainWords) {
        totalWordsApprox += plainWords.split(/\s+/).filter(Boolean).length;
      }

      // Collect \chapter and top-level \section headings for structural completeness check
      const chapterM = /\\(chapter|section)\*?(?:\[[^\]]*\])?\{([^}]+)\}/.exec(clean);
      if (chapterM?.[2]) {
        const prefix = chapterM[1] === 'chapter' ? 'CAP' : 'SEC';
        chaptersDetected.push(`[${prefix}] ${chapterM[2].trim()} (${tf.relativePath}:${lineNo})`);
      }

      // Count display math equations
      if (/\\begin\{(equation|align|gather|multline)\*?\}/.test(clean) || /\\\[/.test(clean)) {
        equationsDetected++;
      }

      // Collect inline \bibitem{key} definitions (for thebibliography environments)
      for (const m of clean.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
        bibKeys.add(m[1].trim());
      }

      // Collect \cite{...}, \citep{...}, \citet{...}, \autocite{...}, \textcite{...}
      for (const m of clean.matchAll(/\\(?:auto|text|parenc|foot|full)?cite[pt]?\*?(?:\[[^\]]*\])*\{([^}]+)\}/g)) {
        const rawKeys = m[1].split(',');
        for (const k of rawKeys) {
          const trimmedKey = k.trim();
          if (trimmedKey) citations.push({ key: trimmedKey, file: tf.relativePath, line: lineNo });
        }
      }

      // TODO / FIXME / placeholder markers
      if (/\b(TODO|FIXME|TBD|XXX)\b|\?\?/.test(rawLine)) {
        todoMarkersCount++;
        pushDiag(
          tf.relativePath,
          lineNo,
          'warning',
          'PLACEHOLDER_MARKER',
          `Marcatore incompleto rilevato (TODO/FIXME/??): "${rawLine.trim().slice(0, 90)}"`
        );
      }

      // Collect \label{...}
      for (const m of clean.matchAll(/\\label\{([^}]+)\}/g)) {
        labels.add(m[1].trim());
      }

      // Collect \ref{...}, \eqref{...}, \pageref{...}
      for (const m of clean.matchAll(/\\(?:eq|page|auto|c|C)?ref\{([^}]+)\}/g)) {
        refs.push({ key: m[1].trim(), file: tf.relativePath, line: lineNo });
      }

      // Check \input{...} / \include{...}
      for (const m of clean.matchAll(/\\(?:input|include)\{([^}]+)\}/g)) {
        const targetRaw = m[1].trim();
        const candidate1 = targetRaw.endsWith('.tex') ? targetRaw : `${targetRaw}.tex`;
        const baseDir = path.posix.dirname(tf.relativePath);
        const candidate2 = baseDir === '.' ? candidate1 : `${baseDir}/${candidate1}`;

        const exists =
          knownTexLowerSet.has(candidate1.toLowerCase()) ||
          knownTexLowerSet.has(candidate2.toLowerCase()) ||
          knownLowerSet.has(candidate1.toLowerCase()) ||
          knownLowerSet.has(candidate2.toLowerCase()) ||
          texFiles.some((f) => f.relativePath.toLowerCase().endsWith(`/${path.posix.basename(candidate1).toLowerCase()}`));

        if (!exists) {
          missingInputs.push(`${tf.relativePath}:${lineNo} -> ${targetRaw}`);
          pushDiag(
            tf.relativePath,
            lineNo,
            'error',
            'MISSING_INPUT',
            `File incluso non trovato nella cartella progetto: \\input{${targetRaw}}`
          );
        }
      }

      // Environment matching (\begin{...} / \end{...})
      for (const m of clean.matchAll(/\\(begin|end)\{([a-zA-Z0-9*]+)\}/g)) {
        const kind = m[1];
        const envName = m[2];
        if (kind === 'begin') {
          envStack.push({ name: envName, line: lineNo });
        } else {
          const top = envStack[envStack.length - 1];
          if (!top) {
            pushDiag(
              tf.relativePath,
              lineNo,
              'error',
              'UNMATCHED_END',
              `\\end{${envName}} senza corrispondente \\begin{${envName}}`
            );
          } else if (top.name !== envName) {
            pushDiag(
              tf.relativePath,
              lineNo,
              'error',
              'MISMATCHED_ENV',
              `Ambiente chiuso \\end{${envName}} non corrisponde a \\begin{${top.name}} aperto alla riga ${top.line}`
            );
            envStack.pop();
          } else {
            envStack.pop();
          }
        }
      }
    }

    for (const remaining of envStack) {
      unclosedEnvironments.push(`${tf.relativePath}:${remaining.line} (${remaining.name})`);
      pushDiag(
        tf.relativePath,
        remaining.line,
        'error',
        'UNCLOSED_ENV',
        `Ambiente \\begin{${remaining.name}} non chiuso prima della fine del file`
      );
    }
  }

  const unresolvedRefsSet = new Set<string>();
  for (const r of refs) {
    if (!labels.has(r.key)) {
      unresolvedRefsSet.add(r.key);
      pushDiag(
        r.file,
        r.line,
        'warning',
        'UNRESOLVED_REF',
        `Riferimento incrociato non risolto: \\ref{${r.key}} (nessuna \\label corrispondente nei file caricati)`
      );
    }
  }

  const unresolvedCitationsSet = new Set<string>();
  for (const c of citations) {
    if (!bibKeys.has(c.key)) {
      unresolvedCitationsSet.add(c.key);
      pushDiag(
        c.file,
        c.line,
        'warning',
        'UNRESOLVED_CITE',
        `Chiave bibliografica non risolta: \\cite{${c.key}} (assente nei file .bib / \\bibitem caricati)`
      );
    }
  }

  return {
    filesAnalyzed: texFiles.length,
    totalLines,
    totalWordsApprox,
    labelsDefined: labels.size,
    refsChecked: refs.length,
    unresolvedRefs: Array.from(unresolvedRefsSet),
    missingInputs,
    unclosedEnvironments,
    todoMarkersCount,
    equationsDetected,
    bibKeysDefined: bibKeys.size,
    citationsUsed: citations.length,
    unresolvedCitations: Array.from(unresolvedCitationsSet),
    chaptersDetected: chaptersDetected.slice(0, 80),
    diagnostics: diagnostics.slice(0, 120)
  };
}

function compactJsonForGroundTruth(raw: string, maxChars: number): string {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const compact: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (
          (k === 'runs' ||
            k === 'records' ||
            k === 'samples' ||
            k === 'per_query' ||
            k === 'items' ||
            k === 'rows' ||
            k === 'telemetry') &&
          Array.isArray(v) &&
          v.length > 6
        ) {
          compact[`${k}_count`] = v.length;
          compact[`${k}_sample`] = v.slice(0, 2);
        } else {
          compact[k] = v;
        }
      }
      return JSON.stringify(compact, null, 2).slice(0, maxChars);
    }
    return JSON.stringify(parsed, null, 2).slice(0, maxChars);
  } catch {
    return raw.slice(0, maxChars);
  }
}

async function buildLocalWorkspaceGroundTruth(
  selectedIds?: string[] | null,
  customFiles?: Array<{ name: string; content: string }>
): Promise<{ digestText: string; highlights: string[] }> {
  const highlights: string[] = [];
  const chunks: string[] = [];

  const catalog = await listAvailableGroundTruthSources();
  const catalogById = new Map<string, GroundTruthSourceItem>(catalog.map((item) => [item.id, item]));

  const activeIds: string[] = Array.isArray(selectedIds)
    ? Array.from(new Set(selectedIds.filter((id) => catalogById.has(id))))
    : catalog.filter((item) => item.defaultSelected).map((item) => item.id);

  const tesiDir = path.resolve(process.cwd(), 'tesi_latex');
  const docsDir = path.resolve(process.cwd(), 'docs');
  const docsResultsDir = path.resolve(docsDir, 'results');

  let remainingChars = 36_000;
  const pushChunk = (header: string, body: string, highlight?: string) => {
    const trimmedBody = body.trim();
    if (!trimmedBody || remainingChars <= 200) return;
    const allowedBody = trimmedBody.slice(0, Math.max(0, remainingChars - header.length - 8));
    if (!allowedBody) return;
    const block = `${header}\n${allowedBody}`;
    chunks.push(block);
    remainingChars -= block.length + 2;
    if (highlight) highlights.push(highlight);
  };

  for (const id of activeIds) {
    if (remainingChars <= 200) break;
    const source = catalogById.get(id);
    if (!source) continue;

    if (id === 'thesis_ref:main_tesi') {
      const mainTexPath = path.resolve(tesiDir, 'main_tesi.tex');
      if (mainTexPath.startsWith(tesiDir + path.sep) && fsSync.existsSync(mainTexPath)) {
        const mainContent = await fs.readFile(mainTexPath, 'utf8').catch(() => '');
        const abstractMatch = /\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/.exec(mainContent);
        if (abstractMatch?.[1]) {
          pushChunk(
            '### Abstract di riferimento locale (tesi_latex/main_tesi.tex)',
            abstractMatch[1].slice(0, 4000),
            'Abstract canonico tesi_latex/main_tesi.tex'
          );
        }
        const inputs = Array.from(mainContent.matchAll(/\\input\{([^}]+)\}/g)).map((m) => m[1]);
        if (inputs.length > 0) {
          pushChunk(
            '### Struttura capitoli locali inclusi in main_tesi.tex',
            `- ${inputs.join('\n- ')}`
          );
        }
      }
      continue;
    }

    if (id === 'thesis_ref:capitoli') {
      const capDir = path.resolve(tesiDir, 'capitoli');
      if (capDir.startsWith(tesiDir + path.sep) && fsSync.existsSync(capDir)) {
        const capFiles = (await fs.readdir(capDir).catch(() => [])).filter((f) => f.endsWith('.tex')).sort();
        const chapterSummaries: string[] = [];
        for (const file of capFiles) {
          const full = path.resolve(capDir, file);
          if (!full.startsWith(capDir + path.sep)) continue;
          const content = await fs.readFile(full, 'utf8').catch(() => '');
          const headings = Array.from(content.matchAll(/\\(?:chapter|section)\*?\{([^}]+)\}/g))
            .slice(0, 14)
            .map((m) => m[1]);
          chapterSummaries.push(`- ${file}: ${headings.join(' | ') || '(tabelle/definizioni)'}`);
        }
        if (chapterSummaries.length > 0) {
          pushChunk(
            '### Inventario Capitoli e Sezioni Locali (tesi_latex/capitoli)',
            chapterSummaries.join('\n').slice(0, 5000),
            `${capFiles.length} file capitoli/tabelle in tesi_latex/capitoli`
          );
        }
      }
      continue;
    }

    if (source.group === 'dataset' && id.startsWith('dataset:')) {
      const fileName = id.slice('dataset:'.length);
      const full = path.resolve(docsResultsDir, fileName);
      if (!full.startsWith(docsResultsDir + path.sep) || !fsSync.existsSync(full)) continue;
      const raw = await fs.readFile(full, 'utf8').catch(() => '');
      if (!raw.trim()) continue;
      const formatted = fileName.toLowerCase().endsWith('.json')
        ? compactJsonForGroundTruth(raw, 4500)
        : raw.slice(0, 4500);
      pushChunk(
        `### Dataset Certificato Locale: docs/results/${fileName}`,
        formatted,
        `Dataset ${fileName}`
      );
      continue;
    }

    if (source.group === 'documentation' && id.startsWith('doc:')) {
      const fileName = id.slice('doc:'.length);
      const full = path.resolve(docsDir, fileName);
      if (!full.startsWith(docsDir + path.sep) || !fsSync.existsSync(full)) continue;
      const raw = await fs.readFile(full, 'utf8').catch(() => '');
      if (!raw.trim()) continue;
      pushChunk(
        `### Documentazione di Riferimento Locale: docs/${fileName}`,
        raw.slice(0, 5500),
        `Doc ${fileName}`
      );
    }
  }

  // Optional user-uploaded custom Ground Truth files from PC
  const safeCustomFiles = Array.isArray(customFiles) ? customFiles.slice(0, 8) : [];
  for (const cf of safeCustomFiles) {
    if (remainingChars <= 200) break;
    const safeName = sanitizeRelativePath(String(cf.name || 'custom_gt.txt')) || 'custom_gt.txt';
    const rawContent = typeof cf.content === 'string' ? cf.content : '';
    if (!rawContent.trim()) continue;
    const formatted = safeName.toLowerCase().endsWith('.json')
      ? compactJsonForGroundTruth(rawContent, 5500)
      : rawContent.slice(0, 5500);
    pushChunk(
      `### Fonte Ground Truth Personalizzata (PC): ${safeName}`,
      formatted,
      `GT PC: ${safeName}`
    );
  }

  return {
    digestText: chunks.join('\n\n'),
    highlights
  };
}

function resolveMultiFileLatex(
  mainFile: string,
  files: Record<string, string>
): { resolvedLatex: string; filesIncluded: string[]; diagnostics: CompileDiagnostic[] } {
  const diagnostics: CompileDiagnostic[] = [];
  const filesIncluded: string[] = [];
  const fileEntries = Object.entries(files);

  const findFileKey = (rawTarget: string, currentFile: string): string | null => {
    const targetWithExt = rawTarget.endsWith('.tex') ? rawTarget : `${rawTarget}.tex`;
    const currentDir = path.posix.dirname(currentFile);
    const relativeCandidate = currentDir === '.' ? targetWithExt : `${currentDir}/${targetWithExt}`;

    const direct =
      fileEntries.find(([k]) => k.toLowerCase() === targetWithExt.toLowerCase()) ||
      fileEntries.find(([k]) => k.toLowerCase() === relativeCandidate.toLowerCase()) ||
      fileEntries.find(([k]) => k.toLowerCase().endsWith(`/${path.posix.basename(targetWithExt).toLowerCase()}`));
    return direct ? direct[0] : null;
  };

  const visit = (fileKey: string, stack: Set<string>): string => {
    if (stack.has(fileKey)) {
      diagnostics.push({
        file: fileKey,
        line: null,
        severity: 'error',
        message: `Rilevato ciclo ricorsivo di inclusione \\input su ${fileKey}`
      });
      return `% [Cycle detected: ${fileKey}]`;
    }
    const content = files[fileKey];
    if (typeof content !== 'string') return '';

    if (!filesIncluded.includes(fileKey)) filesIncluded.push(fileKey);
    const nextStack = new Set(stack);
    nextStack.add(fileKey);

    const lines = content.split(/\r?\n/);
    const outLines: string[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const clean = stripLatexComments(line);
      const inputMatch = /^\s*\\(?:input|include)\{([^}]+)\}\s*$/.exec(clean);
      if (inputMatch?.[1]) {
        const targetKey = findFileKey(inputMatch[1].trim(), fileKey);
        if (targetKey) {
          outLines.push(`% >>> BEGIN INPUT ${targetKey}`);
          outLines.push(visit(targetKey, nextStack));
          outLines.push(`% <<< END INPUT ${targetKey}`);
        } else {
          diagnostics.push({
            file: fileKey,
            line: i + 1,
            severity: 'error',
            message: `Impossibile risolvere \\input{${inputMatch[1].trim()}} nei file caricati.`
          });
          outLines.push(line);
        }
      } else {
        outLines.push(line);
      }
    }
    return outLines.join('\n');
  };

  const resolvedLatex = visit(mainFile, new Set());
  return { resolvedLatex, filesIncluded, diagnostics };
}

function parsePdflatexLog(
  logText: string,
  defaultFile: string,
  knownProjectFiles: string[] = []
): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const seen = new Set<string>();
  const lines = logText.split(/\r?\n/);

  const projectFilesNorm = knownProjectFiles.map((k) => ({
    orig: k,
    norm: k.replace(/\\/g, '/').toLowerCase(),
    base: path.posix.basename(k.replace(/\\/g, '/')).toLowerCase()
  }));

  const matchProjectFile = (rawPath: string): string | null => {
    const cleaned = rawPath
      .replace(/^["']+/, '')
      .replace(/["']+$/, '')
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .trim()
      .toLowerCase();
    if (!cleaned || !/\.(tex|bib|cls|sty|ltx)$/i.test(cleaned)) return null;
    const exact = projectFilesNorm.find((p) => p.norm === cleaned);
    if (exact) return exact.orig;
    const suffix = projectFilesNorm.find((p) => cleaned.endsWith('/' + p.norm) || p.norm.endsWith('/' + cleaned));
    if (suffix) return suffix.orig;
    const base = path.posix.basename(cleaned);
    const byBase = projectFilesNorm.filter((p) => p.base === base);
    if (byBase.length === 1) return byBase[0].orig;
    return null;
  };

  // Track TeX open-file stack from (...) tokens in pdflatex stdout
  const fileStack: Array<string | null> = [];
  const currentProjectFile = (): string => {
    for (let k = fileStack.length - 1; k >= 0; k--) {
      if (fileStack[k]) return fileStack[k]!;
    }
    return defaultFile;
  };

  const updateFileStackFromLine = (line: string) => {
    // Skip warning / error / box diagnostic lines so prose parens don't skew the TeX file stack
    if (
      /^(?:! |LaTeX |Package |Class |Overfull |Underfull |l\.\d+\b|\[|\s*\[\])/.test(line)
    ) {
      return;
    }
    let idx = 0;
    while (idx < line.length) {
      const ch = line[idx];
      if (ch === '(') {
        const rest = line.slice(idx + 1);
        const pathMatch = /^("[^"]+"|[^\s()]+)/.exec(rest);
        const token = pathMatch?.[1] || '';
        const matched = matchProjectFile(token);
        fileStack.push(matched);
        idx += 1 + token.length;
      } else if (ch === ')') {
        if (fileStack.length > 0) fileStack.pop();
        idx += 1;
      } else {
        idx += 1;
      }
    }
  };

  const cleanTexBoxExcerpt = (raw: string): string =>
    raw
      .replace(/^\s*\[\]/, '')
      .replace(/\\[A-Z0-9]+\/[a-zA-Z0-9_-]+\/[a-z]+\/[a-z]+\/[0-9.]+(?:\s+)?/g, ' ')
      .replace(/\$+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 95);

  const pushUnique = (diag: CompileDiagnostic) => {
    const key = `${diag.severity}|${diag.file}|${diag.line ?? ''}|${diag.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push(diag);
  };

  const summaryOnlyDiags: CompileDiagnostic[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const activeFile = currentProjectFile();

    if (line.startsWith('! ')) {
      let lineNum: number | null = null;
      for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
        const lMatch = /^l\.(\d+)\b/.exec(lines[j]);
        if (lMatch) {
          lineNum = Number(lMatch[1]);
          break;
        }
      }
      pushUnique({
        file: activeFile,
        line: lineNum,
        severity: 'error',
        message: line.slice(2).trim()
      });
    } else if (
      /^LaTeX(?: Font)? Warning:/i.test(line) ||
      /^Package .* Warning:/i.test(line) ||
      /^Class .* Warning:/i.test(line)
    ) {
      let msg = line.trim();
      // Merge wrapped continuation lines (up to 3 indented lines)
      let look = i + 1;
      while (
        look < lines.length &&
        look <= i + 3 &&
        (/^\s{2,}\S/.test(lines[look]) || /^\([a-zA-Z0-9_-]+\)\s+/.test(lines[look])) &&
        !lines[look].trim().startsWith('(./') &&
        !/^(?:LaTeX|Package|Class|Overfull|Underfull|! )/.test(lines[look].trim())
      ) {
        msg = `${msg} ${lines[look].trim()}`;
        look++;
      }
      const lineMatch = /on input line (\d+)/i.exec(msg);
      const isPureSummary =
        /LaTeX Warning:\s*(?:There were undefined references|There were multiply-defined labels|Label\(s\) may have changed)/i.test(
          msg
        );
      const diagObj: CompileDiagnostic = {
        file: activeFile,
        line: lineMatch ? Number(lineMatch[1]) : null,
        severity: 'warning',
        message: msg
      };
      if (isPureSummary) {
        summaryOnlyDiags.push(diagObj);
      } else {
        pushUnique(diagObj);
      }
    } else if (/^Overfull \\hbox \(([0-9.]+)pt too wide\)/i.test(line)) {
      const ptMatch = /^Overfull \\hbox \(([0-9.]+)pt too wide\)/i.exec(line);
      const pts = ptMatch ? Number(ptMatch[1]) : 0;
      if (pts >= 2.0) {
        const lineMatch = /at lines (\d+)--(\d+)|at line (\d+)/i.exec(line);
        const lineNum = lineMatch ? Number(lineMatch[1] || lineMatch[3]) : null;
        let msg = line.trim();
        if (i + 1 < lines.length && /^\s*(?:\[\]|\\[A-Z0-9]+\/)/.test(lines[i + 1])) {
          const excerpt = cleanTexBoxExcerpt(lines[i + 1]);
          if (excerpt.length >= 4) {
            msg = `${msg} — «${excerpt}»`;
          }
        }
        pushUnique({
          file: activeFile,
          line: lineNum,
          severity: 'warning',
          message: msg
        });
      }
    } else {
      updateFileStackFromLine(line);
    }
  }

  if (diagnostics.length === 0 && summaryOnlyDiags.length > 0) {
    for (const d of summaryOnlyDiags) pushUnique(d);
  }

  return diagnostics.slice(0, 80);
}

function sanitizeLatexEscapesInJsonShared(raw: string): string {
  let out = '';
  let inString = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '\\') {
      if (i + 1 >= raw.length) {
        i += 1;
        continue;
      }
      const next = raw[i + 1];
      if (
        next === '"' ||
        next === '\\' ||
        next === '/' ||
        next === 'b' ||
        next === 'f' ||
        next === 'n' ||
        next === 'r' ||
        next === 't'
      ) {
        out += '\\' + next;
        i += 2;
        continue;
      }
      if (next === 'u') {
        const hex = raw.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += '\\u' + hex;
          i += 6;
          continue;
        }
        out += '\\\\u';
        i += 2;
        continue;
      }
      out += '\\\\' + next;
      i += 2;
      continue;
    }

    if (ch === '\n') {
      out += '\\n';
      i += 1;
      continue;
    }
    if (ch === '\r') {
      out += '\\r';
      i += 1;
      continue;
    }
    if (ch === '\t') {
      out += '\\t';
      i += 1;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code < 0x20) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function restoreCorruptedLatexControlChars(str: string): string {
  return str
    .replace(/\x08/g, '\\b')
    .replace(/\x0c/g, '\\f')
    .replace(/\r(?=[a-zA-Z])/g, '\\r');
}

function applySurgicalSnippetPatch(
  content: string,
  rawOriginal: string,
  rawReplacement: string
): { applied: boolean; updated: string } {
  const usesCrlf = content.includes('\r\n');
  const normContent = content.replace(/\r\n/g, '\n');
  const original = restoreCorruptedLatexControlChars(rawOriginal).replace(/\r\n/g, '\n');
  const replacement = restoreCorruptedLatexControlChars(rawReplacement).replace(/\r\n/g, '\n');

  if (!original.trim()) return { applied: false, updated: content };

  const finalize = (nextNorm: string) => ({
    applied: true,
    updated: usesCrlf ? nextNorm.replace(/\n/g, '\r\n') : nextNorm
  });

  // 1. Exact substring match
  if (normContent.includes(original)) {
    return finalize(normContent.replace(original, replacement));
  }

  // 2. Trimmed line-sequence match
  const fileLines = normContent.split('\n');
  const origLines = original
    .trim()
    .split('\n')
    .map((l) => l.trim());
  const nonEmptyChars = origLines.join('').length;
  if (origLines.length > 0 && nonEmptyChars >= 3) {
    for (let idx = 0; idx <= fileLines.length - origLines.length; idx++) {
      let allMatch = true;
      for (let k = 0; k < origLines.length; k++) {
        if (fileLines[idx + k].trim() !== origLines[k]) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) {
        const leadingIndent = /^\s*/.exec(fileLines[idx])?.[0] || '';
        const replText =
          origLines.length === 1 && !replacement.includes('\n') && leadingIndent && !/^\s/.test(replacement)
            ? `${leadingIndent}${replacement}`
            : replacement;
        fileLines.splice(idx, origLines.length, replText);
        return finalize(fileLines.join('\n'));
      }
    }
  }

  // 3. Whitespace-collapsed single-line fallback
  if (origLines.length === 1 && origLines[0].length >= 6) {
    const targetCollapsed = origLines[0].replace(/\s+/g, ' ');
    for (let idx = 0; idx < fileLines.length; idx++) {
      if (fileLines[idx].trim().replace(/\s+/g, ' ') === targetCollapsed) {
        const leadingIndent = /^\s*/.exec(fileLines[idx])?.[0] || '';
        const replText =
          !replacement.includes('\n') && leadingIndent && !/^\s/.test(replacement)
            ? `${leadingIndent}${replacement}`
            : replacement;
        fileLines.splice(idx, 1, replText);
        return finalize(fileLines.join('\n'));
      }
    }
  }

  return { applied: false, updated: content };
}

function repairJsonLoose(raw: string): string {
  let trimmed = raw.trim();
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenceMatch) {
    trimmed = fenceMatch[1].trim();
  } else if (trimmed.startsWith('```')) {
    trimmed = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  const firstBrace = trimmed.indexOf('{');
  if (firstBrace > 0) trimmed = trimmed.slice(firstBrace);

  const len = trimmed.length;
  let out = '';
  let inString = false;
  let stringIsKey = false;
  const stack: Array<'{' | '['> = [];
  let lastNonWsToken = '';

  const peekNextNonWs = (startIdx: number): { ch: string; idx: number } => {
    let k = startIdx;
    while (k < len && /\s/.test(trimmed[k])) k += 1;
    return k < len ? { ch: trimmed[k], idx: k } : { ch: '', idx: len };
  };

  let i = 0;
  while (i < len) {
    const ch = trimmed[i];
    if (!inString) {
      if (ch === '"') {
        const top = stack[stack.length - 1];
        stringIsKey = top === '{' && (lastNonWsToken === '{' || lastNonWsToken === ',');
        inString = true;
        out += ch;
        lastNonWsToken = '"';
        i += 1;
        continue;
      }
      if (ch === '{' || ch === '[') {
        stack.push(ch);
        out += ch;
        lastNonWsToken = ch;
        i += 1;
        continue;
      }
      if (ch === '}' || ch === ']') {
        out = out.replace(/,\s*$/, '');
        if (stack.length > 0) stack.pop();
        out += ch;
        lastNonWsToken = ch;
        i += 1;
        continue;
      }
      out += ch;
      if (!/\s/.test(ch)) lastNonWsToken = ch;
      i += 1;
      continue;
    }

    if (ch === '\\') {
      if (i + 1 >= len) {
        i += 1;
        continue;
      }
      const next = trimmed[i + 1];
      if (
        next === '"' ||
        next === '\\' ||
        next === '/' ||
        next === 'b' ||
        next === 'f' ||
        next === 'n' ||
        next === 'r' ||
        next === 't'
      ) {
        out += '\\' + next;
        i += 2;
        continue;
      }
      if (next === 'u') {
        const hex = trimmed.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += '\\u' + hex;
          i += 6;
          continue;
        }
        out += '\\\\u';
        i += 2;
        continue;
      }
      out += '\\\\' + next;
      i += 2;
      continue;
    }

    if (ch === '\n') {
      out += '\\n';
      i += 1;
      continue;
    }
    if (ch === '\r') {
      out += '\\r';
      i += 1;
      continue;
    }
    if (ch === '\t') {
      out += '\\t';
      i += 1;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code < 0x20) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
      i += 1;
      continue;
    }

    if (ch === '"') {
      const next = peekNextNonWs(i + 1);
      let isRealClose = false;
      if (next.ch === '') isRealClose = true;
      else if (stringIsKey) isRealClose = next.ch === ':';
      else if (next.ch === '}' || next.ch === ']') isRealClose = true;
      else if (next.ch === ',') {
        const afterComma = peekNextNonWs(next.idx + 1);
        const top = stack[stack.length - 1];
        if (top === '{') {
          isRealClose = afterComma.ch === '"' || afterComma.ch === '}' || afterComma.ch === '';
        } else {
          isRealClose =
            afterComma.ch === '"' ||
            afterComma.ch === '{' ||
            afterComma.ch === '[' ||
            afterComma.ch === ']' ||
            afterComma.ch === '-' ||
            afterComma.ch === '' ||
            /[0-9]/.test(afterComma.ch) ||
            trimmed.slice(afterComma.idx, afterComma.idx + 4) === 'true' ||
            trimmed.slice(afterComma.idx, afterComma.idx + 5) === 'false' ||
            trimmed.slice(afterComma.idx, afterComma.idx + 4) === 'null';
        }
      }
      if (isRealClose) {
        inString = false;
        stringIsKey = false;
        out += '"';
        lastNonWsToken = '"';
      } else {
        out += '\\"';
      }
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  if (inString) {
    let bs = 0;
    for (let j = out.length - 1; j >= 0 && out[j] === '\\'; j--) bs += 1;
    if (bs % 2 === 1) out = out.slice(0, -1);
    out += '"';
    if (stringIsKey) out += ': null';
  }
  out = out.trimEnd();
  if (out.endsWith(':')) out += ' null';
  out = out.replace(/,\s*"(?:\\.|[^"\\])*"\s*:\s*$/, '');
  out = out.replace(/,\s*"(?:\\.|[^"\\])*"\s*$/, '');
  out = out.replace(/,\s*$/, '');
  while (stack.length > 0) {
    const open = stack.pop();
    out = out.replace(/,\s*$/, '');
    out += open === '{' ? '}' : ']';
  }
  return out;
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 3) return 99;
  const dp = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

const AUDIT_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    executiveSummary: {
      type: 'string',
      description: 'Sintesi esecutiva dettagliata e oggettiva sullo stato attuale della tesi, rigore scientifico e aderenza ai risultati (4-6 frasi).'
    },
    readinessStatus: {
      type: 'string',
      enum: ['ready', 'minor_revisions', 'major_revisions'],
      description: 'Giudizio di prontezza alla consegna.'
    },
    readinessRationale: {
      type: 'string',
      description: 'Motivazione concreta del giudizio di prontezza basata sulle evidenze riscontrate.'
    },
    evaluationMatrix: {
      type: 'array',
      description: 'Valutazione strutturata su 6 criteri accademici fondamentali (Attualità, Focus sui Risultati, Rigore Formule, Validazione Scientifica, Bibliografia/Fonti, Qualità LaTeX).',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          status: {
            type: 'string',
            enum: ['strong', 'acceptable', 'needs_revision', 'critical_gap']
          },
          summary: { type: 'string' },
          strengths: { type: 'array', items: { type: 'string' } },
          weaknesses: { type: 'array', items: { type: 'string' } }
        },
        required: ['id', 'label', 'status', 'summary', 'strengths', 'weaknesses']
      }
    },
    chapterCompleteness: {
      type: 'array',
      description: 'Mappa di completezza e attualità dei capitoli e sezioni fondamentali attesi in una tesi scientifica magistrale.',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          expectedSection: { type: 'string', description: 'Nome del capitolo o sezione attesa (es. Introduzione & Domande di Ricerca, Stato dell Arte, Metodologia & Formule, Risultati Sperimentali, Discussione & Minacce alla Validità, Conclusioni, Bibliografia, Appendici)' },
          status: { type: 'string', enum: ['present', 'partial', 'outdated', 'missing'] },
          foundInFile: { type: 'string', description: 'File .tex dove è presente (oppure "Assente")' },
          assessment: { type: 'string', description: 'Valutazione sintetica su attualità, chiarezza e focus sui risultati' },
          suggestedLatexSkeleton: { type: 'string', description: 'Scheletro LaTeX pronto da inserire se mancante o parziale (vuoto se completo)' }
        },
        required: ['id', 'expectedSection', 'status', 'foundInFile', 'assessment', 'suggestedLatexSkeleton']
      }
    },
    formulaAudit: {
      type: 'array',
      description: 'Matrice completa delle formule matematiche/statistiche usate nella tesi o mancanti ma necessarie, verificando definizione simboli, motivazione (perché) e validazione scientifica.',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string', description: 'Nome della formula o metrica (es. Energia Incrementale E_inc, ECPC, Stabilità baseline-v2, Intervallo Bootstrap)' },
          latexExpression: { type: 'string', description: 'Espressione LaTeX matematica pulita senza delimitatori $ o \\[' },
          file: { type: 'string' },
          lineHint: { type: 'integer' },
          symbolsDefined: { type: 'boolean', description: 'True se tutti i simboli e le unità di misura sono definiti esplicitamente nel testo' },
          whyExplained: { type: 'boolean', description: 'True se il testo spiega chiaramente il PERCHÉ si usa questa formula rispetto ad alternative' },
          scientificallyValidated: { type: 'boolean', description: 'True se la formula è supportata da validazione scientifica/statistica o riferimento in letteratura' },
          status: { type: 'string', enum: ['verified', 'needs_explanation', 'missing_formula', 'inconsistent'] },
          critique: { type: 'string', description: 'Valutazione puntuale di cosa funziona o cosa manca nella spiegazione/validazione della formula' },
          suggestedPatchLatex: { type: 'string', description: 'Blocco LaTeX completo (formula + definizione simboli + perché + validazione) pronto da integrare' }
        },
        required: [
          'id',
          'name',
          'latexExpression',
          'file',
          'lineHint',
          'symbolsDefined',
          'whyExplained',
          'scientificallyValidated',
          'status',
          'critique',
          'suggestedPatchLatex'
        ]
      }
    },
    scientificValidation: {
      type: 'array',
      description: 'Verifica rigorosa dei pilastri di validazione scientifica del progetto e dei risultati.',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          pillar: { type: 'string', description: 'Pilastro scientifico (es. Formulazione Ipotesi/RQ, Controllo Baseline & Derive, Validazione Statistica, Riproducibilità & Anti-Contaminazione, Minacce alla Validità)' },
          status: { type: 'string', enum: ['validated', 'partial', 'missing_rigor'] },
          evidence: { type: 'string', description: 'Evidenza concreta riscontrata nella tesi' },
          gap: { type: 'string', description: 'Eventuale lacuna o punto da rafforzare per la commissione' }
        },
        required: ['id', 'pillar', 'status', 'evidence', 'gap']
      }
    },
    citationAudit: {
      type: 'array',
      description: 'Elenco di affermazioni scientifiche, formule, standard o strumenti privi di citazione, con chiave \\cite rotta o documentazione carente.',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          claim: { type: 'string', description: 'Affermazione, formula o strumento citato nella tesi che necessita fonte/riferimento' },
          file: { type: 'string' },
          sectionRef: { type: 'string' },
          issueType: { type: 'string', enum: ['missing_citation', 'broken_cite_key', 'weak_documentation'] },
          citeKey: { type: 'string', description: 'Chiave BibTeX suggerita o rotta (es. pearl2009causality, rapl_intel)' },
          recommendation: { type: 'string', description: 'Come integrare la fonte o correggere il riferimento' }
        },
        required: ['id', 'claim', 'file', 'sectionRef', 'issueType', 'citeKey', 'recommendation']
      }
    },
    bibtexPatches: {
      type: 'array',
      description: 'Voci BibTeX accurate e pronte all uso per i riferimenti mancanti o necessari a validare formule, standard e letteratura.',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          citeKey: { type: 'string' },
          title: { type: 'string' },
          reason: { type: 'string', description: 'Perché questa fonte è fondamentale per validare la tesi' },
          bibtexEntry: { type: 'string', description: 'Voce BibTeX completa e sintatticamente valida (@article/@inproceedings/@book/@misc{...})' },
          suggestedInlineCiteContext: { type: 'string', description: 'Dove e come citare questa voce nel testo (es. \\cite{...})' }
        },
        required: ['id', 'citeKey', 'title', 'reason', 'bibtexEntry', 'suggestedInlineCiteContext']
      }
    },
    findings: {
      type: 'array',
      description: 'Elenco ordinato di errori, sezioni superate, contenuti mancanti, cronaca operativa da sintetizzare in appendice e miglioramenti LaTeX con patch pronte.',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          category: { type: 'string', enum: ['error', 'outdated', 'missing', 'process_bloat', 'latex_style'] },
          severity: { type: 'string', enum: ['critical', 'major', 'minor'] },
          title: { type: 'string' },
          file: { type: 'string', description: 'Percorso relativo del file .tex interessato (es. main_tesi.tex o capitoli/...)' },
          sectionRef: { type: 'string', description: 'Capitolo, sezione o tabella di riferimento' },
          lineHint: { type: 'integer', description: 'Numero di riga approssimativo (0 se non applicabile)' },
          description: { type: 'string', description: 'Spiegazione precisa del problema o della lacuna' },
          thesisQuote: { type: 'string', description: 'Breve estratto letterale dal testo della tesi (o vuoto se mancante)' },
          referenceEvidence: { type: 'string', description: 'Dato certificato o riferimento dal workspace che motiva il riscontro' },
          academicImpact: { type: 'string', description: 'Impatto sulla valutazione di commissione o riproducibilità' },
          patch: {
            type: 'object',
            properties: {
              targetFile: { type: 'string' },
              action: { type: 'string', enum: ['replace', 'insert_after', 'new_section'] },
              targetAnchor: { type: 'string', description: 'Riga o comando LaTeX di ancoraggio nel file target' },
              originalSnippet: { type: 'string', description: 'Estratto LaTeX esatto da sostituire (vuoto per new_section)' },
              replacementLatex: { type: 'string', description: 'Codice LaTeX completo, compilabile e pronto da integrare (per process_bloat: versione sintetica orientata ai risultati)' },
              integrationNote: { type: 'string', description: 'Breve istruzione su dove e come integrare la patch' },
              appendixTargetFile: { type: 'string', description: 'Per category=process_bloat: file di Appendice consigliato dove spostare i dettagli operativi (es. capitoli/appendice_dettagli_operativi.tex), altrimenti stringa vuota' },
              appendixExtractLatex: { type: 'string', description: 'Per category=process_bloat: blocco LaTeX completo dei dettagli operativi da spostare in Appendice, altrimenti stringa vuota' }
            },
            required: [
              'targetFile',
              'action',
              'targetAnchor',
              'originalSnippet',
              'replacementLatex',
              'integrationNote',
              'appendixTargetFile',
              'appendixExtractLatex'
            ]
          }
        },
        required: [
          'id',
          'category',
          'severity',
          'title',
          'file',
          'sectionRef',
          'lineHint',
          'description',
          'thesisQuote',
          'referenceEvidence',
          'academicImpact',
          'patch'
        ]
      }
    },
    missingTopicsChecklist: {
      type: 'array',
      items: { type: 'string' },
      description: 'Elenco puntato sintetico di elementi, capitoli o sezioni mancanti da integrare.'
    }
  },
  required: [
    'executiveSummary',
    'readinessStatus',
    'readinessRationale',
    'evaluationMatrix',
    'chapterCompleteness',
    'formulaAudit',
    'scientificValidation',
    'citationAudit',
    'bibtexPatches',
    'findings',
    'missingTopicsChecklist'
  ]
};

export function registerThesisAuditRoutes(app: Express): void {
  const largeJsonParser = express.json({ limit: '25mb' });

  app.get('/api/thesis-audit/capabilities', async (_req: Request, res: Response) => {
    try {
      const caps = await detectHostCompilerCapabilities();
      res.json(caps);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to detect compiler capabilities.';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/thesis-audit/drive/scan', async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Accesso Google Drive richiesto: effettua il login con Google.' });
      return;
    }

    const rawInput = typeof req.body?.folderInput === 'string' ? req.body.folderInput : '';
    const folderId = extractDriveFolderId(rawInput);
    if (!folderId) {
      res.status(400).json({
        error: 'URL o ID cartella Google Drive non valido. Incolla un link tipo https://drive.google.com/drive/folders/...'
      });
      return;
    }

    try {
      const localRefs = await listLocalReferenceFiles();
      const scan = await scanDriveFolderRecursive(folderId, token, localRefs);
      if (!scan.ok) {
        res.status(scan.status).json({ error: scan.message });
        return;
      }

      const result: DriveFolderScanResult = {
        folderId,
        folderName: scan.folderName,
        folderUrl: scan.folderUrl,
        scannedAtUtc: new Date().toISOString(),
        totalFiles: scan.files.length,
        texCount: scan.files.filter((f) => f.kind === 'tex').length,
        pdfCount: scan.files.filter((f) => f.kind === 'pdf').length,
        bibCount: scan.files.filter((f) => f.kind === 'bib').length,
        imageCount: scan.files.filter((f) => f.kind === 'image').length,
        suggestedMainTexPath: chooseSuggestedMainTex(scan.files),
        files: scan.files,
        localReferenceFiles: localRefs,
        truncated: scan.truncated
      };

      res.json(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Scansione cartella Google Drive fallita.';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/thesis-audit/drive/load-project', async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Token Google Drive mancante o scaduto.' });
      return;
    }

    const folderId = typeof req.body?.folderId === 'string' ? req.body.folderId.trim() : '';
    if (!DRIVE_ID_REGEX.test(folderId)) {
      res.status(400).json({ error: 'ID cartella Google Drive non valido.' });
      return;
    }

    const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
    const textFiles: Record<string, string> = {};
    const imageAssets: Record<string, string> = {};
    const warnings: string[] = [];

    const toFetch = rawFiles.slice(0, 80) as Array<{
      id?: string;
      relativePath?: string;
      mimeType?: string;
      kind?: ThesisFileKind;
    }>;

    try {
      // Download files in small controlled parallel chunks of 6
      for (let i = 0; i < toFetch.length; i += 6) {
        const chunk = toFetch.slice(i, i + 6);
        await Promise.all(
          chunk.map(async (item) => {
            if (!item.id || !DRIVE_ID_REGEX.test(item.id) || !item.relativePath) return;
            const safePath = sanitizeRelativePath(item.relativePath);
            if (!safePath) return;

            if (item.kind === 'tex' || item.kind === 'bib' || item.kind === 'style') {
              const dl = await downloadDriveFileBuffer(item.id, token, MAX_TEXT_FILE_BYTES);
              if (dl.ok) {
                textFiles[safePath] = dl.buffer.toString('utf8');
              } else {
                if (dl.status === 401) {
                  throw new Error('TOKEN_EXPIRED');
                }
                warnings.push(`Impossibile caricare ${safePath}: ${dl.message}`);
              }
            } else if (item.kind === 'image') {
              const dl = await downloadDriveFileBuffer(item.id, token, MAX_IMAGE_ASSET_BYTES);
              if (dl.ok) {
                const mime = item.mimeType?.startsWith('image/') ? item.mimeType : dl.contentType;
                imageAssets[safePath] = `data:${mime};base64,${dl.buffer.toString('base64')}`;
              } else if (dl.status === 401) {
                throw new Error('TOKEN_EXPIRED');
              }
            }
          })
        );
      }

      const payload: LoadedDriveProjectPayload = {
        folderId,
        textFiles,
        imageAssets,
        warnings
      };
      res.json(payload);
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'TOKEN_EXPIRED') {
        res.status(401).json({ error: 'Token Google Drive scaduto: effettua nuovamente l’accesso.' });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Errore nel caricamento dei file da Google Drive.';
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/thesis-audit/drive/file/:fileId', async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Token Google Drive mancante.' });
      return;
    }

    const fileId = typeof req.params.fileId === 'string' ? req.params.fileId.trim() : '';
    const dl = await downloadDriveFileBuffer(fileId, token, 35_000_000);
    if (!dl.ok) {
      res.status(dl.status).json({ error: dl.message });
      return;
    }

    const rawCt = dl.contentType.split(';')[0].trim().toLowerCase();
    const safeInlineTypes = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (safeInlineTypes.has(rawCt)) {
      res.setHeader('Content-Type', rawCt);
    } else {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment');
    }
    res.setHeader('Cache-Control', 'private, max-age=120');
    res.send(dl.buffer);
  });

  app.post('/api/thesis-audit/analyze', largeJsonParser, async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Chiave Gemini API non configurata lato server (GEMINI_API_KEY). Verifica il pannello Settings > Secrets.'
      });
      return;
    }

    const wantStream =
      req.body?.streamProgress === true ||
      (typeof req.headers.accept === 'string' && req.headers.accept.includes('application/x-ndjson'));

    const folderId = typeof req.body?.folderId === 'string' ? req.body.folderId.trim() : 'local';
    const folderName = typeof req.body?.folderName === 'string' ? req.body.folderName.trim() : 'Tesi';
    const focusRaw = typeof req.body?.focus === 'string' ? req.body.focus : 'full';
    const focus: ThesisAuditFocus =
      focusRaw === 'data_consistency' ||
      focusRaw === 'outdated_and_missing' ||
      focusRaw === 'latex_and_pdf' ||
      focusRaw === 'scientific_formulas_and_refs'
        ? focusRaw
        : 'full';
    const includeGroundTruth = req.body?.includeGroundTruth !== false;
    const lang = req.body?.lang === 'en' ? 'en' : 'it';
    const pdfFileId = typeof req.body?.pdfFileId === 'string' && DRIVE_ID_REGEX.test(req.body.pdfFileId) ? req.body.pdfFileId : null;
    const pdfFileName = typeof req.body?.pdfFileName === 'string' ? req.body.pdfFileName.trim() : null;
    const rawInlinePdfBase64 = typeof req.body?.inlinePdfBase64 === 'string' ? req.body.inlinePdfBase64.trim() : '';

    const rawTexFiles = Array.isArray(req.body?.texFiles) ? req.body.texFiles : [];
    const texFiles: Array<{ relativePath: string; content: string }> = [];
    for (const item of rawTexFiles) {
      if (typeof item?.relativePath !== 'string' || typeof item?.content !== 'string') continue;
      const safePath = sanitizeRelativePath(item.relativePath);
      if (!safePath) continue;
      texFiles.push({ relativePath: safePath, content: item.content });
    }

    if (texFiles.length === 0 && !pdfFileId && !rawInlinePdfBase64) {
      res.status(400).json({ error: 'Seleziona almeno un file .tex o un file .pdf da verificare.' });
      return;
    }

    let clientDisconnected = false;
    let streamStarted = false;
    let heartbeatTimer: NodeJS.Timeout | null = null;
    const startedAtMs = Date.now();
    let streamedChars = 0;

    const writeNdjson = (payload: Record<string, unknown>) => {
      if (!streamStarted || clientDisconnected || res.writableEnded) return;
      try {
        res.write(`${JSON.stringify(payload)}\n`);
      } catch {
        clientDisconnected = true;
      }
    };

    const emitStatus = (message: string) => {
      writeNdjson({ type: 'status', message });
    };

    const failRequest = (statusCode: number, errorMessage: string) => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (streamStarted) {
        writeNdjson({ type: 'error', status: statusCode, error: errorMessage });
        if (!res.writableEnded) res.end();
      } else if (!res.headersSent) {
        res.status(statusCode).json({ error: errorMessage });
      }
    };

    if (wantStream) {
      req.socket?.setTimeout(0);
      res.socket?.setTimeout(0);
      res.status(200);
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      streamStarted = true;
      res.on('close', () => {
        clientDisconnected = true;
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
      });
      heartbeatTimer = setInterval(() => {
        writeNdjson({
          type: 'heartbeat',
          elapsedSec: Math.max(1, Math.round((Date.now() - startedAtMs) / 1000)),
          charsReceived: streamedChars
        });
      }, 2500);
    }

    try {
      emitStatus(
        lang === 'it'
          ? '1/3 · Controlli statici LaTeX, BibTeX e ground truth locale...'
          : '1/3 · Running static LaTeX/BibTeX checks & loading local ground truth...'
      );

      const allKnownPaths = Array.isArray(req.body?.allDrivePaths)
        ? (req.body.allDrivePaths as unknown[]).filter((p): p is string => typeof p === 'string')
        : texFiles.map((f) => f.relativePath);

      const staticSummary = runStaticLatexAnalysis(texFiles, allKnownPaths);

      // Parse user-selected instruction presets, free-text instructions, and custom Ground Truth selection
      const rawInstructionPresets = Array.isArray(req.body?.instructionPresets)
        ? (req.body.instructionPresets as unknown[]).filter((v): v is string => typeof v === 'string')
        : [];
      const customInstructions =
        typeof req.body?.customInstructions === 'string'
          ? req.body.customInstructions.trim().slice(0, 4000)
          : '';
      const selectedGroundTruthIds: string[] | null = Array.isArray(req.body?.selectedGroundTruthIds)
        ? (req.body.selectedGroundTruthIds as unknown[]).filter((v): v is string => typeof v === 'string')
        : null;
      const customGroundTruthFiles: Array<{ name: string; content: string }> = Array.isArray(
        req.body?.customGroundTruthFiles
      )
        ? (req.body.customGroundTruthFiles as unknown[])
            .filter(
              (item): item is { name: string; content: string } =>
                Boolean(item) &&
                typeof item === 'object' &&
                typeof (item as { name?: unknown }).name === 'string' &&
                typeof (item as { content?: unknown }).content === 'string'
            )
            .slice(0, 8)
            .map((item) => ({
              name: item.name.trim().slice(0, 140),
              content: item.content.slice(0, 25_000)
            }))
        : [];

      let groundTruthText = '';
      let groundTruthHighlights: string[] = [];
      if (includeGroundTruth) {
        const gt = await buildLocalWorkspaceGroundTruth(selectedGroundTruthIds, customGroundTruthFiles);
        groundTruthText = gt.digestText;
        groundTruthHighlights = gt.highlights;
      }

      // Optionally download compiled PDF from Drive OR validate inline PDF from local PC folder
      let pdfBase64: string | null = null;
      let includedPdfName: string | null = null;
      if (pdfFileId && token) {
        emitStatus(
          lang === 'it'
            ? `1/3 · Recupero PDF compilato "${pdfFileName || 'tesi.pdf'}" da Google Drive...`
            : `1/3 · Fetching compiled PDF "${pdfFileName || 'tesi.pdf'}" from Google Drive...`
        );
        const pdfDl = await downloadDriveFileBuffer(pdfFileId, token, MAX_PDF_MULTIMODAL_BYTES);
        if (pdfDl.ok) {
          pdfBase64 = pdfDl.buffer.toString('base64');
          includedPdfName = pdfFileName || 'tesi.pdf';
        } else if (pdfDl.status === 401) {
          failRequest(401, 'Sessione Google Drive scaduta durante il recupero del PDF. Accedi nuovamente.');
          return;
        }
      } else if (rawInlinePdfBase64 && /^[A-Za-z0-9+/=]+$/.test(rawInlinePdfBase64)) {
        const decoded = Buffer.from(rawInlinePdfBase64, 'base64');
        const isPdfHeader = decoded.length >= 5 && decoded.subarray(0, 5).toString('ascii') === '%PDF-';
        if (isPdfHeader && decoded.length <= MAX_PDF_MULTIMODAL_BYTES) {
          pdfBase64 = rawInlinePdfBase64;
          includedPdfName = pdfFileName || 'tesi.pdf';
        }
      }

      // Build combined LaTeX & BibTeX corpus with line numbers (bounded safely to ~180k chars for fast, reliable turnaround)
      let charBudget = 180_000;
      const texCorpusParts: string[] = [];
      for (const tf of texFiles) {
        if (charBudget <= 0) break;
        const numbered = tf.content
          .split(/\r?\n/)
          .map((l, idx) => `${idx + 1}: ${l}`)
          .join('\n');
        const slice = numbered.slice(0, charBudget);
        charBudget -= slice.length;
        const truncatedNote = slice.length < numbered.length ? '\n% [File troncato per limite contesto]' : '';
        texCorpusParts.push(`=== FILE: ${tf.relativePath} ===\n${slice}${truncatedNote}`);
      }

      const focusInstructionMap: Record<ThesisAuditFocus, string> = {
        full: 'Esegui un audit scientifico completo a 360 gradi: attualità rispetto ai risultati certificati, completezza dei capitoli/sezioni essenziali, rimozione della cronaca operativa delle fasi di lavoro (sintetizzando nel capitolo e spostando i dettagli in Appendice), matrice completa delle formule (simboli, perché, validazione), validazione scientifica rigorosa del progetto e dei risultati, verifica citazioni/riferimenti con patch BibTeX e qualità LaTeX.',
        scientific_formulas_and_refs: 'Concentrati sul rigore scientifico della tesi: verifica tutte le formule matematiche e statistiche (spiegazione chiara, definizione simboli, motivazione del perché sono scelte e validazione scientifica), controlla la solidità della validazione sperimentale del progetto/risultati e verifica ogni riferimento, documentazione usata e citazione BibTeX.',
        data_consistency: 'Concentrati sulla coerenza numerica, statistica e sperimentale tra tabelle, testo, abstract, PDF e i dataset certificati locali (run counts, Joule, ECPC, accuratezze, percentuali, p-value, intervalli di confidenza).',
        outdated_and_missing: 'Concentrati sull’attualità dei capitoli rispetto alle ultime campagne sperimentali (baseline-v2, MAEF v1.0.1, held-out 128/128, B5/B6, generalizzazione 144 run SCM/SMT), sui capitoli/sezioni importanti mancanti e sulle parti che descrivono fasi operative superate da spostare in Appendice.',
        latex_and_pdf: 'Concentrati sulla correttezza LaTeX (riferimenti incrociati, bibliografia .bib, ambienti, tabelle, formule matematiche, impaginazione nel PDF, overfull hbox, coerenza strutturale).'
      };

      const PRESET_DIRECTIVE_MAP: Record<AuditInstructionPresetId, string> = {
        results_first_move_ops_appendix:
          'Focus sui risultati: riduci drasticamente la cronaca operativa/implementativa nei capitoli principali (category="process_bloat") e sposta i dettagli operativi in Appendice tramite appendixTargetFile + appendixExtractLatex.',
        explain_all_formulas_why:
          'Rigore formule matematiche/statistiche: per ogni equazione verifica la definizione di tutti i simboli e unità di misura, la spiegazione chiara del PERCHÉ si utilizza quella formula e la sua validazione scientifica.',
        strict_citations_bibtex:
          'Verifica citazioni e bibliografia: individua ogni affermazione scientifica, metrica, standard o strumento privo di fonte o con \\cite{} non risolta, e fornisci voci BibTeX sintatticamente pronte in bibtexPatches.',
        check_chapter_completeness:
          'Completezza strutturale e attualità: verifica l’eventuale assenza di capitoli o sezioni fondamentali di una tesi magistrale e individua le parti superate rispetto ai risultati più recenti.',
        verify_numbers_against_gt:
          'Verifica numerica incrociata con Ground Truth: confronta ogni numero chiave (run, Joule, ECPC, accuratezze, p-value, CI, tabelle e abstract) con le fonti Ground Truth selezionate, segnalando discrepanze esatte.',
        check_threats_reproducibility:
          'Validazione sperimentale, minacce alla validità e riproducibilità: controlla baseline, test statistici, controllo derive/contaminazione e limiti metodologici dichiarati.',
        academic_italian_concise:
          'Stile accademico chiaro, asciutto e rigoroso: segnala frasi vaghe, ridondanze, ripetizioni o registro colloquiale, proponendo riscritture LaTeX pronte all’uso.',
        check_latex_tables_figures:
          'Qualità LaTeX e impaginazione: controlla \\label/\\ref, ambienti, tabelle booktabs, figure, unità di misura e formattazione matematica.'
      };

      const activePresetDirectives = rawInstructionPresets
        .filter((id): id is AuditInstructionPresetId => id in PRESET_DIRECTIVE_MAP)
        .map((id) => `- ${PRESET_DIRECTIVE_MAP[id]}`);

      const userCustomDirectivesBlock =
        activePresetDirectives.length > 0 || customInstructions
          ? [
              '## Criteri Selezionati e Istruzioni Personalizzate dell’Utente (Priorità Alta)',
              activePresetDirectives.length > 0
                ? `Criteri attivi richiesti esplicitamente dall’utente:\n${activePresetDirectives.join('\n')}`
                : '',
              customInstructions
                ? `Istruzioni personalizzate aggiuntive fornite dall’utente (rispettale con priorità massima nei riscontri, nei suggerimenti e nelle patch):\n${customInstructions}`
                : ''
            ]
              .filter(Boolean)
              .join('\n\n')
          : '';

      const systemInstruction =
        lang === 'it'
          ? `Sei un relatore e revisore accademico senior di Informatica (specializzato in sistemi LLM, metrologia energetica e ragionamento neuro-simbolico) incaricato di validare rigorosamente una tesi magistrale.
Principi editoriali e scientifici obbligatori:
1. Basati SOLO sui file .tex/.bib caricati, sul PDF allegato (se presente) e sulla Ground Truth certificata selezionata dall'utente fornita nel prompt. Non inventare numeri sperimentali né DOI fittizi.
2. ATTUALITÀ E COMPLETEZZA STRUTTURALE (popola "chapterCompleteness"):
   - Verifica se la tesi è attuale rispetto ai risultati più recenti e controlla la presenza di tutti i capitoli/sezioni fondamentali di una tesi magistrale (Abstract, Introduzione e Domande di Ricerca, Stato dell'Arte/Background, Metodologia e Modello Matematico/Formule, Architettura e Setup Sperimentale, Risultati Sperimentali, Discussione e Minacce alla Validità, Conclusioni e Sviluppi Futuri, Bibliografia, Appendici di Riproducibilità).
   - Per ogni capitolo mancante o incompleto fornisci uno scheletro LaTeX pulito e focalizzato sui risultati.
3. CHIAREZZA, PRECISIONE E FOCUS SUI RISULTATI (NO CRONACA DELLE FASI DI LAVORO):
   - La tesi NON deve perdersi a spiegare i dettagli cronologici/operativi delle fasi del lavoro svolto (es. tentativi intermedi, refactoring, log di debug, cronistoria implementativa nei capitoli principali), ma concentrarsi in modo chiaro e rigoroso sui RISULTATI e sulla loro validazione.
   - Ogni passaggio nei capitoli principali affetto da cronaca operativa va segnalato con category: "process_bloat".
   - Per OGNI riscontro "process_bloat", la patch DEVE avere due parti:
     a) "replacementLatex": riscrittura asciutta, chiara e focalizzata sui risultati per il capitolo principale;
     b) "appendixTargetFile" (es. "capitoli/appendice_dettagli_operativi.tex") e "appendixExtractLatex": il blocco LaTeX completo dei dettagli tecnici/operativi da spostare in Appendice senza perdere riproducibilità.
4. MATRICE DELLE FORMULE ("formulaAudit"):
   - Analizza le formule matematiche e statistiche chiave presenti nella tesi (fino a 10 formule più rilevanti, includendo come status="missing_formula" eventuali formule fondanti del progetto non ancora formalizzate, come energia incrementale E_inc, baseline-v2 pre+post, ECPC, propagazione dell'incertezza, test non parametrici/bootstrap, formulazione SCM/controfattuali).
   - Per ogni formula verifica: simboli e unità definiti? Spiegato chiaramente il PERCHÉ si usa quella formula? Validata scientificamente? Fornisci "suggestedPatchLatex" pronto da integrare.
5. VALIDAZIONE SCIENTIFICA, RIFERIMENTI E BIBLIOGRAFIA ("scientificValidation", "citationAudit", "bibtexPatches"):
   - Valuta rigorosamente 5-6 pilastri di validazione scientifica del progetto e dei risultati (ipotesi/RQ, baseline & controllo derive, significatività statistica, riproducibilità, minacce alla validità).
   - Segnala le affermazioni scientifiche, formule, standard hardware/software o documentazione che mancano di citazione o hanno chiavi \\cite{} non risolte, e genera fino a 10 voci BibTeX sintatticamente perfette in "bibtexPatches".
6. Categorie riscontri ("findings", max 14 riscontri prioritari ordinati per impatto): "error", "outdated", "missing", "process_bloat", "latex_style". Per OGNI riscontro fornisci una patch LaTeX REALMENTE applicabile (originalSnippet fedele per replace). Mantieni ogni descrizione chiara, precisa e concisa in italiano.
7. FORMATO JSON STRETTO: restituisci ESCLUSIVAMENTE un oggetto JSON valido conforme allo schema, senza blocchi markdown né testo esterno. Dentro le stringhe JSON usa SEMPRE \\n (mai a-capo letterali), esegui il doppio escape dei backslash LaTeX (es. \\\\section, \\\\cite, \\\\begin{equation}) e usa le virgolette caporali «...» al posto di virgolette doppie non escapate.`
          : `You are a senior Computer Science thesis supervisor conducting a rigorous scientific audit of a Master's thesis. Follow all user-selected criteria and custom instructions with highest priority. Verify recency against selected ground truth sources, check missing chapters/sections, flag operational work-log prose in main chapters as category="process_bloat" with two-part patches (concise results-focused replacement + appendixExtractLatex to move details to Appendix), audit up to 10 key mathematical/statistical formulas (symbols, why it was chosen, scientific validation), verify 5-6 scientific rigor pillars and citations, provide up to 10 ready-to-append BibTeX entries, and up to 14 prioritized actionable findings. Return strictly valid JSON only: escape all LaTeX backslashes as \\\\, never emit raw literal newlines inside JSON strings (use \\n), and escape all double quotes inside strings.`;

      const promptText = [
        `## Focus Richiesto\n${focusInstructionMap[focus]}`,
        userCustomDirectivesBlock,
        `## Diagnostica Statica LaTeX & BibTeX (pre-calcolata deterministicamente)\n` +
          `- File sorgenti analizzati (.tex/.bib): ${staticSummary.filesAnalyzed}\n` +
          `- Righe totali: ${staticSummary.totalLines} (~${staticSummary.totalWordsApprox} parole)\n` +
          `- Equazioni matematiche display rilevate: ${staticSummary.equationsDetected ?? 0}\n` +
          `- \\label definite: ${staticSummary.labelsDefined}, \\ref controllate: ${staticSummary.refsChecked}\n` +
          `- Chiavi BibTeX/\\bibitem definite: ${staticSummary.bibKeysDefined ?? 0}, \\cite{} usate: ${staticSummary.citationsUsed ?? 0}\n` +
          `- Citazioni \\cite{} non risolte: ${(staticSummary.unresolvedCitations || []).slice(0, 25).join(', ') || 'Nessuna'}\n` +
          `- Riferimenti \\ref{} non risolti: ${staticSummary.unresolvedRefs.slice(0, 20).join(', ') || 'Nessuno'}\n` +
          `- \\input mancanti: ${staticSummary.missingInputs.slice(0, 20).join('; ') || 'Nessuno'}\n` +
          `- Ambienti non chiusi: ${staticSummary.unclosedEnvironments.slice(0, 15).join('; ') || 'Nessuno'}\n` +
          `- Marcatori TODO/FIXME/??: ${staticSummary.todoMarkersCount}\n` +
          `- Capitoli e sezioni rilevati nel progetto:\n${(staticSummary.chaptersDetected || []).slice(0, 50).map((c) => `  * ${c}`).join('\n') || '  (Nessun \\chapter o \\section rilevato)'}`,
        includeGroundTruth && groundTruthText
          ? `## Ground Truth Certificata Selezionata dall’Utente (${groundTruthHighlights.length} fonti attive)\n${groundTruthText}`
          : includeGroundTruth
            ? '## Ground Truth Locale\nNessuna fonte Ground Truth selezionata dall’utente.'
            : '## Ground Truth Locale\nConfronto con la Ground Truth disattivato dall’utente.',
        `## Sorgenti LaTeX & BibTeX della Tesi (${folderName})\n${texCorpusParts.join('\n\n')}`,
        includedPdfName
          ? `Nota: È allegato anche il file PDF compilato "${includedPdfName}". Verifica la coerenza visiva/strutturale, le formule rese e i numeri tra il PDF compilato e i file .tex.`
          : 'Nota: Nessun file PDF allegato; esegui l’analisi completa sui sorgenti LaTeX/BibTeX forniti.'
      ]
        .filter(Boolean)
        .join('\n\n');

      const inputBlocks: Array<
        | { type: 'text'; text: string }
        | { type: 'document'; mime_type: string; data: string }
      > = [];

      if (pdfBase64) {
        inputBlocks.push({
          type: 'document',
          mime_type: 'application/pdf',
          data: pdfBase64
        });
      }
      inputBlocks.push({
        type: 'text',
        text: promptText
      });

      const extractGeminiErrorDetail = (err: unknown): { status: number | null; message: string } => {
        if (!err || typeof err !== 'object') {
          return { status: null, message: String(err || 'Errore sconosciuto Gemini') };
        }
        const e = err as {
          status?: number;
          statusCode?: number;
          body?: string;
          rawMessage?: string;
          message?: string;
        };
        let status =
          typeof e.statusCode === 'number'
            ? e.statusCode
            : typeof e.status === 'number'
              ? e.status
              : null;

        let detail = '';
        if (typeof e.body === 'string' && e.body.trim()) {
          try {
            const rawParsed = JSON.parse(e.body) as unknown;
            const firstObj = Array.isArray(rawParsed) ? rawParsed[0] : rawParsed;
            const errObj = (firstObj as { error?: { message?: string; status?: string; code?: number } })?.error;
            if (errObj?.code && !status) status = errObj.code;
            if (errObj?.message) {
              detail = errObj.status ? `${errObj.status}: ${errObj.message}` : errObj.message;
            } else {
              detail = e.body.trim().slice(0, 350);
            }
          } catch {
            detail = e.body.trim().slice(0, 350);
          }
        }
        if (!detail && typeof e.rawMessage === 'string' && e.rawMessage.trim()) {
          detail = e.rawMessage.trim();
        }
        if (!detail && typeof e.message === 'string' && e.message.trim()) {
          detail = e.message.trim();
        }
        return {
          status,
          message: status && detail && !detail.startsWith(String(status)) ? `${status} ${detail}` : detail || 'Errore sconosciuto Gemini'
        };
      };

      const isTransientUpstreamError = (errMsg: string, status: number | null): boolean =>
        status === 503 ||
        status === 502 ||
        status === 504 ||
        status === 500 ||
        status === 429 ||
        /\b(503|502|504|500|429)\b|UNAVAILABLE|high demand|overloaded|RESOURCE_EXHAUSTED|temporarily|ECONNRESET|ETIMEDOUT|fetch failed|network|socket/i.test(
          errMsg
        );

      const cleanJsonOutput = (text: string): string => {
        let trimmed = text.trim();
        const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
        if (fenceMatch) {
          trimmed = fenceMatch[1].trim();
        } else if (trimmed.startsWith('```')) {
          trimmed = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
        }
        const firstBrace = trimmed.indexOf('{');
        if (firstBrace > 0) {
          trimmed = trimmed.slice(firstBrace);
        }
        return trimmed;
      };

      // Fix common LLM-in-LaTeX JSON syntax errors before JSON.parse / jsonrepair:
      // 1) Raw literal newlines/tabs/control chars inside JSON strings
      // 2) Unescaped LaTeX backslashes (\section, \cite, \usepackage, \{, \}, \%, etc.)
      const sanitizeLatexEscapesInJson = (raw: string): string => {
        let out = '';
        let inString = false;
        let i = 0;

        while (i < raw.length) {
          const ch = raw[i];
          if (!inString) {
            if (ch === '"') inString = true;
            out += ch;
            i += 1;
            continue;
          }

          // Inside JSON string literal
          if (ch === '"') {
            inString = false;
            out += ch;
            i += 1;
            continue;
          }

          if (ch === '\\') {
            if (i + 1 >= raw.length) {
              // Dangling backslash at EOF — omit so closing quote works cleanly
              i += 1;
              continue;
            }
            const next = raw[i + 1];
            if (
              next === '"' ||
              next === '\\' ||
              next === '/' ||
              next === 'b' ||
              next === 'f' ||
              next === 'n' ||
              next === 'r' ||
              next === 't'
            ) {
              out += '\\' + next;
              i += 2;
              continue;
            }
            if (next === 'u') {
              const hex = raw.slice(i + 2, i + 6);
              if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                out += '\\u' + hex;
                i += 6;
                continue;
              }
              // e.g. \usepackage or \underline -> escape the backslash
              out += '\\\\u';
              i += 2;
              continue;
            }
            // Any other \X (e.g. \section, \cite, \alpha, \{, \}, \%) -> double-escape backslash
            out += '\\\\' + next;
            i += 2;
            continue;
          }

          if (ch === '\n') {
            out += '\\n';
            i += 1;
            continue;
          }
          if (ch === '\r') {
            out += '\\r';
            i += 1;
            continue;
          }
          if (ch === '\t') {
            out += '\\t';
            i += 1;
            continue;
          }
          const code = ch.charCodeAt(0);
          if (code < 0x20) {
            out += `\\u${code.toString(16).padStart(4, '0')}`;
            i += 1;
            continue;
          }

          out += ch;
          i += 1;
        }

        return out;
      };

      const normalizeAndValidateAuditPayload = (rawObj: unknown): ParsedAuditPayload | null => {
        if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) return null;
        const obj = rawObj as Record<string, unknown>;

        const str = (val: unknown, fallback = ''): string => (typeof val === 'string' ? val : fallback);
        const bool = (val: unknown): boolean => Boolean(val);
        const numOrNull = (val: unknown): number | null =>
          typeof val === 'number' && Number.isFinite(val) && val > 0 ? Math.round(val) : null;
        const strArr = (val: unknown): string[] =>
          Array.isArray(val) ? val.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];

        const executiveSummary = str(obj.executiveSummary).trim();
        const readinessRaw = str(obj.readinessStatus);
        const readinessStatus: ThesisAuditReport['readinessStatus'] =
          readinessRaw === 'ready' || readinessRaw === 'minor_revisions' || readinessRaw === 'major_revisions'
            ? readinessRaw
            : 'minor_revisions';
        const readinessRationale = str(obj.readinessRationale).trim();

        const evaluationMatrix: ParsedAuditPayload['evaluationMatrix'] = Array.isArray(obj.evaluationMatrix)
          ? obj.evaluationMatrix
              .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && typeof (x as Record<string, unknown>).label === 'string'))
              .map((item, idx) => {
                const st = str(item.status);
                const status =
                  st === 'strong' || st === 'acceptable' || st === 'needs_revision' || st === 'critical_gap'
                    ? st
                    : 'acceptable';
                return {
                  id: str(item.id) || `eval-${idx + 1}`,
                  label: str(item.label).trim(),
                  status,
                  summary: str(item.summary),
                  strengths: strArr(item.strengths),
                  weaknesses: strArr(item.weaknesses)
                };
              })
          : [];

        const chapterCompleteness: NonNullable<ParsedAuditPayload['chapterCompleteness']> = Array.isArray(
          obj.chapterCompleteness
        )
          ? obj.chapterCompleteness
              .filter(
                (x): x is Record<string, unknown> =>
                  Boolean(x && typeof x === 'object' && typeof (x as Record<string, unknown>).expectedSection === 'string')
              )
              .map((item, idx) => {
                const st = str(item.status);
                const status =
                  st === 'present' || st === 'partial' || st === 'outdated' || st === 'missing' ? st : 'partial';
                return {
                  id: str(item.id) || `ch-${idx + 1}`,
                  expectedSection: str(item.expectedSection).trim(),
                  status,
                  foundInFile: str(item.foundInFile, 'Assente'),
                  assessment: str(item.assessment),
                  suggestedLatexSkeleton: str(item.suggestedLatexSkeleton)
                };
              })
          : [];

        const formulaAudit: NonNullable<ParsedAuditPayload['formulaAudit']> = Array.isArray(obj.formulaAudit)
          ? obj.formulaAudit
              .filter(
                (x): x is Record<string, unknown> =>
                  Boolean(
                    x &&
                      typeof x === 'object' &&
                      (typeof (x as Record<string, unknown>).name === 'string' ||
                        typeof (x as Record<string, unknown>).latexExpression === 'string')
                  )
              )
              .map((item, idx) => {
                const st = str(item.status);
                const status =
                  st === 'verified' ||
                  st === 'needs_explanation' ||
                  st === 'missing_formula' ||
                  st === 'inconsistent'
                    ? st
                    : 'needs_explanation';
                return {
                  id: str(item.id) || `formula-${idx + 1}`,
                  name: str(item.name, `Formula ${idx + 1}`).trim(),
                  latexExpression: str(item.latexExpression),
                  file: str(item.file),
                  lineHint: numOrNull(item.lineHint),
                  symbolsDefined: bool(item.symbolsDefined),
                  whyExplained: bool(item.whyExplained),
                  scientificallyValidated: bool(item.scientificallyValidated),
                  status,
                  critique: str(item.critique),
                  suggestedPatchLatex: str(item.suggestedPatchLatex)
                };
              })
          : [];

        const scientificValidation: NonNullable<ParsedAuditPayload['scientificValidation']> = Array.isArray(
          obj.scientificValidation
        )
          ? obj.scientificValidation
              .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && typeof (x as Record<string, unknown>).pillar === 'string'))
              .map((item, idx) => {
                const st = str(item.status);
                const status =
                  st === 'validated' || st === 'partial' || st === 'missing_rigor' ? st : 'partial';
                return {
                  id: str(item.id) || `val-${idx + 1}`,
                  pillar: str(item.pillar).trim(),
                  status,
                  evidence: str(item.evidence),
                  gap: str(item.gap)
                };
              })
          : [];

        const citationAudit: NonNullable<ParsedAuditPayload['citationAudit']> = Array.isArray(obj.citationAudit)
          ? obj.citationAudit
              .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && typeof (x as Record<string, unknown>).claim === 'string'))
              .map((item, idx) => {
                const it = str(item.issueType);
                const issueType =
                  it === 'missing_citation' || it === 'broken_cite_key' || it === 'weak_documentation'
                    ? it
                    : 'missing_citation';
                return {
                  id: str(item.id) || `cite-${idx + 1}`,
                  claim: str(item.claim).trim(),
                  file: str(item.file),
                  sectionRef: str(item.sectionRef),
                  issueType,
                  citeKey: str(item.citeKey),
                  recommendation: str(item.recommendation)
                };
              })
          : [];

        const bibtexPatches: NonNullable<ParsedAuditPayload['bibtexPatches']> = Array.isArray(obj.bibtexPatches)
          ? obj.bibtexPatches
              .filter(
                (x): x is Record<string, unknown> =>
                  Boolean(
                    x &&
                      typeof x === 'object' &&
                      typeof (x as Record<string, unknown>).citeKey === 'string' &&
                      typeof (x as Record<string, unknown>).bibtexEntry === 'string' &&
                      ((x as Record<string, unknown>).bibtexEntry as string).trim().length > 0
                  )
              )
              .map((item, idx) => ({
                id: str(item.id) || `bib-${idx + 1}`,
                citeKey: str(item.citeKey).trim(),
                title: str(item.title, str(item.citeKey)),
                reason: str(item.reason),
                bibtexEntry: str(item.bibtexEntry).trim(),
                suggestedInlineCiteContext: str(item.suggestedInlineCiteContext)
              }))
          : [];

        const findings: ParsedAuditPayload['findings'] = Array.isArray(obj.findings)
          ? obj.findings
              .filter(
                (x): x is Record<string, unknown> =>
                  Boolean(
                    x &&
                      typeof x === 'object' &&
                      typeof (x as Record<string, unknown>).title === 'string' &&
                      ((x as Record<string, unknown>).title as string).trim().length > 0
                  )
              )
              .map((item, idx) => {
                const cat = str(item.category);
                const category =
                  cat === 'error' ||
                  cat === 'outdated' ||
                  cat === 'missing' ||
                  cat === 'process_bloat' ||
                  cat === 'latex_style'
                    ? cat
                    : 'latex_style';
                const sev = str(item.severity);
                const severity = sev === 'critical' || sev === 'major' || sev === 'minor' ? sev : 'minor';

                const rawPatch =
                  item.patch && typeof item.patch === 'object' && !Array.isArray(item.patch)
                    ? (item.patch as Record<string, unknown>)
                    : null;
                const patchActionRaw = rawPatch ? str(rawPatch.action) : '';
                const patchAction =
                  patchActionRaw === 'replace' ||
                  patchActionRaw === 'insert_after' ||
                  patchActionRaw === 'new_section'
                    ? patchActionRaw
                    : 'replace';

                return {
                  id: str(item.id) || `finding-${idx + 1}`,
                  category,
                  severity,
                  title: str(item.title).trim(),
                  file: str(item.file),
                  sectionRef: str(item.sectionRef),
                  lineHint: numOrNull(item.lineHint),
                  description: str(item.description),
                  thesisQuote: str(item.thesisQuote),
                  referenceEvidence: str(item.referenceEvidence),
                  academicImpact: str(item.academicImpact),
                  patch: rawPatch
                    ? {
                        targetFile: str(rawPatch.targetFile, str(item.file)),
                        action: patchAction,
                        targetAnchor: str(rawPatch.targetAnchor),
                        originalSnippet: str(rawPatch.originalSnippet),
                        replacementLatex: str(rawPatch.replacementLatex),
                        integrationNote: str(rawPatch.integrationNote),
                        appendixTargetFile: str(rawPatch.appendixTargetFile),
                        appendixExtractLatex: str(rawPatch.appendixExtractLatex)
                      }
                    : null
                };
              })
          : [];

        const missingTopicsChecklist = strArr(obj.missingTopicsChecklist);

        // Guard against accepting a severely truncated stub (e.g. cut off at position 443 inside executiveSummary)
        const hasSubstantiveBody =
          findings.length > 0 ||
          evaluationMatrix.length > 0 ||
          chapterCompleteness.length > 0 ||
          formulaAudit.length > 0 ||
          scientificValidation.length > 0;

        if (executiveSummary.length < 25 || !hasSubstantiveBody) {
          return null;
        }

        return {
          executiveSummary,
          readinessStatus,
          readinessRationale: readinessRationale || executiveSummary,
          evaluationMatrix,
          chapterCompleteness,
          formulaAudit,
          scientificValidation,
          citationAudit,
          bibtexPatches,
          findings,
          missingTopicsChecklist
        };
      };

      // Zero-dependency built-in JSON repairer (works without external npm packages):
      // Fixes unescaped double quotes inside JSON strings, trailing commas, incomplete trailing
      // key/value pairs, and unterminated strings/arrays/objects at EOF.
      const repairMalformedJson = (raw: string): string => {
        const len = raw.length;
        let out = '';
        let inString = false;
        let stringIsKey = false;
        const stack: Array<'{' | '['> = [];
        let lastNonWsToken = '';

        const peekNextNonWs = (startIdx: number): { ch: string; idx: number } => {
          let k = startIdx;
          while (k < len && /\s/.test(raw[k])) k += 1;
          return k < len ? { ch: raw[k], idx: k } : { ch: '', idx: len };
        };

        let i = 0;
        while (i < len) {
          const ch = raw[i];

          if (!inString) {
            if (ch === '"') {
              const top = stack[stack.length - 1];
              stringIsKey = top === '{' && (lastNonWsToken === '{' || lastNonWsToken === ',');
              inString = true;
              out += ch;
              lastNonWsToken = '"';
              i += 1;
              continue;
            }
            if (ch === '{' || ch === '[') {
              stack.push(ch);
              out += ch;
              lastNonWsToken = ch;
              i += 1;
              continue;
            }
            if (ch === '}' || ch === ']') {
              // Strip trailing comma before closing bracket/brace
              out = out.replace(/,\s*$/, '');
              if (stack.length > 0) stack.pop();
              out += ch;
              lastNonWsToken = ch;
              i += 1;
              continue;
            }
            out += ch;
            if (!/\s/.test(ch)) lastNonWsToken = ch;
            i += 1;
            continue;
          }

          // Inside a JSON string literal
          if (ch === '\\') {
            if (i + 1 >= len) {
              // Drop dangling backslash at EOF
              i += 1;
              continue;
            }
            const next = raw[i + 1];
            if (
              next === '"' ||
              next === '\\' ||
              next === '/' ||
              next === 'b' ||
              next === 'f' ||
              next === 'n' ||
              next === 'r' ||
              next === 't'
            ) {
              out += '\\' + next;
              i += 2;
              continue;
            }
            if (next === 'u') {
              const hex = raw.slice(i + 2, i + 6);
              if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                out += '\\u' + hex;
                i += 6;
                continue;
              }
              out += '\\\\u';
              i += 2;
              continue;
            }
            out += '\\\\' + next;
            i += 2;
            continue;
          }

          if (ch === '\n') {
            out += '\\n';
            i += 1;
            continue;
          }
          if (ch === '\r') {
            out += '\\r';
            i += 1;
            continue;
          }
          if (ch === '\t') {
            out += '\\t';
            i += 1;
            continue;
          }
          const code = ch.charCodeAt(0);
          if (code < 0x20) {
            out += `\\u${code.toString(16).padStart(4, '0')}`;
            i += 1;
            continue;
          }

          if (ch === '"') {
            const next = peekNextNonWs(i + 1);
            let isRealClose = false;

            if (next.ch === '') {
              isRealClose = true;
            } else if (stringIsKey) {
              isRealClose = next.ch === ':';
            } else if (next.ch === '}' || next.ch === ']') {
              isRealClose = true;
            } else if (next.ch === ',') {
              // Verify what follows the comma looks like a real next JSON key/value/close, not prose like `"foo", che...`
              const afterComma = peekNextNonWs(next.idx + 1);
              const top = stack[stack.length - 1];
              if (top === '{') {
                isRealClose = afterComma.ch === '"' || afterComma.ch === '}' || afterComma.ch === '';
              } else {
                isRealClose =
                  afterComma.ch === '"' ||
                  afterComma.ch === '{' ||
                  afterComma.ch === '[' ||
                  afterComma.ch === ']' ||
                  afterComma.ch === '-' ||
                  afterComma.ch === '' ||
                  /[0-9]/.test(afterComma.ch) ||
                  raw.slice(afterComma.idx, afterComma.idx + 4) === 'true' ||
                  raw.slice(afterComma.idx, afterComma.idx + 5) === 'false' ||
                  raw.slice(afterComma.idx, afterComma.idx + 4) === 'null';
              }
            }

            if (isRealClose) {
              inString = false;
              stringIsKey = false;
              out += '"';
              lastNonWsToken = '"';
            } else {
              // Unescaped double quote inside string prose/LaTeX -> escape it
              out += '\\"';
            }
            i += 1;
            continue;
          }

          out += ch;
          i += 1;
        }

        // If truncated inside a string, close the string cleanly
        if (inString) {
          // Ensure we don't end with an odd number of backslashes before the closing quote
          let bs = 0;
          for (let j = out.length - 1; j >= 0 && out[j] === '\\'; j--) bs += 1;
          if (bs % 2 === 1) out = out.slice(0, -1);
          out += '"';
          inString = false;
          // If it was a truncated object key without value, supply null so object closes cleanly
          if (stringIsKey) {
            out += ': null';
          }
        }

        // Clean incomplete trailing tokens at EOF (e.g. `, "key":` or `, ` or `:` without value)
        out = out.trimEnd();
        if (out.endsWith(':')) {
          out += ' null';
        }
        // Remove dangling incomplete property or trailing comma
        out = out.replace(/,\s*"(?:\\.|[^"\\])*"\s*:\s*$/, '');
        out = out.replace(/,\s*"(?:\\.|[^"\\])*"\s*$/, '');
        out = out.replace(/,\s*$/, '');

        // Close any still-open objects/arrays in LIFO order
        while (stack.length > 0) {
          const open = stack.pop();
          out = out.replace(/,\s*$/, '');
          out += open === '{' ? '}' : ']';
        }

        return out;
      };

      const tryParseAuditPayload = (
        rawText: string
      ): { ok: true; payload: ParsedAuditPayload; repaired: boolean } | { ok: false; error: Error } => {
        const cleaned = cleanJsonOutput(rawText);
        if (!cleaned) {
          return { ok: false, error: new Error('Il modello Gemini non ha restituito output testuale (risposta vuota).') };
        }

        let firstErr: Error = new Error('Impossibile interpretare il JSON restituito dal modello.');

        // Pass 1: strict native JSON.parse
        try {
          const direct = normalizeAndValidateAuditPayload(JSON.parse(cleaned));
          if (direct) return { ok: true, payload: direct, repaired: false };
        } catch (err) {
          firstErr = err instanceof Error ? err : new Error(String(err));
        }

        // Pass 2: LaTeX backslash & literal newline sanitizer -> native JSON.parse
        const sanitized = sanitizeLatexEscapesInJson(cleaned);
        try {
          const fromSanitized = normalizeAndValidateAuditPayload(JSON.parse(sanitized));
          if (fromSanitized) return { ok: true, payload: fromSanitized, repaired: true };
        } catch {
          // continue to structural repair
        }

        // Pass 3: Zero-dependency structural + quote + truncation repair on raw cleaned text
        try {
          const repairedRaw = repairMalformedJson(cleaned);
          const fromRawRepaired = normalizeAndValidateAuditPayload(JSON.parse(repairedRaw));
          if (fromRawRepaired) return { ok: true, payload: fromRawRepaired, repaired: true };
        } catch {
          // continue to sanitized repair
        }

        // Pass 4: Structural repair on pre-sanitized text
        try {
          const repairedSanitized = repairMalformedJson(sanitized);
          const fromSanitizedRepaired = normalizeAndValidateAuditPayload(JSON.parse(repairedSanitized));
          if (fromSanitizedRepaired) return { ok: true, payload: fromSanitizedRepaired, repaired: true };
        } catch {
          // fall through
        }

        return { ok: false, error: firstErr };
      };

      const extractUnaryInteractionText = (interaction: unknown): string => {
        if (!interaction || typeof interaction !== 'object') return '';
        const obj = interaction as {
          output_text?: string;
          outputs?: Array<{ type?: string; text?: string }>;
        };
        if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
          return obj.output_text.trim();
        }
        if (Array.isArray(obj.outputs)) {
          return obj.outputs
            .filter((o) => o && o.type === 'text' && typeof o.text === 'string')
            .map((o) => o.text || '')
            .join('')
            .trim();
        }
        return '';
      };

      const repairAuditJsonWithLlm = async (brokenJson: string): Promise<ParsedAuditPayload | null> => {
        if (clientDisconnected) return null;
        emitStatus(
          lang === 'it'
            ? '3/3 · Auto-correzione automatica sintassi JSON del report...'
            : '3/3 · Automatically repairing report JSON syntax...'
        );
        try {
          const repairedInteraction = await ai.interactions.create({
            model: 'gemini-3.5-flash-lite',
            input:
              `Correggi esclusivamente la sintassi JSON di questo output malformato (es. virgolette non escapate, a-capo letterali, backslash LaTeX, parentesi non chiuse) preservando tutti i contenuti, le formule, i riscontri e le patch LaTeX. Restituisci SOLO JSON valido conforme allo schema.\n\n` +
              brokenJson.slice(0, 60_000),
            generation_config: { max_output_tokens: 16384 },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: AUDIT_RESPONSE_SCHEMA
            },
            stream: false,
            store: false
          });
          const fixedText = extractUnaryInteractionText(repairedInteraction);
          const attemptFix = tryParseAuditPayload(fixedText);
          return attemptFix.ok ? attemptFix.payload : null;
        } catch {
          return null;
        }
      };

      const candidateChain: Array<{
        model: string;
        thinkingLevel?: 'medium' | 'low';
        maxAttempts: number;
        label: string;
      }> = [
        { model: 'gemini-4-hydrogen', thinkingLevel: 'low', maxAttempts: 3, label: 'gemini-4-hydrogen' },
        { model: 'gemini-3.5-flash-lite', maxAttempts: 2, label: 'gemini-3.5-flash-lite' }
      ];

      type ParsedAuditPayload = Omit<
        ThesisAuditReport,
        | 'reportId'
        | 'generatedAtUtc'
        | 'folderId'
        | 'folderName'
        | 'focus'
        | 'modelUsed'
        | 'includedPdfName'
        | 'includedGroundTruth'
        | 'staticSummary'
        | 'groundTruthHighlightsUsed'
      >;

      let parsed: ParsedAuditPayload | null = null;
      let modelUsed = 'gemini-4-hydrogen';
      let lastErrorMessage = 'Errore durante la verifica della tesi.';
      let lastErrorStatus: number | null = null;
      let preferUnaryMode = false;

      outerLoop: for (let cIdx = 0; cIdx < candidateChain.length; cIdx++) {
        const cand = candidateChain[cIdx];
        if (cIdx > 0) {
          emitStatus(
            lang === 'it'
              ? `2/3 · Passaggio automatico al modello secondario ${cand.label}...`
              : `2/3 · Switching automatically to fallback model ${cand.label}...`
          );
        }

        for (let attempt = 1; attempt <= cand.maxAttempts; attempt++) {
          if (clientDisconnected) return;
          streamedChars = 0;

          if (cIdx === 0 && attempt === 1) {
            emitStatus(
              lang === 'it'
                ? includedPdfName
                  ? `2/3 · Analisi multimodale (LaTeX + PDF) con ${cand.label}...`
                  : `2/3 · Analisi scientifica, formule e bibliografia con ${cand.label}...`
                : `2/3 · Running scientific, formula & citation audit with ${cand.label}...`
            );
          }

          const useStreaming = !preferUnaryMode && attempt === 1;
          const genConfig = {
            ...(cand.thinkingLevel ? { thinking_level: cand.thinkingLevel } : {}),
            max_output_tokens: 16384
          };

          try {
            let candidateOutputs: string[] = [];

            if (useStreaming) {
              const stream = await ai.interactions.create({
                model: cand.model,
                input: inputBlocks,
                system_instruction: systemInstruction,
                generation_config: genConfig,
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: AUDIT_RESPONSE_SCHEMA
                },
                stream: true,
                store: false
              });
              let accumulated = '';
              let completedOutputText = '';
              let switchedToJsonStage = false;

              for await (const event of stream) {
                if (clientDisconnected) return;
                if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
                  accumulated += event.delta.text;
                  streamedChars = accumulated.length;
                  if (!switchedToJsonStage && streamedChars > 80) {
                    switchedToJsonStage = true;
                    emitStatus(
                      lang === 'it'
                        ? `3/3 · Generazione matrice formule, patch LaTeX e BibTeX (${cand.label})...`
                        : `3/3 · Generating formula matrix, LaTeX & BibTeX patches (${cand.label})...`
                    );
                  }
                } else if (event.event_type === 'interaction.completed') {
                  const maybeText = extractUnaryInteractionText(
                    (event as { interaction?: unknown }).interaction
                  );
                  if (maybeText && maybeText.length >= completedOutputText.length) {
                    completedOutputText = maybeText;
                  }
                }
              }

              // Try the longer candidate first, then the other
              candidateOutputs = [accumulated, completedOutputText]
                .filter((s) => s.trim().length > 0)
                .sort((a, b) => b.length - a.length);
            } else {
              emitStatus(
                lang === 'it'
                  ? `2/3 · Rigenerazione completa in modalità sicura con ${cand.label}...`
                  : `2/3 · Regenerating full report in safe mode with ${cand.label}...`
              );
              const interaction = await ai.interactions.create({
                model: cand.model,
                input: inputBlocks,
                system_instruction: systemInstruction,
                generation_config: genConfig,
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: AUDIT_RESPONSE_SCHEMA
                },
                stream: false,
                store: false
              });
              const unaryText = extractUnaryInteractionText(interaction);
              streamedChars = unaryText.length;
              if (unaryText) candidateOutputs = [unaryText];
            }

            if (candidateOutputs.length === 0) {
              throw new Error('Il modello Gemini non ha restituito output testuale (risposta vuota).');
            }

            let parseErr: Error = new Error('JSON del report non valido o troncato.');
            let repairedViaDeterminism = false;

            for (const rawCandidate of candidateOutputs) {
              const resParse = tryParseAuditPayload(rawCandidate);
              if (resParse.ok) {
                parsed = resParse.payload;
                repairedViaDeterminism = resParse.repaired;
                break;
              }
              parseErr = resParse.error;
            }

            // If deterministic repair failed on a substantial output (>= 900 chars), try silent LLM JSON repair
            const longestRaw = candidateOutputs[0];
            if (!parsed && longestRaw.length >= 900) {
              const llmRepaired = await repairAuditJsonWithLlm(longestRaw);
              if (llmRepaired) {
                parsed = llmRepaired;
                repairedViaDeterminism = true;
              }
            }

            if (!parsed) {
              // Truncated stream (e.g. cut off at pos 443) or unrecoverable JSON -> switch retries to unary mode
              preferUnaryMode = true;
              throw new SyntaxError(parseErr.message);
            }

            modelUsed =
              cIdx > 0
                ? `${cand.model} (fallback${repairedViaDeterminism ? ', auto-repaired' : ''})`
                : repairedViaDeterminism
                  ? `${cand.model} (auto-repaired)`
                  : cand.model;
            break outerLoop;
          } catch (attemptErr: unknown) {
            const extracted = extractGeminiErrorDetail(attemptErr);
            lastErrorMessage = extracted.message;
            lastErrorStatus = extracted.status;

            const isAuthOrClientErr =
              extracted.status === 401 ||
              extracted.status === 403 ||
              /API_KEY_INVALID|API key not valid|PERMISSION_DENIED|\b403\b|\b401\b/i.test(lastErrorMessage);
            if (isAuthOrClientErr) {
              break outerLoop;
            }

            const isJsonOrEmptyErr =
              attemptErr instanceof SyntaxError ||
              /JSON|Unterminated string|Unexpected end|risposta vuota/i.test(lastErrorMessage);
            if (isJsonOrEmptyErr) {
              preferUnaryMode = true;
            }

            const isTransient =
              isTransientUpstreamError(lastErrorMessage, extracted.status) || isJsonOrEmptyErr;

            if (isTransient && attempt < cand.maxAttempts) {
              const delayMs = isJsonOrEmptyErr
                ? 1200
                : Math.round(2200 * Math.pow(1.9, attempt - 1) + Math.random() * 600);
              emitStatus(
                isJsonOrEmptyErr
                  ? lang === 'it'
                    ? `JSON incompleto o interrotto: auto-ripristino e nuovo tentativo (${attempt + 1}/${cand.maxAttempts})...`
                    : `Incomplete/malformed JSON: auto-recovering (${attempt + 1}/${cand.maxAttempts})...`
                  : lang === 'it'
                    ? `Picco di carico su ${cand.label}: nuovo tentativo (${attempt + 1}/${cand.maxAttempts}) tra ${Math.ceil(delayMs / 1000)}s...`
                    : `High demand on ${cand.label}: retrying (${attempt + 1}/${cand.maxAttempts}) in ${Math.ceil(delayMs / 1000)}s...`
              );
              await new Promise((r) => setTimeout(r, delayMs));
              continue;
            }

            if (!isTransient && cIdx === candidateChain.length - 1) {
              break outerLoop;
            }
            // Otherwise move to next fallback model in candidateChain
            break;
          }
        }
      }

      if (!parsed) {
        const isHighDemand =
          lastErrorStatus === 503 || /503|UNAVAILABLE|high demand|overloaded/i.test(lastErrorMessage);
        const isRateLimit =
          lastErrorStatus === 429 || /RESOURCE_EXHAUSTED|\b429\b/i.test(lastErrorMessage);
        const isAuth =
          lastErrorStatus === 403 ||
          lastErrorStatus === 401 ||
          /API_KEY_INVALID|API key not valid|PERMISSION_DENIED|\b403\b/i.test(lastErrorMessage);
        const isJsonErr = /JSON|Unterminated string|Unexpected end/i.test(lastErrorMessage);
        const statusCode = isAuth ? 403 : isRateLimit ? 429 : isHighDemand ? 503 : lastErrorStatus || 502;
        const friendlyMsg = isAuth
          ? lang === 'it'
            ? 'Chiave Gemini API non valida o non autorizzata: verifica GEMINI_API_KEY nel pannello Settings > Secrets (o nel file .env locale).'
            : 'Invalid or unauthorized Gemini API key: please check GEMINI_API_KEY in Settings > Secrets (or your local .env).'
          : isHighDemand
            ? lang === 'it'
              ? 'I server Gemini stanno registrando un picco temporaneo di traffico (503) su tutti i modelli disponibili. Riprova tra 20-30 secondi cliccando "Riprova Verifica".'
              : 'Gemini servers are experiencing a temporary high-demand spike (503). Please try again in 20-30 seconds.'
            : isRateLimit
              ? lang === 'it'
                ? 'Quota temporanea Gemini esaurita (429). Attendi qualche secondo o verifica la chiave API nel pannello Settings > Secrets.'
                : 'Gemini quota temporarily exhausted (429). Wait briefly or check your API key in Settings > Secrets.'
              : isJsonErr
                ? lang === 'it'
                  ? 'La risposta JSON del modello è stata troncata ripetutamente anche dopo auto-riparazione. Clicca "Riprova Verifica" oppure seleziona un focus mirato (es. Formule & Riferimenti) o escludi il PDF allegato.'
                  : 'Model JSON output was repeatedly truncated even after auto-repair. Click "Retry Audit" or run with a targeted focus.'
                : lastErrorMessage;
        failRequest(statusCode, friendlyMsg);
        return;
      }

      const report: ThesisAuditReport = {
        reportId: `audit_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        generatedAtUtc: new Date().toISOString(),
        folderId,
        folderName,
        focus,
        modelUsed,
        includedPdfName,
        includedGroundTruth: includeGroundTruth && Boolean(groundTruthText),
        executiveSummary: parsed.executiveSummary,
        readinessStatus: parsed.readinessStatus,
        readinessRationale: parsed.readinessRationale,
        evaluationMatrix: parsed.evaluationMatrix,
        staticSummary,
        findings: parsed.findings,
        missingTopicsChecklist: parsed.missingTopicsChecklist,
        groundTruthHighlightsUsed: groundTruthHighlights,
        chapterCompleteness: parsed.chapterCompleteness,
        formulaAudit: parsed.formulaAudit,
        scientificValidation: parsed.scientificValidation,
        citationAudit: parsed.citationAudit,
        bibtexPatches: parsed.bibtexPatches
      };

      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }

      if (streamStarted) {
        writeNdjson({ type: 'result', report });
        if (!res.writableEnded) res.end();
      } else {
        res.json(report);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Errore durante la verifica della tesi.';
      const status = /RESOURCE_EXHAUSTED|\b429\b/i.test(msg)
        ? 429
        : /503|UNAVAILABLE|high demand|overloaded/i.test(msg)
          ? 503
          : /API_KEY_INVALID|PERMISSION_DENIED|\b403\b/i.test(msg)
            ? 403
            : 500;
      failRequest(status, msg);
    }
  });

  app.post('/api/thesis-audit/compile', largeJsonParser, async (req: Request, res: Response) => {
    const startMs = Date.now();
    const rawMain = typeof req.body?.mainFile === 'string' ? req.body.mainFile : '';
    const mainFile = sanitizeRelativePath(rawMain);
    const rawFiles = req.body?.files && typeof req.body.files === 'object' ? (req.body.files as Record<string, unknown>) : {};
    const rawAssets =
      req.body?.assets && typeof req.body.assets === 'object' ? (req.body.assets as Record<string, unknown>) : {};

    const cleanFiles: Record<string, string> = {};
    for (const [key, val] of Object.entries(rawFiles)) {
      const safeKey = sanitizeRelativePath(key);
      if (safeKey && typeof val === 'string' && val.length <= MAX_TEXT_FILE_BYTES) {
        cleanFiles[safeKey] = val;
      }
    }

    if (!mainFile || !cleanFiles[mainFile]) {
      res.status(400).json({ error: 'File principale LaTeX non trovato nel progetto corrente.' });
      return;
    }

    const { resolvedLatex, filesIncluded, diagnostics: inputDiagnostics } = resolveMultiFileLatex(mainFile, cleanFiles);
    const staticCheck = runStaticLatexAnalysis(
      Object.entries(cleanFiles).map(([relativePath, content]) => ({ relativePath, content })),
      [...Object.keys(cleanFiles), ...Object.keys(rawAssets)]
    );

    const staticCompileDiagnostics: CompileDiagnostic[] = [
      ...inputDiagnostics,
      ...staticCheck.diagnostics
        .filter((d) => d.code !== 'MISSING_INPUT')
        .map((d) => ({
          file: d.file,
          line: d.line,
          severity: d.severity,
          message: `[${d.code}] ${d.message}`
        }))
    ];

    const caps = await detectHostCompilerCapabilities();

    // Engine 1: Native pdflatex / xelatex when available on the host machine
    if (caps.nativeCompilerAvailable && (caps.compilerName === 'pdflatex' || caps.compilerName === 'xelatex')) {
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cw-latex-'));
      try {
        // Write all sanitized project files into isolated sandbox dir
        for (const [relPath, content] of Object.entries(cleanFiles)) {
          const dest = path.resolve(tempDir, relPath);
          if (!dest.startsWith(tempDir + path.sep)) continue;
          await fs.mkdir(path.dirname(dest), { recursive: true });
          await fs.writeFile(dest, content, 'utf8');
        }
        // Write optional base64 image assets
        for (const [relPath, dataUri] of Object.entries(rawAssets)) {
          const safeAsset = sanitizeRelativePath(relPath);
          if (!safeAsset || typeof dataUri !== 'string') continue;
          const m = /^data:image\/[a-zA-Z0-9+.-]+;base64,([A-Za-z0-9+/=]+)$/.exec(dataUri);
          if (!m) continue;
          const dest = path.resolve(tempDir, safeAsset);
          if (!dest.startsWith(tempDir + path.sep)) continue;
          await fs.mkdir(path.dirname(dest), { recursive: true });
          await fs.writeFile(dest, Buffer.from(m[1], 'base64'));
        }

        const mainBaseName = path.basename(mainFile);
        const mainStem = mainBaseName.replace(/\.tex$/i, '');
        const mainDir = path.dirname(path.resolve(tempDir, mainFile));
        const args = ['-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', mainBaseName];
        const hasBibFiles = Object.keys(cleanFiles).some((k) => k.toLowerCase().endsWith('.bib'));
        const usesBiblatex = /\\usepackage(?:\[[^\]]*\])?\{biblatex\}/.test(cleanFiles[mainFile] || '');

        let rawLog = '';
        let lastPassLog = '';
        let compileFailed = false;

        const runTexPass = async (label: string): Promise<boolean> => {
          try {
            const { stdout, stderr } = await execFileAsync(caps.compilerName!, args, {
              cwd: mainDir,
              timeout: 30_000,
              maxBuffer: 4 * 1024 * 1024
            });
            lastPassLog = `${stdout}\n${stderr}`;
            rawLog += `\n--- ${label} (${caps.compilerName}) ---\n${lastPassLog}`;
            return true;
          } catch (execErr: unknown) {
            compileFailed = true;
            const errObj = execErr as { stdout?: string; stderr?: string; message?: string };
            lastPassLog = `${errObj.stdout || ''}\n${errObj.stderr || errObj.message || ''}`;
            rawLog += `\n--- ${label} FAILED ---\n${lastPassLog}`;
            return false;
          }
        };

        // Pass 1
        const pass1Ok = await runTexPass('Pass 1');

        // Optional bibliography pass (biber or bibtex) so \cite{} warnings resolve automatically
        let ranBibPass = false;
        if (pass1Ok && hasBibFiles) {
          const bibBin = usesBiblatex ? 'biber' : 'bibtex';
          try {
            const { stdout, stderr } = await execFileAsync(bibBin, [mainStem], {
              cwd: mainDir,
              timeout: 20_000,
              maxBuffer: 2 * 1024 * 1024
            });
            rawLog += `\n--- Bibliography (${bibBin}) ---\n${stdout}\n${stderr}`;
            ranBibPass = true;
          } catch {
            // bibtex/biber not installed or no citations; proceed cleanly
          }
        }

        // Pass 2 (and Pass 3 if bibliography ran or labels still changed)
        if (pass1Ok) {
          const pass2Ok = await runTexPass('Pass 2');
          if (pass2Ok && (ranBibPass || /Rerun to get cross-references right|Label\(s\) may have changed/i.test(lastPassLog))) {
            await runTexPass('Pass 3');
          }
        }

        const pdfPath = path.resolve(mainDir, `${mainStem}.pdf`);
        let pdfBase64: string | null = null;
        if (pdfPath.startsWith(tempDir + path.sep) && fsSync.existsSync(pdfPath)) {
          const pdfBuf = await fs.readFile(pdfPath);
          pdfBase64 = pdfBuf.toString('base64');
        }

        // Parse diagnostics ONLY from the final pass log (avoids phantom Pass 1 unresolved ref/cite warnings)
        const logDiagnostics = parsePdflatexLog(lastPassLog || rawLog, mainFile, Object.keys(cleanFiles));
        const result: CompileResult = {
          ok: !compileFailed && Boolean(pdfBase64),
          engine: 'native_pdflatex',
          compilerLabel: `${caps.compilerName} (nativo${ranBibPass ? ' + bib' : ''})`,
          compiledAtUtc: new Date().toISOString(),
          durationMs: Date.now() - startMs,
          mainFile,
          pdfBase64,
          resolvedLatex,
          diagnostics: logDiagnostics.length > 0 ? logDiagnostics : staticCompileDiagnostics,
          rawLog: rawLog.trim().slice(-18_000),
          filesIncluded
        };
        res.json(result);
        return;
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }

    // Engine 2: Instant Multi-File Browser Typeset Engine (A4 + KaTeX) when TeX Live is not installed
    const errorCount = staticCompileDiagnostics.filter((d) => d.severity === 'error').length;
    const warnCount = staticCompileDiagnostics.filter((d) => d.severity === 'warning').length;
    const syntheticLog = [
      `CasualWatt Overleaf-Style Typeset Engine (Browser A4 + KaTeX)`,
      `Main document: ${mainFile}`,
      `Files resolved via \\input: ${filesIncluded.join(', ')}`,
      `Labels indexed: ${staticCheck.labelsDefined} · Cross-references checked: ${staticCheck.refsChecked}`,
      `Diagnostics: ${errorCount} errori, ${warnCount} avvisi`,
      `Nota: Compilatore binario TeX Live (pdflatex) non rilevato su questo host; anteprima A4 con KaTeX attiva e ZIP Overleaf pronto per la compilazione PDF nativa.`
    ].join('\n');

    const result: CompileResult = {
      ok: errorCount === 0,
      engine: 'browser_typeset_a4',
      compilerLabel: 'Anteprima A4 + KaTeX (Browser)',
      compiledAtUtc: new Date().toISOString(),
      durationMs: Date.now() - startMs,
      mainFile,
      pdfBase64: null,
      resolvedLatex,
      diagnostics: staticCompileDiagnostics,
      rawLog: syntheticLog,
      filesIncluded
    };
    res.json(result);
  });

  app.post('/api/thesis-audit/fix-warnings', largeJsonParser, async (req: Request, res: Response) => {
    const rawMain = typeof req.body?.mainFile === 'string' ? req.body.mainFile : '';
    const mainFile = sanitizeRelativePath(rawMain);
    const lang = req.body?.lang === 'en' ? 'en' : 'it';
    const rawFiles =
      req.body?.files && typeof req.body.files === 'object' ? (req.body.files as Record<string, unknown>) : {};
    const rawDiagnostics = Array.isArray(req.body?.diagnostics) ? (req.body.diagnostics as CompileDiagnostic[]) : [];
    const rawLog = typeof req.body?.rawLog === 'string' ? req.body.rawLog : '';

    const working: Record<string, string> = {};
    for (const [key, val] of Object.entries(rawFiles)) {
      const safeKey = sanitizeRelativePath(key);
      if (safeKey && typeof val === 'string' && val.length <= MAX_TEXT_FILE_BYTES) {
        working[safeKey] = val;
      }
    }

    if (Object.keys(working).length === 0) {
      res.status(400).json({ error: 'Nessun file LaTeX caricato da correggere.' });
      return;
    }

    const effectiveMain =
      (mainFile && working[mainFile] ? mainFile : Object.keys(working).find((k) => k.endsWith('.tex'))) ||
      Object.keys(working)[0];

    // If rawLog came from native pdflatex, re-parse with exact file-stack tracking to improve file attribution
    const enrichedDiagnostics: CompileDiagnostic[] =
      rawLog && rawDiagnostics.some((d) => d.file === effectiveMain)
        ? (() => {
            const lastPassMarker = rawLog.lastIndexOf('--- Pass ');
            const finalSlice = lastPassMarker >= 0 ? rawLog.slice(lastPassMarker) : rawLog;
            const reparsed = parsePdflatexLog(finalSlice, effectiveMain, Object.keys(working));
            return reparsed.length > 0 ? reparsed : rawDiagnostics;
          })()
        : rawDiagnostics;

    const appliedFixes: Array<{ file: string; reason: string }> = [];
    const changedSet = new Set<string>();
    const resolvedDiagIndices = new Set<number>();

    // Collect all existing \label{...} and BibTeX / \bibitem keys across the project
    const allLabels = new Set<string>();
    const allBibKeys = new Set<string>();
    for (const [relPath, content] of Object.entries(working)) {
      if (relPath.toLowerCase().endsWith('.bib')) {
        for (const m of content.matchAll(/@[a-zA-Z]+\s*\{\s*([^,\s}]+)\s*,/g)) {
          allBibKeys.add(m[1].trim());
        }
        continue;
      }
      if (!relPath.toLowerCase().endsWith('.tex')) continue;
      for (const m of content.matchAll(/\\label\{([^}]+)\}/g)) {
        allLabels.add(m[1].trim());
      }
      for (const m of content.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
        allBibKeys.add(m[1].trim());
      }
    }
    const labelList = Array.from(allLabels);
    const bibKeyList = Array.from(allBibKeys);

    // Helper: ensure a preamble line exists right before \begin{document}
    const injectIntoMainPreamble = (snippet: string, reason: string, guardRegex: RegExp): boolean => {
      const mainText = working[effectiveMain];
      if (!mainText || guardRegex.test(mainText) || !/\\begin\{document\}/.test(mainText)) return false;
      const idx = mainText.indexOf('\\begin{document}');
      working[effectiveMain] =
        mainText.slice(0, idx).trimEnd() + '\n' + snippet.trim() + '\n\n' + mainText.slice(idx);
      changedSet.add(effectiveMain);
      appliedFixes.push({ file: effectiveMain, reason });
      return true;
    };

    // Helper: locate the real file & 0-indexed line for any diagnostic (even if pdflatex pointed to main_tesi.tex)
    const resolveDiagnosticLocation = (
      diag: CompileDiagnostic
    ): { fileKey: string; lineIdx: number } => {
      const directKey =
        Object.keys(working).find((k) => k.toLowerCase() === (diag.file || '').toLowerCase()) ||
        Object.keys(working).find((k) =>
          k.toLowerCase().endsWith(`/${path.posix.basename(diag.file || '').toLowerCase()}`)
        ) ||
        effectiveMain;
      const directContent = working[directKey] || '';
      const directLines = directContent.split(/\r?\n/);

      // Check if directKey + diag.line looks trustworthy
      const lineIdx = diag.line && diag.line > 0 ? diag.line - 1 : -1;
      const lineIsInputOnly =
        lineIdx >= 0 && lineIdx < directLines.length && /^\s*\\(?:input|include)\{/.test(directLines[lineIdx]);
      if (directKey !== effectiveMain && lineIdx >= 0 && lineIdx < directLines.length) {
        return { fileKey: directKey, lineIdx };
      }

      // Extract distinctive tokens from the warning message (excerpt «...», Citation '...', Reference '...', Label '...')
      const quoteExcerpt = /«([^»]{5,})»/.exec(diag.message)?.[1];
      const citedKey = /Citation [`'‘]([^`'’]+)[`'’]/i.exec(diag.message)?.[1];
      const refKey = /Reference [`'‘]([^`'’]+)[`'’]/i.exec(diag.message)?.[1];
      const labelKey = /Label [`'‘]([^`'’]+)[`'’]/i.exec(diag.message)?.[1];

      const searchPatterns: string[] = [];
      if (citedKey) searchPatterns.push(citedKey);
      if (refKey) searchPatterns.push(refKey);
      if (labelKey) searchPatterns.push(`\\label{${labelKey}}`);
      if (quoteExcerpt) {
        // Pick the longest informative word/token (e.g. identifier or phrase) from the box excerpt
        const words = quoteExcerpt
          .split(/\s+/)
          .filter((w) => w.length >= 6 && !/^[0-9.,%-]+$/.test(w))
          .sort((a, b) => b.length - a.length);
        if (words[0]) searchPatterns.push(words[0].replace(/[-–—]+$/, ''));
        if (words[1]) searchPatterns.push(words[1].replace(/[-–—]+$/, ''));
      }

      for (const pat of searchPatterns) {
        if (!pat || pat.length < 3) continue;
        for (const [k, text] of Object.entries(working)) {
          if (!k.toLowerCase().endsWith('.tex')) continue;
          const fileLines = text.split(/\r?\n/);
          for (let i = 0; i < fileLines.length; i++) {
            if (fileLines[i].includes(pat)) {
              return { fileKey: k, lineIdx: i };
            }
          }
        }
      }

      if (lineIdx >= 0 && lineIdx < directLines.length && !lineIsInputOnly) {
        return { fileKey: directKey, lineIdx };
      }
      return { fileKey: directKey, lineIdx: Math.max(0, Math.min(Math.max(0, directLines.length - 1), lineIdx)) };
    };

    // =========================================================================
    // PHASE 1: Deterministic zero-risk LaTeX warning fixes
    // =========================================================================
    const hasOverfullWarn = enrichedDiagnostics.some((d) => /Overfull \\hbox/i.test(d.message));
    const hasFloatWarn = enrichedDiagnostics.some((d) => /float specifier|Float too large/i.test(d.message));
    const hasHyperrefPdfStringWarn = enrichedDiagnostics.some((d) =>
      /Token not allowed in a PDF string/i.test(d.message)
    );

    // 1a. Fix strict float specifiers ([h], [!h], [h!], and if float warning active also [t]/[b]/[ht]/[hb]) -> [htbp]
    for (const [relPath, content] of Object.entries(working)) {
      if (!relPath.toLowerCase().endsWith('.tex')) continue;
      let replaced = content.replace(/\\begin\{(figure|table)(\*?)\}\[(?:h!?|!h)\]/g, '\\begin{$1$2}[htbp]');
      if (hasFloatWarn) {
        replaced = replaced.replace(
          /\\begin\{(figure|table)(\*?)\}\[(?:!?[tb]|!?h[tb]|!?[tb]h)\]/g,
          '\\begin{$1$2}[htbp]'
        );
      }
      if (replaced !== content) {
        working[relPath] = replaced;
        changedSet.add(relPath);
        appliedFixes.push({
          file: relPath,
          reason:
            lang === 'it'
              ? 'Aggiornati gli specificatori float restrittivi ([h]/[ht]/[t]) in [htbp] per eliminare i warning di posizionamento.'
              : 'Updated restrictive float specifiers ([h]/[ht]/[t]) to [htbp] to resolve float placement warnings.'
        });
      }
    }
    enrichedDiagnostics.forEach((d, idx) => {
      if (/float specifier changed/i.test(d.message) && changedSet.size > 0) {
        resolvedDiagIndices.add(idx);
      }
    });

    // 1b. Fix Package fancyhdr Warning: \headheight is too small (Xpt): Make it at least Ypt
    for (let idx = 0; idx < enrichedDiagnostics.length; idx++) {
      const m = /headheight is too small[^:]*:\s*Make it at least ([0-9.]+)pt/i.exec(enrichedDiagnostics[idx].message);
      if (!m) continue;
      const neededPt = Math.ceil(Number(m[1]) + 0.1);
      if (!Number.isFinite(neededPt) || neededPt < 12 || neededPt > 120) continue;
      const mainText = working[effectiveMain] || '';
      if (/headheight\s*=\s*[0-9.]+pt/.test(mainText)) {
        const updated = mainText.replace(/headheight\s*=\s*[0-9.]+pt/, `headheight=${neededPt}pt`);
        if (updated !== mainText) {
          working[effectiveMain] = updated;
          changedSet.add(effectiveMain);
          appliedFixes.push({
            file: effectiveMain,
            reason:
              lang === 'it'
                ? `Aggiornato headheight=${neededPt}pt in geometry per eliminare il warning fancyhdr.`
                : `Updated headheight=${neededPt}pt in geometry to eliminate fancyhdr warning.`
          });
          resolvedDiagIndices.add(idx);
        }
      } else if (
        injectIntoMainPreamble(
          `% Correzione automatica warning fancyhdr headheight\n\\setlength{\\headheight}{${neededPt}pt}`,
          lang === 'it'
            ? `Aggiunto \\setlength{\\headheight}{${neededPt}pt} nel preambolo per eliminare il warning fancyhdr.`
            : `Added \\setlength{\\headheight}{${neededPt}pt} in preamble to fix fancyhdr warning.`,
          new RegExp(`\\\\setlength\\{\\\\headheight\\}\\{${neededPt}pt\\}`)
        )
      ) {
        resolvedDiagIndices.add(idx);
      }
    }

    // 1c. Fix Overfull \hbox: preamble tolerance/emergencystretch + xurl + automatic \resizebox on overflowing tabulars
    if (hasOverfullWarn && working[effectiveMain]) {
      const mainText = working[effectiveMain];
      if (!/\\emergencystretch/.test(mainText)) {
        injectIntoMainPreamble(
          `% Riduzione automatica warning Overfull \\hbox\n\\emergencystretch=3em\n\\tolerance=1500\n\\hbadness=10000`,
          lang === 'it'
            ? 'Aggiunti \\emergencystretch=3em e \\tolerance=1500 nel preambolo per assorbire i warning Overfull \\hbox.'
            : 'Added \\emergencystretch=3em and \\tolerance=1500 in preamble to absorb Overfull \\hbox warnings.',
          /\\emergencystretch/
        );
      } else if (/\\emergencystretch\s*=\s*1\.5em/.test(mainText)) {
        working[effectiveMain] = mainText.replace(
          /\\emergencystretch\s*=\s*1\.5em/,
          '\\emergencystretch=3em\n\\tolerance=1500\n\\hbadness=10000'
        );
        changedSet.add(effectiveMain);
        appliedFixes.push({
          file: effectiveMain,
          reason:
            lang === 'it'
              ? 'Potenziato \\emergencystretch a 3em con \\tolerance=1500 per ridurre gli Overfull \\hbox residui.'
              : 'Upgraded \\emergencystretch to 3em with \\tolerance=1500 to resolve remaining Overfull \\hbox warnings.'
        });
      }

      // Ensure xurl when hyperref/url is present so long URLs & paths break cleanly
      const updatedMain = working[effectiveMain];
      if (
        (/\\usepackage(?:\[[^\]]*\])?\{(?:hyperref|url)\}/.test(updatedMain) || /\\url\{/.test(updatedMain)) &&
        !/\\usepackage(?:\[[^\]]*\])?\{xurl\}/.test(updatedMain)
      ) {
        const hyperrefIdx = updatedMain.search(/\\usepackage(?:\[[^\]]*\])?\{hyperref\}/);
        if (hyperrefIdx >= 0) {
          working[effectiveMain] =
            updatedMain.slice(0, hyperrefIdx) +
            '\\usepackage{xurl}\n' +
            updatedMain.slice(hyperrefIdx);
          changedSet.add(effectiveMain);
          appliedFixes.push({
            file: effectiveMain,
            reason:
              lang === 'it'
                ? 'Aggiunto \\usepackage{xurl} prima di hyperref per spezzare automaticamente URL e percorsi lunghi.'
                : 'Added \\usepackage{xurl} before hyperref to break long URLs and file paths cleanly.'
          });
        }
      }

      // Automatically wrap overflowing \begin{tabular}...\end{tabular} tables with \resizebox{\linewidth}{!}{...}
      const wrappedTableKeys = new Set<string>();
      for (let idx = 0; idx < enrichedDiagnostics.length; idx++) {
        const d = enrichedDiagnostics[idx];
        if (!/Overfull \\hbox/i.test(d.message)) continue;
        const loc = resolveDiagnosticLocation(d);
        const content = working[loc.fileKey];
        if (!content) continue;
        const lines = content.split(/\r?\n/);

        // Search around loc.lineIdx (+/- 8 lines) for an enclosing \begin{tabular}...\end{tabular}
        let tabStart = -1;
        let tabEnd = -1;
        for (let up = Math.min(lines.length - 1, loc.lineIdx + 3); up >= Math.max(0, loc.lineIdx - 45); up--) {
          if (/\\end\{tabular\}/.test(lines[up]) && up < loc.lineIdx - 1) break;
          if (/\\begin\{tabular\}\{/.test(lines[up])) {
            tabStart = up;
            break;
          }
        }
        if (tabStart >= 0) {
          for (let dn = tabStart; dn < Math.min(lines.length, tabStart + 80); dn++) {
            if (/\\end\{tabular\}/.test(lines[dn])) {
              tabEnd = dn;
              break;
            }
          }
        }
        if (tabStart >= 0 && tabEnd >= tabStart) {
          const prevLine = tabStart > 0 ? lines[tabStart - 1] : '';
          const startLine = lines[tabStart];
          const alreadyResized =
            /\\(?:resizebox|adjustbox|scalebox)\b/.test(prevLine) ||
            /\\(?:resizebox|adjustbox|scalebox)\b/.test(startLine);
          const tableKey = `${loc.fileKey}:${tabStart}`;
          if (!alreadyResized && !wrappedTableKeys.has(tableKey)) {
            wrappedTableKeys.add(tableKey);
            const indent = /^\s*/.exec(lines[tabStart])?.[0] || '';
            lines[tabStart] = `${indent}\\resizebox{\\linewidth}{!}{%\n${lines[tabStart]}`;
            lines[tabEnd] = `${lines[tabEnd]}\n${indent}}`;
            working[loc.fileKey] = lines.join(content.includes('\r\n') ? '\r\n' : '\n');
            changedSet.add(loc.fileKey);
            resolvedDiagIndices.add(idx);
            appliedFixes.push({
              file: loc.fileKey,
              reason:
                lang === 'it'
                  ? `Adattata automaticamente la tabella alla riga ${tabStart + 1} con \\resizebox{\\linewidth}{!}{...} per eliminare l'Overfull \\hbox.`
                  : `Wrapped overflowing tabular at line ${tabStart + 1} with \\resizebox{\\linewidth}{!}{...} to eliminate Overfull \\hbox.`
            });
            // Make sure graphicx is loaded
            injectIntoMainPreamble(
              '\\usepackage{graphicx}',
              lang === 'it'
                ? 'Aggiunto \\usepackage{graphicx} nel preambolo per supportare \\resizebox sulle tabelle.'
                : 'Added \\usepackage{graphicx} in preamble to support \\resizebox on tables.',
              /\\usepackage(?:\[[^\]]*\])?\{graphicx\}/
            );
          } else if (alreadyResized) {
            // Already wrapped
          }
        }
      }
    }

    // 1d. Fix hyperref "Token not allowed in a PDF string" on section/chapter headings containing inline math $...$
    if (hasHyperrefPdfStringWarn) {
      const mathToPlain = (mathExpr: string): string =>
        mathExpr
          .replace(/\\(?:text|mathrm|mathbf|mathit|texttt)\{([^}]*)\}/g, '$1')
          .replace(/\\times\b/g, 'x')
          .replace(/\\pm\b/g, '+/-')
          .replace(/\\leq?\b/g, '<=')
          .replace(/\\geq?\b/g, '>=')
          .replace(/\\approx\b/g, '~')
          .replace(/\\alpha\b/g, 'alpha')
          .replace(/\\beta\b/g, 'beta')
          .replace(/\\Delta\b/g, 'Delta')
          .replace(/\\sigma\b/g, 'sigma')
          .replace(/\\mu\b/g, 'mu')
          .replace(/\\[a-zA-Z]+/g, '')
          .replace(/[{}^_]/g, '')
          .replace(/\s+/g, ' ')
          .trim() || 'formula';

      for (const [relPath, content] of Object.entries(working)) {
        if (!relPath.toLowerCase().endsWith('.tex')) continue;
        let touched = false;
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (
            !/\\(?:part|chapter|section|subsection|subsubsection)\*?\{/.test(line) ||
            line.includes('\\texorpdfstring') ||
            !line.includes('$')
          ) {
            continue;
          }
          const replacedLine = line.replace(/\$([^$]+)\$/g, (_m, inner: string) => {
            touched = true;
            return `\\texorpdfstring{$${inner}$}{${mathToPlain(inner)}}`;
          });
          lines[i] = replacedLine;
        }
        if (touched) {
          working[relPath] = lines.join(content.includes('\r\n') ? '\r\n' : '\n');
          changedSet.add(relPath);
          appliedFixes.push({
            file: relPath,
            reason:
              lang === 'it'
                ? 'Wrappate espressioni matematiche nei titoli di sezione con \\texorpdfstring per eliminare i warning hyperref.'
                : 'Wrapped inline math in section headings with \\texorpdfstring to eliminate hyperref PDF string warnings.'
          });
        }
      }
    }

    // 1e. Auto-fix close typos in unresolved \ref{...} / \eqref{...}
    for (const [relPath, content] of Object.entries(working)) {
      if (!relPath.toLowerCase().endsWith('.tex')) continue;
      const fixedKeys: string[] = [];

      const nextContent = content.replace(
        /(\\(?:eq|page|auto|c|C)?ref)\{([^}]+)\}/g,
        (full, cmd: string, rawKey: string) => {
          const key = rawKey.trim();
          if (allLabels.has(key)) return full;
          const lowerMatch = labelList.find((l) => l.toLowerCase() === key.toLowerCase());
          if (lowerMatch) {
            fixedKeys.push(`${key} -> ${lowerMatch}`);
            return `${cmd}{${lowerMatch}}`;
          }
          let bestLabel = '';
          let bestDist = 3;
          for (const cand of labelList) {
            const dist = levenshteinDistance(key.toLowerCase(), cand.toLowerCase());
            if (dist < bestDist) {
              bestDist = dist;
              bestLabel = cand;
            }
          }
          if (bestLabel && bestDist <= 2) {
            fixedKeys.push(`${key} -> ${bestLabel}`);
            return `${cmd}{${bestLabel}}`;
          }
          return full;
        }
      );

      if (fixedKeys.length > 0 && nextContent !== content) {
        working[relPath] = nextContent;
        changedSet.add(relPath);
        appliedFixes.push({
          file: relPath,
          reason:
            lang === 'it'
              ? `Corretti riferimenti incrociati \\ref: ${fixedKeys.join(', ')}`
              : `Fixed cross-references \\ref: ${fixedKeys.join(', ')}`
        });
      }
    }

    // 1f. Auto-fix close typos in unresolved \cite{...} against existing .bib / \bibitem keys
    if (bibKeyList.length > 0) {
      for (const [relPath, content] of Object.entries(working)) {
        if (!relPath.toLowerCase().endsWith('.tex')) continue;
        const fixedCites: string[] = [];

        const nextContent = content.replace(
          /(\\(?:auto|text|parenc|foot|full)?cite[pt]?\*?(?:\[[^\]]*\])*)\{([^}]+)\}/g,
          (full, cmd: string, rawKeyList: string) => {
            const keys = rawKeyList.split(',').map((k) => k.trim());
            let changedAny = false;
            const mapped = keys.map((key) => {
              if (!key || allBibKeys.has(key)) return key;
              const lowerMatch = bibKeyList.find((b) => b.toLowerCase() === key.toLowerCase());
              if (lowerMatch) {
                changedAny = true;
                fixedCites.push(`${key} -> ${lowerMatch}`);
                return lowerMatch;
              }
              let bestBib = '';
              let bestDist = 3;
              for (const cand of bibKeyList) {
                const dist = levenshteinDistance(key.toLowerCase(), cand.toLowerCase());
                if (dist < bestDist) {
                  bestDist = dist;
                  bestBib = cand;
                }
              }
              if (bestBib && bestDist <= 2) {
                changedAny = true;
                fixedCites.push(`${key} -> ${bestBib}`);
                return bestBib;
              }
              return key;
            });
            return changedAny ? `${cmd}{${mapped.join(', ')}}` : full;
          }
        );

        if (fixedCites.length > 0 && nextContent !== content) {
          working[relPath] = nextContent;
          changedSet.add(relPath);
          appliedFixes.push({
            file: relPath,
            reason:
              lang === 'it'
                ? `Corrette chiavi \\cite con refusi: ${fixedCites.join(', ')}`
                : `Fixed typo'd \\cite keys: ${fixedCites.join(', ')}`
          });
        }
      }
    }

    // =========================================================================
    // PHASE 2: Gemini surgical fixer for ALL remaining warnings/errors
    // (remaining Overfull \hbox, hyperref, missing citations, broken refs,
    //  duplicate labels, font warnings, unclosed envs, TODO/?? markers)
    // =========================================================================
    const postStatic = runStaticLatexAnalysis(
      Object.entries(working).map(([relativePath, content]) => ({ relativePath, content })),
      Object.keys(working)
    );
    const remainingStaticDiags: CompileDiagnostic[] = postStatic.diagnostics.map((d) => ({
      file: d.file,
      line: d.line,
      severity: d.severity,
      message: `[${d.code}] ${d.message}`
    }));

    const remainingNativeDiags = enrichedDiagnostics.filter((d, idx) => {
      if (resolvedDiagIndices.has(idx)) return false;
      // Skip pure summary echoes
      if (
        /LaTeX Warning:\s*(?:There were undefined references|There were multiply-defined labels|Label\(s\) may have changed)/i.test(
          d.message
        )
      ) {
        return false;
      }
      // Avoid duplicating static diagnostics already included in remainingStaticDiags
      if (
        /^\[(UNRESOLVED_REF|UNRESOLVED_CITE|PLACEHOLDER_MARKER|UNCLOSED_ENV|MISMATCHED_ENV|UNMATCHED_END|MISSING_INPUT)\]/.test(
          d.message
        )
      ) {
        return false;
      }
      return true;
    });

    const remainingAll: CompileDiagnostic[] = [...remainingStaticDiags, ...remainingNativeDiags].slice(0, 30);
    let phase2Note: string | null = null;

    const ai = createGeminiClient();
    if (!ai && remainingAll.length > 0 && appliedFixes.length === 0) {
      phase2Note =
        lang === 'it'
          ? 'Chiave GEMINI_API_KEY non configurata sul server: eseguiti solo i fix deterministici.'
          : 'GEMINI_API_KEY is not configured on the server: only deterministic fixes ran.';
    }

    if (ai && remainingAll.length > 0) {
      const contextBlocks: string[] = [];
      const seenWindows = new Set<string>();
      const normalizedDiagsForPrompt: string[] = [];

      const addWindow = (fileKey: string, centerIdx: number) => {
        const content = working[fileKey];
        if (!content) return;
        const lines = content.split(/\r?\n/);
        const start = Math.max(0, centerIdx - 12);
        const end = Math.min(lines.length, centerIdx + 14);
        const winKey = `${fileKey}:${Math.floor(start / 10)}`;
        if (seenWindows.has(winKey)) return;
        seenWindows.add(winKey);
        const excerpt = lines
          .slice(start, end)
          .map((l, idx) => `${start + idx + 1}: ${l}`)
          .join('\n');
        contextBlocks.push(`=== ${fileKey} (righe ${start + 1}-${end}) ===\n${excerpt}`);
      };

      for (let dIdx = 0; dIdx < Math.min(remainingAll.length, 20); dIdx++) {
        const diag = remainingAll[dIdx];
        const loc = resolveDiagnosticLocation(diag);
        normalizedDiagsForPrompt.push(
          `${dIdx + 1}. [${diag.severity}] ${loc.fileKey}:${loc.lineIdx + 1} — ${diag.message}`
        );
        addWindow(loc.fileKey, loc.lineIdx);

        // If multiply-defined label, include ALL occurrences across all files
        const multLabel = /Label [`'‘]([^`'’]+)[`'’] multiply defined/i.exec(diag.message)?.[1];
        if (multLabel) {
          for (const [k, text] of Object.entries(working)) {
            if (!k.toLowerCase().endsWith('.tex')) continue;
            const fileLines = text.split(/\r?\n/);
            fileLines.forEach((l, li) => {
              if (l.includes(`\\label{${multLabel}}`)) addWindow(k, li);
            });
          }
        }
      }

      const mainPreamble = (working[effectiveMain] || '').split('\\begin{document}')[0]?.slice(0, 3500) || '';

      const FIX_SCHEMA = {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          patches: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                file: { type: 'string' },
                originalSnippet: { type: 'string' },
                replacementSnippet: { type: 'string' },
                reason: { type: 'string' }
              },
              required: ['file', 'originalSnippet', 'replacementSnippet', 'reason']
            }
          },
          bibtexToAppend: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                citeKey: { type: 'string' },
                bibtexEntry: { type: 'string' },
                reason: { type: 'string' }
              },
              required: ['citeKey', 'bibtexEntry', 'reason']
            }
          }
        },
        required: ['summary', 'patches', 'bibtexToAppend']
      };

      const fixPrompt = [
        `Sei un esperto compilatore LaTeX. Risolvi in modo chirurgico e NON distruttivo TUTTI i seguenti warning ed errori LaTeX senza alterare i contenuti scientifici o i dati numerici della tesi.`,
        `Regole rigide:\n` +
          `- Per ogni patch, "originalSnippet" DEVE essere una copia LETTERALE ESATTA di 1-6 righe presenti nel file estratto (senza i numeri di riga "123: ").\n` +
          `- Per warning Overfull \\hbox su testo/\\texttt/identificativi: aggiungi punti di a-capo (\\- o \\allowbreak dopo underscore \\_) oppure usa \\sloppy/riformulazione minima; se è una tabella larga, racchiudila in \\resizebox{\\linewidth}{!}{...} o riduci \\tabcolsep/\\footnotesize; se è una formula lunga, usa split/multline/aligned.\n` +
          `- Per warning hyperref ("Token not allowed in a PDF string"): usa \\texorpdfstring{...}{...} nel titolo.\n` +
          `- Per warning UNRESOLVED_CITE o "Citation ... undefined": se esiste una chiave simile tra le chiavi BibTeX esistenti, correggi \\cite{...}; altrimenti aggiungi la voce BibTeX accurata in "bibtexToAppend".\n` +
          `- Per warning UNRESOLVED_REF o "Reference ... undefined": se esiste una \\label compatibile, aggiorna \\ref{...}; se la sezione/tabella/figura è priva di \\label, aggiungi la \\label mancante.\n` +
          `- Per warning "Label ... multiply defined": rinomina in modo univoco le \\label duplicate (es. suffisso _b) aggiornando eventuali \\ref locali.\n` +
          `- Per warning "Float too large": riduci leggermente altezza/larghezza della figura o usa \\footnotesize / \\resizebox sulla tabella.\n` +
          `- Per warning UNCLOSED_ENV / MISMATCHED_ENV: chiudi o allinea l'ambiente LaTeX.\n` +
          `- Per warning Font shape undefined: sostituisci la combinazione non supportata (es. \\textsc{\\textbf{...}} -> \\textbf{...}) o aggiungi il pacchetto font adeguato nel preambolo.\n` +
          `- Per falsi positivi (es. "??" scritto dentro una frase descrittiva): riscrivi quel frammento in modo pulito così il warning scompare.\n` +
          `- FORMATO JSON STRETTO: esegui sempre il doppio escape di tutti i backslash LaTeX (es. \\\\resizebox, \\\\texorpdfstring, \\\\label, \\\\cite, \\\\begin) e usa \\n per gli a-capo nelle stringhe JSON. Restituisci SOLO JSON valido conforme allo schema.`,
        `## Warning ed Errori da Risolvere\n${normalizedDiagsForPrompt.join('\n')}`,
        `## Label \\label{} esistenti nel progetto\n${labelList.slice(0, 120).join(', ') || '(nessuna)'}`,
        `## Chiavi BibTeX esistenti\n${bibKeyList.slice(0, 120).join(', ') || '(nessuna)'}`,
        `## Preambolo (${effectiveMain})\n${mainPreamble}`,
        `## Estratti dei file interessati\n${contextBlocks.join('\n\n')}`
      ].join('\n\n');

      interface FixResponsePayload {
        summary?: string;
        patches?: Array<{ file: string; originalSnippet: string; replacementSnippet: string; reason: string }>;
        bibtexToAppend?: Array<{ citeKey: string; bibtexEntry: string; reason: string }>;
      }

      const tryParseFixJson = (rawText: string): FixResponsePayload | null => {
        const cleaned = rawText
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const startIdx = cleaned.indexOf('{');
        const body = startIdx > 0 ? cleaned.slice(startIdx) : cleaned;
        const candidates = [
          body,
          sanitizeLatexEscapesInJsonShared(body),
          repairJsonLoose(sanitizeLatexEscapesInJsonShared(body)),
          repairJsonLoose(body)
        ];
        for (const cand of candidates) {
          try {
            const parsed = JSON.parse(cand) as FixResponsePayload;
            if (parsed && typeof parsed === 'object') return parsed;
          } catch {
            // Try next repair stage
          }
        }
        return null;
      };

      let fixParsed: FixResponsePayload | null = null;
      let lastModelErr = '';
      for (const model of ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']) {
        try {
          const interaction = await ai.interactions.create({
            model,
            input: fixPrompt,
            ...(model === 'gemini-4-hydrogen'
              ? { generation_config: { thinking_level: 'low', max_output_tokens: 8192 } }
              : { generation_config: { max_output_tokens: 8192 } }),
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: FIX_SCHEMA
            },
            stream: false,
            store: false
          });
          const rawOut =
            (interaction as { output_text?: string }).output_text ||
            ((interaction as { outputs?: Array<{ type?: string; text?: string }> }).outputs || [])
              .filter((o) => o?.type === 'text' && typeof o.text === 'string')
              .map((o) => o.text || '')
              .join('');
          if (!rawOut.trim()) {
            lastModelErr = `${model}: risposta vuota`;
            continue;
          }
          fixParsed = tryParseFixJson(rawOut);
          if (fixParsed) break;
          lastModelErr = `${model}: risposta JSON non valida`;
        } catch (err: unknown) {
          lastModelErr = err instanceof Error ? err.message : String(err);
        }
      }

      if (!fixParsed && lastModelErr) {
        phase2Note =
          lang === 'it'
            ? `Analisi AI dei warning residui temporaneamente non disponibile (${lastModelErr.slice(0, 140)}). Riprova tra qualche secondo.`
            : `AI fixer temporarily unavailable (${lastModelErr.slice(0, 140)}). Please retry shortly.`;
      }

      if (fixParsed) {
        for (const patch of fixParsed.patches || []) {
          if (!patch?.originalSnippet?.trim() || typeof patch.replacementSnippet !== 'string') continue;
          const preferredKey =
            Object.keys(working).find((k) => k.toLowerCase() === (patch.file || '').toLowerCase()) ||
            Object.keys(working).find((k) =>
              k.toLowerCase().endsWith(`/${path.posix.basename(patch.file || '').toLowerCase()}`)
            ) ||
            effectiveMain;

          // Try preferred file first, then search every other .tex/.bib file in working!
          const candidateFileOrder = [
            preferredKey,
            ...Object.keys(working).filter((k) => k !== preferredKey && /\.(tex|bib)$/i.test(k))
          ];

          for (const targetKey of candidateFileOrder) {
            const current = working[targetKey];
            if (!current) continue;
            const resPatch = applySurgicalSnippetPatch(current, patch.originalSnippet, patch.replacementSnippet);
            if (resPatch.applied && resPatch.updated !== current) {
              working[targetKey] = resPatch.updated;
              changedSet.add(targetKey);
              appliedFixes.push({ file: targetKey, reason: patch.reason || 'Warning LaTeX corretto' });
              break;
            }
          }
        }

        const bibEntries = (fixParsed.bibtexToAppend || []).filter(
          (b) => b?.citeKey?.trim() && b?.bibtexEntry?.trim()
        );
        if (bibEntries.length > 0) {
          const existingBib = Object.keys(working).find((k) => k.toLowerCase().endsWith('.bib'));
          const bibKey = existingBib || 'bibliografia.bib';
          const currentBib = working[bibKey] ?? '';
          const toAdd = bibEntries.filter((item) => {
            const esc = item.citeKey.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return !new RegExp(`@\\w+\\s*\\{\\s*${esc}\\s*,`, 'i').test(currentBib);
          });
          if (toAdd.length > 0) {
            const block = toAdd.map((b) => `% ${b.reason}\n${b.bibtexEntry.trim()}`).join('\n\n');
            working[bibKey] = currentBib.trim()
              ? currentBib.trimEnd() + '\n\n' + block + '\n'
              : `% Voci BibTeX aggiunte automaticamente per risolvere warning \\cite\n\n` + block + '\n';
            changedSet.add(bibKey);
            appliedFixes.push({
              file: bibKey,
              reason:
                lang === 'it'
                  ? `Aggiunte ${toAdd.length} voci BibTeX mancanti per risolvere i warning \\cite.`
                  : `Appended ${toAdd.length} missing BibTeX entries to resolve \\cite warnings.`
            });
          }
        }
      }
    }

    const finalStatic = runStaticLatexAnalysis(
      Object.entries(working).map(([relativePath, content]) => ({ relativePath, content })),
      Object.keys(working)
    );

    res.json({
      ok: true,
      updatedFiles: working,
      changedFiles: Array.from(changedSet),
      appliedFixes,
      remainingStaticWarnings: finalStatic.diagnostics.length,
      phase2Note,
      summary:
        appliedFixes.length > 0
          ? lang === 'it'
            ? `Applicati ${appliedFixes.length} interventi su ${changedSet.size} file per sistemare i warning LaTeX.`
            : `Applied ${appliedFixes.length} fixes across ${changedSet.size} files.`
          : phase2Note ||
            (lang === 'it'
              ? 'Nessun warning modificabile trovato nei file attualmente caricati.'
              : 'No fixable warnings found in the currently loaded files.')
    });
  });
}
