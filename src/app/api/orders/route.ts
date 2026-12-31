import { NextRequest, NextResponse } from 'next/server';
import { scanLowStock } from '@/lib/low-stock';
import { auth } from '@/lib/auth';
import { requirePermission, seesAll } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { createNotif } from '@/lib/notifications';
import { generateOrderRef } from '@/lib/generate-ref';
import { pushSSE } from '@/lib/sse-bus';
import { createAudit } from '@/lib/audit';
import { syncInvoiceNumber } from '@/lib/documents/reservation';
import { rateLimit } from '@/lib/rate-limit';
import { validateEmail, validatePhone, validateText, validateQuantity, validatePositiveNumber, firstError } from '@/lib/validation';
import { resolveClientVisibility } from '@/lib/leave';
import { saveInfoToClientProfile } from '@/lib/client-profile';
import { WHERE_HORS_ROLLINK, WHERE_ROLLINK_SEULEMENT } from '@/lib/order-filters';

export async function GET(request: NextRequest) {
  const guard = await requirePermission('voir_commandes');
  if (guard.error) return guard.error;

  // ?from=<ISO> → ne renvoie que les commandes créées depuis cette date (perf : filtre par période)
  const fromParam = request.nextUrl.searchParams.get('from');
  const from = fromParam ? new Date(fromParam) : null;

  // ?source=rollink → UNIQUEMENT les commandes RollLink (toggle de la page Commandes).
  // Sans ce paramètre → tout SAUF RollLink (elles ne sont jamais mélangées aux autres).
  const rollinkOnly = request.nextUrl.searchParams.get('source')?.toLowerCase() === 'rollink';
  const whereClause: any = { ...(rollinkOnly ? WHERE_ROLLINK_SEULEMENT : WHERE_HORS_ROLLINK) };

  // Filtre par date si fourni
  if (from && !isNaN(from.getTime())) {
    whereClause.createdAt = { gte: from };
  }

  // Sécurité serveur (PAS un filtre front) : un EMPLOYEE ne voit que les commandes de
  // ses clients assignés (+ ceux confiés le temps d'un congé dont il est remplaçant),
  // et pour ces derniers, seulement depuis le début de l'intérim sauf si l'admin a
  // coché "voir tout l'historique" sur ce congé (cf. src/lib/leave.ts).
  if (!seesAll(guard.session!.user)) {
    const userId = guard.session!.user.id;
    const { historyClientIds, interimSince } = await resolveClientVisibility(userId);

    const orConditions: any[] = [
      { assignedToId: userId }, // ses propres commandes (ex: passées pour un client non-assigné)
      { clientId: { in: historyClientIds } },
      ...interimSince.map(({ clientId, since }) => ({
        clientId,
        createdAt: { gte: since },
      })),
    ];
    whereClause.AND = [...(whereClause.AND ?? []), { OR: orConditions }];
  }

  try {
    const orders = await prisma.order.findMany({
      where: Object.keys(whereClause).length > 0 ? whereClause : undefined,
      include: {
        client: { omit: { photo: true }, include: { phones: true } },
        items: {
          include: {
            // `photo` (base64) n'est jamais affiché dans les commandes/devis — l'omettre
            // évite de le renvoyer pour chaque item à chaque appel (liste pollée /20s).
            product: { omit: { photo: true }, include: { category: { select: { id: true, name: true } } } },
            purchaseListItem: { select: { status: true } },
            productionListItem: { select: { status: true } },
          },
        },
        createdBy: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json(orders);
  } catch (error) {
    console.error('Error fetching orders:', error);
    return NextResponse.json({ error: 'Failed to fetch orders' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const limited = rateLimit(request, 'orders', 10, 60_000); // 10 commandes / min / IP
  if (limited) return limited;
  try {
    const body = await request.json();
    const session = await auth();
    // Visiteur du site (sans session) : on ne lui fait confiance pour aucun champ interne (fiche client visée,
    // assignation, facturation, TVA, prix) et on ne lui renvoie jamais de données de la base.
    const trusted = Boolean(session?.user?.id);

    const primaryPhone: string = body.client?.phone ?? '';
    const clientName: string = body.client?.name ?? '';
    const clientCompany: string = body.client?.company ?? '';

    const rawItems: { productId?: string | null; description?: string; quantity?: number; unitPrice?: number; metrage?: number }[] =
      Array.isArray(body.items) ? body.items : [];

    // Validation serveur (le client peut contourner la validation du navigateur)
    const vErr = firstError([
      validateText(clientName, 'Nom du client', 2, true, 200),
      validatePhone(primaryPhone, true),
      validateEmail(body.client?.email ?? ''),
      validateText(clientCompany, 'Entreprise', 0, false, 200),
      rawItems.length > 50 ? 'Trop de lignes (max 50).' : null,
      ...rawItems.map((it, i) => {
        if (it.description != null && String(it.description).length > 300) return `Description ligne ${i + 1} trop longue (300 caractères max).`;
        // Le prix saisi est utilisé pour les lignes libres, et pour les produits du catalogue
        // uniquement si la commande est créée par un utilisateur connecté (cf. `trusted`).
        if ((!it.productId || session?.user?.id) && it.unitPrice != null) return validatePositiveNumber(it.unitPrice, `Prix ligne ${i + 1}`);
        return null;
      }),
    ]);
    if (vErr) return NextResponse.json({ error: vErr }, { status: 400 });

    // 0. Identifiant explicite (commande créée DEPUIS une fiche client) :
    //    c'est la source la plus fiable, elle évite de créer un doublon quand
    //    le téléphone est saisi différemment (espaces, +213 vs 0…).
    let client = trusted && body.client?.id
      ? await prisma.client.findUnique({ where: { id: String(body.client.id) } })
      : null;

    // 1. Sinon cherche par téléphone
    if (!client) client = primaryPhone
      ? await prisma.client.findFirst({
          where: { phones: { some: { number: primaryPhone } } },
        })
      : null;

    // 2. Sinon cherche par entreprise (si fournie) ou par nom exact
    if (!client) {
      client = await prisma.client.findFirst({
        where: clientCompany
          ? { company: { equals: clientCompany, mode: 'insensitive' } }
          : { name: { equals: clientName, mode: 'insensitive' } },
      });
    }

    if (!client) {
      client = await prisma.client.create({
        data: {
          name: body.client.name,
          company: body.client.company ?? null,
          email: body.client.email ?? null,
          wilaya: body.client.wilaya,
          commune: body.client.commune ?? null,
          address: body.client.address ?? null,
          phones: {
            create: primaryPhone
              ? [{ number: primaryPhone, label: 'Principal', primary: true }]
              : [],
          },
        },
      });
    } else if (client.active === false) {
      // Le client était désactivé mais repasse commande → on le réactive
      // automatiquement (sinon il resterait invisible dans la liste).
      client = await prisma.client.update({
        where: { id: client.id },
        data: { active: true, deactivatedReason: null, deactivatedById: null, deactivatedAt: null },
      });
      createNotif({
        type: 'ACTION_AUTRE',
        title: 'Client réactivé',
        message: `${client.company ?? client.name} était désactivé et vient de passer une nouvelle demande — le compte a été réactivé automatiquement.`,
        adminOnly: true,
        clientId: client.id,
      }).catch(() => {});
    }

    // Choix fait dans le pop-up du formulaire : reporter sur la fiche client les infos saisies
    // qu'elle n'a pas (téléphone, email, commune). Sinon elles restent seulement sur la commande.
    // On n'écrase jamais une valeur déjà présente sur la fiche.
    if (body.client?.saveToProfile === true && session?.user?.id && client) {
      client = await saveInfoToClientProfile(client, { phone: primaryPhone, email: body.client?.email, commune: body.client?.commune });
    }

    const VALID_SOURCES =['SITE', 'ADMIN', 'WHATSAPP', 'TELEPHONE', 'AUTRE'];
    const source = trusted && VALID_SOURCES.includes(body.source) ? body.source : 'SITE';

    const ref = await generateOrderRef(client.wilaya);
    const validItems = rawItems.filter(
      (i) => ((i.productId && i.productId !== '') || (i.description && i.description.trim() !== '')) && (i.quantity ?? 0) > 0
    );

    if (validItems.length === 0) {
      return NextResponse.json({ error: 'Au moins un produit valide est requis' }, { status: 400 });
    }

    // Prix : jamais fait confiance au body pour un produit du catalogue — toujours
    // recalculé depuis la base pour empêcher une manipulation du prix côté client.
    const productIds = [...new Set(validItems.filter((i) => i.productId).map((i) => i.productId as string))];
    const dbProducts = productIds.length
      ? await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, price: true, reference: true, category: { select: { quoteOnly: true } } } })
      : [];
    // Catégorie « sur devis » (ex: papier médical) : pas de commande directe depuis le site public.
    if (!session?.user?.id) {
      const quoteOnlyRef = dbProducts.find((p) => p.category?.quoteOnly);
      if (quoteOnlyRef) {
        return NextResponse.json({ error: `Le produit ${quoteOnlyRef.reference} est disponible sur devis uniquement. Merci de faire une demande de devis.` }, { status: 400 });
      }
    }
    const priceById = new Map(dbProducts.map((p) => [p.id, p.price]));
    // Utilisateur connecté (admin/commercial) : son prix saisi prime sur le catalogue (remise,
    // prix négocié…). Commande du site public : prix catalogue imposé, 0 pour une ligne libre.
    // Date de règlement antérieure à aujourd'hui (heure d'Alger) → vente déjà réalisée : la
    // commande est créée directement Livrée, datée du jour de règlement (comme les ventes
    // importées — cf. ventes/import : createdAt = deliveredAt, sans mouvement de stock).
    const paymentDate = trusted && body.paymentDate ? new Date(body.paymentDate) : null;
    const todayAlgiers = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Algiers' });
    const paidInPast = Boolean(paymentDate && !isNaN(paymentDate.getTime()) && paymentDate.toISOString().slice(0, 10) < todayAlgiers);

    const order = await prisma.order.create({
      data: {
        ref,
        ...(paidInPast && { status: 'LIVRE' as const, createdAt: paymentDate!, deliveredAt: paymentDate! }),
        clientId: client.id,
        // Snapshot de ce qui a été saisi POUR CETTE commande (pas la fiche client
        // potentiellement dédupliquée sur un autre nom via le téléphone/l'entreprise).
        clientName: clientName || client.name,
        clientCompany: clientCompany || client.company || null,
        clientWilaya: body.client?.wilaya || client.wilaya || null,
        clientCommune: body.client?.commune || client.commune || null,
        // Numéro saisi pour CETTE commande (même si la fiche client n'a pas été mise à jour)
        clientPhone: primaryPhone || null,
        source: source as any,
        createdById: session?.user?.id ?? null,
        // Assignation : valeur fournie explicitement, sinon le responsable habituel du
        // client (Client.assignedToId), sinon le créateur (utilisateur connecté).
        assignedToId: (trusted ? body.assignedToId : null) ?? client.assignedToId ?? session?.user?.id ?? null,
        // Facturation / règlement (facultatifs)
        invoiceNumber: trusted ? body.invoiceNumber ?? null : null,
        paymentMethod: trusted ? body.paymentMethod ?? null : null,
        paymentDate: trusted && body.paymentDate ? new Date(body.paymentDate) : null,
        vatEnabled: trusted && Boolean(body.vatEnabled),
        items: {
          create: validItems.map((item) => ({
            productId: item.productId || null,
            description: item.productId ? null : (item.description ?? null),
            quantity: item.quantity as number,
            unitPrice: item.productId && !(trusted && item.unitPrice != null)
              ? (priceById.get(item.productId) ?? 0)
              : trusted ? Math.max(0, Number(item.unitPrice) || 0) : 0,
            metrage: item.metrage ?? null,
          })),
        },
      },
      include: { items: true, client: { omit: { photo: true }, include: { phones: true } } },
    });
    // TVA activée → le numéro de facture est réservé tout de suite (dans l'ordre, sans attendre « générer la facture »)
    if (order.vatEnabled && !order.invoiceNumber) {
      try { Object.assign(order, await syncInvoiceNumber('order', order.id)); } catch (e) { console.error('[orders] numéro de facture non réservé', e); }
    }

    // Vente créée directement Livrée : le pop-up du formulaire demande si on retire les produits du stock.
    // `adjustStock: true` → Disponible baisse de la quantité (plafonné à ce qui existe) ; sinon rien n'est touché.
    let stockDetail = '';
    if (paidInPast) {
      if (body.adjustStock === true) {
        const retraits: string[] = [];
        for (const it of order.items) {
          if (!it.productId) continue;
          const p = await prisma.product.findUnique({ where: { id: it.productId }, select: { reference: true, name: true, available: true } });
          if (!p) continue;
          const take = Math.min(Math.max(0, p.available), it.quantity);
          if (take > 0) await prisma.product.update({ where: { id: it.productId }, data: { available: { decrement: take } } });
          retraits.push(`${p.name || p.reference} −${take}${take < it.quantity ? ` (manque ${it.quantity - take})` : ''}`);
        }
        stockDetail = retraits.length ? ` — stock retiré : ${retraits.join(', ')}` : '';
      } else {
        stockDetail = ' — stock non modifié';
      }
    }

    const isAdmin = source !== 'SITE';
    const actorName = session?.user?.name ?? session?.user?.email ?? 'Agent';
    const clientLabel = client.company ?? client.name;
    // Commande du SITE = client externe → actorId null pour que TOUT LE MONDE reçoive la notif.
    const { notif, userIds } = await createNotif({
      type: isAdmin ? 'ACTION_AUTRE' : 'SITE_COMMANDE',
      title: isAdmin ? 'Nouvelle commande · Manuel' : 'Nouvelle commande · Site web',
      message: isAdmin
        ? `${actorName} a créé une commande pour ${clientLabel} (${order.ref ?? ''})`
        : `${clientLabel} a lancé une commande (${order.ref ?? ''})`,
      actorId: isAdmin ? (session?.user?.id ?? null) : null,
      orderId: order.id,
      selfToastMessage: isAdmin ? 'Vous avez créé une commande' : undefined,
    });

    pushSSE('new_order', {
      id: notif.id,
      type: notif.type,
      title: notif.title,
      message: notif.message,
      createdAt: notif.createdAt.toISOString(),
    }, userIds);
    createAudit({
      userId: session?.user?.id,
      action: 'Commande créée',
      entity: 'COMMANDE',
      entityId: order.id,
      detail: `${client.company ?? client.name} — ${validItems.length} article(s)${paidInPast ? ' — créée directement Livrée (date de règlement passée)' : ''}${stockDetail}`,
      orderId: order.id,
    });
    if (paidInPast && body.adjustStock === true) await scanLowStock(); // vente livrée directement : le stock a baissé
    // La commande complète contient la fiche client (email, téléphones, adresse) : réservée aux comptes connectés.
    return NextResponse.json(trusted ? order : { ok: true, ref: order.ref }, { status: 201 });
  } catch (error: any) {
    console.error('[POST /api/orders] ERROR:', error);
    // Le détail technique reste dans les journaux : jamais renvoyé au navigateur.
    return NextResponse.json({ error: 'Une erreur est survenue. Merci de réessayer.' }, { status: 500 });
  }
}
