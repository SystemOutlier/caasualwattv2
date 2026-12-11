import React from 'react';
import { Info } from 'lucide-react';
import { Language } from '../types';

interface SensorCalibrationNoticeProps {
  lang: Language;
  className?: string;
}

export const SensorCalibrationNotice: React.FC<SensorCalibrationNoticeProps> = ({
  lang,
  className = ''
}) => {
  const isIt = lang === 'it';
  return (
    <div
      className={`bg-slate-900 border border-slate-800 rounded-xl px-4 py-3 text-xs flex items-start gap-3 ${className}`.trim()}
    >
      <Info className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
      <div className="space-y-1 text-slate-300 leading-relaxed">
        <p className="font-semibold text-slate-100">
          {isIt
            ? 'Nota metrologica sui sensori hardware interni (EMI / RAPL / NVML)'
            : 'Metrological note on internal hardware sensors (EMI / RAPL / NVML)'}
        </p>
        <p className="text-slate-400">
          {isIt ? (
            <>
              I contatori di sistema (<span className="font-mono text-slate-300">Windows EMI</span>,{' '}
              <span className="font-mono text-slate-300">Linux RAPL</span>,{' '}
              <span className="font-mono text-slate-300">NVIDIA NVML</span>) non dispongono di certificazione
              metrologica di fabbrica ISO/GUM <span className="font-mono text-slate-300">k=1</span>. Lo stato{' '}
              <span className="font-semibold text-emerald-400">Valida</span> (provenienza{' '}
              <span className="font-semibold text-cyan-300">Misura hardware</span>) certifica quindi la
              stabilità operativa della sessione (
              <span className="font-mono text-slate-300">CV ≤ 10%</span>,{' '}
              <span className="font-mono text-slate-300">Deriva ≤ 15%</span>, contatori continui); l&apos;assenza di
              taratura certificata esterna viene documentata nella documentazione metodologica anziché ripetuta su ogni singola prova.
            </>
          ) : (
            <>
              OS power counters (<span className="font-mono text-slate-300">Windows EMI</span>,{' '}
              <span className="font-mono text-slate-300">Linux RAPL</span>,{' '}
              <span className="font-mono text-slate-300">NVIDIA NVML</span>) do not carry factory ISO/GUM{' '}
              <span className="font-mono text-slate-300">k=1</span> calibration certificates.{' '}
              <span className="font-semibold text-emerald-400">Valid</span> (provenance:{' '}
              <span className="font-semibold text-cyan-300">Hardware measurement</span>) certifies operational session
              stability (<span className="font-mono text-slate-300">CV ≤ 10%</span>,{' '}
              <span className="font-mono text-slate-300">Drift ≤ 15%</span>, continuous counters), while uncalibrated
              sensor margins are documented once in the methodology documentation rather than flagged per run.
            </>
          )}
        </p>
      </div>
    </div>
  );
};
