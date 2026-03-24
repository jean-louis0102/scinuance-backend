import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "npm:@supabase/supabase-js@2";
import { LLMFactory } from '../_shared/llm-factory.ts';

Deno.serve(async (req) => {
  try {
    // 1. Initialisation (Architecture Local First respectée)
    const supabaseUrl = Deno.env.get('REMOTE_SUPABASE_URL') || Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('REMOTE_SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabaseAdmin = createClient(supabaseUrl, supabaseKey);

    // 2. TEST : SEMANTIC SCHOLAR
    const s2StartTime = Date.now();
    let s2Status = 'success';
    let s2Error = null;
    
    try {
        // Requête très légère (limit=1) pour ne pas peser sur les serveurs ni sur tes quotas
        const s2Res = await fetch('https://api.semanticscholar.org/graph/v1/paper/search?query=science&limit=1', {
            headers: { 'x-api-key': Deno.env.get('SEMANTIC_SCHOLAR_API_KEY') || '' }
        });
        if (!s2Res.ok) throw new Error(`ERR_S2_UNAVAILABLE: ${s2Res.status}`);
    } catch (e: any) {
        s2Status = 'error';
        s2Error = e.message;
    }
    
    const s2Duration = Date.now() - s2StartTime;

    // Enregistrement agnostique (user_id est autorisé à être null dans ta base)
    await supabaseAdmin.from('source_usage_logs').insert({
        source_name: 'semantic-scholar',
        action_type: 'health_check',
        response_time_ms: s2Duration,
        status: s2Status,
        error_message: s2Error,
        created_at: new Date().toISOString()
    });

    // 3. TEST : LLMs ACTIFS
    // On cible uniquement les fournisseurs configurés comme "Actifs" par l'Admin
    const { data: activeProviders } = await supabaseAdmin.from('llm_providers').select('*');
    
    if (activeProviders && activeProviders.length > 0) {
        const apiKeys = { 
            google: Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY') || '', 
            openai: Deno.env.get('OPENAI_API_KEY') || '',
            deepseek: Deno.env.get('DEEPSEEK_API_KEY') || '',
            mistral: Deno.env.get('MISTRAL_API_KEY') || '',
            anthropic: Deno.env.get('ANTHROPIC_API_KEY') || ''
        };

        // Prompt ultra-minimaliste pour coûter le moins cher possible
        const systemPrompt = "Reply exactly 'OK'. No formatting.";
        const userPrompt = "Status?";
        const maxTokens = 5;

        for (const p of activeProviders) {
            let llmStatus = 'success';
            let llmError = null;
            let tokensUsed = 0;
            let actualProvider = p.provider_name; // Pour tracer qui a réellement répondu
            let fallbackErrorsToLog: any[] = [];

            try {
                const res = await LLMFactory.generate(p.provider_name, p.model_id, apiKeys, systemPrompt, userPrompt, false, maxTokens);
                tokensUsed = res.usage || 0;
                actualProvider = res.provider || p.provider_name; // Récupère le sauveur (ex: openai)
                
                // Si la Factory a déclenché des secours, on les isole
                if (res.fallbackErrors && res.fallbackErrors.length > 0) {
                    fallbackErrorsToLog = res.fallbackErrors;
                }
            } catch (e: any) {
                llmStatus = 'error';
                llmError = e.message;
                // En cas de crash total, actualProvider reste p.provider_name
            }

            // 1. Enregistrer les échecs silencieux (Le correctif du bug)
            for (const fbError of fallbackErrorsToLog) {
                await supabaseAdmin.from('ai_usage_logs').insert({
                    action_type: 'health_check',
                    mode: 'system',
                    provider: fbError.provider,
                    model_used: 'fallback-triggered', // Respect de la règle page 11
                    tokens_total: 0,
                    status: 'error',
                    error_message: fbError.error,
                    created_at: new Date().toISOString()
                });
            }

            // 2. Enregistrer le résultat final (Succès du sauveur, ou Crash total)
            await supabaseAdmin.from('ai_usage_logs').insert({
                action_type: 'health_check',
                mode: 'system',
                provider: actualProvider, // On attribue le succès à la bonne IA
                model_used: p.model_id,
                tokens_total: tokensUsed,
                status: llmStatus,
                error_message: llmError,
                created_at: new Date().toISOString()
            });
        }
    }

    return new Response(JSON.stringify({ success: true, message: "CRON Health check completed successfully." }), {
        headers: { 'Content-Type': 'application/json' }
    });

  } catch (err: any) {
    console.error("Health check critical failure:", err);
    return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
  }
});