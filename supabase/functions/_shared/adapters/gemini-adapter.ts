export async function generateGeminiCompletion(
  model: string,
  apiKey: string,
  systemPrompt: string,
  userPrompt: string,
  jsonMode: boolean,
  maxTokens: number
): Promise<{ text: string; usage: number }> {
  
  const cleanModel = model.replace('models/', '');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent?key=${apiKey}`;

  // 1. FIX LANGUE (SPÉCIFIQUE À GEMINI)
  // On injecte une directive surpuissante tout en haut du System Prompt.
  // C'est le seul moyen de "casser" l'entêtement de Gemini s'il lit un prompt en français.
  const enforcedSystemPrompt = `[CRITICAL DIRECTIVE: You are a multilingual scientific assistant. You MUST detect the exact language of the USER QUESTION and output your ENTIRE response in that SAME language. Do not default to French unless the question is in French.]\n\n${systemPrompt}`;

  console.log(`🔌 Connecting to Google Model: ${cleanModel} (Limit: ${maxTokens} tokens)`);

  const body: any = {
    contents: [
      {
        role: "user",
        parts: [{ text: userPrompt }]
      }
    ],
    systemInstruction: {
      parts: [{ text: enforcedSystemPrompt }]
    },
    generationConfig: {
      temperature: 0.1, 
      maxOutputTokens: maxTokens, 
    }
  };

  if (jsonMode) {
    body.generationConfig.responseMimeType = "application/json";
  }

  // 2. FIX TIMEOUT (Coupe-circuit anti-crash)
  // On empêche Supabase de crasher violemment la fonction Edge après 30s.
  // Si Google ne répond pas au bout de 25 secondes, on annule proprement la requête.
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 25000); 

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal // Attachement du coupe-circuit
    });
    
    clearTimeout(timeoutId);
    const data = await response.json();

    if (!response.ok) {
      console.error("❌ Google Error Data:", JSON.stringify(data));
      throw new Error(`Google API Error [${response.status}]: ${data.error?.message || 'Unknown error'}`);
    }

    // 3. FIX SÉCURITÉ GEMINI (Filtres médicaux/sensibles)
    // Gemini renvoie souvent un JSON vide s'il a peur du sujet. L'ancien code plantait ici.
    if (!data.candidates || data.candidates.length === 0) {
      if (data.promptFeedback?.blockReason) {
          throw new Error(`Google Safety Block: The prompt was blocked by Google filters (${data.promptFeedback.blockReason}).`);
      }
      throw new Error("Google Empty Response (Possible safety filter).");
    }

    const candidate = data.candidates[0];
    
    // 1. LOG DU MOTIF D'ARRÊT : Pour comprendre pourquoi Gemini s'arrête.
    console.log(`🛑 Gemini Finish Reason: ${candidate.finishReason}`);
    
    // Si Gemini a crashé sans fournir de contenu du tout
    if (candidate.finishReason !== 'STOP' && (!candidate.content || !candidate.content.parts)) {
        throw new Error(`Google stopped generation unexpectedly: ${candidate.finishReason}`);
    }

    // 2. FIX TRONCATURE : On concatène TOUTES les parties de la réponse.
    // Si Gemini a séparé le tableau dans une 2ème partie, on la récupère.
    let fullText = "";
    if (candidate.content && candidate.content.parts) {
        fullText = candidate.content.parts
            .map((p: any) => p.text || '')
            .join('\n');
    } else {
        throw new Error("Google returned empty parts.");
    }

    return { 
      text: fullText, 
      usage: data.usageMetadata?.totalTokenCount || 0 
    };

  } catch (error) {
    clearTimeout(timeoutId); 
    
    if (error.name === 'AbortError') {
      throw new Error("Google Timeout: The model took too long to respond (>25s).");
    }
    throw error;
  }
}