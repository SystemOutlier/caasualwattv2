import JSZip from 'jszip';
import type {
  LatexOutlineItem,
  LatexPatchSpec,
  ThesisAuditReport,
  VisualLatexBlock,
  VisualLatexTableData
} from '../types/thesisAudit';

let blockUidCounter = 0;
function nextBlockId(): string {
  blockUidCounter += 1;
  return `blk_${blockUidCounter}`;
}

export function normalizeLatexAccents(input: string): string {
  return input
    .replace(/\\`\{?a\}?/g, 'à')
    .replace(/\\`\{?e\}?/g, 'è')
    .replace(/\\'\{?e\}?/g, 'é')
    .replace(/\\`\{?i\}?/g, 'ì')
    .replace(/\\`\{?o\}?/g, 'ò')
    .replace(/\\'\{?o\}?/g, 'ó')
    .replace(/\\`\{?u\}?/g, 'ù')
    .replace(/\\`\{?A\}?/g, 'À')
    .replace(/\\`\{?E\}?/g, 'È')
    .replace(/\\'\{?E\}?/g, 'É')
    .replace(/\\`\{?I\}?/g, 'Ì')
    .replace(/\\`\{?O\}?/g, 'Ò')
    .replace(/\\`\{?U\}?/g, 'Ù')
    .replace(/``/g, '“')
    .replace(/''/g, '”')
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/\\,/g, '\u2009')
    .replace(/~/g, '\u00A0')
    .replace(/\\%/g, '%')
    .replace(/\\&/g, '&')
    .replace(/\\_/g, '_')
    .replace(/\\#/g, '#');
}

function readBalancedBraces(src: string, openIdx: number): { content: string; endIdx: number } | null {
  if (src[openIdx] !== '{') return null;
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < src.length) {
      i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return { content: src.slice(openIdx + 1, i), endIdx: i };
      }
    }
  }
  return null;
}

function parseSimpleTabular(rawTableBlock: string): VisualLatexTableData | null {
  const captionMatch = /\\caption\{([^}]*)\}/.exec(rawTableBlock);
  const labelMatch = /\\label\{([^}]*)\}/.exec(rawTableBlock);

  const tabMatch = /\\begin\{(tabularx?)\}(?:\{([^}]*)\})?\{([^}]*)\}([\s\S]*?)\\end\{\1\}/.exec(rawTableBlock);
  if (!tabMatch) return null;

  const environment = tabMatch[1] === 'tabularx' ? 'tabularx' : 'tabular';
  const widthSpec = environment === 'tabularx' ? tabMatch[2] || '\\textwidth' : undefined;
  const columnSpec = environment === 'tabularx' ? tabMatch[3] || 'l l' : tabMatch[2] || tabMatch[3] || 'l l';
  const bodyRaw = tabMatch[4] || '';

  // Bail out to raw_latex if complex multirow/multicolumn macros exist so editing stays 100% lossless
  if (/\\multirow|\\multicolumn/.test(bodyRaw)) return null;

  const cleanedBody = bodyRaw
    .replace(/\\toprule|\\midrule|\\bottomrule|\\hline|\\cline\{[^}]*\}/g, '')
    .trim();

  const rawRows = cleanedBody
    .split(/\\\\(?:\s*\[[^\]]*\])?/)
    .map((r) => r.trim())
    .filter((r) => r.length > 0 && !r.startsWith('%'));

  if (rawRows.length === 0) return null;

  const splitCells = (rowStr: string): string[] => {
    const cells: string[] = [];
    let current = '';
    let braceDepth = 0;
    for (let i = 0; i < rowStr.length; i++) {
      const ch = rowStr[i];
      if (ch === '\\' && rowStr[i + 1] === '&') {
        current += '\\&';
        i++;
        continue;
      }
      if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);

      if (ch === '&' && braceDepth === 0) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  };

  const parsedRows = rawRows.map(splitCells);
  const colCount = Math.max(...parsedRows.map((r) => r.length));
  const padded = parsedRows.map((r) => {
    const copy = [...r];
    while (copy.length < colCount) copy.push('');
    return copy;
  });

  const [headers, ...rows] = padded;
  return {
    caption: captionMatch?.[1]?.trim() || '',
    label: labelMatch?.[1]?.trim() || '',
    columnSpec,
    headers,
    rows: rows.length > 0 ? rows : [new Array(colCount).fill('')],
    environment,
    widthSpec
  };
}

