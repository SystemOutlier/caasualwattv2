import React, { useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import {
  Play,
  RefreshCw,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Printer,
  ZoomIn,
  ZoomOut,
  FileText,
  Terminal,
  ChevronDown,
  ChevronUp,
  Download,
  Wand2,
  ExternalLink,
  Maximize2,
  Minimize2
} from 'lucide-react';
import type { CompileDiagnostic, CompileResult } from '../types/thesisAudit';
import { normalizeLatexAccents } from '../utils/latexStudioEngine';

interface LatexA4PreviewProps {
  lang: 'it' | 'en';
  compileResult: CompileResult | null;
  isCompiling: boolean;
  isFixingWarnings?: boolean;
  isExpanded?: boolean;
  resolvedFallbackLatex: string;
  imageAssets: Record<string, string>;
  drivePdfBlobUrl: string | null;
  drivePdfName: string | null;
  originalPdfLabel?: string;
  isLoadingDrivePdf: boolean;
  onRecompile: () => void;
  onFixAllWarnings?: () => void;
  warningFixBanner?: { text: string; tone: 'success' | 'warning' | 'info' } | null;
  onDismissFixBanner?: () => void;
  onToggleExpand?: () => void;
  onJumpToDiagnostic: (diag: CompileDiagnostic) => void;
  onLoadDrivePdf?: () => void;
}

function safeRenderKatex(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      trust: false,
      strict: false
    });
  } catch {
    return '';
  }
}

function renderInlineLatexNodes(
  rawText: string,
  refMap: Map<string, string>,
  keyPrefix: string
): React.ReactNode[] {
  const text = normalizeLatexAccents(rawText);
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let partIdx = 0;

  // Tokenize inline math ($...$ or \(...\)) and common inline LaTeX commands
  const tokenRegex =
    /(\$(?!\$)([^$]+)\$|\\\((.+?)\\\)|\\(textbf|textit|emph|texttt|underline|textsc)\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}|\\(cite|citep|citet|ref|eqref|pageref)\{([^}]+)\}|\\href\{([^}]+)\}\{([^}]+)\}|\\url\{([^}]+)\})/g;

  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > cursor) {
      nodes.push(<React.Fragment key={`${keyPrefix}-t-${partIdx++}`}>{text.slice(cursor, match.index)}</React.Fragment>);
    }

    if (match[2] !== undefined || match[3] !== undefined) {
      const mathExpr = match[2] ?? match[3] ?? '';
      nodes.push(
        <span
          key={`${keyPrefix}-m-${partIdx++}`}
          className="inline-block align-baseline mx-0.5"
          dangerouslySetInnerHTML={{ __html: safeRenderKatex(mathExpr, false) }}
        />
      );
    } else if (match[4]) {
      const cmd = match[4];
      const inner = renderInlineLatexNodes(match[5] || '', refMap, `${keyPrefix}-in-${partIdx}`);
      if (cmd === 'textbf') {
        nodes.push(<strong key={`${keyPrefix}-b-${partIdx++}`} className="font-bold text-slate-950">{inner}</strong>);
      } else if (cmd === 'textit' || cmd === 'emph') {
        nodes.push(<em key={`${keyPrefix}-i-${partIdx++}`} className="italic">{inner}</em>);
      } else if (cmd === 'texttt') {
        nodes.push(
          <code
            key={`${keyPrefix}-c-${partIdx++}`}
            className="font-mono text-[0.86em] bg-slate-100 text-slate-800 px-1 py-0.5 rounded"
          >
            {inner}
          </code>
        );
      } else if (cmd === 'underline') {
        nodes.push(<span key={`${keyPrefix}-u-${partIdx++}`} className="underline">{inner}</span>);
      } else {
        nodes.push(<span key={`${keyPrefix}-sc-${partIdx++}`} className="tracking-wide uppercase text-[0.9em]">{inner}</span>);
      }
    } else if (match[6]) {
      const cmd = match[6];
      const arg = match[7] || '';
      if (cmd.startsWith('cite')) {
        nodes.push(
          <span key={`${keyPrefix}-cite-${partIdx++}`} className="text-sky-800 font-medium">
            [{arg}]
          </span>
        );
      } else {
        const resolved = refMap.get(arg.trim());
        nodes.push(
          <span
            key={`${keyPrefix}-ref-${partIdx++}`}
            className={resolved ? 'text-sky-800 font-medium' : 'text-rose-700 font-mono font-bold'}
            title={resolved ? `\\label{${arg}}` : `Riferimento non risolto: ${arg}`}
          >
            {cmd === 'eqref' ? `(${resolved || '??'})` : resolved || '??'}
          </span>
        );
      }
    } else if (match[8] && match[9]) {
      const safeHref = /^https?:\/\//i.test(match[8]) ? match[8] : undefined;
      nodes.push(
        safeHref ? (
          <a
            key={`${keyPrefix}-a-${partIdx++}`}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sky-700 underline"
          >
            {match[9]}
          </a>
        ) : (
          <span key={`${keyPrefix}-a-${partIdx++}`} className="text-sky-700 underline">
            {match[9]}
          </span>
        )
      );
    } else if (match[10]) {
      nodes.push(
        <code key={`${keyPrefix}-url-${partIdx++}`} className="font-mono text-[0.85em] text-sky-800 break-all">
          {match[10]}
        </code>
      );
    }

    cursor = match.index + match[0].length;
  }

  if (cursor < text.length) {
    nodes.push(<React.Fragment key={`${keyPrefix}-tail`}>{text.slice(cursor)}</React.Fragment>);
  }
  return nodes;
}

