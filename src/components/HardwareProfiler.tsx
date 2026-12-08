import React, { useState } from 'react';
import { Cpu, Plus, Check, Trash2, ArrowUpRight, RefreshCw } from 'lucide-react';
import { HardwareProfile, HostHardwareDetection, Language } from '../types';
import { HARDWARE_PROFILES } from '../data/hardware';
import { TRANSLATIONS } from '../data/translations';

interface HardwareProfilerProps {
  lang: Language;
  selectedHardware: HardwareProfile;
  setSelectedHardware: (hw: HardwareProfile) => void;
  hostHardware?: HostHardwareDetection | null;
  onRedetectHardware?: () => void;
  customProfiles: HardwareProfile[];
  onAddCustomProfile: (profile: HardwareProfile) => void;
  onDeleteCustomProfile: (id: string) => void;
}

export const HardwareProfiler: React.FC<HardwareProfilerProps> = ({
  lang,
  selectedHardware,
  setSelectedHardware,
  hostHardware,
  onRedetectHardware,
  customProfiles,
  onAddCustomProfile,
  onDeleteCustomProfile
}) => {
  const t = TRANSLATIONS[lang];
  const [filter, setFilter] = useState<'all' | 'apple_silicon' | 'nvidia_gpu' | 'amd_gpu' | 'cpu_only' | 'custom'>('all');
  const [showModal, setShowModal] = useState(false);

  // Custom rig form state
  const [name, setName] = useState('');
  const [category, setCategory] = useState<'apple_silicon' | 'nvidia_gpu' | 'amd_gpu' | 'cpu_only' | 'custom'>('custom');
  const [architecture, setArchitecture] = useState('Custom Workstation Rig');
  const [idleWatts, setIdleWatts] = useState(45);
  const [maxComputeWatts, setMaxComputeWatts] = useState(250);
  const [memoryBandwidthGBs, setMemoryBandwidthGBs] = useState(400);
  const [vramGB, setVramGB] = useState(24);
  const [efficiencyCoefficient, setEfficiencyCoefficient] = useState(1.0);
  const [notes, setNotes] = useState('Custom user-configured hardware profile');

  const allProfiles = [...(hostHardware ? [hostHardware.profile] : []), ...HARDWARE_PROFILES, ...customProfiles];

  const filteredProfiles = filter === 'all'
    ? allProfiles
    : allProfiles.filter(p => p.category === filter);

  const handleCreateRig = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    const newProfile: HardwareProfile = {
      id: `custom-${Date.now()}`,
      name: name.trim(),
      category,
      architecture,
      idleWatts: Number(idleWatts),
      maxComputeWatts: Number(maxComputeWatts),
      memoryBandwidthGBs: Number(memoryBandwidthGBs),
      vramGB: Number(vramGB),
      efficiencyCoefficient: Number(efficiencyCoefficient),
      notes: notes.trim(),
      isCustom: true
    };

    onAddCustomProfile(newProfile);
    setSelectedHardware(newProfile);
    setShowModal(false);
    // Reset form
    setName('');
  };

  return (
    <div className="space-y-6">
      {hostHardware && (
        <div className="bg-emerald-950/30 border border-emerald-500/40 rounded-2xl p-5 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
              {lang === 'it' ? 'Hardware Rilevato Automaticamente su Questo Dispositivo' : 'Auto-Detected Host Hardware'}
            </span>
            <h3 className="text-base font-black text-white">{hostHardware.profile.name}</h3>
            <p className="text-xs text-slate-300 font-mono">
              OS: {hostHardware.osPlatform}/{hostHardware.osArch} • CPU: {hostHardware.cpuModel} ({hostHardware.cpuCores} threads) • RAM: {hostHardware.ramGB}GB
              {hostHardware.gpuName ? ` • GPU: ${hostHardware.gpuName}${hostHardware.gpuVramGB ? ` (${hostHardware.gpuVramGB}GB)` : ''}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onRedetectHardware && (
              <button
                type="button"
                onClick={onRedetectHardware}
                title={lang === 'it' ? 'Interroga nuovamente CPU, GPU e sensori dell’host locale' : 'Re-scan local host CPU, GPU, and hardware telemetry'}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700"
              >
                <RefreshCw className="w-3.5 h-3.5 text-emerald-400" />
                {lang === 'it' ? 'Rileva di nuovo' : 'Re-scan Device'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedHardware(hostHardware.profile)}
              title={lang === 'it' ? 'Imposta il profilo hardware rilevato su questo PC come target delle stime fisiche' : 'Use the detected host hardware profile as active reference'}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold"
            >
              {selectedHardware.id === hostHardware.profile.id ? <Check className="w-3.5 h-3.5" /> : null}
              {selectedHardware.id === hostHardware.profile.id
                ? (lang === 'it' ? 'Dispositivo Attivo' : 'Active Device')
                : (lang === 'it' ? 'Usa Rilevato' : 'Use Detected')}
            </button>
          </div>
        </div>
      )}

      {/* Header & Filter Controls */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-black text-white flex items-center gap-2">
              <Cpu className="w-5 h-5 text-teal-400" />
              {t.hardware.heading}
            </h2>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl">
              {t.hardware.description}
            </p>
          </div>

          <button
            onClick={() => setShowModal(true)}
            title={lang === 'it' ? 'Aggiungi una configurazione hardware manuale con TDP, watt idle e banda memoria' : 'Create a custom hardware profile with custom TDP, idle power, and memory bandwidth'}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold shadow-lg shadow-emerald-500/20 transition-all self-start md:self-auto"
          >
            <Plus className="w-4 h-4" />
            {t.hardware.customRig}
          </button>
        </div>

        {/* Category Filters */}
        <div className="mt-5 pt-4 border-t border-slate-800/80 flex flex-wrap gap-2 text-xs">
          {[
            { id: 'all', label: 'All Architectures' },
            { id: 'apple_silicon', label: 'Apple Silicon (M-Series)' },
            { id: 'nvidia_gpu', label: 'NVIDIA GeForce / RTX' },
            { id: 'amd_gpu', label: 'AMD Radeon' },
            { id: 'cpu_only', label: 'CPU-only / NPU' },
            { id: 'custom', label: `Custom Profiles (${customProfiles.length})` }
          ].map(f => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id as any)}
              title={lang === 'it' ? `Filtra schede per architettura: ${f.label}` : `Filter hardware profiles by ${f.label}`}
              className={`px-3 py-1.5 rounded-lg font-semibold transition-all ${
                filter === f.id
                  ? 'bg-slate-800 text-white border border-emerald-500/50 shadow-sm'
                  : 'bg-slate-950 text-slate-400 border border-slate-800/80 hover:text-slate-200'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Grid of Hardware Profiles */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredProfiles.map((hw) => {
          const isSelected = selectedHardware.id === hw.id;
          return (
            <div
              key={hw.id}
              onClick={() => setSelectedHardware(hw)}
              title={lang === 'it' ? `Clicca per selezionare ${hw.name} come profilo hardware di riferimento` : `Click to select ${hw.name} as reference hardware profile`}
              className={`bg-slate-900/90 border rounded-2xl p-5 shadow-lg cursor-pointer transition-all relative flex flex-col justify-between group hover:border-slate-700 ${
                isSelected
                  ? 'border-emerald-500/80 bg-slate-900 ring-2 ring-emerald-500/20'
                  : 'border-slate-800'
              }`}
            >
              <div>
                
                {/* Header */}
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-teal-400 block mb-0.5">
                      {hw.architecture}
                    </span>
                    <h3 className="font-bold text-white text-sm group-hover:text-emerald-300 transition-colors">
                      {hw.name}
                    </h3>
                  </div>

                  <div className="flex items-center gap-1">
                    {hw.isCustom && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteCustomProfile(hw.id);
                        }}
                        className="p-1 rounded text-slate-500 hover:text-rose-400"
                        title="Delete custom profile"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {isSelected ? (
                      <div className="w-6 h-6 rounded-full bg-emerald-500 text-slate-950 flex items-center justify-center">
                        <Check className="w-3.5 h-3.5 stroke-[3]" />
                      </div>
                    ) : (
                      <div className="w-6 h-6 rounded-full border border-slate-700 flex items-center justify-center text-slate-500 group-hover:border-slate-500">
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </div>
                    )}
                  </div>
                </div>

                {/* Specs Matrix */}
                <div className="grid grid-cols-2 gap-2 text-xs my-4 bg-slate-950/70 p-3 rounded-xl border border-slate-800/80">
                  
                  <div>
                    <span className="text-[10px] text-slate-400 block">Idle Power</span>
                    <span className="font-mono font-bold text-slate-200">
                      {hw.idleWatts} W
                    </span>
                  </div>

                  <div>
                    <span className="text-[10px] text-slate-400 block">Peak LLM Load</span>
                    <span className="font-mono font-bold text-amber-400">
                      {hw.maxComputeWatts} W
                    </span>
                  </div>

                  <div>
                    <span className="text-[10px] text-slate-400 block">Memory Bandwidth</span>
                    <span className="font-mono font-bold text-teal-300">
                      {hw.memoryBandwidthGBs} GB/s
                    </span>
                  </div>

                  <div>
                    <span className="text-[10px] text-slate-400 block">VRAM / RAM</span>
                    <span className="font-mono font-bold text-emerald-400">
                      {hw.vramGB} GB
                    </span>
                  </div>

                </div>

                {/* Notes */}
                {hw.notes && (
                  <p className="text-[11px] text-slate-400 leading-relaxed italic">
                    "{hw.notes}"
                  </p>
                )}

              </div>

              {/* Bottom active state indicator */}
              <div className="mt-4 pt-3 border-t border-slate-800/60 flex items-center justify-between text-[11px]">
                <span className="text-slate-400 font-mono">
                  Eff. Coeff: {hw.efficiencyCoefficient}x
                </span>
                <span className={`font-semibold ${isSelected ? 'text-emerald-400' : 'text-slate-500'}`}>
                  {isSelected ? 'Active Rig' : 'Select'}
                </span>
              </div>

            </div>
          );
        })}
      </div>

      {/* Custom Hardware Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-lg w-full p-6 shadow-2xl relative">
            <h3 className="text-base font-bold text-white mb-2 flex items-center gap-2">
              <Cpu className="w-5 h-5 text-emerald-400" />
              {lang === 'it' ? 'Crea Profilo Hardware Personalizzato' : 'Create Custom Hardware Rig Profile'}
            </h3>
            <p className="text-xs text-slate-400 mb-4">
              {lang === 'it' ? 'Specifica le caratteristiche del tuo computer o server per calcolare l\'energia esatta.' : 'Specify your system specs to model exact power and memory bandwidth.'}
            </p>

            <form onSubmit={handleCreateRig} className="space-y-4 text-xs">
              
              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Rig Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. My Homelab Dual RTX 3060 12GB"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    System Idle Power (Watts)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="1000"
                    value={idleWatts}
                    onChange={(e) => setIdleWatts(Number(e.target.value))}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    Peak Load Power (Watts)
                  </label>
                  <input
                    type="number"
                    min="5"
                    max="3000"
                    value={maxComputeWatts}
                    onChange={(e) => setMaxComputeWatts(Number(e.target.value))}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    Memory Bandwidth (GB/s)
                  </label>
                  <input
                    type="number"
                    min="10"
                    max="5000"
                    value={memoryBandwidthGBs}
                    onChange={(e) => setMemoryBandwidthGBs(Number(e.target.value))}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    VRAM / Total RAM (GB)
                  </label>
                  <input
                    type="number"
                    min="2"
                    max="512"
                    value={vramGB}
                    onChange={(e) => setVramGB(Number(e.target.value))}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Architecture & Notes
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-4 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 font-semibold hover:bg-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold hover:bg-emerald-400"
                >
                  Save & Activate Rig
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

    </div>
  );
};
