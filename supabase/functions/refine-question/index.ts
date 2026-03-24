import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from '../_shared/cors.ts'
import { LLMFactory } from '../_shared/llm-factory.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const { question, isGuest } = await req.json();
    
    // --- CORRECTION : Bouclier anti-requête vide ---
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

        // [Vérification des quotas]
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

                if (limit > 0 && used >= limit * 1.1) {
                    console.log(`🔒 Quota Hard Exceeded for user ${userId}. Used: ${used}, Limit: ${limit}`);
                    throw new Error("QUOTA_HARD_EXCEEDED");
                }
            }
        }
    }

    // --- SYSTEM PROMPT ---
    const defaultSystemPrompt = `You are a strict data-extraction parser for a scientific research engine.
Analyze the user's input step by step.

STEP 1: LANGUAGE DETECTION
Detect the most probable language of the user's input based EXCLUSIVELY on the text provided. 
Return the ISO 639-1 code (e.g., en, fr, es, de). Do not let your system language or geographic location influence this probability.

STEP 2: SCIENTIFIC DOMAIN & FORMAT LIMITATIONS (isScientific)
Can the core concept of the query be studied in peer-reviewed academic literature (STEM, Medicine, Humanities)?
- CRITICAL RULE 1: Everyday descriptions of health issues or natural phenomena MUST be mapped to their scientific domain and accepted.
- CRITICAL RULE 2 (UNSUPPORTED FORMATS): If the user explicitly asks to generate an image, a video, a graph, a complex spreadsheet, or write computer code, you MUST reject it, even if the topic is scientific. Set "isScientific" to false.

- YES (Academic topics in text format): Set "isScientific" to true.
- NO (Non-academic OR asking for images/tables/code): Set "isScientific" to false.

STEP 3: CLARITY & CONCISENESS (isClear) - Only evaluate if isScientific is true.
Evaluate the length, conversational tone, and number of variables.
- Long/Conversational (Context/Subjective): If the user provides a long paragraph (e.g., more than 35-40 words), shares extensive personal context, or asks subjective questions (e.g., "What do you think?"), set "isClear" to false.
- 1 broad variable or a generic symptom (e.g., "cancer", "stress", "not sleeping"): Set "isClear" to false.
- 2 or more interacting scientific variables phrased concisely (e.g., "effect of sleep deprivation on cortisol"): Set "isClear" to true.

STEP 4: OUTPUT GENERATION (STRICT SCENARIOS)
DO NOT copy the instructions literally. You MUST generate original, natural text IN THE DETECTED LANGUAGE based on these 3 scenarios:

SCENARIO A (Not Scientific OR Unsupported Format):
- isScientific: false
- isClear: true
- message: Explain politely that Scinuance AI is a text-based research assistant. If they asked for an image/table/code, clearly state you cannot generate visual or raw data formats. If it's just off-topic, suggest they frame their question around a scientific phenomenon.
- suggestedOptions: Leave array empty.

SCENARIO B (Scientific but Broad/Vague/Conversational/Too Long):
- isScientific: true
- isClear: false
- message: Explain politely that the query needs to be more concise or specific for a literature search.
- suggestedOptions: Generate EXACTLY 3 specific, concise, academic-style research questions related to the user's core concept. Extract the core scientific variables if the user provided a long context. Map everyday words to scientific terms.

SCENARIO C (Scientific and Clear):
- isScientific: true
- isClear: true
- message: Leave string empty.
- suggestedOptions: Leave array empty.

Expected STRICT JSON format:
{
  "detectedLanguage": "ISO 639-1 code",
  "isScientific": boolean,
  "isClear": boolean,
  "message": "Generated text here",
  "suggestedOptions": ["Specific angle 1", "Specific angle 2", "Specific angle 3"]
}`;

    const { data: configData } = await supabaseAdmin.from('ai_config').select('key, value').eq('key', 'clarification_prompt').maybeSingle();
    const systemPrompt = configData?.value || defaultSystemPrompt;

    const { data: providerData } = await supabaseAdmin.from('llm_providers').select('*').eq('is_active', true).maybeSingle();
    const activeProvider = providerData?.provider_name || 'google';
    const activeModel = providerData?.model_id || 'gemini-2.0-flash-001'; 

    const userPrompt = `Evaluate this input: "${question}"`;
    const jsonMode = true;
    const calculatedMaxTokens = 800; 

    // --- CORRECTION 2 : Ajout de la clé Anthropic ---
    const apiKeys = { 
        google: Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY') || '', 
        openai: Deno.env.get('OPENAI_API_KEY') || '',
        deepseek: Deno.env.get('DEEPSEEK_API_KEY') || '',
        mistral: Deno.env.get('MISTRAL_API_KEY') || '',
        anthropic: Deno.env.get('ANTHROPIC_API_KEY') || ''
    };
    
    let response;
    let usedProvider = activeProvider;
    
    try {
        console.log(`🚀 Clarification via LLMFactory (Demandé: ${activeProvider})`);
        response = await LLMFactory.generate(
            activeProvider, 
            activeModel, 
            apiKeys, 
            systemPrompt, 
            userPrompt, 
            jsonMode,
            calculatedMaxTokens
        );
        usedProvider = response.provider;

        // Enregistrement des échecs silencieux de la Factory
        if (response.fallbackErrors && response.fallbackErrors.length > 0) {
            for (const err of response.fallbackErrors) {
                await supabaseAdmin.from('ai_usage_logs').insert({
                    user_id: isGuest ? null : userId,
                    action_type: 'clarification',
                    mode: isGuest ? 'guest' : 'standard',
                    provider: err.provider,
                    model_used: 'fallback-triggered',
                    tokens_total: 0,
                    status: 'error',
                    error_message: err.error,
                    created_at: new Date().toISOString()
                });
            }
        }

        // SI SUCCÈS : Enregistrement classique avec statut 'success'
        await supabaseAdmin.from('ai_usage_logs').insert({
            user_id: isGuest ? null : userId,
            action_type: 'clarification',
            mode: isGuest ? 'guest' : 'standard',
            provider: usedProvider,
            model_used: usedProvider === activeProvider ? activeModel : 'fallback-model',
            tokens_total: response.usage,
            status: 'success',
            error_message: null,
            created_at: new Date().toISOString()
        });

    } catch (llmError: any) {
        console.error(`🚨 Échec critique : Tous les LLMs de la chaîne ont échoué.`, llmError);
        
        await supabaseAdmin.from('ai_usage_logs').insert({
            user_id: isGuest ? null : userId,
            action_type: 'clarification',
            mode: isGuest ? 'guest' : 'standard',
            provider: activeProvider,
            model_used: activeModel,
            tokens_total: 0,
            status: 'error',
            error_message: llmError.message,
            created_at: new Date().toISOString()
        });

        // Renvoie notre code strict AI_SERVICE_UNAVAILABLE
        return new Response(JSON.stringify({ success: false, error: "AI_SERVICE_UNAVAILABLE", details: llmError.message }), { 
            status: 200, 
            headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
        });
    }

    let result;
    const cleanText = response.text.replace(/```[a-zA-Z]*\n?/ig, '').replace(/```/g, '').trim();
    console.log("🔍 RAW JSON FROM AI:", cleanText);
    
    try { 
        const parsedJson = JSON.parse(cleanText);
        const supportedLanguages = ['en', 'fr', 'es', 'de', 'it', 'pt'];
        
        let rawLang = (parsedJson.detectedLanguage || 'en').toLowerCase().trim();
        let finalLang = rawLang.length >= 2 ? rawLang.substring(0, 2) : 'en';
        
        let finalIsScientific = parsedJson.isScientific;
        let finalIsClear = parsedJson.isClear;
        let finalMessage = parsedJson.message;
        let finalOptions = parsedJson.suggestedOptions || parsedJson.suggested_options || parsedJson.options || [];

        if (finalIsScientific === false) {
            const isMessageRepeatingQuestion = finalMessage && finalMessage.trim().toLowerCase() === question.trim().toLowerCase();
            if (!finalMessage || isMessageRepeatingQuestion) {
                const refusalFallbacks: Record<string, string> = {
                    'fr': "Je suis conçu pour répondre uniquement aux questions scientifiques et académiques. Comment puis-je vous aider dans vos recherches ?",
                    'en': "I am designed to answer only scientific and academic questions. How can I assist you with your research?",
                    'es': "Estoy diseñado para responder únicamente a preguntas científicas y académicas. ¿Cómo puedo ayudarle con su investigación?",
                    'de': "Ich bin darauf programmiert, nur wissenschaftliche und akademische Fragen zu beantworten. Wie kann ich Ihnen bei Ihrer Forschung helfen?",
                    'it': "Sono progettato per rispondere solo a domande scientifiche e accademiche. Come posso assisterti nella tua ricerca?",
                    'pt': "Fui projetado para responder apenas a perguntas científicas e acadêmicas. Como posso ajudá-lo com sua pesquisa?"
                };
                finalMessage = refusalFallbacks[finalLang] || refusalFallbacks['en'];
                finalIsClear = true; 
                finalOptions = [];
            }
        }

        if (finalIsScientific !== false && !finalIsClear && (!Array.isArray(finalOptions) || finalOptions.length === 0)) {
            finalIsClear = true;
            finalMessage = null; 
        }

        if (!supportedLanguages.includes(finalLang)) {
            finalIsScientific = false; 
            finalIsClear = false;
            finalMessage = "I'm sorry, but Scinuance AI currently only supports English, French, Spanish, German, Italian, and Portuguese. Please rephrase your question in one of these supported languages.";
            finalOptions = [];
            finalLang = 'en'; 
        }

        result = { 
            success: true, 
            isScientific: finalIsScientific,
            isClear: finalIsClear,
            message: finalMessage,
            suggestedOptions: finalOptions,
            detectedLanguage: finalLang,
            tokensUsed: response.usage 
        }; 
    } catch (e) { 
        console.error("Failed to parse JSON from AI", e);
        result = { 
            success: true, 
            isScientific: true, 
            isClear: true, 
            message: null, 
            suggestedOptions: [], 
            detectedLanguage: "en", 
            tokensUsed: response.usage 
        }; 
    }
    
    result.provider = response.provider;

    return new Response(JSON.stringify(result), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  } catch (error: any) {
    console.error("❌ Critical Error Refine-Question:", error);
    // Transmettra ERR_NO_QUESTION_PROVIDED ou QUOTA_HARD_EXCEEDED au frontend
    return new Response(JSON.stringify({ success: false, error: error.message }), { 
        status: 200, 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
    });
  }
});