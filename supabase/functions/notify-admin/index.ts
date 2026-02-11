// On utilise la syntaxe native Deno.serve (comme process-question)
// Pas besoin d'importer 'serve' depuis deno.land

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')
const ADMIN_EMAIL = Deno.env.get('ADMIN_EMAIL')

Deno.serve(async (req) => {
  try {
    // Vérification configuration
    if (!RESEND_API_KEY || !ADMIN_EMAIL) {
        console.error("❌ Configuration manquante : Vérifier .env.local");
        throw new Error("Configuration API manquante (Resend ou Email Admin)")
    }

    const payload = await req.json()
    const user = payload.record 
    
    if (!user) {
      return new Response(JSON.stringify({ message: "Pas de données utilisateur" }), { 
          headers: { 'Content-Type': 'application/json' },
          status: 200 
      })
    }

    // --- DÉTECTION ENVIRONNEMENT ---
    const isProd = Deno.env.get('DENO_DEPLOYMENT_ID') !== undefined;
    const envIcon = isProd ? '🚀' : '🧪';
    const envName = isProd ? 'Production' : 'Labo Local';

    console.log(`[${envName}] Préparation email pour : ${user.email}`)

    // --- LE DESIGN DU MAIL ---
    const emailHtml = `
      <!DOCTYPE html>
      <html>
      <head><meta charset="utf-8"></head>
      <body style="background-color: #f3f4f6; font-family: sans-serif; padding: 20px;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; overflow: hidden;">
            <div style="background-color: ${isProd ? '#2563EB' : '#10B981'}; padding: 24px; text-align: center;">
              <h1 style="color: #ffffff; margin: 0;">${envIcon} Nouvel Utilisateur (${envName})</h1>
            </div>
            <div style="padding: 20px;">
              <p>Email: <strong>${user.email}</strong></p>
              <p>Pays: ${user.country || 'N/A'}</p>
              <p>Rôle: ${user.professional_role || 'N/A'}</p>
            </div>
        </div>
      </body>
      </html>
    `

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${RESEND_API_KEY}`,
      },
      body: JSON.stringify({
        from: 'Scinuance Bot <onboarding@resend.dev>',
        to: ADMIN_EMAIL,
        subject: `${envIcon} Inscription : ${user.email}`,
        html: emailHtml,
      }),
    })

    const data = await res.json()
    
    if (!res.ok) {
        console.error("❌ Erreur Resend:", data);
        throw new Error(`Erreur envoi email: ${JSON.stringify(data)}`);
    }

    return new Response(JSON.stringify(data), { 
        headers: { 'Content-Type': 'application/json' }, 
        status: 200 
    })

  } catch (error) {
    console.error("❌ Erreur Notify-Admin:", error.message);
    return new Response(JSON.stringify({ error: error.message }), { 
        status: 500, 
        headers: { 'Content-Type': 'application/json' } 
    })
  }
})