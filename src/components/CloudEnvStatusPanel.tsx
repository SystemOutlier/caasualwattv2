import React, { useState } from 'react';
import { RefreshCw, KeyRound, Copy, Check, X, ShieldCheck, ExternalLink } from 'lucide-react';
import { CloudProviderInfo, Language } from '../types';
import { OllamaService } from '../services/ollamaService';

interface CloudEnvStatusPanelProps {
  lang: Language;
  cloudProviders: CloudProviderInfo[];
  isChecking?: boolean;
  onRefresh?: () => void;
  compact?: boolean;
}

export const CloudEnvStatusPanel: React.FC<CloudEnvStatusPanelProps> = ({
  lang,
  cloudProviders,
  isChecking = false,
  onRefresh,
  compact = false
}) => {
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isOpeningEnv, setIsOpeningEnv] = useState(false);
  const [openEnvNotice, setOpenEnvNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const canOpenLocalEnv = OllamaService.canOpenLocalEnvFlag;
  const apiProviders = cloudProviders.filter(p => p.capability !== 'video_impacts');
  const activeCount = apiProviders.filter(p => p.configured).length;
  const inspectedProvider = apiProviders.find(p => p.id === selectedProviderId) || null;

  const buildEnvTemplate = (envVarSpec: string): string =>
    envVarSpec
      .split('+')
      .map(part => `${part.trim()}=`)
      .join('\n');

  const handleCopyEnvTemplate = (prov: CloudProviderInfo) => {
    const snippet = buildEnvTemplate(prov.envVar);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(snippet).then(() => {
        setCopiedId(prov.id);
        setTimeout(() => setCopiedId(prev => (prev === prov.id ? null : prev)), 2000);
      }).catch(() => {});
    }
  };

  const handleOpenLocalEnv = async () => {
    if (!canOpenLocalEnv || isOpeningEnv) return;
    setIsOpeningEnv(true);
    setOpenEnvNotice(null);
    const res = await OllamaService.openLocalEnvFile();
    setIsOpeningEnv(false);
    if (res.ok) {
      setOpenEnvNotice({
        type: 'ok',
        text: lang === 'it'
          ? res.created
            ? 'File .env creato da .env.example e aperto nel tuo editor. Dopo aver salvato, premi "Aggiorna stato .env".'
            : 'File .env aperto nel tuo editor di sistema. Dopo aver salvato, premi "Aggiorna stato .env".'
          : res.created
            ? 'Created .env from .env.example and opened it in your editor. After saving, click "Refresh .env Status".'
            : 'Opened .env in your system editor. After saving, click "Refresh .env Status".'
      });
    } else {
      setOpenEnvNotice({
        type: 'err',
        text: res.error || (lang === 'it' ? 'Impossibile aprire .env in questo ambiente.' : 'Cannot open .env in this environment.')
      });
    }
  };

  return (
    <div className="bg-[#07090E] border border-slate-800 rounded-xl p-3 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <KeyRound className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-200">
            {lang === 'it' ? 'Stato API Key Server (.env)' : 'Server API Key Status (.env)'}
          </span>
          <span className="font-mono text-[10px] tabular-nums text-slate-400 border border-slate-800 bg-slate-900/70 px-1.5 py-0.5 rounded">
            {activeCount}/{apiProviders.length} {lang === 'it' ? 'attive' : 'active'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleOpenLocalEnv}
            disabled={!canOpenLocalEnv || isOpeningEnv}
            title={
              canOpenLocalEnv
                ? (lang === 'it' ? 'Apri .env nell editor di sistema (solo PC locale)' : 'Open .env in system editor (local PC only)')
                : (lang === 'it' ? 'Disponibile solo quando avvii CasualWatt in locale su localhost' : 'Available only when running locally on localhost')
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
              canOpenLocalEnv
                ? 'bg-slate-900 hover:bg-slate-800 border-cyan-500/40 text-cyan-300'
                : 'bg-slate-900/50 border-slate-800 text-slate-500 cursor-not-allowed'
            }`}
          >
            <ExternalLink className="w-3 h-3" />
            {lang === 'it' ? 'Apri .env' : 'Open .env'}
          </button>

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={isChecking}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-semibold text-slate-200 transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 text-cyan-400 ${isChecking ? 'animate-spin' : ''}`} />
              {lang === 'it' ? 'Aggiorna stato .env' : 'Refresh .env Status'}
            </button>
          )}
        </div>
      </div>

      {openEnvNotice && (
        <div
          className={`text-[10px] px-2.5 py-1.5 rounded-lg border ${
            openEnvNotice.type === 'ok'
              ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-300'
              : 'bg-rose-950/35 border-rose-500/40 text-rose-300'
          }`}
        >
          {openEnvNotice.text}
        </div>
      )}

      {apiProviders.length === 0 ? (
        <div className="text-[11px] font-mono text-slate-500 py-1">
          {lang === 'it'
            ? 'Diagnostica provider server non raggiungibile (/api/cloud/providers).'
            : 'Server provider diagnostic endpoint unavailable (/api/cloud/providers).'}
        </div>
      ) : (
        <div className={`grid gap-1.5 ${compact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-5'}`}>
          {apiProviders.map((prov) => {
            const isSelected = selectedProviderId === prov.id;
            return (
              <button
                key={prov.id}
                type="button"
                onClick={() => setSelectedProviderId(isSelected ? null : prov.id)}
                className={`w-full text-left flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border font-mono text-[10px] transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-cyan-950/35 border-cyan-500/60 text-cyan-100'
                    : prov.configured
                      ? 'bg-emerald-950/25 border-emerald-500/35 text-emerald-200 hover:border-emerald-400/60'
                      : 'bg-slate-900/50 border-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                }`}
                title={`${prov.label} — ${prov.envVar}`}
              >
                <div className="min-w-0">
                  <div className="font-semibold truncate text-[11px] font-sans text-slate-200">
                    {prov.label.replace(' (EcoLogits/Roofline)', '').replace(' (GenAI)', '')}
                  </div>
                  <div className="text-[9px] text-slate-500 truncate">{prov.envVar}</div>
                </div>
                <div className="shrink-0 flex flex-col items-end gap-0.5">
                  <span className={prov.configured ? 'text-emerald-400 font-bold' : 'text-slate-500 font-semibold'}>
                    {prov.configured ? '[ATTIVA]' : '[OFF]'}
                  </span>
                  <span className="text-[8px] text-slate-500">
                    {prov.isEcoLogitsNative === false ? 'Roofline/Eco' : 'EcoLogits'}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {inspectedProvider && (
        <div className="bg-slate-950/90 border border-cyan-500/35 rounded-lg p-2.5 space-y-2 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-cyan-300">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>
                {lang === 'it'
                  ? `Configurazione lato server: ${inspectedProvider.label}`
                  : `Server-Side Setup: ${inspectedProvider.label}`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedProviderId(null)}
              aria-label={lang === 'it' ? 'Chiudi guida' : 'Close guide'}
              className="text-slate-400 hover:text-white p-0.5 rounded"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <p className="text-[10px] text-slate-300 leading-relaxed">
            {lang === 'it'
              ? 'Per sicurezza le API key non si inseriscono dal browser. Imposta la variabile nel file .env nella root del server (o in Settings → Secrets), poi clicca "Aggiorna stato .env":'
              : 'For security, API keys are never entered in the browser. Set the variable in the server .env file (or Settings → Secrets), then click "Refresh .env Status":'}
          </p>

          <div className="flex items-center justify-between gap-2 bg-slate-900 border border-slate-800 rounded-md px-2.5 py-1.5 font-mono text-[10px] text-emerald-300">
            <pre className="overflow-x-auto whitespace-pre-wrap">{buildEnvTemplate(inspectedProvider.envVar)}</pre>
            <div className="shrink-0 flex items-center gap-1.5">
              {canOpenLocalEnv && (
                <button
                  type="button"
                  onClick={handleOpenLocalEnv}
                  disabled={isOpeningEnv}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-cyan-500/40 text-cyan-300 font-sans text-[10px] font-semibold"
                >
                  <ExternalLink className="w-3 h-3" />
                  {lang === 'it' ? 'Apri .env' : 'Open .env'}
                </button>
              )}
              <button
                type="button"
                onClick={() => handleCopyEnvTemplate(inspectedProvider)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-sans text-[10px] font-semibold"
              >
                {copiedId === inspectedProvider.id ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-400" />
                    {lang === 'it' ? 'Copiato' : 'Copied'}
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3 text-cyan-400" />
                    {lang === 'it' ? 'Copia' : 'Copy'}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <p className="text-[10px] text-slate-400 leading-relaxed">
        {lang === 'it'
          ? 'Le chiavi API restano confinate nel file .env lato server e non transitano mai dal browser. In locale su localhost puoi aprire .env con il tasto "Apri .env"; per test senza chiave usa la sezione Simulazione EcoLogits.'
          : 'API keys stay strictly in server-side .env and never touch browser inputs. Locally on localhost you can launch .env via "Open .env"; use EcoLogits Simulation for key-free analytical runs.'}
      </p>
    </div>
  );
};