/**
 * Lossless WYSIWYM parser: splits a LaTeX file into semantic editable blocks
 * while keeping preambles, titlepages, listings, and complex macros intact as `raw_latex`.
 */
export function parseLatexToVisualBlocks(source: string): VisualLatexBlock[] {
  const blocks: VisualLatexBlock[] = [];
  const lines = source.split(/\r?\n/);

  let i = 0;
  let paragraphBuf: string[] = [];
  let rawBuf: string[] = [];

  const flushParagraph = () => {
    const text = paragraphBuf.join('\n').trim();
    paragraphBuf = [];
    if (!text) return;
    blocks.push({
      id: nextBlockId(),
      type: 'paragraph',
      content: text
    });
  };

  const flushRaw = () => {
    const text = rawBuf.join('\n').trimEnd();
    rawBuf = [];
    if (!text.trim()) return;
    blocks.push({
      id: nextBlockId(),
      type: 'raw_latex',
      content: text
    });
  };

  // If file contains \begin{document}, preserve entire preamble as a clean raw_latex block
  const beginDocIdx = lines.findIndex((l) => /\\begin\{document\}/.test(l));
  if (beginDocIdx >= 0) {
    const preamble = lines.slice(0, beginDocIdx + 1).join('\n');
    blocks.push({
      id: nextBlockId(),
      type: 'raw_latex',
      content: preamble
    });
    i = beginDocIdx + 1;
  }

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      flushParagraph();
      flushRaw();
      i++;
      continue;
    }

    // Pure comment lines or structural commands like \cleardoublepage, \tableofcontents, \input, \end{document}
    if (
      trimmed.startsWith('%') ||
      /^\\(cleardoublepage|clearpage|newpage|pagenumbering|tableofcontents|listoffigures|listoftables|appendix|input|include|end\{document\}|vspace|hspace|noindent|centering|bibliographystyle|bibliography|printbibliography)\b/.test(
        trimmed
      )
    ) {
      flushParagraph();
      rawBuf.push(line);
      i++;
      continue;
    }

    // Headings: \chapter, \section, \subsection, \subsubsection
    const headingMatch = /^\\(chapter|section|subsection|subsubsection)(\*?)\{/.exec(trimmed);
    if (headingMatch) {
      const cmd = headingMatch[1] as 'chapter' | 'section' | 'subsection' | 'subsubsection';
      const starred = headingMatch[2] === '*';
      const braceStart = trimmed.indexOf('{');
      const balanced = readBalancedBraces(trimmed, braceStart);
      if (balanced) {
        flushParagraph();
        flushRaw();
        const trailing = trimmed.slice(balanced.endIdx + 1).trim();
        let label: string | undefined;
        const labelInline = /^\\label\{([^}]+)\}$/.exec(trailing);
        if (labelInline) {
          label = labelInline[1].trim();
        } else if (!trailing && i + 1 < lines.length) {
          const nextLabel = /^\s*\\label\{([^}]+)\}\s*$/.exec(lines[i + 1]);
          if (nextLabel) {
            label = nextLabel[1].trim();
            i++;
          }
        }
        blocks.push({
          id: nextBlockId(),
          type: cmd,
          content: balanced.content,
          starred,
          label
        });
        i++;
        continue;
      }
    }

    // Abstract environment
    if (/^\\begin\{abstract\}/.test(trimmed)) {
      flushParagraph();
      flushRaw();
      const collected: string[] = [];
      let endFound = false;
      const firstRest = trimmed.replace(/^\\begin\{abstract\}/, '').trim();
      if (firstRest) collected.push(firstRest);
      i++;
      while (i < lines.length) {
        if (/\\end\{abstract\}/.test(lines[i])) {
          const beforeEnd = lines[i].replace(/\\end\{abstract\}.*$/, '').trim();
          if (beforeEnd) collected.push(beforeEnd);
          endFound = true;
          i++;
          break;
        }
        collected.push(lines[i]);
        i++;
      }
      blocks.push({
        id: nextBlockId(),
        type: endFound ? 'abstract' : 'raw_latex',
        content: endFound ? collected.join('\n').trim() : `\\begin{abstract}\n${collected.join('\n')}`
      });
      continue;
    }

    // Display math \[ ... \]
    if (trimmed.startsWith('\\[')) {
      flushParagraph();
      flushRaw();
      const collected: string[] = [];
      if (trimmed.includes('\\]')) {
        const inner = trimmed.slice(2, trimmed.indexOf('\\]')).trim();
        blocks.push({ id: nextBlockId(), type: 'math_display', content: inner, mathEnv: 'bracket' });
        i++;
        continue;
      }
      collected.push(trimmed.slice(2));
      i++;
      while (i < lines.length) {
        if (lines[i].includes('\\]')) {
          collected.push(lines[i].slice(0, lines[i].indexOf('\\]')));
          i++;
          break;
        }
        collected.push(lines[i]);
        i++;
      }
      blocks.push({
        id: nextBlockId(),
        type: 'math_display',
        content: collected.join('\n').trim(),
        mathEnv: 'bracket'
      });
      continue;
    }

    // Equation / align environments
    const mathEnvMatch = /^\\begin\{(equation|align)(\*?)\}/.exec(trimmed);
    if (mathEnvMatch) {
      flushParagraph();
      flushRaw();
      const envName = `${mathEnvMatch[1]}${mathEnvMatch[2]}`;
      const baseEnv = mathEnvMatch[1] === 'align' ? 'align' : 'equation';
      const starred = mathEnvMatch[2] === '*';
      const collected: string[] = [];
      let label: string | undefined;
      i++;
      while (i < lines.length) {
        if (lines[i].includes(`\\end{${envName}}`)) {
          i++;
          break;
        }
        const lbl = /\\label\{([^}]+)\}/.exec(lines[i]);
        if (lbl) {
          label = lbl[1].trim();
          const withoutLbl = lines[i].replace(/\\label\{[^}]+\}/g, '').trim();
          if (withoutLbl) collected.push(withoutLbl);
        } else {
          collected.push(lines[i]);
        }
        i++;
      }
      blocks.push({
        id: nextBlockId(),
        type: 'math_display',
        content: collected.join('\n').trim(),
        mathEnv: baseEnv,
        starred,
        label
      });
      continue;
    }

    // Lists: itemize / enumerate
    const listMatch = /^\\begin\{(itemize|enumerate)\}/.exec(trimmed);
    if (listMatch) {
      flushParagraph();
      flushRaw();
      const listStyle = listMatch[1] as 'itemize' | 'enumerate';
      const rawBody: string[] = [];
      let depth = 1;
      i++;
      while (i < lines.length && depth > 0) {
        if (lines[i].includes(`\\begin{${listStyle}}`)) depth++;
        if (lines[i].includes(`\\end{${listStyle}}`)) {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        rawBody.push(lines[i]);
        i++;
      }
      const joined = rawBody.join('\n');
      // Only treat flat lists as visual list blocks; nested lists stay raw_latex to avoid data loss
      if (/\\begin\{(itemize|enumerate)\}/.test(joined)) {
        blocks.push({
          id: nextBlockId(),
          type: 'raw_latex',
          content: `\\begin{${listStyle}}\n${joined}\n\\end{${listStyle}}`
        });
      } else {
        const items = joined
          .split(/\\item(?:\[[^\]]*\])?\s+/)
          .map((s) => s.trim())
          .filter(Boolean);
        blocks.push({
          id: nextBlockId(),
          type: 'list',
          content: '',
          listStyle,
          listItems: items.length > 0 ? items : ['']
        });
      }
      continue;
    }

    // Table environment
    if (/^\\begin\{table\*?\}/.test(trimmed)) {
      flushParagraph();
      flushRaw();
      const rawLines = [line];
      const isStarred = /^\\begin\{table\*\}/.test(trimmed);
      const endTag = isStarred ? '\\end{table*}' : '\\end{table}';
      i++;
      while (i < lines.length) {
        rawLines.push(lines[i]);
        if (lines[i].includes(endTag)) {
          i++;
          break;
        }
        i++;
      }
      const rawBlock = rawLines.join('\n');
      const parsedTable = parseSimpleTabular(rawBlock);
      if (parsedTable) {
        blocks.push({
          id: nextBlockId(),
          type: 'table',
          content: rawBlock,
          tableData: parsedTable
        });
      } else {
        blocks.push({
          id: nextBlockId(),
          type: 'raw_latex',
          content: rawBlock
        });
      }
      continue;
    }

    // Any other \begin{env}...\end{env} (titlepage, figure, lstlisting, longtable, etc.) -> preserve verbatim
    const genericEnv = /^\\begin\{([a-zA-Z0-9*]+)\}/.exec(trimmed);
    if (genericEnv) {
      flushParagraph();
      flushRaw();
      const envName = genericEnv[1];
      const envLines = [line];
      let depth = 1;
      i++;
      while (i < lines.length && depth > 0) {
        envLines.push(lines[i]);
        if (lines[i].includes(`\\begin{${envName}}`)) depth++;
        if (lines[i].includes(`\\end{${envName}}`)) depth--;
        i++;
      }
      blocks.push({
        id: nextBlockId(),
        type: 'raw_latex',
        content: envLines.join('\n')
      });
      continue;
    }

    // Regular prose line
    flushRaw();
    paragraphBuf.push(line);
    i++;
  }

  flushParagraph();
  flushRaw();
  return blocks;
}

