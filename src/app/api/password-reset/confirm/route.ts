import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/prisma';
import { rateLimit } from '@/lib/rate-limit';
import { createNotif } from '@/lib/notifications';
import { sendEmail } from '@/lib/email/send';
import { logoAttachment } from '@/emails/shared';
import { renderPasswordResetRequestEmail } from '@/emails/passwordResetTemplate';
import { isOwnerEmail } from '@/lib/owner';
import { PASSWORD_CHANGED_ACTION, PASSWORD_RESET_NOTIF_TITLE } from '@/lib/audit';
import { recordSuccess } from '@/lib/login-guard';
import { hashResetToken } from '@/lib/reset-token';

// POST /api/password-reset/confirm — PUBLIC. Body : { token, password }. Le jeton du lien fait office de preuve.
export async function POST(request: NextRequest) {
  const limited = rateLimit(request, 'password-reset-confirm', 10, 300_000);
  if (limited) return limited;
  try {
    const { token, password } = await request.json();
    if (typeof token !== 'string' || typeof password !== 'string' || password.length < 6 || password.length > 72) {
      return NextResponse.json({ error: 'Le mot de passe doit faire entre 6 et 72 caractères.' }, { status: 400 });
    }

    const expired = () => NextResponse.json({ error: 'Ce lien a expiré ou a déjà servi. Refaites une demande.' }, { status: 400 });
    const where = { resetTokenHash: hashResetToken(token), resetTokenExpires: { gt: new Date() }, active: true };
    const user = await prisma.user.findFirst({ where, select: { id: true, name: true, email: true } });
    if (!user) return expired();

    // updateMany conditionnel : deux requêtes simultanées avec le même lien → une seule passe.
    const { count } = await prisma.user.updateMany({
      where: { ...where, id: user.id },
      data: {
        password: await bcrypt.hash(password, 10),
        resetTokenHash: null,
        resetTokenExpires: null,
        resetRequested: false,
        twoFactorCode: null, twoFactorExpires: null, twoFactorAttempts: 0,
        sessionVersion: { increment: 1 }, // déconnecte toutes les sessions ouvertes avec l'ancien mot de passe
      },
    });
    if (!count) return expired();
    await recordSuccess('login', user.email);

    // Traçabilité (sans le mot de passe) : notification aux admins, e-mail à la propriétaire.
    await createNotif({
      type: 'ACTION_AUTRE',
      title: PASSWORD_RESET_NOTIF_TITLE,
      message: `${user.name} (${user.email}) a choisi un nouveau mot de passe (lien « mot de passe oublié »).`,
      adminOnly: true,
      link: '/admin/settings/users',
    }).catch(console.error);
    // L'utilisateur vient de choisir son mot de passe : pas de rappel « choisissez le vôtre » (cf. api/profile).
    await prisma.auditLog
      .create({ data: { userId: user.id, action: PASSWORD_CHANGED_ACTION, entity: 'UTILISATEUR', entityId: user.id } })
      .catch(console.error);
    const admins = await prisma.user.findMany({ where: { role: 'ADMIN', active: true }, select: { email: true } });
    const mail = renderPasswordResetRequestEmail({ name: user.name, email: user.email });
    await Promise.allSettled(
      admins.filter((a) => isOwnerEmail(a.email))
        .map((a) => sendEmail({ to: a.email, subject: mail.subject, html: mail.html, attachments: [logoAttachment] })),
    );

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: 'Échec de la demande' }, { status: 500 });
  }
}
