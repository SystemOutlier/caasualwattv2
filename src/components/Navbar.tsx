import React from 'react';
import {
  Zap,
  Cpu,
  Sliders,
  Play,
  Layers,
  History,
  HelpCircle,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  FileBarChart2,
  Activity,
  FlaskConical,
  GitBranch,
  FileCode2
} from 'lucide-react';
import { AppTab, Language, OllamaServerConfig } from '../types';
import { TRANSLATIONS } from '../data/translations';

interface NavbarProps {
  currentTab: AppTab;
  setCurrentTab: (tab: AppTab) => void;
  lang: Language;
  setLang: (lang: Language) => void;
  serverConfig: OllamaServerConfig;
  isStartingBridge?: boolean;
  isStartingOllama?: boolean;
  onAutoConnectBridge?: () => Promise<{ ok: boolean; error?: string }>;
  onAutoConnectOllama?: () => Promise<{ ok: boolean; error?: string; suggestion?: string }>;
  onRefreshConnection: () => void;
  onOpenHostSettings: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentTab,
  setCurrentTab,
  lang,
  setLang,
  serverConfig,
  isStartingBridge = false,
  isStartingOllama = false,
  onAutoConnectBridge,
  onAutoConnectOllama,
  onOpenHostSettings
}) => {
  const t = TRANSLATIONS[lang];

  const tabs: { id: AppTab; label: string; title: string; icon: React.ReactNode }[] = [
    {
      id: 'bench',
      label: t.nav.testBench,
      title: lang === 'it' ? 'Esegui singoli prompt in locale (Ollama + Bridge) o Cloud con telemetria fase per fase' : 'Run single prompts locally (Ollama + Bridge) or on Cloud with per-phase telemetry',
      icon: <Play className="w-3.5 h-3.5" />
    },
    {
      id: 'mudilab',
      label: t.nav.mudilab,
      title: lang === 'it' ? 'Banco sperimentale black-box NCAS: Track A (LLM Tools) vs Track B (Python), batterie certificate, registro bug e relazione tesi' : 'NCAS black-box SUT workbench: Track A (LLM Tools) vs Track B (Python), certified suites, bug register, and thesis report',
      icon: <GitBranch className="w-3.5 h-3.5" />
    },
    {
      id: 'campaign',
      label: t.nav.campaign,
      title: lang === 'it' ? 'Orchestra campagne multi-ambiente (Win11 EMI, Linux RAPL, Colab T4) e genera relazioni HTML, Markdown, LaTeX e CSV' : 'Orchestrate multi-environment campaigns (Win11 EMI, Linux RAPL, Colab T4) and generate HTML, Markdown, LaTeX, and CSV reports',
      icon: <FlaskConical className="w-3.5 h-3.5" />
    },
    {
      id: 'comparator',
      label: t.nav.comparator,
      title: lang === 'it' ? 'Confronto accoppiato multi-modello su suite condivisa e frontiera di Pareto Energia vs Accuratezza' : 'Paired multi-model comparison on a shared suite with Energy vs Accuracy Pareto frontier',
      icon: <Sliders className="w-3.5 h-3.5" />
    },
    {
      id: 'hardware',
      label: t.nav.hardware,
      title: lang === 'it' ? 'Ispeziona hardware rilevato sull’host o seleziona/crea profili TDP e banda memoria' : 'Inspect auto-detected host hardware or select/create TDP and memory bandwidth profiles',
      icon: <Cpu className="w-3.5 h-3.5" />
    },
    {
      id: 'batch',
      label: t.nav.batch,
      title: lang === 'it' ? 'Valutazione automatica multi-task con calcolo ECPC, conformità strutturale e correttezza fattuale' : 'Automated multi-task suite evaluation with ECPC, structural compliance, and factual correctness',
      icon: <Layers className="w-3.5 h-3.5" />
    },
    {
      id: 'history',
      label: t.nav.history,
      title: lang === 'it' ? 'Cronologia run locali ed esportazione CSV canonico, JSON e RawJournal JSONL' : 'Local benchmark history with canonical CSV, JSON, and RawJournal JSONL export',
      icon: <History className="w-3.5 h-3.5" />
    },
    {
      id: 'results',
      label: t.nav.results,
      title: lang === 'it' ? 'Carica report salvati su disco, ingrandisci i grafici di Pareto ed esporta report HTML/CSV/JSON' : 'Load saved reports from disk, zoom Pareto charts, and export HTML/CSV/JSON reports',
      icon: <FileBarChart2 className="w-3.5 h-3.5" />
    },
    {
      id: 'latex_editor',
      label: t.nav.latexEditor,
      title: lang === 'it' ? 'Apri la tesi da Google Drive, esegui verifica errori/sezioni superate, modifica in Visual Editor o LaTeX e ricompila' : 'Open your thesis from Google Drive, run AI verification, edit in Visual/Code LaTeX mode, and recompile',
      icon: <FileCode2 className="w-3.5 h-3.5" />
    },
    {
      id: 'guide',
      label: t.nav.guide,
      title: lang === 'it' ? 'Guida setup Ollama, Sensor Bridge fisico (RAPL/EMI/NVML) e variabili API Cloud' : 'Setup guide for Ollama, physical Sensor Bridge (RAPL/EMI/NVML), and Cloud API keys',
      icon: <HelpCircle className="w-3.5 h-3.5" />
    }
  ];

  return (
    <header className="border-b border-slate-800 bg-slate-950/85 backdrop-blur-md sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Top Row: Logo & Right Controls */}
        <div className="flex items-center justify-between h-16 gap-3">
          {/* Logo & Identity */}
          <div className="flex items-center gap-3 cursor-pointer select-none shrink-0" onClick={() => setCurrentTab('bench')}>
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-emerald-600 via-teal-500 to-emerald-400 flex items-center justify-center shadow-lg shadow-emerald-500/20 ring-1 ring-emerald-400/40">
              <Zap className="w-5 h-5 text-slate-950 fill-slate-950" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-extrabold text-lg sm:text-xl tracking-tight bg-gradient-to-r from-white via-slate-100 to-slate-300 bg-clip-text text-transparent">
                  Casual<span className="text-emerald-400">Watt</span>
                </span>
              </div>
              <p className="text-[11px] text-slate-400 font-medium hidden xl:block">
                {lang === 'it' ? 'Metrology Core & Cloud Energy Profiler' : 'Metrology Core & Cloud Energy Profiler'}
              </p>
            </div>
          </div>

          {/* Right Controls: Bridge, Ollama Status & Lang */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isStartingBridge}
              onClick={() => {
                if (!serverConfig.sensorBridgeConnected && onAutoConnectBridge) {
                  void onAutoConnectBridge().then((res) => {
                    if (!res.ok) setCurrentTab('guide');
                  });
                } else {
                  setCurrentTab('guide');
                }
              }}
              className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-all cursor-pointer disabled:opacity-60 ${
                serverConfig.sensorBridgeConnected
                  ? 'bg-teal-950/60 border-teal-500/40 text-teal-300 hover:bg-teal-900/60'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-teal-500/50 hover:text-teal-300'
              }`}
              title={
                serverConfig.sensorBridgeConnected
                  ? `Bridge active: ${serverConfig.sensorBridgeProvider}`
                  : lang === 'it'
                    ? 'Clicca per avviare e connettere automaticamente il Sensor Bridge'
                    : 'Click to auto-start and connect Sensor Bridge'
              }
            >
              {isStartingBridge ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-teal-400" />
              ) : (
                <Activity className={`w-3.5 h-3.5 ${serverConfig.sensorBridgeConnected ? 'text-teal-400' : 'text-slate-500'}`} />
              )}
              <span>
                {isStartingBridge
                  ? lang === 'it'
                    ? 'Avvio Bridge...'
                    : 'Starting...'
                  : serverConfig.sensorBridgeConnected
                    ? 'Bridge Live'
                    : lang === 'it'
                      ? 'Connetti Bridge'
                      : 'Connect Bridge'}
              </span>
            </button>

            <button
              type="button"
              disabled={isStartingOllama}
              onClick={() => {
                if (!serverConfig.isConnected && onAutoConnectOllama) {
                  void onAutoConnectOllama().then((res) => {
                    if (!res.ok) onOpenHostSettings();
                  });
                } else {
                  onOpenHostSettings();
                }
              }}
              className={`cursor-pointer flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-all disabled:opacity-60 ${
                serverConfig.isConnected
                  ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300 hover:bg-emerald-900/60'
                  : 'bg-amber-950/50 border-amber-500/30 text-amber-300 hover:bg-amber-900/50'
              }`}
              title={
                serverConfig.isConnected
                  ? 'Connected to local Ollama'
                  : serverConfig.ollamaDiagnostic?.suggestion || 'Click to auto-start Ollama or configure connection'
              }
            >
              {serverConfig.isChecking || isStartingOllama ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-slate-400" />
              ) : serverConfig.isConnected ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
              )}
              <span className="hidden sm:inline">
                {isStartingOllama
                  ? lang === 'it'
                    ? 'Avvio Ollama...'
                    : 'Starting Ollama...'
                  : serverConfig.isConnected
                    ? <>Ollama {serverConfig.version ? `(${serverConfig.version})` : 'Live'}</>
                    : lang === 'it'
                      ? 'Connetti Ollama'
                      : 'Connect Ollama'}
              </span>
            </button>

            {/* Language Switcher */}
            <div className="flex items-center bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-xs font-semibold">
              <button
                onClick={() => setLang('en')}
                title="Switch interface language to English"
                className={`px-2 py-1 rounded transition-all ${
                  lang === 'en' ? 'bg-slate-800 text-white font-bold' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                EN
              </button>
              <button
                onClick={() => setLang('it')}
                title="Imposta la lingua dell'interfaccia in Italiano"
                className={`px-2 py-1 rounded transition-all ${
                  lang === 'it' ? 'bg-slate-800 text-white font-bold' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                IT
              </button>
            </div>
          </div>
        </div>

        {/* Second Row: Navigation Tabs */}
        <div className="flex items-center py-2.5 border-t border-slate-900 overflow-x-auto gap-1.5 text-xs font-semibold">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setCurrentTab(tab.id)}
              title={tab.title}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all whitespace-nowrap shrink-0 ${
                currentTab === tab.id
                  ? 'bg-emerald-500 text-slate-950 shadow-sm font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
};
