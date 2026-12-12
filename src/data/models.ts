import { OllamaModelInfo, TestSchemaSuite } from '../types';
import { STANDARD_BENCHMARK_SUITES } from './benchmarkLibrary';

export const OLLAMA_MODELS: OllamaModelInfo[] = [
  {
    id: 'hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest',
    name: 'Qwen3 0.6B (HF GGUF Q6_K)',
    tag: 'hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest',
    family: 'Qwen',
    parameterSizeB: 0.6,
    parameterLabel: '0.6B (<1B · Q6_K)',
    defaultQuantization: 'Q6_K',
    memorySizeGB: 0.6,
    contextLength: 40960,
    description: 'HuggingFace GGUF Q6_K build of Qwen3-0.6B for ultra-low-energy sub-1B local testing.',
    category: 'small'
  },
  {
    id: 'qwen2.5:1.5b',
    name: 'Qwen 2.5 1.5B',
    tag: 'qwen2.5:1.5b',
    family: 'Qwen',
    parameterSizeB: 1.5,
    parameterLabel: '1.5B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 1.0,
    contextLength: 32768,
    description: 'Compact 1.5B Qwen 2.5 SLM with strong JSON adherence.',
    category: 'small'
  },
  {
    id: 'llama3.2:3b',
    name: 'Llama 3.2 3B',
    tag: 'llama3.2:3b',
    family: 'Llama',
    parameterSizeB: 3.2,
    parameterLabel: '3.2B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 2.0,
    contextLength: 131072,
    description: 'Optimal balance for laptops and lightweight devices, high speed reasoning.',
    category: 'small'
  },
  {
    id: 'llama3.2:3b-instruct-q4_K_M',
    name: 'Llama 3.2 3B Instruct (Q4_K_M)',
    tag: 'llama3.2:3b-instruct-q4_K_M',
    family: 'Llama',
    parameterSizeB: 3.2,
    parameterLabel: '3.2B · Q4_K_M',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 2.0,
    contextLength: 131072,
    description: 'Explicit Q4_K_M instruct tag of Llama 3.2 3B for reproducible quantization benchmarks.',
    category: 'small'
  },
  {
    id: 'phi3:mini',
    name: 'Phi-3 Mini (3.8B)',
    tag: 'phi3:mini',
    family: 'Phi',
    parameterSizeB: 3.8,
    parameterLabel: '3.8B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 2.2,
    contextLength: 128000,
    description: 'Microsoft Phi-3 Mini 3.8B compact reasoning SLM.',
    category: 'reasoning'
  },
  {
    id: 'smollm2:360m',
    name: 'SmolLM2 360M',
    tag: 'smollm2:360m',
    family: 'SmolLM',
    parameterSizeB: 0.36,
    parameterLabel: '0.36B (<1B)',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 0.3,
    contextLength: 8192,
    description: 'Ultra-compact sub-1B edge SLM by HuggingFace for minimum energy draw.',
    category: 'small'
  },
  {
    id: 'qwen2.5:0.5b',
    name: 'Qwen 2.5 0.5B',
    tag: 'qwen2.5:0.5b',
    family: 'Qwen',
    parameterSizeB: 0.49,
    parameterLabel: '0.5B (<1B)',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 0.4,
    contextLength: 32768,
    description: 'Sub-1B multilingual Qwen 2.5 instruct model with JSON/tool-use training.',
    category: 'small'
  },
  {
    id: 'qwen3:0.6b',
    name: 'Qwen 3 0.6B',
    tag: 'qwen3:0.6b',
    family: 'Qwen',
    parameterSizeB: 0.6,
    parameterLabel: '0.6B (<1B)',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 0.5,
    contextLength: 40960,
    description: 'Next-gen sub-1B Qwen 3 edge model with structured reasoning support.',
    category: 'small'
  },
  {
    id: 'llama3.2:1b',
    name: 'Llama 3.2 1B',
    tag: 'llama3.2:1b',
    family: 'Llama',
    parameterSizeB: 1.2,
    parameterLabel: '1.2B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 1.3,
    contextLength: 131072,
    description: 'Ultra-lightweight edge model, exceptionally fast and ultra low energy draw.',
    category: 'small'
  },
  {
    id: 'qwen2.5:3b',
    name: 'Qwen 2.5 3B',
    tag: 'qwen2.5:3b',
    family: 'Qwen',
    parameterSizeB: 3.1,
    parameterLabel: '3.1B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 1.9,
    contextLength: 32768,
    description: 'Compact 3B Qwen 2.5 model with strong structured JSON extraction.',
    category: 'small'
  },
  {
    id: 'deepseek-r1:1.5b',
    name: 'DeepSeek-R1 1.5B',
    tag: 'deepseek-r1:1.5b',
    family: 'DeepSeek',
    parameterSizeB: 1.5,
    parameterLabel: '1.5B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 1.8,
    contextLength: 32768,
    description: 'Distilled reasoning model on Qwen base, tiny footprint with step-by-step thinking.',
    category: 'reasoning'
  },
  {
    id: 'deepseek-r1:7b',
    name: 'DeepSeek-R1 7B',
    tag: 'deepseek-r1:7b',
    family: 'DeepSeek',
    parameterSizeB: 7.6,
    parameterLabel: '7B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 4.7,
    contextLength: 65536,
    description: 'Top-tier open reasoning model distilled from DeepSeek-R1, state-of-the-art logic.',
    category: 'reasoning'
  },
  {
    id: 'deepseek-r1:8b',
    name: 'DeepSeek-R1 8B',
    tag: 'deepseek-r1:8b',
    family: 'DeepSeek',
    parameterSizeB: 8.0,
    parameterLabel: '8B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 5.0,
    contextLength: 131072,
    description: 'Llama-3.1 distilled DeepSeek-R1 reasoning engine with deep chain-of-thought.',
    category: 'reasoning'
  },
  {
    id: 'deepseek-r1:14b',
    name: 'DeepSeek-R1 14B',
    tag: 'deepseek-r1:14b',
    family: 'DeepSeek',
    parameterSizeB: 14.8,
    parameterLabel: '14B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 9.0,
    contextLength: 65536,
    description: 'Heavyweight reasoning model with Math & Coding mastery, fits in 16GB VRAM.',
    category: 'reasoning'
  },
  {
    id: 'llama3.1:8b',
    name: 'Llama 3.1 8B',
    tag: 'llama3.1:8b',
    family: 'Llama',
    parameterSizeB: 8.0,
    parameterLabel: '8B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 4.7,
    contextLength: 131072,
    description: 'The standard modern workhorse for general language tasks and tool use.',
    category: 'general'
  },
  {
    id: 'llama3.3:70b',
    name: 'Llama 3.3 70B',
    tag: 'llama3.3:70b',
    family: 'Llama',
    parameterSizeB: 70.0,
    parameterLabel: '70B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 43.0,
    contextLength: 131072,
    description: 'Flagship enterprise-grade model. Matches Llama 3.1 405B capabilities at 70B energy.',
    category: 'large'
  },
  {
    id: 'qwen2.5:7b',
    name: 'Qwen 2.5 7B',
    tag: 'qwen2.5:7b',
    family: 'Qwen',
    parameterSizeB: 7.6,
    parameterLabel: '7.6B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 4.7,
    contextLength: 32768,
    description: 'Exceptional multilingual and coding performance from Alibaba Cloud.',
    category: 'general'
  },
  {
    id: 'qwen2.5-coder:7b',
    name: 'Qwen 2.5 Coder 7B',
    tag: 'qwen2.5-coder:7b',
    family: 'Qwen',
    parameterSizeB: 7.6,
    parameterLabel: '7.6B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 4.7,
    contextLength: 32768,
    description: 'Specialized code generation & refactoring model with high token velocity.',
    category: 'code'
  },
  {
    id: 'mistral:7b',
    name: 'Mistral 7B (v0.3)',
    tag: 'mistral:7b',
    family: 'Mistral',
    parameterSizeB: 7.2,
    parameterLabel: '7.2B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 4.1,
    contextLength: 32768,
    description: 'Classic high-efficiency sliding-window attention model by Mistral AI.',
    category: 'general'
  },
  {
    id: 'gemma2:9b',
    name: 'Gemma 2 9B',
    tag: 'gemma2:9b',
    family: 'Gemma',
    parameterSizeB: 9.2,
    parameterLabel: '9.2B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 5.4,
    contextLength: 8192,
    description: 'Google DeepMind open model with alternating local-global attention layers.',
    category: 'general'
  },
  {
    id: 'phi4:14b',
    name: 'Phi-4 14B',
    tag: 'phi4:14b',
    family: 'Phi',
    parameterSizeB: 14.0,
    parameterLabel: '14B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 9.1,
    contextLength: 16384,
    description: 'Microsoft synthetic data champion, high mathematical and scientific density.',
    category: 'reasoning'
  },
  {
    id: 'qwen3.5:4b',
    name: 'Qwen 3.5 4B',
    tag: 'qwen3.5:4b',
    family: 'Qwen',
    parameterSizeB: 4.0,
    parameterLabel: '4B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 2.7,
    contextLength: 32768,
    description: 'Compact text/coding Qwen 3.5 4B model with strong structured reasoning and Python code generation.',
    category: 'small'
  },
  {
    id: 'qwen3-vl:8b',
    name: 'Qwen3-VL 8B',
    tag: 'qwen3-vl:8b',
    family: 'Qwen',
    parameterSizeB: 8.8,
    parameterLabel: '8B (VL)',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 5.5,
    contextLength: 32768,
    description: 'Vision-Language 8B Qwen3 model tested to compare text+vision overhead vs compact text-only SLMs on BIF graphs.',
    category: 'general'
  },
  {
    id: 'nemotron-3-nano:4b',
    name: 'Nemotron 3 Nano 4B',
    tag: 'nemotron-3-nano:4b',
    family: 'Nemotron',
    parameterSizeB: 4.0,
    parameterLabel: '4B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 2.8,
    contextLength: 32768,
    description: 'Compact NVIDIA Nemotron 3 Nano 4B local reasoning SLM for low-energy causal tool benchmarks.',
    category: 'reasoning'
  },
  {
    id: 'qwen3:14b',
    name: 'Qwen 3 14B',
    tag: 'qwen3:14b',
    family: 'Qwen',
    parameterSizeB: 14.8,
    parameterLabel: '14B',
    defaultQuantization: 'Q4_K_M',
    memorySizeGB: 9.3,
    contextLength: 40960,
    description: '14.8B Qwen 3 reasoning and coding model for high-accuracy local baseline comparison.',
    category: 'reasoning'
  }
];

