import { HardwareProfile, OllamaModelInfo, QuantizationLevel, CarbonGridRegion, BenchmarkMetrics, EnergyEquivalencies } from '../types';

/**
 * Calculates model memory footprint in GB based on parameter count and quantization
 */
export function calculateModelMemoryGB(
  model: OllamaModelInfo,
  quant: QuantizationLevel
): number {
  // Base raw weights in 16-bit is approx 2 bytes per parameter
  // Quantization scales this by (bitsPerWeight / 16) + overhead for scales/biases/KV-cache
  const rawBaseFP16GB = model.parameterSizeB * 2;
  const quantWeightGB = rawBaseFP16GB * quant.memoryMultiplier;
  const kvCacheOverheadGB = Math.min(1.5, model.parameterSizeB * 0.08); // typical KV cache allocation
  return Number((quantWeightGB + kvCacheOverheadGB).toFixed(2));
}

/**
 * Predicts theoretical and practical tokens per second based on memory bandwidth and compute
 */
export function estimateTokenSpeed(
  model: OllamaModelInfo,
  hardware: HardwareProfile,
  quant: QuantizationLevel
): { promptTokensPerSec: number; genTokensPerSec: number } {
  const modelMemoryGB = calculateModelMemoryGB(model, quant);

  // Decoding is memory-bandwidth bound: memoryBandwidthGBs / modelMemoryGB
  // With ~65% memory controller efficiency in practice
  const theoreticalGenSpeed = (hardware.memoryBandwidthGBs / modelMemoryGB) * 0.65;
  
  // CPU-only suffers from branch and cache stalls
  const cpuFactor = hardware.category === 'cpu_only' ? 0.35 : 1.0;
  const genSpeed = Math.max(1.2, theoreticalGenSpeed * cpuFactor / quant.computePenaltyMultiplier);

  // Prefill is compute-bound, typically 4x to 12x faster than decode
  const prefillSpeed = genSpeed * (hardware.category === 'cpu_only' ? 3.5 : 7.5);

  return {
    promptTokensPerSec: Number(prefillSpeed.toFixed(1)),
    genTokensPerSec: Number(genSpeed.toFixed(1))
  };
}

/**
 * Calculates instantaneous power draw (Watts) during inference
 */
export function calculatePowerDrawWatts(
  hardware: HardwareProfile,
  phase: 'idle' | 'prefill' | 'decode',
  model: OllamaModelInfo,
  quant: QuantizationLevel
): number {
  if (phase === 'idle') return hardware.idleWatts;

  const dynamicRange = hardware.maxComputeWatts - hardware.idleWatts;
  const modelMemoryGB = calculateModelMemoryGB(model, quant);

  if (phase === 'prefill') {
    // Prefill hits tensor cores heavily
    return Number((hardware.idleWatts + dynamicRange * 0.92 * hardware.efficiencyCoefficient).toFixed(1));
  }

  // Decoding is memory intensive: higher load if model saturates memory bus
  const memorySaturation = Math.min(1.0, 0.45 + (modelMemoryGB / Math.max(1, hardware.vramGB)) * 0.5);
  const power = hardware.idleWatts + dynamicRange * memorySaturation * hardware.efficiencyCoefficient;
  
  return Number(Math.min(hardware.maxComputeWatts, Math.max(hardware.idleWatts, power)).toFixed(1));
}

/**
 * Calculates full benchmark metrics given token counts, durations, and hardware/region
 */
export function calculateBenchmarkMetrics(params: {
  promptTokens: number;
  completionTokens: number;
  promptDurationMs: number;
  evalDurationMs: number;
  hardware: HardwareProfile;
  model: OllamaModelInfo;
  quant: QuantizationLevel;
  gridRegion: CarbonGridRegion;
  customCostPerKWh?: number;
}): BenchmarkMetrics {
  const {
    promptTokens,
    completionTokens,
    promptDurationMs,
    evalDurationMs,
    hardware,
    model,
    quant,
    gridRegion,
    customCostPerKWh
  } = params;

  const totalTokens = promptTokens + completionTokens;
  const totalDurationMs = Math.max(1, promptDurationMs + evalDurationMs);
  const evalDurationSec = evalDurationMs / 1000;
  const promptDurationSec = promptDurationMs / 1000;
  const totalDurationSec = totalDurationMs / 1000;

  const tokensPerSecond = completionTokens > 0 && evalDurationSec > 0
    ? Number((completionTokens / evalDurationSec).toFixed(1))
    : 0;

  const prefillPowerWatts = calculatePowerDrawWatts(hardware, 'prefill', model, quant);
  const decodePowerWatts = calculatePowerDrawWatts(hardware, 'decode', model, quant);

  // Energy in Joules = Power (Watts) * time (seconds)
  const prefillJoules = prefillPowerWatts * promptDurationSec;
  const decodeJoules = decodePowerWatts * evalDurationSec;
  const totalJoules = Number((prefillJoules + decodeJoules).toFixed(2));

  // Average power over total duration
  const avgPowerWatts = totalDurationSec > 0
    ? Number((totalJoules / totalDurationSec).toFixed(1))
    : decodePowerWatts;
  const peakPowerWatts = Math.max(prefillPowerWatts, decodePowerWatts);

  // Watt-hours = Joules / 3600
  const totalWattHours = Number((totalJoules / 3600).toFixed(6));
  const whPerToken = totalTokens > 0 ? Number((totalWattHours / totalTokens).toFixed(8)) : 0;
  const joulesPerToken = totalTokens > 0 ? Number((totalJoules / totalTokens).toFixed(4)) : 0;

  // Electricity cost
  const effectiveCostPerKWh = customCostPerKWh ?? gridRegion.defaultCostPerKWh;
  const cost = Number(((totalWattHours / 1000) * effectiveCostPerKWh).toFixed(6));

  // Carbon emissions in grams CO2
  const co2Grams = Number(((totalWattHours / 1000) * gridRegion.gCO2PerKWh).toFixed(4));

  // Real world tangible equivalencies
  const equivalencies: EnergyEquivalencies = {
    smartphoneCharges: Number((totalWattHours / 15.0).toFixed(4)), // 15 Wh avg battery
    electricCarMeters: Number((totalWattHours / 0.18).toFixed(2)), // 180 Wh/km = 0.18 Wh/m
    boiledWaterMl: Number((totalWattHours / 0.093).toFixed(2)), // ~0.093 Wh to boil 1ml water from 20C
    ledBulbMinutes: Number(((totalWattHours / 9.0) * 60).toFixed(2)) // 9W LED bulb
  };

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    promptDurationMs,
    evalDurationMs,
    totalDurationMs,
    tokensPerSecond,
    avgPowerWatts,
    peakPowerWatts,
    totalJoules,
    totalWattHours,
    whPerToken,
    joulesPerToken,
    cost,
    co2Grams,
    equivalencies
  };
}
