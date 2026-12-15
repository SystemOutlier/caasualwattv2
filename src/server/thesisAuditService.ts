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
  CompilerCapabilities,
  CompileDiagnostic,
  CompileResult,
  DriveFolderScanResult,
  DriveThesisFile,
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

let cachedCompiler: CompilerCapabilities | null = null;

async function detectHostCompilerCapabilities(): Promise<CompilerCapabilities> {
  const localThesisFiles = await listLocalReferenceFiles();
  const resultsDir = path.resolve(process.cwd(), 'docs', 'results');
  const localResultFiles = fsSync.existsSync(resultsDir)
    ? (await fs.readdir(resultsDir).catch(() => [])).filter((f) => f.endsWith('.json'))
    : [];

  if (cachedCompiler) {
    return {
      ...cachedCompiler,
      localThesisFilesCount: localThesisFiles.length,
      localResultDatasetsCount: localResultFiles.length,
      localReferenceFiles: localThesisFiles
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
        localResultDatasetsCount: localResultFiles.length,
        localReferenceFiles: localThesisFiles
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
    localResultDatasetsCount: localResultFiles.length,
    localReferenceFiles: localThesisFiles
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

async function buildLocalWorkspaceGroundTruth(): Promise<{ digestText: string; highlights: string[] }> {
  const highlights: string[] = [];
  const chunks: string[] = [];

  const tesiDir = path.resolve(process.cwd(), 'tesi_latex');
  const docsResultsDir = path.resolve(process.cwd(), 'docs', 'results');

  // 1. Canonical local thesis main_tesi.tex abstract & structure
  const mainTexPath = path.resolve(tesiDir, 'main_tesi.tex');
  if (mainTexPath.startsWith(tesiDir + path.sep) && fsSync.existsSync(mainTexPath)) {
    const mainContent = await fs.readFile(mainTexPath, 'utf8').catch(() => '');
    const abstractMatch = /\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/.exec(mainContent);
    if (abstractMatch?.[1]) {
      chunks.push(`### Abstract di riferimento locale (tesi_latex/main_tesi.tex)\n${abstractMatch[1].trim()}`);
      highlights.push('Abstract canonico tesi_latex/main_tesi.tex');
    }
    const inputs = Array.from(mainContent.matchAll(/\\input\{([^}]+)\}/g)).map((m) => m[1]);
    if (inputs.length > 0) {
      chunks.push(`### Struttura capitoli locali inclusi in main_tesi.tex\n- ${inputs.join('\n- ')}`);
    }
  }

  // 2. Local chapters headings inventory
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
      chunks.push(`### Inventario Capitoli e Sezioni Locali (tesi_latex/capitoli)\n${chapterSummaries.join('\n')}`);
      highlights.push(`${capFiles.length} file capitoli/tabelle in tesi_latex/capitoli`);
    }
  }

  // 3. Verified experimental JSON summaries in docs/results/
  const keyResultFiles = [
    'ncas_frozen_heldout_summary.json',
    'ncas_gen_scm_continuous_all_qwen35_4b.json',
    'ncas_gen_smt_constraints_all_qwen35_4b.json',
    'mudilab_paired_summary.json'
  ];

  for (const fileName of keyResultFiles) {
    const full = path.resolve(docsResultsDir, fileName);
    if (!full.startsWith(docsResultsDir + path.sep) || !fsSync.existsSync(full)) continue;
    try {
      const raw = await fs.readFile(full, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      // Extract compact top-level summary without huge raw run arrays
      const compact: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (k === 'runs' || k === 'records' || k === 'samples' || k === 'per_query') {
          if (Array.isArray(v)) compact[`${k}_count`] = v.length;
        } else {
          compact[k] = v;
        }
      }
      const serialized = JSON.stringify(compact, null, 2).slice(0, 4500);
      chunks.push(`### Dataset Certificato Locale: docs/results/${fileName}\n${serialized}`);
      highlights.push(`Dataset verificato ${fileName}`);
    } catch {
      // skip malformed file
    }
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

function parsePdflatexLog(logText: string, defaultFile: string): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const lines = logText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('! ')) {
      let lineNum: number | null = null;
      for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
        const lMatch = /^l\.(\d+)\b/.exec(lines[j]);
        if (lMatch) {
          lineNum = Number(lMatch[1]);
          break;
        }
      }
      diagnostics.push({
        file: defaultFile,
        line: lineNum,
        severity: 'error',
        message: line.slice(2).trim()
      });
    } else if (/^LaTeX Warning:/i.test(line) || /^Package .* Warning:/i.test(line)) {
      const lineMatch = /on input line (\d+)/i.exec(line);
      diagnostics.push({
        file: defaultFile,
        line: lineMatch ? Number(lineMatch[1]) : null,
        severity: 'warning',
        message: line.trim()
      });
    }
  }
  return diagnostics.slice(0, 80);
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

      let groundTruthText = '';
      let groundTruthHighlights: string[] = [];
      if (includeGroundTruth) {
        const gt = await buildLocalWorkspaceGroundTruth();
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

      const systemInstruction =
        lang === 'it'
          ? `Sei un relatore e revisore accademico senior di Informatica (specializzato in sistemi LLM, metrologia energetica e ragionamento neuro-simbolico) incaricato di validare rigorosamente una tesi magistrale.
Principi editoriali e scientifici obbligatori:
1. Basati SOLO sui file .tex/.bib caricati, sul PDF allegato (se presente) e sulla Ground Truth certificata del workspace fornita nel prompt. Non inventare numeri sperimentali né DOI fittizi.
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
6. Categorie riscontri ("findings", max 14 riscontri prioritari ordinati per impatto): "error", "outdated", "missing", "process_bloat", "latex_style". Per OGNI riscontro fornisci una patch LaTeX REALMENTE applicabile (originalSnippet fedele per replace). Mantieni ogni descrizione chiara, precisa e concisa in italiano.`
          : `You are a senior Computer Science thesis supervisor conducting a rigorous scientific audit of a Master's thesis. Verify recency against workspace ground truth, check missing chapters/sections, flag operational work-log prose in main chapters as category="process_bloat" with two-part patches (concise results-focused replacement + appendixExtractLatex to move details to Appendix), audit up to 10 key mathematical/statistical formulas (symbols, why it was chosen, scientific validation), verify 5-6 scientific rigor pillars and citations, provide up to 10 ready-to-append BibTeX entries, and up to 14 prioritized actionable findings.`;

      const promptText = [
        `## Focus Richiesto\n${focusInstructionMap[focus]}`,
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
          ? `## Ground Truth Certificata dal Workspace Locale (CasualWatt & NCAS)\n${groundTruthText}`
          : '## Ground Truth Locale\nConfronto con il workspace locale disattivato dall’utente.',
        `## Sorgenti LaTeX & BibTeX della Tesi (${folderName})\n${texCorpusParts.join('\n\n')}`,
        includedPdfName
          ? `Nota: È allegato anche il file PDF compilato "${includedPdfName}". Verifica la coerenza visiva/strutturale, le formule rese e i numeri tra il PDF compilato e i file .tex.`
          : 'Nota: Nessun file PDF allegato; esegui l’analisi completa sui sorgenti LaTeX/BibTeX forniti.'
      ].join('\n\n');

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
        const trimmed = text.trim();
        const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
        return fenceMatch ? fenceMatch[1].trim() : trimmed;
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

      outerLoop: for (let cIdx = 0; cIdx < candidateChain.length; cIdx++) {
        const cand = candidateChain[cIdx];
        if (cIdx > 0) {
          emitStatus(
            lang === 'it'
              ? `2/3 · Picco di traffico su gemini-4-hydrogen: passaggio automatico a ${cand.label}...`
              : `2/3 · High demand on gemini-4-hydrogen: switching automatically to ${cand.label}...`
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

          try {
            const stream = await ai.interactions.create({
              model: cand.model,
              input: inputBlocks,
              system_instruction: systemInstruction,
              ...(cand.thinkingLevel ? { generation_config: { thinking_level: cand.thinkingLevel } } : {}),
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
                const maybeText = (event as { interaction?: { output_text?: string } }).interaction?.output_text;
                if (typeof maybeText === 'string' && maybeText.trim()) {
                  completedOutputText = maybeText.trim();
                }
              }
            }

            const rawOutput = cleanJsonOutput(accumulated || completedOutputText);
            if (!rawOutput) {
              throw new Error('Il modello Gemini non ha restituito output testuale (risposta vuota).');
            }

            parsed = JSON.parse(rawOutput) as ParsedAuditPayload;
            modelUsed = cIdx > 0 ? `${cand.model} (fallback)` : cand.model;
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

            const isTransient =
              isTransientUpstreamError(lastErrorMessage, extracted.status) ||
              attemptErr instanceof SyntaxError ||
              /risposta vuota/i.test(lastErrorMessage);

            if (isTransient && attempt < cand.maxAttempts) {
              const delayMs = Math.round(2200 * Math.pow(1.9, attempt - 1) + Math.random() * 600);
              emitStatus(
                lang === 'it'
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
        executiveSummary: parsed.executiveSummary || '',
        readinessStatus: parsed.readinessStatus || 'minor_revisions',
        readinessRationale: parsed.readinessRationale || '',
        evaluationMatrix: Array.isArray(parsed.evaluationMatrix) ? parsed.evaluationMatrix : [],
        staticSummary,
        findings: Array.isArray(parsed.findings)
          ? parsed.findings.map((f, idx) => ({
              ...f,
              id: f.id || `finding-${idx + 1}`,
              lineHint: typeof f.lineHint === 'number' && f.lineHint > 0 ? f.lineHint : null
            }))
          : [],
        missingTopicsChecklist: Array.isArray(parsed.missingTopicsChecklist) ? parsed.missingTopicsChecklist : [],
        groundTruthHighlightsUsed: groundTruthHighlights,
        chapterCompleteness: Array.isArray(parsed.chapterCompleteness)
          ? parsed.chapterCompleteness.map((c, idx) => ({ ...c, id: c.id || `ch-${idx + 1}` }))
          : [],
        formulaAudit: Array.isArray(parsed.formulaAudit)
          ? parsed.formulaAudit.map((fm, idx) => ({
              ...fm,
              id: fm.id || `formula-${idx + 1}`,
              lineHint: typeof fm.lineHint === 'number' && fm.lineHint > 0 ? fm.lineHint : null
            }))
          : [],
        scientificValidation: Array.isArray(parsed.scientificValidation)
          ? parsed.scientificValidation.map((sv, idx) => ({ ...sv, id: sv.id || `val-${idx + 1}` }))
          : [],
        citationAudit: Array.isArray(parsed.citationAudit)
          ? parsed.citationAudit.map((ci, idx) => ({ ...ci, id: ci.id || `cite-${idx + 1}` }))
          : [],
        bibtexPatches: Array.isArray(parsed.bibtexPatches)
          ? parsed.bibtexPatches.map((bp, idx) => ({ ...bp, id: bp.id || `bib-${idx + 1}` }))
          : []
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
        const mainDir = path.dirname(path.resolve(tempDir, mainFile));
        const args = ['-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', mainBaseName];

        let rawLog = '';
        let compileFailed = false;
        // Two passes to resolve TOC, figures, and \ref numbers
        for (let pass = 1; pass <= 2; pass++) {
          try {
            const { stdout, stderr } = await execFileAsync(caps.compilerName, args, {
              cwd: mainDir,
              timeout: 30_000,
              maxBuffer: 4 * 1024 * 1024
            });
            rawLog += `\n--- Pass ${pass} (${caps.compilerName}) ---\n${stdout}\n${stderr}`;
          } catch (execErr: unknown) {
            compileFailed = true;
            const errObj = execErr as { stdout?: string; stderr?: string; message?: string };
            rawLog += `\n--- Pass ${pass} FAILED ---\n${errObj.stdout || ''}\n${errObj.stderr || errObj.message || ''}`;
            break;
          }
        }

        const pdfPath = path.resolve(mainDir, mainBaseName.replace(/\.tex$/i, '.pdf'));
        let pdfBase64: string | null = null;
        if (pdfPath.startsWith(tempDir + path.sep) && fsSync.existsSync(pdfPath)) {
          const pdfBuf = await fs.readFile(pdfPath);
          pdfBase64 = pdfBuf.toString('base64');
        }

        const logDiagnostics = parsePdflatexLog(rawLog, mainFile);
        const result: CompileResult = {
          ok: !compileFailed && Boolean(pdfBase64),
          engine: 'native_pdflatex',
          compilerLabel: `${caps.compilerName} (nativo)`,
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
}
