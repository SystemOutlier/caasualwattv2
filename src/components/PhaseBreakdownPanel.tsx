import React, { useMemo, useState } from 'react';
import {
  InferencePhase,
  Language,
  PhaseBreakdownSummary,
  PhaseEnergySegment
} from '../types';
import {
  computeAmortizedEnergyPerRequest,
  filterUiQualityReasons,
  getQualityDisplayDescriptor,
  normalizeRawQualityStatus
} from '../utils/energyCalculator';

interface PhaseBreakdownPanelProps {
  breakdown?: PhaseBreakdownSummary | null;
  lang: Language;
  compact?: boolean;
}

type BarMetricMode = 'incremental' | 'gross' | 'duration';

const PHASE_VISUALS: Record<
  InferencePhase,
  { color: string; barClass: string; textClass: string; labelIt: string; labelEn: string; regimeIt: string; regimeEn: string }
> = {
  cold_load: {
    color: '#6366F1',
    barClass: 'bg-indigo-500',
    textClass: 'text-indigo-400',
    labelIt: 'Cold-Load',
    labelEn: 'Cold-Load',
    regimeIt: 'I/O disco → RAM → VRAM',
    regimeEn: 'Disk → RAM → VRAM I/O'
  },
  warm_up: {
    color: '#D97706',
    barClass: 'bg-amber-600',
    textClass: 'text-amber-400',
    labelIt: 'Warm-up',
    labelEn: 'Warm-up',
    regimeIt: 'Kernel / KV-cache (escluso da ECPC)',
    regimeEn: 'Kernel / KV-cache (excluded from ECPC)'
  },
  prefill: {
    color: '#06B6D4',
    barClass: 'bg-cyan-500',
    textClass: 'text-cyan-400',
    labelIt: 'Prefill',
    labelEn: 'Prefill',
    regimeIt: 'Compute-bound (prompt parallelo)',
    regimeEn: 'Compute-bound (parallel prompt)'
  },
  decode: {
    color: '#10B981',
    barClass: 'bg-emerald-500',
    textClass: 'text-emerald-400',
    labelIt: 'Decode',
    labelEn: 'Decode',
    regimeIt: 'Memory-bandwidth-bound (autoregressivo)',
    regimeEn: 'Memory-bandwidth-bound (autoregressive)'
  },
  teardown: {
    color: '#94A3B8',
    barClass: 'bg-slate-400',
    textClass: 'text-slate-300',
    labelIt: 'Teardown',
    labelEn: 'Teardown',
    regimeIt: 'Unload VRAM + finestra power-tail',
    regimeEn: 'VRAM unload + power-tail window'
  },
  unattributed_gap: {
    color: '#475569',
    barClass: 'bg-slate-600',
    textClass: 'text-slate-400',
    labelIt: 'Gap inter-fase',
    labelEn: 'Inter-phase gap',
    regimeIt: 'Intervallo non marcato (conservazione)',
    regimeEn: 'Unmarked interval (conservation)'
  }
};

const AMORTIZATION_PRESETS = [1, 10, 50, 100, 1000];

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  if (seconds < 1) return `${(seconds * 1000).toFixed(0)} ms`;
  return `${seconds.toFixed(2)} s`;
}

function formatSignedJ(val: number | null, decimals = 3): string {
  if (val === null || !Number.isFinite(val)) return '—';
  const sign = val < 0 ? '−' : '';
  return `${sign}${Math.abs(val).toFixed(decimals)}`;
}

function renderVerdictGlyph(rawStatus: string, lang: Language, provenance?: string | null) {
  const desc = getQualityDisplayDescriptor(normalizeRawQualityStatus(rawStatus), lang, {
    provenance: provenance ?? null
  });
  return (
    <span className="inline-flex flex-col leading-tight">
      <span className={`font-mono text-xs ${desc.textClass} whitespace-nowrap`}>
        {desc.qualityLabel}
      </span>
      <span className="font-mono text-[10px] text-slate-400 whitespace-nowrap">
        {desc.provenanceLabel}
      </span>
    </span>
  );
}

