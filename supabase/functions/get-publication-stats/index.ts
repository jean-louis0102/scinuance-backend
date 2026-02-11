import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from '../_shared/cors.ts';
import { LLMFactory } from '../_shared/llm-factory.ts'; // ✅ On utilise la Factory standardisée

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const { question, keywords, startYear, endYear } = await req.json();
    let finalKeywords: string[] = [];

    if (keywords && Array.isArray(keywords) && keywords.length > 0) {
      finalKeywords = keywords;
    } 
    else if (question) {
      console.log("🤖 (IA) Tentative extraction pour :", question);

      try {
        // --- 1. RECUPERATION CONFIG ADMIN (Règle 2 & 3) ---
        const { data: configData } = await supabase
          .from('ai_config')
          .select('key, value')
          .in('key', ['keyword_extraction_prompt', 'max_keywords']);

        const configMap = new Map(configData?.map((item: any) => [item.key, item.value]) || []);

        const rawPrompt = configMap.get('keyword_extraction_prompt') || "Extract scientific keywords.";
        
        // Gestion de la limite de mots-clés
        let limit = 3;
        if (configMap.has('max_keywords')) {
            const parsed = parseInt(configMap.get('max_keywords')!, 10);
            if (!isNaN(parsed) && parsed > 0) limit = parsed;
        }

        // Prompt final
        const systemPrompt = rawPrompt + `\nIMPORTANT: Extract exactly ${limit} keywords/phrases. Return a JSON Array of strings.`;

        // --- 2. RECUPERATION DU MODELE ACTIF (Règle 1) ---
        // On regarde quel modèle est activé dans l'Admin
        const { data: providerData } = await supabase
            .from('llm_providers')
            .select('*')
            .eq('is_active', true)
            .maybeSingle();

        // Valeurs par défaut si la DB est vide, mais sinon on prend la DB
        const activeProvider = providerData?.provider_name || 'google';
        const activeModel = providerData?.model_id || 'gemini-2.0-flash-001';

        console.log(`🚀 Extraction via ${activeProvider} (${activeModel})`);

        // --- 3. PREPARATION DES CLES ---
        const apiKeys = { 
            google: Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY') || '', 
            openai: Deno.env.get('OPENAI_API_KEY') || '',
            deepseek: Deno.env.get('DEEPSEEK_API_KEY') || '',
            mistral: Deno.env.get('MISTRAL_API_KEY') || ''
        };

        // --- 4. APPEL VIA LA FACTORY (Règle 1) ---
        // On utilise la même logique que process-question
        let response;
        try {
            response = await LLMFactory.generate(
                activeProvider, 
                activeModel, 
                apiKeys, 
                systemPrompt, 
                `Extract keywords for: "${question}"`, 
                true // jsonMode = true
            );
        } catch (factoryError) {
            console.warn("⚠️ Erreur Factory principale, fallback Google...", factoryError);
            response = await LLMFactory.generate('google', 'gemini-2.0-flash-001', apiKeys, systemPrompt, `Extract keywords for: "${question}"`, true);
        }

        // --- 5. NETTOYAGE ET FORMATAGE ---
        const cleanJson = response.text.replace(/```json/g, '').replace(/```/g, '').trim();
        let extracted = JSON.parse(cleanJson);
        
        // Application de la limite stricte (Règle 2 - Paramètre Admin)
        if (Array.isArray(extracted)) {
            if (extracted.length > limit) {
                console.log(`✂️ Truncating keywords from ${extracted.length} to ${limit}`);
                extracted = extracted.slice(0, limit);
            }
            finalKeywords = extracted;
        } else {
            finalKeywords = [question];
        }
        
        console.log(`✅ (IA) Mots-clés extraits :`, finalKeywords);

      } catch (err) {
        console.error("⚠️ Erreur IA globale:", err.message);
        finalKeywords = [question];
      }
    } else {
      throw new Error("Aucune question fournie.");
    }

    // --- SUITE STANDARD (SEMANTIC SCHOLAR) ---
    // (Cette partie ne change pas)
    const currentYear = new Date().getFullYear();
    const effectiveStartYear = startYear || (currentYear - 10);
    const effectiveEndYear = endYear || currentYear;
    const yearFilter = `${effectiveStartYear}-${effectiveEndYear}`;
    const searchQuery = finalKeywords.join(' ').replace(/[^\w\s\-\.]/gi, ''); 

    const apiUrl = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(searchQuery)}&limit=100&year=${yearFilter}&fields=paperId,year`;
    
    const s2Response = await fetch(apiUrl, { headers: { 'x-api-key': Deno.env.get('SEMANTIC_SCHOLAR_API_KEY') || '' } });
    let data = { total: 0, data: [] };
    if (s2Response.ok) data = await s2Response.json();

    const papers = data.data || [];
    const yearStats: { [key: string]: number } = {};
    papers.forEach((p: any) => { if (p.year) yearStats[p.year] = (yearStats[p.year] || 0) + 1; });

    const yearData = [];
    for (let y = effectiveStartYear; y <= effectiveEndYear; y++) {
      yearData.push({ year: y, count: yearStats[y.toString()] || 0 });
    }

    return new Response(JSON.stringify({
        success: true,
        totalPublications: data.total || 0,
        yearDistribution: yearData,
        extractedKeywords: finalKeywords,
        startYear: effectiveStartYear,
        endYear: effectiveEndYear
      }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    return new Response(JSON.stringify({ success: false, error: error.message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});