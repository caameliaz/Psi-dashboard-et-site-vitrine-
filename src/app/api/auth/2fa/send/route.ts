import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { randomInt } from 'crypto';
import { prisma } from '@/lib/prisma';
import { rateLimit } from '@/lib/rate-limit';
import { takeAttempt } from '@/lib/login-guard';
import { sendEmail } from '@/lib/email/send';
import { logoAttachment } from '@/emails/shared';
import { renderTwoFactorCodeEmail } from '@/emails/twoFactorCodeTemplate';
import { validateEmail } from '@/lib/validation';

// POST /api/auth/2fa/send — étape 1 du login : vérifie email+mot de passe,
// puis génère et envoie par email un code à 6 chiffres (valable 5 min).
// L'étape 2 (vérification du code) se fait via NextAuth (authorize).
export async function POST(request: NextRequest) {
  const limited = rateLimit(request, 'login-2fa-send', 8, 15 * 60_000); // 8 / 15 min / IP
  if (limited) return limited;

  try {
    const { email, password } = await request.json();
    const clean = String(email ?? '').trim().toLowerCase();
    if (validateEmail(clean, true) || !password) {
      return NextResponse.json({ error: 'Identifiant ou mot de passe incorrect.' }, { status: 400 });
    }

    const attempt = await takeAttempt('login', clean);
    if (!attempt) {
      return NextResponse.json({ error: 'Trop de tentatives. Réessayez dans 15 minutes.' }, { status: 429 });
    }

    // Insensible à la casse (cf. auth.ts) : l'adresse enregistrée peut contenir des majuscules
    const user = await prisma.user.findFirst({ where: { email: { equals: clean, mode: 'insensitive' } } });
    if (!user || !user.active) {
      return NextResponse.json({ error: 'Identifiant ou mot de passe incorrect.' }, { status: 401 });
    }

    const passwordMatch = await bcrypt.compare(String(password), user.password);
    if (!passwordMatch) {
      return NextResponse.json({ error: 'Identifiant ou mot de passe incorrect.' }, { status: 401 });
    }

    await attempt.release(); // mot de passe juste : cet essai ne compte pas

    // Compte exempté (temporairement) du code par email : mot de passe seul.
    // Le client enchaîne directement sur signIn, qui refait la vérification.
    if (user.twoFactorDisabled) {
      return NextResponse.json({ success: true, skipOtp: true });
    }

    // Identifiants valides → génère un code à 6 chiffres, valable 5 min, usage unique
    const code = String(randomInt(100000, 1000000));
    await prisma.user.update({
      where: { id: user.id },
      data: {
        twoFactorCode: code,
        twoFactorExpires: new Date(Date.now() + 5 * 60_000),
        twoFactorAttempts: 0,
      },
    });

    const mail = renderTwoFactorCodeEmail({ name: user.name, code });
    const result = await sendEmail({ to: user.email, subject: mail.subject, html: mail.html, attachments: [logoAttachment] });
    if (!result.success) {
      console.error('[2fa/send] envoi email échoué:', result.error);
      return NextResponse.json({ error: "Échec de l'envoi du code. Réessayez." }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: 'Échec de la demande' }, { status: 500 });
  }
}
