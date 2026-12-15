import type { DriveFolderScanResult, DriveThesisFile, ThesisFileKind } from '../types/thesisAudit';

const MAX_LOCAL_FILES = 250;
const MAX_LOCAL_DEPTH = 5;
const MAX_TEXT_BYTES = 1_500_000;
const MAX_IMAGE_BYTES = 3_000_000;
export const MAX_LOCAL_PDF_AUDIT_BYTES = 15_000_000;

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
  '.aux',
  'dist',
  'build'
]);

const IGNORED_EXTS = /\.(aux|log|out|toc|lof|lot|fls|fdb_latexmk|synctex\.gz|bbl|blg|nav|snm|vrb|idx|ilg|ind|DS_Store)$/i;

// Minimal File System Access API typings (avoids requiring extra global lib definitions)
export interface LocalDirectoryHandle {
  kind: 'directory';
  name: string;
  entries(): AsyncIterableIterator<[string, LocalDirectoryHandle | LocalFileHandle]>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<LocalDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<LocalFileHandle>;
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
}

export interface LocalFileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{
    write(data: string | Blob | ArrayBuffer): Promise<void>;
    close(): Promise<void>;
  }>;
}

export interface LocalPcFolderLoadResult {
  scanResult: DriveFolderScanResult;
  textFiles: Record<string, string>;
  imageAssets: Record<string, string>;
  pdfFilesById: Record<string, File>;
  warnings: string[];
  directoryHandle: LocalDirectoryHandle | null;
  canWriteBackToDisk: boolean;
}

export function canUseNativeDirectoryPicker(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as { showDirectoryPicker?: unknown };
  if (typeof win.showDirectoryPicker !== 'function') return false;
  try {
    // Cross-origin iframes (e.g. cloud preview) block showDirectoryPicker with SecurityError
    return window.self === window.top;
  } catch {
    return false;
  }
}

function classifyLocalFile(name: string, mimeType: string): { kind: ThesisFileKind; isEditableText: boolean } {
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
    lower.endsWith('.webp') ||
    lower.endsWith('.gif') ||
    lower.endsWith('.svg') ||
    mimeType.startsWith('image/')
  ) {
    return { kind: 'image', isEditableText: false };
  }
  return { kind: 'other', isEditableText: false };
}

function chooseSuggestedMainTex(files: DriveThesisFile[], textFiles: Record<string, string>): string | null {
  const texFiles = files.filter((f) => f.kind === 'tex');
  if (texFiles.length === 0) return null;

  for (const tf of texFiles) {
    const content = textFiles[tf.relativePath] || '';
    if (/\\documentclass\b/.test(content) && /\\begin\{document\}/.test(content)) {
      return tf.relativePath;
    }
  }

  const prioritized = texFiles.find((f) => /^(main(_tesi)?|tesi|thesis|root|index)\.tex$/i.test(f.name));
  if (prioritized) return prioritized.relativePath;

  const topLevel = texFiles.find((f) => !f.relativePath.includes('/'));
  return topLevel ? topLevel.relativePath : texFiles[0].relativePath;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('File read error'));
    reader.readAsDataURL(file);
  });
}

export async function fileToBase64(file: File): Promise<string> {
  const dataUrl = await fileToDataUrl(file);
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

function makeStableLocalFolderId(folderName: string): string {
  const slug = folderName.toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 48) || 'folder';
  return `local_pc_${slug}`;
}

async function buildLoadedResultFromEntries(
  folderName: string,
  entries: Array<{ relativePath: string; file: File }>,
  localRefs: string[],
  directoryHandle: LocalDirectoryHandle | null,
  truncated: boolean
): Promise<LocalPcFolderLoadResult> {
  const localRefByBasename = new Map<string, string>();
  for (const ref of localRefs) {
    const base = ref.split('/').pop()?.toLowerCase() || ref.toLowerCase();
    localRefByBasename.set(base, ref);
  }

  const files: DriveThesisFile[] = [];
  const textFiles: Record<string, string> = {};
  const imageAssets: Record<string, string> = {};
  const pdfFilesById: Record<string, File> = {};
  const warnings: string[] = [];

  const sortedEntries = [...entries].sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  for (const { relativePath, file } of sortedEntries) {
    if (IGNORED_EXTS.test(file.name)) continue;

    const { kind, isEditableText } = classifyLocalFile(file.name, file.type || '');
    const id = `local:${relativePath}`;
    const localMatch =
      localRefs.find((r) => r.toLowerCase() === relativePath.toLowerCase()) ||
      localRefByBasename.get(file.name.toLowerCase()) ||
      null;

    files.push({
      id,
      name: file.name,
      relativePath,
      mimeType: file.type || (kind === 'pdf' ? 'application/pdf' : 'text/plain'),
      sizeBytes: Number.isFinite(file.size) ? file.size : null,
      modifiedTime: file.lastModified ? new Date(file.lastModified).toISOString() : null,
      webViewLink: null,
      kind,
      isEditableText,
      localMatchPath: localMatch
    });

    if (kind === 'tex' || kind === 'bib' || kind === 'style') {
      if (file.size > MAX_TEXT_BYTES) {
        warnings.push(`${relativePath} supera 1.5 MB e non è stato caricato nell'editor.`);
      } else {
        try {
          textFiles[relativePath] = await file.text();
        } catch {
          warnings.push(`Impossibile leggere ${relativePath}.`);
        }
      }
    } else if (kind === 'image') {
      if (file.size <= MAX_IMAGE_BYTES) {
        try {
          const dataUrl = await fileToDataUrl(file);
          if (dataUrl.startsWith('data:image/')) {
            imageAssets[relativePath] = dataUrl;
          }
        } catch {
          // ignore unreadable image
        }
      }
    } else if (kind === 'pdf') {
      pdfFilesById[id] = file;
    }
  }

  const suggestedMainTexPath = chooseSuggestedMainTex(files, textFiles);

  const scanResult: DriveFolderScanResult = {
    source: 'local_pc',
    folderId: makeStableLocalFolderId(folderName),
    folderName,
    folderUrl: '',
    scannedAtUtc: new Date().toISOString(),
    totalFiles: files.length,
    texCount: files.filter((f) => f.kind === 'tex').length,
    pdfCount: files.filter((f) => f.kind === 'pdf').length,
    bibCount: files.filter((f) => f.kind === 'bib').length,
    imageCount: files.filter((f) => f.kind === 'image').length,
    suggestedMainTexPath,
    files,
    localReferenceFiles: localRefs,
    truncated
  };

  return {
    scanResult,
    textFiles,
    imageAssets,
    pdfFilesById,
    warnings,
    directoryHandle,
    canWriteBackToDisk: Boolean(directoryHandle)
  };
}

