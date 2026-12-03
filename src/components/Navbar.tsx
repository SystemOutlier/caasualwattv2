import React from 'react';
import { Zap, Activity, Globe, Cpu, Sliders, Play, Layers, History, HelpCircle, RefreshCw, CheckCircle2, AlertTriangle } from 'lucide-react';
import { Language, OllamaServerConfig } from '../types';
import { TRANSLATIONS } from '../data/translations';

interface NavbarProps {
  currentTab: 'bench' | 'comparator' | 'hardware' | 'batch' | 'history' | 'guide';
  setCurrentTab: (tab: 'bench' | 'comparator' | 'hardware' | 'batch' | 'history' | 'guide') => void;
  lang: Language;
  setLang: (lang: Language) => void;
  serverConfig: OllamaServerConfig;
  onRefreshConnection: () => void;
  onOpenHostSettings: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentTab,
  setCurrentTab,
  lang,
  setLang,
  serverConfig,
  onRefreshConnection,
  onOpenHostSettings
}) => {
  const t = TRANSLATIONS[lang];

  return (
    <header className="border-b border-slate-800 bg-slate-950/80 backdrop-blur-md sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 gap-4">
          
          {/* Logo & Identity */}
          <div className="flex items-center gap-3 cursor-pointer select-none" onClick={() => setCurrentTab('bench')}>
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-emerald-600 via-teal-500 to-emerald-400 flex items-center justify-center shadow-lg shadow-emerald-500/20 ring-1 ring-emerald-400/40">
              <Zap className="w-5 h-5 text-slate-950 fill-slate-950" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-extrabold text-xl tracking-tight bg-gradient-to-r from-white via-slate-100 to-slate-300 bg-clip-text text-transparent">
                  Casual<span className="text-emerald-400">Watt</span>
                </span>
                <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-950/80 text-emerald-300 border border-emerald-500/30">
                  v1.0
                </span>
              </div>
              <p className="text-[11px] text-slate-400 font-medium hidden sm:block">
                {lang === 'it' ? 'Framework Consumo Energia Ollama' : 'Ollama Energy & Power Profiler'}
              </p>
            </div>
          </div>

          {/* Navigation Tabs */}
          <nav className="hidden md:flex items-center gap-1 bg-slate-900/90 p-1 rounded-xl border border-slate-800/80 text-xs font-semibold">
            <button
              onClick={() => setCurrentTab('bench')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg transition-all ${
                currentTab === 'bench'
                  ? 'bg-emerald-500 text-slate-950 shadow-sm font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <Play className="w-3.5 h-3.5" />
              {t.nav.testBench}
            </button>
            <button
              onClick={() => setCurrentTab('comparator')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg transition-all ${
                currentTab === 'comparator'
                  ? 'bg-emerald-500 text-slate-950 shadow-sm font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
              {t.nav.comparator}
            </button>
            <button
              onClick={() => setCurrentTab('hardware')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg transition-all ${
                currentTab === 'hardware'
                  ? 'bg-emerald-500 text-slate-950 shadow-sm font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              {t.nav.hardware}
            </button>
            <button
              onClick={() => setCurrentTab('batch')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg transition-all ${
                currentTab === 'batch'
                  ? 'bg-emerald-500 text-slate-950 shadow-sm font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              {t.nav.batch}
            </button>
            <button
              onClick={() => setCurrentTab('history')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg transition-all ${
                currentTab === 'history'
                  ? 'bg-emerald-500 text-slate-950 shadow-sm font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              {t.nav.history}
            </button>
            <button
              onClick={() => setCurrentTab('guide')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg transition-all ${
                currentTab === 'guide'
                  ? 'bg-emerald-500 text-slate-950 shadow-sm font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <HelpCircle className="w-3.5 h-3.5" />
              {t.nav.guide}
            </button>
          </nav>

          {/* Right Controls: Ollama Status & Lang */}
          <div className="flex items-center gap-2 sm:gap-3">
            
            {/* Ollama Status pill */}
            <div
              onClick={onOpenHostSettings}
              className={`cursor-pointer group flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-all ${
                serverConfig.isConnected
                  ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300 hover:bg-emerald-900/60'
                  : 'bg-amber-950/50 border-amber-500/30 text-amber-300 hover:bg-amber-900/50'
              }`}
              title={serverConfig.isConnected ? 'Connected to local Ollama' : 'Click to configure Ollama connection'}
            >
              {serverConfig.isChecking ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-slate-400" />
              ) : serverConfig.isConnected ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
              )}
              <span className="hidden sm:inline">
                {serverConfig.isConnected ? (
                  <>Ollama Live {serverConfig.version && `(${serverConfig.version})`}</>
                ) : (
                  <>Simulator Mode</>
                )}
              </span>
            </div>

            {/* Language Switcher */}
            <div className="flex items-center bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-xs font-semibold">
              <button
                onClick={() => setLang('en')}
                className={`px-2 py-1 rounded transition-all ${
                  lang === 'en' ? 'bg-slate-800 text-white font-bold' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                EN
              </button>
              <button
                onClick={() => setLang('it')}
                className={`px-2 py-1 rounded transition-all ${
                  lang === 'it' ? 'bg-slate-800 text-white font-bold' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                IT
              </button>
            </div>
          </div>
        </div>

        {/* Mobile Navigation bar */}
        <div className="flex md:hidden items-center justify-between py-2 border-t border-slate-900 overflow-x-auto gap-1 text-xs font-medium">
          <button
            onClick={() => setCurrentTab('bench')}
            className={`px-2.5 py-1 rounded-md shrink-0 ${currentTab === 'bench' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-300'}`}
          >
            {t.nav.testBench}
          </button>
          <button
            onClick={() => setCurrentTab('comparator')}
            className={`px-2.5 py-1 rounded-md shrink-0 ${currentTab === 'comparator' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-300'}`}
          >
            {t.nav.comparator}
          </button>
          <button
            onClick={() => setCurrentTab('hardware')}
            className={`px-2.5 py-1 rounded-md shrink-0 ${currentTab === 'hardware' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-300'}`}
          >
            {t.nav.hardware}
          </button>
          <button
            onClick={() => setCurrentTab('batch')}
            className={`px-2.5 py-1 rounded-md shrink-0 ${currentTab === 'batch' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-300'}`}
          >
            {t.nav.batch}
          </button>
          <button
            onClick={() => setCurrentTab('history')}
            className={`px-2.5 py-1 rounded-md shrink-0 ${currentTab === 'history' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-300'}`}
          >
            {t.nav.history}
          </button>
          <button
            onClick={() => setCurrentTab('guide')}
            className={`px-2.5 py-1 rounded-md shrink-0 ${currentTab === 'guide' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-300'}`}
          >
            {t.nav.guide}
          </button>
        </div>
      </div>
    </header>
  );
};
