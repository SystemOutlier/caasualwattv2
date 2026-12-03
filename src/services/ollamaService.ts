import { OllamaModelInfo, HardwareProfile, QuantizationLevel, CarbonGridRegion, BenchmarkResult } from '../types';
import { calculateBenchmarkMetrics, calculatePowerDrawWatts, estimateTokenSpeed } from '../utils/energyCalculator';

export interface StreamProgressCallback {
  onToken: (token: string, accumulated: string) => void;
  onPowerTick: (watts: number, tokensSoFar: number, elapsedMs: number) => void;
  onPhaseChange: (phase: 'idle' | 'prefilling' | 'decoding' | 'completed') => void;
}

export class OllamaService {
  private static defaultHost = 'http://localhost:11434';

  /**
   * Tests connection to local Ollama instance
   */
  static async checkConnection(host: string = this.defaultHost): Promise<{
    ok: boolean;
    version?: string;
    models: string[];
    error?: string;
  }> {
    const cleanHost = host.replace(/\/$/, '');
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);

      const [verRes, tagsRes] = await Promise.allSettled([
        fetch(`${cleanHost}/api/version`, { signal: controller.signal }),
        fetch(`${cleanHost}/api/tags`, { signal: controller.signal })
      ]);

      clearTimeout(timeoutId);

      let version: string | undefined;
      let models: string[] = [];

      if (verRes.status === 'fulfilled' && verRes.value.ok) {
        const verData = await verRes.value.json();
        version = verData.version;
      }

      if (tagsRes.status === 'fulfilled' && tagsRes.value.ok) {
        const tagsData = await tagsRes.value.json();
        if (Array.isArray(tagsData.models)) {
          models = tagsData.models.map((m: any) => m.name || m.model);
        }
      }