export async function readFromDirectoryHandle(
  dirHandle: LocalDirectoryHandle,
  localRefs: string[]
): Promise<LocalPcFolderLoadResult> {
  const collected: Array<{ relativePath: string; file: File }> = [];
  let truncated = false;

  const walk = async (handle: LocalDirectoryHandle, prefix: string, depth: number) => {
    if (depth > MAX_LOCAL_DEPTH || collected.length >= MAX_LOCAL_FILES) {
      truncated = true;
      return;
    }
    for await (const [name, child] of handle.entries()) {
      if (collected.length >= MAX_LOCAL_FILES) {
        truncated = true;
        return;
      }
      if (name.startsWith('.') && name !== '.latexmkrc') continue;
      const rel = prefix ? `${prefix}/${name}` : name;
      if (child.kind === 'directory') {
        if (IGNORED_DIRS.has(name)) continue;
        await walk(child, rel, depth + 1);
      } else {
        if (IGNORED_EXTS.test(name)) continue;
        try {
          const file = await child.getFile();
          collected.push({ relativePath: rel, file });
        } catch {
          // skip unreadable file
        }
      }
    }
  };

  await walk(dirHandle, '', 0);
  return buildLoadedResultFromEntries(dirHandle.name, collected, localRefs, dirHandle, truncated);
}

export async function pickLocalPcDirectoryWithFsa(localRefs: string[]): Promise<LocalPcFolderLoadResult> {
  const win = window as unknown as {
    showDirectoryPicker: (options?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<LocalDirectoryHandle>;
  };
  let dirHandle: LocalDirectoryHandle;
  try {
    dirHandle = await win.showDirectoryPicker({ id: 'casualwatt-thesis-folder', mode: 'readwrite' });
  } catch (err: unknown) {
    // If user aborted, propagate AbortError; otherwise retry read-only
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    if (err instanceof DOMException && err.name === 'SecurityError') {
      throw err;
    }
    dirHandle = await win.showDirectoryPicker({ id: 'casualwatt-thesis-folder', mode: 'read' });
  }
  return readFromDirectoryHandle(dirHandle, localRefs);
}

export async function loadLocalPcFolderFromFileList(
  fileList: FileList,
  localRefs: string[]
): Promise<LocalPcFolderLoadResult> {
  const filesArr = Array.from(fileList);
  if (filesArr.length === 0) {
    throw new Error('Nessun file trovato nella cartella selezionata.');
  }

  const firstRel = (filesArr[0] as File & { webkitRelativePath?: string }).webkitRelativePath || '';
  const folderName = firstRel.includes('/') ? firstRel.split('/')[0] : 'Cartella_Tesi_PC';

  const collected: Array<{ relativePath: string; file: File }> = [];
  let truncated = false;

  for (const file of filesArr) {
    const rawRel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name).replace(/\\/g, '/');
    const segments = rawRel.split('/').filter(Boolean);
    // Strip the selected root directory name so paths match Drive & main_tesi.tex \input{...}
    const relSegments = segments.length > 1 ? segments.slice(1) : segments;
    if (relSegments.length === 0) continue;

    if (relSegments.some((seg) => IGNORED_DIRS.has(seg) || (seg.startsWith('.') && seg !== '.latexmkrc'))) {
      continue;
    }
    if (relSegments.length > MAX_LOCAL_DEPTH + 1) {
      truncated = true;
      continue;
    }
    if (IGNORED_EXTS.test(file.name)) continue;

    if (collected.length >= MAX_LOCAL_FILES) {
      truncated = true;
      break;
    }

    collected.push({ relativePath: relSegments.join('/'), file });
  }

  return buildLoadedResultFromEntries(folderName, collected, localRefs, null, truncated);
}

export async function saveModifiedFilesToLocalDirectory(
  rootHandle: LocalDirectoryHandle,
  filesToWrite: Record<string, string>
): Promise<{ savedCount: number; savedPaths: string[] }> {
  if (rootHandle.queryPermission && rootHandle.requestPermission) {
    const perm = await rootHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      const requested = await rootHandle.requestPermission({ mode: 'readwrite' });
      if (requested !== 'granted') {
        throw new Error('Permesso di scrittura sulla cartella locale negato dal browser.');
      }
    }
  }

  const savedPaths: string[] = [];
  for (const [relPath, content] of Object.entries(filesToWrite)) {
    const segments = relPath.split('/').filter(Boolean);
    if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) continue;

    let currentDir = rootHandle;
    for (let i = 0; i < segments.length - 1; i++) {
      currentDir = await currentDir.getDirectoryHandle(segments[i], { create: true });
    }
    const fileName = segments[segments.length - 1];
    const fileHandle = await currentDir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();
    savedPaths.push(relPath);
  }

  return { savedCount: savedPaths.length, savedPaths };
}
