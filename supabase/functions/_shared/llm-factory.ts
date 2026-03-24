import { generateGeminiCompletion } from './adapters/gemini-adapter.ts';
import { generateOpenAICompletion } from './adapters/openai-adapter.ts';
import { generateUniversalCompletion } from './adapters/universal-adapter.ts';
import { AnthropicAdapter } from './adapters/anthropic-adapter.ts';

// ⏳ Fonction utilitaire de pause pour l'Exponential Backoff
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class LLMFactory {
  
  private static resolveKey(keyOrVarName: string): string {
    if (!keyOrVarName) return "";
    if (keyOrVarName.startsWith("AIza") || keyOrVarName.startsWith("sk-")) {
        return keyOrVarName;
    }
    const envValue = Deno.env.get(keyOrVarName);
    return envValue || keyOrVarName;
  }

  private static extractTotalTokens(usageData: any): number {
      if (!usageData) return 0;
      if (typeof usageData === 'number') return Math.round(usageData);
      if (usageData.total_tokens) return Math.round(Number(usageData.total_tokens));
      if (usageData.totalTokenCount) return Math.round(Number(usageData.totalTokenCount));
      return 0;
  }

  /**
   * 🛠️ ISOLATED SUB-FUNCTION: Attempts a single call to a provider
   */
  private static async tryProvider(
    provider: string, 
    modelId: string, 
    apiKeys: any, 
    systemPrompt: string, 
    userPrompt: string, 
    jsonMode: boolean,
    maxTokens: number
  ) {
    if (provider === 'google') {
        const googleKey = this.resolveKey(apiKeys.google);
        if (!googleKey) throw new Error("Missing Google API key");
        const result = await generateGeminiCompletion(modelId || 'gemini-2.0-flash-001', googleKey, systemPrompt, userPrompt, jsonMode, maxTokens);
        return { text: result.text, usage: this.extractTotalTokens(result.usage), provider: 'google' };
    }
    
    if (provider === 'openai') {
        const openaiKey = this.resolveKey(apiKeys.openai);
        if (!openaiKey) throw new Error("Missing OpenAI API key");
        const textResponse = await generateOpenAICompletion(modelId || 'gpt-4o-mini', openaiKey, systemPrompt, userPrompt, jsonMode, maxTokens);
        const finalContent = typeof textResponse === 'object' ? textResponse.text : textResponse;
        const finalUsage = typeof textResponse === 'object' ? textResponse.usage : 0;
        return { text: finalContent, usage: this.extractTotalTokens(finalUsage), provider: 'openai' };
    }

    if (provider === 'deepseek' || provider === 'mistral') {
        const rawKey = provider === 'deepseek' ? apiKeys.deepseek : apiKeys.mistral;
        const resolvedKey = this.resolveKey(rawKey);
        if (!resolvedKey) throw new Error(`Missing ${provider} API key`);
        const url = provider === 'deepseek' ? 'https://api.deepseek.com' : 'https://api.mistral.ai/v1';
        const defaultModel = provider === 'deepseek' ? 'deepseek-chat' : 'mistral-small-latest';
        const result = await generateUniversalCompletion(provider, resolvedKey, modelId || defaultModel, url, systemPrompt, userPrompt, jsonMode, maxTokens);
        return { text: result.text, usage: this.extractTotalTokens(result.usage), provider };
    }

    if (provider === 'anthropic') {
        const anthropicKey = this.resolveKey(apiKeys.anthropic);
        if (!anthropicKey) throw new Error("Missing Anthropic API key");
        
        // Modèle valide issu de la documentation officielle (Models overview)
        const defaultModel = modelId || 'claude-haiku-4-5-20251001'; 
        
        const result = await AnthropicAdapter.generate(userPrompt, systemPrompt, anthropicKey, defaultModel, maxTokens, jsonMode);
        
        return { text: result.content, usage: this.extractTotalTokens(result.tokens.totalTokens), provider: 'anthropic' };
    }

    throw new Error(`Unsupported AI provider: ${provider}`);
  } // <-- C'est cette accolade qui manquait et causait le crash !

  /**
   * 🚀 MAIN FUNCTION: Manages Fallback and Retry logic
   */
  static async generate(
    provider: string, 
    modelId: string, 
    apiKeys: any, 
    systemPrompt: string, 
    userPrompt: string, 
    jsonMode: boolean,
    maxTokens: number = 4000
  ) {
    console.log(`🏭 Initial Factory: Provider=${provider}, Model=${modelId}, MaxTokens=${maxTokens}`);

    const fallbackChains: Record<string, string[]> = {
        'google': ['google', 'openai', 'mistral'],
        'openai': ['openai', 'google', 'mistral'],
        'mistral': ['mistral', 'openai', 'google'],
        'deepseek': ['deepseek', 'openai', 'mistral'],
        'anthropic': ['anthropic', 'openai', 'mistral']
    };

    const currentProvider = provider.toLowerCase();
    const chain = fallbackChains[currentProvider] || [currentProvider];
    const allFallbackErrors: any[] = [];

    for (const currentTry of chain) {
        console.log(`🔄 Attempting with provider: ${currentTry}`);
        const modelToUse = currentTry === currentProvider ? modelId : ''; 
        
        const MAX_RETRIES = 2; 
        let lastError: any;

        for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
            try {
                const result = await this.tryProvider(
                    currentTry, 
                    modelToUse, 
                    apiKeys, 
                    systemPrompt, 
                    userPrompt, 
                    jsonMode, 
                    maxTokens
                );
                
                return { ...result, fallbackErrors: allFallbackErrors }; 
                
            } catch (error: any) {
                lastError = error;
                const errorMessage = error.message || "";
                
                const isRetryable = errorMessage.includes('429') || 
                                    errorMessage.includes('500') || 
                                    errorMessage.includes('503') || 
                                    errorMessage.includes('RESOURCE_EXHAUSTED');

                if (attempt === MAX_RETRIES + 1 || !isRetryable) {
                    break; 
                }

                const waitTimeMs = attempt * 2000;
                console.warn(`⚠️ [LLMFactory] Hoquet réseau détecté avec ${currentTry} (${errorMessage}). Tentative ${attempt}/${MAX_RETRIES} échouée. Attente de ${waitTimeMs}ms...`);
                await delay(waitTimeMs);
            }
        }

        console.error(`❌ Échec définitif avec ${currentTry}:`, lastError?.message);
        allFallbackErrors.push({ provider: currentTry, error: lastError?.message });
    }

    console.error("🚨 All providers in the chain failed.", allFallbackErrors);
    throw new Error(`Critical AI failure. Attempts: ${chain.join(' -> ')}`);
  }
}