interface CloudCatalogSeed {
  idPrefix?: 'cloud' | 'ecologits-sim';
  provider: NonNullable<OllamaModelInfo['cloudProviderId']>;
  modelId: string;
  name: string;
  family: string;
  parameterSizeB: number;
  activeParametersB?: number;
  parameterLabel: string;
  quantization?: string;
  contextLength?: number;
  description: string;
  capability?: OllamaModelInfo['cloudCapability'];
  architectureType?: OllamaModelInfo['ecoLogitsArchitectureType'];
  architectureKnown?: boolean;
  isParameterCountEstimated?: boolean;
  isEcoLogitsSimulation?: boolean;
  isDeprecatedHeuristicOnly?: boolean;
}

function buildCloudCatalogEntry(seed: CloudCatalogSeed): OllamaModelInfo {
  const prefix = seed.idPrefix || (seed.isEcoLogitsSimulation ? 'ecologits-sim' : 'cloud');
  const activeB = seed.activeParametersB ?? seed.parameterSizeB;
  return {
    id: `${prefix}:${seed.provider}:${seed.modelId}`,
    name: seed.name,
    tag: seed.modelId,
    family: seed.family,
    parameterSizeB: seed.parameterSizeB,
    activeParametersB: activeB,
    parameterLabel: seed.parameterLabel,
    defaultQuantization: seed.quantization || 'Cloud Managed',
    memorySizeGB: seed.architectureKnown && seed.parameterSizeB > 0 ? Number((seed.parameterSizeB * 2).toFixed(1)) : 0,
    contextLength: seed.contextLength ?? 128000,
    description: seed.description,
    category: 'cloud',
    isCloud: true,
    cloudProviderId: seed.provider,
    cloudModelId: seed.modelId,
    cloudCapability: seed.capability || 'chat_completions',
    ecoLogitsArchitectureType: seed.architectureType || 'dense',
    isEcoLogitsSimulation: Boolean(seed.isEcoLogitsSimulation),
    architectureKnown: Boolean(seed.architectureKnown),
    isParameterCountEstimated: seed.isParameterCountEstimated ?? !seed.architectureKnown,
    isDeprecatedHeuristicOnly: Boolean(seed.isDeprecatedHeuristicOnly)
  };
}