interface TypesetNode {
  id: string;
  kind:
    | 'titlepage'
    | 'abstract'
    | 'toc'
    | 'chapter'
    | 'section'
    | 'subsection'
    | 'subsubsection'
    | 'paragraph'
    | 'math'
    | 'list'
    | 'table'
    | 'listing'
    | 'figure';
  text?: string;
  numberLabel?: string;
  items?: string[];
  ordered?: boolean;
  headers?: string[];
  rows?: string[][];
  caption?: string;
  imageSrc?: string;
  titleLines?: string[];
}

function buildTypesetDocument(
  latex: string,
  imageAssets: Record<string, string>
): { nodes: TypesetNode[]; toc: Array<{ id: string; level: number; number: string; title: string }>; refMap: Map<string, string> } {
  // Slice body inside \begin{document} ... \end{document} if present
  let body = latex;
  const startDoc = body.indexOf('\\begin{document}');
  if (startDoc !== -1) {
    body = body.slice(startDoc + '\\begin{document}'.length);
  }
  const endDoc = body.lastIndexOf('\\end{document}');
  if (endDoc !== -1) {
    body = body.slice(0, endDoc);
  }

  const lines = body.split(/\r?\n/);
  const nodes: TypesetNode[] = [];
  const toc: Array<{ id: string; level: number; number: string; title: string }> = [];
  const refMap = new Map<string, string>();

  let chapterNum = 0;
  let sectionNum = 0;
  let subsectionNum = 0;
  let subsubsectionNum = 0;
  let equationNum = 0;
  let tableNum = 0;
  let figureNum = 0;
  let inAppendix = false;
  let nodeIdx = 0;
  let lastAnchorNumber = '';

  const nextId = () => `doc_${++nodeIdx}`;

  const resolveAssetSrc = (rawFile: string): string | undefined => {
    const clean = rawFile.trim();
    const direct = imageAssets[clean];
    if (direct) return direct;
    const base = clean.split('/').pop()?.toLowerCase() || '';
    for (const [k, v] of Object.entries(imageAssets)) {
      if (k.toLowerCase() === clean.toLowerCase() || k.toLowerCase().endsWith(`/${base}`) || k.toLowerCase() === base) {
        return v;
      }
      const noExt = k.replace(/\.[^.]+$/, '').toLowerCase();
      if (noExt === clean.toLowerCase() || noExt.endsWith(`/${base}`)) return v;
    }
    return undefined;
  };

  let paraBuf: string[] = [];
  const flushPara = () => {
    const joined = paraBuf.join(' ').trim();
    paraBuf = [];
    if (!joined) return;
    // Strip isolated structural commands
    const cleaned = joined
      .replace(/\\(noindent|centering|vfill|clearpage|cleardoublepage|newpage|bigskip|medskip|smallskip|par)\b/g, '')
      .replace(/\\(vspace|hspace)\*?\{[^}]*\}/g, '')
      .replace(/\\pagenumbering\{[^}]*\}/g, '')
      .replace(/\\label\{([^}]+)\}/g, (_m, k) => {
        if (lastAnchorNumber) refMap.set(String(k).trim(), lastAnchorNumber);
        return '';
      })
      .trim();
    if (!cleaned) return;
    nodes.push({ id: nextId(), kind: 'paragraph', text: cleaned });
  };

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    // Strip comments
    let line = '';
    for (let c = 0; c < rawLine.length; c++) {
      if (rawLine[c] === '%' && (c === 0 || rawLine[c - 1] !== '\\')) break;
      line += rawLine[c];
    }
    const trimmed = line.trim();

    if (!trimmed) {
      flushPara();
      i++;
      continue;
    }

    if (/^\\appendix\b/.test(trimmed)) {
      flushPara();
      inAppendix = true;
      chapterNum = 0;
      i++;
      continue;
    }

    if (/^\\tableofcontents\b/.test(trimmed)) {
      flushPara();
      nodes.push({ id: nextId(), kind: 'toc' });
      i++;
      continue;
    }

    if (/^\\(listoffigures|listoftables|cleardoublepage|clearpage|newpage|pagenumbering)\b/.test(trimmed)) {
      flushPara();
      i++;
      continue;
    }

    // Standalone \label{...}
    const soloLabel = /^\\label\{([^}]+)\}$/.exec(trimmed);
    if (soloLabel) {
      if (lastAnchorNumber) refMap.set(soloLabel[1].trim(), lastAnchorNumber);
      i++;
      continue;
    }

    // Titlepage environment
    if (/^\\begin\{titlepage\}/.test(trimmed)) {
      flushPara();
      const tpLines: string[] = [];
      let imgSrc: string | undefined;
      i++;
      while (i < lines.length && !/\\end\{titlepage\}/.test(lines[i])) {
        const l = lines[i];
        const imgM = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/.exec(l);
        if (imgM?.[1]) imgSrc = resolveAssetSrc(imgM[1]);
        const cleanedLine = normalizeLatexAccents(
          l
            .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}/g, '')
            .replace(/\\(?:raisebox|hspace\*?|vspace\*?)\{[^}]*\}(?:\{[^}]*\})?/g, '')
            .replace(/\\(?:Huge|LARGE|Large|large|normalsize|small|centering|noindent|vfill|bfseries|itshape)\b/g, '')
            .replace(/\\(?:textbf|textit|emph)\{([^}]*)\}/g, '$1')
            .replace(/\\\\/g, '')
            .replace(/[{}]/g, '')
            .trim()
        );
        if (cleanedLine && !cleanedLine.startsWith('%')) tpLines.push(cleanedLine);
        i++;
      }
      i++;
      nodes.push({ id: nextId(), kind: 'titlepage', titleLines: tpLines, imageSrc: imgSrc });
      continue;
    }

    // Abstract
    if (/^\\begin\{abstract\}/.test(trimmed)) {
      flushPara();
      const absLines: string[] = [];
      i++;
      while (i < lines.length && !/\\end\{abstract\}/.test(lines[i])) {
        absLines.push(lines[i]);
        i++;
      }
      i++;
      nodes.push({ id: nextId(), kind: 'abstract', text: absLines.join('\n').trim() });
      continue;
    }

    // Headings
    const headingMatch = /^\\(chapter|section|subsection|subsubsection)(\*?)\{(.+)\}\s*$/.exec(trimmed);
    if (headingMatch) {
      flushPara();
      const cmd = headingMatch[1] as 'chapter' | 'section' | 'subsection' | 'subsubsection';
      const starred = headingMatch[2] === '*';
      let titleText = headingMatch[3];
      // Extract inline \label if present
      titleText = titleText.replace(/\\label\{([^}]+)\}/g, (_m, k) => {
        refMap.set(String(k).trim(), lastAnchorNumber || '1');
        return '';
      });
      // Strip trailing unmatched } if label followed
      let numStr = '';
      if (!starred) {
        if (cmd === 'chapter') {
          chapterNum++;
          sectionNum = 0;
          subsectionNum = 0;
          subsubsectionNum = 0;
          numStr = inAppendix ? String.fromCharCode(64 + chapterNum) : String(chapterNum);
        } else if (cmd === 'section') {
          sectionNum++;
          subsectionNum = 0;
          subsubsectionNum = 0;
          const chPrefix = chapterNum > 0 ? `${inAppendix ? String.fromCharCode(64 + chapterNum) : chapterNum}.` : '';
          numStr = `${chPrefix}${sectionNum}`;
        } else if (cmd === 'subsection') {
          subsectionNum++;
          subsubsectionNum = 0;
          const chPrefix = chapterNum > 0 ? `${inAppendix ? String.fromCharCode(64 + chapterNum) : chapterNum}.` : '';
          numStr = `${chPrefix}${sectionNum}.${subsectionNum}`;
        } else {
          subsubsectionNum++;
          const chPrefix = chapterNum > 0 ? `${inAppendix ? String.fromCharCode(64 + chapterNum) : chapterNum}.` : '';
          numStr = `${chPrefix}${sectionNum}.${subsectionNum}.${subsubsectionNum}`;
        }
        lastAnchorNumber = numStr;
      }
      const id = nextId();
      const cleanPlainTitle = normalizeLatexAccents(
        titleText.replace(/\\(?:textbf|textit|emph|texttt)\{([^}]*)\}/g, '$1').replace(/\\[a-zA-Z]+/g, '')
      ).trim();

      if (cmd !== 'subsubsection') {
        toc.push({
          id,
          level: cmd === 'chapter' ? 0 : cmd === 'section' ? 1 : 2,
          number: numStr,
          title: cleanPlainTitle
        });
      }
      nodes.push({ id, kind: cmd, text: titleText, numberLabel: numStr });
      i++;
      continue;
    }

    // Display math \[ ... \] or equation / align
    if (trimmed.startsWith('\\[') || /^\\begin\{(equation|align)\*?\}/.test(trimmed)) {
      flushPara();
      const envM = /^\\begin\{(equation|align)(\*?)\}/.exec(trimmed);
      const isBracket = trimmed.startsWith('\\[');
      const starred = isBracket || envM?.[2] === '*';
      const endToken = isBracket ? '\\]' : `\\end{${envM![1]}${envM![2]}}`;
      const mathLines: string[] = [];
      if (isBracket && trimmed.includes('\\]')) {
        mathLines.push(trimmed.slice(2, trimmed.indexOf('\\]')));
        i++;
      } else {
        if (isBracket) mathLines.push(trimmed.slice(2));
        i++;
        while (i < lines.length && !lines[i].includes(endToken)) {
          mathLines.push(lines[i]);
          i++;
        }
        if (i < lines.length && isBracket) {
          mathLines.push(lines[i].slice(0, lines[i].indexOf('\\]')));
        }
        i++;
      }
      let expr = mathLines.join('\n');
      let eqNumStr = '';
      if (!starred) {
        equationNum++;
        eqNumStr = `${chapterNum > 0 ? `${chapterNum}.` : ''}${equationNum}`;
        lastAnchorNumber = eqNumStr;
      }
      expr = expr.replace(/\\label\{([^}]+)\}/g, (_m, k) => {
        if (eqNumStr) refMap.set(String(k).trim(), eqNumStr);
        return '';
      });
      if (envM?.[1] === 'align') {
        expr = `\\begin{aligned}\n${expr}\n\\end{aligned}`;
      }
      nodes.push({ id: nextId(), kind: 'math', text: expr.trim(), numberLabel: eqNumStr });
      continue;
    }

    // Lists
    const listM = /^\\begin\{(itemize|enumerate)\}/.exec(trimmed);
    if (listM) {
      flushPara();
      const ordered = listM[1] === 'enumerate';
      const endTag = `\\end{${listM[1]}}`;
      const buf: string[] = [];
      let depth = 1;
      i++;
      while (i < lines.length && depth > 0) {
        if (lines[i].includes(`\\begin{${listM[1]}}`)) depth++;
        if (lines[i].includes(endTag)) {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        buf.push(lines[i]);
        i++;
      }
      const items = buf
        .join('\n')
        .split(/\\item(?:\[[^\]]*\])?\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      nodes.push({ id: nextId(), kind: 'list', ordered, items });
      continue;
    }

    // Tables (table, table*, longtable)
    const tableM = /^\\begin\{(table\*?|longtable)\}/.exec(trimmed);
    if (tableM) {
      flushPara();
      const endTag = `\\end{${tableM[1]}}`;
      const buf = [line];
      i++;
      while (i < lines.length) {
        buf.push(lines[i]);
        if (lines[i].includes(endTag)) {
          i++;
          break;
        }
        i++;
      }
      const rawTab = buf.join('\n');
      tableNum++;
      const tabNumber = `${chapterNum > 0 ? `${chapterNum}.` : ''}${tableNum}`;
      lastAnchorNumber = tabNumber;

      const capM = /\\caption\{([^}]*)\}/.exec(rawTab);
      const lblM = /\\label\{([^}]*)\}/.exec(rawTab);
      if (lblM?.[1]) refMap.set(lblM[1].trim(), tabNumber);

      // Extract inner tabular body if wrapped in table, else use longtable body
      const innerTab = /\\begin\{tabularx?\}(?:\{[^}]*\})?\{[^}]*\}([\s\S]*?)\\end\{tabularx?\}/.exec(rawTab);
      const bodyStr = innerTab ? innerTab[1] : rawTab.replace(/\\begin\{longtable\}\{[^}]*\}/, '').replace(/\\end\{longtable\}/, '');
      const cleanBody = bodyStr
        .replace(/\\caption\{[^}]*\}/g, '')
        .replace(/\\label\{[^}]*\}/g, '')
        .replace(/\\(toprule|midrule|bottomrule|hline|endfirsthead|endhead|endfoot|endlastfoot|centering|small|footnotesize|scriptsize|tiny)\b/g, '')
        .replace(/\\cline\{[^}]*\}/g, '')
        .replace(/\\multicolumn\{\d+\}\{[^}]*\}\{([^}]*)\}/g, '$1');

      const parsedRows = cleanBody
        .split(/\\\\(?:\s*\[[^\]]*\])?/)
        .map((r) => r.trim())
        .filter((r) => r.length > 0 && !r.startsWith('%'))
        .map((r) => r.split(/(?<!\\)&/).map((c) => c.trim()))
        .filter((cols) => cols.some((c) => c.length > 0));

      const [headers = [], ...rows] = parsedRows;
      nodes.push({
        id: nextId(),
        kind: 'table',
        numberLabel: tabNumber,
        caption: capM?.[1]?.trim() || '',
        headers,
        rows
      });
      continue;
    }

    // Code listings
    if (/^\\begin\{(lstlisting|verbatim)\}/.test(trimmed)) {
      flushPara();
      const envName = trimmed.includes('verbatim') ? 'verbatim' : 'lstlisting';
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].includes(`\\end{${envName}}`)) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      nodes.push({ id: nextId(), kind: 'listing', text: buf.join('\n') });
      continue;
    }

    // Figure environment
    if (/^\\begin\{figure\*?\}/.test(trimmed)) {
      flushPara();
      const endTag = trimmed.includes('figure*') ? '\\end{figure*}' : '\\end{figure}';
      const buf = [line];
      i++;
      while (i < lines.length) {
        buf.push(lines[i]);
        if (lines[i].includes(endTag)) {
          i++;
          break;
        }
        i++;
      }
      const rawFig = buf.join('\n');
      figureNum++;
      const figNum = `${chapterNum > 0 ? `${chapterNum}.` : ''}${figureNum}`;
      lastAnchorNumber = figNum;
      const capM = /\\caption\{([^}]*)\}/.exec(rawFig);
      const lblM = /\\label\{([^}]*)\}/.exec(rawFig);
      if (lblM?.[1]) refMap.set(lblM[1].trim(), figNum);
      const imgM = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/.exec(rawFig);
      nodes.push({
        id: nextId(),
        kind: 'figure',
        numberLabel: figNum,
        caption: capM?.[1]?.trim() || '',
        text: imgM?.[1] || '',
        imageSrc: imgM?.[1] ? resolveAssetSrc(imgM[1]) : undefined
      });
      continue;
    }

    paraBuf.push(trimmed);
    i++;
  }

  flushPara();
  return { nodes, toc, refMap };
}

