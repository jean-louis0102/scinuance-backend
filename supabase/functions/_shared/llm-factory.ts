import { generateGeminiCompletion } from './adapters/gemini-adapter.ts';
import { generateOpenAICompletion } from './adapters/openai-adapter.ts';
import { generateUniversalCompletion } from './adapters/universal-adapter.ts';

export class LLMFactory {
  
  /**
   * 🧹 RESOLVE KEY (La Solution Propre)
   * Cette méthode détermine si la valeur reçue est une clé API brute ou un nom de variable d'environnement.
   */
  private static resolveKey(keyOrVarName: string): string {
    if (!keyOrVarName) return "";
    
    // 1. Si ça ressemble déjà à une clé brute, on l'utilise directement
    if (keyOrVarName.startsWith("AIza") || keyOrVarName.startsWith("sk-")) {
        return keyOrVarName;
    }

    // 2. Sinon, on suppose que c'est un nom de variable
    const envValue = Deno.env.get(keyOrVarName);
    
    return envValue || keyOrVarName;
  }

  static async generate(
    provider: string, 
    modelId: string, 
    apiKeys: any, 
    systemPrompt: string, 
    userPrompt: string, 
    jsonMode: boolean,
    maxTokens: number = 4000 // ✅ AJOUT CRITIQUE (avec valeur par défaut pour éviter la régression)
  ) {
    
    console.log(`🏭 Factory: Provider=${provider}, Model=${modelId}, MaxTokens=${maxTokens}`);

    // --- 1. GOOGLE (Gemini) ---
    if (provider.toLowerCase() === 'google') {
        const googleKey = this.resolveKey(apiKeys.google);
        
        if (!googleKey) throw new Error("Clé API Google introuvable");
        
        const result = await generateGeminiCompletion(
            modelId || 'gemini-2.0-flash-001', 
            googleKey, 
            systemPrompt, 
            userPrompt, 
            jsonMode,
            maxTokens // ✅ On transmet la limite
        );

        return { text: result.text, usage: result.usage, provider: 'google' };
    }

    // --- 2. OPENAI ---
    if (provider.toLowerCase() === 'openai') {
        const openaiKey = this.resolveKey(apiKeys.openai);
        if (!openaiKey) throw new Error("Clé API OpenAI introuvable");

        const textResponse = await generateOpenAICompletion(
            modelId || 'gpt-4o-mini', 
            openaiKey, 
            systemPrompt, 
            userPrompt, 
            jsonMode,
            maxTokens // ✅ On transmet la limite
        );
        
        const finalContent = typeof textResponse === 'object' ? textResponse.text : textResponse;
        const finalUsage = typeof textResponse === 'object' ? (textResponse.usage || 0) : 0;
        
        return { text: finalContent, usage: finalUsage, provider: 'openai' };
    }

    // --- 3. DEEPSEEK & MISTRAL ---
    if (provider === 'deepseek' || provider === 'mistral') {
        const rawKey = provider === 'deepseek' ? apiKeys.deepseek : apiKeys.mistral;
        const resolvedKey = this.resolveKey(rawKey);
        
        if (!resolvedKey) throw new Error(`Clé API ${provider} manquante`);

        const url = provider === 'deepseek' ? 'https://api.deepseek.com' : 'https://api.mistral.ai/v1';
        const defaultModel = provider === 'deepseek' ? 'deepseek-chat' : 'mistral-small-latest';
        
        const result = await generateUniversalCompletion(
            provider, 
            resolvedKey, 
            modelId || defaultModel, 
            url, systemPrompt, userPrompt, jsonMode,
            maxTokens // ✅ On transmet la limite
        );
        return { ...result, provider };
    }

    throw new Error(`Provider IA non supporté : ${provider}`);
  }
}