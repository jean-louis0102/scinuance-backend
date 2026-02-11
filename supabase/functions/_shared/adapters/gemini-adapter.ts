export async function generateGeminiCompletion(
  model: string,
  apiKey: string,
  systemPrompt: string,
  userPrompt: string,
  jsonMode: boolean,
  maxTokens: number // <--- 1. NOUVEAU PARAMÈTRE OBLIGATOIRE
): Promise<{ text: string; usage: number }> {
  
  // 1. Nettoyage préventif du nom du modèle (au cas où la DB envoie "models/...")
  const cleanModel = model.replace('models/', '');
  
  // 2. URL v1beta + Clé dynamique (venant des Secrets)
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent?key=${apiKey}`;

  console.log(`🔌 Connecting to Google Model: ${cleanModel} (Limit: ${maxTokens} tokens)`);

  const body: any = {
    contents: [
      {
        role: "user",
        parts: [{ text: userPrompt }]
      }
    ],
    // Syntaxe correcte pour Gemini v1beta (camelCase)
    systemInstruction: {
      parts: [{ text: systemPrompt }]
    },
    generationConfig: {
      temperature: 0.1, 
      // ⚠️ 2. UTILISATION DYNAMIQUE DE LA LIMITE
      // Cela permet d'avoir des résumés longs (Admin) ou courts (Mots-clés)
      maxOutputTokens: maxTokens, 
    }
  };

  if (jsonMode) {
    body.generationConfig.responseMimeType = "application/json";
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  const data = await response.json();

  if (!response.ok) {
    console.error("❌ Google Error:", JSON.stringify(data));
    throw new Error(`Google Error [${response.status}]: ${data.error?.message || response.statusText}`);
  }

  if (!data.candidates || data.candidates.length === 0) {
    throw new Error("Google Empty Response");
  }

  return { 
    text: data.candidates[0].content.parts[0].text, 
    usage: data.usageMetadata?.totalTokenCount || 0 
  };
}