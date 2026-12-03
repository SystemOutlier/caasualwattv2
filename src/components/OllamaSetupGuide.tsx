import React, { useState } from 'react';
import { HelpCircle, Terminal, CheckCircle2, AlertTriangle, ExternalLink, RefreshCw, Copy, Check, Server, Shield } from 'lucide-react';
import { Language, OllamaServerConfig } from '../types';
import { OllamaService } from '../services/ollamaService';

interface OllamaSetupGuideProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
  onUpdateHost: (host: string) => void;
  onRefreshConnection: () => void;
}

export const OllamaSetupGuide: React.FC<OllamaSetupGuideProps> = ({
  lang,
  serverConfig,
  onUpdateHost,
  onRefreshConnection
}) => {
  const [testHost, setTestHost] = useState(serverConfig.host);
  const [isTesting, setIsTesting] = useState(false);
  const [testStatus, setTestStatus] = useState<{ ok: boolean; msg: string; models?: string[] } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedCmd(id);
    setTimeout(() => setCopiedCmd(null), 2000);
  };

  const handleTestConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsTesting(true);
    setTestStatus(null);

    const res = await OllamaService.checkConnection(testHost);
    setIsTesting(false);

    if (res.ok) {
      onUpdateHost(testHost);
      setTestStatus({
        ok: true,
        msg: `Successfully connected to Ollama ${res.version || ''}! Found ${res.models.length} installed model(s).`,
        models: res.models
      });
    } else {
      setTestStatus({
        ok: false,
        msg: res.error || 'Connection failed. Check CORS configuration and port.'
      });
    }
  };

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      
      {/* Top Banner */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center shrink-0 text-emerald-400">
            <Server className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-black text-white">
              {lang === 'it' ? 'Guida alla Connessione con Ollama Locale' : 'Connecting to your Local Ollama Daemon'}
            </h2>
            <p className="text-xs text-slate-400 mt-1 leading-relaxed">
              {lang === 'it'
                ? 'CasualWatt può connettersi direttamente al tuo server Ollama locale (porta 11434) per eseguire inferenze reali e misurare i parametri esatti, oppure funzionare tramite il Simulatore Fisico ad alta precisione.'
                : 'CasualWatt can directly interface with your local Ollama instance (default port 11434) to benchmark real inference runs, or run on the built-in High-Fidelity Physics Simulator.'}
            </p>
          </div>
        </div>

        {/* Live Host Configuration Form */}
        <form onSubmit={handleTestConnection} className="mt-6 pt-5 border-t border-slate-800 flex flex-col sm:flex-row gap-3">
          <div className="flex-1">
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1">
              {lang === 'it' ? 'Indirizzo Host Ollama' : 'Ollama Host Address'}
            </label>
            <input
              type="text"
              value={testHost}
              onChange={(e) => setTestHost(e.target.value)}
              placeholder="http://localhost:11434"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
            />
          </div>
          
          <button
            type="submit"
            disabled={isTesting}
            className="flex items-center justify-center gap-2 px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold shadow-lg shadow-emerald-500/20 transition-all self-end h-[38px]"
          >
            {isTesting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            {lang === 'it' ? 'Verifica Connessione' : 'Test Connection'}
          </button>
        </form>

        {/* Test Result Message */}
        {testStatus && (
          <div className={`mt-4 p-4 rounded-xl border text-xs flex items-start gap-3 ${
            testStatus.ok ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300' : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
          }`}>
            {testStatus.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
            <div>
              <p className="font-semibold">{testStatus.msg}</p>
              {testStatus.models && testStatus.models.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {testStatus.models.map(m => (
                    <span key={m} className="px-2 py-0.5 rounded bg-emerald-900/60 text-emerald-200 text-[10px] font-mono">
                      {m}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Step by Step CORS Instructions */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-5">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <Shield className="w-4 h-4 text-amber-400" />
          {lang === 'it' ? 'Come abilitare CORS (OLLAMA_ORIGINS) per l\'accesso web' : 'Enabling Browser Access (CORS / OLLAMA_ORIGINS)'}
        </h3>
        
        <p className="text-xs text-slate-300 leading-relaxed">
          {lang === 'it'
            ? 'Poiché CasualWatt gira nel tuo browser, Ollama deve consentire le richieste cross-origin (CORS). Di default Ollama rifiuta le chiamate web a meno che non sia impostata la variabile OLLAMA_ORIGINS="*".'
            : 'Because web applications make browser-based fetch requests, Ollama requires the environment variable OLLAMA_ORIGINS="*" so that your browser can communicate with http://localhost:11434.'}
        </p>

        {/* Platform tabs */}
        <div className="space-y-4 text-xs">
          
          {/* macOS */}
          <div className="bg-slate-950 rounded-xl p-4 border border-slate-800">
            <div className="flex items-center justify-between mb-2">
              <span className="font-bold text-white flex items-center gap-2">
                🍏 macOS (Terminal or Launchd)
              </span>
              <button
                onClick={() => copyToClipboard('launchctl setenv OLLAMA_ORIGINS "*"', 'mac')}
                className="text-slate-400 hover:text-white flex items-center gap-1 font-mono text-[11px]"
              >
                {copiedCmd === 'mac' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                Copy
              </button>
            </div>
            <p className="text-slate-400 mb-2 text-[11px]">
              Quit Ollama from the top menu bar, then run this command in Terminal and relaunch Ollama:
            </p>
            <pre className="bg-slate-900 p-2.5 rounded-lg text-emerald-400 font-mono text-[11px] overflow-x-auto">
              launchctl setenv OLLAMA_ORIGINS "*"
            </pre>
            <p className="text-slate-500 mt-2 text-[10px]">
              Or if running directly from CLI: <code>OLLAMA_ORIGINS="*" ollama serve</code>
            </p>
          </div>

          {/* Linux */}
          <div className="bg-slate-950 rounded-xl p-4 border border-slate-800">
            <div className="flex items-center justify-between mb-2">
              <span className="font-bold text-white flex items-center gap-2">
                🐧 Linux (systemd service)
              </span>
              <button
                onClick={() => copyToClipboard('sudo systemctl edit ollama.service', 'linux')}
                className="text-slate-400 hover:text-white flex items-center gap-1 font-mono text-[11px]"
              >
                {copiedCmd === 'linux' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                Copy
              </button>
            </div>
            <p className="text-slate-400 mb-2 text-[11px]">
              Run <code>sudo systemctl edit ollama.service</code> and add under <code>[Service]</code>:
            </p>
            <pre className="bg-slate-900 p-2.5 rounded-lg text-emerald-400 font-mono text-[11px] overflow-x-auto">
{`[Service]
Environment="OLLAMA_ORIGINS=*"`}
            </pre>
            <p className="text-slate-500 mt-2 text-[10px]">
              Then reload: <code>sudo systemctl daemon-reload && sudo systemctl restart ollama</code>
            </p>
          </div>

          {/* Windows */}
          <div className="bg-slate-950 rounded-xl p-4 border border-slate-800">
            <span className="font-bold text-white block mb-2">
              🪟 Windows (Taskbar Tray & Environment Variables)
            </span>
            <p className="text-slate-400 text-[11px] leading-relaxed">
              1. Exit Ollama from the Windows taskbar tray.<br />
              2. Open <strong>System Properties &gt; Environment Variables</strong>.<br />
              3. Under User Variables, add variable name <code>OLLAMA_ORIGINS</code> with value <code>*</code>.<br />
              4. Start Ollama from your Start Menu.
            </p>
          </div>

        </div>
      </div>

      {/* Suggested Models to Pull */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-4">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <Terminal className="w-4 h-4 text-teal-400" />
          {lang === 'it' ? 'Modelli Consigliati da Scaricare' : 'Suggested Models to Pull via Ollama CLI'}
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          
          <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 flex justify-between items-center">
            <div>
              <span className="font-bold text-white block">Llama 3.2 1B (Ultra-Light)</span>
              <span className="text-[11px] text-slate-400">~1.3 GB VRAM • ~15W draw</span>
            </div>
            <button
              onClick={() => copyToClipboard('ollama pull llama3.2:1b', 'pull-1')}
              className="text-xs px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-emerald-400 font-mono rounded-lg border border-slate-700"
            >
              {copiedCmd === 'pull-1' ? 'Copied!' : 'ollama pull llama3.2:1b'}
            </button>
          </div>

          <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 flex justify-between items-center">
            <div>
              <span className="font-bold text-white block">DeepSeek-R1 8B (Reasoning)</span>
              <span className="text-[11px] text-slate-400">~5.0 GB VRAM • Deep CoT</span>
            </div>
            <button
              onClick={() => copyToClipboard('ollama pull deepseek-r1:8b', 'pull-2')}
              className="text-xs px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-emerald-400 font-mono rounded-lg border border-slate-700"
            >
              {copiedCmd === 'pull-2' ? 'Copied!' : 'ollama pull deepseek-r1:8b'}
            </button>
          </div>

          <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 flex justify-between items-center">
            <div>
              <span className="font-bold text-white block">Llama 3.1 8B (Workhorse)</span>
              <span className="text-[11px] text-slate-400">~4.7 GB VRAM • General QA</span>
            </div>
            <button
              onClick={() => copyToClipboard('ollama pull llama3.1:8b', 'pull-3')}
              className="text-xs px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-emerald-400 font-mono rounded-lg border border-slate-700"
            >
              {copiedCmd === 'pull-3' ? 'Copied!' : 'ollama pull llama3.1:8b'}
            </button>
          </div>

          <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 flex justify-between items-center">
            <div>
              <span className="font-bold text-white block">Qwen 2.5 Coder 7B</span>
              <span className="text-[11px] text-slate-400">~4.7 GB VRAM • High Speed Code</span>
            </div>
            <button
              onClick={() => copyToClipboard('ollama pull qwen2.5-coder:7b', 'pull-4')}
              className="text-xs px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-emerald-400 font-mono rounded-lg border border-slate-700"
            >
              {copiedCmd === 'pull-4' ? 'Copied!' : 'ollama pull qwen2.5-coder:7b'}
            </button>
          </div>

        </div>
      </div>

      {/* Origin & CLA Acknowledgement */}
      <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-4 text-xs text-slate-400 leading-relaxed space-y-1">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300 block">
          CasualWatt Project Origin
        </span>
        <p>
          Imported from <code className="text-emerald-400">SystemOutlier/casualwatt</code>. Created by Massimo Danilo Giuliana (systemoutlier).
          Licensed under the CasualWatt Project License &amp; Contributor Agreement. Free for academic, personal, and research evaluation.
        </p>
      </div>

    </div>
  );
};
