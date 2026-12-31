import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { rateLimit } from '@/lib/rate-limit';
import { LOGIN_LOG_VIEWER_EMAILS } from '@/lib/audit';
import { pushSSE } from '@/lib/sse-bus';
import { sendPushToUsers } from '@/lib/push';

// POST /api/signaler — bouton « Signaler » de l'admin, ouvert à tous les comptes (lecture seule comprise).
// Body : { message, page }. La notification part à la propriétaire et au compte « admin2 » uniquement.
export async function POST(request: NextRequest) {
  const limited = rateLimit(request, 'signaler', 5, 10 * 60_000);
  if (limited) return limited;
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });

  try {
    const body = await request.json();
    const text = String(body.message ?? '').trim();
    if (text.length < 3 || text.length > 500) {
      return NextResponse.json({ error: 'Décrivez le problème en 3 à 500 caractères.' }, { status: 400 });
    }
    // Page d'où part le signalement : un chemin de l'admin seulement (elle devient le lien de la notification)
    const page = /^\/admin(\/[\w\-/]*)?$/.test(String(body.page ?? '')) ? String(body.page) : '/admin/dashboard';

    const targets = await prisma.user.findMany({
      where: { active: true, OR: LOGIN_LOG_VIEWER_EMAILS.map((email) => ({ email: { equals: email, mode: 'insensitive' as const } })) },
      select: { id: true },
    });
    const ids = targets.map((u) => u.id).filter((id) => id !== session.user.id);
    if (!ids.length) return NextResponse.json({ error: 'Aucun destinataire disponible.' }, { status: 503 });

    const title = 'Signalement';
    const message = `${session.user.name ?? session.user.email} — ${text} (page ${page})`;
    const notif = await prisma.notification.create({
      data: { type: 'ACTION_AUTRE', title, message, link: page, reads: { create: ids.map((userId) => ({ userId, read: false })) } },
    });
    pushSSE('activity', { id: notif.id, type: notif.type, title, message, createdAt: notif.createdAt.toISOString() }, ids);
    // Attendu : sur Vercel, un envoi lancé sans await peut ne jamais partir
    await sendPushToUsers(ids, { title, body: message, url: page, tag: notif.id }).catch(console.error);

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error('[signaler]', e);
    return NextResponse.json({ error: 'Envoi impossible. Réessayez.' }, { status: 500 });
  }
}
