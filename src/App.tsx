import React, { useState, useEffect } from 'react';
import { Navbar } from './components/Navbar';
import { LiveTestBench } from './components/LiveTestBench';
import { ModelComparator } from './components/ModelComparator';
import { HardwareProfiler } from './components/HardwareProfiler';
import { BatchSuite } from './components/BatchSuite';
import { RunHistory } from './components/RunHistory';
import { ResultsViewer } from './components/ResultsViewer';
import { OllamaSetupGuide } from './components/OllamaSetupGuide';
import { ThesisCampaignStudio } from './components/ThesisCampaignStudio';
import {
  AppTab,
  Language,
  OllamaServerConfig,
  HardwareProfile,
  HostHardwareDetection,
  OllamaModelInfo,
  QuantizationLevel,
  CarbonGridRegion,
  BenchmarkResult,
  TestSchemaSuite,
  CloudProviderInfo
} from './types';
import { HARDWARE_PROFILES } from './data/hardware';
import { DEFAULT_TEST_SUITES, ALL_CLOUD_CATALOG_MODELS } from './data/models';
import { resolveQuantForModel } from './data/quantization';
import { CARBON_GRID_REGIONS } from './data/carbonIntensity';
import { OllamaService } from './services/ollamaService';
import { Zap, X } from 'lucide-react';

const DETECTING_HARDWARE_PLACEHOLDER: HardwareProfile = {
  id: 'detecting-host',
  name: 'Rilevamento hardware dispositivo...',
  category: 'cpu_only',
  architecture: 'Probing host OS / CPU / GPU...',
  idleWatts: 25,
  maxComputeWatts: 120,
  memoryBandwidthGBs: 80,
  vramGB: 16,
  efficiencyCoefficient: 1.2,
  notes: 'Probing local machine hardware automatically via /api/system/hardware.'
};

const EMPTY_LOCAL_MODEL_PLACEHOLDER: OllamaModelInfo = {
  id: 'local:none',
  name: 'Nessun modello Ollama rilevato',
  tag: 'none',
  family: 'Ollama',
  parameterSizeB: 7.0,
  parameterLabel: '—',
  defaultQuantization: 'Q4_K_M',
  memorySizeGB: 0,
  contextLength: 32768,
  description: 'Avvia Ollama con OLLAMA_ORIGINS="*" per elencare i modelli installati sul PC.',
  category: 'general',
  isInstalledOnOllama: false
};

