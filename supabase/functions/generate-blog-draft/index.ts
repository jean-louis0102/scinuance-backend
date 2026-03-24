import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from '../_shared/cors.ts'
import { LLMFactory } from '../_shared/llm-factory.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    // --- Authentification ---
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ success: false, error: "ERR_UNAUTHORIZED" }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const supabaseUrl = Deno.env.get('REMOTE_SUPABASE_URL') || Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('REMOTE_SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    const { data: { user } } = await supabaseAdmin.auth.getUser(authHeader.replace('Bearer ', ''));
    if (!user) {
      return new Response(JSON.stringify({ success: false, error: "ERR_UNAUTHORIZED" }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // --- Vérification du rôle admin ---
    const { data: roleData } = await supabaseAdmin
      .from('user_roles')
      .select('role')
      .eq('user_id', user.id)
      .eq('role', 'admin')
      .maybeSingle();

    if (!roleData) {
      return new Response(JSON.stringify({ success: false, error: "ERR_FORBIDDEN" }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // --- Extraction du body ---
    const {
      question,
      consensus = '',
      summary,
      chat_messages = [],
      sources,
      keywords = []
    } = await req.json();

    if (!question || !summary || !sources) {
      return new Response(JSON.stringify({ success: false, error: "ERR_MISSING_FIELDS" }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // --- Lecture du prompt depuis ai_config ---
    const { data: configData } = await supabaseAdmin.from('ai_config').select('key, value');
    const config = new Map(configData?.map((row: any) => [row.key, row.value]) || []);

    const blogDraftPrompt = config.get('blog_draft_prompt');
    if (!blogDraftPrompt) {
      return new Response(JSON.stringify({ success: false, error: "ERR_PROMPT_NOT_FOUND" }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // --- Récupération du provider actif ---
    const { data: providerData } = await supabaseAdmin.from('llm_providers').select('*').eq('is_active', true).maybeSingle();
    const activeProvider = providerData?.provider_name || 'google';
    const activeModel = providerData?.model_id || 'gemini-2.0-flash-001';

    const apiKeys = {
      google: Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY') || '',
      openai: Deno.env.get('OPENAI_API_KEY') || '',
      deepseek: Deno.env.get('DEEPSEEK_API_KEY') || '',
      mistral: Deno.env.get('MISTRAL_API_KEY') || '',
      anthropic: Deno.env.get('ANTHROPIC_API_KEY') || ''
    };

    // --- Construction du message utilisateur ---
    const chatBlock = (chat_messages as any[]).length > 0
      ? (chat_messages as any[]).map((m: any) => `User: ${m.user}\nAssistant: ${m.assistant}`).join('\n\n')
      : '(none)';

    const sourcesBlock = (sources as any[])
      .map((s: any, i: number) => `[${i + 1}] ${s.title || s} (${s.year || ''})`)
      .join('\n');

    const todayDate = new Date().toISOString().split('T')[0];

    const userMessage = `TODAY_DATE: ${todayDate}
QUESTION: ${question}
CONSENSUS: ${consensus}
KEYWORDS: ${(keywords as string[]).join(', ')}
SUMMARY:
${summary}
CHAT EXCHANGES (if any):
${chatBlock}
SOURCES:
${sourcesBlock}`;

    // --- Appel LLMFactory ---
    console.log(`🚀 generate-blog-draft: Provider=${activeProvider}, Model=${activeModel}`);

    const response = await LLMFactory.generate(
      activeProvider,
      activeModel,
      apiKeys,
      blogDraftPrompt,
      userMessage,
      true,  // jsonMode
      4000
    );

    // --- Nettoyage et parsing JSON ---
    const clean = response.text.replace(/```[a-zA-Z]*\n?/ig, '').replace(/```/g, '').trim();
    let draft: any;
    try {
      draft = JSON.parse(clean);
    } catch (_e) {
      return new Response(JSON.stringify({ success: false, error: "ERR_INVALID_JSON_RESPONSE" }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // --- Log ai_usage_logs ---
    await supabaseAdmin.from('ai_usage_logs').insert({
      user_id: user.id,
      action_type: 'blog_draft',
      mode: 'admin',
      provider: response.provider,
      model_used: response.provider === activeProvider ? activeModel : 'fallback-model',
      tokens_total: response.usage,
      status: 'success',
      error_message: null,
      created_at: new Date().toISOString()
    });

    return new Response(JSON.stringify({
      success: true,
      draft,
      tokensUsed: response.usage,
      provider: response.provider
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (error: any) {
    console.error("❌ Critical Error generate-blog-draft:", error);
    return new Response(JSON.stringify({ success: false, error: "ERR_BLOG_DRAFT_FAILED" }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
