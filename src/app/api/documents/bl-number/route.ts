import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { guardDocs } from '@/lib/documents/guard';
import { suggestBlNumber } from '@/lib/documents/numbering';

// GET /api/documents/bl-number?invoiceNumber=F 012/2025&orderId=…|quoteId=… (ADMIN)
// Numéro de BL correspondant à un numéro de facture saisi (« BL-F 012/2025 », ou « bis » s'il y a déjà un BL) + avertissement
// si ce numéro de facture est déjà celui d'une facture émise ou d'une AUTRE commande / d'un AUTRE devis.
export async function GET(request: NextRequest) {
  try {
    const guard = await guardDocs('ADMIN');
    if (guard.error) return guard.error;
    const sp = request.nextUrl.searchParams;
    const inv = (sp.get('invoiceNumber') ?? '').trim();
    if (!inv) return NextResponse.json({ error: 'Numéro de facture manquant' }, { status: 400 });
    const orderId = sp.get('orderId'), quoteId = sp.get('quoteId');

    const s = await suggestBlNumber(new Date().getFullYear(), { invoiceNumber: inv, vatEnabled: true });
    const [facture, order, quote] = await Promise.all([
      prisma.document.findFirst({ where: { type: 'FACTURE', number: inv }, select: { id: true } }),
      prisma.order.findFirst({ where: { invoiceNumber: inv, ...(orderId ? { id: { not: orderId } } : {}) }, select: { ref: true } }),
      prisma.quote.findFirst({ where: { invoiceNumber: inv, ...(quoteId ? { id: { not: quoteId } } : {}) }, select: { ref: true } }),
    ]);
    const takenBy = facture ? 'une facture déjà émise' : order ? `la commande ${order.ref}` : quote ? `le devis ${quote.ref}` : null;
    return NextResponse.json({ number: s.number, withInvoice: s.withInvoice, bis: s.bis, takenBy });
  } catch (e) {
    console.error('[documents/bl-number]', e);
    return NextResponse.json({ error: 'Calcul impossible' }, { status: 500 });
  }
}
