export const TRANSLATIONS = {
  en: {
    title: 'CasualWatt',
    subtitle: 'Local & Cloud LLM Energy Consumption Framework',
    tagline: 'Quantify Joules, Watts, Carbon Footprint & ECPC across Local Ollama & Cloud LLMs',
    nav: {
      testBench: 'Live Test Bench',
      mudilab: 'NCAS SUT',
      campaign: 'Campaigns & Reports',
      comparator: 'Pareto & Compare',
      hardware: 'Hardware Rigs',
      batch: 'Schemas & Suite',
      history: 'RawJournal',
      results: 'Results Viewer',
      latexEditor: 'Editor LaTeX',
      guide: 'Bridge & Setup'
    },
    status: {
      connected: 'Ollama Connected',
      disconnected: 'Simulator Mode',
      checking: 'Checking Ollama...'
    },
    bench: {
      modelLabel: 'Target Model',
      hardwareLabel: 'Hardware Platform',
      quantLabel: 'Quantization Level',
      regionLabel: 'Carbon Grid & Cost',
      customPrompt: 'Enter prompt or test query...',
      samplePrompts: 'Sample Prompts',
      runBenchmark: 'Run Session',
      running: 'Acquiring Telemetry...',
      stop: 'Stop',
      realtimePower: 'Realtime Power Draw',
      tokensSec: 'Token Velocity',
      totalEnergy: 'Gross / Domain Energy',
      carbonCost: 'Carbon & Cost',
      equivalencies: 'Real-World Equivalencies'
    },
    comparator: {
      heading: 'Pareto Frontier & Multi-Model Runner',
      description: 'Compare 2–4 Local Ollama and Cloud models side-by-side over shared Test Schemas with empirical Wilson 95% CI, ECPC, and Pareto frontier detection.',
      addModel: 'Add Candidate',
      projectedTokens: 'Projected Token Volume'
    },
    hardware: {
      heading: 'Hardware Power Profiler',
      description: 'Inspect architecture, idle draw, peak inference wattage, and memory bandwidth. Connect Python Sensor Bridge for physical EMI/RAPL/NVML readings.',
      customRig: 'Create Custom Rig'
    },
    export: {
      exportCsv: 'Export Canonical CSV',
      exportJson: 'Export Canonical JSON',
      exportJsonl: 'Export RawJournal (.jsonl)',
      clearHistory: 'Clear History'
    }
  },
  it: {
    title: 'CasualWatt',
    subtitle: 'Framework Consumo Energia LLM Locali & Cloud',
    tagline: 'Misura Joule, Watt, Impronta di Carbonio ed ECPC per LLM Locali Ollama e Modelli Cloud',
    nav: {
      testBench: 'Banco di Prova',
      mudilab: 'NCAS SUT',
      campaign: 'Campagne e Report',
      comparator: 'Pareto & Confronto',
      hardware: 'Profili Hardware',
      batch: 'Schemi & Suite',
      history: 'RawJournal',
      results: 'Report Risultati',
      latexEditor: 'Editor LaTeX',
      guide: 'Bridge & Setup'
    },
    status: {
      connected: 'Ollama Connesso',
      disconnected: 'Modalità Simulatore',
      checking: 'Verifica Ollama...'
    },
    bench: {
      modelLabel: 'Modello Target',
      hardwareLabel: 'Piattaforma Hardware',
      quantLabel: 'Livello Quantizzazione',
      regionLabel: 'Rete Elettrica & Costo',
      customPrompt: 'Inserisci il prompt o la domanda...',
      samplePrompts: 'Prompt di Esempio',
      runBenchmark: 'Avvia Sessione',
      running: 'Acquisizione in corso...',
      stop: 'Arresta',
      realtimePower: 'Potenza Istantanea',
      tokensSec: 'Velocità Token',
      totalEnergy: 'Energia (E_gross)',
      carbonCost: 'Carbonio & Costi',
      equivalencies: 'Equivalenze nel Mondo Reale'
    },
    comparator: {
      heading: 'Frontiera di Pareto & Confronto Multi-Modello',
      description: 'Confronta 2–4 modelli Locali Ollama e Cloud sugli stessi schemi di test con esecuzione reale accoppiata, Wilson CI 95%, ECPC e frontiera di Pareto.',
      addModel: 'Aggiungi Modello',
      projectedTokens: 'Volume Token Proiettato'
    },
    hardware: {
      heading: 'Profiler Hardware & Watt',
      description: 'Analizza architetture, consumo idle, TDP massimo e banda di memoria. Collega il Sensor Bridge Python per misure reali EMI/RAPL/NVML.',
      customRig: 'Crea Rig Personalizzato'
    },
    export: {
      exportCsv: 'Esporta CSV Canonico',
      exportJson: 'Esporta JSON Canonico',
      exportJsonl: 'Esporta RawJournal (.jsonl)',
      clearHistory: 'Cancella Cronologia'
    }
  }
};
