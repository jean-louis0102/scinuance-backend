// supabase/functions/_shared/adapters/anthropic-adapter.ts

export class AnthropicAdapter {
  static async generate(
    prompt: string, 
    systemPrompt: string, 
    apiKey: string, 
    model: string = 'claude-3-5-sonnet-latest', 
    maxTokens: number = 1000,
    jsonMode: boolean = false // AJOUT CRITIQUE
  ) {
    
    // Forçage du JSON pour Anthropic s'il est requis par la fonction parente
    let finalSystemPrompt = systemPrompt;
    if (jsonMode) {
      finalSystemPrompt += "\n\nCRITICAL DIRECTIVE: You must output strictly valid JSON format only. Do not wrap the JSON in markdown blocks (e.g., ```json). Start directly with { and end with }.";
    }

    console.log(`[AnthropicAdapter] Envoi vers ${model} | JSON Mode: ${jsonMode}`);

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: model,
        max_tokens: maxTokens,
        system: finalSystemPrompt,
        messages: [
          { role: 'user', content: prompt }
        ]
      })
    });

    if (!response.ok) {
      const errorData = await response.text();
      console.error(`[AnthropicAdapter] Erreur API Brute:`, errorData);
      throw new Error(`Anthropic API Error: ${response.status} - ${errorData}`);
    }

    const data = await response.json();
    const content = data.content[0].text;
    
    const tokens = {
      promptTokens: data.usage.input_tokens,
      completionTokens: data.usage.output_tokens,
      totalTokens: data.usage.input_tokens + data.usage.output_tokens
    };

    return { content, tokens };
  }
}