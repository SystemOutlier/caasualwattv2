import { HardwareProfile } from '../types';

export const HARDWARE_PROFILES: HardwareProfile[] = [
  // Apple Silicon
  {
    id: 'mac-m4-max',
    name: 'Apple M4 Max (16-core CPU / 40-core GPU)',
    category: 'apple_silicon',
    architecture: 'Apple Silicon ARMv9 Unified Memory',
    idleWatts: 8,
    maxComputeWatts: 85,
    memoryBandwidthGBs: 546,
    vramGB: 128,
    efficiencyCoefficient: 0.65,
    notes: 'World-class energy efficiency, 546 GB/s unified memory bandwidth enables 70B models at <85W peak.'
  },
  {
    id: 'mac-m3-max',
    name: 'Apple M3 Max (16-core CPU / 40-core GPU)',
    category: 'apple_silicon',
    architecture: 'Apple Silicon ARMv9 Unified Memory',
    idleWatts: 10,
    maxComputeWatts: 92,
    memoryBandwidthGBs: 400,
    vramGB: 96,
    efficiencyCoefficient: 0.70,
    notes: 'Outstanding sustained efficiency with dynamic caching and hardware ray tracing.'
  },
  {
    id: 'mac-m2-ultra',
    name: 'Apple M2 Ultra (Mac Studio 24-core / 76-core GPU)',
    category: 'apple_silicon',
    architecture: 'Apple Silicon UltraFusion Dual Die',
    idleWatts: 18,
    maxComputeWatts: 195,
    memoryBandwidthGBs: 800,
    vramGB: 192,
    efficiencyCoefficient: 0.72,
    notes: 'Massive 800 GB/s bandwidth, runs 70B models at full speed with minimal power.'
  },
  {
    id: 'mac-m2-pro',
    name: 'Apple M2 Pro (12-core CPU / 19-core GPU)',
    category: 'apple_silicon',
    architecture: 'Apple Silicon ARMv8.5 Unified Memory',
    idleWatts: 7,
    maxComputeWatts: 55,
    memoryBandwidthGBs: 200,
    vramGB: 32,
    efficiencyCoefficient: 0.75,
    notes: 'Common developer laptop configuration, low heat output under inference load.'
  },
  {
    id: 'mac-m1-base',
    name: 'Apple M1 / M2 / M3 Base (8-core CPU / 8-core GPU)',
    category: 'apple_silicon',
    architecture: 'Apple Silicon ARMv8.5 Unified Memory',
    idleWatts: 4,
    maxComputeWatts: 30,
    memoryBandwidthGBs: 100,
    vramGB: 16,
    efficiencyCoefficient: 0.68,
    notes: 'Entry-level Mac Mini / MacBook Air, incredible efficiency for 1B-3B models at ~15W active.'
  },

  // NVIDIA Desktop GPUs
  {
    id: 'nvidia-rtx-4090',
    name: 'NVIDIA GeForce RTX 4090 (24GB GDDR6X + PC System)',
    category: 'nvidia_gpu',
    architecture: 'Ada Lovelace 4N TSMC + x86 Host',
    idleWatts: 65, // GPU idle ~15W + PC system base ~50W
    maxComputeWatts: 450, // Total system draw under full LLM token generation
    memoryBandwidthGBs: 1008,
    vramGB: 24,
    efficiencyCoefficient: 1.05,
    notes: 'Ultra-fast token generation (>100 tok/s on 8B models), but high total wall socket power draw.'
  },
  {
    id: 'nvidia-rtx-4080',
    name: 'NVIDIA GeForce RTX 4080 / 4080 Super (16GB GDDR6X)',
    category: 'nvidia_gpu',
    architecture: 'Ada Lovelace 4N TSMC + x86 Host',
    idleWatts: 55,
    maxComputeWatts: 330,
    memoryBandwidthGBs: 736,
    vramGB: 16,
    efficiencyCoefficient: 1.0,
    notes: 'Very high generation speed for models up to 14B at moderate power draw.'
  },
  {
    id: 'nvidia-rtx-4070',
    name: 'NVIDIA GeForce RTX 4070 (12GB GDDR6X)',
    category: 'nvidia_gpu',
    architecture: 'Ada Lovelace 4N TSMC + x86 Host',
    idleWatts: 50,
    maxComputeWatts: 240,
    memoryBandwidthGBs: 504,
    vramGB: 12,
    efficiencyCoefficient: 0.95,
    notes: 'Great consumer sweet spot for 7B-8B local LLMs.'
  },
  {
    id: 'nvidia-rtx-3090',
    name: 'NVIDIA GeForce RTX 3090 (24GB GDDR6X)',
    category: 'nvidia_gpu',
    architecture: 'Ampere 8nm Samsung + x86 Host',
    idleWatts: 70,
    maxComputeWatts: 420,
    memoryBandwidthGBs: 936,
    vramGB: 24,
    efficiencyCoefficient: 1.25, // Older node, runs hotter per token
    notes: 'Popular budget 24GB choice, higher power draw due to Samsung 8nm node.'
  },
  {
    id: 'nvidia-rtx-4060-laptop',
    name: 'NVIDIA GeForce RTX 4060 Mobile (Laptop 8GB)',
    category: 'nvidia_gpu',
    architecture: 'Ada Lovelace Mobile',
    idleWatts: 25,
    maxComputeWatts: 115,
    memoryBandwidthGBs: 256,
    vramGB: 8,
    efficiencyCoefficient: 0.92,
    notes: 'Common gaming laptop setup, limited to 8B models due to 8GB VRAM cap.'
  },

  // AMD GPUs
  {
    id: 'amd-rx-7900-xtx',
    name: 'AMD Radeon RX 7900 XTX (24GB GDDR6)',
    category: 'amd_gpu',
    architecture: 'RDNA 3 Chiplet + x86 Host',
    idleWatts: 70,
    maxComputeWatts: 390,
    memoryBandwidthGBs: 960,
    vramGB: 24,
    efficiencyCoefficient: 1.15,
    notes: 'ROCm / Vulkan powered Ollama inference, great 24GB price-to-performance ratio.'
  },

  // CPU-only / Home Server
  {
    id: 'cpu-ryzen-7800x3d',
    name: 'AMD Ryzen 7 7800X3D (CPU-only DDR5 6000MHz)',
    category: 'cpu_only',
    architecture: 'Zen 4 x86 AVX-512',
    idleWatts: 45,
    maxComputeWatts: 140,
    memoryBandwidthGBs: 75,
    vramGB: 64, // System RAM
    efficiencyCoefficient: 1.80, // CPU inference takes much longer per token, accumulating more Watt-hours
    notes: 'CPU-only inference is memory-bandwidth bottlenecked (~8-15 tok/s for 8B), increasing total energy per prompt.'
  },
  {
    id: 'cpu-intel-core-ultra',
    name: 'Intel Core Ultra 7 155H + NPU (Laptop)',
    category: 'cpu_only',
    architecture: 'Meteor Lake Intel 4 + LPDDR5X',
    idleWatts: 12,
    maxComputeWatts: 65,
    memoryBandwidthGBs: 115,
    vramGB: 32,
    efficiencyCoefficient: 1.40,
    notes: 'Modern thin-and-light laptop CPU/NPU inference profile.'
  },

  // Datacenter / Cloud
  {
    id: 'nvidia-a100-sxm',
    name: 'NVIDIA A100 80GB SXM4 (Cloud / Server Node)',
    category: 'nvidia_gpu',
    architecture: 'Ampere HBM2e Enterprise',
    idleWatts: 90,
    maxComputeWatts: 400,
    memoryBandwidthGBs: 2039,
    vramGB: 80,
    efficiencyCoefficient: 0.85,
    notes: 'Enterprise HBM2e memory with 2 TB/s bandwidth, rapid token generation.'
  }
];
