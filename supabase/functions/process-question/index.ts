import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from '../_shared/cors.ts'
import { LLMFactory } from '../_shared/llm-factory.ts';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// AGENT "QUESTION SUIVANTE" — Niveau 1
// Génère 3 suggestions contextuelles après la synthèse.
// Fail silently : ne bloque jamais le flux principal.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
async function generateSuggestions(
  question: string,
  keywords: string[],
  language: string,
  promptTemplate: string,
  activeProvider: string,
  activeModel: string,
  apiKeys: Record<string, string>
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
      .replace(/\{keywords\}/g, keywords.join(', '));

    const result = await LLMFactory.generate(
      activeProvider,
      activeModel,
      apiKeys,
      prompt,
      '', // pas de userPrompt séparé, tout est dans le systemPrompt
      true, // jsonMode = true
      200   // maxTokens léger
    );

    const clean = result.text.replace(/```[a-zA-Z]*\n?/ig, '').replace(/```/g, '').trim();
    const parsed = JSON.parse(clean);

    if (Array.isArray(parsed?.suggestions)) {
      return parsed.suggestions.slice(0, 3).filter((s: any) => typeof s === 'string');
    }
    return [];

  } catch (e) {
    // ⚠️ Fail silently — les suggestions sont non-critiques.
    // Une erreur ici ne doit JAMAIS bloquer la synthèse.
    console.warn('⚠️ generateSuggestions failed silently:', e);
    return [];
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const { question, publications, mode, targetWordCount, language, isGuest } = await req.json();
    
    // --- NOUVEAU : Bouclier anti-requête vide ---
    if (!question || question.trim() === '') {
        throw new Error("ERR_NO_QUESTION_PROVIDED");
    }

    const authHeader = req.headers.get('Authorization');

    // --- CORRECTION 1 : Respect de l'architecture "Local First" (Variables REMOTE) ---
    const supabaseUrl = Deno.env.get('REMOTE_SUPABASE_URL') || Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('REMOTE_SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    
    let userId = null;
    if (!isGuest && authHeader) {
        const { data: { user } } = await supabaseAdmin.auth.getUser(authHeader.replace('Bearer ', ''));
        userId = user?.id;

        if (userId) {
            const { data: profile, error: profileError } = await supabaseAdmin
                .from('profiles')
                .select('subscription_tier, tokens_used_current_month')
                .eq('id', userId)
                .single();

            if (!profileError && profile) {
                const used = profile.tokens_used_current_month || 0;
                let limit = 100000; 

                if (profile.subscription_tier) {
                     const { data: tierData } = await supabaseAdmin
                        .from('tier_quotas')
                        .select('max_tokens')
                        .eq('tier_id', profile.subscription_tier)
                        .maybeSingle();
                     
                     if (tierData && tierData.max_tokens) {
                         limit = tierData.max_tokens;
                     }
                }

                if (limit > 0) {
                    if (used >= limit * 1.1) {
                        console.log(`🔒 Quota Hard Exceeded for user ${userId}. Used: ${used}, Limit: ${limit}`);
                        throw new Error("QUOTA_HARD_EXCEEDED");
                    }
                    if (used >= limit && mode === 'expert') {
                        console.log(`⚠️ Expert mode locked for user ${userId}. Used: ${used}, Limit: ${limit}`);
                        throw new Error("QUOTA_EXPERT_LOCKED");
                    }
                }
            }
        }
    }

    const { data: configData } = await supabaseAdmin.from('ai_config').select('key, value');
    const config = new Map(configData?.map((row: any) => [row.key, row.value]) || []);

    const { data: providerData } = await supabaseAdmin.from('llm_providers').select('*').eq('is_active', true).maybeSingle();
    const activeProvider = providerData?.provider_name || 'google';
    const activeModel = providerData?.model_id || 'gemini-2.0-flash-001'; 

    const isSummary = publications && Array.isArray(publications) && publications.length > 0;
    const isExpert = mode === 'expert';
    
    let systemPrompt, userPrompt, jsonMode;
    let calculatedMaxTokens = 4000; 

    // --- CORRECTION 2 : Ajout de la clé Anthropic ---
    const apiKeys = { 
        google: Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY') || '', 
        openai: Deno.env.get('OPENAI_API_KEY') || '',
        deepseek: Deno.env.get('DEEPSEEK_API_KEY') || '',
        mistral: Deno.env.get('MISTRAL_API_KEY') || '',
        anthropic: Deno.env.get('ANTHROPIC_API_KEY') || ''
    };

    // Détection de langue interne et ultra-rapide
    async function getReliableLanguage(text: string, fallbackLang: string, provider: string, model: string): Promise<string> {
        const prompt = "Detect the most probable language of the text. Return ONLY the 2-letter ISO 639-1 code (e.g., en, fr, es, de). No extra text or markdown.";
        try {
            const res = await LLMFactory.generate(provider, model, apiKeys, prompt, text, false, 20);
            const code = res.text.trim().toLowerCase().substring(0, 2);
            return ['en', 'fr', 'es', 'de', 'it', 'pt'].includes(code) ? code : fallbackLang;
        } catch (e) {
            return fallbackLang; 
        }
    }

    if (isSummary) {
        const promptKey = isExpert ? 'expert_ai_summary_prompt' : 'ai_summary_prompt';
        let rawSystemPrompt = config.get(promptKey) || "You are Scinuance AI.";

        const verifiedLanguage = await getReliableLanguage(question, language || 'en', activeProvider, activeModel);
        console.log(`🌍 Langue confirmée pour le résumé : ${verifiedLanguage}`);

        const languageMap: Record<string, string> = {
            'en': 'English', 'fr': 'French', 'es': 'Spanish', 'de': 'German', 'it': 'Italian', 'pt': 'Portuguese'
        };
        const fullLanguageName = languageMap[verifiedLanguage] || "the exact same language as the user's question";

        rawSystemPrompt = rawSystemPrompt.replace(
            /\{language\}|\[language\]/g, 
            fullLanguageName
        );

        const defaultKey = isExpert ? 'expert_summary_default_word_count' : 'summary_default_word_count';
        const maxKey = isExpert ? 'expert_summary_max_word_count' : 'summary_max_word_count';
        
        const dbDefault = parseInt(config.get(defaultKey) || (isExpert ? '800' : '500'));
        const dbMax = parseInt(config.get(maxKey) || (isExpert ? '2500' : '1500'));

        let finalTarget = dbDefault;
        if (targetWordCount) {
            finalTarget = Math.min(Math.max(parseInt(targetWordCount), 100), dbMax);
        }
        
        calculatedMaxTokens = Math.max(4000, Math.ceil(finalTarget * 3));

        // 🛡️ Bouclier Comportemental (Guardrails)
        const GUARDRAILS = `
### FORMAT LIMITATIONS (CRITICAL)
You are a TEXT-ONLY academic assistant. You CANNOT generate, create, or render:
- Images, graphs, or visual charts.
- Complex data tables or spreadsheets.
- Computer code or scripts.
If the context implies a visual format or if the user requests one, ignore the format request and write a standard text-based academic synthesis instead. Do not apologize, just provide the text summary.`;

        systemPrompt = rawSystemPrompt + `\n\n### LENGTH CONSTRAINT\nTarget approximately **${finalTarget} words**.\n\n### LANGUAGE CONSTRAINT\nYou MUST write the entire summary, including ALL titles, subheadings, and paragraphs, strictly in: **${fullLanguageName.toUpperCase()}**. Do not mix languages.\n\n${GUARDRAILS}`;

        const context = publications.map((p:any, i:number) => `[${i+1}] ${p.title} (${p.year})\n${p.abstract ? p.abstract.substring(0,800) : ''}`).join('\n\n');
        userPrompt = `Question: ${question}\nSources:\n${context}`;
        jsonMode = false;

    } else {
        systemPrompt = config.get('keyword_extraction_prompt') || "Extract keywords. You must return a JSON Object.";
        userPrompt = `Question: ${question}`;
        jsonMode = true;
        calculatedMaxTokens = 2000; 
    }
    
    let response;
    let usedProvider = activeProvider;

    // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    // PROMISE.ALL — Synthèse + Suggestions en parallèle
    // Les suggestions ne sont générées que pour les résumés
    // (isSummary = true). Pour l'extraction de mots-clés,
    // on retourne [] sans appel LLM supplémentaire.
    // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    const suggestionPromptTemplate = isSummary 
  ? (config.get(isExpert ? 'expert_suggestion_prompt' : 'suggestion_prompt') || '')
  : '';
    const verifiedLangForSuggestions = language || 'en'; // fallback rapide, déjà vérifié plus haut pour isSummary
    
    try {
        console.log(`🚀 Using LLMFactory (Demandé: ${activeProvider}) with limit ${calculatedMaxTokens} tokens`);

        // Les deux promesses partent en même temps
        const [mainResponse, suggestions] = await Promise.all([
          LLMFactory.generate(
            activeProvider,
            activeModel,
            apiKeys,
            systemPrompt,
            userPrompt,
            jsonMode,
            calculatedMaxTokens
          ),
          generateSuggestions(
            question,
            [], // keywords pas encore dispo à ce stade — enrichissement Niveau 2 possible
            verifiedLangForSuggestions,
            suggestionPromptTemplate,
            activeProvider,
            activeModel,
            apiKeys
          )
        ]);

        response = mainResponse;
        usedProvider = response.provider;

        // Log des erreurs de fallback
        if (response.fallbackErrors && response.fallbackErrors.length > 0) {
            for (const err of response.fallbackErrors) {
                await supabaseAdmin.from('ai_usage_logs').insert({
                    user_id: isGuest ? null : userId,
                    action_type: isSummary ? 'summary' : 'keywords',
                    mode: isGuest ? 'guest' : (isExpert ? 'expert' : 'standard'),
                    provider: err.provider,
                    model_used: 'fallback-triggered',
                    tokens_total: 0,
                    status: 'error',
                    error_message: err.error,
                    created_at: new Date().toISOString()
                });
            }
        }

        // Log du succès principal
        await supabaseAdmin.from('ai_usage_logs').insert({
            user_id: isGuest ? null : userId,
            action_type: isSummary ? 'summary' : 'keywords',
            mode: isGuest ? 'guest' : (isExpert ? 'expert' : 'standard'),
            provider: usedProvider,
            model_used: usedProvider === activeProvider ? activeModel : 'fallback-model',
            tokens_total: response.usage,
            status: 'success',
            error_message: null,
            created_at: new Date().toISOString()
        });

        // Construction du résultat final
        let result;
        if (jsonMode) {
            const clean = response.text.replace(/```[a-zA-Z]*\n?/ig, '').replace(/```/g, '').trim();
            try { 
                result = { success: true, ...JSON.parse(clean), tokensUsed: response.usage }; 
            } catch (e) { 
                result = { success: true, keywords: [question], tokensUsed: response.usage }; 
            }
        } else {
            let cleanText = response.text.trim();
            cleanText = cleanText.replace(/^```markdown\s*/i, '').replace(/^```\s*/, '').replace(/\s*```$/, '');

            // --- CONSENSUS SIGNAL EXTRACTION ---
            const consensusSignalMatch = cleanText.match(
              /CONSENSUS_SIGNAL:\s*(STRONG_CONSENSUS|MODERATE_CONSENSUS|ACTIVE_DEBATE|INSUFFICIENT_DATA)/
            );
            const consensusNoteMatch = cleanText.match(/CONSENSUS_NOTE:\s*(.+)/);

            const consensusSignal: string = consensusSignalMatch?.[1] ?? 'INSUFFICIENT_DATA';
            const consensusNote: string = consensusNoteMatch?.[1]?.trim() ?? '';

            cleanText = cleanText
              .replace(/\nCONSENSUS_SIGNAL:.*/g, '')
              .replace(/\nCONSENSUS_NOTE:.*/g, '')
              .trim();
            // --- FIN CONSENSUS ---

            if (!cleanText.startsWith('#')) {
                 cleanText = '# ' + cleanText.replace(/^#+\s*/, '');
            }

            result = {
              success: true,
              summary: cleanText.trim(),
              tokensUsed: response.usage,
              // ✅ NOUVEAU : suggestions injectées dans le payload
              suggestions: suggestions,
              consensusSignal,
              consensusNote
            };
        }

        result.provider = response.provider;

        return new Response(JSON.stringify(result), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });

    } catch (llmError: any) {
        console.error(`🚨 Échec critique Process-Question: Tous les LLMs ont échoué.`, llmError);
        
        await supabaseAdmin.from('ai_usage_logs').insert({
            user_id: isGuest ? null : userId,
            action_type: isSummary ? 'summary' : 'keywords',
            mode: isGuest ? 'guest' : (isExpert ? 'expert' : 'standard'),
            provider: activeProvider,
            model_used: activeModel,
            tokens_total: 0,
            status: 'error',
            error_message: llmError.message,
            created_at: new Date().toISOString()
        });

        return new Response(JSON.stringify({ success: false, error: "AI_SERVICE_UNAVAILABLE", details: llmError.message }), { 
            status: 200, 
            headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
        });
    }

  } catch (error: any) {
    console.error("❌ Critical Error Process-Question:", error);
    return new Response(JSON.stringify({ success: false, error: error.message }), { 
        status: 200, 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
    });
  }
})