export const PhaseBreakdownPanel: React.FC<PhaseBreakdownPanelProps> = ({
  breakdown,
  lang,
  compact = false
}) => {
  const [metricMode, setMetricMode] = useState<BarMetricMode>('incremental');
  const [activePhase, setActivePhase] = useState<InferencePhase | null>(null);
  const [amortizeN, setAmortizeN] = useState<number>(50);

  const isIt = lang === 'it';

  const hasIncremental = useMemo(
    () => Boolean(breakdown?.segments.some((s) => s.incrementalEnergyJ !== null)),
    [breakdown]
  );

  const effectiveMode: BarMetricMode =
    metricMode === 'incremental' && !hasIncremental ? 'gross' : metricMode;

  const barItems = useMemo(() => {
    if (!breakdown) return [];
    const usable = breakdown.segments.filter((s) => s.provenance !== 'not_applicable');
    const rawValues = usable.map((seg) => {
      if (effectiveMode === 'duration') return Math.max(0, seg.durationS);
      if (effectiveMode === 'incremental') {
        return seg.incrementalEnergyJ !== null ? Math.max(0, seg.incrementalEnergyJ) : 0;
      }
      return seg.grossEnergyJ !== null ? Math.max(0, seg.grossEnergyJ) : 0;
    });
    const sum = rawValues.reduce((a, b) => a + b, 0);
    return usable.map((seg, idx) => ({
      seg,
      value: rawValues[idx],
      pct: sum > 0 ? (rawValues[idx] / sum) * 100 : 0
    }));
  }, [breakdown, effectiveMode]);

  const selectedSegment: PhaseEnergySegment | null = useMemo(() => {
    if (!breakdown || !activePhase) return null;
    return breakdown.segments.find((s) => s.phase === activePhase) || null;
  }, [breakdown, activePhase]);

  const amortizedJ = useMemo(
    () => computeAmortizedEnergyPerRequest(breakdown, amortizeN),
    [breakdown, amortizeN]
  );

  if (!breakdown || breakdown.segments.length === 0) {
    return (
      <div className="bg-[#0c111d] border border-slate-800 rounded-xl p-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-200">
              {isIt ? 'Scomposizione Energetica per Fase' : 'Per-Phase Energy Breakdown'}
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              {isIt
                ? 'Dati di fase non disponibili per questo run (eseguire un nuovo benchmark per acquisire cold-load, warm-up, prefill, decode e teardown).'
                : 'Per-phase telemetry is unavailable for this archived run (execute a new benchmark to capture cold-load, warm-up, prefill, decode, and teardown).'}
            </p>
          </div>
        </div>
      </div>
    );
  }

  const isMeasured = breakdown.segments.some((s) => s.provenance === 'measured_counter_checkpoint');
  const isModelled = breakdown.segments.some((s) => s.provenance === 'modelled_timing_split');
  const provenanceLabel = isMeasured
    ? isIt
      ? 'Checkpoint contatore hardware'
      : 'Hardware counter checkpoints'
    : isModelled
      ? isIt
        ? 'Profilo di fase modellato'
        : 'Modelled phase profile'
      : isIt
        ? 'Provenienza non specificata'
        : 'Unspecified provenance';

  const hasLifecycleOverhead =
    breakdown.lifecycleOverheadJ !== null && breakdown.lifecycleOverheadJ > 0;

  return (
    <section className="bg-[#0c111d] border border-slate-800 rounded-xl p-5 space-y-5">
      {/* Header & Metric Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-4 border-b border-slate-800/80">
        <div>
          <h3 className="text-base font-semibold text-slate-100">
            {isIt ? 'Scomposizione Energetica per Fase' : 'Per-Phase Energy Breakdown'}
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 mt-1">
            <span>{provenanceLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {breakdown.conservationVerified
                ? isIt
                  ? `Conservazione verificata (residuo ${(breakdown.conservationResidualJ ?? 0).toExponential(1)} J)`
                  : `Conservation verified (residual ${(breakdown.conservationResidualJ ?? 0).toExponential(1)} J)`
                : isIt
                  ? 'Conservazione non verificata'
                  : 'Conservation unverified'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {formatDuration(breakdown.totalDurationS)}
            </span>
          </div>
        </div>

        {/* Interactive segmented control */}
        <div className="inline-flex items-center gap-1 p-1 bg-[#07090e] border border-slate-800 rounded-lg self-start lg:self-auto">
          <button
            type="button"
            disabled={!hasIncremental}
            onClick={() => setMetricMode('incremental')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              effectiveMode === 'incremental'
                ? 'bg-slate-800 text-slate-100'
                : 'text-slate-400 hover:text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed'
            }`}
          >
            {isIt ? 'Incrementale (J)' : 'Incremental (J)'}
          </button>
          <button
            type="button"
            onClick={() => setMetricMode('gross')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              effectiveMode === 'gross'
                ? 'bg-slate-800 text-slate-100'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {isIt ? 'Lorda (J)' : 'Gross (J)'}
          </button>
          <button
            type="button"
            onClick={() => setMetricMode('duration')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              effectiveMode === 'duration'
                ? 'bg-slate-800 text-slate-100'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {isIt ? 'Durata' : 'Duration'}
          </button>
        </div>
      </div>

      {/* Stacked Proportional Distribution Bar */}
      <div className="space-y-2.5">
        <div
          className="w-full h-7 rounded-md overflow-hidden bg-[#07090e] border border-slate-800 flex"
          role="group"
          aria-label={isIt ? 'Distribuzione percentuale per fase' : 'Percentage distribution by phase'}
        >
          {barItems.length > 0 ? (
            barItems.map(({ seg, pct }) => {
              const vis = PHASE_VISUALS[seg.phase];
              const isSelected = activePhase === seg.phase;
              const isDimmed = activePhase !== null && !isSelected;
              return (
                <button
                  key={seg.phase}
                  type="button"
                  style={{ width: `${Math.max(pct, pct > 0 ? 1.5 : 0)}%` }}
                  onMouseEnter={() => setActivePhase(seg.phase)}
                  onMouseLeave={() => setActivePhase(null)}
                  onClick={() => setActivePhase((cur) => (cur === seg.phase ? null : seg.phase))}
                  title={`${isIt ? vis.labelIt : vis.labelEn}: ${pct.toFixed(1)}%`}
                  className={`${vis.barClass} h-full relative transition-opacity duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 ${
                    isDimmed ? 'opacity-35' : 'opacity-95 hover:opacity-100'
                  } border-r border-[#07090e] last:border-r-0`}
                >
                  {pct >= 11 && (
                    <span className="absolute inset-0 flex items-center justify-center text-[11px] font-mono tabular-nums font-semibold text-slate-950 px-1 truncate">
                      {isIt ? vis.labelIt : vis.labelEn} {pct.toFixed(0)}%
                    </span>
                  )}
                </button>
              );
            })
          ) : (
            <div className="w-full h-full flex items-center justify-center text-xs text-slate-500 font-mono">
              {isIt ? 'Nessuna fase con energia positiva misurata' : 'No positive phase energy segments'}
            </div>
          )}
        </div>

        {/* Clean Legend */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
          {breakdown.segments.map((seg) => {
            const vis = PHASE_VISUALS[seg.phase];
            const item = barItems.find((b) => b.seg.phase === seg.phase);
            const isSelected = activePhase === seg.phase;
            return (
              <button
                key={seg.phase}
                type="button"
                onMouseEnter={() => setActivePhase(seg.phase)}
                onMouseLeave={() => setActivePhase(null)}
                onClick={() => setActivePhase((cur) => (cur === seg.phase ? null : seg.phase))}
                className={`inline-flex items-center gap-2 transition-opacity duration-150 ${
                  activePhase && !isSelected ? 'opacity-45' : 'opacity-100'
                }`}
              >
                <span className={`w-2.5 h-2.5 rounded-xs ${vis.barClass}`} aria-hidden="true" />
                <span className="text-slate-200 font-medium">{isIt ? vis.labelIt : vis.labelEn}</span>
                <span className="font-mono tabular-nums text-slate-400">
                  {seg.provenance === 'not_applicable'
                    ? 'N/A'
                    : item
                      ? `${item.pct.toFixed(1)}%`
                      : '0%'}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Key Efficiency & Amortization KPI Strip */}
      <div className={`grid grid-cols-1 ${compact ? 'md:grid-cols-3' : 'md:grid-cols-3'} gap-4`}>
        {/* Prefill Efficiency */}
        <div className="bg-[#07090e] border border-slate-800 rounded-lg p-4">
          <div className="text-xs text-slate-400">
            {isIt ? 'Efficienza Prefill (Input)' : 'Prefill Efficiency (Input)'}
          </div>
          <div className="mt-1.5 flex items-baseline">
            <span className="text-2xl font-mono tabular-nums font-semibold text-cyan-400">
              {breakdown.prefillJPerInputToken !== null
                ? breakdown.prefillJPerInputToken.toFixed(4)
                : '—'}
            </span>
            <span className="text-xs font-mono text-slate-400 ml-1.5">J/in-tok</span>
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            {breakdown.prefillEnergyJ !== null
              ? `${formatSignedJ(breakdown.prefillEnergyJ, 2)} J`
              : '—'}
          </div>
        </div>

        {/* Decode Efficiency */}
        <div className="bg-[#07090e] border border-slate-800 rounded-lg p-4">
          <div className="text-xs text-slate-400">
            {isIt ? 'Efficienza Decode (Output)' : 'Decode Efficiency (Output)'}
          </div>
          <div className="mt-1.5 flex items-baseline">
            <span className="text-2xl font-mono tabular-nums font-semibold text-emerald-400">
              {breakdown.decodeJPerOutputToken !== null
                ? breakdown.decodeJPerOutputToken.toFixed(4)
                : '—'}
            </span>
            <span className="text-xs font-mono text-slate-400 ml-1.5">J/out-tok</span>
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            {breakdown.decodeEnergyJ !== null
              ? `${formatSignedJ(breakdown.decodeEnergyJ, 2)} J`
              : '—'}
          </div>
        </div>

        {/* Amortized Lifecycle Cost Simulator */}
        <div className="bg-[#07090e] border border-slate-800 rounded-lg p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-slate-400">
              {isIt ? 'Costo Ammortizzato / Richiesta' : 'Amortized Cost / Request'}
            </span>
            <span className="text-[11px] font-mono tabular-nums text-slate-500">
              N = {amortizeN}
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline">
            <span className="text-2xl font-mono tabular-nums font-semibold text-slate-100">
              {amortizedJ !== null ? amortizedJ.toFixed(2) : '—'}
            </span>
            <span className="text-xs font-mono text-slate-400 ml-1.5">J/req</span>
          </div>
          <div className="flex items-center gap-1 mt-2 flex-wrap">
            {AMORTIZATION_PRESETS.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setAmortizeN(n)}
                className={`px-2 py-0.5 text-[11px] font-mono tabular-nums rounded transition-colors ${
                  amortizeN === n
                    ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/50'
                    : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200'
                }`}
              >
                {n}
              </button>
            ))}
          </div>
          <div className="text-[11px] text-slate-500 mt-1.5">
            {hasLifecycleOverhead
              ? isIt
                ? `Ammortizza ${(breakdown.lifecycleOverheadJ ?? 0).toFixed(2)} J (cold-load + teardown); warm-up escluso.`
                : `Amortizes ${(breakdown.lifecycleOverheadJ ?? 0).toFixed(2)} J (cold-load + teardown); warm-up excluded.`
              : isIt
                ? 'Attiva cold-load o teardown per simulare l’ammortamento su N richieste.'
                : 'Enable cold-load or teardown to model overhead amortization over N requests.'}
          </div>
        </div>
      </div>

      {/* Metrological Per-Phase Table */}
      <div className="overflow-x-auto border border-slate-800 rounded-lg">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-[#07090e] border-b border-slate-800 text-[11px] font-medium text-slate-400">
              <th className="py-2.5 px-3">{isIt ? 'Fase' : 'Phase'}</th>
              <th className="py-2.5 px-3 text-right">{isIt ? 'Durata' : 'Duration'}</th>
              <th className="py-2.5 px-3 text-right">{isIt ? 'Potenza Media' : 'Avg Power'}</th>
              <th className="py-2.5 px-3 text-right">{isIt ? 'Lorda (J)' : 'Gross (J)'}</th>
              <th className="py-2.5 px-3 text-right">
                {isIt ? 'Incrementale (±u)' : 'Incremental (±u)'}
              </th>
              <th className="py-2.5 px-3 text-right">J / tok</th>
              <th className="py-2.5 px-3 text-right">SNR</th>
              <th className="py-2.5 px-3">{isIt ? 'Quality Gate' : 'Quality Gate'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70 text-xs">
            {breakdown.segments.map((seg) => {
              const vis = PHASE_VISUALS[seg.phase];
              const isSelected = activePhase === seg.phase;
              const isShortWindow = seg.quality.reasons.some((r) =>
                r.includes('phase_duration_below_sensor_reliability_window')
              );
              return (
                <tr
                  key={seg.phase}
                  onMouseEnter={() => setActivePhase(seg.phase)}
                  onMouseLeave={() => setActivePhase(null)}
                  onClick={() => setActivePhase((cur) => (cur === seg.phase ? null : seg.phase))}
                  className={`cursor-pointer transition-colors duration-150 ${
                    isSelected ? 'bg-slate-800/60' : 'hover:bg-slate-900/60'
                  }`}
                >
                  <td className="py-2.5 px-3">
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-xs shrink-0 ${vis.barClass}`} aria-hidden="true" />
                      <div>
                        <div className="font-medium text-slate-200">
                          {isIt ? vis.labelIt : vis.labelEn}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {isIt ? vis.regimeIt : vis.regimeEn}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                    {formatDuration(seg.durationS)}
                    {isShortWindow && (
                      <div className="text-[10px] text-amber-400">
                        &lt; {(seg.minReliableDurationS * 1000).toFixed(0)} ms
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                    {seg.averagePowerW !== null ? `${seg.averagePowerW.toFixed(1)} W` : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                    {seg.grossEnergyJ !== null ? `${seg.grossEnergyJ.toFixed(3)} J` : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    <span
                      className={
                        seg.incrementalEnergyJ !== null && seg.incrementalEnergyJ < 0
                          ? 'text-amber-400'
                          : 'text-slate-100'
                      }
                    >
                      {seg.incrementalEnergyJ !== null
                        ? `${formatSignedJ(seg.incrementalEnergyJ, 3)} J`
                        : '—'}
                    </span>
                    {seg.uncertaintyJ !== null && (
                      <span className="text-slate-500 text-[11px] ml-1">
                        ±{seg.uncertaintyJ.toFixed(3)}
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                    {seg.joulesPerToken !== null ? `${seg.joulesPerToken.toFixed(4)}` : '—'}
                    {seg.tokens !== null && seg.tokens > 0 && (
                      <div className="text-[10px] text-slate-500">{seg.tokens} tok</div>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                    {seg.quality.snr !== null ? `${seg.quality.snr.toFixed(1)}×` : '—'}
                  </td>
                  <td className="py-2.5 px-3">
                    <div>{renderVerdictGlyph(seg.quality.rawStatus, lang, seg.provenance)}</div>
                    {(() => {
                      const visiblePhaseReasons = filterUiQualityReasons(seg.quality.reasons);
                      return visiblePhaseReasons.length > 0 ? (
                        <div className="text-[11px] text-slate-500 truncate max-w-[260px]" title={visiblePhaseReasons.join(' · ')}>
                          {visiblePhaseReasons[0]}
                        </div>
                      ) : null;
                    })()}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Selected Phase Metrological Diagnostic Detail */}
      {selectedSegment && (
        <div className="bg-[#07090e] border border-slate-800 rounded-lg px-4 py-3 text-xs space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-200">
              {isIt ? 'Diagnostica fase: ' : 'Phase diagnostic: '}
              {isIt ? PHASE_VISUALS[selectedSegment.phase].labelIt : PHASE_VISUALS[selectedSegment.phase].labelEn}
            </span>
            <span className="font-mono text-slate-400">
              {selectedSegment.provenance} · min_window={(selectedSegment.minReliableDurationS * 1000).toFixed(0)} ms
              {selectedSegment.ollamaReportedDurationS !== null
                ? ` · ollama_server=${formatDuration(selectedSegment.ollamaReportedDurationS)}`
                : ''}
            </span>
          </div>
          {(() => {
            const visibleSelectedReasons = filterUiQualityReasons(selectedSegment.quality.reasons);
            return visibleSelectedReasons.length > 0 ? (
              <div className="text-slate-400 font-mono text-[11px]">
                {visibleSelectedReasons.join(' · ')}
              </div>
            ) : (
              <div className="text-emerald-400/90 text-[11px]">
                {isIt
                  ? 'Tutti i criteri metrologici superati per questa fase.'
                  : 'All metrological criteria passed for this phase.'}
              </div>
            );
          })()}
        </div>
      )}
    </section>
  );
};