export const CLOUD_MODELS: OllamaModelInfo[] = [
  // Google Gemini (EcoLogits Native)
  buildCloudCatalogEntry({
    provider: 'gemini',
    modelId: 'gemini-2.5-flash',
    name: 'Google Gemini 2.5 Flash',
    family: 'Google Gemini',
    parameterSizeB: 0,
    activeParametersB: 18,
    parameterLabel: 'EcoLogits Profile (Proprietary)',
    contextLength: 1048576,
    description: 'Google Gemini 2.5 Flash via server proxy (GEMINI_API_KEY). Listed in EcoLogits models.json.'
  }),
  buildCloudCatalogEntry({
    provider: 'gemini',
    modelId: 'gemini-2.5-pro',
    name: 'Google Gemini 2.5 Pro',
    family: 'Google Gemini',
    parameterSizeB: 0,
    activeParametersB: 45,
    parameterLabel: 'EcoLogits Profile (Proprietary)',
    contextLength: 1048576,
    description: 'Google Gemini 2.5 Pro via server proxy (GEMINI_API_KEY). Listed in EcoLogits models.json.'
  }),
  buildCloudCatalogEntry({
    provider: 'gemini',
    modelId: 'gemini-2.0-flash',
    name: 'Google Gemini 2.0 Flash',
    family: 'Google Gemini',
    parameterSizeB: 0,
    activeParametersB: 15,
    parameterLabel: 'EcoLogits Profile (Proprietary)',
    contextLength: 1048576,
    description: 'Google Gemini 2.0 Flash via server proxy (GEMINI_API_KEY).'
  }),
  buildCloudCatalogEntry({
    provider: 'gemini',
    modelId: 'gemini-4-hydrogen',
    name: 'Google Gemini 4 Hydrogen',
    family: 'Google Gemini',
    parameterSizeB: 0,
    activeParametersB: 24,
    parameterLabel: 'Proprietary (Unverified Spec)',
    contextLength: 1048576,
    description: 'Google Gemini (GenAI) model routed via server-side /api/cloud/generate proxy.'
  }),
  buildCloudCatalogEntry({
    provider: 'gemini',
    modelId: 'gemini-3.1-flash-lite',
    name: 'Google Gemini 3.1 Flash Lite',
    family: 'Google Gemini',
    parameterSizeB: 0,
    activeParametersB: 10,
    parameterLabel: 'Proprietary (Unverified Spec)',
    contextLength: 1048576,
    description: 'High-throughput Google Gemini model via server proxy.'
  }),

  // Groq Cloud (OpenAI-compat proxy + Tier 2 Roofline / LiteLLM EcoLogits)
  buildCloudCatalogEntry({
    provider: 'groq',
    modelId: 'llama-3.3-70b-versatile',
    name: 'Groq Llama 3.3 70B Versatile',
    family: 'Groq Cloud',
    parameterSizeB: 70.6,
    activeParametersB: 70.6,
    parameterLabel: '70.6B (Roofline Verified)',
    quantization: 'BF16/LPU',
    contextLength: 131072,
    description: 'Llama 3.3 70B served on Groq via server proxy (GROQ_API_KEY). Coupled with Tier 2 Roofline / EcoLogits.',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    provider: 'groq',
    modelId: 'llama-3.1-8b-instant',
    name: 'Groq Llama 3.1 8B Instant',
    family: 'Groq Cloud',
    parameterSizeB: 8.03,
    activeParametersB: 8.03,
    parameterLabel: '8.0B (Roofline Verified)',
    quantization: 'BF16/LPU',
    contextLength: 131072,
    description: 'Llama 3.1 8B served on Groq via server proxy (GROQ_API_KEY). Coupled with Tier 2 Roofline / EcoLogits.',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    provider: 'groq',
    modelId: 'mixtral-8x7b-32768',
    name: 'Groq Mixtral 8x7B MoE',
    family: 'Groq Cloud',
    parameterSizeB: 46.7,
    activeParametersB: 12.9,
    parameterLabel: '46.7B / 12.9B active (MoE Verified)',
    quantization: 'BF16/LPU',
    contextLength: 32768,
    description: 'Mixtral 8x7B Sparse MoE served on Groq (GROQ_API_KEY). Roofline MoE-aware Tier 2 verified.',
    architectureType: 'moe',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    provider: 'groq',
    modelId: 'gemma2-9b-it',
    name: 'Groq Gemma 2 9B IT',
    family: 'Groq Cloud',
    parameterSizeB: 9.2,
    activeParametersB: 9.2,
    parameterLabel: '9.2B Dense',
    quantization: 'BF16/LPU',
    contextLength: 8192,
    description: 'Gemma 2 9B IT served on Groq via server proxy (GROQ_API_KEY).'
  }),

  // NVIDIA NIM (integrate.api.nvidia.com)
  buildCloudCatalogEntry({
    provider: 'nvidia',
    modelId: 'thinkingmachines/inkling-2-small',
    name: 'NVIDIA NIM -> ThinkingMachines Inkling 2 Small',
    family: 'NVIDIA NIM',
    parameterSizeB: 8.0,
    activeParametersB: 8.0,
    parameterLabel: 'Small NIM Profile',
    quantization: 'BF16/Cloud',
    contextLength: 131072,
    description: 'ThinkingMachines Inkling 2 Small served via NVIDIA NIM (NVIDIA_API_KEY).'
  }),
  buildCloudCatalogEntry({
    provider: 'nvidia',
    modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    name: 'NVIDIA NIM -> Nemotron 3.5 Super VL (120B / 12B active MoE)',
    family: 'NVIDIA NIM',
    parameterSizeB: 120.0,
    activeParametersB: 12.0,
    parameterLabel: '120B / 12B active (MoE)',
    quantization: 'FP8/Cloud',
    contextLength: 131072,
    description: 'NVIDIA Nemotron 3.5 Super VL MoE (120B total / 12B active) served via NVIDIA NIM (NVIDIA_API_KEY).',
    architectureType: 'moe',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    provider: 'nvidia',
    modelId: 'mistralai/mistral-large-4-1t-a52b',
    name: 'NVIDIA NIM -> Mistral Large 4 (1T / 52B active MoE)',
    family: 'NVIDIA NIM',
    parameterSizeB: 1000.0,
    activeParametersB: 52.0,
    parameterLabel: '1T / 52B active (MoE)',
    quantization: 'FP8/Cloud',
    contextLength: 131072,
    description: 'Mistral Large 4 MoE (1T total / 52B active) served via NVIDIA NIM (NVIDIA_API_KEY).',
    architectureType: 'moe',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),

  // OpenRouter (Unified proxy + Tier 2 Roofline / LiteLLM EcoLogits)
  buildCloudCatalogEntry({
    provider: 'openrouter',
    modelId: 'nvidia/nemotron-3.5-super-vl:free',
    name: 'OpenRouter NVIDIA Nemotron 3.5 Super VL (Free)',
    family: 'OpenRouter',
    parameterSizeB: 49.0,
    activeParametersB: 49.0,
    parameterLabel: '49B Super VL (Free)',
    quantization: 'BF16/Cloud',
    contextLength: 131072,
    description: 'NVIDIA Nemotron 3.5 Super VL free tier via OpenRouter (OPENROUTER_API_KEY).'
  }),
  buildCloudCatalogEntry({
    provider: 'openrouter',
    modelId: 'meta-llama/llama-3.3-70b-instruct:free',
    name: 'OpenRouter Llama 3.3 70B (Free)',
    family: 'OpenRouter',
    parameterSizeB: 70.6,
    activeParametersB: 70.6,
    parameterLabel: '70.6B (Roofline Verified)',
    quantization: 'BF16/Cloud',
    contextLength: 131072,
    description: 'OpenRouter Llama 3.3 70B Instruct free tier (OPENROUTER_API_KEY). Roofline Tier 2 verified.',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    provider: 'openrouter',
    modelId: 'meta-llama/llama-3.1-8b-instruct:free',
    name: 'OpenRouter Llama 3.1 8B (Free)',
    family: 'OpenRouter',
    parameterSizeB: 8.03,
    activeParametersB: 8.03,
    parameterLabel: '8.0B (Roofline Verified)',
    quantization: 'BF16/Cloud',
    contextLength: 131072,
    description: 'OpenRouter Llama 3.1 8B Instruct free tier (OPENROUTER_API_KEY). Roofline Tier 2 verified.',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    provider: 'openrouter',
    modelId: 'qwen/qwen-2.5-7b-instruct:free',
    name: 'OpenRouter Qwen 2.5 7B (Free)',
    family: 'OpenRouter',
    parameterSizeB: 7.62,
    activeParametersB: 7.62,
    parameterLabel: '7.6B (Roofline Verified)',
    quantization: 'BF16/Cloud',
    contextLength: 32768,
    description: 'OpenRouter Qwen 2.5 7B Instruct free tier (OPENROUTER_API_KEY). Roofline Tier 2 verified.',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    provider: 'openrouter',
    modelId: 'deepseek/deepseek-chat',
    name: 'OpenRouter DeepSeek-V3 Chat',
    family: 'OpenRouter',
    parameterSizeB: 671.0,
    activeParametersB: 37.0,
    parameterLabel: '671B / 37B active (MoE Verified)',
    quantization: 'FP8/Cloud',
    contextLength: 128000,
    description: 'DeepSeek-V3 MoE via OpenRouter (OPENROUTER_API_KEY). Roofline MoE-aware Tier 2 verified.',
    architectureType: 'moe',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    provider: 'openrouter',
    modelId: 'openai/gpt-4o-mini',
    name: 'OpenRouter -> OpenAI GPT-4o mini',
    family: 'OpenRouter',
    parameterSizeB: 0,
    activeParametersB: 8,
    parameterLabel: 'EcoLogits Profile via OpenRouter',
    contextLength: 128000,
    description: 'GPT-4o mini routed through OpenRouter (OPENROUTER_API_KEY) with EcoLogits coupling.'
  }),
  buildCloudCatalogEntry({
    provider: 'openrouter',
    modelId: 'anthropic/claude-3.5-sonnet',
    name: 'OpenRouter -> Claude 3.5 Sonnet',
    family: 'OpenRouter',
    parameterSizeB: 0,
    activeParametersB: 40,
    parameterLabel: 'EcoLogits Profile via OpenRouter',
    contextLength: 200000,
    description: 'Claude 3.5 Sonnet routed through OpenRouter (OPENROUTER_API_KEY) with EcoLogits coupling.'
  }),

  // OpenAI (EcoLogits Native models.json)
  buildCloudCatalogEntry({
    provider: 'openai',
    modelId: 'gpt-4o-mini',
    name: 'OpenAI GPT-4o mini',
    family: 'OpenAI',
    parameterSizeB: 0,
    activeParametersB: 8,
    parameterLabel: 'Proprietary (EcoLogits Profile)',
    contextLength: 128000,
    description: 'OpenAI GPT-4o mini via server proxy (OPENAI_API_KEY). Cataloged in EcoLogits models.json.'
  }),
  buildCloudCatalogEntry({
    provider: 'openai',
    modelId: 'gpt-4o',
    name: 'OpenAI GPT-4o',
    family: 'OpenAI',
    parameterSizeB: 0,
    activeParametersB: 44,
    parameterLabel: 'Proprietary (EcoLogits Profile)',
    contextLength: 128000,
    description: 'OpenAI GPT-4o via server proxy (OPENAI_API_KEY). Cataloged in EcoLogits models.json.',
    architectureType: 'moe'
  }),
  buildCloudCatalogEntry({
    provider: 'openai',
    modelId: 'gpt-4.1-mini',
    name: 'OpenAI GPT-4.1 mini',
    family: 'OpenAI',
    parameterSizeB: 0,
    activeParametersB: 12,
    parameterLabel: 'Proprietary (EcoLogits Profile)',
    contextLength: 1000000,
    description: 'OpenAI GPT-4.1 mini via server proxy (OPENAI_API_KEY).'
  }),
  buildCloudCatalogEntry({
    provider: 'openai',
    modelId: 'o3-mini',
    name: 'OpenAI o3-mini',
    family: 'OpenAI',
    parameterSizeB: 0,
    activeParametersB: 20,
    parameterLabel: 'Proprietary Reasoning (EcoLogits)',
    contextLength: 200000,
    description: 'OpenAI o3-mini reasoning model via server proxy (OPENAI_API_KEY).'
  }),

  // Anthropic (EcoLogits Native models.json)
  buildCloudCatalogEntry({
    provider: 'anthropic',
    modelId: 'claude-3-5-haiku-20241022',
    name: 'Anthropic Claude 3.5 Haiku',
    family: 'Anthropic',
    parameterSizeB: 0,
    activeParametersB: 10,
    parameterLabel: 'Proprietary (EcoLogits Profile)',
    contextLength: 200000,
    description: 'Anthropic Claude 3.5 Haiku via server proxy (ANTHROPIC_API_KEY).'
  }),
  buildCloudCatalogEntry({
    provider: 'anthropic',
    modelId: 'claude-3-5-sonnet-20241022',
    name: 'Anthropic Claude 3.5 Sonnet',
    family: 'Anthropic',
    parameterSizeB: 0,
    activeParametersB: 40,
    parameterLabel: 'Proprietary (EcoLogits Profile)',
    contextLength: 200000,
    description: 'Anthropic Claude 3.5 Sonnet via server proxy (ANTHROPIC_API_KEY).'
  }),
  buildCloudCatalogEntry({
    provider: 'anthropic',
    modelId: 'claude-sonnet-4-20250514',
    name: 'Anthropic Claude Sonnet 4',
    family: 'Anthropic',
    parameterSizeB: 0,
    activeParametersB: 48,
    parameterLabel: 'Proprietary (EcoLogits Profile)',
    contextLength: 200000,
    description: 'Anthropic Claude Sonnet 4 via server proxy (ANTHROPIC_API_KEY).'
  }),

  // Mistral AI (EcoLogits Native models.json)
  buildCloudCatalogEntry({
    provider: 'mistral',
    modelId: 'mistral-small-latest',
    name: 'Mistral Small Latest',
    family: 'Mistral AI',
    parameterSizeB: 0,
    activeParametersB: 22,
    parameterLabel: 'Rolling Alias (EcoLogits Profile)',
    contextLength: 32768,
    description: 'Mistral AI EU cloud inference via server proxy (MISTRAL_API_KEY).'
  }),
  buildCloudCatalogEntry({
    provider: 'mistral',
    modelId: 'mistral-large-latest',
    name: 'Mistral Large Latest',
    family: 'Mistral AI',
    parameterSizeB: 123,
    activeParametersB: 123,
    parameterLabel: '123B (EcoLogits Profile)',
    contextLength: 128000,
    description: 'Mistral Large flagship model via server proxy (MISTRAL_API_KEY).'
  }),
  buildCloudCatalogEntry({
    provider: 'mistral',
    modelId: 'open-mixtral-8x7b',
    name: 'Mistral Open Mixtral 8x7B',
    family: 'Mistral AI',
    parameterSizeB: 46.7,
    activeParametersB: 12.9,
    parameterLabel: '46.7B / 12.9B active (MoE Verified)',
    quantization: 'BF16/Cloud',
    contextLength: 32768,
    description: 'Open-weight Mixtral 8x7B via Mistral API (MISTRAL_API_KEY). Roofline MoE-aware Tier 2 verified.',
    architectureType: 'moe',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),

  // Cohere (EcoLogits Native models.json)
  buildCloudCatalogEntry({
    provider: 'cohere',
    modelId: 'command-a-03-2025',
    name: 'Cohere Command A',
    family: 'Cohere',
    parameterSizeB: 111,
    activeParametersB: 111,
    parameterLabel: '111B (EcoLogits Profile)',
    contextLength: 256000,
    description: 'Cohere Command A via server proxy (COHERE_API_KEY).'
  }),
  buildCloudCatalogEntry({
    provider: 'cohere',
    modelId: 'command-r-plus',
    name: 'Cohere Command R+',
    family: 'Cohere',
    parameterSizeB: 104,
    activeParametersB: 104,
    parameterLabel: '104B (EcoLogits Profile)',
    contextLength: 128000,
    description: 'Cohere Command R+ via server proxy (COHERE_API_KEY).'
  }),
  buildCloudCatalogEntry({
    provider: 'cohere',
    modelId: 'command-r7b-12-2024',
    name: 'Cohere Command R7B',
    family: 'Cohere',
    parameterSizeB: 8,
    activeParametersB: 8,
    parameterLabel: '8B (EcoLogits Profile)',
    contextLength: 128000,
    description: 'Cohere compact Command R7B via server proxy (COHERE_API_KEY).'
  }),

  // Hugging Face Hub (EcoLogits Native + Roofline Verified)
  buildCloudCatalogEntry({
    provider: 'huggingface',
    modelId: 'meta-llama/Llama-3.3-70B-Instruct',
    name: 'Hugging Face Llama 3.3 70B',
    family: 'Hugging Face Hub',
    parameterSizeB: 70.6,
    activeParametersB: 70.6,
    parameterLabel: '70.6B (Llama-3.3 Verified)',
    quantization: 'BF16/Hub',
    contextLength: 131072,
    description: 'Open-weight Llama 3.3 70B Instruct via Hugging Face Hub router (HF_TOKEN). Architecture verified for Roofline analysis.',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    provider: 'huggingface',
    modelId: 'meta-llama/Llama-3.1-8B-Instruct',
    name: 'Hugging Face Llama 3.1 8B',
    family: 'Hugging Face Hub',
    parameterSizeB: 8.03,
    activeParametersB: 8.03,
    parameterLabel: '8.0B (Llama-3.1 Verified)',
    quantization: 'BF16/Hub',
    contextLength: 131072,
    description: 'Open-weight Llama 3.1 8B Instruct via Hugging Face Hub router (HF_TOKEN). Architecture verified for Roofline analysis.',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    provider: 'huggingface',
    modelId: 'Qwen/Qwen2.5-7B-Instruct',
    name: 'Hugging Face Qwen 2.5 7B',
    family: 'Hugging Face Hub',
    parameterSizeB: 7.62,
    activeParametersB: 7.62,
    parameterLabel: '7.6B (Qwen2.5 Verified)',
    quantization: 'BF16/Hub',
    contextLength: 32768,
    description: 'Open-weight Qwen 2.5 7B Instruct via Hugging Face Hub router (HF_TOKEN). Architecture verified for Roofline analysis.',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    provider: 'huggingface',
    modelId: 'mistralai/Mixtral-8x7B-Instruct-v0.1',
    name: 'Hugging Face Mixtral 8x7B MoE',
    family: 'Hugging Face Hub',
    parameterSizeB: 46.7,
    activeParametersB: 12.9,
    parameterLabel: '46.7B / 12.9B active (MoE Verified)',
    quantization: 'BF16/Hub',
    contextLength: 32768,
    description: 'Open-weight Mixtral 8x7B via Hugging Face Hub router (HF_TOKEN). Roofline MoE-aware Tier 2 verified.',
    architectureType: 'moe',
    architectureKnown: true,
    isParameterCountEstimated: false
  }),

  // Azure OpenAI & LiteLLM Gateway (EcoLogits Native)
  buildCloudCatalogEntry({
    provider: 'azure_openai',
    modelId: 'gpt-4o-mini',
    name: 'Azure OpenAI GPT-4o mini',
    family: 'Azure OpenAI',
    parameterSizeB: 0,
    activeParametersB: 8,
    parameterLabel: 'Proprietary (EcoLogits Profile)',
    contextLength: 128000,
    description: 'Microsoft Azure OpenAI deployment via server proxy (AZURE_OPENAI_API_KEY + AZURE_OPENAI_ENDPOINT).'
  }),
  buildCloudCatalogEntry({
    provider: 'litellm',
    modelId: 'openai/gpt-4o-mini',
    name: 'LiteLLM Proxy Gateway',
    family: 'LiteLLM',
    parameterSizeB: 0,
    activeParametersB: 8,
    parameterLabel: 'Gateway (EcoLogits Proxy)',
    contextLength: 128000,
    description: 'Unified LiteLLM server proxy gateway (LITELLM_API_KEY + LITELLM_BASE_URL).'
  })
];

/**
 * Explicit EcoLogits Parametric Simulation Catalog (sourced from mlco2/ecologits models.json).
 * Never executes external API calls; runs strictly in analytical simulation mode (`cloud_simulator`).
 */
export const ECOLOGITS_SIMULATION_MODELS: OllamaModelInfo[] = [
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'openai',
    modelId: 'gpt-4o-mini',
    name: 'GPT-4o mini [Simulazione EcoLogits]',
    family: 'EcoLogits Sim • OpenAI',
    parameterSizeB: 8,
    activeParametersB: 8,
    parameterLabel: '~8B est. (EcoLogits models.json)',
    description: 'Simulazione analitica EcoLogits basata sul catalogo models.json (nessuna chiamata API live).',
    isEcoLogitsSimulation: true,
    isParameterCountEstimated: true
  }),
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'openai',
    modelId: 'gpt-4o',
    name: 'GPT-4o [Simulazione EcoLogits]',
    family: 'EcoLogits Sim • OpenAI',
    parameterSizeB: 200,
    activeParametersB: 44,
    parameterLabel: '~200B / ~44B active MoE (EcoLogits)',
    architectureType: 'moe',
    description: 'Simulazione analitica EcoLogits basata su profilo MoE di models.json (nessuna chiamata API live).',
    isEcoLogitsSimulation: true,
    isParameterCountEstimated: true
  }),
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'anthropic',
    modelId: 'claude-3-5-sonnet-20241022',
    name: 'Claude 3.5 Sonnet [Simulazione EcoLogits]',
    family: 'EcoLogits Sim • Anthropic',
    parameterSizeB: 175,
    activeParametersB: 40,
    parameterLabel: 'EcoLogits models.json Profile',
    description: 'Simulazione analitica EcoLogits per Anthropic Claude 3.5 Sonnet (nessuna chiamata API live).',
    isEcoLogitsSimulation: true,
    isParameterCountEstimated: true
  }),
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'anthropic',
    modelId: 'claude-3-5-haiku-20241022',
    name: 'Claude 3.5 Haiku [Simulazione EcoLogits]',
    family: 'EcoLogits Sim • Anthropic',
    parameterSizeB: 20,
    activeParametersB: 10,
    parameterLabel: 'EcoLogits models.json Profile',
    description: 'Simulazione analitica EcoLogits per Anthropic Claude 3.5 Haiku (nessuna chiamata API live).',
    isEcoLogitsSimulation: true,
    isParameterCountEstimated: true
  }),
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'gemini',
    modelId: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash [Simulazione EcoLogits]',
    family: 'EcoLogits Sim • Google',
    parameterSizeB: 30,
    activeParametersB: 18,
    parameterLabel: 'EcoLogits models.json Profile',
    description: 'Simulazione analitica EcoLogits per Google Gemini 2.5 Flash (nessuna chiamata API live).',
    isEcoLogitsSimulation: true,
    isParameterCountEstimated: true
  }),
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'mistral',
    modelId: 'mistral-large-latest',
    name: 'Mistral Large [Simulazione EcoLogits]',
    family: 'EcoLogits Sim • Mistral AI',
    parameterSizeB: 123,
    activeParametersB: 123,
    parameterLabel: '123B Dense (EcoLogits models.json)',
    description: 'Simulazione analitica EcoLogits per Mistral Large (nessuna chiamata API live).',
    isEcoLogitsSimulation: true,
    isParameterCountEstimated: true
  }),
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'huggingface',
    modelId: 'meta-llama/Llama-3.3-70B-Instruct',
    name: 'Llama 3.3 70B [Simulazione EcoLogits / Roofline]',
    family: 'EcoLogits Sim • Meta/HF',
    parameterSizeB: 70.6,
    activeParametersB: 70.6,
    parameterLabel: '70.6B Dense (Verified)',
    description: 'Simulazione analitica Tier 2 Roofline + EcoLogits su Llama 3.3 70B (nessuna chiamata API live).',
    architectureKnown: true,
    isEcoLogitsSimulation: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'huggingface',
    modelId: 'mistralai/Mixtral-8x7B-Instruct-v0.1',
    name: 'Mixtral 8x7B MoE [Simulazione EcoLogits / Roofline]',
    family: 'EcoLogits Sim • Mistral/HF',
    parameterSizeB: 46.7,
    activeParametersB: 12.9,
    parameterLabel: '46.7B / 12.9B active (MoE Verified)',
    architectureType: 'moe',
    description: 'Simulazione analitica Tier 2 Roofline + EcoLogits su Mixtral 8x7B MoE (nessuna chiamata API live).',
    architectureKnown: true,
    isEcoLogitsSimulation: true,
    isParameterCountEstimated: false
  }),
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'cohere',
    modelId: 'command-r-plus',
    name: 'Cohere Command R+ [Simulazione EcoLogits]',
    family: 'EcoLogits Sim • Cohere',
    parameterSizeB: 104,
    activeParametersB: 104,
    parameterLabel: '104B (EcoLogits models.json)',
    description: 'Simulazione analitica EcoLogits per Cohere Command R+ (nessuna chiamata API live).',
    isEcoLogitsSimulation: true,
    isParameterCountEstimated: true
  }),
  // Video Impacts (EcoLogits C5 analytical-only placeholders; fail-closed unless verified EcoLogits backend available)
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'bytedance',
    modelId: 'seedance-1.0-lite',
    name: 'ByteDance Seedance 1.0 Lite [Video C5 — EcoLogits]',
    family: 'EcoLogits Video • ByteDance',
    parameterSizeB: 0,
    activeParametersB: 0,
    parameterLabel: 'DiT Video (video_impacts)',
    contextLength: 4096,
    description: 'Modello video EcoLogits video_impacts (C5 analitico — UNAVAILABLE senza backend EcoLogits video).',
    capability: 'video_impacts',
    architectureType: 'video_dit',
    isEcoLogitsSimulation: true,
    isDeprecatedHeuristicOnly: true
  }),
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'kling_ai',
    modelId: 'kling-1.6',
    name: 'Kling AI 1.6 [Video C5 — EcoLogits]',
    family: 'EcoLogits Video • Kling AI',
    parameterSizeB: 0,
    activeParametersB: 0,
    parameterLabel: 'DiT Video (video_impacts)',
    contextLength: 4096,
    description: 'Modello video EcoLogits video_impacts (C5 analitico — UNAVAILABLE senza backend EcoLogits video).',
    capability: 'video_impacts',
    architectureType: 'video_dit',
    isEcoLogitsSimulation: true,
    isDeprecatedHeuristicOnly: true
  }),
  buildCloudCatalogEntry({
    idPrefix: 'ecologits-sim',
    provider: 'runway',
    modelId: 'gen-4-turbo',
    name: 'Runway Gen-4 Turbo [Video C5 — EcoLogits]',
    family: 'EcoLogits Video • Runway',
    parameterSizeB: 0,
    activeParametersB: 0,
    parameterLabel: 'DiT Video (video_impacts)',
    contextLength: 4096,
    description: 'Modello video EcoLogits video_impacts (C5 analitico — UNAVAILABLE senza backend EcoLogits video).',
    capability: 'video_impacts',
    architectureType: 'video_dit',
    isEcoLogitsSimulation: true,
    isDeprecatedHeuristicOnly: true
  })
];