export function serializeVisualBlocksToLatex(blocks: VisualLatexBlock[]): string {
  const parts: string[] = [];

  for (const blk of blocks) {
    switch (blk.type) {
      case 'chapter':
      case 'section':
      case 'subsection':
      case 'subsubsection': {
        const star = blk.starred ? '*' : '';
        const lbl = blk.label?.trim() ? `\n\\label{${blk.label.trim()}}` : '';
        parts.push(`\\${blk.type}${star}{${blk.content}}${lbl}`);
        break;
      }
      case 'abstract': {
        parts.push(`\\begin{abstract}\n${blk.content.trim()}\n\\end{abstract}`);
        break;
      }
      case 'paragraph': {
        parts.push(blk.content.trim());
        break;
      }
      case 'math_display': {
        const env = blk.mathEnv || 'equation';
        if (env === 'bracket') {
          parts.push(`\\[\n${blk.content.trim()}\n\\]`);
        } else {
          const star = blk.starred ? '*' : '';
          const lbl = blk.label?.trim() ? `\n  \\label{${blk.label.trim()}}` : '';
          parts.push(`\\begin{${env}${star}}\n  ${blk.content.trim()}${lbl}\n\\end{${env}${star}}`);
        }
        break;
      }
      case 'list': {
        const style = blk.listStyle || 'itemize';
        const items = (blk.listItems || []).map((it) => `  \\item ${it.trim()}`).join('\n');
        parts.push(`\\begin{${style}}\n${items}\n\\end{${style}}`);
        break;
      }
      case 'table': {
        const td = blk.tableData;
        if (!td) {
          parts.push(blk.content);
          break;
        }
        const envHeader =
          td.environment === 'tabularx'
            ? `\\begin{tabularx}{${td.widthSpec || '\\textwidth'}}{${td.columnSpec}}`
            : `\\begin{tabular}{${td.columnSpec}}`;
        const envFooter = td.environment === 'tabularx' ? '\\end{tabularx}' : '\\end{tabular}';
        const headerRow = td.headers.join(' & ') + ' \\\\';
        const dataRows = td.rows.map((r) => `    ${r.join(' & ')} \\\\`).join('\n');
        const captionLine = td.caption.trim() ? `  \\caption{${td.caption.trim()}}\n` : '';
        const labelLine = td.label.trim() ? `  \\label{${td.label.trim()}}\n` : '';
        parts.push(
          `\\begin{table}[htbp]\n  \\centering\n${captionLine}${labelLine}  ${envHeader}\n    \\toprule\n    ${headerRow}\n    \\midrule\n${dataRows}\n    \\bottomrule\n  ${envFooter}\n\\end{table}`
        );
        break;
      }
      case 'raw_latex': {
        parts.push(blk.content);
        break;
      }
    }
  }

  return parts.join('\n\n') + '\n';
}

