import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { rateLimit } from '@/lib/rate-limit';
import { sendEmail } from '@/lib/email/send';
import { logoAttachment } from '@/emails/shared';
import { renderPasswordResetSelfEmail } from '@/emails/passwordResetSelfTemplate';
import { validateEmail } from '@/lib/validation';
import { SITE_URL } from '@/lib/receipt';
import { hashResetToken, newResetToken, RESET_TOKEN_TTL_MS } from '@/lib/reset-token';

// POST /api/password-reset — « mot de passe oublié » (PUBLIC). Body : { email }.
//
// Le mot de passe actuel n'est PAS touché : un lien à usage unique est envoyé, et l'utilisateur
// choisit lui-même son nouveau mot de passe (cf. ./confirm). Demander un lien ne bloque donc personne.
// Réponse volontairement neutre (ne révèle pas si l'email existe).
const MAX_PAR_FENETRE = 2;
const FENETRE_MS = 30 * 60_000;

export async function POST(request: NextRequest) {
  const limited = rateLimit(request, 'password-reset', 5, 300_000); // 5 / 5 min / IP
  if (limited) return limited;
  try {
    const { email } = await request.json();
    const clean = String(email ?? '').trim().toLowerCase();
    if (validateEmail(clean, true)) return NextResponse.json({ error: 'Email requis' }, { status: 400 });

    const user = await prisma.user.findFirst({ where: { email: { equals: clean, mode: 'insensitive' }, active: true } });

    // On répond toujours "ok" pour ne pas révéler l'existence du compte
    // Limite PAR COMPTE (en base, donc valable sur Vercel) : 2 réinitialisations max par fenêtre de
    // 30 min — empêche de bloquer quelqu'un dehors en boucle. Au-delà : réponse neutre, rien ne change.
    const maintenant = Date.now();
    const fenetreOuverte = !!user?.resetWindowStart && maintenant - user.resetWindowStart.getTime() < FENETRE_MS;
    const limiteAtteinte = fenetreOuverte && (user?.resetWindowCount ?? 0) >= MAX_PAR_FENETRE;

    if (user && !limiteAtteinte) {
      const token = newResetToken();
      await prisma.user.update({
        where: { id: user.id },
        data: {
          resetWindowStart: fenetreOuverte ? user.resetWindowStart : new Date(),
          resetWindowCount: fenetreOuverte ? { increment: 1 } : 1,
          resetTokenHash: hashResetToken(token),
          resetTokenExpires: new Date(Date.now() + RESET_TOKEN_TTL_MS),
        },
      });

      // Attendu avant de répondre : sur Vercel la fonction est gelée dès que la réponse part.
      // L'adresse du site vient de la configuration, jamais de la requête (pas de lien détourné).
      const mail = renderPasswordResetSelfEmail({ name: user.name, link: `${SITE_URL}/reinitialiser/${token}` });
      const envoi = await sendEmail({ to: user.email, subject: mail.subject, html: mail.html, attachments: [logoAttachment] });
      if (!envoi.success) console.error('[password-reset] E-mail du lien NON envoyé :', envoi.error);
    }

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: 'Échec de la demande' }, { status: 500 });
  }
}
