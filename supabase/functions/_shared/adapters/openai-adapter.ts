export async function generateOpenAICompletion(
  model: string,
  apiKey: string,
  systemPrompt: string,
  userPrompt: string,
  jsonMode: boolean,
  maxTokens: number // <--- 1. NOUVEAU PARAMÈTRE OBLIGATOIRE
): Promise<{ text: string, usage: number }> {
  
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: model || 'gpt-4o-mini', 
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      response_format: jsonMode ? { type: "json_object" } : undefined,
      temperature: 0.2, 
      // ⚠️ 2. UTILISATION DYNAMIQUE DE LA LIMITE
      // Remplace le 16000 en dur par la valeur calculée (ex: 4000, 8000, etc.)
      max_tokens: maxTokens, 
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI Error ${response.status}: ${errorText}`);
  }

  const data = await response.json();
  
  // Sécurisation contre les réponses vides (rare mais possible)
  if (!data.choices || data.choices.length === 0) {
     throw new Error("OpenAI a renvoyé une réponse vide (choices empty).");
  }

  const content = data.choices[0].message.content;
  const totalTokens = data.usage?.total_tokens || 0;

  return { text: content, usage: totalTokens };
}