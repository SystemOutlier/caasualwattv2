import React, { useEffect, useState } from 'react';
import { CheckCircle2, Play, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import type { Language } from '../types';
import type {
  MudilabBenchmarkTask,
  MudilabEvaluatorAuditResponse,
  MudilabSuiteDetail,
  MudilabVerdict
} from '../types/mudilab';
import { evaluateManualAnswer, fetchEvaluatorAudit } from '../services/mudilabClient';

interface MudilabEvaluatorAuditPanelProps {
  lang: Language;
  suiteDetail: MudilabSuiteDetail | null;
}

export const MudilabEvaluatorAuditPanel: React.FC<MudilabEvaluatorAuditPanelProps> = ({ lang, suiteDetail }) => {
  const isIt = lang === 'it';

  const [audit, setAudit] = useState<MudilabEvaluatorAuditResponse | null>(null);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const [selectedTaskId, setSelectedTaskId] = useState<string>('');
  const [evalMode, setEvalMode] = useState<'direct_no_tool' | 'tool_assisted'>('direct_no_tool');
  const [toolInvoked, setToolInvoked] = useState<boolean>(true);
  const [candidateText, setCandidateText] = useState<string>('');
  const [manualVerdict, setManualVerdict] = useState<MudilabVerdict | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  const runSelfTest = async () => {
    setLoadingAudit(true);
    setAuditError(null);
    try {
      const res = await fetchEvaluatorAudit();
      setAudit(res);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : 'Evaluator audit failed');
    } finally {
      setLoadingAudit(false);
    }
  };

  useEffect(() => {
    void runSelfTest();
  }, []);

  useEffect(() => {
    if (suiteDetail && suiteDetail.tasks.length > 0 && !suiteDetail.tasks.some((t) => t.taskId === selectedTaskId)) {
      const first = suiteDetail.tasks[0];
      setSelectedTaskId(first.taskId);
      if (first.expectedProbability != null) {
        setCandidateText(`The probability is ${first.expectedProbability.toFixed(4)}.`);
      }
    }
  }, [suiteDetail, selectedTaskId]);

  const activeTask: MudilabBenchmarkTask | null =
    suiteDetail?.tasks.find((t) => t.taskId === selectedTaskId) || suiteDetail?.tasks[0] || null;

  const fillPreset = (kind: 'exact_dec' | 'exact_pct' | 'wrong_num' | 'neg_coherence') => {
    if (!activeTask) return;
    if (activeTask.ramo === 'counterfactual' && activeTask.expectedLower != null && activeTask.expectedUpper != null) {
      if (kind === 'exact_dec') {
        setCandidateText(
          `The counterfactual probability bounds are [${activeTask.expectedLower.toFixed(4)}, ${activeTask.expectedUpper.toFixed(4)}].`
        );
      } else if (kind === 'exact_pct') {
        setCandidateText(
          `The counterfactual probability lies between ${(activeTask.expectedLower * 100).toFixed(2)}% and ${(activeTask.expectedUpper * 100).toFixed(2)}%.`
        );
      } else {
        setCandidateText(`The counterfactual probability is between 0.0500 and 0.9200.`);
      }
      return;
    }

    const p = activeTask.expectedProbability ?? 0.25;
    if (kind === 'exact_dec') {
      const prefix =
        activeTask.ramo === 'coherence'
          ? activeTask.expectedDecision === 'compatible'
            ? 'Evidences are strongly compatible with probability '
            : 'Evidences are NOT strongly compatible with probability '
          : 'The exact probability is ';
      setCandidateText(`${prefix}${p.toFixed(4)}.`);
    } else if (kind === 'exact_pct') {
      const prefix =
        activeTask.ramo === 'coherence'
          ? activeTask.expectedDecision === 'compatible'
            ? 'Le evidenze sono compatibili ('
            : 'Le evidenze non sono compatibili ('
          : 'La probabilità stimata è ';
      setCandidateText(`${prefix}${(p * 100).toFixed(2)}%${activeTask.ramo === 'coherence' ? ').' : '.'}`);
    } else if (kind === 'neg_coherence') {
      setCandidateText(`Evidences are NOT strongly compatible with a probability of ${p.toFixed(4)}.`);
    } else {
      const bad = Math.min(0.95, Math.max(0.05, Number((p + 0.18).toFixed(4))));
      setCandidateText(`Estimated probability is approximately ${bad.toFixed(4)} (${(bad * 100).toFixed(1)}%).`);
    }
  };

  const handleManualEvaluate = async () => {
    if (!activeTask || !candidateText.trim()) return;
    setEvaluating(true);
    setManualError(null);
    try {
      const v = await evaluateManualAnswer({
        taskMeta: activeTask,
        candidateText,
        mode: evalMode,
        toolInvoked: evalMode === 'tool_assisted' ? toolInvoked : false
      });
      setManualVerdict(v);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : 'Evaluation failed');
    } finally {
      setEvaluating(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Section 1: 12-Case Golden Self-Test */}
      <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              {isIt
                ? 'Verifica Valutatore CasualWatt · Auto-Test 12 Casi Critici (Zero Falsi Positivi / Negativi)'
                : 'CasualWatt Evaluator Verification · 12-Case Golden Self-Test (Zero False Positives / Negatives)'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {isIt
                ? 'Verifica deterministica su decimali, percentuali (21.17%), coerenza negativa inglese/italiano (regressione 19 righe del 3 nov), bound controfattuali Tian-Pearl, no-fallback Track A e baseline diretta C0.'
                : 'Deterministic verification across decimals, percentages (21.17%), English/Italian negated coherence (Nov 3 19-row regression), Tian-Pearl bounds, Track A no-fallback, and C0 direct baseline.'}
            </p>
          </div>
          <div className="flex items-center gap-3">
            {audit && (
              <span
                className={`text-xs font-mono font-bold ${
                  audit.allPassed ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {audit.passed}/{audit.total} {audit.allPassed ? 'PASSED' : 'FAILED'}
              </span>
            )}
            <button
              type="button"
              disabled={loadingAudit}
              onClick={() => void runSelfTest()}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 hover:border-emerald-500/50 text-xs font-semibold text-slate-100 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
              {isIt ? 'Riesegui Auto-Test' : 'Re-run Self-Test'}
            </button>
          </div>
        </div>

        {auditError && (
          <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs font-mono text-rose-200">
            {auditError}
          </div>
        )}

        {audit && (
          <div className="overflow-x-auto border border-slate-800 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-950 border-b border-slate-800 text-[10px] font-mono uppercase text-slate-400">
                  <th className="px-3 py-2">ID</th>
                  <th className="px-3 py-2">Caso di Test</th>
                  <th className="px-3 py-2">Modalità</th>
                  <th className="px-3 py-2">GT Attesa</th>
                  <th className="px-3 py-2">Estratto</th>
                  <th className="px-3 py-2">Verdetto</th>
                  <th className="px-3 py-2">Esito Test</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {audit.cases.map((c) => {
                  const extractedTxt =
                    c.extractedLower != null && c.extractedUpper != null
                      ? `[${c.extractedLower.toFixed(4)}, ${c.extractedUpper.toFixed(4)}]`
                      : c.extractedProbability != null
                        ? `${c.extractedProbability.toFixed(4)}${c.extractedDecision ? ` (${c.extractedDecision})` : ''}`
                        : c.extractedDecision || '—';
                  return (
                    <tr key={c.id} className="hover:bg-slate-950/50">
                      <td className="px-3 py-2 font-mono font-bold text-slate-200 whitespace-nowrap">{c.id}</td>
                      <td className="px-3 py-2 text-slate-200">{c.title}</td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                        {c.evaluationMode}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                        {c.expectedSummary}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-200 whitespace-nowrap">
                        {extractedTxt}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] whitespace-nowrap">
                        <span className={c.actualCorrect ? 'text-emerald-400' : 'text-amber-300'}>
                          {c.actualCorrect ? 'CORRECT' : c.actualCategory}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] font-bold whitespace-nowrap">
                        {c.passed ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" /> OK
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-rose-400">
                            <XCircle className="w-3.5 h-3.5" /> FAIL
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Section 2: Interactive Manual Evaluator Sandbox */}
      <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3">
        <div>
          <h3 className="text-sm font-bold text-white">
            {isIt
              ? 'Banco di Prova Manuale: Verifica come CasualWatt Valuta una Risposta'
              : 'Manual Evaluator Sandbox: Verify How CasualWatt Scores Any Answer'}
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            {isIt
              ? 'Seleziona un task certificato, scrivi o incolla una risposta candidata (decimale, percentuale, frase di coerenza o intervallo) e controlla estrazione, errore assoluto e verdetto.'
              : 'Select a certified task, paste or type any candidate answer (decimal, percentage, coherence phrasing, or interval) and inspect extraction, absolute error, and verdict.'}
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          <div className="lg:col-span-2">
            <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
              {isIt ? 'Task Certificato di Riferimento' : 'Reference Certified Task'}
            </label>
            <select
              value={selectedTaskId}
              onChange={(e) => setSelectedTaskId(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-100"
            >
              {(suiteDetail?.tasks || []).map((t) => (
                <option key={t.taskId} value={t.taskId}>
                  [{t.taskId} · {t.ramo}] {t.query.slice(0, 95)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
              {isIt ? 'Modalità Valutazione' : 'Evaluation Mode'}
            </label>
            <select
              value={evalMode}
              onChange={(e) => setEvalMode(e.target.value as 'direct_no_tool' | 'tool_assisted')}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-100"
            >
              <option value="direct_no_tool">direct_no_tool (C0 · tol 0.005)</option>
              <option value="tool_assisted">tool_assisted (Track A/B · tol 0.0005)</option>
            </select>
          </div>
        </div>

        {activeTask && (
          <div className="p-3 rounded-lg bg-slate-950/90 border border-slate-800 text-xs font-mono flex flex-wrap items-center justify-between gap-2">
            <span className="text-slate-300">
              GT: <strong className="text-emerald-400">{activeTask.expectedLabel}</strong> ·{' '}
              {activeTask.targetVariable}={activeTask.targetState}
            </span>
            <span className="text-emerald-300 font-semibold">
              {activeTask.expectedProbability != null
                ? `P = ${activeTask.expectedProbability.toFixed(6)}${activeTask.expectedDecision ? ` (${activeTask.expectedDecision})` : ''}`
                : activeTask.expectedLower != null
                  ? `Bounds = [${activeTask.expectedLower.toFixed(4)}, ${activeTask.expectedUpper?.toFixed(4)}]`
                  : activeTask.expectedDecision}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-slate-400 font-mono">{isIt ? 'Esempi rapidi:' : 'Quick presets:'}</span>
          <button
            type="button"
            onClick={() => fillPreset('exact_dec')}
            className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-emerald-500/50 cursor-pointer"
          >
            {isIt ? 'Esatta (decimale)' : 'Exact (decimal)'}
          </button>
          <button
            type="button"
            onClick={() => fillPreset('exact_pct')}
            className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-emerald-500/50 cursor-pointer"
          >
            {isIt ? 'Esatta (percentuale %)' : 'Exact (percentage %)'}
          </button>
          <button
            type="button"
            onClick={() => fillPreset('wrong_num')}
            className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-rose-500/50 cursor-pointer"
          >
            {isIt ? 'Numero errato (+0.18)' : 'Wrong number (+0.18)'}
          </button>
          {activeTask?.ramo === 'coherence' && (
            <button
              type="button"
              onClick={() => fillPreset('neg_coherence')}
              className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-amber-500/50 cursor-pointer"
            >
              NOT strongly compatible
            </button>
          )}
          {evalMode === 'tool_assisted' && (
            <label className="ml-auto flex items-center gap-1.5 text-slate-300 font-mono cursor-pointer">
              <input
                type="checkbox"
                checked={toolInvoked}
                onChange={(e) => setToolInvoked(e.target.checked)}
                className="accent-emerald-500"
              />
              toolInvoked
            </label>
          )}
        </div>

        <textarea
          rows={2}
          value={candidateText}
          onChange={(e) => setCandidateText(e.target.value)}
          placeholder={isIt ? 'Incolla qui una risposta da valutare...' : 'Paste candidate response to evaluate...'}
          className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-emerald-500"
        />

        <div className="flex justify-end">
          <button
            type="button"
            disabled={evaluating || !activeTask || !candidateText.trim()}
            onClick={() => void handleManualEvaluate()}
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            {evaluating
              ? isIt
                ? 'Valutazione...'
                : 'Evaluating...'
              : isIt
                ? 'Valuta con CasualWatt'
                : 'Evaluate with CasualWatt'}
          </button>
        </div>

        {manualError && (
          <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs font-mono text-rose-200">
            {manualError}
          </div>
        )}

        {manualVerdict && (
          <div className="p-3.5 rounded-lg bg-slate-950 border border-slate-700 space-y-2 text-xs font-mono">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={`font-bold ${manualVerdict.overallCorrect ? 'text-emerald-400' : 'text-rose-400'}`}>
                VERDICT: {manualVerdict.overallCorrect ? 'CORRECT' : manualVerdict.failureCategory.toUpperCase()}
              </span>
              <span className="text-slate-400">
                mode={manualVerdict.evaluationMode} · tol={manualVerdict.toleranceUsed}
                {manualVerdict.oracleVersion ? ` · ${manualVerdict.oracleVersion}` : ''}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] tabular-nums">
              <div>
                <span className="text-slate-500">Expected:</span>{' '}
                <span className="text-slate-200">{manualVerdict.expectedSummary || '—'}</span>
              </div>
              <div>
                <span className="text-slate-500">Extracted:</span>{' '}
                <span className="text-slate-200">
                  {manualVerdict.extractedLower != null && manualVerdict.extractedUpper != null
                    ? `[${manualVerdict.extractedLower.toFixed(4)}, ${manualVerdict.extractedUpper.toFixed(4)}]`
                    : manualVerdict.extractedProbability != null
                      ? manualVerdict.extractedProbability.toFixed(6)
                      : 'none'}
                  {manualVerdict.extractedDecision ? ` (${manualVerdict.extractedDecision})` : ''}
                </span>
              </div>
              <div>
                <span className="text-slate-500">Abs Error:</span>{' '}
                <span className="text-slate-200">
                  {manualVerdict.absError != null ? manualVerdict.absError.toExponential(2) : '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-500">Checks:</span>{' '}
                <span className="text-slate-200">
                  lbl={manualVerdict.labelOk === null ? 'N/A' : manualVerdict.labelOk ? '1' : '0'} · map=
                  {manualVerdict.mappingOk === null ? 'N/A' : manualVerdict.mappingOk ? '1' : '0'} · tool=
                  {manualVerdict.toolOk === null ? 'N/A' : manualVerdict.toolOk ? '1' : '0'} · num=
                  {manualVerdict.numberOk ? '1' : '0'}
                  {manualVerdict.decisionOk !== null ? ` · dec=${manualVerdict.decisionOk ? '1' : '0'}` : ''}
                </span>
              </div>
            </div>
            {manualVerdict.notes.length > 0 && (
              <div className="text-[11px] text-amber-300">Notes: {manualVerdict.notes.join(' · ')}</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
