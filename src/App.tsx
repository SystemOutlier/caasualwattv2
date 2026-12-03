import React, { useState, useEffect } from 'react';
import { Navbar } from './components/Navbar';
import { LiveTestBench } from './components/LiveTestBench';
import { ModelComparator } from './components/ModelComparator';
import { HardwareProfiler } from './components/HardwareProfiler';
import { BatchSuite } from './components/BatchSuite';
import { RunHistory } from './components/RunHistory';
import { OllamaSetupGuide } from './components/OllamaSetupGuide';
import { Language, OllamaServerConfig, HardwareProfile, OllamaModelInfo, QuantizationLevel, CarbonGridRegion, BenchmarkResult } from './types';
import { HARDWARE_PROFILES } from './data/hardware';
import { OLLAMA_MODELS } from './data/models';
import { QUANTIZATION_LEVELS } from './data/quantization';
import { CARBON_GRID_REGIONS } from './data/carbonIntensity';
import { OllamaService } from './services/ollamaService';
import { TRANSLATIONS } from './data/translations';
import { Zap, Heart, Shield, RefreshCw, X } from 'lucide-react';

export function App() {
  const [currentTab, setCurrentTab] = useState<'bench' | 'comparator' | 'hardware' | 'batch' | 'history' | 'guide'>('bench');
  const [lang, setLang] = useState<Language>(() => {
    const saved = localStorage.getItem('casualwatt_lang');
    return (saved === 'it' || saved === 'en') ? saved : 'en';
  });

  // Global selections
  const [selectedHardware, setSelectedHardware] = useState<HardwareProfile>(() => {
    const savedId = localStorage.getItem('casualwatt_hw');
    return HARDWARE_PROFILES.find(h => h.id === savedId) || HARDWARE_PROFILES[0];
  });

  const [selectedModel, setSelectedModel] = useState<OllamaModelInfo>(() => {
    const savedId = localStorage.getItem('casualwatt_model');
    return OLLAMA_MODELS.find(m => m.id === savedId) || OLLAMA_MODELS[4]; // DeepSeek-R1 8B default
  });

  const [selectedQuant, setSelectedQuant] = useState<QuantizationLevel>(QUANTIZATION_LEVELS[1]); // Q4_K_M
  const [selectedRegion, setSelectedRegion] = useState<CarbonGridRegion>(CARBON_GRID_REGIONS[0]); // Italy default

  // Custom hardware profiles
  const [customProfiles, setCustomProfiles] = useState<HardwareProfile[]>(() => {
    try {
      const saved = localStorage.getItem('casualwatt_custom_hw');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Benchmark history
  const [history, setHistory] = useState<BenchmarkResult[]>(() => {
    try {
      const saved = localStorage.getItem('casualwatt_history');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Ollama Server Config
  const [serverConfig, setServerConfig] = useState<OllamaServerConfig>(() => {
    const savedHost = localStorage.getItem('casualwatt_ollama_host') || 'http://localhost:11434';
    return {
      host: savedHost,
      isConnected: false,
      availableModels: [],
      mode: 'simulation',
      isChecking: true
    };
  });

  // Quick host settings modal
  const [showHostModal, setShowHostModal] = useState(false);
  const [tempHost, setTempHost] = useState(serverConfig.host);

  // Check connection on mount
  useEffect(() => {
    checkOllamaConnection(serverConfig.host);
  }, []);

  // Save changes
  useEffect(() => {
    localStorage.setItem('casualwatt_lang', lang);
  }, [lang]);

  useEffect(() => {
    localStorage.setItem('casualwatt_hw', selectedHardware.id);
  }, [selectedHardware]);

  useEffect(() => {
    localStorage.setItem('casualwatt_model', selectedModel.id);
  }, [selectedModel]);

  useEffect(() => {
    localStorage.setItem('casualwatt_custom_hw', JSON.stringify(customProfiles));
  }, [customProfiles]);

  useEffect(() => {
    localStorage.setItem('casualwatt_history', JSON.stringify(history));
  }, [history]);

  const checkOllamaConnection = async (host: string) => {
    setServerConfig(prev => ({ ...prev, isChecking: true }));
    const res = await OllamaService.checkConnection(host);
    setServerConfig({
      host,
      isConnected: res.ok,
      version: res.version,
      availableModels: res.models,
      mode: res.ok ? 'live' : 'simulation',
      isChecking: false,
      lastChecked: Date.now()
    });
  };

  const handleSaveResult = (res: BenchmarkResult) => {
    setHistory(prev => [res, ...prev.slice(0, 99)]); // keep latest 100
  };

  const handleClearHistory = () => {
    setHistory([]);
    localStorage.removeItem('casualwatt_history');
  };

  const handleAddCustomProfile = (profile: HardwareProfile) => {
    setCustomProfiles(prev => [profile, ...prev]);
  };

  const handleDeleteCustomProfile = (id: string) => {
    setCustomProfiles(prev => prev.filter(p => p.id !== id));
    if (selectedHardware.id === id) {
      setSelectedHardware(HARDWARE_PROFILES[0]);
    }
  };

  const handleUpdateHost = (newHost: string) => {
    localStorage.setItem('casualwatt_ollama_host', newHost);
    checkOllamaConnection(newHost);
  };

  const t = TRANSLATIONS[lang];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col selection:bg-emerald-500 selection:text-slate-950">
      
      {/* Navigation */}
      <Navbar
        currentTab={currentTab}
        setCurrentTab={setCurrentTab}
        lang={lang}
        setLang={setLang}
        serverConfig={serverConfig}
        onRefreshConnection={() => checkOllamaConnection(serverConfig.host)}
        onOpenHostSettings={() => {
          setTempHost(serverConfig.host);
          setShowHostModal(true);
        }}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6">
        
        {currentTab === 'bench' && (
          <LiveTestBench
            lang={lang}
            serverConfig={serverConfig}
            onSaveResult={handleSaveResult}
            selectedHardware={selectedHardware}
            setSelectedHardware={setSelectedHardware}
            selectedModel={selectedModel}
            setSelectedModel={setSelectedModel}
            selectedQuant={selectedQuant}
            setSelectedQuant={setSelectedQuant}
            selectedRegion={selectedRegion}
            setSelectedRegion={setSelectedRegion}
          />
        )}

        {currentTab === 'comparator' && (
          <ModelComparator
            lang={lang}
            selectedHardware={selectedHardware}
            selectedRegion={selectedRegion}
          />
        )}

        {currentTab === 'hardware' && (
          <HardwareProfiler
            lang={lang}
            selectedHardware={selectedHardware}
            setSelectedHardware={setSelectedHardware}
            customProfiles={customProfiles}
            onAddCustomProfile={handleAddCustomProfile}
            onDeleteCustomProfile={handleDeleteCustomProfile}
          />
        )}

        {currentTab === 'batch' && (
          <BatchSuite
            lang={lang}
            serverConfig={serverConfig}
            selectedModel={selectedModel}
            selectedHardware={selectedHardware}
            selectedQuant={selectedQuant}
            selectedRegion={selectedRegion}
            onSaveResult={handleSaveResult}
          />
        )}

        {currentTab === 'history' && (
          <RunHistory
            lang={lang}
            history={history}
            onClearHistory={handleClearHistory}
          />
        )}

        {currentTab === 'guide' && (
          <OllamaSetupGuide
            lang={lang}
            serverConfig={serverConfig}
            onUpdateHost={handleUpdateHost}
            onRefreshConnection={() => checkOllamaConnection(serverConfig.host)}
          />
        )}

      </main>

      {/* Footer */}
      <footer className="border-t border-slate-900 bg-slate-950/90 py-6 mt-12 text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="w-5 h-5 rounded-md bg-emerald-500/20 text-emerald-400 flex items-center justify-center">
              <Zap className="w-3 h-3 fill-emerald-400" />
            </div>
            <span className="font-bold text-slate-300">CasualWatt</span>
            <span>—</span>
            <span>{lang === 'it' ? 'Framework Consumo Energia Ollama' : 'Ollama Energy & Power Profiler'}</span>
          </div>

          <div className="flex items-center gap-4 text-[11px]">
            <span>SystemOutlier / Massimo Danilo Giuliana</span>
            <span>•</span>
            <button
              onClick={() => setCurrentTab('guide')}
              className="text-slate-400 hover:text-emerald-400 transition-colors"
            >
              Ollama Connection Guide
            </button>
            <span>•</span>
            <span>License: Academic &amp; Research</span>
          </div>
        </div>
      </footer>

      {/* Quick Host Modal */}
      {showHostModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl relative">
            <button
              onClick={() => setShowHostModal(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <h3 className="text-base font-bold text-white mb-2 flex items-center gap-2">
              <Zap className="w-4 h-4 text-emerald-400" />
              {lang === 'it' ? 'Impostazioni Connessione Ollama' : 'Ollama Connection Settings'}
            </h3>
            <p className="text-xs text-slate-400 mb-4">
              {lang === 'it'
                ? 'Inserisci l\'URL del demone Ollama (default: http://localhost:11434). Se non è raggiungibile, CasualWatt userà il simulatore fisico.'
                : 'Enter your Ollama daemon URL (default: http://localhost:11434). If unavailable, CasualWatt runs on high-precision physics simulation.'}
            </p>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Ollama Daemon Host
                </label>
                <input
                  type="text"
                  value={tempHost}
                  onChange={(e) => setTempHost(e.target.value)}
                  placeholder="http://localhost:11434"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex justify-between items-center pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setCurrentTab('guide');
                    setShowHostModal(false);
                  }}
                  className="text-xs text-emerald-400 hover:underline"
                >
                  {lang === 'it' ? 'Come abilitare CORS?' : 'How to enable CORS?'}
                </button>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowHostModal(false)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      handleUpdateHost(tempHost);
                      setShowHostModal(false);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 text-xs font-bold hover:bg-emerald-400"
                  >
                    Connect
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
export default App;
