import { NextRequest, NextResponse } from 'next/server';
import { guardDocs, isKind } from '@/lib/documents/guard';
import { checkNumber } from '@/lib/documents/numbering';

// GET /api/documents/check-number?kind=BL&number=BL016-2026&excludeId=… — ce numéro est-il déjà pris ? Sinon rien ; si oui, variante « bis » libre.
export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const kind = sp.get('kind');
    if (!isKind(kind)) return NextResponse.json({ error: 'Type de document invalide' }, { status: 400 });
    const guard = await guardDocs(kind);
    if (guard.error) return guard.error;
    return NextResponse.json(await checkNumber(kind, sp.get('number') ?? '', sp.get('excludeId')));
  } catch (e) {
    console.error('[documents/check-number]', e);
    return NextResponse.json({ error: 'Vérification impossible' }, { status: 500 });
  }
}