export function App() {
  const [currentTab, setCurrentTab] = useState<AppTab>('bench');
  const [lang, setLang] = useState<Language>(() => {
    const saved = localStorage.getItem('casualwatt_lang');
    return saved === 'it' || saved === 'en' ? saved : 'it';
  });

  const [hostHardware, setHostHardware] = useState<HostHardwareDetection | null>(null);
  const [selectedHardware, setSelectedHardware] = useState<HardwareProfile>(DETECTING_HARDWARE_PLACEHOLDER);

  const [selectedModel, setSelectedModel] = useState<OllamaModelInfo>(() => {
    const savedId = localStorage.getItem('casualwatt_model');
    if (savedId && (savedId.startsWith('cloud:') || savedId.startsWith('ecologits-sim:'))) {
      const cloudMatch = ALL_CLOUD_CATALOG_MODELS.find(m => m.id === savedId);
      if (cloudMatch) return cloudMatch;
    }
    return EMPTY_LOCAL_MODEL_PLACEHOLDER;
  });
  const [cloudProviders, setCloudProviders] = useState<CloudProviderInfo[]>([]);
  const [isCheckingCloudProviders, setIsCheckingCloudProviders] = useState(false);

  const [selectedQuant, setSelectedQuant] = useState<QuantizationLevel>(() => resolveQuantForModel(selectedModel));
  const [selectedRegion, setSelectedRegion] = useState<CarbonGridRegion>(CARBON_GRID_REGIONS[0]);

  const [customProfiles, setCustomProfiles] = useState<HardwareProfile[]>(() => {
    try {
      const saved = localStorage.getItem('casualwatt_custom_hw');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [testSuites, setTestSuites] = useState<TestSchemaSuite[]>(() => {
    try {
      const saved = localStorage.getItem('casualwatt_test_suites');
      const parsed = saved ? JSON.parse(saved) : null;
      if (Array.isArray(parsed) && parsed.length > 0) {
        const normalizedSaved: TestSchemaSuite[] = parsed.map((s: TestSchemaSuite) => ({
          ...s,
          name:
            s.id === 'suite-ghda-core' || s.name.includes('G-H-D-A') || s.name.includes('Standard Metrology Core')
              ? 'Metrology Core (4 Tasks)'
              : s.name
        }));
        const savedMap = new Map(normalizedSaved.map(s => [s.id, s]));
        // Ensure standardized library suites stay up-to-date and new built-in suites are always added
        const merged: TestSchemaSuite[] = [];
        for (const std of DEFAULT_TEST_SUITES) {
          if (std.isStandardized) {
            merged.push(std);
          } else {
            merged.push(savedMap.get(std.id) || std);
          }
        }
        const defaultIds = new Set(DEFAULT_TEST_SUITES.map(d => d.id));
        for (const custom of normalizedSaved) {
          if (!defaultIds.has(custom.id)) {
            merged.push(custom);
          }
        }
        return merged;
      }
      return DEFAULT_TEST_SUITES;
    } catch {
      return DEFAULT_TEST_SUITES;
    }
  });
  const [activeSuiteId, setActiveSuiteId] = useState<string>(DEFAULT_TEST_SUITES[0].id);

  const [history, setHistory] = useState<BenchmarkResult[]>(() => {
    try {
      const saved = localStorage.getItem('casualwatt_history');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [serverConfig, setServerConfig] = useState<OllamaServerConfig>(() => {
    const savedHost = localStorage.getItem('casualwatt_ollama_host') || 'http://localhost:11434';
    const rawSavedBridge = localStorage.getItem('casualwatt_bridge_host');
    const savedBridge =
      !rawSavedBridge ||
      rawSavedBridge === 'http://127.0.0.1:8765' ||
      rawSavedBridge === 'http://localhost:8765'
        ? '/api/bridge'
        : rawSavedBridge;
    return {
      host: savedHost,
      isConnected: false,
      availableModels: [],
      modelDetails: [],
      mode: 'simulation',
      isChecking: true,
      sensorBridgeHost: savedBridge,
      sensorBridgeConnected: false,
      bridgeCapabilities: undefined,
      bridgeQuiescence: null,
      networkInfo: null
    };
  });

  const [showHostModal, setShowHostModal] = useState(false);
  const [tempHost, setTempHost] = useState(serverConfig.host);

  const refreshCloudProviders = async () => {
    setIsCheckingCloudProviders(true);
    try {
      const list = await OllamaService.getCloudProviders();
      setCloudProviders(list);
    } finally {
      setIsCheckingCloudProviders(false);
    }
  };

  useEffect(() => {
    detectAndApplyHardware();
    checkConnections(serverConfig.host, serverConfig.sensorBridgeHost);
    refreshCloudProviders();
  }, []);

  useEffect(() => {
    localStorage.setItem('casualwatt_lang', lang);
  }, [lang]);

  useEffect(() => {
    if (selectedHardware.id !== 'detecting-host') {
      localStorage.setItem('casualwatt_hw', selectedHardware.id);
    }
  }, [selectedHardware]);

  useEffect(() => {
    setSelectedQuant(resolveQuantForModel(selectedModel));
    if (selectedModel.id !== 'local:none') {
      localStorage.setItem('casualwatt_model', selectedModel.id);
    }
  }, [selectedModel]);

  useEffect(() => {
    localStorage.setItem('casualwatt_custom_hw', JSON.stringify(customProfiles));
  }, [customProfiles]);

  useEffect(() => {
    localStorage.setItem('casualwatt_test_suites', JSON.stringify(testSuites));
  }, [testSuites]);

  useEffect(() => {
    localStorage.setItem('casualwatt_history', JSON.stringify(history));
  }, [history]);

  const detectAndApplyHardware = async () => {
    const detected = await OllamaService.detectHostHardware();
    setHostHardware(detected);
    setSelectedHardware(detected.profile);
  };

  const checkConnections = async (host: string, bridgeHost: string) => {
    setServerConfig(prev => ({ ...prev, isChecking: true }));
    const [res, bridge, networkInfo] = await Promise.all([
      OllamaService.checkConnection(host),
      OllamaService.checkSensorBridge(bridgeHost),
      OllamaService.fetchNetworkInfo()
    ]);
    setServerConfig({
      host,
      isConnected: res.ok,
      version: res.version,
      availableModels: res.models,
      modelDetails: res.modelDetails,
      mode: res.ok ? 'live' : 'simulation',
      isChecking: false,
      lastChecked: Date.now(),
      sensorBridgeHost: bridgeHost,
      sensorBridgeConnected: bridge.ok,
      sensorBridgeProvider: bridge.provider,
      bridgeCapabilities: bridge.capabilities,
      bridgeQuiescence: bridge.quiescence ?? null,
      networkInfo
    });

    const installed = OllamaService.mapInstalledModels(res.modelDetails || []);
    setSelectedModel(prev => {
      if (prev.isCloud) return prev;
      const savedId = localStorage.getItem('casualwatt_model');
      const stillPresent = installed.find(m => m.id === prev.id) || installed.find(m => m.id === savedId);
      if (stillPresent) return stillPresent;
      return installed[0] || EMPTY_LOCAL_MODEL_PLACEHOLDER;
    });
  };

  const handleSaveResult = (res: BenchmarkResult) => {
    setHistory(prev => [res, ...prev.slice(0, 99)]);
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
      setSelectedHardware(hostHardware?.profile || HARDWARE_PROFILES[0]);
    }
  };

  const handleUpdateHost = (newHost: string) => {
    localStorage.setItem('casualwatt_ollama_host', newHost);
    checkConnections(newHost, serverConfig.sensorBridgeHost);
  };

  const handleUpdateBridgeHost = (newBridgeHost: string) => {
    localStorage.setItem('casualwatt_bridge_host', newBridgeHost);
    checkConnections(serverConfig.host, newBridgeHost);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col selection:bg-emerald-500 selection:text-slate-950">
      <Navbar
        currentTab={currentTab}
        setCurrentTab={setCurrentTab}
        lang={lang}
        setLang={setLang}
        serverConfig={serverConfig}
        onRefreshConnection={() => {
          detectAndApplyHardware();
          checkConnections(serverConfig.host, serverConfig.sensorBridgeHost);
        }}
        onOpenHostSettings={() => {
          setTempHost(serverConfig.host);
          setShowHostModal(true);
        }}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {currentTab === 'bench' && (
          <LiveTestBench
            lang={lang}
            serverConfig={serverConfig}
            onSaveResult={handleSaveResult}
            onOpenResultsViewer={() => setCurrentTab('results')}
            selectedHardware={selectedHardware}
            hostHardware={hostHardware}
            onRedetectHardware={detectAndApplyHardware}
            onRefreshModels={() => checkConnections(serverConfig.host, serverConfig.sensorBridgeHost)}
            selectedModel={selectedModel}
            setSelectedModel={setSelectedModel}
            selectedQuant={selectedQuant}
            setSelectedQuant={setSelectedQuant}
            selectedRegion={selectedRegion}
            setSelectedRegion={setSelectedRegion}
            cloudProviders={cloudProviders}
            isCheckingCloudProviders={isCheckingCloudProviders}
            onRefreshCloudProviders={refreshCloudProviders}
            onNavigateToComparator={() => setCurrentTab('comparator')}
          />
        )}

        {currentTab === 'campaign' && (
          <ThesisCampaignStudio
            lang={lang}
            serverConfig={serverConfig}
            selectedHardware={selectedHardware}
            selectedQuant={selectedQuant}
            selectedRegion={selectedRegion}
            testSuites={testSuites}
            onRefreshConnection={() => {
              detectAndApplyHardware();
              checkConnections(serverConfig.host, serverConfig.sensorBridgeHost);
            }}
            onSaveResult={handleSaveResult}
          />
        )}

        {currentTab === 'comparator' && (
          <ModelComparator
            lang={lang}
            serverConfig={serverConfig}
            selectedHardware={selectedHardware}
            selectedRegion={selectedRegion}
            testSuites={testSuites}
            onSaveResult={handleSaveResult}
            onOpenResultsViewer={() => setCurrentTab('results')}
          />
        )}

        {currentTab === 'hardware' && (
          <HardwareProfiler
            lang={lang}
            selectedHardware={selectedHardware}
            setSelectedHardware={setSelectedHardware}
            hostHardware={hostHardware}
            onRedetectHardware={detectAndApplyHardware}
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
            testSuites={testSuites}
            setTestSuites={setTestSuites}
            activeSuiteId={activeSuiteId}
            setActiveSuiteId={setActiveSuiteId}
            onSaveResult={handleSaveResult}
            onOpenResultsViewer={() => setCurrentTab('results')}
            cloudProviders={cloudProviders}
            isCheckingCloudProviders={isCheckingCloudProviders}
            onRefreshCloudProviders={refreshCloudProviders}
          />
        )}

        {currentTab === 'history' && (
          <RunHistory
            lang={lang}
            history={history}
            serverConfig={serverConfig}
            onClearHistory={handleClearHistory}
            onOpenResultsViewer={() => setCurrentTab('results')}
          />
        )}

        {currentTab === 'results' && (
          <ResultsViewer
            lang={lang}
            serverConfig={serverConfig}
          />
        )}

        {currentTab === 'guide' && (
          <OllamaSetupGuide
            lang={lang}
            serverConfig={serverConfig}
            onUpdateHost={handleUpdateHost}
            onUpdateBridgeHost={handleUpdateBridgeHost}
            onRefreshConnection={() => checkConnections(serverConfig.host, serverConfig.sensorBridgeHost)}
          />
        )}
      </main>

      <footer className="border-t border-slate-900 bg-slate-950/90 py-6 mt-12 text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="w-5 h-5 rounded-md bg-emerald-500/20 text-emerald-400 flex items-center justify-center">
              <Zap className="w-3 h-3 fill-emerald-400" />
            </div>
            <span className="font-bold text-slate-300">CasualWatt v2</span>
            <span>—</span>
            <span>{lang === 'it' ? 'Core Metrologico + Proxy Cloud + Bridge Locale' : 'Metrology Core + Cloud Proxy + Local Bridge'}</span>
          </div>

          <div className="flex items-center gap-4 text-[11px]">
            <span>SystemOutlier / Massimo Danilo Giuliana</span>
            <span>•</span>
            <button
              onClick={() => setCurrentTab('campaign')}
              className="text-slate-400 hover:text-emerald-400 transition-colors"
            >
              {lang === 'it' ? 'Campagna Tesi' : 'Thesis Campaign'}
            </button>
            <span>•</span>
            <button
              onClick={() => setCurrentTab('results')}
              className="text-slate-400 hover:text-emerald-400 transition-colors"
            >
              Results Viewer
            </button>
            <span>•</span>
            <button
              onClick={() => setCurrentTab('guide')}
              className="text-slate-400 hover:text-emerald-400 transition-colors"
            >
              Ollama &amp; Sensor Bridge
            </button>
          </div>
        </div>
      </footer>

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
                ? 'Inserisci l\'URL del demone Ollama (default: http://localhost:11434). Se non raggiungibile, CasualWatt usa il simulatore fisico.'
                : 'Enter your Ollama daemon URL (default: http://localhost:11434). If unavailable, CasualWatt runs on physics simulation.'}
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
                  {lang === 'it' ? 'Configura CORS & Sensor Bridge' : 'Configure CORS & Sensor Bridge'}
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