export const LatexA4Preview: React.FC<LatexA4PreviewProps> = ({
  lang,
  compileResult,
  isCompiling,
  isFixingWarnings = false,
  isExpanded = false,
  resolvedFallbackLatex,
  imageAssets,
  drivePdfBlobUrl,
  drivePdfName,
  originalPdfLabel,
  isLoadingDrivePdf,
  onRecompile,
  onFixAllWarnings,
  warningFixBanner,
  onDismissFixBanner,
  onToggleExpand,
  onJumpToDiagnostic,
  onLoadDrivePdf
}) => {
  const isIt = lang === 'it';
  const pdfTabLabel = originalPdfLabel || (isIt ? 'PDF Drive' : 'Drive PDF');
  const [previewMode, setPreviewMode] = useState<'compiled' | 'drive_pdf'>('compiled');
  const [zoom, setZoom] = useState<number>(100);
  const [showLog, setShowLog] = useState<boolean>(false);
  const popoutBlobUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (warningFixBanner) {
      setShowLog(true);
    }
  }, [warningFixBanner]);

  const nativePdfUrl = useMemo(() => {
    if (!compileResult?.pdfBase64) return null;
    try {
      const binary = atob(compileResult.pdfBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: 'application/pdf' });
      return URL.createObjectURL(blob);
    } catch {
      return null;
    }
  }, [compileResult?.pdfBase64]);

  useEffect(() => {
    return () => {
      if (nativePdfUrl) URL.revokeObjectURL(nativePdfUrl);
    };
  }, [nativePdfUrl]);

  useEffect(() => {
    return () => {
      if (popoutBlobUrlRef.current) {
        URL.revokeObjectURL(popoutBlobUrlRef.current);
        popoutBlobUrlRef.current = null;
      }
    };
  }, []);

  const effectiveLatex = compileResult?.resolvedLatex || resolvedFallbackLatex;
  const typeset = useMemo(
    () => buildTypesetDocument(effectiveLatex, imageAssets),
    [effectiveLatex, imageAssets]
  );

  const errorCount = compileResult?.diagnostics.filter((d) => d.severity === 'error').length ?? 0;
  const warningCount = compileResult?.diagnostics.filter((d) => d.severity === 'warning').length ?? 0;

  const handlePrintA4 = () => {
    window.print();
  };

  const handleDownloadNativePdf = () => {
    if (!nativePdfUrl) return;
    const a = document.createElement('a');
    a.href = nativePdfUrl;
    a.download = (compileResult?.mainFile || 'tesi.tex').replace(/\.tex$/i, '.pdf');
    a.click();
  };

  const activeDirectPdfUrl =
    previewMode === 'drive_pdf' ? drivePdfBlobUrl : nativePdfUrl;

  const handleOpenPreviewInNewTab = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (activeDirectPdfUrl) {
      e.currentTarget.href = activeDirectPdfUrl;
      return;
    }
    const sheetEl = document.getElementById('latex-a4-printable-sheet');
    const sheetHtml = sheetEl ? sheetEl.outerHTML : '<p>Nessuna anteprima disponibile.</p>';
    const headStyles = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
      .map((el) => el.outerHTML)
      .join('\n');
    const title = (compileResult?.mainFile || 'Anteprima LaTeX').replace(/[<>&"]/g, '');
    const standaloneHtml = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title} — Anteprima A4</title>
${headStyles}
<style>
  body { margin: 0; background: #0f172a; padding: 24px 16px 48px; }
  .popout-bar { max-width: 794px; margin: 0 auto 16px; display: flex; align-items: center; justify-content: space-between; gap: 12px; color: #e2e8f0; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 13px; }
  .popout-btn { background: #10b981; color: #020617; border: 0; border-radius: 8px; padding: 7px 14px; font-weight: 700; font-size: 12px; cursor: pointer; }
  .popout-wrap { display: flex; justify-content: center; }
  #latex-a4-printable-sheet { transform: none !important; }
  @media print { .popout-bar { display: none !important; } body { background: #fff; padding: 0; } #latex-a4-printable-sheet { box-shadow: none !important; border: 0 !important; } }
</style>
</head>
<body>
  <div class="popout-bar">
    <span><strong>${title}</strong></span>
    <button class="popout-btn" onclick="window.print()">${isIt ? 'Stampa / Salva PDF' : 'Print / Save PDF'}</button>
  </div>
  <div class="popout-wrap">${sheetHtml}</div>
</body>
</html>`;

    if (popoutBlobUrlRef.current) {
      URL.revokeObjectURL(popoutBlobUrlRef.current);
    }
    const blob = new Blob([standaloneHtml], { type: 'text/html;charset=utf-8' });
    const nextUrl = URL.createObjectURL(blob);
    popoutBlobUrlRef.current = nextUrl;
    e.currentTarget.href = nextUrl;
  };

  return (
    <div className="flex flex-col h-full bg-slate-950 border-l border-slate-800">
      {/* Recompile Toolbar (Overleaf Style) */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-800 bg-slate-900/95 shrink-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onRecompile}
            disabled={isCompiling}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
          >
            {isCompiling ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-slate-950" />}
            <span>{isCompiling ? (isIt ? 'Compilazione...' : 'Compiling...') : isIt ? 'Ricompila' : 'Recompile'}</span>
          </button>

          {/* Diagnostic counters as clean clickable log toggle */}
          <button
            type="button"
            onClick={() => setShowLog((v) => !v)}
            className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-slate-800 hover:border-slate-700 text-xs text-slate-300 cursor-pointer whitespace-nowrap tabular-nums"
            title={isIt ? 'Mostra o nascondi log di compilazione' : 'Toggle compile logs'}
          >
            <Terminal className="w-3.5 h-3.5 text-slate-400" />
            <span className={errorCount > 0 ? 'text-rose-400 font-semibold' : 'text-slate-400'}>
              {errorCount} {isIt ? 'err' : 'err'}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className={warningCount > 0 ? 'text-amber-400 font-semibold' : 'text-slate-400'}>
              {warningCount} {isIt ? 'warn' : 'warn'}
            </span>
            {showLog ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>

          {onFixAllWarnings && errorCount + warningCount > 0 && (
            <button
              type="button"
              onClick={onFixAllWarnings}
              disabled={isFixingWarnings || isCompiling}
              title={
                isIt
                  ? 'Sistema automaticamente i warning e gli errori LaTeX rilevati (reversibile con Annulla)'
                  : 'Automatically fix detected LaTeX warnings and errors (reversible with Undo)'
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-50 text-amber-300 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {isFixingWarnings ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Wand2 className="w-3.5 h-3.5" />
              )}
              <span>
                {isFixingWarnings
                  ? isIt
                    ? 'Correzione...'
                    : 'Fixing...'
                  : isIt
                    ? 'Sistema Warning'
                    : 'Fix Warnings'}
              </span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {/* Mode toggle: Compiled vs Original Drive PDF */}
          {drivePdfName && (
            <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setPreviewMode('compiled')}
                className={`px-2 py-1 rounded-md font-medium cursor-pointer whitespace-nowrap ${
                  previewMode === 'compiled' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {isIt ? 'Ricompilato' : 'Compiled'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPreviewMode('drive_pdf');
                  if (!drivePdfBlobUrl && onLoadDrivePdf) onLoadDrivePdf();
                }}
                className={`px-2 py-1 rounded-md font-medium cursor-pointer whitespace-nowrap ${
                  previewMode === 'drive_pdf' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {pdfTabLabel}
              </button>
            </div>
          )}

          {previewMode === 'compiled' && !nativePdfUrl && (
            <div className="hidden sm:flex items-center gap-0.5 border border-slate-800 rounded-lg px-1 py-0.5">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(70, z - 10))}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Zoom out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-mono text-slate-300 px-1 tabular-nums">{zoom}%</span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(130, z + 10))}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Zoom in"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {nativePdfUrl ? (
            <button
              type="button"
              onClick={handleDownloadNativePdf}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-800 hover:border-slate-700 text-xs text-slate-200 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>PDF</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handlePrintA4}
              title={isIt ? 'Stampa o salva come PDF A4 dal browser' : 'Print or save as A4 PDF'}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-800 hover:border-slate-700 text-xs text-slate-200 cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5 text-emerald-400" />
              <span className="hidden xl:inline">{isIt ? 'Stampa PDF' : 'Print PDF'}</span>
            </button>
          )}

          <a
            href={activeDirectPdfUrl || '#preview-tab'}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleOpenPreviewInNewTab}
            title={
              activeDirectPdfUrl
                ? isIt
                  ? 'Apri PDF nativo in una nuova scheda'
                  : 'Open native PDF in new tab'
                : isIt
                  ? 'Apri anteprima A4 in una nuova scheda'
                  : 'Open A4 preview in new tab'
            }
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-800 hover:border-slate-700 text-xs text-slate-200 hover:text-white cursor-pointer whitespace-nowrap"
          >
            <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden 2xl:inline">{isIt ? 'Nuova scheda' : 'New tab'}</span>
          </a>

          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              title={
                isExpanded
                  ? isIt
                    ? 'Esci da schermo intero (Esc)'
                    : 'Exit fullscreen (Esc)'
                  : isIt
                    ? 'Espandi anteprima a schermo intero'
                    : 'Expand preview fullscreen'
              }
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-800 hover:border-slate-700 text-xs text-slate-300 hover:text-white cursor-pointer"
            >
              {isExpanded ? <Minimize2 className="w-3.5 h-3.5 text-emerald-400" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>

      {/* Subtle engine & status strip (unboxed text with typographic separators) */}
      <div className="px-3 py-1.5 border-b border-slate-800/70 bg-slate-950 text-[11px] text-slate-400 flex flex-wrap items-center gap-2 shrink-0">
        <span className="text-slate-300 font-medium">
          {compileResult?.compilerLabel || (isIt ? 'Anteprima A4 + KaTeX (Browser)' : 'A4 + KaTeX Preview (Browser)')}
        </span>
        {compileResult && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{compileResult.durationMs} ms</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {compileResult.filesIncluded.length} {isIt ? 'file risolti' : 'files resolved'}
            </span>
          </>
        )}
      </div>

      {/* Collapsible Compile Diagnostics & Raw Log Drawer */}
      {showLog && (
        <div className="border-b border-slate-800 bg-slate-900/95 max-h-64 overflow-y-auto p-3 space-y-2 shrink-0">
          {warningFixBanner && (
            <div
              className={`flex items-start justify-between gap-2 px-2.5 py-2 rounded-md border text-[11px] leading-snug ${
                warningFixBanner.tone === 'success'
                  ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                  : warningFixBanner.tone === 'warning'
                    ? 'bg-amber-950/50 border-amber-500/40 text-amber-200'
                    : 'bg-slate-950 border-slate-700 text-slate-300'
              }`}
            >
              <span>{warningFixBanner.text}</span>
              {onDismissFixBanner && (
                <button
                  type="button"
                  onClick={onDismissFixBanner}
                  className="text-slate-400 hover:text-white cursor-pointer px-1 shrink-0"
                  aria-label="Chiudi avviso"
                >
                  ×
                </button>
              )}
            </div>
          )}
          {compileResult && compileResult.diagnostics.length > 0 ? (
            <div className="space-y-1.5">
              {onFixAllWarnings && (
                <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800">
                  <span className="text-[11px] text-slate-400">
                    {isIt
                      ? 'Clicca una riga per saltare al codice oppure correggi automaticamente:'
                      : 'Click any line to jump to code or auto-fix all:'}
                  </span>
                  <button
                    type="button"
                    onClick={onFixAllWarnings}
                    disabled={isFixingWarnings || isCompiling}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                  >
                    {isFixingWarnings ? (
                      <RefreshCw className="w-3 h-3 animate-spin" />
                    ) : (
                      <Wand2 className="w-3 h-3" />
                    )}
                    <span>
                      {isFixingWarnings
                        ? isIt
                          ? 'Correzione in corso...'
                          : 'Fixing warnings...'
                        : isIt
                          ? `Sistema Tutti (${errorCount + warningCount})`
                          : `Fix All (${errorCount + warningCount})`}
                    </span>
                  </button>
                </div>
              )}
              {compileResult.diagnostics.map((d, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onJumpToDiagnostic(d)}
                  className="w-full text-left flex items-start gap-2 px-2.5 py-1.5 rounded-md hover:bg-slate-800/80 text-xs transition-colors cursor-pointer"
                >
                  {d.severity === 'error' ? (
                    <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  )}
                  <span className="font-mono text-slate-300 shrink-0 tabular-nums">
                    {d.file}
                    {d.line ? `:${d.line}` : ''}
                  </span>
                  <span className="text-slate-300">{d.message}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-emerald-400">
              <CheckCircle2 className="w-4 h-4" />
              <span>{isIt ? 'Nessun errore o avviso di compilazione rilevato.' : 'No compile errors or warnings found.'}</span>
            </div>
          )}

          {compileResult?.rawLog && (
            <pre className="text-[11px] font-mono text-slate-400 bg-slate-950 border border-slate-800 rounded-md p-2.5 overflow-x-auto whitespace-pre-wrap">
              {compileResult.rawLog}
            </pre>
          )}
        </div>
      )}

      {/* Main Preview Viewport */}
      <div className="flex-1 overflow-y-auto bg-slate-900/50 p-4 sm:p-6">
        {previewMode === 'drive_pdf' ? (
          isLoadingDrivePdf ? (
            <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-2 text-xs">
              <RefreshCw className="w-5 h-5 animate-spin text-emerald-400" />
              <span>{isIt ? `Caricamento ${drivePdfName} da Google Drive...` : `Loading ${drivePdfName} from Google Drive...`}</span>
            </div>
          ) : drivePdfBlobUrl ? (
            <iframe
              src={drivePdfBlobUrl}
              title={drivePdfName || 'Original Drive PDF'}
              className="w-full h-full min-h-[680px] rounded-lg border border-slate-800 bg-white"
            />
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-3 text-xs">
              <FileText className="w-8 h-8 text-slate-600" />
              <span>{isIt ? 'Nessun PDF caricato da Drive.' : 'No PDF loaded from Drive.'}</span>
              {onLoadDrivePdf && (
                <button
                  type="button"
                  onClick={onLoadDrivePdf}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                >
                  {isIt ? 'Carica PDF da Drive' : 'Load Drive PDF'}
                </button>
              )}
            </div>
          )
        ) : nativePdfUrl ? (
          <iframe
            src={nativePdfUrl}
            title="Compiled LaTeX PDF"
            className="w-full h-full min-h-[680px] rounded-lg border border-slate-800 bg-white"
          />
        ) : (
          /* A4 Academic Paper Sheet (KaTeX + Booktabs + Numbered Headings) */
          <div className="flex justify-center">
            <article
              id="latex-a4-printable-sheet"
              style={{
                transform: zoom !== 100 ? `scale(${zoom / 100})` : undefined,
                transformOrigin: 'top center'
              }}
              className="latex-a4-sheet w-full max-w-[794px] bg-white text-slate-900 shadow-2xl border border-slate-200 px-10 sm:px-14 py-12 space-y-5 font-serif text-[14.5px] leading-[1.72]"
            >
              {typeset.nodes.length === 0 ? (
                <div className="py-16 text-center text-slate-500 font-sans text-sm">
                  {isIt
                    ? 'Apri un file .tex e clicca "Ricompila" per generare l’anteprima impaginata A4.'
                    : 'Open a .tex file and click "Recompile" to generate the A4 typeset preview.'}
                </div>
              ) : (
                typeset.nodes.map((node) => {
                  switch (node.kind) {
                    case 'titlepage':
                      return (
                        <div
                          key={node.id}
                          className="border-b border-slate-200 pb-10 mb-8 text-center space-y-3"
                        >
                          {node.imageSrc && (
                            <img
                              src={node.imageSrc}
                              alt="Thesis institution crest"
                              referrerPolicy="no-referrer"
                              className="h-16 mx-auto object-contain mb-4"
                            />
                          )}
                          {(node.titleLines || []).map((tl, idx) => (
                            <div
                              key={idx}
                              className={
                                idx === 0
                                  ? 'text-lg font-semibold tracking-wide text-slate-800'
                                  : idx === 3 || idx === 4
                                    ? 'text-2xl font-bold text-slate-950 leading-snug'
                                    : 'text-sm text-slate-700'
                              }
                            >
                              {tl}
                            </div>
                          ))}
                        </div>
                      );

                    case 'abstract':
                      return (
                        <section key={node.id} className="my-6 px-4 py-4 bg-slate-50 border border-slate-200 rounded">
                          <h2 className="text-center font-bold text-base uppercase tracking-wider text-slate-900 mb-3">
                            {isIt ? 'Sommario' : 'Abstract'}
                          </h2>
                          <div className="space-y-3 text-justify text-[13.5px]">
                            {(node.text || '')
                              .split(/\n\s*\n/)
                              .filter(Boolean)
                              .map((p, idx) => (
                                <p key={idx}>{renderInlineLatexNodes(p, typeset.refMap, `${node.id}-ab-${idx}`)}</p>
                              ))}
                          </div>
                        </section>
                      );

                    case 'toc':
                      return (
                        <nav key={node.id} className="my-6 border-y border-slate-200 py-5">
                          <h2 className="text-lg font-bold text-slate-950 mb-3">
                            {isIt ? 'Indice' : 'Table of Contents'}
                          </h2>
                          <div className="space-y-1 text-[13px]">
                            {typeset.toc.map((entry) => (
                              <a
                                key={entry.id}
                                href={`#${entry.id}`}
                                className={`flex items-baseline gap-2 hover:text-emerald-700 ${
                                  entry.level === 0
                                    ? 'font-bold text-slate-950 pt-1'
                                    : entry.level === 1
                                      ? 'pl-4 text-slate-800'
                                      : 'pl-8 text-slate-600 text-[12px]'
                                }`}
                              >
                                <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                                  {entry.number}
                                </span>
                                <span className="truncate">{entry.title}</span>
                              </a>
                            ))}
                          </div>
                        </nav>
                      );

                    case 'chapter':
                      return (
                        <h1
                          key={node.id}
                          id={node.id}
                          className="pt-8 pb-2 border-b border-slate-300 text-2xl font-bold text-slate-950 leading-tight"
                        >
                          {node.numberLabel && (
                            <span className="block text-xs font-sans uppercase tracking-widest text-slate-500 mb-1">
                              {isIt ? `Capitolo ${node.numberLabel}` : `Chapter ${node.numberLabel}`}
                            </span>
                          )}
                          {renderInlineLatexNodes(node.text || '', typeset.refMap, node.id)}
                        </h1>
                      );

                    case 'section':
                      return (
                        <h2 key={node.id} id={node.id} className="pt-5 text-lg font-bold text-slate-950 leading-snug">
                          {node.numberLabel && (
                            <span className="mr-2 font-mono text-sm text-slate-600 tabular-nums">{node.numberLabel}</span>
                          )}
                          {renderInlineLatexNodes(node.text || '', typeset.refMap, node.id)}
                        </h2>
                      );

                    case 'subsection':
                      return (
                        <h3 key={node.id} id={node.id} className="pt-3 text-base font-bold text-slate-900">
                          {node.numberLabel && (
                            <span className="mr-2 font-mono text-xs text-slate-600 tabular-nums">{node.numberLabel}</span>
                          )}
                          {renderInlineLatexNodes(node.text || '', typeset.refMap, node.id)}
                        </h3>
                      );

                    case 'subsubsection':
                      return (
                        <h4 key={node.id} id={node.id} className="pt-2 text-sm font-bold text-slate-800">
                          {renderInlineLatexNodes(node.text || '', typeset.refMap, node.id)}
                        </h4>
                      );

                    case 'paragraph':
                      return (
                        <p key={node.id} className="text-justify text-slate-800">
                          {renderInlineLatexNodes(node.text || '', typeset.refMap, node.id)}
                        </p>
                      );

                    case 'math':
                      return (
                        <div key={node.id} className="my-4 flex items-center justify-between gap-4 overflow-x-auto py-1">
                          <div
                            className="flex-1 text-center"
                            dangerouslySetInnerHTML={{ __html: safeRenderKatex(node.text || '', true) }}
                          />
                          {node.numberLabel && (
                            <span className="text-xs font-mono text-slate-500 shrink-0 tabular-nums">
                              ({node.numberLabel})
                            </span>
                          )}
                        </div>
                      );

                    case 'list':
                      return node.ordered ? (
                        <ol key={node.id} className="list-decimal pl-6 space-y-1.5 text-slate-800">
                          {(node.items || []).map((item, idx) => (
                            <li key={idx}>{renderInlineLatexNodes(item, typeset.refMap, `${node.id}-li-${idx}`)}</li>
                          ))}
                        </ol>
                      ) : (
                        <ul key={node.id} className="list-disc pl-6 space-y-1.5 text-slate-800">
                          {(node.items || []).map((item, idx) => (
                            <li key={idx}>{renderInlineLatexNodes(item, typeset.refMap, `${node.id}-li-${idx}`)}</li>
                          ))}
                        </ul>
                      );

                    case 'table':
                      return (
                        <figure key={node.id} className="my-6 overflow-x-auto">
                          {node.caption && (
                            <figcaption className="text-xs text-slate-700 mb-2 text-center">
                              <strong className="text-slate-950">
                                {isIt ? `Tabella ${node.numberLabel}:` : `Table ${node.numberLabel}:`}
                              </strong>{' '}
                              {renderInlineLatexNodes(node.caption, typeset.refMap, `${node.id}-cap`)}
                            </figcaption>
                          )}
                          <table className="w-full text-xs border-y-2 border-slate-900 border-collapse font-sans">
                            {node.headers && node.headers.length > 0 && (
                              <thead>
                                <tr className="border-b border-slate-500 bg-slate-50">
                                  {node.headers.map((h, hIdx) => (
                                    <th key={hIdx} className="px-2.5 py-2 text-left font-bold text-slate-950">
                                      {renderInlineLatexNodes(h, typeset.refMap, `${node.id}-h-${hIdx}`)}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                            )}
                            <tbody>
                              {(node.rows || []).map((r, rIdx) => (
                                <tr key={rIdx} className="border-b border-slate-200 last:border-b-0">
                                  {r.map((cell, cIdx) => (
                                    <td key={cIdx} className="px-2.5 py-1.5 text-slate-800 tabular-nums">
                                      {renderInlineLatexNodes(cell, typeset.refMap, `${node.id}-c-${rIdx}-${cIdx}`)}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </figure>
                      );

                    case 'listing':
                      return (
                        <pre
                          key={node.id}
                          className="my-4 p-3 bg-slate-50 border border-slate-200 rounded text-[11.5px] font-mono text-slate-800 overflow-x-auto leading-relaxed"
                        >
                          {node.text}
                        </pre>
                      );

                    case 'figure':
                      return (
                        <figure key={node.id} className="my-6 text-center space-y-2">
                          {node.imageSrc ? (
                            <img
                              src={node.imageSrc}
                              alt={node.caption || node.text || 'Figure'}
                              referrerPolicy="no-referrer"
                              className="max-h-80 mx-auto object-contain border border-slate-200 rounded"
                            />
                          ) : (
                            <div className="py-6 px-4 bg-slate-50 border border-dashed border-slate-300 rounded text-xs font-mono text-slate-500">
                              [Figura: {node.text || 'immagine non presente nella cartella Drive'}]
                            </div>
                          )}
                          {node.caption && (
                            <figcaption className="text-xs text-slate-700">
                              <strong className="text-slate-950">
                                {isIt ? `Figura ${node.numberLabel}:` : `Figure ${node.numberLabel}:`}
                              </strong>{' '}
                              {renderInlineLatexNodes(node.caption, typeset.refMap, `${node.id}-fcap`)}
                            </figcaption>
                          )}
                        </figure>
                      );

                    default:
                      return null;
                  }
                })
              )}
            </article>
          </div>
        )}
      </div>
    </div>
  );
};
