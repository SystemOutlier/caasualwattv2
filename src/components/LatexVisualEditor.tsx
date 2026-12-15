import React, { useMemo, useState } from 'react';
import katex from 'katex';
import {
  Bold,
  Italic,
  Code,
  Sigma,
  List,
  ListOrdered,
  Table2,
  Heading1,
  Heading2,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  ChevronDown,
  ChevronRight,
  FileCode2,
  BookOpen
} from 'lucide-react';
import type { VisualLatexBlock } from '../types/thesisAudit';
import { parseLatexToVisualBlocks, serializeVisualBlocksToLatex } from '../utils/latexStudioEngine';

interface LatexVisualEditorProps {
  lang: 'it' | 'en';
  source: string;
  onChangeSource: (nextLatex: string) => void;
}

function renderKatexSafe(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr || '\\text{...}', {
      displayMode,
      throwOnError: false,
      trust: false,
      strict: false
    });
  } catch {
    return '';
  }
}

export const LatexVisualEditor: React.FC<LatexVisualEditorProps> = ({ lang, source, onChangeSource }) => {
  const isIt = lang === 'it';
  const blocks = useMemo(() => parseLatexToVisualBlocks(source), [source]);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [expandedRawIds, setExpandedRawIds] = useState<Record<string, boolean>>({});

  const commitBlocks = (nextBlocks: VisualLatexBlock[]) => {
    onChangeSource(serializeVisualBlocksToLatex(nextBlocks));
  };

  const updateBlock = (id: string, updater: (blk: VisualLatexBlock) => VisualLatexBlock) => {
    commitBlocks(blocks.map((b) => (b.id === id ? updater(b) : b)));
  };

  const moveBlock = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= blocks.length) return;
    const copy = [...blocks];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    commitBlocks(copy);
  };

  const deleteBlock = (id: string) => {
    commitBlocks(blocks.filter((b) => b.id !== id));
  };

  const insertBlockAfterActive = (newBlock: Omit<VisualLatexBlock, 'id'>) => {
    const created: VisualLatexBlock = {
      ...newBlock,
      id: `ins_${Date.now().toString(36)}`
    };
    const idx = activeBlockId ? blocks.findIndex((b) => b.id === activeBlockId) : blocks.length - 1;
    const insertAt = idx >= 0 ? idx + 1 : blocks.length;
    const copy = [...blocks];
    copy.splice(insertAt, 0, created);
    commitBlocks(copy);
    setActiveBlockId(created.id);
  };

  const wrapActiveParagraphWith = (prefix: string, suffix: string, placeholder: string) => {
    const active = blocks.find((b) => b.id === activeBlockId && (b.type === 'paragraph' || b.type === 'abstract'));
    if (!active) {
      insertBlockAfterActive({
        type: 'paragraph',
        content: `${prefix}${placeholder}${suffix}`
      });
      return;
    }
    updateBlock(active.id, (b) => ({
      ...b,
      content: `${b.content}${b.content.endsWith(' ') ? '' : ' '}${prefix}${placeholder}${suffix}`
    }));
  };

  const toggleRaw = (id: string) => {
    setExpandedRawIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="flex flex-col h-full bg-slate-950">
      {/* WYSIWYM Formatting & Block Insertion Toolbar */}
      <div className="flex flex-wrap items-center gap-1 px-3 py-2 border-b border-slate-800 bg-slate-900/90 shrink-0">
        <button
          type="button"
          onClick={() => wrapActiveParagraphWith('\\textbf{', '}', isIt ? 'testo in grassetto' : 'bold text')}
          title={isIt ? 'Inserisci grassetto (\\textbf)' : 'Insert bold (\\textbf)'}
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Bold className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">{isIt ? 'Grassetto' : 'Bold'}</span>
        </button>
        <button
          type="button"
          onClick={() => wrapActiveParagraphWith('\\emph{', '}', isIt ? 'corsivo' : 'italic')}
          title={isIt ? 'Inserisci corsivo (\\emph)' : 'Insert italic (\\emph)'}
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Italic className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">{isIt ? 'Corsivo' : 'Italic'}</span>
        </button>
        <button
          type="button"
          onClick={() => wrapActiveParagraphWith('\\texttt{', '}', 'codice')}
          title={isIt ? 'Inserisci codice inline (\\texttt)' : 'Insert inline code (\\texttt)'}
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Code className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">Mono</span>
        </button>
        <button
          type="button"
          onClick={() => wrapActiveParagraphWith('\\cite{', '}', 'chiave2026')}
          title={isIt ? 'Inserisci citazione bibliografica (\\cite)' : 'Insert citation (\\cite)'}
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
        >
          <BookOpen className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">Cite</span>
        </button>

        <span className="w-px h-4 bg-slate-800 mx-1" aria-hidden="true" />

        <button
          type="button"
          onClick={() =>
            insertBlockAfterActive({
              type: 'section',
              content: isIt ? 'Nuova Sezione' : 'New Section',
              label: `sec:nuova_${blocks.length + 1}`
            })
          }
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Heading1 className="w-3.5 h-3.5 text-emerald-400" />
          <span>{isIt ? 'Sezione' : 'Section'}</span>
        </button>
        <button
          type="button"
          onClick={() =>
            insertBlockAfterActive({
              type: 'subsection',
              content: isIt ? 'Nuova Sottosezione' : 'New Subsection'
            })
          }
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Heading2 className="w-3.5 h-3.5 text-emerald-400" />
          <span>{isIt ? 'Sottosez.' : 'Subsec.'}</span>
        </button>
        <button
          type="button"
          onClick={() =>
            insertBlockAfterActive({
              type: 'math_display',
              content: 'E_{\\text{inc}} = E_{\\text{gross}} - P_{\\text{base}} \\cdot \\Delta t',
              mathEnv: 'equation',
              label: `eq:formula_${blocks.length + 1}`
            })
          }
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Sigma className="w-3.5 h-3.5 text-emerald-400" />
          <span>{isIt ? 'Formula' : 'Equation'}</span>
        </button>
        <button
          type="button"
          onClick={() =>
            insertBlockAfterActive({
              type: 'list',
              content: '',
              listStyle: 'itemize',
              listItems: [isIt ? 'Primo elemento' : 'First item', isIt ? 'Secondo elemento' : 'Second item']
            })
          }
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
        >
          <List className="w-3.5 h-3.5 text-emerald-400" />
          <span>{isIt ? 'Elenco' : 'List'}</span>
        </button>
        <button
          type="button"
          onClick={() =>
            insertBlockAfterActive({
              type: 'table',
              content: '',
              tableData: {
                caption: isIt ? 'Confronto sperimentale' : 'Experimental comparison',
                label: `tab:tabella_${blocks.length + 1}`,
                columnSpec: 'l r r',
                headers: ['Configurazione', 'Energia (J)', 'Accuratezza'],
                rows: [
                  ['B5 (Qwen3.5:4B)', '261,5', '100,0\\%'],
                  ['Baseline C0', '446,0', '4,2\\%']
                ],
                environment: 'tabular'
              }
            })
          }
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Table2 className="w-3.5 h-3.5 text-emerald-400" />
          <span>{isIt ? 'Tabella' : 'Table'}</span>
        </button>
      </div>

      {/* Document Canvas (WYSIWYM Semantic Blocks) */}
      <div className="flex-1 overflow-y-auto px-5 py-5 space-y-3">
        {blocks.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400 space-y-3">
            <p>{isIt ? 'Il file è vuoto. Aggiungi un blocco per iniziare a scrivere.' : 'This file is empty. Add a block to start writing.'}</p>
            <button
              type="button"
              onClick={() => insertBlockAfterActive({ type: 'paragraph', content: '' })}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {isIt ? 'Nuovo paragrafo' : 'New paragraph'}
            </button>
          </div>
        ) : (
          blocks.map((blk, idx) => {
            const isActive = activeBlockId === blk.id;

            return (
              <div
                key={blk.id}
                onClick={() => setActiveBlockId(blk.id)}
                className={`group rounded-lg border transition-colors ${
                  isActive
                    ? 'border-emerald-500/50 bg-slate-900/90'
                    : 'border-slate-800/80 bg-slate-900/40 hover:border-slate-700'
                }`}
              >
                {/* Minimal block header bar */}
                <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-800/60 text-[11px] text-slate-400">
                  <div className="flex items-center gap-2 font-mono">
                    <span className="text-slate-300 font-medium">
                      {blk.type === 'chapter'
                        ? '\\chapter'
                        : blk.type === 'section'
                          ? '\\section'
                          : blk.type === 'subsection'
                            ? '\\subsection'
                            : blk.type === 'subsubsection'
                              ? '\\subsubsection'
                              : blk.type === 'abstract'
                                ? 'Abstract'
                                : blk.type === 'math_display'
                                  ? 'Formula LaTeX'
                                  : blk.type === 'list'
                                    ? blk.listStyle === 'enumerate'
                                      ? 'Elenco numerato'
                                      : 'Elenco puntato'
                                    : blk.type === 'table'
                                      ? 'Tabella LaTeX'
                                      : blk.type === 'raw_latex'
                                        ? 'Blocco LaTeX nativo'
                                        : isIt
                                          ? 'Paragrafo'
                                          : 'Paragraph'}
                    </span>
                    {blk.label && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-emerald-400/90">{blk.label}</span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-1 opacity-70 group-hover:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        moveBlock(idx, -1);
                      }}
                      disabled={idx === 0}
                      title={isIt ? 'Sposta su' : 'Move up'}
                      className="p-1 rounded hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        moveBlock(idx, 1);
                      }}
                      disabled={idx === blocks.length - 1}
                      title={isIt ? 'Sposta giù' : 'Move down'}
                      className="p-1 rounded hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteBlock(blk.id);
                      }}
                      title={isIt ? 'Elimina blocco' : 'Delete block'}
                      className="p-1 rounded hover:bg-rose-950/60 hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {/* Block Body */}
                <div className="p-3">
                  {(blk.type === 'chapter' ||
                    blk.type === 'section' ||
                    blk.type === 'subsection' ||
                    blk.type === 'subsubsection') && (
                    <div className="space-y-2">
                      <input
                        type="text"
                        value={blk.content}
                        onChange={(e) => updateBlock(blk.id, (b) => ({ ...b, content: e.target.value }))}
                        className={`w-full bg-transparent text-slate-100 focus:outline-none ${
                          blk.type === 'chapter'
                            ? 'text-xl font-bold'
                            : blk.type === 'section'
                              ? 'text-lg font-bold'
                              : blk.type === 'subsection'
                                ? 'text-base font-semibold'
                                : 'text-sm font-semibold'
                        }`}
                      />
                      <div className="flex items-center gap-2 text-xs text-slate-400">
                        <span className="font-mono text-[11px]">\label:</span>
                        <input
                          type="text"
                          value={blk.label || ''}
                          onChange={(e) => updateBlock(blk.id, (b) => ({ ...b, label: e.target.value }))}
                          placeholder="sec:esempio"
                          className="bg-slate-950 border border-slate-800 rounded px-2 py-0.5 text-[11px] font-mono text-slate-200 focus:outline-none focus:border-emerald-500 w-52"
                        />
                      </div>
                    </div>
                  )}

                  {(blk.type === 'paragraph' || blk.type === 'abstract') && (
                    <textarea
                      value={blk.content}
                      rows={Math.max(2, Math.min(12, Math.ceil(blk.content.length / 88) + 1))}
                      onChange={(e) => updateBlock(blk.id, (b) => ({ ...b, content: e.target.value }))}
                      className="w-full bg-transparent text-sm leading-relaxed text-slate-200 focus:outline-none resize-y"
                      placeholder={isIt ? 'Scrivi il testo del paragrafo (supporta \\textbf{}, \\emph{}, $...$, \\cite{})...' : 'Write paragraph text...'}
                    />
                  )}

                  {blk.type === 'math_display' && (
                    <div className="space-y-3">
                      <div
                        className="rounded-md bg-slate-950 border border-slate-800 px-4 py-3 text-slate-100 overflow-x-auto text-center"
                        dangerouslySetInnerHTML={{ __html: renderKatexSafe(blk.content, true) }}
                      />
                      <div className="flex flex-col sm:flex-row gap-2">
                        <textarea
                          value={blk.content}
                          rows={2}
                          onChange={(e) => updateBlock(blk.id, (b) => ({ ...b, content: e.target.value }))}
                          className="flex-1 bg-slate-950 border border-slate-800 rounded-md px-2.5 py-1.5 text-xs font-mono text-emerald-300 focus:outline-none focus:border-emerald-500 resize-y"
                        />
                        <div className="flex flex-col gap-1.5 sm:w-44">
                          <select
                            value={blk.mathEnv || 'equation'}
                            onChange={(e) =>
                              updateBlock(blk.id, (b) => ({
                                ...b,
                                mathEnv: e.target.value as 'bracket' | 'equation' | 'align'
                              }))
                            }
                            className="bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs font-mono text-slate-200"
                          >
                            <option value="equation">equation</option>
                            <option value="align">align</option>
                            <option value="bracket">\[ ... \]</option>
                          </select>
                          <input
                            type="text"
                            value={blk.label || ''}
                            onChange={(e) => updateBlock(blk.id, (b) => ({ ...b, label: e.target.value }))}
                            placeholder="eq:etichetta"
                            className="bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs font-mono text-slate-200"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {blk.type === 'list' && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => updateBlock(blk.id, (b) => ({ ...b, listStyle: 'itemize' }))}
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer ${
                              blk.listStyle !== 'enumerate'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            <List className="w-3 h-3" />
                            Puntato
                          </button>
                          <button
                            type="button"
                            onClick={() => updateBlock(blk.id, (b) => ({ ...b, listStyle: 'enumerate' }))}
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer ${
                              blk.listStyle === 'enumerate'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            <ListOrdered className="w-3 h-3" />
                            Numerato
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            updateBlock(blk.id, (b) => ({
                              ...b,
                              listItems: [...(b.listItems || []), '']
                            }))
                          }
                          className="text-[11px] text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                        >
                          + {isIt ? 'Aggiungi voce' : 'Add item'}
                        </button>
                      </div>

                      <div className="space-y-1.5">
                        {(blk.listItems || []).map((item, itemIdx) => (
                          <div key={itemIdx} className="flex items-start gap-2">
                            <span className="text-xs font-mono text-slate-500 pt-1.5 w-5 text-right shrink-0 tabular-nums">
                              {blk.listStyle === 'enumerate' ? `${itemIdx + 1}.` : '•'}
                            </span>
                            <input
                              type="text"
                              value={item}
                              onChange={(e) => {
                                const next = [...(blk.listItems || [])];
                                next[itemIdx] = e.target.value;
                                updateBlock(blk.id, (b) => ({ ...b, listItems: next }));
                              }}
                              className="flex-1 bg-slate-950 border border-slate-800 rounded px-2.5 py-1 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const next = (blk.listItems || []).filter((_, j) => j !== itemIdx);
                                updateBlock(blk.id, (b) => ({ ...b, listItems: next.length > 0 ? next : [''] }));
                              }}
                              className="p-1 text-slate-500 hover:text-rose-300 cursor-pointer"
                              aria-label="Remove item"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {blk.type === 'table' && blk.tableData && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={blk.tableData.caption}
                          onChange={(e) =>
                            updateBlock(blk.id, (b) => ({
                              ...b,
                              tableData: b.tableData ? { ...b.tableData, caption: e.target.value } : undefined
                            }))
                          }
                          placeholder={isIt ? 'Didascalia tabella (\\caption)' : 'Table caption'}
                          className="bg-slate-950 border border-slate-800 rounded px-2.5 py-1 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
                        />
                        <input
                          type="text"
                          value={blk.tableData.label}
                          onChange={(e) =>
                            updateBlock(blk.id, (b) => ({
                              ...b,
                              tableData: b.tableData ? { ...b.tableData, label: e.target.value } : undefined
                            }))
                          }
                          placeholder="tab:etichetta"
                          className="bg-slate-950 border border-slate-800 rounded px-2.5 py-1 text-xs font-mono text-slate-200 focus:outline-none focus:border-emerald-500"
                        />
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-xs border-collapse">
                          <thead>
                            <tr className="border-b border-slate-700">
                              {blk.tableData.headers.map((h, cIdx) => (
                                <th key={cIdx} className="p-1">
                                  <input
                                    type="text"
                                    value={h}
                                    onChange={(e) => {
                                      const nextHeaders = [...blk.tableData!.headers];
                                      nextHeaders[cIdx] = e.target.value;
                                      updateBlock(blk.id, (b) => ({
                                        ...b,
                                        tableData: { ...b.tableData!, headers: nextHeaders }
                                      }));
                                    }}
                                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 font-semibold text-emerald-300 focus:outline-none focus:border-emerald-500"
                                  />
                                </th>
                              ))}
                              <th className="w-7" />
                            </tr>
                          </thead>
                          <tbody>
                            {blk.tableData.rows.map((row, rIdx) => (
                              <tr key={rIdx} className="border-b border-slate-800/60">
                                {row.map((cell, cIdx) => (
                                  <td key={cIdx} className="p-1">
                                    <input
                                      type="text"
                                      value={cell}
                                      onChange={(e) => {
                                        const nextRows = blk.tableData!.rows.map((r) => [...r]);
                                        nextRows[rIdx][cIdx] = e.target.value;
                                        updateBlock(blk.id, (b) => ({
                                          ...b,
                                          tableData: { ...b.tableData!, rows: nextRows }
                                        }));
                                      }}
                                      className="w-full bg-slate-950/70 border border-slate-800/80 rounded px-2 py-1 font-mono text-slate-200 tabular-nums focus:outline-none focus:border-emerald-500"
                                    />
                                  </td>
                                ))}
                                <td className="p-1 text-center">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const nextRows = blk.tableData!.rows.filter((_, j) => j !== rIdx);
                                      updateBlock(blk.id, (b) => ({
                                        ...b,
                                        tableData: {
                                          ...b.tableData!,
                                          rows: nextRows.length > 0 ? nextRows : [new Array(b.tableData!.headers.length).fill('')]
                                        }
                                      }));
                                    }}
                                    className="text-slate-500 hover:text-rose-300 cursor-pointer"
                                    aria-label="Remove row"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="flex items-center gap-3 text-[11px]">
                        <button
                          type="button"
                          onClick={() =>
                            updateBlock(blk.id, (b) => ({
                              ...b,
                              tableData: {
                                ...b.tableData!,
                                rows: [...b.tableData!.rows, new Array(b.tableData!.headers.length).fill('')]
                              }
                            }))
                          }
                          className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                        >
                          + {isIt ? 'Aggiungi riga' : 'Add row'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateBlock(blk.id, (b) => ({
                              ...b,
                              tableData: {
                                ...b.tableData!,
                                columnSpec: `${b.tableData!.columnSpec} l`,
                                headers: [...b.tableData!.headers, 'Col'],
                                rows: b.tableData!.rows.map((r) => [...r, ''])
                              }
                            }))
                          }
                          className="text-slate-300 hover:text-white font-medium cursor-pointer"
                        >
                          + {isIt ? 'Aggiungi colonna' : 'Add column'}
                        </button>
                      </div>
                    </div>
                  )}

                  {blk.type === 'raw_latex' && (
                    <div>
                      <button
                        type="button"
                        onClick={() => toggleRaw(blk.id)}
                        className="flex items-center gap-2 text-xs text-slate-300 hover:text-white cursor-pointer w-full text-left"
                      >
                        {expandedRawIds[blk.id] ? (
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                        )}
                        <FileCode2 className="w-3.5 h-3.5 text-amber-400" />
                        <span className="font-mono truncate">
                          {blk.content.split(/\r?\n/)[0]?.slice(0, 72) || 'LaTeX'}
                        </span>
                        <span className="text-[11px] text-slate-500 ml-auto shrink-0 tabular-nums">
                          {blk.content.split(/\r?\n/).length} {isIt ? 'righe' : 'lines'}
                        </span>
                      </button>
                      {expandedRawIds[blk.id] && (
                        <textarea
                          value={blk.content}
                          rows={Math.min(18, Math.max(4, blk.content.split(/\r?\n/).length + 1))}
                          onChange={(e) => updateBlock(blk.id, (b) => ({ ...b, content: e.target.value }))}
                          className="mt-2 w-full bg-slate-950 border border-slate-800 rounded-md p-2.5 text-xs font-mono text-amber-200/90 focus:outline-none focus:border-emerald-500 resize-y"
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        <div className="pt-2 flex justify-center">
          <button
            type="button"
            onClick={() => insertBlockAfterActive({ type: 'paragraph', content: '' })}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-800 text-xs text-slate-300 hover:text-white hover:border-slate-700 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-emerald-400" />
            {isIt ? 'Aggiungi paragrafo in coda' : 'Append paragraph'}
          </button>
        </div>
      </div>
    </div>
  );
};
