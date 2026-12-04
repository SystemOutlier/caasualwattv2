import { QuantizationLevel } from '../types';

export const QUANTIZATION_LEVELS: QuantizationLevel[] = [
  {
    id: 'Q2_K',
    name: 'Q2_K (2.5 bits)',
    bitsPerWeight: 2.5,
    memoryMultiplier: 0.20,
    computePenaltyMultiplier: 1.15,
    description: 'Extremely compressed. Lowest VRAM & memory bandwidth, significant quality degradation.'
  },
  {
    id: 'Q4_K_M',
    name: 'Q4_K_M (4.5 bits - Default)',
    bitsPerWeight: 4.5,
    memoryMultiplier: 0.32,
    computePenaltyMultiplier: 1.0,
    description: 'Gold standard balance of quality, fast memory throughput, and low energy per token.'
  },
  {
    id: 'Q5_K_M',
    name: 'Q5_K_M (5.5 bits)',
    bitsPerWeight: 5.5,
    memoryMultiplier: 0.40,
    computePenaltyMultiplier: 1.05,
    description: 'Near-lossless quality for reasoning models with ~25% higher memory footprint than Q4.'
  },
  {
    id: 'Q8_0',
    name: 'Q8_0 (8.5 bits)',
    bitsPerWeight: 8.5,
    memoryMultiplier: 0.58,
    computePenaltyMultiplier: 1.08,
    description: 'High fidelity 8-bit integer weights. Increased memory bus traffic and higher Joules/token.'
  },
  {
    id: 'FP16',
    name: 'FP16 / BF16 (16 bits)',
    bitsPerWeight: 16.0,
    memoryMultiplier: 1.0,
    computePenaltyMultiplier: 0.95,
    description: 'Full unquantized precision. Highest memory bandwidth transfer and maximum energy consumption.'
  },
  {
    id: 'none',
    name: 'Nessuna / Non specificata (N/A)',
    bitsPerWeight: 4.5,
    memoryMultiplier: 0.32,
    computePenaltyMultiplier: 1.0,
    description: 'Modello senza metadati di quantizzazione espliciti o gestito direttamente dal demone.'
  }
];

export function resolveQuantForModel(model?: {
  quantization?: string;
  defaultQuantization?: string;
  id?: string;
  isCloud?: boolean;
} | null): QuantizationLevel {
  const noneQuant = QUANTIZATION_LEVELS.find(q => q.id === 'none') || QUANTIZATION_LEVELS[QUANTIZATION_LEVELS.length - 1];
  if (!model || model.id === 'local:none' || model.isCloud) {
    return noneQuant;
  }
  const rawQ = (model.quantization || model.defaultQuantization || '').trim();
  if (!rawQ || rawQ.toLowerCase() === 'none' || rawQ.toLowerCase() === 'n/a') {
    return noneQuant;
  }
  const cleanQ = rawQ.toLowerCase();
  const match = QUANTIZATION_LEVELS.find(
    q => q.id.toLowerCase() === cleanQ ||
         cleanQ.includes(q.id.toLowerCase()) ||
         q.name.toLowerCase().includes(cleanQ)
  );
  if (match) return match;
  return {
    id: rawQ,
    name: rawQ,
    bitsPerWeight: 4.5,
    memoryMultiplier: 0.32,
    computePenaltyMultiplier: 1.0,
    description: `Livello quantizzazione nativo: ${rawQ}`
  };
}