export const ALL_CLOUD_CATALOG_MODELS: OllamaModelInfo[] = [
  ...CLOUD_MODELS,
  ...ECOLOGITS_SIMULATION_MODELS
];

export const DEFAULT_TEST_SUITES: TestSchemaSuite[] = [
  {
    id: 'suite-ghda-core',
    name: 'Metrology Core (4 Tasks)',
    description: 'Default paired evaluation suite covering code synthesis, Bayesian logic, sustainability synthesis, and strict JSON extraction.',
    createdAtUtc: '2026-01-01T00:00:00Z',
    tasks: [
      {
        id: 'code-gen',
        category: 'Code Generation',
        categoryIt: 'Generazione Codice',
        name: 'QuickSort / Energy Func in Python',
        prompt: 'Implement an in-place QuickSort algorithm in Python with detailed comments explaining partition logic and big-O analysis.',
        validationMode: 'regex',
        regexPattern: '(def |return|python)'
      },
      {
        id: 'math-reasoning',
        category: 'Math & Logic',
        categoryIt: 'Logica Matematica',
        name: 'Probability / Reasoning Check',
        prompt: 'Three doors with Monty Hall problem. Formulate Bayesian equation explaining why switching doors yields a 2/3 win probability.',
        validationMode: 'regex',
        regexPattern: '(2/3|probab|Bayes|switch)'
      },
      {
        id: 'summarization',
        category: 'Compression',
        categoryIt: 'Compressione & Sintesi',
        name: 'Executive Summary',
        prompt: 'Summarize the concept of carbon footprint in AI data centers into three actionable principles for software engineers.',
        validationMode: 'non_empty',
        minLength: 60
      },
      {
        id: 'json-extraction',
        category: 'Structured Output',
        categoryIt: 'Dati Strutturati JSON',
        name: 'JSON Spec Parser',
        prompt: 'Respond ONLY with valid JSON containing keys: cpu, gpu, tdp_watts, memory_bandwidth_gbs for an edge AI node.',
        validationMode: 'json_keys',
        requiredJsonKeys: ['cpu', 'gpu', 'tdp_watts', 'memory_bandwidth_gbs']
      }
    ]
  },
  {
    id: 'suite-structured-telemetry',
    name: 'Strict JSON & Schema Contract (3 Tasks)',
    description: 'Validates structured JSON key compliance and exact substring invariants across local and cloud LLMs.',
    createdAtUtc: '2026-01-01T00:00:00Z',
    tasks: [
      {
        id: 'json-energy-audit',
        category: 'Structured Output',
        categoryIt: 'Dati Strutturati JSON',
        name: 'Energy Audit JSON Schema',
        prompt: 'Output strictly valid JSON describing an energy audit with keys: domain, gross_j, baseline_w, status.',
        validationMode: 'json_keys',
        requiredJsonKeys: ['domain', 'gross_j', 'baseline_w', 'status']
      },
      {
        id: 'keyword-zero-clamp',
        category: 'Metrology',
        categoryIt: 'Metrologia',
        name: 'Zero-Clamping Rule Check',
        prompt: 'Explain in two concise sentences why incremental energy E_inc must never be clamped to zero when drift occurs.',
        validationMode: 'substring',
        expectedSubstring: 'drift'
      },
      {
        id: 'json-cloud-isolation',
        category: 'Boundary Rules',
        categoryIt: 'Separazione Domini',
        name: 'Boundary Separation JSON',
        prompt: 'Return JSON with keys local_domain, cloud_domain, network_domain explaining why remote server energy cannot be summed with host RAPL.',
        validationMode: 'json_keys',
        requiredJsonKeys: ['local_domain', 'cloud_domain', 'network_domain']
      }
    ]
  },
  ...STANDARD_BENCHMARK_SUITES
];
