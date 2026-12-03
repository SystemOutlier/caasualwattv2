export type Language = 'en' | 'it';

export type HardwareCategory = 'apple_silicon' | 'nvidia_gpu' | 'amd_gpu' | 'cpu_only' | 'custom';

export interface HardwareProfile {
  id: string;
  name: string;
  category: HardwareCategory;
  architecture: string;
  idleWatts: number;
  maxComputeWatts: number; // Max total system draw under full LLM load
  memoryBandwidthGBs: number; // Crucial for LLM token generation (memory wall)
  vramGB: number;
  efficiencyCoefficient: number; // Architectural power efficiency multiplier (0.7 - 1.2)
  notes?: string;
  isCustom?: boolean;
}

export interface OllamaModelInfo {
  id: string;
  name: string;
  tag: string;
  family: string;
  parameterSizeB: number; // e.g. 8 for 8B
  parameterLabel: string; // e.g. "8B", "70B"
  defaultQuantization: string;
  memorySizeGB: number; // Memory size at Q4_K_M
  contextLength: number;
  description: string;
  category: 'general' | 'reasoning' | 'code' | 'small' | 'large';
}

export interface QuantizationLevel {
  id: string;
  name: string;
  bitsPerWeight: number;
  memoryMultiplier: number; // Relative to FP16 (16 bits)
  computePenaltyMultiplier: number; // Extra dequantization overhead
  description: string;
}

export interface CarbonGridRegion {
  code: string;
  name: string;
  flag: string;
  gCO2PerKWh: number;
  defaultCostPerKWh: number;
  currency: string;
  currencySymbol: string;
}

export interface EnergyEquivalencies {
  smartphoneCharges: number; // Number of typical 15Wh smartphone charges
  electricCarMeters: number; // Meters driven (assumes ~18 kWh/100km = 180 Wh/km = 0.18 Wh/m)
  boiledWaterMl: number; // ml of water boiled (assumes ~0.1 Wh/ml from 20C to 100C)
  ledBulbMinutes: number; // 9W LED bulb run time in minutes
}

export interface BenchmarkMetrics {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  promptDurationMs: number;
  evalDurationMs: number;
  totalDurationMs: number;
  tokensPerSecond: number;
  avgPowerWatts: number;
  peakPowerWatts: number;
  totalJoules: number;
  totalWattHours: number;
  whPerToken: number;
  joulesPerToken: number;
  cost: number;
  co2Grams: number;
  equivalencies: EnergyEquivalencies;
}

export interface BenchmarkResult extends BenchmarkMetrics {
  id: string;
  timestamp: number;
  modelName: string;
  quantization: string;
  hardware: HardwareProfile;
  gridRegion: CarbonGridRegion;
  promptText: string;
  responseSnippet: string;
  isSimulated: boolean;
  powerHistory: { timestamp: number; watts: number; tokens: number }[];
}

export interface OllamaServerConfig {
  host: string;
  isConnected: boolean;
  version?: string;
  availableModels: string[];
  mode: 'live' | 'simulation';
  isChecking: boolean;
  lastChecked?: number;
}