export function extractLatexOutline(files: Record<string, string>): LatexOutlineItem[] {
  const items: LatexOutlineItem[] = [];
  let idx = 0;
  const levelMap: Record<string, 0 | 1 | 2 | 3> = {
    chapter: 0,
    section: 1,
    subsection: 2,
    subsubsection: 3
  };

  for (const [file, content] of Object.entries(files)) {
    if (!file.toLowerCase().endsWith('.tex')) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const match = /^\s*\\(chapter|section|subsection|subsubsection)\*?\{/.exec(lines[i]);
      if (!match) continue;
      const cmd = match[1] as 'chapter' | 'section' | 'subsection' | 'subsubsection';
      const braceStart = lines[i].indexOf('{');
      const balanced = readBalancedBraces(lines[i], braceStart);
      if (!balanced) continue;
      const cleanTitle = normalizeLatexAccents(
        balanced.content
          .replace(/\\(?:textbf|textit|emph|texttt)\{([^}]*)\}/g, '$1')
          .replace(/\\[a-zA-Z]+/g, '')
          .trim()
      );
      items.push({
        id: `out_${++idx}`,
        level: levelMap[cmd],
        command: cmd,
        title: cleanTitle || '(Senza titolo)',
        file,
        line: i + 1
      });
    }
  }
  return items;
}

