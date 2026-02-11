import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from '../_shared/cors.ts'
import { LLMFactory } from '../_shared/llm-factory.ts';

Deno.serve(async (req) => {
  // Gestion du pre-flight CORS (pour que le navigateur accepte de parler au serveur)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    // 1. Récupération des paramètres envoyés par le Front
    const { question, publications, mode, targetWordCount } = await req.json();
    const authHeader = req.headers.get('Authorization');

    // 2. Connexion Admin à Supabase
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    
    // 3. Vérification Manuelle de l'identité (Auth)
    // C'est ici qu'on remplace le travail du Gateway "Invalid JWT"
    let userId = null;
    if (authHeader) {
        const { data: { user } } = await supabaseAdmin.auth.getUser(authHeader.replace('Bearer ', ''));
        userId = user?.id;
    }

    // --- CONFIGURATION ---
    const { data: configData } = await supabaseAdmin.from('ai_config').select('key, value');
    const config = new Map(configData?.map((row: any) => [row.key, row.value]) || []);

    const { data: providerData } = await supabaseAdmin.from('llm_providers').select('*').eq('is_active', true).maybeSingle();
    const activeProvider = providerData?.provider_name || 'google';
    const activeModel = providerData?.model_id || 'gemini-2.0-flash-001'; 

    const isSummary = publications && Array.isArray(publications) && publications.length > 0;
    const isExpert = mode === 'expert'; // Détection du mode
    
    let systemPrompt, userPrompt, jsonMode;
    let calculatedMaxTokens = 4000; 

    // --- PRÉPARATION DU PROMPT (LOGIQUE EXPERT vs STANDARD) ---
    if (isSummary) {
        // Choix du prompt système selon le mode
        const promptKey = isExpert ? 'expert_ai_summary_prompt' : 'ai_summary_prompt';
        const rawSystemPrompt = config.get(promptKey) || "You are Scinuance AI.";

        // Gestion de la longueur cible (Word Count)
        const defaultKey = isExpert ? 'expert_summary_default_word_count' : 'summary_default_word_count';
        const maxKey = isExpert ? 'expert_summary_max_word_count' : 'summary_max_word_count';
        
        const dbDefault = parseInt(config.get(defaultKey) || (isExpert ? '800' : '500'));
        const dbMax = parseInt(config.get(maxKey) || (isExpert ? '2500' : '1500'));

        let finalTarget = dbDefault;
        if (targetWordCount) {
            finalTarget = Math.min(Math.max(parseInt(targetWordCount), 100), dbMax);
        }

        console.log(`📏 Target Words: ${finalTarget} (Max Admin: ${dbMax})`);
        
        // Calcul des tokens pour éviter la coupure (environ 3 tokens par mot + marge)
        calculatedMaxTokens = Math.max(4000, Math.ceil(finalTarget * 3));
        console.log(`🎟️ Token Limit set to: ${calculatedMaxTokens}`);

        // On injecte la consigne de longueur dans le Prompt
        systemPrompt = rawSystemPrompt + `\n\n### LENGTH CONSTRAINT\nTarget approximately **${finalTarget} words**.`;

        const context = publications.map((p:any, i:number) => `[${i+1}] ${p.title} (${p.year})\n${p.abstract ? p.abstract.substring(0,800) : ''}`).join('\n\n');
        userPrompt = `Question: ${question}\nSources:\n${context}`;
        jsonMode = false;

    } else {
        // Cas extraction mots-clés
        systemPrompt = config.get('keyword_extraction_prompt') || "Extract keywords.";
        userPrompt = `Question: ${question}`;
        jsonMode = true;
        calculatedMaxTokens = 2000; 
    }

    const apiKeys = { 
        google: Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY') || '', 
        openai: Deno.env.get('OPENAI_API_KEY') || '',
        deepseek: Deno.env.get('DEEPSEEK_API_KEY') || '',
        mistral: Deno.env.get('MISTRAL_API_KEY') || ''
    };
    
    let response;
    
    // --- APPEL IA ---
    try {
        console.log(`🚀 Using ${activeProvider} (${activeModel}) with limit ${calculatedMaxTokens} tokens`);
        response = await LLMFactory.generate(
            activeProvider, 
            activeModel, 
            apiKeys, 
            systemPrompt, 
            userPrompt, 
            jsonMode,
            calculatedMaxTokens // On passe bien la limite calculée
        );
    } catch (primaryError) {
        console.log(`🚑 Fallback to Google...`);
        // Fallback avec la limite aussi
        response = await LLMFactory.generate('google', 'gemini-2.0-flash-001', apiKeys, systemPrompt, userPrompt, jsonMode, calculatedMaxTokens);
    }

    // --- INSERTION LOGS (SÉCURISÉE) ---
    // En cas d'erreur ici, on ne fait PAS planter la requête utilisateur
    try {
        if (userId) {
            await supabaseAdmin.from('ai_usage_logs').insert({
                user_id: userId,
                action_type: isSummary ? 'summary' : 'keywords',
                mode: isExpert ? 'expert' : 'standard', // ✅ On enregistre le mode
                provider: response.provider,
                model_used: activeProvider,
                tokens_total: response.usage,
                created_at: new Date().toISOString()
            });
        }
    } catch (logError) {
        console.error("⚠️ Log insertion failed (non-critical):", logError);
    }

    // --- NETTOYAGE DE LA RÉPONSE ---
    let result;
    if (jsonMode) {
        const clean = response.text.replace(/```json/g, '').replace(/```/g, '').trim();
        try { 
            result = { success: true, ...JSON.parse(clean), tokensUsed: response.usage }; 
        } catch (e) { 
            result = { success: true, keywords: [question], tokensUsed: response.usage }; 
        }
    } else {
        let cleanText = response.text.trim();
        cleanText = cleanText.replace(/^```markdown\s*/i, '').replace(/^```\s*/, '').replace(/\s*```$/, '');
        
        if (!cleanText.startsWith('#')) {
             cleanText = '# ' + cleanText.replace(/^#+\s*/, ''); 
        }

        result = { success: true, summary: cleanText.trim(), tokensUsed: response.usage };
    }
    result.provider = response.provider;

    return new Response(JSON.stringify(result), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  } catch (error) {
    console.error("❌ Critical Error Process-Question:", error);
    return new Response(JSON.stringify({ success: false, error: error.message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
})