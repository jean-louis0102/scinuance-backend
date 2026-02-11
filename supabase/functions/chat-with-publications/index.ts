import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from '../_shared/cors.ts'
import { LLMFactory } from '../_shared/llm-factory.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const { messages, publications, question } = await req.json();

    // 1. CONFIGURATION
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);
    
    // Switch Provider
    const { data: providerData } = await supabase
        .from('llm_providers')
        .select('provider_name')
        .eq('is_active', true)
        .maybeSingle();

    const activeProvider = providerData?.provider_name || 'google';

    const apiKeys = {
        google: Deno.env.get('GEMINI_API_KEY') || '',
        openai: Deno.env.get('OPENAI_API_KEY') || ''
    };

    // 2. CONTEXTE (RAG)
    const docsContext = publications?.map((p:any, i:number) => 
        `[Ref ${i+1}] Titre: ${p.title} (${p.year})\nAbstract: ${p.abstract ? p.abstract.substring(0, 400) : 'N/A'}...`
    ).join('\n\n') || "Pas de contexte publication.";

    const systemPrompt = `Tu es l'assistant Scinuance.
    Ton rôle est de répondre aux questions sur les publications scientifiques fournies.
    Réponds en Français. Cite les sources [Ref X].`;

    // Formatage historique
    const historyText = messages?.map((m: any) => 
        `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`
    ).join('\n\n') || "";

    const userPrompt = `Contexte :\n${docsContext}\n\nHistorique :\n${historyText}\n\n---\nQuestion : "${question || (messages && messages[messages.length-1]?.content) || ''}"`;

    // 3. APPEL USINE
    const response = await LLMFactory.generate(
        activeProvider,
        apiKeys,
        systemPrompt,
        userPrompt,
        false
    );

    // 4. RÉPONSE STRICTE POUR LE FRONTEND
    return new Response(
        JSON.stringify({ 
            success: true,        // OBLIGATOIRE (Ligne 208 du frontend)
            message: response.text, // OBLIGATOIRE (Ligne 208 du frontend)
            
            // Métadonnées utiles
            tokensUsed: response.usage,
            provider: response.provider
        }), 
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error("Chat Error:", error);
    return new Response(JSON.stringify({ success: false, error: error.message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
})