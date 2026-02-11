import { serve } from "https://deno.land/std@0.168.0/http/server.ts"

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')
const ADMIN_EMAIL = Deno.env.get('ADMIN_EMAIL')

serve(async (req) => {
  try {
    if (!RESEND_API_KEY || !ADMIN_EMAIL) {
      throw new Error("Configuration manquante")
    }

    const payload = await req.json()
    const user = payload.record 
    
    // Sécurité : si pas d'user, on sort
    if (!user) {
      return new Response(JSON.stringify({ message: "Pas de données" }), { status: 200 })
    }

    console.log(`Envoi notification pour : ${user.email}`)

    // --- LE DESIGN DU MAIL ---
    const emailHtml = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
      </head>
      <body style="background-color: #f3f4f6; font-family: sans-serif; -webkit-font-smoothing: antialiased; font-size: 16px; line-height: 1.4; margin: 0; padding: 0;">
        <div style="padding: 40px 20px;">
          
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.05);">
            
            <div style="background-color: #2563EB; padding: 24px; text-align: center;">
              <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: bold;">Nouvel Utilisateur 🎉</h1>
            </div>

            <div style="padding: 32px;">
              <p style="color: #4b5563; margin-bottom: 24px;">Un nouvel utilisateur vient de s'inscrire sur <strong>Scinuance</strong>. Voici son profil :</p>
              
              <table style="width: 100%; border-collapse: collapse;">
                <tr>
                  <td style="padding: 12px 0; border-bottom: 1px solid #e5e7eb; color: #6b7280; width: 40%;">Email</td>
                  <td style="padding: 12px 0; border-bottom: 1px solid #e5e7eb; color: #111827; font-weight: 500;">${user.email}</td>
                </tr>
                <tr>
                  <td style="padding: 12px 0; border-bottom: 1px solid #e5e7eb; color: #6b7280;">Pays</td>
                  <td style="padding: 12px 0; border-bottom: 1px solid #e5e7eb; color: #111827; font-weight: 500;">${user.country || 'Non renseigné'} 🌍</td>
                </tr>
                <tr>
                  <td style="padding: 12px 0; border-bottom: 1px solid #e5e7eb; color: #6b7280;">Rôle (CSP)</td>
                  <td style="padding: 12px 0; border-bottom: 1px solid #e5e7eb; color: #111827; font-weight: 500;">${user.professional_role || 'Non renseigné'} 🎓</td>
                </tr>
                 <tr>
                  <td style="padding: 12px 0; border-bottom: 1px solid #e5e7eb; color: #6b7280;">Date</td>
                  <td style="padding: 12px 0; border-bottom: 1px solid #e5e7eb; color: #111827;">${new Date().toLocaleDateString('fr-FR')} à ${new Date().toLocaleTimeString('fr-FR')}</td>
                </tr>
              </table>

              <div style="margin-top: 32px; text-align: center;">
                <a href="https://supabase.com/dashboard/project/wlrymgedvbxtbunujdpa/editor/profiles" 
                   style="background-color: #2563EB; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: bold; display: inline-block;">
                   Voir dans la Base de Données
                </a>
              </div>
            </div>

            <div style="background-color: #f9fafb; padding: 16px; text-align: center; font-size: 12px; color: #9ca3af;">
              Notification automatique envoyée par Scinuance Bot 🤖
            </div>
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
        subject: `🚀 Inscription : ${user.email}`,
        html: emailHtml,
      }),
    })

    const data = await res.json()
    return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' }, status: 200 })

  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
})