export function applyLatexPatchToContent(
  currentContent: string,
  patch: LatexPatchSpec
): {
  ok: boolean;
  updatedContent: string;
  strategy: 'exact_replace' | 'normalized_replace' | 'insert_after_anchor' | 'append_before_end_doc' | 'failed';
  lineNumber: number;
  message: string;
} {
  const lineOfOffset = (src: string, idx: number) => src.slice(0, Math.max(0, idx)).split(/\r?\n/).length;

  // 1. Exact replace
  if (patch.action === 'replace' && patch.originalSnippet.trim()) {
    const exactIdx = currentContent.indexOf(patch.originalSnippet);
    if (exactIdx !== -1) {
      const updated =
        currentContent.slice(0, exactIdx) +
        patch.replacementLatex +
        currentContent.slice(exactIdx + patch.originalSnippet.length);
      return {
        ok: true,
        updatedContent: updated,
        strategy: 'exact_replace',
        lineNumber: lineOfOffset(currentContent, exactIdx),
        message: 'Patch applicata con corrispondenza esatta.'
      };
    }

    // 2. Whitespace-tolerant regex replacement
    const escapedTokens = patch.originalSnippet
      .trim()
      .split(/\s+/)
      .map((tok) => tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (escapedTokens.length > 0 && escapedTokens.length <= 140) {
      const flexRegex = new RegExp(escapedTokens.join('\\s+'));
      const m = flexRegex.exec(currentContent);
      if (m && typeof m.index === 'number') {
        const updated =
          currentContent.slice(0, m.index) +
          patch.replacementLatex +
          currentContent.slice(m.index + m[0].length);
        return {
          ok: true,
          updatedContent: updated,
          strategy: 'normalized_replace',
          lineNumber: lineOfOffset(currentContent, m.index),
          message: 'Patch applicata con corrispondenza normalizzata sugli spazi.'
        };
      }
    }
  }

  // 3. Anchor insertion (insert_after or fallback when anchor matches)
  const anchor = patch.targetAnchor.trim();
  if (anchor) {
    const anchorIdx = currentContent.indexOf(anchor);
    if (anchorIdx !== -1) {
      const lineEnd = currentContent.indexOf('\n', anchorIdx + anchor.length);
      const insertPos = lineEnd === -1 ? currentContent.length : lineEnd + 1;
      const updated =
        currentContent.slice(0, insertPos) +
        '\n' +
        patch.replacementLatex.trim() +
        '\n' +
        currentContent.slice(insertPos);
      return {
        ok: true,
        updatedContent: updated,
        strategy: 'insert_after_anchor',
        lineNumber: lineOfOffset(currentContent, insertPos),
        message: 'Patch inserita subito dopo il punto di ancoraggio nel file.'
      };
    }
  }

  // 4. Insert before \end{document} or append to end of chapter file
  const endDocIdx = currentContent.lastIndexOf('\\end{document}');
  if (endDocIdx !== -1) {
    const updated =
      currentContent.slice(0, endDocIdx).trimEnd() +
      '\n\n' +
      patch.replacementLatex.trim() +
      '\n\n' +
      currentContent.slice(endDocIdx);
    return {
      ok: true,
      updatedContent: updated,
      strategy: 'append_before_end_doc',
      lineNumber: lineOfOffset(currentContent, endDocIdx),
      message: 'Patch integrata prima di \\end{document}.'
    };
  }

  const appended = currentContent.trimEnd() + '\n\n' + patch.replacementLatex.trim() + '\n';
  return {
    ok: true,
    updatedContent: appended,
    strategy: 'append_before_end_doc',
    lineNumber: currentContent.split(/\r?\n/).length + 2,
    message: 'Patch accodata in fondo al file capitolo.'
  };
}

export async function buildOverleafProjectZipBlob(
  textFiles: Record<string, string>,
  imageAssets: Record<string, string>,
  auditMarkdown?: string,
  bibtexPatchesContent?: string
): Promise<Blob> {
  const zip = new JSZip();

  for (const [relPath, content] of Object.entries(textFiles)) {
    zip.file(relPath, content);
  }

  for (const [relPath, dataUri] of Object.entries(imageAssets)) {
    const m = /^data:[^;]+;base64,([A-Za-z0-9+/=]+)$/.exec(dataUri);
    if (m) {
      zip.file(relPath, m[1], { base64: true });
    }
  }

  if (auditMarkdown) {
    zip.file('AUDIT_TESI_CASUALWATT.md', auditMarkdown);
  }

  if (bibtexPatchesContent && bibtexPatchesContent.trim()) {
    zip.file('Patch_Bibliografia_Audit.bib', bibtexPatchesContent);
  }

  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

export function buildBibtexPatchesFile(report: ThesisAuditReport): string {
  const patches = report.bibtexPatches || [];
  if (patches.length === 0) return '';

  const header = [
    `% ==============================================================================`,
    `% CasualWatt — Patch BibTeX consigliate dall'Audit Scientifico`,
    `% Cartella: ${report.folderName} (${report.folderId})`,
    `% Generato il: ${report.generatedAtUtc}`,
    `% ==============================================================================`,
    ''
  ];

  const blocks = patches
    .filter((b) => b.bibtexEntry && b.bibtexEntry.trim())
    .map((b, idx) =>
      [
        `% [${idx + 1}] Chiave: ${b.citeKey} — ${b.title}`,
        `% Motivazione: ${b.reason}`,
        b.suggestedInlineCiteContext ? `% Contesto citazione: ${b.suggestedInlineCiteContext}` : '',
        b.bibtexEntry.trim(),
        ''
      ]
        .filter((line) => line !== '')
        .join('\n')
    );

  return [...header, ...blocks].join('\n\n') + '\n';
}

export function buildAuditMarkdownReport(report: ThesisAuditReport): string {
  const chapterCompleteness = report.chapterCompleteness || [];
  const formulaAudit = report.formulaAudit || [];
  const scientificValidation = report.scientificValidation || [];
  const citationAudit = report.citationAudit || [];
  const bibtexPatches = report.bibtexPatches || [];

  const lines: string[] = [
    `# Verifica & Valutazione Tesi — ${report.folderName}`,
    '',
    `- **Data audit**: ${new Date(report.generatedAtUtc).toLocaleString('it-IT')}`,
    `- **Modello analisi**: ${report.modelUsed}`,
    `- **PDF verificato**: ${report.includedPdfName || 'Solo sorgenti .tex'}`,
    `- **Ground truth locale**: ${report.includedGroundTruth ? 'Attiva (' + report.groundTruthHighlightsUsed.join(', ') + ')' : 'Disattivata'}`,
    `- **Stato prontezza**: ${report.readinessStatus}`,
    `- **Metriche statiche**: ${report.staticSummary.filesAnalyzed} file · ~${report.staticSummary.totalWordsApprox} parole · ${report.staticSummary.equationsDetected ?? 0} equazioni · ${report.staticSummary.bibKeysDefined ?? 0} chiavi .bib · ${report.staticSummary.citationsUsed ?? 0} \\cite (${report.staticSummary.unresolvedCitations?.length ?? 0} irrisolte)`,
    '',
    `## Sintesi Esecutiva`,
    report.executiveSummary,
    '',
    `> **Motivazione stato**: ${report.readinessRationale}`,
    ''
  ];

  if (chapterCompleteness.length > 0) {
    lines.push(`## Mappa Completezza Capitoli (${chapterCompleteness.length})`);
    for (const ch of chapterCompleteness) {
      lines.push(`- **[${ch.status.toUpperCase()}] ${ch.expectedSection}** (${ch.foundInFile || 'Non presente'}): ${ch.assessment}`);
      if (ch.suggestedLatexSkeleton && ch.suggestedLatexSkeleton.trim()) {
        lines.push('```latex');
        lines.push(ch.suggestedLatexSkeleton.trim());
        lines.push('```');
      }
    }
    lines.push('');
  }

  lines.push(
    `## Valutazione Accademica`,
    ...report.evaluationMatrix.flatMap((c) => [
      `### ${c.label} (${c.status})`,
      c.summary,
      c.strengths.length > 0 ? `- **Punti di forza**: ${c.strengths.join('; ')}` : '',
      c.weaknesses.length > 0 ? `- **Criticità**: ${c.weaknesses.join('; ')}` : '',
      ''
    ])
  );

  if (formulaAudit.length > 0) {
    lines.push(`## Matrice Formule & Validazione Matematica (${formulaAudit.length})`);
    for (const fm of formulaAudit) {
      lines.push(
        `### ${fm.name} [${fm.status.toUpperCase()}]`,
        `- **Posizione**: \`${fm.file}\`${fm.lineHint ? ` (riga ~${fm.lineHint})` : ''}`,
        `- **Formula**: \`${fm.latexExpression}\``,
        `- **Verifiche**: Simboli/Unità: ${fm.symbolsDefined ? 'Sì' : 'No'} · Perché spiegato: ${fm.whyExplained ? 'Sì' : 'No'} · Validazione scientifica: ${fm.scientificallyValidated ? 'Sì' : 'No'}`,
        `- **Critica**: ${fm.critique}`
      );
      if (fm.suggestedPatchLatex && fm.suggestedPatchLatex.trim()) {
        lines.push('```latex', fm.suggestedPatchLatex.trim(), '```');
      }
      lines.push('');
    }
  }

  if (scientificValidation.length > 0) {
    lines.push(`## Validazione Scientifica del Progetto e dei Risultati (${scientificValidation.length})`);
    for (const sv of scientificValidation) {
      lines.push(
        `- **[${sv.status.toUpperCase()}] ${sv.pillar}**`,
        `  - Evidenza: ${sv.evidence}`,
        sv.gap ? `  - Gap: ${sv.gap}` : ''
      );
    }
    lines.push('');
  }

  if (citationAudit.length > 0) {
    lines.push(`## Verifica Citazioni & Documentazione (${citationAudit.length})`);
    for (const cit of citationAudit) {
      lines.push(
        `- **[${cit.issueType}]** \`${cit.file}\` (${cit.sectionRef})${cit.citeKey ? ` · \`\\cite{${cit.citeKey}}\`` : ''}`,
        `  - Affermazione: ${cit.claim}`,
        `  - Raccomandazione: ${cit.recommendation}`
      );
    }
    lines.push('');
  }

  lines.push(
    `## Riscontri & Patch LaTeX (${report.findings.length})`,
    ...report.findings.flatMap((f, idx) => {
      const entry = [
        `### ${idx + 1}. [${f.severity.toUpperCase()} · ${f.category}] ${f.title}`,
        `- **File**: \`${f.file}\` (${f.sectionRef}${f.lineHint ? `, riga ~${f.lineHint}` : ''})`,
        `- **Descrizione**: ${f.description}`,
        f.thesisQuote ? `- **Estratto tesi**: "${f.thesisQuote}"` : '',
        f.referenceEvidence ? `- **Evidenza di riferimento**: ${f.referenceEvidence}` : '',
        `- **Impatto**: ${f.academicImpact}`
      ];
      if (f.patch) {
        entry.push(
          `- **Patch LaTeX (testo principale)** (\`${f.patch.action}\` su \`${f.patch.targetFile}\` — ${f.patch.integrationNote}):`,
          '```latex',
          f.patch.replacementLatex,
          '```'
        );
        if (f.patch.appendixExtractLatex && f.patch.appendixExtractLatex.trim()) {
          entry.push(
            `- **Estratto da spostare in Appendice** (\`${f.patch.appendixTargetFile || 'capitoli/appendice_dettagli_operativi.tex'}\`):`,
            '```latex',
            f.patch.appendixExtractLatex.trim(),
            '```'
          );
        }
      }
      entry.push('');
      return entry;
    })
  );

  if (bibtexPatches.length > 0) {
    lines.push(`## Patch BibTeX Pronte (${bibtexPatches.length})`);
    lines.push('```bibtex', buildBibtexPatchesFile(report).trim(), '```', '');
  }

  if (report.missingTopicsChecklist.length > 0) {
    lines.push('## Checklist Elementi Mancanti da Integrare');
    for (const item of report.missingTopicsChecklist) {
      lines.push(`- [ ] ${item}`);
    }
  }

  return lines.filter((l) => l !== undefined && l !== '').join('\n');
}

export function buildConsolidatedLatexPatchesFile(report: ThesisAuditReport): string {
  const header = [
    `% ==============================================================================`,
    `% CasualWatt — Pacchetto Patch LaTeX da Integrare`,
    `% Cartella: ${report.folderName} (${report.folderId})`,
    `% Generato il: ${report.generatedAtUtc}`,
    `% ==============================================================================`,
    ''
  ];

  const blocks = report.findings
    .filter((f) => f.patch && f.patch.replacementLatex.trim())
    .map((f, idx) => {
      const p = f.patch!;
      const parts = [
        `% ------------------------------------------------------------------------------`,
        `% PATCH #${idx + 1}: [${f.severity.toUpperCase()} / ${f.category}] ${f.title}`,
        `% Target: ${p.targetFile} (${p.action})`,
        `% Ancoraggio: ${p.targetAnchor}`,
        `% Nota: ${p.integrationNote}`,
        `% ------------------------------------------------------------------------------`,
        p.replacementLatex.trim()
      ];
      if (p.appendixExtractLatex && p.appendixExtractLatex.trim()) {
        parts.push(
          '',
          `% >>> ESTRATTO PER APPENDICE (${p.appendixTargetFile || 'capitoli/appendice_dettagli_operativi.tex'}) <<<`,
          p.appendixExtractLatex.trim()
        );
      }
      parts.push('');
      return parts.join('\n');
    });

  const formulaBlocks = (report.formulaAudit || [])
    .filter((fm) => fm.suggestedPatchLatex && fm.suggestedPatchLatex.trim())
    .map((fm, idx) =>
      [
        `% ------------------------------------------------------------------------------`,
        `% FORMULA PATCH #${idx + 1}: [${fm.status.toUpperCase()}] ${fm.name}`,
        `% File: ${fm.file}${fm.lineHint ? ` (riga ~${fm.lineHint})` : ''}`,
        `% ------------------------------------------------------------------------------`,
        fm.suggestedPatchLatex.trim(),
        ''
      ].join('\n')
    );

  const chapterBlocks = (report.chapterCompleteness || [])
    .filter((ch) => ch.status !== 'present' && ch.suggestedLatexSkeleton && ch.suggestedLatexSkeleton.trim())
    .map((ch, idx) =>
      [
        `% ------------------------------------------------------------------------------`,
        `% SCHELETRO CAPITOLO/SEZIONE #${idx + 1}: [${ch.status.toUpperCase()}] ${ch.expectedSection}`,
        `% ------------------------------------------------------------------------------`,
        ch.suggestedLatexSkeleton.trim(),
        ''
      ].join('\n')
    );

  return [...header, ...blocks, ...formulaBlocks, ...chapterBlocks].join('\n');
}
