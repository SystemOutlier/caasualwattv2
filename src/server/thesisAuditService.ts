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
  const missingInputs: string[] = [];
  const unclosedEnvironments: string[] = [];

  const knownLowerSet = new Set(allKnownPaths.map((p) => p.toLowerCase()));
  const knownTexLowerSet = new Set(texFiles.map((f) => f.relativePath.toLowerCase()));
  let totalLines = 0;
  let totalWordsApprox = 0;
  let todoMarkersCount = 0;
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

  for (const tf of texFiles) {
    const lines = tf.content.split(/\r?\n/);
    totalLines += lines.length;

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
            `File incluso non trovato nella cartella Drive: \\input{${targetRaw}}`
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
      description: 'Sintesi esecutiva dettagliata e oggettiva sullo stato attuale della tesi (4-6 frasi).'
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
      description: 'Valutazione strutturata su 5 criteri accademici fondamentali.',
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
    findings: {
      type: 'array',
      description: 'Elenco ordinato di errori, sezioni superate, contenuti mancanti e miglioramenti LaTeX con patch pronte.',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          category: { type: 'string', enum: ['error', 'outdated', 'missing', 'latex_style'] },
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
              replacementLatex: { type: 'string', description: 'Codice LaTeX completo, compilabile e pronto da integrare' },
              integrationNote: { type: 'string', description: 'Breve istruzione su dove e come integrare la patch' }
            },
            required: ['targetFile', 'action', 'targetAnchor', 'originalSnippet', 'replacementLatex', 'integrationNote']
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
      description: 'Elenco puntato sintetico di elementi o sezioni mancanti da integrare.'
    }
  },
  required: [
    'executiveSummary',
    'readinessStatus',
    'readinessRationale',
    'evaluationMatrix',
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

    const folderId = typeof req.body?.folderId === 'string' ? req.body.folderId.trim() : 'local';
    const folderName = typeof req.body?.folderName === 'string' ? req.body.folderName.trim() : 'Tesi';
    const focusRaw = typeof req.body?.focus === 'string' ? req.body.focus : 'full';
    const focus: ThesisAuditFocus =
      focusRaw === 'data_consistency' || focusRaw === 'outdated_and_missing' || focusRaw === 'latex_and_pdf'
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

    try {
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
        const pdfDl = await downloadDriveFileBuffer(pdfFileId, token, MAX_PDF_MULTIMODAL_BYTES);
        if (pdfDl.ok) {
          pdfBase64 = pdfDl.buffer.toString('base64');
          includedPdfName = pdfFileName || 'tesi.pdf';
        } else if (pdfDl.status === 401) {
          res.status(401).json({ error: 'Sessione Google Drive scaduta durante il recupero del PDF. Accedi nuovamente.' });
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

      // Build combined LaTeX corpus with line numbers (bounded safely to ~260k chars)
      let charBudget = 260_000;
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
        full: 'Esegui un audit completo a 360 gradi: errori fattuali/numerici/metodologici, incoerenze tra .tex e PDF, sezioni superate rispetto ai risultati sperimentali più recenti, contenuti mancanti da integrare e difetti LaTeX.',
        data_consistency: 'Concentrati sulla coerenza numerica, statistica e sperimentale tra tabelle, testo, abstract, PDF e i dataset certificati locali (run counts, Joule, ECPC, accuratezze, percentuali, p-value, intervalli di confidenza).',
        outdated_and_missing: 'Concentrati sull’identificazione di sezioni rimaste indietro o superate rispetto alle ultime campagne sperimentali (baseline-v2, MAEF v1.0.1, held-out 128/128, B5/B6, generalizzazione 144 run SCM/SMT) e sui contenuti mancanti da integrare.',
        latex_and_pdf: 'Concentrati sulla correttezza LaTeX (riferimenti incrociati, bibliografia, ambienti, tabelle, formule matematiche, impaginazione nel PDF, overfull hbox, coerenza strutturale).'
      };

      const systemInstruction =
        lang === 'it'
          ? `Sei un relatore e revisore accademico senior di Informatica (specializzato in sistemi LLM, metrologia energetica e ragionamento neuro-simbolico) incaricato di fare una verifica rigorosa della tesi magistrale caricata dall'utente su Google Drive.
Regole ferree:
1. Basati SOLO sui file .tex, sul PDF allegato (se presente) e sulla Ground Truth certificata del workspace fornita nel prompt. Non inventare numeri o citazioni inesistenti.
2. Verifica esplicitamente:
   - ERRORI (category: "error"): errori numerici/matematici, incoerenze interne tra abstract/tabelle/testo/PDF, contraddizioni metodologiche, bug LaTeX o riferimenti rotti.
   - SEZIONI SUPERATE (category: "outdated"): passaggi che riportano versioni vecchie, conteggi di run/test precedenti, protocolli legacy o risultati superati rispetto alla Ground Truth del workspace.
   - MANCANTI DA INTEGRARE (category: "missing"): capitoli, sezioni, tabelle, appendici, minacce alla validità, bibliografia o risultati sperimentali recenti assenti o incompleti.
   - LATEX & STILE (category: "latex_style"): problemi di struttura LaTeX, impaginazione, chiarezza espositiva o formattazione accademica.
3. Per OGNI riscontro fornisci una patch LaTeX REALMENTE applicabile e compilabile (originalSnippet copiato fedelmente dal file .tex quando action="replace", oppure anchor esatto quando action="insert_after", oppure una sezione LaTeX completa pronta all'uso quando action="new_section").
4. Rispondi in italiano chiaro, rigoroso e costruttivo. Non assegnare punteggi inventati arbitrari: usa solo i livelli qualitativi dello schema JSON motivandoli con evidenze concrete.`
          : `You are a senior Computer Science thesis supervisor auditing a Master's thesis loaded from Google Drive. Rely strictly on the provided .tex sources, attached PDF (if present), and local workspace ground truth. Identify factual/numerical errors, outdated sections, missing sections to integrate, and LaTeX issues, providing ready-to-apply compilable LaTeX patches for every finding.`;

      const promptText = [
        `## Focus Richiesto\n${focusInstructionMap[focus]}`,
        `## Diagnostica Statica LaTeX (pre-calcolata deterministicamente)\n` +
          `- File .tex analizzati: ${staticSummary.filesAnalyzed}\n` +
          `- Righe totali: ${staticSummary.totalLines} (~${staticSummary.totalWordsApprox} parole)\n` +
          `- \\label definite: ${staticSummary.labelsDefined}, \\ref controllate: ${staticSummary.refsChecked}\n` +
          `- Riferimenti non risolti: ${staticSummary.unresolvedRefs.slice(0, 20).join(', ') || 'Nessuno'}\n` +
          `- \\input mancanti: ${staticSummary.missingInputs.slice(0, 20).join('; ') || 'Nessuno'}\n` +
          `- Ambienti non chiusi: ${staticSummary.unclosedEnvironments.slice(0, 15).join('; ') || 'Nessuno'}\n` +
          `- Marcatori TODO/FIXME/??: ${staticSummary.todoMarkersCount}`,
        includeGroundTruth && groundTruthText
          ? `## Ground Truth Certificata dal Workspace Locale (CasualWatt & NCAS)\n${groundTruthText}`
          : '## Ground Truth Locale\nConfronto con il workspace locale disattivato dall’utente.',
        `## Sorgenti LaTeX della Tesi su Google Drive (${folderName})\n${texCorpusParts.join('\n\n')}`,
        includedPdfName
          ? `Nota: È allegato anche il file PDF compilato "${includedPdfName}". Verifica la coerenza visiva/strutturale e numerica tra il PDF compilato e i file .tex.`
          : 'Nota: Nessun file PDF allegato; esegui l’analisi completa sui sorgenti LaTeX forniti.'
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

      const modelId = 'gemini-4-hydrogen';
      const interaction = await ai.interactions.create({
        model: modelId,
        input: inputBlocks,
        system_instruction: systemInstruction,
        generation_config: {
          thinking_level: 'high'
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: AUDIT_RESPONSE_SCHEMA
        },
        store: false
      });

      const rawOutput = interaction.output_text?.trim();
      if (!rawOutput) {
        res.status(502).json({ error: 'Il modello Gemini non ha restituito output testuale.' });
        return;
      }

      const parsed = JSON.parse(rawOutput) as Omit<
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

      const report: ThesisAuditReport = {
        reportId: `audit_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        generatedAtUtc: new Date().toISOString(),
        folderId,
        folderName,
        focus,
        modelUsed: modelId,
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
        groundTruthHighlightsUsed: groundTruthHighlights
      };

      res.json(report);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Errore durante la verifica della tesi.';
      const status = /RESOURCE_EXHAUSTED|429/i.test(msg)
        ? 429
        : /API_KEY_INVALID|PERMISSION_DENIED|403/i.test(msg)
          ? 403
          : 500;
      res.status(status).json({ error: msg });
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
