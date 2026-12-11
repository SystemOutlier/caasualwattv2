import React, { useState } from 'react';
import type { Historical321Audit, MudilabStrategyAggregate } from '../types/mudilab';
import type { Language } from '../types';

interface ParetoChartProps {
  aggregates: MudilabStrategyAggregate[];
  historicalRef?: Historical321Audit | null;
  lang: Language;
}

export const MudilabParetoChart: React.FC<ParetoChartProps> = ({ aggregates, historicalRef, lang }) => {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const validPoints = aggregates.filter((a) => a.ecpcJ !== null && Number.isFinite(a.ecpcJ));
  const hasMixedDomains = new Set(validPoints.map((p) => p.tier)).size > 1;
  const width = 680;
  const height = 320;
  const pad = { top: 24, right: 32, bottom: 48, left: 58 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const allEcpc = validPoints.map((p) => p.ecpcJ as number);
  if (historicalRef) allEcpc.push(historicalRef.overallEcpcJ);

  const maxEcpcRaw = allEcpc.length > 0 ? Math.max(...allEcpc) : 1000;
  const minEcpcRaw = allEcpc.length > 0 ? Math.min(...allEcpc) : 0;
  const xMin = Math.max(0, Math.floor(minEcpcRaw * 0.8));
  const xMax = Math.max(xMin + 100, Math.ceil(maxEcpcRaw * 1.12));

  const toX = (ecpc: number) => pad.left + ((ecpc - xMin) / (xMax - xMin)) * plotW;
  const toY = (acc: number) => pad.top + (1 - Math.max(0, Math.min(1, acc))) * plotH;

  const paretoFrontier = validPoints
    .filter((p) => p.isOnPareto)
    .sort((a, b) => (a.ecpcJ as number) - (b.ecpcJ as number));

  const frontierPath = paretoFrontier
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(p.ecpcJ as number).toFixed(1)} ${toY(p.accuracy).toFixed(1)}`)
    .join(' ');

  const hovered = validPoints.find((p) => p.groupKey === hoveredKey) || null;
  const xTicks = 5;
  const yTicks = [0, 0.25, 0.5, 0.75, 1.0];

  const trackColor = (track: 'C0' | 'A' | 'B') =>
    track === 'C0' ? '#f43f5e' : track === 'A' ? '#06b6d4' : '#f59e0b';

  const shortPointLabel = (p: MudilabStrategyAggregate) => {
    const code = p.strategyId.slice(0, 2);
    const multiModel = new Set(validPoints.map((x) => x.model)).size > 1;
    if (!multiModel) return code;
    const mShort = p.model.split(':')[0].slice(0, 8);
    return `${mShort}·${code}`;
  };

  return (
    <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h4 className="text-sm font-semibold text-slate-100">
            {lang === 'it'
              ? 'Frontiera di Pareto: ECPC (J/corretta) vs Accuratezza'
              : 'Pareto Frontier: ECPC (J/correct) vs Accuracy'}
          </h4>
          <p className="text-[11px] text-slate-400">
            {lang === 'it'
              ? 'Obiettivo: in alto a sinistra (accuratezza più alta, energia per risposta corretta più bassa). Cerchio = SLM Locale · Rombo = Cloud.'
              : 'Goal: top-left (higher accuracy, lower energy per correct answer). Circle = Local SLM · Diamond = Cloud.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-300">
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-rose-500 inline-block" />
            C0 (No MUDILab)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-cyan-400 inline-block" />
            Track A (LLM)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-amber-400 inline-block" />
            Track B (Python)
          </span>
          {historicalRef && (
            <span className="flex items-center gap-1.5 text-slate-400">
              <span className="w-2.5 h-2.5 border border-slate-400 rotate-45 inline-block" />
              Drive 321 ref
            </span>
          )}
        </div>
      </div>

      {hasMixedDomains && (
        <div className="mb-3 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-[11px] text-slate-300">
          {lang === 'it'
            ? 'Nota metrologica: il grafico include sia SLM locali (energia host EMI/RAPL o fisica) sia modelli Cloud (stima datacenter EcoLogits). Confronta i domini energetici tenendo distinta la colonna energyDomain.'
            : 'Metrology note: chart includes both local SLMs (host EMI/RAPL or physics energy) and Cloud models (EcoLogits datacenter estimate). Compare energy domains noting the energyDomain column.'}
        </div>
      )}

      {validPoints.length === 0 ? (
        <div className="h-[240px] flex items-center justify-center text-xs text-slate-500 font-mono">
          {lang === 'it'
            ? 'Esegui una campagna batch con almeno una risposta corretta per tracciare la frontiera di Pareto.'
            : 'Run a batch campaign with at least one correct answer to plot the Pareto frontier.'}
        </div>
      ) : (
        <div className="relative">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto select-none"
            role="img"
            aria-label="Pareto Frontier ECPC vs Accuracy"
          >
            {/* Horizontal grid lines */}
            {yTicks.map((yt) => {
              const y = toY(yt);
              return (
                <g key={yt}>
                  <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} stroke="#1e293b" strokeWidth="1" />
                  <text
                    x={pad.left - 8}
                    y={y + 4}
                    textAnchor="end"
                    fill="#94a3b8"
                    fontSize="10"
                    fontFamily="ui-monospace, SFMono-Regular, monospace"
                  >
                    {(yt * 100).toFixed(0)}%
                  </text>
                </g>
              );
            })}

            {/* Vertical grid lines */}
            {Array.from({ length: xTicks + 1 }, (_, i) => {
              const val = xMin + ((xMax - xMin) * i) / xTicks;
              const x = toX(val);
              return (
                <g key={i}>
                  <line x1={x} y1={pad.top} x2={x} y2={height - pad.bottom} stroke="#1e293b" strokeWidth="1" />
                  <text
                    x={x}
                    y={height - pad.bottom + 16}
                    textAnchor="middle"
                    fill="#94a3b8"
                    fontSize="10"
                    fontFamily="ui-monospace, SFMono-Regular, monospace"
                  >
                    {val.toFixed(0)} J
                  </text>
                </g>
              );
            })}

            {/* Axes */}
            <line x1={pad.left} y1={pad.top} x2={pad.left} y2={height - pad.bottom} stroke="#475569" strokeWidth="1.2" />
            <line
              x1={pad.left}
              y1={height - pad.bottom}
              x2={width - pad.right}
              y2={height - pad.bottom}
              stroke="#475569"
              strokeWidth="1.2"
            />

            {/* Axis Titles */}
            <text
              x={pad.left + plotW / 2}
              y={height - 8}
              textAnchor="middle"
              fill="#cbd5e1"
              fontSize="11"
              fontFamily="ui-monospace, SFMono-Regular, monospace"
            >
              ECPC · Energy per Correct Answer (J/correct)
            </text>
            <text
              x={15}
              y={pad.top + plotH / 2}
              textAnchor="middle"
              fill="#cbd5e1"
              fontSize="11"
              fontFamily="ui-monospace, SFMono-Regular, monospace"
              transform={`rotate(-90 15 ${pad.top + plotH / 2})`}
            >
              Accuracy (%)
            </text>

            {/* Pareto Frontier Line */}
            {paretoFrontier.length >= 2 && (
              <path
                d={frontierPath}
                fill="none"
                stroke="#10b981"
                strokeWidth="2"
                strokeDasharray="5 4"
                opacity="0.9"
              />
            )}

            {/* Historical 321 reference diamond */}
            {historicalRef && (
              <g>
                <rect
                  x={toX(historicalRef.overallEcpcJ) - 5}
                  y={toY(historicalRef.overallAccuracy) - 5}
                  width="10"
                  height="10"
                  fill="#0f172a"
                  stroke="#94a3b8"
                  strokeWidth="1.5"
                  transform={`rotate(45 ${toX(historicalRef.overallEcpcJ)} ${toY(historicalRef.overallAccuracy)})`}
                />
                <text
                  x={toX(historicalRef.overallEcpcJ) - 8}
                  y={toY(historicalRef.overallAccuracy) - 10}
                  textAnchor="end"
                  fill="#94a3b8"
                  fontSize="10"
                  fontFamily="ui-monospace, SFMono-Regular, monospace"
                >
                  Drive 321 (34.0%, 916 J)
                </text>
              </g>
            )}

            {/* Hover crosshair */}
            {hovered && hovered.ecpcJ !== null && (
              <g pointerEvents="none">
                <line
                  x1={toX(hovered.ecpcJ)}
                  y1={pad.top}
                  x2={toX(hovered.ecpcJ)}
                  y2={height - pad.bottom}
                  stroke="#334155"
                  strokeDasharray="3 3"
                />
                <line
                  x1={pad.left}
                  y1={toY(hovered.accuracy)}
                  x2={width - pad.right}
                  y2={toY(hovered.accuracy)}
                  stroke="#334155"
                  strokeDasharray="3 3"
                />
              </g>
            )}

            {/* Model x Strategy Points */}
            {validPoints.map((p) => {
              const cx = toX(p.ecpcJ as number);
              const cy = toY(p.accuracy);
              const color = trackColor(p.track);
              const isHover = hoveredKey === p.groupKey;
              const isCloud = p.tier === 'cloud';
              return (
                <g
                  key={p.groupKey}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredKey(p.groupKey)}
                  onMouseLeave={() => setHoveredKey(null)}
                >
                  {p.isOnPareto && (
                    <circle cx={cx} cy={cy} r={isHover ? 11 : 9} fill="none" stroke="#10b981" strokeWidth="1.5" />
                  )}
                  {isCloud ? (
                    <rect
                      x={cx - (isHover ? 6 : 5)}
                      y={cy - (isHover ? 6 : 5)}
                      width={isHover ? 12 : 10}
                      height={isHover ? 12 : 10}
                      fill={color}
                      stroke="#020617"
                      strokeWidth="1.5"
                      transform={`rotate(45 ${cx} ${cy})`}
                    />
                  ) : (
                    <circle cx={cx} cy={cy} r={isHover ? 6.5 : 5.5} fill={color} stroke="#020617" strokeWidth="1.5" />
                  )}
                  <text
                    x={cx + 9}
                    y={cy + 4}
                    fill={isHover ? '#ffffff' : '#e2e8f0'}
                    fontSize="10"
                    fontWeight="700"
                    fontFamily="ui-monospace, SFMono-Regular, monospace"
                  >
                    {shortPointLabel(p)}
                  </text>
                </g>
              );
            })}
          </svg>

          {hovered && (
            <div className="mt-2 px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
              <span className="font-bold text-white">
                {hovered.model} · {hovered.strategyId} ({hovered.tier === 'cloud' ? 'Cloud' : 'SLM'})
              </span>
              <span className="text-slate-300">
                Acc:{' '}
                <strong className="text-emerald-400">
                  {(hovered.accuracyScored ?? hovered.accuracy) !== null && hovered.scoredCount !== 0
                    ? `${((hovered.accuracyScored ?? hovered.accuracy) * 100).toFixed(1)}%`
                    : '—'}
                </strong>{' '}
                {hovered.ci95
                  ? `[${(hovered.ci95[0] * 100).toFixed(1)}–${(hovered.ci95[1] * 100).toFixed(1)}%]`
                  : lang === 'it'
                    ? '(IC 95%: non disponibile)'
                    : '(95% CI: unavailable)'}
              </span>
              <span className="text-slate-300">
                ECPC: <strong className="text-amber-300">{hovered.ecpcJ != null ? `${hovered.ecpcJ.toFixed(1)} J/c` : '—'}</strong> (
                {hovered.energyDomain || (lang === 'it' ? 'Sconosciuto' : 'Unknown')})
              </span>
              {hovered.deltaAccVsC0 != null && (
                <span className={hovered.deltaAccVsC0 >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  ΔAcc vs C0: {hovered.deltaAccVsC0 >= 0 ? '+' : ''}
                  {(hovered.deltaAccVsC0 * 100).toFixed(1)} pp
                </span>
              )}
              <span className={hovered.isOnPareto ? 'text-emerald-400 font-semibold' : 'text-slate-500'}>
                {hovered.isOnPareto ? 'PARETO OPTIMAL' : 'DOMINATED'}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface MarkdownDocViewerProps {
  markdown: string;
}

export const SimpleMarkdownViewer: React.FC<MarkdownDocViewerProps> = ({ markdown }) => {
  const lines = markdown.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Code block
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(
        <pre
          key={`code-${i}`}
          className="my-3 p-3 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300 overflow-x-auto leading-relaxed"
        >
          {codeLines.join('\n')}
        </pre>
      );
      continue;
    }

    // Markdown table
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        bodyRows.push(parseRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={`tbl-${i}`} className="my-3 overflow-x-auto border border-slate-800 rounded-lg">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-950 border-b border-slate-800 text-slate-300 font-semibold">
                {headers.map((h, hi) => (
                  <th key={hi} className="px-3 py-2 whitespace-nowrap">
                    {h.replace(/\*\*/g, '')}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {bodyRows.map((row, ri) => (
                <tr key={ri} className="hover:bg-slate-900/50">
                  {row.map((cell, ci) => (
                    <td key={ci} className="px-3 py-1.5 text-slate-300 font-mono text-[11px]">
                      {cell.replace(/\*\*/g, '').replace(/`/g, '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Headings
    if (line.startsWith('# ')) {
      blocks.push(
        <h2 key={`h1-${i}`} className="text-lg font-bold text-white mt-5 mb-2 pb-2 border-b border-slate-800">
          {line.slice(2)}
        </h2>
      );
      i++;
      continue;
    }
    if (line.startsWith('## ')) {
      blocks.push(
        <h3 key={`h2-${i}`} className="text-sm font-bold text-emerald-400 mt-5 mb-2 uppercase tracking-wide">
          {line.slice(3)}
        </h3>
      );
      i++;
      continue;
    }
    if (line.startsWith('### ')) {
      blocks.push(
        <h4 key={`h3-${i}`} className="text-xs font-bold text-slate-100 mt-4 mb-1.5">
          {line.slice(4)}
        </h4>
      );
      i++;
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${i}`} className="my-4 border-slate-800" />);
      i++;
      continue;
    }

    // Bullet list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="my-2 space-y-1 pl-4 list-disc text-xs text-slate-300 leading-relaxed">
          {items.map((it, idx) => (
            <li key={idx}>{it.replace(/\*\*/g, '').replace(/`/g, '')}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Blockquote
    if (line.startsWith('> ')) {
      blocks.push(
        <blockquote
          key={`bq-${i}`}
          className="my-2 px-3 py-2 rounded-lg bg-slate-950/90 border border-slate-800 text-xs text-slate-300 italic"
        >
          {line.slice(2).replace(/\*\*/g, '')}
        </blockquote>
      );
      i++;
      continue;
    }

    // Paragraph
    blocks.push(
      <p key={`p-${i}`} className="my-1.5 text-xs text-slate-300 leading-relaxed">
        {line.replace(/\*\*/g, '').replace(/`/g, '')}
      </p>
    );
    i++;
  }

  return <div className="space-y-0.5">{blocks}</div>;
};
