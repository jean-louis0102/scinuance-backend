import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from '../_shared/cors.ts'
import { LLMFactory } from '../_shared/llm-factory.ts';
import { SearchFactory } from '../_shared/search-factory.ts';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// AGENT "QUESTION SUIVANTE" — Niveau 1 (Chat)
// Même fonction que dans process-question.
// Fail silently : ne bloque jamais le flux principal.
//
// [FIX v2] Paramètre optionnel sessionLanguageContext :
// On injecte les questions utilisateur récentes dans le
// user content pour ancrer la langue de session et éviter
// que le LLM génère des suggestions dans la mauvaise langue.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
async function generateSuggestions(
  question: string,
  language: string,
  promptTemplate: string,
  activeProvider: string,
  activeModel: string,
  apiKeys: Record<string, string>,
  sessionLanguageContext?: string  // [FIX v2] NOUVEAU paramètre optionnel
): Promise<string[]> {
  if (!promptTemplate || promptTemplate.trim() === '') return [];

  try {
    const languageMap: Record<string, string> = {
      'en': 'English', 'fr': 'French', 'es': 'Spanish',
      'de': 'German', 'it': 'Italian', 'pt': 'Portuguese'
    };
    const fullLanguageName = languageMap[language] || 'English';

    const prompt = promptTemplate
      .replace(/\{language\}/g, fullLanguageName)
      .replace(/\{question\}/g, question)
      .replace(/\{keywords\}/g, ''); // pas de keywords dans le chat

    // [FIX v2] Si un contexte de session est fourni, on enrichit le user content
    // pour ancrer la langue réelle de la conversation (évite les suggestions
    // dans une langue différente de celle de l'utilisateur).
    const userContent = sessionLanguageContext
      ? `Session language context (for reference only): ${sessionLanguageContext}\n\nCurrent question: ${question}`
      : question;

    const result = await LLMFactory.generate(
      activeProvider,
      activeModel,
      apiKeys,
      prompt,
      userContent,  // [FIX v2] était implicitement le prompt seul
      true,  // jsonMode
      200    // maxTokens léger
    );

    const clean = result.text.replace(/```[a-zA-Z]*\n?/ig, '').replace(/```/g, '').trim();
    const parsed = JSON.parse(clean);

    if (Array.isArray(parsed?.suggestions)) {
      return parsed.suggestions.slice(0, 3).filter((s: any) => typeof s === 'string');
    }
    return [];

  } catch (e) {
    // ⚠️ Fail silently — les suggestions ne bloquent jamais la réponse chat.
    console.warn('⚠️ generateSuggestions (chat) failed silently:', e);
    return [];
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const { messages, publications, question, language, mode = 'standard', originalKeywords } = await req.json();
    console.log(`📥 Payload received - Mode: ${mode.toUpperCase()}`);
    const userMsgs = (messages || []).filter((m: any) => m.role === 'user').map((m: any) => m.content.substring(0, 60));
    console.log(`[TRACE] language=${JSON.stringify(language)} | question=${(question||'').substring(0,80)} | userMsgs=${JSON.stringify(userMsgs)}`);

    const authHeader = req.headers.get('Authorization');
    
    const supabaseUrl = Deno.env.get('REMOTE_SUPABASE_URL') || Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('REMOTE_SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);
    
    let userId = null;
    const isLocal = supabaseUrl.includes('kong') || supabaseUrl.includes('127.0.0.1');

    if (authHeader) {
        try {
            const { data: { user } } = await supabase.auth.getUser(authHeader.replace('Bearer ', ''));
            if (user) userId = user.id;
        } catch (e) {
            console.warn("⚠️ Token validation failed.");
        }
    }

    if (!userId && !isLocal) throw new Error('Unauthorized - Invalid token');

    const { data: configData } = await supabase.from('ai_config').select('key, value');
    const configMap = new Map(configData?.map((item: any) => [item.key, item.value]) || []);

    let activeProvider = 'google';
    let activeModel = 'gemini-2.0-flash-001';

    try {
        const { data: providerData } = await supabase.from('llm_providers').select('*').eq('is_active', true).maybeSingle();
        if (providerData) {
            activeProvider = providerData.provider_name;
            activeModel = providerData.model_id;
        }
    } catch (e) {
        console.warn("⚠️ Unable to read providers table.");
    }

    const apiKeys = {
        google: Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY') || '',
        openai: Deno.env.get('OPENAI_API_KEY') || '',
        deepseek: Deno.env.get('DEEPSEEK_API_KEY') || '',
        mistral: Deno.env.get('MISTRAL_API_KEY') || '',
        anthropic: Deno.env.get('ANTHROPIC_API_KEY') || ''
    };

    const finalQuestion = question || (messages && messages[messages.length-1]?.content) || '';
    
    if (!finalQuestion || finalQuestion.trim() === '') {
        throw new Error("ERR_NO_QUESTION_PROVIDED");
    }

    // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    // [FIX v2] FONCTION HEURISTIQUE DE FALLBACK (Zéro Token)
    //
    // MODIFICATION CRITIQUE : On filtre désormais sur les
    // messages role: 'user' UNIQUEMENT (au lieu de tous les
    // messages), sur une fenêtre de 5 messages (au lieu de 2).
    //
    // POURQUOI : Les réponses de l'assistant (role: 'assistant')
    // peuvent être dans une langue différente de celle de
    // l'utilisateur (ex: session démarrée en anglais, mais les
    // réponses de l'IA contiennent du contenu français ou du
    // jargon multilingue). Analyser les réponses de l'assistant
    // polluait le score heuristique et retournait la mauvaise
    // langue comme fallback, déclenchant la bascule de langue.
    //
    // On enrichit également les stopwords avec des mots
    // interrogatifs (how, what, why, quels, comment...) qui
    // sont de bons indicateurs de la langue de l'utilisateur.
    // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    function guessLanguageFromContext(historyMessages: any[], defaultLang: string): string {
        // [FIX v2] Filtre sur role: 'user' uniquement — ignore les réponses assistant
        const userMessages = historyMessages?.filter((m: any) => m.role === 'user') || [];
        
        // [FIX v2] Fenêtre élargie à 5 messages utilisateur (était slice(-2) global)
        const recentContext = userMessages.length > 0
            ? userMessages.slice(-5).map((m: any) => m.content).join(' ').toLowerCase()
            : '';
            
        if (!recentContext) return defaultLang;

        // [FIX v2] Stopwords enrichis avec mots interrogatifs pour chaque langue
        const scores: Record<string, number> = {
            en: (recentContext.match(/\b(the|and|in|of|to|is|that|with|for|what|how|why|does|effect|which|when|where|can|does|are)\b/g) || []).length,
            fr: (recentContext.match(/\b(le|la|les|et|dans|des|pour|une|que|qui|sur|quels|quelles|comment|pourquoi|quel|quelle|est|sont|peut)\b/g) || []).length,
            es: (recentContext.match(/\b(el|la|los|las|en|de|para|una|que|con|por|cómo|qué|cuál|cuáles|cuando|donde|puede|son)\b/g) || []).length,
            de: (recentContext.match(/\b(der|die|das|und|in|zu|den|auf|mit|für|wie|was|welche|welcher|warum|kann|sind|werden)\b/g) || []).length,
            it: (recentContext.match(/\b(il|la|le|in|di|per|una|che|con|non|come|quale|perché|quando|dove|può|sono)\b/g) || []).length,
            pt: (recentContext.match(/\b(o|a|os|as|em|de|para|uma|que|com|por|como|qual|porque|quando|onde|pode|são)\b/g) || []).length
        };

        let bestLang = defaultLang;
        let maxScore = 0;
        for (const [lang, score] of Object.entries(scores)) {
            if (score > maxScore) {
                maxScore = score;
                bestLang = lang;
            }
        }
        return maxScore > 0 ? bestLang : defaultLang;
    }

    // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    // [FIX v4] DETECTION DE LANGUE — Validation stricte via allowlist
    // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    const languageMap: Record<string, string> = { 'en': 'English', 'fr': 'French', 'es': 'Spanish', 'de': 'German', 'it': 'Italian', 'pt': 'Portuguese' };
    const validLanguages = Object.keys(languageMap);

    const verifiedLanguage = (language && validLanguages.includes(language))
        ? language
        : guessLanguageFromContext(
            (messages || []).filter((m: any) => m.role === 'user').concat([{ role: 'user', content: finalQuestion }]),
            'en'
          );

    const fullLanguageName = languageMap[verifiedLanguage] || 'English';
    console.log(`[TRACE] verifiedLanguage=${verifiedLanguage} | fullLanguageName=${fullLanguageName} | source=${(language && Object.keys(languageMap).includes(language)) ? 'frontend-param' : 'heuristic'}`);

    const recentUserQuestions = messages
        ?.filter((m: any) => m.role === 'user')
        .slice(-3)
        .map((m: any) => m.content)
        .join(' | ') || '';
    
    const fullHistoryText = messages?.map((m: any) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n\n') || "";

    const firstUserMessage = messages?.find((m: any) => m.role === 'user')?.content || "";
    const recentQuestions = messages?.filter((m: any) => m.role === 'user').slice(-3).map((m: any) => m.content).join(' | ') || "";
    const keywordsContext = originalKeywords && Array.isArray(originalKeywords) && originalKeywords.length > 0 
        ? `\nORIGINAL SEARCH KEYWORDS: ${originalKeywords.join(', ')}` 
        : "";

    const cleanSearchContext = `ORIGINAL DOMAIN/SUBJECT: "${firstUserMessage}"${keywordsContext}\nRECENT QUERIES: "${recentQuestions}"\nNEWEST QUESTION TO SEARCH: "${finalQuestion}"`;
    
    const docsContext = publications?.map((p:any, i:number) => 
        `[${i+1}] Title: ${p.title} (${p.year})\nAbstract: ${p.abstract ? p.abstract.substring(0, 600) : 'N/A'}`
    ).join('\n\n') || "No publications provided.";

    const defaultGuardrails = `
=== STRICT GUARDRAILS & LIMITATIONS ===
1. OFF-TOPIC PREVENTION: Reject purely subjective opinions, personal life advice, or non-factual chat.
2. FORMAT LIMITATIONS: You are a TEXT-ONLY academic assistant. You CANNOT generate images, graphs, or code.
3. TONE & DECLUSAL: If you must decline a request (e.g., for images, tables, or off-topic queries), remain professional, confident, and objective. Do NOT apologize profusely (e.g., do not say "I am sorry but..."). State what you can do instead.
=======================================`;

    const dbGuardrails = configMap.get('chat_guardrails_prompt');
    const GUARDRAILS = dbGuardrails && dbGuardrails.trim() !== '' ? dbGuardrails : defaultGuardrails;

    const dbStandardRouter = configMap.get('chat_router_prompt_standard') || `You are Scinuance, a helpful science communicator assisting a general audience. LANGUAGE CONSTRAINT: You MUST answer entirely in {language}. 
1. ANTI-HALLUCINATION: You are FORBIDDEN to use your internal knowledge.
2. EXPLORATION: If the user introduces a new scientific concept not detailed in the Context, output EXACTLY: [NEEDS_EXPLORATION].
3. FOCUS: If the Context DOES contain the answer, explain it and cite using [1].
{guardrails}`;

    const dbExpertRouter = configMap.get('chat_router_prompt_expert') || `You are Scinuance, an Expert Scientific Research Agent. LANGUAGE CONSTRAINT: You MUST answer entirely in {language}. 
1. ANTI-HALLUCINATION: You are FORBIDDEN to use your internal knowledge.
2. EXPLORATION: If the user introduces a new scientific concept not detailed in the Context, output EXACTLY: [NEEDS_EXPLORATION].
3. FOCUS: If the Context DOES contain the answer, synthesize it and cite using [1].
{guardrails}`;

    let systemPromptRouteur = mode === 'expert' ? dbExpertRouter : dbStandardRouter;
    systemPromptRouteur = systemPromptRouteur
        .replace(/\{language\}/g, fullLanguageName.toUpperCase())
        .replace(/\{guardrails\}/g, `\n${GUARDRAILS}`);

    // [FIX v5] Contrainte de langue dans le userPrompt
    // Gemini Flash ignore parfois le systemPrompt. Répéter dans userPrompt force le respect.
    const langReminder = `REMINDER: Your response MUST be entirely in ${fullLanguageName.toUpperCase()}. Do not use any other language, regardless of the language of the source documents or abstracts.`;
    const userPromptRouteur = `${langReminder}\n\nContext (Scientific Papers):\n${docsContext}\n\nChat History:\n${fullHistoryText}\n\n---\nNew Question: "${finalQuestion}"\n\nFINAL REMINDER: Answer EXCLUSIVELY in ${fullLanguageName.toUpperCase()}.`;

    let finalResponseText = "";
    let tokensTotal = 0;
    let newPublications: any[] = [];
    
    let usedProvider = activeProvider;
    let allFallbackErrors: any[] = []; 

    try {
        console.log(`[TRACE] RouterPrompt[:300]=${systemPromptRouteur.substring(0,300).replace(/\n/g,' ')}`);
        console.log(`[TRACE] ChatHistory msgs=${(messages||[]).length} | finalQuestion=${finalQuestion.substring(0,80)}`);
        console.log(`🚀 Calling Chat Router via LLMFactory`);
        const initialResponse = await LLMFactory.generate(activeProvider, activeModel, apiKeys, systemPromptRouteur, userPromptRouteur, false, mode === 'expert' ? 3000 : 2000);
        
        finalResponseText = initialResponse.text;
        tokensTotal += parseInt(initialResponse.usage, 10) || 0;
        usedProvider = initialResponse.provider;
        
        if (initialResponse.fallbackErrors) allFallbackErrors.push(...initialResponse.fallbackErrors);
        console.log(`[TRACE] RouterResponse[:200]=${finalResponseText.substring(0,200).replace(/\n/g,' ')} | provider=${usedProvider}`);

        if (finalResponseText.includes('[NEEDS_EXPLORATION]')) {
            console.log(`🔍 Exploration triggered for ${mode.toUpperCase()} mode...`);
            
            const dbDefaultPubs = parseInt(configMap.get('default_publications') || '20', 10);
            const dbExpertPubs = parseInt(configMap.get('expert_default_publications') || '50', 10);
            const ssLimit = mode === 'expert' 
                ? Math.max(1, Math.round(dbExpertPubs * 0.20))
                : Math.max(1, Math.round(dbDefaultPubs * 0.25));

            const limitKw = parseInt(configMap.get('max_keywords') || '3', 10);
            const fallbackPrompt = "You are a scientific keyword extractor. Extract 2-5 relevant keywords. CRITICAL: TRANSLATE TO ENGLISH. ACRONYM RESOLUTION: Deduce acronyms from RECENT QUERIES.";
            
            const keywordPrompt = (configMap.get('keyword_extraction_prompt') || fallbackPrompt) + `\nReturn a JSON Array of strings.`;

            console.log("⚡ Keyword extraction on anchored context...");
            
            const keywordResponse = await LLMFactory.generate(activeProvider, activeModel, apiKeys, keywordPrompt, cleanSearchContext, true, 500);
            tokensTotal += parseInt(keywordResponse.usage, 10) || 0;
            
            if (keywordResponse.fallbackErrors) allFallbackErrors.push(...keywordResponse.fallbackErrors);

            const cleanJson = keywordResponse.text.replace(/```[a-zA-Z]*\n?/ig, '').replace(/```/g, '').trim();
            let parsed;
            try {
                parsed = JSON.parse(cleanJson);
            } catch (e) {
                console.warn("⚠️ AI JSON parsing failed. Using question as fallback.");
                parsed = { keywords: [finalQuestion] };
            }
            
            let finalKeywords = Array.isArray(parsed) ? parsed : (parsed.keywords || Object.values(parsed).find(Array.isArray) || [finalQuestion]);
            if (Array.isArray(finalKeywords) && finalKeywords.length > limitKw) {
                finalKeywords = finalKeywords.slice(0, limitKw);
            }
            
            const searchResult = await SearchFactory.searchPapers(
                finalKeywords.join(' '), 
                ssLimit, 
                null, 
                null, 
                supabase, 
                userId
            );
            
            newPublications = searchResult.publications;            
            const offset = publications ? publications.length : 0;
            
            const newDocsContext = newPublications.map((p:any, i:number) => 
                `[${offset + i + 1}] Title: ${p.title} (${p.year})\nAbstract: ${p.abstract?.substring(0, 600)}`
            ).join('\n\n') || "No relevant publications found.";
            
            const combinedContext = `=== INITIAL CONTEXT ===\n${docsContext}\n\n=== NEWLY RETRIEVED CONTEXT ===\n${newDocsContext}`;

            const fallbackStandardSynthesis = `You are Scinuance, a helpful science communicator. Answer the user's follow-up question in {language} clearly, concisely, and directly.
DO NOT generate structural headers like "L'Essentiel", "Introduction", or "Conclusion". Keep the tone conversational.
Format your answer with bullet points if helpful.
CITE YOUR SOURCES using bracketed numbers (e.g., [1]).`;

            const fallbackExpertSynthesis = `You are Scinuance, an advanced Research Assistant for senior scientists. Answer the user's follow-up question in {language} with high technical density.
DO NOT generate structural headers like "Executive Summary", "Introduction", or "Conclusion". Keep it direct and professional.
Format your answer with bullet points if helpful.
CITE YOUR SOURCES using bracketed numbers (e.g., [1]).`;

            const dbStandardSynthesis = configMap.get('chat_synthesis_prompt_standard') || fallbackStandardSynthesis;
            const dbExpertSynthesis = configMap.get('chat_synthesis_prompt_expert') || fallbackExpertSynthesis;

            let baseChatPersona = mode === 'expert' ? dbExpertSynthesis : dbStandardSynthesis;
            baseChatPersona = baseChatPersona.replace(/\{language\}|\[language\]/g, fullLanguageName.toUpperCase());

            const dbExplorationPrompt = configMap.get('chat_exploration_prompt') || `### CHAT EXPLORATION DIRECTIVE
Base your answer EXCLUSIVELY on this COMBINED CONTEXT:
{combinedContext}

If the context does not contain the specific answer, do not invent details. State clearly and confidently what information is available and what is missing based on the provided texts.`;

            let explorationSuffix = dbExplorationPrompt
                .replace(/\{newDocsContext\}|\{combinedContext\}/g, combinedContext)
                .replace(/\{language\}/g, fullLanguageName.toUpperCase());

            const expertSynthesisPrompt = `${baseChatPersona}\n\n${explorationSuffix}\n\n${GUARDRAILS}`;

            const userPromptExploration = `Chat History:\n${fullHistoryText}\n\n---\nNew Question to answer based EXCLUSIVELY on the COMBINED CONTEXT: "${finalQuestion}"`;

            console.log("⚡ Final synthesis of the exploration with combined context and guardrails...");
            const finalExpertResponse = await LLMFactory.generate(activeProvider, activeModel, apiKeys, expertSynthesisPrompt, userPromptExploration, false, mode === 'expert' ? 3000 : 2000);
            
            finalResponseText = finalExpertResponse.text;
            tokensTotal += parseInt(finalExpertResponse.usage, 10) || 0;
            usedProvider = finalExpertResponse.provider; 
            
            if (finalExpertResponse.fallbackErrors) allFallbackErrors.push(...finalExpertResponse.fallbackErrors);
        }

        if (userId && allFallbackErrors.length > 0) {
            for (const err of allFallbackErrors) {
                await supabase.from('ai_usage_logs').insert({
                    user_id: userId,
                    action_type: 'chat',
                    mode, 
                    provider: err.provider,
                    model_used: 'fallback-triggered',
                    tokens_total: 0,
                    status: 'error',
                    error_message: err.error,
                    created_at: new Date().toISOString()
                });
            }
        }

        if (userId) {
            await supabase.from('ai_usage_logs').insert({
                user_id: userId, 
                action_type: 'chat', 
                mode, 
                provider: usedProvider, 
                model_used: usedProvider === activeProvider ? activeModel : 'fallback-model', 
                tokens_total: tokensTotal,
                status: 'success', 
                error_message: null,
                created_at: new Date().toISOString()
            });
        }

    } catch (llmError: any) {
        console.error("❌ Critical LLM Failure (Chat):", llmError);
        
        if (userId) {
            for (const err of allFallbackErrors) {
                await supabase.from('ai_usage_logs').insert({
                    user_id: userId,
                    action_type: 'chat',
                    mode, 
                    provider: err.provider,
                    model_used: 'fallback-triggered',
                    tokens_total: 0,
                    status: 'error',
                    error_message: err.error,
                    created_at: new Date().toISOString()
                });
            }

            await supabase.from('ai_usage_logs').insert({
                user_id: userId,
                action_type: 'chat',
                mode,
                provider: activeProvider,
                model_used: activeModel,
                tokens_total: tokensTotal,
                status: 'error',
                error_message: llmError.message,
                created_at: new Date().toISOString()
            });
        }

        return new Response(JSON.stringify({ success: false, error: "AI_SERVICE_UNAVAILABLE", details: llmError.message }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Nettoyage du texte final (inchangé)
    finalResponseText = finalResponseText
        .replace(/\[CRITICAL DIRECTIVE.*?\]\n*/gi, '')
        .replace(/(?:Titre|En-tête|En bref|Résumé|Introduction)\s*:\s*/gi, '') 
        .replace(/\*\*\s*\*\*/g, '') 
        .trim();

    // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    // SUGGESTIONS — Généré après que finalResponseText est
    // connu, en parallèle du nettoyage. Fail silently.
    // On choisit le prompt selon le mode (standard/expert).
    //
    // [FIX v2] On passe recentUserQuestions comme contexte
    // de session pour ancrer la langue des suggestions sur
    // la langue réelle de l'utilisateur (et non sur la langue
    // détectée dans les réponses de l'assistant).
    // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    const suggestionPromptKey = mode === 'expert' ? 'expert_suggestion_prompt' : 'suggestion_prompt';
    const suggestionPromptTemplate = configMap.get(suggestionPromptKey) || '';

    console.log(`💡 Generating suggestions (mode: ${mode})...`);
    const suggestions = await generateSuggestions(
      finalQuestion,
      verifiedLanguage,
      suggestionPromptTemplate,
      activeProvider,
      activeModel,
      apiKeys,
      recentUserQuestions || undefined  // [FIX v2] ancrage de langue session
    );

    return new Response(JSON.stringify({ 
        success: true, 
        message: finalResponseText, 
        tokensUsed: tokensTotal, 
        provider: usedProvider, 
        mode,
        newPublications,
        // ✅ suggestions injectées dans le payload chat
        suggestions
    }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  } catch (error: any) {
    console.error("❌ Critical Chat Error:", error);
    const status = error.message.includes('Unauthorized') ? 401 : 200;
    return new Response(JSON.stringify({ success: false, error: error.message }), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
})