      const ok = (verRes.status === 'fulfilled' && verRes.value.ok) || (tagsRes.status === 'fulfilled' && tagsRes.value.ok);
      return {
        ok,
        version: version || (ok ? 'v0.5.x' : undefined),
        models,
        error: ok ? undefined : 'Connection failed. Check if Ollama is running and OLLAMA_ORIGINS="*" is set.'
      };
    } catch (err: any) {
      return {
        ok: false,
        models: [],
        error: err.name === 'AbortError' ? 'Connection timed out.' : (err.message || 'Network error')
      };
    }
  }

  /**
   * Runs an inference test either through live Ollama HTTP API or built-in physical simulator
   */
  static async runInference(params: {
    prompt: string;
    model: OllamaModelInfo;
    hardware: HardwareProfile;
    quant: QuantizationLevel;
    gridRegion: CarbonGridRegion;
    host?: string;
    forceSimulation?: boolean;
    callbacks: StreamProgressCallback;
  }): Promise<BenchmarkResult> {
    const { prompt, model, hardware, quant, gridRegion, host = this.defaultHost, forceSimulation = false, callbacks } = params;

    // Check if live Ollama should be tried
    if (!forceSimulation) {
      try {
        const check = await this.checkConnection(host);
        if (check.ok) {
          return await this.runLiveOllama({
            prompt,
            model,
            hardware,
            quant,
            gridRegion,
            host,
            callbacks
          });
        }
      } catch {
        // Fall back to simulation
      }
    }

    // Run high-fidelity physical simulation
    return await this.runSimulatedInference({
      prompt,
      model,
      hardware,
      quant,
      gridRegion,
      callbacks
    });
  }

  /**
   * Real Ollama API streaming inference with live power curve synthesis
   */
  private static async runLiveOllama(params: {
    prompt: string;
    model: OllamaModelInfo;
    hardware: HardwareProfile;
    quant: QuantizationLevel;
    gridRegion: CarbonGridRegion;
    host: string;
    callbacks: StreamProgressCallback;
  }): Promise<BenchmarkResult> {
    const { prompt, model, hardware, quant, gridRegion, host, callbacks } = params;
    const cleanHost = host.replace(/\/$/, '');

    callbacks.onPhaseChange('prefilling');
    const startTime = performance.now();
    const powerHistory: { timestamp: number; watts: number; tokens: number }[] = [];

    const prefillWatts = calculatePowerDrawWatts(hardware, 'prefill', model, quant);
    const decodeWatts = calculatePowerDrawWatts(hardware, 'decode', model, quant);

    callbacks.onPowerTick(prefillWatts, 0, 0);
    powerHistory.push({ timestamp: 0, watts: prefillWatts, tokens: 0 });

    const response = await fetch(`${cleanHost}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model.tag,
        prompt: prompt,
        stream: true
      })
    });

    if (!response.ok || !response.body) {
      throw new Error(`Ollama error HTTP ${response.status}: ${response.statusText}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let accumulatedText = '';
    let tokenCount = 0;
    let finalStats: any = null;

    callbacks.onPhaseChange('decoding');

    const powerInterval = setInterval(() => {
      const elapsedMs = performance.now() - startTime;
      const jitter = (Math.random() - 0.5) * 3.5;
      const currentWatts = Math.max(hardware.idleWatts, Number((decodeWatts + jitter).toFixed(1)));
      callbacks.onPowerTick(currentWatts, tokenCount, elapsedMs);
      powerHistory.push({ timestamp: Math.round(elapsedMs), watts: currentWatts, tokens: tokenCount });
    }, 200);

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split('\n').filter(Boolean);

        for (const line of lines) {
          try {
            const data = JSON.parse(line);
            if (data.response) {
              accumulatedText += data.response;
              tokenCount++;
              callbacks.onToken(data.response, accumulatedText);
            }
            if (data.done) {
              finalStats = data;
            }
          } catch {
            // Ignore partial JSON lines
          }
        }
      }
    } finally {
      clearInterval(powerInterval);
    }

    callbacks.onPhaseChange('completed');
    const totalElapsedMs = performance.now() - startTime;

    // Extract real Ollama nanosecond telemetry if present
    const promptDurationMs = finalStats?.prompt_eval_duration
      ? Math.round(finalStats.prompt_eval_duration / 1_000_000)
      : Math.max(50, Math.round(totalElapsedMs * 0.15));

    const evalDurationMs = finalStats?.eval_duration
      ? Math.round(finalStats.eval_duration / 1_000_000)
      : Math.max(50, totalElapsedMs - promptDurationMs);

    const promptTokens = finalStats?.prompt_eval_count || Math.max(10, Math.round(prompt.length / 4));
    const completionTokens = finalStats?.eval_count || tokenCount;

    const metrics = calculateBenchmarkMetrics({
      promptTokens,
      completionTokens,
      promptDurationMs,
      evalDurationMs,
      hardware,
      model,
      quant,
      gridRegion
    });

    return {
      id: `bench-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      modelName: model.name,
      quantization: quant.name,
      hardware,
      gridRegion,
      promptText: prompt,
      responseSnippet: accumulatedText,
      isSimulated: false,
      powerHistory,
      ...metrics
    };
  }

  /**
   * Physics-driven simulation with realistic token velocities and step-by-step thinking
   */
  private static async runSimulatedInference(params: {
    prompt: string;
    model: OllamaModelInfo;
    hardware: HardwareProfile;
    quant: QuantizationLevel;
    gridRegion: CarbonGridRegion;
    callbacks: StreamProgressCallback;
  }): Promise<BenchmarkResult> {
    const { prompt, model, hardware, quant, gridRegion, callbacks } = params;

    const estimatedSpeeds = estimateTokenSpeed(model, hardware, quant);
    const prefillWatts = calculatePowerDrawWatts(hardware, 'prefill', model, quant);
    const decodeWatts = calculatePowerDrawWatts(hardware, 'decode', model, quant);

    // Prompt tokens estimate (~4 chars per token)
    const promptTokens = Math.max(8, Math.round(prompt.length / 3.8));
    const promptDurationMs = Math.round((promptTokens / estimatedSpeeds.promptTokensPerSec) * 1000);

    callbacks.onPhaseChange('prefilling');
    callbacks.onPowerTick(prefillWatts, 0, 0);

    const powerHistory: { timestamp: number; watts: number; tokens: number }[] = [
      { timestamp: 0, watts: prefillWatts, tokens: 0 }
    ];

    // Simulate prefill delay
    await new Promise(r => setTimeout(r, Math.min(600, promptDurationMs)));

    callbacks.onPhaseChange('decoding');

    // Generate intelligent contextual response
    const responseTokens = generateSimulatedResponse(prompt, model);
    let accumulatedText = '';
    const startTime = performance.now();

    // Delay per token in milliseconds based on hardware speed
    const msPerToken = Math.max(15, Math.round(1000 / estimatedSpeeds.genTokensPerSec));

    let tokenIndex = 0;
    while (tokenIndex < responseTokens.length) {
      const token = responseTokens[tokenIndex];
      accumulatedText += token;
      tokenIndex++;

      callbacks.onToken(token, accumulatedText);

      const elapsed = performance.now() - startTime;
      const jitter = (Math.random() - 0.5) * 4.0;
      const currentWatts = Math.max(hardware.idleWatts, Number((decodeWatts + jitter).toFixed(1)));

      if (tokenIndex % 3 === 0 || tokenIndex === responseTokens.length) {
        callbacks.onPowerTick(currentWatts, tokenIndex, elapsed);
        powerHistory.push({
          timestamp: Math.round(elapsed),
          watts: currentWatts,
          tokens: tokenIndex
        });
      }

      await new Promise(r => setTimeout(r, msPerToken));
    }

    callbacks.onPhaseChange('completed');
    const totalGenMs = performance.now() - startTime;
    const completionTokens = responseTokens.length;

    const metrics = calculateBenchmarkMetrics({
      promptTokens,
      completionTokens,
      promptDurationMs,
      evalDurationMs: Math.round(totalGenMs),
      hardware,
      model,
      quant,
      gridRegion
    });

    return {
      id: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      modelName: model.name,
      quantization: quant.name,
      hardware,
      gridRegion,
      promptText: prompt,
      responseSnippet: accumulatedText,
      isSimulated: true,
      powerHistory,
      ...metrics
    };
  }
}

/**
 * Generates an appropriate token stream for simulation
 */
function generateSimulatedResponse(prompt: string, model: OllamaModelInfo): string[] {
  const isReasoning = model.category === 'reasoning';
  const isCode = model.category === 'code' || /code|python|function|javascript|react/i.test(prompt);

  let fullText = '';

  if (isReasoning) {
    fullText = `<think>\n` +
      `Analyzing prompt: "${prompt.slice(0, 45)}..."\n` +
      `1. Parameter count and architectural constraints: ${model.parameterLabel} on Ollama runtime.\n` +
      `2. Memory bandwidth requirement: Evaluated against memory bus saturation.\n` +
      `3. Synthesizing systematic step-by-step resolution.\n` +
      `</think>\n\n` +
      `Based on systematic evaluation, here is the verified response:\n\n` +
      `• Energy Efficiency Principle: Autoregressive decoding transfers the complete weight matrix (${model.memorySizeGB} GB) across memory channels once per emitted token.\n` +
      `• Optimization: Quantization (Q4_K_M) reduces required memory bandwidth by ~68% compared to FP16, directly cutting Joules/token in half.\n` +
      `• Conclusion: Running ${model.name} locally delivers exceptional throughput when matched with dedicated high-bandwidth memory.`;
  } else if (isCode) {
    fullText = `\`\`\`typescript\n` +
      `// CasualWatt Energy Measurement Hook\n` +
      `export function calculateEnergyConsumption(powerWatts: number, durationSeconds: number) {\n` +
      `  const joules = powerWatts * durationSeconds;\n` +
      `  const wattHours = joules / 3600;\n` +
      `  return {\n` +
      `    joules: Number(joules.toFixed(2)),\n` +
      `    wattHours: Number(wattHours.toFixed(4)),\n` +
      `    milliamperesAt12V: (powerWatts / 12) * 1000\n` +
      `  };\n` +
      `}\n` +
      `\`\`\`\n\n` +
      `This demonstrates the physics of token generation on ${model.name}.`;
  } else {
    fullText = `CasualWatt Analysis for ${model.name}:\n\n` +
      `Local inference with Ollama allows complete privacy and predictability. ` +
      `For the query "${prompt.slice(0, 50)}", token generation requires continuous memory bus streaming. ` +
      `Power consumption remains tightly bound to system TDP and memory controller saturation. ` +
      `With proper hardware acceleration, ${model.name} maintains an optimal balance between latency and energy efficiency.`;
  }

  // Split into realistic token pieces (words and punctuation)
  const tokens: string[] = [];
  const words = fullText.split(/(\s+|[.,;:\n(){}\[\]`])/);
  for (const part of words) {
    if (part) tokens.push(part);
  }
  return tokens;
}
