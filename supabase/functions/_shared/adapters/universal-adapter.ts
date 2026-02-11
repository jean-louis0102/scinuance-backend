export async function generateUniversalCompletion(
  providerName: string,
  apiKey: string,
  modelId: string,
  baseUrl: string,
  systemPrompt: string,
  userPrompt: string,
  jsonMode: boolean,
  maxTokens: number
): Promise<{ text: string, usage: number }> {

  console.log(`🌍 Calling ${providerName} (${modelId})...`);

  // --- 🔧 FIX MISTRAL / DEEPSEEK ---
  // On renforce le System Prompt pour forcer un formatage identique à OpenAI
  // Cela évite les [Header: ...] et force l'usage de blockquotes (>)
  const formattingInstruction = `
  
  ### STRICT FORMATTING RULES (MANDATORY):
  1. Use Standard Markdown ONLY.
  2. Main Title must use '#'. Sections must use '##'.
  3. Do NOT use brackets for headers (e.g., NO "[Header: Title]").
  4. The "Direct Answer" or "Synthèse" section MUST be formatted as a blockquote:
     > **Direct Answer:** Your text here...
  5. Never output raw text labels without markdown formatting.
  `;

  // On concatène si on n'est pas en JSON mode (pour ne pas casser l'extraction de mots-clés)
  const effectiveSystemPrompt = jsonMode ? systemPrompt : (systemPrompt + formattingInstruction);

  const messages = [
    { role: "system", content: effectiveSystemPrompt },
    { role: "user", content: userPrompt }
  ];

  const responseFormat = jsonMode ? { type: "json_object" } : undefined;

  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: modelId,
        messages: messages,
        temperature: 0.3,
        max_tokens: maxTokens, 
        response_format: responseFormat,
        stream: false
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`${providerName} Error ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    
    const content = data.choices?.[0]?.message?.content;
    const usage = data.usage?.total_tokens || 0;

    if (!content) throw new Error(`Réponse vide de ${providerName}`);

    return { text: content, usage: usage };

  } catch (error) {
    console.error(`❌ Erreur ${providerName}:`, error);
    throw error;
  }
}