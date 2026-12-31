'use client';
import { ReceiptSection } from '@/components/ui/ReceiptSection';
import { DocumentsSection } from '@/components/documents/DocumentsSection';

import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { StatusPill } from './StatusPill';
import { useRole } from '@/lib/role-context';
import { ClientAutocomplete } from './ClientAutocomplete';
import { AdminSelect } from './AdminSelect';
import { RefSelect } from './RefSelect';
import { toWhatsAppNumber } from '@/lib/validation';
import { orderToDetail, quoteToDetail } from '@/lib/request-detail';
import { escapeDeep, escapeHtml } from '@/lib/escape-html';

// Hook pour bloquer le scroll du body quand le panneau est ouvert
function useLockBodyScroll() {
  useEffect(() => {
    const originalStyle = window.getComputedStyle(document.body).overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = originalStyle;
    };
  }, []);
}

interface Template { id: string; title: string; content: string; category: string; }

const CATEGORY_LABEL: Record<string, string> = {
  CONFIRMATION: 'Confirmation', DEVIS: 'Devis', LIVRAISON: 'Livraison',
  RELANCE: 'Relance', AUTRE: 'Autre',
};

// Récapitulatif type facture : lignes détaillées + total, pour demander confirmation.
function buildRecap(item: RequestDetail): string {
  const items = item.items ?? [];
  const lignes = items.length
    ? items.map((i) => {
        const sousTotal = i.quantite * (i.prixUnitaire ?? 0);
        const prix = sousTotal > 0 ? ` = ${sousTotal.toLocaleString('fr-FR')} DA` : '';
        return `• ${i.designation} × ${i.quantite}${prix}`;
      }).join('\n')
    : `• ${item.produits}`;
  return `${lignes}\n─────────────\nTotal : ${item.montant}`;
}

function fillTemplate(content: string, item: RequestDetail, agentName?: string) {
  return content
    .replace(/\[Récapitulatif\]/g, buildRecap(item))
    .replace(/\[Nom\]/g, item.client)
    .replace(/\[Référence\]/g, item.ref)
    .replace(/\[Wilaya\]/g, item.wilaya ?? '')
    .replace(/\[Agent\]/g, agentName ?? 'notre équipe');
}

export interface RequestItem {
  designation: string;
  categorie?: string;
  quantite: number;
  prixUnitaire: number;
  metrage?: number | null;
  // État de résolution du stock pour cet article (cf. confirmStock, order-stock.ts) — sert
  // uniquement à expliquer pourquoi une demande Confirmée n'est pas encore Disponible.
  stockPath?: 'NONE' | 'FROM_STOCK' | 'PURCHASE_PENDING' | 'IN_PRODUCTION';
  resolvedQuantity?: number;
  // Statut de la ligne d'achat/production liée (A_COMMANDER/COMMANDE/RECU ou
  // A_PRODUIRE/BLOQUE/EN_COURS/PRODUIT), selon `stockPath`.
  listItemStatus?: string | null;
  // Id de la ligne de liste d'achat/production liée (cf. stockPath) — sert à charger le détail
  // "où est réservé ce stock" (commandes concernées) au dépli de la carte "État du stock".
  purchaseListItemId?: string | null;
  productionListItemId?: string | null;
}

// Détail d'une ligne d'achat/production (cf. GET /api/production-list|purchase-list/[id]) —
// `holders` = TOUTES les commandes/devis Confirmée ou Produite qui retiennent actuellement une
// part du réservé de ce produit (pas juste celles encore bloquées/en attente — cf.
// stock-traceability.ts::productStockHolders), avec la quantité exacte que CHACUNE retient.
interface StockLinkedParent { ref: string | null; clientName: string | null; clientCompany: string | null; client: { name: string; company: string | null } | null }
interface StockHolder { quantity: number; order?: StockLinkedParent; quote?: StockLinkedParent; status: 'Confirmée' | 'Produite' }
interface StockLineDetail {
  product: { available: number; reserved: number } | null;
  rawMaterial: { reference: string; name: string; unit: string; available: number; reserved: number } | null;
  holders: { orderItems: StockHolder[]; quoteItems: StockHolder[] };
}

export interface RequestDetail {
  id?: string;
  ref: string;
  type: 'Commande' | 'Devis';
  source?: string;
  date: string;
  heure?: string;
  statut: string;
  montant: string;
  tva?: boolean;
  produits: string;
  items?: RequestItem[];
  client: string;
  entreprise: string;
  telephone: string;
  wilaya?: string;
  commune?: string;
  adresse?: string;
  email?: string;
  message?: string;
  assignedToId?: string | null;
  assignedToName?: string | null;
  // Responsable HABITUEL du client (Client.assignedToId — distinct de assignedToId
  // ci-dessus, qui est le "pris en charge par" DE CETTE demande précise). Sert à
  // avertir l'admin quand il assigne à quelqu'un d'autre que ce responsable — son
  // nom est résolu via la prop `users` (déjà chargée par l'appelant).
  clientAssignedToId?: string | null;
  // Auto-attribution au commercial (case à cocher, uniquement En attente/Confirmé) — dès que
  // du stock est réservé pour cette commande/devis, la même quantité est automatiquement
  // créditée à `assignedToId` (cf. syncCommercialAssignment, order-stock.ts).
  autoAssignStock?: boolean;
  // Facturation / règlement
  invoiceNumber?: string | null;
  invoiceNumberReused?: boolean; // numéro réattribué après une annulation → pastille « R »
  paymentMethod?: string | null;
  paymentDate?: string | null;
  vatEnabled?: boolean;
  // Montants déjà TTC (ventes importées) : la TVA est déduite, pas ajoutée
  priceIncludesVat?: boolean;
  // Valeurs brutes de la fiche (formulaire « Modifier » réservé aux admins) — cf. request-detail.ts
  raw?: { createdAt: string; deliveredAt: string; paymentDate: string; notes: string; source: string; clientName: string; clientCompany: string; clientPhone: string; clientCommune: string };
  salesRepName?: string | null;   // commercial importé, avant rattachement à un compte
  priority?: boolean;             // commande/devis prioritaire (passe en tête des FIFO du stock)
  // Réception par le client (QR code sur le colis) — cf. src/lib/receipt.ts
  receiptToken?: string;
  labelCount?: number;
  receiptScannedAt?: string | null;
  receiptConfirmedAt?: string | null;
  receiptSeenAt?: string | null;
}

function getSourceLabel(src: string) { return src === 'SITE' ? 'Site web' : src === 'ROLLINK' ? 'RollLink' : 'Manuel'; }
// Badge RollLink : violet foncé plein, bien visible
const sourceBadgeStyle = (src: string) =>
  src === 'ROLLINK' ? { background: '#5B21B6', color: '#fff', borderColor: '#5B21B6' }
  : src === 'SITE' ? { background: SOURCE_COLOR.SITE.bg, color: SOURCE_COLOR.SITE.color, borderColor: SOURCE_COLOR.SITE.border }
  : { background: SOURCE_COLOR.OTHER.bg, color: SOURCE_COLOR.OTHER.color, borderColor: SOURCE_COLOR.OTHER.border };
const SOURCE_COLOR: Record<'SITE' | 'OTHER', { bg: string; color: string; border: string }> = {
  SITE:  { bg: '#F0FDF4', color: '#166534', border: '#BBF7D0' },
  OTHER: { bg: '#FFF7ED', color: '#92400E', border: '#FDE68A' },
};

// ── Export Excel pro (mêmes infos que le PDF, en tableaux clairs et bordés) ──
async function exportExcel(item: RequestDetail) {
  const { utils, writeFile } = await import('xlsx-js-style');
  const { styleBandRow, styleHeaderRow, styleDataRows, styleSectionTitle, styleSubTotalRow, styleTotalHighlight } =
    await import('@/lib/xlsx-style');

  const lignesData: { categorie: string; designation: string; quantite: number; pu: number }[] =
    item.items && item.items.length > 0
      ? item.items.map((i) => ({ categorie: i.categorie || '—', designation: i.designation, quantite: i.quantite, pu: i.prixUnitaire }))
      : item.produits.split(',').map((p) => {
          const m = p.trim().match(/^(.+?)\s*×\s*(\d+)/);
          return { categorie: '—', designation: m ? m[1].trim() : p.trim(), quantite: m ? Number(m[2]) : 0, pu: 0 };
        });

  // Somme des lignes : HT en temps normal, déjà TTC pour les ventes importées
  const sommeLignes = lignesData.reduce((acc, l) => acc + l.quantite * l.pu, 0);
  const hasTva = item.vatEnabled === true;
  const dejaTtc = hasTva && item.priceIncludesVat === true;
  const ht = dejaTtc ? Math.round(sommeLignes / 1.19) : sommeLignes;
  const ttc = dejaTtc ? sommeLignes : hasTva ? Math.round(sommeLignes * 1.19) : sommeLignes;

  const rows: (string | number)[][] = [];
  const push = (r: (string | number)[]) => rows.push(r);
  const NUM_COLS = 9;
  const pad = (r: (string | number)[]) => { while (r.length < NUM_COLS) r.push(''); return r; };

  // ── Bandeau PSI ──────────────────────────────────────────────────────────
  push(pad(['PSI — Paper Solutions Industry']));
  push(pad(['Centre El Qods, Niveau M1 — Chéraga, Alger | Contact@psi.dz']));
  push(pad([`${item.type} ${item.ref} — Exporté le ${new Date().toLocaleDateString('fr-FR')}`]));
  push(pad([]));

  // ── Tableau infos commande + client, dans un seul tableau clair ──────────
  push(pad(['INFORMATIONS']));
  const infoHeaderIdx = rows.length;
  push(['Référence', 'Type', 'Date', 'Statut', 'Client', 'Entreprise', 'Téléphone', 'Wilaya', 'Commune']);
  const infoDataStart = rows.length;
  push([item.ref, item.type, item.date + (item.heure ? ` ${item.heure}` : ''), item.statut,
    item.client, item.entreprise, item.telephone, item.wilaya || '—', item.commune || '—']);
  if (item.email || item.adresse) {
    push(pad(['', '', '', '', 'Email', item.email || '—', '', 'Adresse', item.adresse || '—']));
  }
  const infoDataEnd = rows.length - 1;
  push(pad([]));

  // ── Tableau produits : mêmes colonnes que le PDF ─────────────────────────
  push(pad([item.type === 'Commande' ? 'PRODUITS COMMANDÉS' : 'SPÉCIFICATIONS DEMANDÉES']));
  const prodHeaderIdx = rows.length;
  push(pad(['Catégorie', 'Désignation', 'Quantité', 'Prix unitaire (DA)', 'Montant (DA)']));
  const prodDataStart = rows.length;
  lignesData.forEach((l) => {
    const total = l.quantite * l.pu;
    push(pad([l.categorie, l.designation, `${l.quantite} roul.`, l.pu > 0 ? l.pu : '—', total > 0 ? total : '—']));
  });
  const prodDataEnd = rows.length - 1;
  push(pad([]));

  // ── Totaux : HT / TVA fins, TOTAL TTC mis en évidence ────────────────────
  let htRowIdx = -1, tvaRowIdx = -1;
  if (hasTva) {
    htRowIdx = rows.length;
    push(pad(['', '', '', 'Montant HT', ht]));
    tvaRowIdx = rows.length;
    push(pad(['', '', '', 'TVA 19%', ttc - ht]));
  }
  const totalRowIdx = rows.length;
  push(pad(['', '', '', hasTva ? 'TOTAL TTC' : (item.type === 'Commande' ? 'TOTAL' : 'MONTANT ESTIMÉ'), ttc > 0 ? ttc : item.montant]));

  const ws = utils.aoa_to_sheet(rows);
  // ── Largeurs colonnes : ces 5 premières colonnes servent à la fois au tableau
  // Informations (Référence/Type/Date/Statut/Client) et au tableau Produits
  // (Catégorie/Désignation/Quantité/Prix unitaire/Montant) — élargies pour que
  // la désignation produit et les libellés longs ne soient jamais coupés.
  ws['!cols'] = [
    { wch: 18 }, { wch: 30 }, { wch: 18 }, { wch: 20 },
    { wch: 24 }, { wch: 30 }, { wch: 18 }, { wch: 18 }, { wch: 18 },
  ];
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: NUM_COLS - 1 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: NUM_COLS - 1 } },
    { s: { r: 2, c: 0 }, e: { r: 2, c: NUM_COLS - 1 } },
    // Titres de section fusionnés sur toute la largeur : sans ça, une cellule
    // vide (même "") juste après bloque le débordement du texte et le coupe.
    { s: { r: infoHeaderIdx - 1, c: 0 }, e: { r: infoHeaderIdx - 1, c: NUM_COLS - 1 } },
    { s: { r: prodHeaderIdx - 1, c: 0 }, e: { r: prodHeaderIdx - 1, c: NUM_COLS - 1 } },
  ];

  styleBandRow(ws, 0, NUM_COLS, 13);
  styleBandRow(ws, 1, NUM_COLS);
  styleBandRow(ws, 2, NUM_COLS);

  styleSectionTitle(ws, infoHeaderIdx - 1, 0);
  styleHeaderRow(ws, infoHeaderIdx, NUM_COLS);
  styleDataRows(ws, infoDataStart, infoDataEnd, NUM_COLS);

  styleSectionTitle(ws, prodHeaderIdx - 1, 0);
  styleHeaderRow(ws, prodHeaderIdx, NUM_COLS);
  styleDataRows(ws, prodDataStart, prodDataEnd, NUM_COLS);

  if (hasTva) {
    styleSubTotalRow(ws, htRowIdx, 3, 4);
    styleSubTotalRow(ws, tvaRowIdx, 3, 4);
  }
  styleTotalHighlight(ws, totalRowIdx, 3, 4);

  const wb = utils.book_new();
  utils.book_append_sheet(wb, ws, item.ref.slice(0, 31));
  writeFile(wb, `${item.ref}_PSI.xlsx`);
}

// ── Export PDF (impression propre N&B + logo) ───────────────────────────────
async function printDoc(source: RequestDetail) {
  // Ce document est écrit en HTML dans une fenêtre qui partage la session admin : tout est échappé d'abord.
  const item = escapeDeep(source);
  // Utilise items structurés si disponibles, sinon parse la string produits
  const lignesData: { designation: string; categorie: string; quantite: number; pu: number }[] =
    item.items && item.items.length > 0
      ? item.items.map(i => ({ designation: i.designation, categorie: i.categorie || '—', quantite: i.quantite, pu: i.prixUnitaire }))
      : item.produits.split(',').map(p => {
          const m = p.trim().match(/^(.+?)\s*×\s*(\d+)/);
          return { designation: m ? m[1].trim() : p.trim(), categorie: '—', quantite: m ? Number(m[2]) : 0, pu: 0 };
        });

  // Somme des lignes : HT en temps normal, déjà TTC pour les ventes importées
  const sommeLignes = lignesData.reduce((acc, l) => acc + l.quantite * l.pu, 0);
  const hasTva = item.vatEnabled === true;
  const dejaTtc = hasTva && item.priceIncludesVat === true;
  const ht = dejaTtc ? Math.round(sommeLignes / 1.19) : sommeLignes;
  const ttc = dejaTtc ? sommeLignes : hasTva ? Math.round(sommeLignes * 1.19) : sommeLignes;
  // TVA + numéro de facture renseigné → le PDF affiche ce numéro à la place de la référence
  // interne (CMD.../DEV...), qui n'a de sens que pour le dashboard.
  const hasInvoice = hasTva && !!item.invoiceNumber;
  const docRef = hasInvoice ? item.invoiceNumber : item.ref;
  const docType = hasInvoice ? 'Facture' : item.type;

  const rows = lignesData.map(l => {
    const totalLigne = l.quantite * l.pu;
    return `<tr>
      <td>${l.categorie}</td>
      <td>${l.designation}</td>
      <td style="text-align:center">${l.quantite} roul.</td>
      <td style="text-align:right">${l.pu > 0 ? l.pu.toLocaleString('fr-FR') + ' DA' : '—'}</td>
      <td style="text-align:right">${totalLigne > 0 ? totalLigne.toLocaleString('fr-FR') + ' DA' : '—'}</td>
    </tr>`;
  }).join('');

  // Charge le logo et le convertit en data-URL pour l'embarquer dans le HTML
  let logoHtml = '<div class="brand">PSI</div><div class="brand-sub">Paper Solutions Industry</div>';
  try {
    const resp = await fetch('/logo-psi.webp');
    const blob = await resp.blob();
    const b64 = await new Promise<string>((res) => {
      const r = new FileReader();
      r.onload = () => res(r.result as string);
      r.readAsDataURL(blob);
    });
    logoHtml = `<img src="${b64}" alt="PSI" style="height:52px;display:block;margin-bottom:4px"/>`;
  } catch { /* garde le fallback texte */ }

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/>
<style>
  *{margin:0;padding:0;box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  body{font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;font-size:12px;color:#111;background:#fff;padding:40px 48px}
  .header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:32px}
  .brand{font-size:20px;font-weight:800;letter-spacing:-0.5px}
  .brand-sub{font-size:10px;color:#666;margin-top:2px}
  .brand-addr{font-size:10px;color:#999;margin-top:6px;line-height:1.5}
  .doc-meta{text-align:right}
  .doc-type{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#999;margin-bottom:4px}
  .doc-ref{font-size:26px;font-weight:900;letter-spacing:-1px}
  .doc-date{font-size:11px;color:#666;margin-top:4px}
  hr{border:none;border-top:1px solid #e5e7eb;margin:20px 0}
  .section-title{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:1.5px;color:#999;margin-bottom:10px}
  .client-grid{display:grid;grid-template-columns:1fr 1fr;gap:0;border:1px solid #e5e7eb;border-radius:6px;overflow:hidden;margin-bottom:28px}
  .client-cell{padding:10px 14px;border-right:1px solid #e5e7eb;border-bottom:1px solid #e5e7eb}
  .client-cell:nth-child(even){border-right:none}
  .client-cell:nth-last-child(-n+2){border-bottom:none}
  .cell-label{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#aaa;margin-bottom:3px}
  .cell-value{font-size:12px;font-weight:600}
  table{width:100%;border-collapse:collapse;margin-bottom:20px}
  thead tr{background:#111;color:#fff}
  thead th{padding:9px 12px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px}
  tbody tr:nth-child(even){background:#f9fafb}
  tbody td{padding:9px 12px;font-size:12px;border-bottom:1px solid #f0f0f0}
  .total-row{display:flex;justify-content:flex-end;margin-top:8px}
  .total-box{border:2px solid #111;border-radius:6px;padding:12px 20px;min-width:220px;display:flex;justify-content:space-between;align-items:center}
  .total-label{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px}
  .total-amount{font-size:18px;font-weight:900}
  .footer{margin-top:40px;padding-top:16px;border-top:1px solid #e5e7eb;font-size:10px;color:#aaa;display:flex;justify-content:space-between}
  @media print{body{padding:24px 32px}@page{margin:0;size:A4}}
</style></head><body>
<div class="header">
  <div>
    ${logoHtml}
    <div class="brand-addr">Centre El Qods, Niveau M1 — Chéraga, Alger<br/>Contact@psi.dz</div>
  </div>
  <div class="doc-meta">
    <div class="doc-type">${docType}</div>
    <div class="doc-ref">${docRef}</div>
    <div class="doc-date">${item.date}${item.heure ? ` · ${item.heure}` : ''}</div>
  </div>
</div>
<hr/>
<div class="section-title">Client</div>
<div class="client-grid">
  <div class="client-cell"><div class="cell-label">Nom</div><div class="cell-value">${item.client}</div></div>
  <div class="client-cell"><div class="cell-label">Entreprise</div><div class="cell-value">${item.entreprise}</div></div>
  <div class="client-cell"><div class="cell-label">Téléphone</div><div class="cell-value">${item.telephone}</div></div>
  <div class="client-cell"><div class="cell-label">Wilaya</div><div class="cell-value">${item.wilaya || '—'}</div></div>
  <div class="client-cell"><div class="cell-label">Commune</div><div class="cell-value">${item.commune || '—'}</div></div>
  ${item.adresse ? `<div class="client-cell" style="grid-column:1/-1"><div class="cell-label">Adresse</div><div class="cell-value">${item.adresse}</div></div>` : ''}
</div>
<div class="section-title">${item.type === 'Commande' ? 'Produits commandés' : 'Spécifications demandées'}</div>
<table>
  <thead><tr><th>Catégorie</th><th>Désignation</th><th style="text-align:center">Quantité</th><th style="text-align:right">Prix unitaire</th><th style="text-align:right">Montant</th></tr></thead>
  <tbody>${rows}</tbody>
</table>
<div class="total-row">
  <div style="min-width:260px">
    ${hasTva ? `
    <div style="display:flex;justify-content:space-between;padding:8px 20px;border:1px solid #e5e7eb;border-radius:6px 6px 0 0;font-size:12px">
      <span style="color:#666">Montant HT</span>
      <span style="font-weight:600">${ht.toLocaleString('fr-FR')} DA</span>
    </div>
    <div style="display:flex;justify-content:space-between;padding:8px 20px;border:1px solid #e5e7eb;border-top:none;font-size:12px">
      <span style="color:#666">TVA 19%</span>
      <span style="font-weight:600">${(ttc - ht).toLocaleString('fr-FR')} DA</span>
    </div>
    ` : ''}
    <div class="total-box" style="${hasTva ? 'border-radius:0 0 6px 6px;border-top:none' : ''}">
      <span class="total-label">${hasTva ? 'Total TTC' : item.type === 'Commande' ? 'Total HT' : 'Estimé'}</span>
      <span class="total-amount">${ttc > 0 ? ttc.toLocaleString('fr-FR') + ' DA' : item.montant}</span>
    </div>
  </div>
</div>
${item.message ? `<div style="margin-top:24px"><div class="section-title">Message du client</div><div style="border:1px solid #e5e7eb;border-radius:6px;padding:12px 14px;font-size:12px;color:#374151;line-height:1.6">${item.message}</div></div>` : ''}
<div class="footer">
  <span>${item.ref} · PSI Paper Solutions Industry</span>
  <span>www.psi.dz</span>
</div>
</body></html>`;

  const w = window.open('', '_blank', 'width=800,height=900');
  if (!w) return;
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => { w.print(); }, 600);
}

function buildWAMsg(item: RequestDetail) {
  return encodeURIComponent(`Bonjour ${item.client},\n\nSuite à votre ${item.type.toLowerCase()} ${item.ref} du ${item.date}, nous revenons vers vous.\n\nCordialement,\nÉquipe PSI`);
}

export function TemplatePopover({ item, mode, recipientEmail, onClose }: {
  item: RequestDetail; mode: 'wa' | 'mail' | 'sms'; recipientEmail?: string; onClose: () => void;
}) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selected, setSelected] = useState<Template | null>(null);
  const [preview, setPreview] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const { isAdmin } = useRole();

  // Template intégré "Confirmation détaillée" (type facture) — toujours dispo,
  // adapté commande vs devis. En tête de liste.
  const builtIn: Template = {
    id: '__recap__',
    title: item.type === 'Devis' ? 'Confirmation du devis (détaillé)' : 'Confirmation de commande (détaillée)',
    category: 'CONFIRMATION',
    content: item.type === 'Devis'
      ? `Bonjour [Nom],\n\nVoici le détail de votre devis [Référence] :\n\n[Récapitulatif]\n\nMerci de nous confirmer votre accord pour lancer la commande.\n— PSI Algérie`
      : `Bonjour [Nom],\n\nVoici le récapitulatif de votre commande [Référence] :\n\n[Récapitulatif]\n\nMerci de confirmer votre commande.\n— PSI Algérie`,
  };

  useEffect(() => {
    fetch('/api/templates').then(r => r.json()).then((t: Template[]) => setTemplates([builtIn, ...t])).catch(() => setTemplates([builtIn]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const select = (t: Template) => {
    setSelected(t);
    setPreview(fillTemplate(t.content, item));
    setError('');
  };

  const send = async () => {
    if (!preview || sending) return;
    const phone = toWhatsAppNumber(item.telephone);
    if (mode === 'wa') {
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(preview)}`, '_blank');
      onClose();
      return;
    }
    if (mode === 'sms') {
      window.location.href = `sms:${phone}?body=${encodeURIComponent(preview)}`;
      onClose();
      return;
    }

    // Mail : envoi direct côté serveur avec l'adresse de l'entreprise comme expéditeur
    const to = recipientEmail || item.email || '';
    // L'envoi depuis l'adresse de l'entreprise est réservé aux admins (cf. /api/send-email) :
    // les autres comptes envoient depuis leur propre messagerie.
    if (!isAdmin) {
      window.location.href = `mailto:${to}?subject=${encodeURIComponent(`${item.type} ${item.ref} — PSI`)}&body=${encodeURIComponent(preview)}`;
      onClose();
      return;
    }
    setSending(true);
    setError('');
    try {
      const res = await fetch('/api/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to,
          subject: `${item.type} ${item.ref} — PSI`,
          text: preview,
          html: escapeHtml(preview).replace(/\n/g, '<br/>'),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? 'ECHEC');
      onClose();
    } catch {
      // L'envoi serveur a échoué (souvent : messagerie pas encore activée côté Microsoft).
      // → message propre + solution de secours : ouvrir la messagerie de l'appareil (mailto).
      setError('Envoi automatique indisponible (messagerie pas encore activée). Ouverture de votre messagerie…');
      const subject = encodeURIComponent(`${item.type} ${item.ref} — PSI`);
      const bodyTxt = encodeURIComponent(preview);
      setTimeout(() => {
        window.location.href = `mailto:${to}?subject=${subject}&body=${bodyTxt}`;
      }, 900);
    } finally {
      setSending(false);
    }
  };

  const accentColor = mode === 'wa' ? '#25D366' : mode === 'sms' ? '#3B82F6' : '#4CAF4F';
  const accentBg    = '#F0FDF4';

  return (
    <>
      <div className="fixed inset-0 z-[150]" onClick={onClose} />
      <div className="fixed inset-0 z-[160] flex items-center justify-center p-6 pointer-events-none">
        <div className="pointer-events-auto bg-white rounded-2xl shadow-2xl border border-[#F2F4F7] overflow-hidden flex flex-col"
          style={{ width: 480, maxWidth: '92vw', maxHeight: '80vh' }}>

          {/* Header */}
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#F2F4F7]">
            <p className="text-[13px] font-bold text-[#0F172A]">
              {mode === 'wa' ? '💬 WhatsApp' : mode === 'sms' ? '📱 SMS' : '✉️ Email'} — Choisir un template
            </p>
            <button onClick={onClose} className="w-6 h-6 flex items-center justify-center rounded-lg hover:bg-[#F2F4F7] text-[#ABBED1]">
              <svg width={12} height={12} viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/></svg>
            </button>
          </div>

          {/* Liste templates cliquables */}
          {!selected ? (
            <div className="overflow-y-auto py-2">
              {/* Option : ouvrir la conversation sans message pré-rempli */}
              <button onClick={() => {
                  if (mode === 'wa') {
                    const phone = toWhatsAppNumber(item.telephone);
                    window.open(`https://wa.me/${phone}`, '_blank');
                  } else {
                    window.location.href = `mailto:${item.email ?? ''}`;
                  }
                  onClose();
                }}
                className="w-full text-left px-5 py-3 flex items-center justify-between gap-3 hover:bg-[#F8FAFC] transition-colors group border-b border-[#F2F4F7]">
                <div>
                  <p className="text-[13px] font-semibold text-[#4CAF4F]">Écrire sans template</p>
                  <p className="text-[11px] text-[#ABBED1] mt-0.5">Ouvre la conversation directement</p>
                </div>
                <svg width={14} height={14} fill="none" viewBox="0 0 24 24" className="flex-shrink-0 text-[#4CAF4F]"><path d="M9 18l6-6-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
              </button>
              {templates.map(t => (
                <button key={t.id} onClick={() => select(t)}
                  className="w-full text-left px-5 py-3 flex items-center justify-between gap-3 hover:bg-[#F8FAFC] transition-colors group">
                  <div>
                    <p className="text-[13px] font-semibold text-[#0F172A] group-hover:text-[#4CAF4F] transition-colors">{t.title}</p>
                    <p className="text-[11px] text-[#ABBED1] mt-0.5">{CATEGORY_LABEL[t.category] ?? t.category}</p>
                  </div>
                  <svg width={14} height={14} fill="none" viewBox="0 0 24 24" className="flex-shrink-0 text-[#ABBED1] group-hover:text-[#4CAF4F] transition-colors"><path d="M9 18l6-6-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
                </button>
              ))}
            </div>
          ) : (
            /* Édition du message */
            <div className="flex flex-col flex-1 overflow-hidden p-4 gap-3">
              <button onClick={() => setSelected(null)}
                className="flex items-center gap-1.5 text-[11px] font-semibold text-[#8A9BB5] hover:text-[#374151] transition-colors self-start">
                <svg width={12} height={12} fill="none" viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
                {selected.title}
              </button>
              <textarea
                value={preview}
                onChange={e => setPreview(e.target.value)}
                rows={7}
                className="w-full resize-none text-[13px] text-[#374151] leading-relaxed border border-[#E2E8F0] rounded-xl px-4 py-3 focus:outline-none focus:border-[#4CAF4F] focus:ring-2 focus:ring-[#4CAF4F]/10 transition-all"
              />
              {error && <p className="text-[11px] font-semibold text-[#B45309] bg-[#FFF7ED] border border-[#FED7AA] rounded-lg px-3 py-2">{error}</p>}
              <button onClick={send} disabled={sending}
                className="w-full py-2.5 rounded-xl text-[13px] font-bold border transition-colors disabled:opacity-60"
                style={{ borderColor: accentColor, color: accentColor, background: accentBg }}>
                {sending ? 'Envoi en cours…' : mode === 'wa' ? 'Ouvrir WhatsApp →' : mode === 'sms' ? 'Ouvrir SMS →' : 'Envoyer l\'email →'}
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export interface ConvertPrixData { totalOverride?: number; itemPrices?: { designation: string; unitPrice: number }[]; }

function PriceModal({ item, onConfirm, onClose }: {
  item: RequestDetail;
  onConfirm: (montant: string, prix: ConvertPrixData, tva: boolean) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'unitaire' | 'total'>('unitaire');
  const [tva, setTva] = useState<boolean>(item.vatEnabled === true);
  const [itemPrices, setItemPrices] = useState<{ designation: string; qty: number; pu: string }[]>(
    (item.items ?? []).map(i => ({ designation: i.designation, qty: i.quantite, pu: i.prixUnitaire > 0 ? String(i.prixUnitaire) : '' }))
  );
  
  // Calcule le total HT actuel depuis les items pour pré-remplir le mode "Total global"
  const totalHtInitial = (item.items ?? []).reduce((acc, i) => acc + i.quantite * i.prixUnitaire, 0);
  const [totalGlobal, setTotalGlobal] = useState(totalHtInitial > 0 ? String(totalHtInitial) : '');

  const totalCalc = itemPrices.reduce((acc, i) => acc + i.qty * (parseFloat(i.pu) || 0), 0);
  const inputCls = "w-full px-3 py-2 rounded-xl border border-[#E2E8F0] text-[13px] text-[#0F172A] focus:outline-none focus:border-[#4CAF4F] focus:ring-[3px] focus:ring-[#4CAF4F]/15 transition-all";
  const hasItems = itemPrices.length > 0;

  // Base HT selon le mode saisi, puis TTC répercuté par la case TVA (aperçu live)
  const baseHt = mode === 'total' ? (parseFloat(totalGlobal) || 0) : totalCalc;
  const montantTva = tva ? Math.round(baseHt * 0.19) : 0;
  const ttc = baseHt + montantTva;

  const handleConfirm = () => {
    if (mode === 'total') {
      const t = parseFloat(totalGlobal) || 0;
      onConfirm(t > 0 ? `${t.toLocaleString('fr-FR')} DA` : 'À définir', { totalOverride: t }, tva);
    } else {
      onConfirm(totalCalc > 0 ? `${totalCalc.toLocaleString('fr-FR')} DA` : 'À définir',
        { itemPrices: itemPrices.map(i => ({ designation: i.designation, unitPrice: parseFloat(i.pu) || 0 })) }, tva);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-[150] bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className="fixed inset-0 z-[160] flex items-center justify-center p-6 pointer-events-none">
        <div className="pointer-events-auto bg-white rounded-2xl shadow-2xl p-6 w-[460px] max-w-[94vw]">
          <p className="text-[16px] font-bold text-[#0F172A] mb-1">Confirmer le devis — fixer le prix</p>
          <p className="text-[12px] text-[#8A9BB5] mb-4">{item.ref} — {item.entreprise || item.client}</p>

          {/* Toggle mode — n'affiche l'unitaire que si on a des produits */}
          {hasItems && (
            <div className="flex gap-2 mb-4 p-1 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
              {(['unitaire', 'total'] as const).map(m => (
                <button key={m} onClick={() => setMode(m)}
                  className="flex-1 py-2 rounded-lg text-[12px] font-bold transition-all"
                  style={{ background: mode === m ? '#fff' : 'transparent', color: mode === m ? '#0F172A' : '#8A9BB5', boxShadow: mode === m ? '0 1px 4px rgba(0,0,0,0.08)' : 'none' }}>
                  {m === 'unitaire' ? 'Prix unitaire par produit' : 'Total global direct'}
                </button>
              ))}
            </div>
          )}

          {hasItems && mode === 'unitaire' ? (
            <div className="flex flex-col gap-2 mb-4">
              {itemPrices.map((it, i) => (
                <div key={i} className="flex items-center gap-3">
                  <span className="text-[12px] font-semibold text-[#374151] flex-1 truncate">{it.designation} <span className="text-[#ABBED1]">× {it.qty}</span></span>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <input type="number" min="0" value={it.pu} onChange={e => setItemPrices(p => p.map((x, j) => j === i ? { ...x, pu: e.target.value } : x))}
                      placeholder="Prix unit." className={`${inputCls} w-28`} />
                    <span className="text-[11px] text-[#8A9BB5]">DA</span>
                  </div>
                </div>
              ))}
              <div className="flex justify-between items-center pt-2 border-t border-[#F2F4F7] mt-1">
                <span className="text-[12px] font-semibold text-[#374151]">Total calculé</span>
                <span className="text-[15px] font-extrabold text-[#4CAF4F]">{totalCalc.toLocaleString('fr-FR')} DA</span>
              </div>
            </div>
          ) : (
            <div className="mb-4">
              <label className="block text-[12px] font-semibold text-[#374151] mb-1.5">Montant de la commande</label>
              <div className="flex items-center gap-2">
                <input type="number" min="0" autoFocus value={totalGlobal} onChange={e => setTotalGlobal(e.target.value)}
                  placeholder="Ex: 45000" className={inputCls} />
                <span className="text-[12px] text-[#8A9BB5] flex-shrink-0">DA</span>
              </div>
            </div>
          )}

          {/* TVA : avec ou sans taxes (comme dans les formulaires) */}
          <button type="button" onClick={() => setTva(v => !v)}
            className="flex items-center gap-2 w-full mb-4 px-3 py-2.5 rounded-xl border text-[13px] font-semibold transition-colors"
            style={{ borderColor: tva ? '#4CAF4F' : '#E2E8F0', background: tva ? '#F0FDF4' : '#fff', color: tva ? '#166534' : '#8A9BB5' }}>
            <span className="w-4 h-4 rounded border-2 flex items-center justify-center flex-shrink-0"
              style={{ borderColor: tva ? '#4CAF4F' : '#D1D5DB', background: tva ? '#4CAF4F' : '#fff' }}>
              {tva && <svg width={9} height={9} viewBox="0 0 12 12" fill="none"><path d="M2 6L5 9L10 3" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
            </span>
            TVA appliquée (19%)
          </button>

          {/* Aperçu du total — réagit à la case TVA */}
          {baseHt > 0 && (
            <div className="mb-4 px-3.5 py-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
              {tva && (
                <>
                  <div className="flex justify-between text-[12px] text-[#8A9BB5] mb-1">
                    <span>Montant HT</span><span>{baseHt.toLocaleString('fr-FR')} DA</span>
                  </div>
                  <div className="flex justify-between text-[12px] text-[#8A9BB5] mb-2">
                    <span>TVA 19%</span><span>{montantTva.toLocaleString('fr-FR')} DA</span>
                  </div>
                </>
              )}
              <div className="flex justify-between items-center">
                <span className="text-[12px] font-bold text-[#374151]">{tva ? 'Total TTC' : 'Total'}</span>
                <span className="text-[16px] font-extrabold text-[#4CAF4F]">{ttc.toLocaleString('fr-FR')} DA</span>
              </div>
            </div>
          )}

          <div className="flex gap-3">
            <button onClick={onClose} className="flex-1 px-4 py-2.5 rounded-xl border border-[#E2E8F0] text-[13px] font-semibold text-[#374151]">Annuler</button>
            <button onClick={handleConfirm} className="flex-1 px-4 py-2.5 rounded-xl text-[13px] font-bold text-white" style={{ background: '#4CAF4F' }}>
              Enregistrer le prix
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

// ── Modale "Modifier la commande" — édition complète des lignes ──────────────
interface ProdOption { id: string; reference: string; name?: string | null; price: number; metrage?: number | null; categoryId?: string; category?: { id: string; name: string } | null; }
interface EditLine { categoryId: string; productId: string | null; designation: string; quantite: number; prixUnitaire: number; metrage: number | null; }

function EditOrderModal({ item, onClose, onSaved }: {
  item: RequestDetail; onClose: () => void; onSaved: () => void;
}) {
  // Devis comme commande : chaque ligne peut porter un prix unitaire (facultatif
  // pour un devis). La TVA se coche ici et est conservée sans avoir à confirmer.
  const estDevis = item.type === 'Devis';
  const [products, setProducts] = useState<ProdOption[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [lines, setLines] = useState<EditLine[]>([]);
  const [tva, setTva] = useState<boolean>(item.vatEnabled === true);
  const [saving, setSaving] = useState(false);
  // Commande déjà livrée (admin) : justification obligatoire + question "ajuster le stock ?"
  const livree = item.statut === 'Livré';
  const [justification, setJustification] = useState('');
  const [askStock, setAskStock] = useState(false);

  // Fiche complète (client, facturation, dates…) — réservée aux admins. Valeurs de départ tirées
  // de `item` (mise en forme) et `item.raw` (dates ISO, notes… cf. request-detail.ts).
  const { isAdmin: adminModal } = useRole();
  const dash = (v?: string | null) => (v && v !== '—' ? v : '');
  const initialFiche = {
    clientName: item.raw?.clientName ?? dash(item.client),
    clientCompany: item.raw?.clientCompany ?? dash(item.entreprise),
    clientPhone: item.raw?.clientPhone || dash(item.telephone),
    clientWilaya: dash(item.wilaya),
    clientCommune: item.raw?.clientCommune ?? dash(item.commune),
    invoiceNumber: item.invoiceNumber ?? '',
    paymentMethod: item.paymentMethod ?? '',
    paymentDate: item.raw?.paymentDate ?? '',
    vatEnabled: item.vatEnabled === true,
    priceIncludesVat: item.priceIncludesVat === true,
    source: item.raw?.source || item.source || 'AUTRE',
    notes: item.raw?.notes ?? '',
    createdAt: item.raw?.createdAt ?? '',
    deliveredAt: item.raw?.deliveredAt ?? '',
  };
  const [fiche, setFiche] = useState(initialFiche);
  const [ficheOpen, setFicheOpen] = useState(false);
  const setF = (patch: Partial<typeof initialFiche>) => setFiche((p) => ({ ...p, ...patch }));
  const ficheDirty = adminModal && JSON.stringify(fiche) !== JSON.stringify(initialFiche);
  // Signature des lignes à l'ouverture → on ne pose la question du stock que si elles ont changé.
  const [linesSig0, setLinesSig0] = useState('');

  useEffect(() => {
    fetch('/api/categories').then(r => r.ok ? r.json() : []).then((cats: any[]) =>
      setCategories(cats.map((c) => ({ id: c.id, name: c.name })))
    ).catch(() => alert('Impossible de charger les catégories. Rechargez la page.'));
    fetch('/api/products').then(r => r.ok ? r.json() : Promise.reject(new Error(String(r.status)))).then((data: ProdOption[]) => {
      setProducts(data);
      // Initialise les lignes depuis la commande, en retrouvant le productId via la référence
      const init: EditLine[] = (item.items ?? []).map(it => {
        // ⚠️ `designation` peut contenir le métrage ("57/40 · 80 m") : on compare
        // sur la partie AVANT le " · ", sinon le produit n'est jamais retrouvé
        // (le prix était alors réinitialisé et le métrage perdu).
        const refSeule = it.designation.split(' · ')[0].trim();
        const p = data.find(pr => pr.reference === refSeule);
        return {
          categoryId: p?.category?.id ?? p?.categoryId ?? '',
          productId: p?.id ?? null,
          designation: refSeule,
          quantite: it.quantite,
          prixUnitaire: it.prixUnitaire,
          metrage: it.metrage ?? null,
        };
      });
      const start = init.length > 0 ? init : [{ categoryId: '', productId: null, designation: '', quantite: 1, prixUnitaire: 0, metrage: null }];
      setLines(start);
      setLinesSig0(JSON.stringify(start.map(({ productId, designation, quantite, prixUnitaire, metrage }) => ({ productId, designation, quantite, prixUnitaire, metrage }))));
    }).catch(() => {
      // Sans catalogue, la modale resterait vide et un enregistrement effacerait les lignes.
      alert('Impossible de charger le catalogue produits. Fermez cette fenêtre et réessayez.');
      onClose();
    });
    // ⚠️ [] et NON [item.items] : `item.items` est un nouveau tableau à chaque
    // rafraîchissement (toutes les 15s) → l'effet se relançait et `setLines`
    // ÉCRASAIT la saisie en cours (une réf. libre ajoutée disparaissait).
    // On initialise donc une seule fois, à l'ouverture de la fenêtre.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setLine = (i: number, patch: Partial<EditLine>) =>
    setLines(prev => prev.map((l, idx) => idx === i ? { ...l, ...patch } : l));
  // Sélection d'une référence : reprend le prix du catalogue (comme à la création)
  const selectRef = (i: number, ref: string) => {
    const p = products.find(pr => pr.reference === ref);
    // Le métrage du produit est pré-rempli s'il existe — modifiable ensuite.
    setLine(i, {
      productId: p?.id ?? null,
      designation: ref,
      prixUnitaire: p?.price ?? 0,
      ...(p?.metrage != null ? { metrage: p.metrage } : {}),
    });
  };
  const total = lines.reduce((acc, l) => acc + l.quantite * l.prixUnitaire, 0);
  const inputCls = "px-3 py-2 rounded-xl border border-[#E2E8F0] text-[13px] text-[#0F172A] focus:outline-none focus:border-[#4CAF4F] focus:ring-[2px] focus:ring-[#4CAF4F]/15 transition-all";

  // Bouton Enregistrer : pour une commande livrée, exige la justification puis pose la question du stock.
  const linesDirty = linesSig0 !== '' && JSON.stringify(lines.map(({ productId, designation, quantite, prixUnitaire, metrage }) => ({ productId, designation, quantite, prixUnitaire, metrage }))) !== linesSig0;
  const onSaveClick = () => {
    if (livree) {
      if (!linesDirty && !ficheDirty) {
        // Avant : la fenêtre se fermait sans rien dire → impression que l'enregistrement avait échoué.
        alert("Aucune modification à enregistrer : les valeurs sont identiques à celles déjà enregistrées.\n\nSi les prix sont HT et que le total doit être TTC, ouvre « Fiche » et décoche « Prix saisis déjà TTC ».");
        return;
      }
      if (!justification.trim()) { alert(`Une justification est obligatoire pour modifier ${estDevis ? 'un devis livré' : 'une commande livrée'}.`); return; }
      if (linesDirty) { setAskStock(true); return; } // le stock ne concerne que les lignes
      save(false);
      return;
    }
    save();
  };

  const save = async (adjustStock?: boolean) => {
    if (!item.id) return;
    setAskStock(false);
    setSaving(true);
    // Une référence LIBRE n'a pas de productId : on l'envoie via `description`,
    // sinon la ligne était purement et simplement supprimée à l'enregistrement.
    const items = lines
      .filter(l => (l.productId || l.designation.trim()) && l.quantite > 0)
      .map(l => ({
        productId: l.productId ?? undefined,
        description: l.productId ? undefined : l.designation.trim(),
        quantity: l.quantite,
        unitPrice: l.prixUnitaire || undefined,
        metrage: l.metrage ?? undefined,
      }));
    // Pour un devis : on enregistre aussi la TVA et le prix global (somme des lignes)
    // SANS changer le statut → le devis peut être ajusté puis envoyé avant confirmation.
    const extra = estDevis
      ? { vatEnabled: tva, proposedPrice: total > 0 ? total : undefined }
      : {};
    const res = await fetch(`/api/${estDevis ? 'quotes' : 'orders'}/${item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // Livré : les lignes ne sont renvoyées que si elles ont changé (sinon seule la fiche part)
        ...((!livree || linesDirty) && { items }),
        ...extra,
        ...(livree && { justification: justification.trim(), adjustStock: adjustStock === true }),
        ...(adminModal && ficheDirty && { fiche: {
          ...fiche,
          ...(estDevis && { vatEnabled: undefined }), // devis : la TVA a son propre réglage ci-dessous
          ...(!livree && { createdAt: undefined, deliveredAt: undefined }), // dates : demande livrée seulement
        } }),
      }),
    });
    setSaving(false);
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      alert(d.error ?? `Impossible de modifier ${estDevis ? 'le devis' : 'la commande'}.`);
      return;
    }
    onSaved();
  };

  return (
    <>
      <div className="fixed inset-0 z-[150] bg-black/40 backdrop-blur-sm" onClick={onClose} />
      {/* Marges réduites sur mobile → plus de hauteur utile pour la liste produits */}
      <div className="fixed inset-0 z-[160] flex items-center justify-center p-2 md:p-6 pointer-events-none">
        <div className="pointer-events-auto bg-white rounded-2xl shadow-2xl p-4 md:p-6 w-[560px] max-w-[96vw] max-h-[94vh] md:max-h-[88vh] flex flex-col">
          <p className="text-[16px] font-bold text-[#0F172A] mb-1">Modifier {estDevis ? 'le devis' : 'la commande'}</p>
          <p className="text-[12px] text-[#8A9BB5] mb-4">{item.ref} — {item.entreprise || item.client}</p>

          <div className="flex-1 overflow-y-auto -mx-1 px-1">
            {/* En-têtes — même disposition que le formulaire de création */}
            <div className="hidden md:grid gap-2 mb-1 px-1" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr) 60px' }}>
              <span className="text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide">Catégorie</span>
              <span className="text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide">Référence</span>
              <span className="text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide">Métrage (m)</span>
            </div>

            <div className="flex flex-col gap-2">
              {lines.map((l, i) => {
                const ligneProducts = l.categoryId
                  ? products.filter(p => (p.category?.id ?? p.categoryId) === l.categoryId)
                  : products;
                return (
                <div key={i} className="rounded-xl border border-[#E2E8F0] p-3 md:p-0 md:border-0 md:rounded-none">
                  {/* Catégorie seule sur mobile, puis Référence + Métrage */}
                  <div className="md:grid md:gap-2 md:items-center" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr) 60px' }}>
                    <div className="mb-2 md:mb-0">
                      <span className="md:hidden block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">Catégorie</span>
                      <AdminSelect
                        className="w-full"
                        value={l.categoryId}
                        onChange={(v) => setLine(i, { categoryId: v, designation: '', productId: null })}
                        options={[
                          { value: '', label: 'Toutes catégories' },
                          ...categories.map((c) => ({ value: c.id, label: c.name })),
                        ]}
                      />
                    </div>
                    <div className="grid grid-cols-[1fr_84px] gap-2 md:contents">
                      <div>
                        <span className="md:hidden block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">Référence</span>
                        <RefSelect
                          value={l.designation}
                          products={ligneProducts}
                          allowFree
                          onChange={(ref, isFree) => {
                            if (isFree) setLine(i, { designation: ref, productId: null });
                            else selectRef(i, ref);
                          }}
                        />
                      </div>
                      <div>
                        <span className="md:hidden block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">Métrage</span>
                        <input type="number" min="0" step="any" value={l.metrage ?? ''} placeholder="—"
                          onChange={e => setLine(i, { metrage: e.target.value === '' ? null : Number(e.target.value) })}
                          className={inputCls + ' w-full text-center'} />
                      </div>
                    </div>
                  </div>

                  {/* Qté · Prix unitaire, alignés à droite */}
                  <div className="flex items-end justify-end gap-2 mt-2">
                    <div className="w-[72px]">
                      <span className="block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">Qté</span>
                      <input type="number" min="1" value={l.quantite}
                        onChange={e => setLine(i, { quantite: Math.max(1, Number(e.target.value)) })}
                        className={inputCls + ' w-full text-center'} />
                    </div>
                    <div className="w-[110px]">
                      <span className="block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">
                        Prix unit. DA{estDevis && <span className="normal-case text-[#C7D2DE]"> (facult.)</span>}
                      </span>
                      <input type="number" min="0" step="any" value={l.prixUnitaire}
                        onChange={e => setLine(i, { prixUnitaire: Number(e.target.value) })}
                        className={inputCls + ' w-full text-right'} />
                    </div>
                    {lines.length > 1 ? (
                      <button onClick={() => setLines(prev => prev.filter((_, idx) => idx !== i))}
                        title="Retirer la ligne"
                        className="w-8 h-[38px] flex-shrink-0 flex items-center justify-center rounded-lg text-[#ABBED1] hover:text-[#EF4444] hover:bg-[#FEF2F2] transition-colors">
                        <svg width={13} height={13} fill="none" viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/></svg>
                      </button>
                    ) : <span className="w-8 flex-shrink-0" />}
                  </div>
                </div>
                );
              })}
            </div>
            <button onClick={() => setLines(prev => [...prev, { categoryId: '', productId: null, designation: '', quantite: 1, prixUnitaire: 0, metrage: null }])}
              className="mt-3 flex items-center gap-1.5 text-[12px] font-bold text-[#4CAF4F] hover:text-[#388E3C] transition-colors">
              <svg width={14} height={14} fill="none" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
              Ajouter un produit
            </button>

            {/* Fiche complète — admins seulement */}
            {adminModal && (
              <div className="mt-4 border-t border-[#F2F4F7] pt-3">
                <button type="button" onClick={() => setFicheOpen((v) => !v)}
                  className="flex items-center gap-1.5 text-[12px] font-bold text-[#374151] hover:text-[#0F172A]">
                  <span style={{ display: 'inline-block', transform: ficheOpen ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }}>›</span>
                  Informations de {estDevis ? 'ce devis' : 'cette commande'} (admin){ficheDirty ? ' · modifié' : ''}
                </button>
                {ficheOpen && (
                  <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {([
                      ['clientName', 'Nom du client'], ['clientCompany', 'Entreprise'],
                      ['clientPhone', 'Téléphone'], ['clientWilaya', 'Wilaya'],
                      ['clientCommune', 'Commune'], ['invoiceNumber', 'N° de facture'],
                    ] as const).map(([k, label]) => (
                      <div key={k}>
                        <span className="block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">{label}</span>
                        <input value={fiche[k]} onChange={(e) => setF({ [k]: e.target.value } as Partial<typeof initialFiche>)} className={inputCls + ' w-full'} />
                      </div>
                    ))}
                    <div>
                      <span className="block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">Mode de paiement</span>
                      <select value={fiche.paymentMethod} onChange={(e) => setF({ paymentMethod: e.target.value })} className={inputCls + ' w-full bg-white'}>
                        <option value="">—</option>
                        {['Espèces', 'Chèque', 'Virement', 'Versement', 'À crédit', 'Dépensé', 'Offert'].map((m) => <option key={m} value={m}>{m}</option>)}
                        {fiche.paymentMethod && !['Espèces', 'Chèque', 'Virement', 'Versement', 'À crédit', 'Dépensé', 'Offert'].includes(fiche.paymentMethod) && <option value={fiche.paymentMethod}>{fiche.paymentMethod}</option>}
                      </select>
                    </div>
                    <div>
                      <span className="block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">Date de règlement</span>
                      <input type="date" value={fiche.paymentDate} onChange={(e) => setF({ paymentDate: e.target.value })} className={inputCls + ' w-full'} />
                    </div>
                    <div>
                      <span className="block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">Source</span>
                      <select value={fiche.source} onChange={(e) => setF({ source: e.target.value })} className={inputCls + ' w-full bg-white'}>
                        {[['SITE', 'Site'], ['ADMIN', 'Admin'], ['WHATSAPP', 'WhatsApp'], ['TELEPHONE', 'Téléphone'], ['AUTRE', 'Autre'], ['ROLLINK', 'Rollink']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                    </div>
                    {!estDevis && (
                      <label className="flex items-center gap-2 text-[13px] font-semibold text-[#374151] self-end pb-2">
                        <input type="checkbox" checked={fiche.vatEnabled} onChange={(e) => setF({ vatEnabled: e.target.checked })} /> TVA appliquée
                      </label>
                    )}
                    {(estDevis ? tva : fiche.vatEnabled) && (
                      <label className="flex items-center gap-2 text-[13px] font-semibold text-[#374151] self-end pb-2" title="Coché : les prix saisis sont déjà TTC (la TVA n'est pas ajoutée). Décoché : les prix sont HT, la TVA 19 % est ajoutée au total.">
                        <input type="checkbox" checked={fiche.priceIncludesVat} onChange={(e) => setF({ priceIncludesVat: e.target.checked })} /> Prix saisis déjà TTC
                      </label>
                    )}
                    {livree && (
                      <>
                        <div>
                          <span className="block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">Date de {estDevis ? 'la demande' : 'la commande'}</span>
                          <input type="date" value={fiche.createdAt} onChange={(e) => setF({ createdAt: e.target.value })} className={inputCls + ' w-full'} />
                        </div>
                        <div>
                          <span className="block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">Date de livraison</span>
                          <input type="date" value={fiche.deliveredAt} onChange={(e) => setF({ deliveredAt: e.target.value })} className={inputCls + ' w-full'} />
                        </div>
                      </>
                    )}
                    <div className="sm:col-span-2">
                      <span className="block text-[10px] font-bold text-[#ABBED1] uppercase tracking-wide mb-1">Notes</span>
                      <textarea value={fiche.notes} onChange={(e) => setF({ notes: e.target.value })} rows={2} className={inputCls + ' w-full resize-none'} />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {estDevis && (
            /* TVA : conservée à l'enregistrement, sans avoir à confirmer le devis */
            <button type="button" onClick={() => setTva(v => !v)}
              className="flex items-center gap-2 w-full mt-3 px-3 py-2.5 rounded-xl border text-[13px] font-semibold transition-colors"
              style={{ borderColor: tva ? '#4CAF4F' : '#E2E8F0', background: tva ? '#F0FDF4' : '#fff', color: tva ? '#166534' : '#8A9BB5' }}>
              <span className="w-4 h-4 rounded border-2 flex items-center justify-center flex-shrink-0"
                style={{ borderColor: tva ? '#4CAF4F' : '#D1D5DB', background: tva ? '#4CAF4F' : '#fff' }}>
                {tva && <svg width={9} height={9} viewBox="0 0 12 12" fill="none"><path d="M2 6L5 9L10 3" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
              </span>
              TVA appliquée (19%)
            </button>
          )}

          {/* Total : HT / TVA / TTC quand la TVA est cochée, sinon total simple */}
          <div className="py-3 mt-2 border-t border-[#F2F4F7]">
            {tva ? (
              <>
                <div className="flex justify-between text-[12px] text-[#8A9BB5] mb-1"><span>Total HT</span><span>{total.toLocaleString('fr-FR')} DA</span></div>
                <div className="flex justify-between text-[12px] text-[#8A9BB5] mb-2"><span>TVA 19%</span><span>{Math.round(total * 0.19).toLocaleString('fr-FR')} DA</span></div>
                <div className="flex justify-between items-center"><span className="text-[13px] font-semibold text-[#374151]">Total TTC</span><span className="text-[17px] font-extrabold text-[#4CAF4F]">{Math.round(total * 1.19).toLocaleString('fr-FR')} DA</span></div>
              </>
            ) : (
              <div className="flex justify-between items-center">
                <span className="text-[13px] font-semibold text-[#374151]">Total{estDevis && total === 0 ? ' (facultatif)' : ''}</span>
                <span className="text-[17px] font-extrabold text-[#4CAF4F]">{total.toLocaleString('fr-FR')} DA</span>
              </div>
            )}
          </div>

          {livree && (
            <div className="mb-3">
              <label className="block text-[11px] font-bold text-[#0F172A] uppercase tracking-wide mb-1">Justification (obligatoire)</label>
              <textarea value={justification} onChange={e => setJustification(e.target.value)} rows={2}
                placeholder="Pourquoi modifier cette commande déjà livrée ?"
                className={inputCls + ' w-full resize-none'} />
            </div>
          )}

          {askStock ? (
            <div className="rounded-xl border-2 border-[#FDE68A] bg-[#FFFBEB] p-3">
              <p className="text-[13px] font-bold text-[#92400E] mb-1">Ajuster le stock ?</p>
              <p className="text-[12px] text-[#92400E] mb-3">Oui : la différence de quantité est répercutée sur le stock disponible. Non : le stock reste tel quel.</p>
              <div className="flex gap-2">
                <button onClick={() => setAskStock(false)} className="px-3 py-2 rounded-xl border border-[#E2E8F0] bg-white text-[12px] font-semibold text-[#374151]">Retour</button>
                <button onClick={() => save(false)} className="flex-1 px-3 py-2 rounded-xl border border-[#E2E8F0] bg-white text-[12px] font-bold text-[#374151]">Non, laisser tel quel</button>
                <button onClick={() => save(true)} className="flex-1 px-3 py-2 rounded-xl text-[12px] font-bold text-white" style={{ background: '#4CAF4F' }}>Oui, ajuster</button>
              </div>
            </div>
          ) : (
            <div className="flex gap-3">
              <button onClick={onClose} className="flex-1 px-4 py-2.5 rounded-xl border border-[#E2E8F0] text-[13px] font-semibold text-[#374151]">Annuler</button>
              <button onClick={onSaveClick} disabled={saving} className="flex-1 px-4 py-2.5 rounded-xl text-[13px] font-bold text-white disabled:opacity-60" style={{ background: '#4CAF4F' }}>
                {saving ? 'Enregistrement…' : 'Enregistrer'}
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

interface RequestPanelProps {
  item: RequestDetail;
  onClose: () => void;
  onStatusChange?: (ref: string, newStatut: string) => void;
  onConfirmQuoteWithPrice?: (item: RequestDetail & { _prix?: ConvertPrixData }) => void;
  users?: { id: string; name: string }[];
  onAssign?: (id: string, type: string, assignedToId: string | null) => void;
  onReassigned?: () => void; // appelé après un changement de client (refresh SANS toucher au statut)
  // Case "Attribuer automatiquement au commercial" — cf. RequestDetail.autoAssignStock.
  onToggleAutoAssign?: (id: string, type: string, value: boolean) => void;
}

// ── Bouton icône rond ────────────────────────────────────────────────────────
// hoverColor : si fourni, la bordure/icône/texte passent à cette couleur au survol
// (utilisé pour les boutons d'export PDF/Excel — survol vert clair)
function IconBtn({ href, onClick, title, color, hoverColor, children }: {
  href?: string; onClick?: () => void; title: string; color: string; hoverColor?: string; children: React.ReactNode;
}) {
  const cls = `w-9 h-9 rounded-full border flex items-center justify-center transition-colors`;
  const style = { borderColor: `${color}40`, color };
  const onEnter = (e: React.MouseEvent<HTMLElement>) => {
    const c = hoverColor ?? color;
    e.currentTarget.style.background = `${c}1A`;
    e.currentTarget.style.borderColor = c;
    e.currentTarget.style.color = c;
  };
  const onLeave = (e: React.MouseEvent<HTMLElement>) => {
    e.currentTarget.style.background = 'transparent';
    e.currentTarget.style.borderColor = `${color}40`;
    e.currentTarget.style.color = color;
  };
  if (href) return (
    <a href={href} target="_blank" rel="noopener noreferrer" title={title} className={cls} style={style}
      onMouseEnter={onEnter} onMouseLeave={onLeave}>
      {children}
    </a>
  );
  return (
    <button onClick={onClick} title={title} className={cls} style={style}
      onMouseEnter={onEnter} onMouseLeave={onLeave}>
      {children}
    </button>
  );
}

// ── Petit badge coloré avec une lettre (Gmail/Yahoo/Outlook/Viber n'ont pas
// besoin d'un logo pixel-perfect, juste d'être reconnaissables au coup d'œil).
function LetterBadge({ letter, bg }: { letter: string; bg: string }) {
  return (
    <span className="w-4 h-4 rounded-full flex items-center justify-center text-white flex-shrink-0"
      style={{ background: bg, fontSize: 9, fontWeight: 800 }}>
      {letter}
    </span>
  );
}

interface ContactOption { label: string; icon: React.ReactNode; onClick: () => void; }

// ── Bouton icône rond avec menu déroulant d'options (choix de l'outil) ───────
function ContactDropdown({ title, color, hoverColor, children, options }: {
  title: string; color: string; hoverColor?: string; children: React.ReactNode; options: ContactOption[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <IconBtn onClick={() => setOpen(o => !o)} title={title} color={color} hoverColor={hoverColor}>
        {children}
      </IconBtn>
      {open && (
        <>
          <div className="fixed inset-0 z-[100]" onClick={() => setOpen(false)} />
          <div className="absolute bottom-full left-0 mb-2 z-[110] bg-white rounded-xl border border-[#E2E8F0] shadow-xl overflow-hidden py-1"
            style={{ minWidth: 200 }}>
            {options.map((opt, i) => (
              <button key={i} onClick={() => { opt.onClick(); setOpen(false); }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-left hover:bg-[#F8FAFC] transition-colors">
                {opt.icon}
                <span className="text-[12px] font-semibold text-[#374151]">{opt.label}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ── Barre de progression du cycle de vie (En attente → Confirmé → Disponible → Livré) ──
// N'affiche que le tronc commun : Annulé/Retourné sont des embranchements à part, montrés
// séparément (cf. appelant) plutôt que comme une étape de plus sur cette ligne.
const PROGRESS_STEPS = ['En attente', 'Confirmé', 'Disponible', 'Livré'] as const;
// Commandes RollLink : jamais livrées dans PSI Dash (facturées/livrées côté RollLink) → pas d'étape « Livré ».
function ProgressSteps({ statut, sansLivraison = false }: { statut: string; sansLivraison?: boolean }) {
  const steps = sansLivraison ? PROGRESS_STEPS.slice(0, 3) : PROGRESS_STEPS;
  const currentIndex = steps.indexOf(statut as typeof PROGRESS_STEPS[number]);
  return (
    <div className="flex items-center">
      {steps.map((label, i) => {
        const done = i < currentIndex;
        const active = i === currentIndex;
        const color = done || active ? '#0F172A' : '#CBD5E1';
        return (
          <div key={label} className={`flex items-center ${i < steps.length - 1 ? 'flex-1' : ''}`}>
            <div className="flex flex-col items-center gap-1.5">
              <div className="w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0"
                style={{ background: active ? '#0F172A' : done ? '#EFF6FF' : '#F1F5F9', border: done ? '1.5px solid #93C5FD' : 'none' }}>
                {done ? (
                  <svg width={11} height={11} viewBox="0 0 24 24" fill="none"><path d="M20 6L9 17l-5-5" stroke="#3B82F6" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
                ) : (
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: active ? '#fff' : '#CBD5E1' }} />
                )}
              </div>
              <span className="text-[10px] font-bold whitespace-nowrap" style={{ color: active ? '#0F172A' : done ? '#3B82F6' : '#94A3B8' }}>{label}</span>
            </div>
            {i < steps.length - 1 && (
              <div className="flex-1 h-[2px] mx-1.5 -mt-4" style={{ background: i < currentIndex ? '#3B82F6' : '#E2E8F0' }} />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function RequestPanel({ item: itemProp, onClose, onStatusChange, onConfirmQuoteWithPrice, users, onAssign, onReassigned: onReassignedProp, onToggleAutoAssign }: RequestPanelProps) {
  // Bloquer le scroll du body quand le panneau est ouvert
  useLockBodyScroll();

  // Copie « fraîche » de la demande : après une modification (fiche, TVA, lignes, documents…), le panneau recharge
  // LUI-MÊME sa demande depuis le serveur, au lieu d'attendre que la page parente lui renvoie une nouvelle version.
  // (Avant : si la demande n'était pas dans la liste affichée — autre période, historique — ou si le parent ne
  // rafraîchissait pas, l'écran gardait l'ancienne version même si l'enregistrement avait réussi.)
  const [fresh, setFresh] = useState<RequestDetail | null>(null);
  useEffect(() => { setFresh(null); }, [itemProp]); // le parent a renvoyé une version à jour → on la reprend
  const item = fresh && fresh.id === itemProp.id ? fresh : itemProp;
  const refreshSelf = async () => {
    if (!itemProp.id) return;
    const devis = itemProp.type === 'Devis';
    try {
      const res = await fetch(`/api/${devis ? 'quotes' : 'orders'}/${itemProp.id}`, { cache: 'no-store' });
      if (!res.ok) return;
      const raw = await res.json();
      setFresh(devis ? quoteToDetail(raw) : orderToDetail(raw));
    } catch { /* le parent (polling) rattrapera */ }
  };
  const onReassigned = () => { onReassignedProp?.(); refreshSelf(); };
  
  const { can, isAdmin } = useRole();
  const canModifierStatuts = can('modifier_statuts');
  const canAssign = can('assign_commandes');
  const canReassign = can('reassigner_client');
  const [showReassign, setShowReassign] = useState(false);
  const [reassignSearch, setReassignSearch] = useState('');
  const [reassignPicked, setReassignPicked] = useState<{ id: string; name: string } | null>(null);
  const [reassignReason, setReassignReason] = useState('');
  const [showPriceModal, setShowPriceModal] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [editingNotes, setEditingNotes] = useState(false);
  // Confirmation avant d'assigner à quelqu'un de différent du responsable habituel
  // du client (cf. select "Pris en charge par" plus bas).
  const [pendingAssignChange, setPendingAssignChange] = useState<string | null>(null);

  // Carte "État du stock" (Confirmé, pas encore Disponible) : dépliée à la demande pour voir le
  // détail — disponible/réservé du produit/de la matière, et QUI retient ce qui est réservé
  // (commandes concernées, cf. GET /api/production-list|purchase-list/[id]). Chargé une seule
  // fois au premier dépli, mis en cache par id de ligne (jamais recalculé si on replie/déplie).
  const [stockDetailOpen, setStockDetailOpen] = useState(false);
  const [stockDetails, setStockDetails] = useState<Record<string, StockLineDetail | 'loading' | 'error'>>({});

  // Charge le détail de chaque ligne manquante au dépli — une seule fois (jamais reconstruit si
  // déjà en cache), et seulement les lignes reliées à une vraie liste d'achat/production (une
  // référence libre sans les deux ids n'a rien à charger).
  useEffect(() => {
    if (!stockDetailOpen) return;
    const blocked = (item.items ?? []).filter((i) => (i.resolvedQuantity ?? 0) < i.quantite);
    for (const i of blocked) {
      const kind = i.productionListItemId ? 'production' : i.purchaseListItemId ? 'purchase' : null;
      const id = i.productionListItemId ?? i.purchaseListItemId;
      if (!kind || !id || stockDetails[id]) continue;
      setStockDetails((prev) => ({ ...prev, [id]: 'loading' }));
      fetch(`/api/${kind === 'production' ? 'production-list' : 'purchase-list'}/${id}`)
        .then((r) => r.ok ? r.json() : Promise.reject())
        .then((data) => setStockDetails((prev) => ({ ...prev, [id]: data })))
        .catch(() => setStockDetails((prev) => ({ ...prev, [id]: 'error' })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stockDetailOpen, item.items]);

  const handleAssignChange = (newId: string) => {
    if (item.clientAssignedToId && newId !== item.clientAssignedToId && newId !== '' && item.id) {
      setPendingAssignChange(newId);
    } else if (item.id) {
      onAssign?.(item.id, item.type, newId || null);
    }
  };

  const openReassign = () => { setReassignSearch(''); setReassignPicked(null); setReassignReason(''); setShowReassign(true); };

  // Bascule "prioritaire" (togglable tant que Confirmé/pas encore produite) — ne change rien
  // au reste de la commande, juste son ordre dans les simulations FIFO du stock (cf.
  // src/lib/order-stock.ts `fifoCompare`). Refresh pur, comme la ré-assignation client.
  const togglePriority = async () => {
    if (!item.id) return;
    const endpoint = item.type === 'Devis' ? `/api/quotes/${item.id}` : `/api/orders/${item.id}`;
    const res = await fetch(endpoint, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ priority: !item.priority }) });
    if (!res.ok) { const err = await res.json().catch(() => ({})); alert(err.error ?? 'Action impossible'); return; }
    onReassigned?.();
  };

  // Ré-assigner la demande à un autre client (permission reassigner_client)
  // Les non-admins doivent justifier → la raison est enregistrée en note interne.
  const reassignClient = async (clientId: string, reason: string) => {
    if (!item.id) return;
    const endpoint = item.type === 'Devis' ? `/api/quotes/${item.id}` : `/api/orders/${item.id}`;
    const res = await fetch(endpoint, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId }) });
    if (!res.ok) { alert('Ré-assignation impossible'); return; }
    // Justification (non-admin) → note interne
    if (reason.trim()) {
      const noteRes = await fetch(notesBase, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: `[Changement de client] ${reason.trim()}` }),
      }).catch(() => null);
      if (!noteRes?.ok) alert('Le client a été changé, mais la justification n’a pas pu être enregistrée dans les notes.');
    }
    setShowReassign(false);
    // Refresh SANS rejouer un changement de statut (sinon notif parasite "mis en attente").
    // Fallback sur onStatusChange seulement si le parent n'a pas fourni onReassigned.
    if (onReassignedProp) onReassigned();
    else onStatusChange?.(item.ref, item.statut);
    onClose();
  };
  const [templateMode, setTemplateMode] = useState<'wa' | 'mail' | 'sms' | null>(null);
  const [emailOverride, setEmailOverride] = useState('');
  const isCommande = item.type === 'Commande';
  const isArchived = item.statut === 'Livré' || item.statut === 'Annulé' || item.statut === 'Retourné';

  // Fil de notes (auteur + date) — table RequestNote
  const notesBase = isCommande ? `/api/orders/${item.id}/notes` : `/api/quotes/${item.id}/notes`;
  const [notes, setNotes] = useState<{ id: string; content: string; createdAt: string; author: { name: string } }[]>([]);
  const [newNote, setNewNote] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  useEffect(() => {
    if (!item.id) return;
    fetch(notesBase).then((r) => (r.ok ? r.json() : [])).then(setNotes).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  const addNote = async () => {
    const content = newNote.trim();
    if (!content || !item.id) return;
    setSavingNote(true);
    const res = await fetch(notesBase, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content }) });
    setSavingNote(false);
    if (!res.ok) { alert('Impossible d’ajouter la note'); return; }
    const note = await res.json();
    setNotes((prev) => [note, ...prev]);
    setNewNote('');
  };

  const phoneDigits = item.telephone.replace(/\s/g, '');
  const waPhone = toWhatsAppNumber(item.telephone); // wa.me/Viber : international sans + ni 0
  const callHref = `tel:${phoneDigits}`;
  const openMail = () => {
    if (!item.email && !emailOverride) {
      const entered = window.prompt('Adresse email du destinataire :', '');
      if (!entered) return;
      setEmailOverride(entered);
    }
    setTemplateMode('mail');
  };

  const lignes = item.produits.split(',').map((p) => p.trim()).filter(Boolean);

  return (
    <>
      {/* Overlay fond - position fixed garantie */}
      <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0, 0, 0, 0.4)', backdropFilter: 'blur(4px)', zIndex: 130 }} onClick={onClose} />
      
      {/* Modale - ancrée en haut avec espacement fixe */}
      <div className="max-w-[600px] top-[13vh] md:top-[5vh]" style={{ position: 'fixed', left: '50%', transform: 'translateX(-50%)', zIndex: 140, width: '100%', padding: '0 1rem' }}>
        <div className="pointer-events-auto bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden w-full max-h-[80vh] md:max-h-[90vh]">

          {/* ── Header avec infos principales ── */}
          <div className="flex items-center justify-between px-6 py-3 border-b border-[#F2F4F7] flex-shrink-0">
            <div className="flex-1 min-w-0">
              {/* Mobile : tout compact sur 2 lignes */}
              <div className="md:hidden">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-[16px] font-extrabold text-[#0F172A] font-mono leading-none">{item.ref}</p>
                  <span className="text-[11px] font-semibold" style={{ color: isCommande ? '#4CAF4F' : '#8B5CF6' }}>{item.type}</span>
                  {item.source && (
                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full border whitespace-nowrap"
                      style={sourceBadgeStyle(item.source)}>
                      {getSourceLabel(item.source)}
                    </span>
                  )}
                  <StatusPill status={item.statut} small />
                </div>
                <p className="text-[11px] text-[#8A9BB5] mt-0.5">{item.date}{item.heure ? ` · ${item.heure}` : ''}</p>
              </div>

              {/* Desktop : organisation sur 2 lignes */}
              <div className="hidden md:block">
                {/* Ligne 1 : Numéro + Type */}
                <div className="flex items-center gap-2">
                  <p className="text-[18px] font-extrabold text-[#0F172A] font-mono leading-none">{item.ref}</p>
                  <span className="text-[11px] font-semibold" style={{ color: isCommande ? '#4CAF4F' : '#8B5CF6' }}>{item.type}</span>
                </div>
                {/* Ligne 2 : Source + Statut + Date/Heure */}
                <div className="flex items-center gap-2 mt-1">
                  {item.source && (
                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full border whitespace-nowrap"
                      style={sourceBadgeStyle(item.source)}>
                      {getSourceLabel(item.source)}
                    </span>
                  )}
                  <StatusPill status={item.statut} small />
                  <span className="text-[11px] text-[#8A9BB5]">{item.date}{item.heure ? ` · ${item.heure}` : ''}</span>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0 ml-3">
              {/* Imprimer / Excel — cachés sur mobile (usage bureau) */}
              <div className="hidden md:flex items-center gap-2">
                <IconBtn onClick={() => printDoc(item)} title="Imprimer en PDF" color="#374151" hoverColor="#4CAF4F">
                  <svg width={14} height={14} viewBox="0 0 24 24" fill="none"><path d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2M6 14h12v8H6v-8z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
                </IconBtn>
                <IconBtn onClick={() => exportExcel(item)} title="Exporter vers Excel" color="#374151" hoverColor="#4CAF4F">
                  <svg width={14} height={14} viewBox="0 0 24 24" fill="none"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6z" stroke="currentColor" strokeWidth="1.8"/><path d="M14 2v6h6M8 13h8M8 17h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                </IconBtn>
                <div className="w-px h-5 bg-[#E2E8F0] mx-1" />
              </div>
              <button onClick={onClose} className="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-[#F2F4F7] text-[#ABBED1] hover:text-[#374151] transition-colors">
                <svg width={14} height={14} viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/></svg>
              </button>
            </div>
          </div>

          {/* ── Barre de progression — cycle de vie réel (cf. DB_TO_UI, request-detail.ts) ── */}
          {!isArchived && (
            <div className="px-4 md:px-8 pt-4 pb-1 flex-shrink-0 border-b border-[#F2F4F7]">
              <ProgressSteps statut={item.statut} sansLivraison={item.source === 'ROLLINK'} />
            </div>
          )}
          {isArchived && (
            <div className="px-4 md:px-8 pt-3 pb-3 flex-shrink-0 border-b border-[#F2F4F7]">
              <span className="text-[12px] font-bold px-2.5 py-1 rounded-full"
                style={{
                  background: item.statut === 'Livré' ? '#F0FDF4' : item.statut === 'Retourné' ? '#FFFBEB' : '#FEF2F2',
                  color: item.statut === 'Livré' ? '#166534' : item.statut === 'Retourné' ? '#92400E' : '#991B1B',
                }}>
                {item.statut === 'Livré' ? '✓ Livré' : item.statut === 'Retourné' ? '↩ Retourné' : '✕ Annulé'}
              </span>
            </div>
          )}

          {/* ── Corps scrollable ── */}
          <div className="flex-1 overflow-y-auto no-scrollbar">
            <div className="px-4 md:px-8 py-6 flex flex-col gap-6">

              {/* État stock — visible uniquement Confirmé (pas encore Disponible), pour expliquer
                  ce qui bloque le passage automatique (cf. checkCompletion, order-stock.ts) */}
              {item.statut === 'Confirmé' && (() => {
                const blocked = (item.items ?? []).filter(i => (i.resolvedQuantity ?? 0) < i.quantite);
                if (blocked.length === 0) return null;
                const LIST_STATUS_LABEL: Record<string, string> = {
                  A_COMMANDER: 'en attente (pas encore commandé)',
                  COMMANDE: 'commandé, en attente de réception',
                  RECU: 'reçu',
                  A_PRODUIRE: 'en attente (pas encore en production)',
                  BLOQUE: 'bloqué (matière première manquante)',
                  EN_COURS: 'en cours de production',
                  PRODUIT: 'produit',
                };
                return (
                  <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3">
                    <button onClick={() => setStockDetailOpen((v) => !v)} className="w-full flex items-center justify-between">
                      <p className="text-[12px] font-bold text-[#92400E]">État du stock — pas encore disponible</p>
                      <svg width={14} height={14} viewBox="0 0 24 24" fill="none" className={`flex-shrink-0 transition-transform ${stockDetailOpen ? 'rotate-180' : ''}`}>
                        <path d="M6 9l6 6 6-6" stroke="#92400E" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                      </svg>
                    </button>
                    <ul className="flex flex-col gap-1 mt-1.5">
                      {blocked.map((i, idx) => {
                        const manquant = i.quantite - (i.resolvedQuantity ?? 0);
                        const statusLabel = i.listItemStatus ? LIST_STATUS_LABEL[i.listItemStatus] ?? i.listItemStatus : null;
                        const lineId = i.productionListItemId ?? i.purchaseListItemId ?? null;
                        const detail = lineId ? stockDetails[lineId] : undefined;
                        return (
                          <li key={idx} className="text-[12px] text-[#78350F]">
                            <span className="font-semibold">{i.designation}</span> — {manquant} manquant{manquant !== 1 ? 's' : ''}{statusLabel ? ` — ${statusLabel}` : ''}
                            {stockDetailOpen && (
                              <div className="mt-1 mb-2 ml-3 pl-3 border-l-2 border-[#FDE68A]">
                                {!lineId && (
                                  <p className="text-[11px] text-[#B45309] italic">Référence libre — pas de fiche produit, rien de plus à afficher.</p>
                                )}
                                {lineId && detail === 'loading' && (
                                  <p className="text-[11px] text-[#B45309] italic">Chargement…</p>
                                )}
                                {lineId && detail === 'error' && (
                                  <p className="text-[11px] text-[#B45309] italic">Échec du chargement.</p>
                                )}
                                {lineId && detail && detail !== 'loading' && detail !== 'error' && (() => {
                                  const stock = detail.product ?? detail.rawMaterial;
                                  const unit = detail.rawMaterial ? ` ${detail.rawMaterial.unit}` : '';
                                  // TOUTES les commandes/devis Confirmée ou Produite qui retiennent actuellement
                                  // une part du réservé (pas juste celles encore bloquées/en attente — cf.
                                  // productStockHolders, différent de "Commandes concernées" sur la page Stock).
                                  const holders = [...detail.holders.orderItems, ...detail.holders.quoteItems]
                                    // Exclut la commande/le devis actuellement ouvert(e) — inutile de se lister soi-même.
                                    .filter((h) => (h.order ?? h.quote)?.ref !== item.ref);
                                  return (
                                    <>
                                      {stock && (
                                        <p className="text-[11px] text-[#78350F]">
                                          Disponible : <span className="font-semibold">{stock.available}{unit}</span> · Réservé : <span className="font-semibold">{stock.reserved}{unit}</span>
                                          {detail.rawMaterial && <span className="text-[#B45309]"> ({detail.rawMaterial.reference} — {detail.rawMaterial.name})</span>}
                                        </p>
                                      )}
                                      {holders.length === 0 ? (
                                        <p className="text-[11px] text-[#B45309] italic mt-0.5">Aucune autre commande/devis ne retient ce stock.</p>
                                      ) : (
                                        <div className="mt-1">
                                          <p className="text-[10px] font-bold text-[#92400E] uppercase tracking-wide mb-1">Réservé par</p>
                                          <div className="flex flex-col gap-1.5">
                                            {holders.map((h, li) => {
                                              const parent = h.order ?? h.quote;
                                              const client = parent?.clientCompany || parent?.client?.company || parent?.clientName || parent?.client?.name || 'Client';
                                              return (
                                                <div key={li} className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white border border-[#FDE68A]">
                                                  <span className="flex items-center gap-1.5 flex-wrap min-w-0">
                                                    <span className="text-[12px] font-bold text-[#0F172A]">{parent?.ref ?? '—'}</span>
                                                    <span className="text-[11px] text-[#8A9BB5] truncate">{client}</span>
                                                  </span>
                                                  <span className="flex items-center gap-1.5 flex-shrink-0">
                                                    <span className="text-[12px] font-bold text-[#0F172A] tabular-nums">{h.quantity}{unit}</span>
                                                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${h.status === 'Produite' ? 'bg-[#F0FDF4] text-[#166534]' : 'bg-[#EEF2FF] text-[#4F46E5]'}`}>{h.status}</span>
                                                  </span>
                                                </div>
                                              );
                                            })}
                                          </div>
                                        </div>
                                      )}
                                    </>
                                  );
                                })()}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })()}

              {/* Infos client */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <p className="text-[11px] font-bold text-[#0F172A] uppercase tracking-wide">Client</p>
                  {canReassign && !isArchived && (
                    <button onClick={openReassign}
                      className="text-[11px] font-semibold text-[#8B5CF6] hover:underline">
                      Changer de client
                    </button>
                  )}
                </div>
                <div className="rounded-xl border-2 border-[#E2E8F0] overflow-hidden">
                  <div className="grid grid-cols-2">
                    {[
                      { label: 'Nom', value: item.client },
                      { label: 'Entreprise', value: item.entreprise },
                      { label: 'Téléphone', value: item.telephone },
                      { label: 'Wilaya', value: item.wilaya || '—' },
                      { label: 'Commune', value: item.commune || '—' },
                      ...(item.email ? [{ label: 'Email', value: item.email }] : []),
                      ...(item.adresse ? [{ label: 'Adresse', value: item.adresse }] : []),
                    ].map((info, i) => (
                      <div key={i} className="px-4 py-3 border-b border-r border-[#E2E8F0] last:border-b-0">
                        <p className="text-[10px] font-bold text-[#ABBED1] uppercase tracking-wider">{info.label}</p>
                        <p className="text-[13px] font-semibold text-[#0F172A] mt-0.5">{info.value}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Produits */}
              <div>
                <p className="text-[11px] font-bold text-[#0F172A] uppercase tracking-wide mb-3">
                  {isCommande ? 'Produits commandés' : 'Spécifications demandées'}
                </p>
                <div className="rounded-xl border-2 border-[#E2E8F0] overflow-hidden">
                  {/* Largeurs FIXES (pas `auto`) pour Qté/Prix unit./Total : chaque ligne ci-dessous
                      est sa propre grille — avec `auto`, chacune calcule sa largeur de colonne
                      selon SON propre contenu, donc les colonnes ne s'alignaient pas d'une ligne
                      à l'autre. Des tailles fixes, identiques partout, gardent tout aligné. */}
                  <div className="grid grid-cols-[1fr_72px_90px_100px] gap-x-3 bg-[#F8FAFC] px-4 py-2 border-b border-[#E2E8F0]">
                    <span className="text-[10px] font-bold text-[#ABBED1] uppercase tracking-wider">Référence</span>
                    <span className="text-[10px] font-bold text-[#ABBED1] uppercase tracking-wider text-right">Qté</span>
                    <span className="text-[10px] font-bold text-[#ABBED1] uppercase tracking-wider text-right">Prix unit.</span>
                    <span className="text-[10px] font-bold text-[#ABBED1] uppercase tracking-wider text-right">Total</span>
                  </div>
                  {/* Lignes détaillées (prix unitaire + total de ligne) ; à défaut, le texte « réf × qté » */}
                  {(item.items && item.items.length > 0
                    ? item.items.map((it) => ({ ref: it.designation, qte: it.quantite, pu: it.prixUnitaire }))
                    : lignes.map((ligne) => {
                        const match = ligne.match(/^(.+?)\s*×\s*(\d+)/);
                        return { ref: match ? match[1].trim() : ligne, qte: match ? Number(match[2]) : 0, pu: 0 };
                      })
                  ).map((l, i) => {
                    const dh = (n: number) => `${(Math.round(n * 100) / 100).toLocaleString('fr-FR')} DA`;
                    // Devis à prix global (pas de prix par ligne) → « — », le montant est dans le Total en bas
                    const aUnPrix = l.pu > 0;
                    return (
                      <div key={i} className="grid grid-cols-[1fr_72px_90px_100px] gap-x-3 items-center px-4 py-3 border-b border-[#E2E8F0] last:border-b-0">
                        <span className="text-[13px] font-medium text-[#374151] min-w-0 break-words">{l.ref}</span>
                        <span className="text-[13px] font-semibold text-[#8A9BB5] tabular-nums text-right whitespace-nowrap">{l.qte > 0 ? `${l.qte} roul.` : '—'}</span>
                        <span className="text-[13px] text-[#374151] tabular-nums text-right whitespace-nowrap">{aUnPrix ? dh(l.pu) : '—'}</span>
                        <span className="text-[13px] font-semibold text-[#0F172A] tabular-nums text-right whitespace-nowrap">{aUnPrix && l.qte > 0 ? dh(l.qte * l.pu) : '—'}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Colis & documents (QR + étiquette) puis Preuve de livraison (QR scanné / réception confirmée) */}
              {item.id && (
                <ReceiptSection
                  kind={item.type === 'Devis' ? 'quote' : 'order'}
                  id={item.id}
                  refLabel={item.ref}
                  sub={item.entreprise && item.entreprise !== '—' ? item.entreprise : item.client}
                  token={item.receiptToken}
                  labelCount={item.labelCount}
                  scannedAt={item.receiptScannedAt}
                  confirmedAt={item.receiptConfirmedAt}
                  seenAt={item.receiptSeenAt}
                  rolllink={item.source === 'ROLLINK'}
                  onChanged={onReassigned}
                />
              )}

              {/* Documents : bon de livraison, facture (depuis les BL), proforma */}
              {item.id && item.source !== 'ROLLINK' && (
                <DocumentsSection kind={item.type === 'Devis' ? 'quote' : 'order'} id={item.id} />
              )}

              {/* Facturation & règlement — affiché seulement si au moins une info existe */}
              {(item.invoiceNumber || item.paymentMethod || item.paymentDate || item.vatEnabled || item.salesRepName) && (
                <div>
                  <p className="text-[11px] font-bold text-[#0F172A] uppercase tracking-wide mb-2">Facturation & règlement</p>
                  <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3 flex flex-col gap-2">
                    {item.invoiceNumber && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[12px] text-[#8A9BB5]">N° facture</span>
                        <span className="text-[13px] font-bold text-[#0F172A] flex items-center gap-1.5">
                          {item.invoiceNumber}
                          {item.invoiceNumberReused && (
                            <span title="Numéro réattribué : il avait été libéré par une commande annulée ou supprimée, la numérotation reste sans trou."
                              className="px-1.5 py-0.5 rounded-md bg-[#FEF3C7] text-[#92400E] text-[10px] font-bold cursor-help">R</span>
                          )}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[12px] text-[#8A9BB5]">TVA</span>
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full"
                        style={item.vatEnabled
                          ? { background: '#F0FDF4', color: '#166534', border: '1px solid #BBF7D0' }
                          : { background: '#F9FAFB', color: '#6B7280', border: '1px solid #E5E7EB' }}>
                        {item.vatEnabled ? 'Appliquée' : 'Non appliquée'}
                      </span>
                    </div>
                    {item.paymentMethod && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[12px] text-[#8A9BB5]">Mode de paiement</span>
                        <span className="text-[13px] font-semibold text-[#374151]">{item.paymentMethod}</span>
                      </div>
                    )}
                    {item.paymentDate && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[12px] text-[#8A9BB5]">Date de règlement</span>
                        <span className="text-[13px] font-semibold text-[#374151]">{item.paymentDate}</span>
                      </div>
                    )}
                    {item.salesRepName && !item.assignedToName && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[12px] text-[#8A9BB5]">Commercial (importé)</span>
                        <span className="text-[13px] font-semibold text-[#374151]">{item.salesRepName}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Pris en charge par */}
              <div>
                <p className="text-[11px] font-bold text-[#0F172A] uppercase tracking-wide mb-2">Pris en charge par</p>
                {canAssign && onAssign && users ? (
                  <div className="relative">
                    <select
                      value={item.assignedToId ?? ''}
                      onChange={(e) => handleAssignChange(e.target.value)}
                      className="w-full appearance-none pl-3 pr-9 py-2.5 rounded-xl border border-[#E2E8F0] text-[13px] font-medium text-[#374151] focus:outline-none focus:border-[#4CAF4F] focus:ring-[3px] focus:ring-[#4CAF4F]/15 transition-all bg-white cursor-pointer">
                      <option value="">— Non assigné —</option>
                      {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                    <svg className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-[#8A9BB5]" width={14} height={14} viewBox="0 0 24 24" fill="none"><path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
                  </div>
                ) : (
                  <div className="rounded-xl border-2 border-[#E2E8F0] px-4 py-3">
                    <p className="text-[13px] font-semibold text-[#374151]">{item.assignedToName ?? '— Non assigné —'}</p>
                  </div>
                )}
              </div>

              {item.message && (
                <div>
                  <p className="text-[11px] font-bold text-[#0F172A] uppercase tracking-wide mb-2">Message du client</p>
                  <div className="rounded-xl border-2 border-[#E2E8F0] px-4 py-3">
                    <p className="text-[13px] text-[#374151] leading-relaxed">{item.message}</p>
                  </div>
                </div>
              )}

              {/* Total — toujours tout en bas, avec détail TVA si applicable */}
              {(() => {
                const hasTva = item.vatEnabled === true;
                const hasItems = item.items && item.items.length > 0;
                // Somme des lignes : HT en temps normal, déjà TTC pour les ventes importées
                // (priceIncludesVat) → TVA déduite, pas ajoutée (même règle que le bon et le PDF)
                const sommeLignes = hasItems ? (item.items || []).reduce((acc, it) => acc + it.quantite * it.prixUnitaire, 0) : 0;
                const dejaTtc = hasTva && item.priceIncludesVat === true;
                const ht = dejaTtc ? Math.round((sommeLignes / 1.19) * 100) / 100 : sommeLignes;
                const total = dejaTtc ? sommeLignes : hasItems && hasTva ? Math.round(sommeLignes * 1.19) : sommeLignes;
                
                return (
                  <div className="rounded-xl border border-[#F2F4F7] px-4 py-3 flex flex-col gap-2">
                    {hasItems && hasTva && (
                      <div className="flex items-center justify-between pb-2 border-b border-[#F2F4F7]">
                        <span className="text-[12px] text-[#8A9BB5]">HT</span>
                        <span className="text-[13px] font-semibold text-[#374151]">{ht.toLocaleString('fr-FR')} DA</span>
                      </div>
                    )}
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[10px] font-bold uppercase tracking-wide" style={{ color: isCommande ? '#166534' : '#5B21B6' }}>
                        {hasItems && hasTva ? 'Total TTC' : (isCommande ? 'Total HT' : 'Montant estimé')}
                      </span>
                      <div className="flex items-center gap-3">
                        <span className="text-[22px] font-extrabold" style={{ color: isCommande ? '#4CAF4F' : '#8B5CF6' }}>
                          {hasItems && total > 0 ? `${total.toLocaleString('fr-FR')} DA` : item.montant}
                        </span>
                        {/* Devis non archivé + permission → modifier le prix (rouvre le popup) */}
                        {!isCommande && !isArchived && canModifierStatuts && onConfirmQuoteWithPrice && (
                          <button onClick={() => setShowPriceModal(true)} title="Modifier le prix"
                            className="w-7 h-7 flex items-center justify-center rounded-lg text-[#8B5CF6] hover:bg-[#EDE9FE] transition-colors">
                            <svg width={14} height={14} fill="none" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/><path d="M18.5 2.5a2.1 2.1 0 013 3L12 15l-4 1 1-4 9.5-9.5z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Auto-attribution au commercial — uniquement En attente/Confirmé (cf.
                  Order.autoAssignStock), et seulement si un commercial est assigné. */}
              {(item.statut === 'En attente' || item.statut === 'Confirmé') && canModifierStatuts && onToggleAutoAssign && (
                <label
                  title={item.assignedToId ? undefined : "Assigne d'abord un commercial (\"Pris en charge par\") pour activer ceci"}
                  className={`flex items-start gap-2.5 px-4 py-3 rounded-xl border border-[#F2F4F7] ${item.assignedToId ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'}`}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(item.autoAssignStock)}
                    disabled={!item.assignedToId}
                    onChange={(e) => onToggleAutoAssign(item.id!, item.type, e.target.checked)}
                    className="w-4 h-4 mt-0.5 flex-shrink-0"
                  />
                  <span>
                    <span className="block text-[12px] font-bold text-[#0F172A]">Attribuer automatiquement au commercial</span>
                    <span className="block text-[11px] text-[#8A9BB5] mt-0.5">
                      Dès que du stock est réservé pour {isCommande ? 'cette commande' : 'ce devis'}, il est crédité à {item.assignedToName ?? 'son commercial'} automatiquement.
                    </span>
                  </span>
                </label>
              )}

            </div>
          </div>

          {/* ── Footer ── */}
          <div className="flex-shrink-0 border-t border-[#F2F4F7] px-4 md:px-6 py-4 bg-[#FAFCFF]">
            <div className="flex flex-col gap-3">

              {/* Ligne 1 : icônes rondes contact + export */}
              <div className="flex items-center gap-2 flex-wrap">
                {/* Appeler : choix du canal (téléphone, WhatsApp, Viber) */}
                <ContactDropdown title="Appeler" color="#3B82F6" hoverColor="#3B82F6" options={[
                  {
                    label: 'Appel téléphonique', onClick: () => { window.location.href = callHref; },
                    icon: <svg width={14} height={14} fill="none" viewBox="0 0 24 24" className="text-[#3B82F6] flex-shrink-0"><path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 013.08 9.81 19.79 19.79 0 01.01 1.18 2 2 0 012 0h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L6.09 7.91a16 16 0 006 6l1.27-1.27a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>,
                  },
                  {
                    label: 'WhatsApp', onClick: () => window.open(`https://wa.me/${waPhone}`, '_blank'),
                    icon: <svg width={14} height={14} viewBox="0 0 24 24" fill="#25D366" className="flex-shrink-0"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/><path d="M12 0C5.373 0 0 5.373 0 12c0 2.124.554 4.118 1.522 5.854L.057 23.714a.5.5 0 00.61.639l5.963-1.562A11.942 11.942 0 0012 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 21.894a9.878 9.878 0 01-5.031-1.378l-.361-.214-3.741.981.998-3.648-.235-.374A9.862 9.862 0 012.106 12C2.106 6.53 6.53 2.106 12 2.106c5.471 0 9.894 4.424 9.894 9.894 0 5.471-4.423 9.894-9.894 9.894z"/></svg>,
                  },
                  {
                    label: 'Viber', onClick: () => { window.location.href = `viber://chat?number=%2B${waPhone.replace(/^0/, '')}`; },
                    icon: <LetterBadge letter="V" bg="#7360F2" />,
                  },
                ]}>
                  <svg width={15} height={15} fill="none" viewBox="0 0 24 24"><path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 013.08 9.81 19.79 19.79 0 01.01 1.18 2 2 0 012 0h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L6.09 7.91a16 16 0 006 6l1.27-1.27a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                </ContactDropdown>

                {/* Message : choix de l'appli (WhatsApp, SMS) */}
                <ContactDropdown title="Message" color="#25D366" hoverColor="#25D366" options={[
                  {
                    label: 'WhatsApp', onClick: () => setTemplateMode('wa'),
                    icon: <svg width={14} height={14} viewBox="0 0 24 24" fill="#25D366" className="flex-shrink-0"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/><path d="M12 0C5.373 0 0 5.373 0 12c0 2.124.554 4.118 1.522 5.854L.057 23.714a.5.5 0 00.61.639l5.963-1.562A11.942 11.942 0 0012 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 21.894a9.878 9.878 0 01-5.031-1.378l-.361-.214-3.741.981.998-3.648-.235-.374A9.862 9.862 0 012.106 12C2.106 6.53 6.53 2.106 12 2.106c5.471 0 9.894 4.424 9.894 9.894 0 5.471-4.423 9.894-9.894 9.894z"/></svg>,
                  },
                  {
                    label: 'SMS', onClick: () => setTemplateMode('sms'),
                    icon: <svg width={14} height={14} fill="none" viewBox="0 0 24 24" className="text-[#3B82F6] flex-shrink-0"><path d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>,
                  },
                ]}>
                  <svg width={14} height={14} fill="none" viewBox="0 0 24 24"><path d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
                </ContactDropdown>

                {/* Email : envoi direct depuis l'adresse de l'entreprise — demande l'adresse du client si absente */}
                <IconBtn onClick={openMail} title="Envoyer un email" color="#F97316" hoverColor="#F97316">
                  <svg width={13} height={13} fill="none" viewBox="0 0 24 24"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" stroke="currentColor" strokeWidth="1.8"/><path d="M22 6l-10 7L2 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                </IconBtn>
              </div>

              {/* Ligne 2 : Notes+Modifier à gauche, actions statut à droite.
                  `w-full` + `justify-end` sur le 2e bloc : quand ça passe à la ligne
                  sur mobile, les actions restent alignées à DROITE (et non à gauche). */}
              <div className="flex items-start justify-between gap-3 gap-y-2 flex-wrap">
              <div className="flex items-center gap-2">
                <button onClick={() => { setNewNote(''); setEditingNotes(true); }}
                  className="flex items-center gap-1.5 px-3 h-9 rounded-full border text-[11px] font-bold transition-colors"
                  style={{ borderColor: '#ABBED140', color: '#8A9BB5' }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = '#F8FAFC')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
                  <svg width={13} height={13} fill="none" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                  Notes{notes.length > 0 ? ` (${notes.length})` : ''}
                </button>
                {/* "Livrée" reste modifiable, mais seulement par un admin (correction d'erreur
                    après coup) — Annulée/Retournée restent verrouillées pour tout le monde. */}
                {(!isArchived || (item.statut === 'Livré' && isAdmin)) && canModifierStatuts && (
                  <button onClick={() => setShowEdit(true)}
                    className="flex items-center gap-1.5 px-3 h-9 rounded-full border text-[11px] font-bold transition-colors"
                    style={{ borderColor: '#4CAF4F40', color: '#4CAF4F' }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = '#F0FDF4')}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
                    <svg width={13} height={13} fill="none" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                    Modifier
                  </button>
                )}
              </div>

              {/* Droite : actions statut (côte à côte, toujours alignées à droite) */}
              <div className="flex flex-row items-center gap-2 flex-wrap justify-end ml-auto">
                {/* Prioritaire — togglable uniquement tant que Confirmé (pas encore Produit) */}
                {item.statut === 'Confirmé' && canModifierStatuts && (
                  <button onClick={togglePriority}
                    className={`px-3 py-1.5 rounded-lg text-[12px] font-bold border transition-colors ${item.priority ? 'border-[#DC2626] text-[#DC2626] bg-[#FEF2F2] hover:bg-[#FEE2E2]' : 'border-[#E2E8F0] text-[#374151] hover:bg-[#F8FAFC]'}`}>
                    {item.priority ? '★ Prioritaire' : '☆ Marquer prioritaire'}
                  </button>
                )}
                {!isArchived && onStatusChange && canModifierStatuts && (
                  <>
                    {/* Commande en attente → Confirmer (garde le détail ouvert) */}
                    {isCommande && item.statut === 'En attente' && (
                      <button onClick={() => onStatusChange(item.ref, 'Confirmé')}
                        className="px-4 py-2 rounded-lg text-[13px] font-bold border border-[#4CAF4F] text-[#4CAF4F] hover:bg-[#F0FDF4] transition-colors">
                        Confirmer
                      </button>
                    )}
                    {/* Commande confirmée → Marquer Disponible (avant la livraison) */}
                    {isCommande && item.statut === 'Confirmé' && (
                      <button onClick={() => onStatusChange(item.ref, 'Disponible')}
                        className="px-4 py-2 rounded-lg text-[13px] font-bold border border-[#4CAF4F] text-[#4CAF4F] hover:bg-[#F0FDF4] transition-colors">
                        Marquer Disponible
                      </button>
                    )}
                    {/* Commande déjà disponible → Marquer Livré (statut final → ferme) */}
                    {isCommande && item.statut === 'Disponible' && item.source !== 'ROLLINK' && (
                      <button onClick={() => onStatusChange(item.ref, 'Livré')}
                        className="px-4 py-2 rounded-lg text-[13px] font-bold border border-[#4CAF4F] text-[#4CAF4F] hover:bg-[#F0FDF4] transition-colors">
                        Marquer Livré
                      </button>
                    )}
                    {/* Devis en attente → Confirmer ouvre d'abord la modale de prix (obligatoire) */}
                    {!isCommande && item.statut === 'En attente' && (
                      <button onClick={() => (onConfirmQuoteWithPrice ? setShowPriceModal(true) : onStatusChange(item.ref, 'Confirmé'))}
                        className="px-4 py-2 rounded-lg text-[13px] font-bold border border-[#4CAF4F] text-[#4CAF4F] hover:bg-[#F0FDF4] transition-colors">
                        Confirmer
                      </button>
                    )}
                    {/* Devis confirmé → Marquer Disponible (avant la livraison) */}
                    {!isCommande && item.statut === 'Confirmé' && (
                      <button onClick={() => onStatusChange(item.ref, 'Disponible')}
                        className="px-4 py-2 rounded-lg text-[13px] font-bold border border-[#4CAF4F] text-[#4CAF4F] hover:bg-[#F0FDF4] transition-colors">
                        Marquer Disponible
                      </button>
                    )}
                    {/* Devis déjà disponible → Marquer Livré (statut final → ferme) */}
                    {!isCommande && item.statut === 'Disponible' && (
                      <button onClick={() => onStatusChange(item.ref, 'Livré')}
                        className="px-4 py-2 rounded-lg text-[13px] font-bold border border-[#4CAF4F] text-[#4CAF4F] hover:bg-[#F0FDF4] transition-colors">
                        Marquer Livré
                      </button>
                    )}
                    <button onClick={() => { if (window.confirm(`Annuler ${item.type.toLowerCase()} de ${item.entreprise || item.client} ?`)) onStatusChange(item.ref, 'Annulé'); }}
                      className="px-3 py-1.5 rounded-lg text-[12px] font-semibold border border-[#FECACA] text-[#EF4444] hover:bg-[#FEF2F2] transition-colors">
                      Annuler
                    </button>
                  </>
                )}

                {item.statut === 'Annulé' && onStatusChange && canModifierStatuts && (
                  <button onClick={() => onStatusChange(item.ref, 'En attente')}
                    className="px-4 py-2 rounded-lg text-[13px] font-semibold border border-[#ABBED1]/60 text-[#374151] hover:border-[#374151]/40 transition-colors">
                    Restaurer
                  </button>
                )}

                {/* Livré → possibilité de signaler un retour colis (remise en stock manuelle ensuite) */}
                {item.statut === 'Livré' && onStatusChange && canModifierStatuts && (
                  <button onClick={() => { if (window.confirm('Signaler ce colis comme retourné ?')) onStatusChange(item.ref, 'Retourné'); }}
                    className="px-4 py-2 rounded-lg text-[13px] font-semibold border border-[#FDE68A] text-[#92400E] hover:bg-[#FFFBEB] transition-colors">
                    Signaler un retour
                  </button>
                )}
              </div>
              </div>

            </div>
            <p className="text-[10px] text-[#ABBED1] mt-3">{item.ref} · PSI Paper Solutions Industry · www.psi.dz</p>
          </div>

        </div>
      </div>

      {showEdit && (
        <EditOrderModal
          item={item}
          onClose={() => setShowEdit(false)}
          onSaved={() => {
            // On ferme la modale de modification, PAS le détail : l'utilisateur
            // reste sur la commande qu'il vient d'éditer (le parent resynchronise).
            setShowEdit(false);
            // ⚠️ Rafraîchissement PUR : surtout pas onStatusChange, qui renvoie
            // un PATCH de statut au serveur → fausse notif "statut modifié".
            onReassigned?.();
          }}
        />
      )}

      {editingNotes && (
        <>
          <div className="fixed inset-0 z-[150] bg-black/40 backdrop-blur-sm" onClick={() => setEditingNotes(false)} />
          <div className="fixed inset-0 z-[160] flex items-center justify-center p-4 md:p-6 pointer-events-none">
            <div className="pointer-events-auto bg-white rounded-2xl shadow-2xl w-[460px] max-w-[94vw] max-h-[90vh] flex flex-col overflow-hidden">
              <div className="px-5 py-4 border-b border-[#F2F4F7]">
                <p className="text-[15px] font-bold text-[#0F172A]">Notes internes</p>
                <p className="text-[12px] text-[#8A9BB5] mt-0.5">{item.ref} — non visible par le client</p>
              </div>

              {/* Ajouter une note */}
              <div className="px-5 py-4 border-b border-[#F2F4F7]">
                <textarea autoFocus value={newNote} onChange={e => setNewNote(e.target.value)} rows={2} placeholder="Écrire une note…"
                  className="w-full resize-none px-3 py-2.5 rounded-xl border border-[#E2E8F0] text-[13px] text-[#374151] focus:outline-none focus:border-[#4CAF4F] focus:ring-[3px] focus:ring-[#4CAF4F]/15 transition-all" />
                <div className="flex justify-end mt-2">
                  <button onClick={addNote} disabled={savingNote || !newNote.trim()}
                    className="px-4 py-2 rounded-xl text-[13px] font-bold text-white disabled:opacity-40 transition-opacity" style={{ background: '#4CAF4F' }}>
                    {savingNote ? 'Ajout…' : 'Ajouter'}
                  </button>
                </div>
              </div>

              {/* Fil des notes */}
              <div className="flex-1 overflow-y-auto px-5 py-4 flex flex-col gap-3">
                {notes.length === 0 ? (
                  <p className="text-[13px] text-[#ABBED1] text-center py-6">Aucune note pour l’instant.</p>
                ) : notes.map((n) => (
                  <div key={n.id} className="rounded-xl border border-[#F2F4F7] px-3.5 py-2.5">
                    <p className="text-[13px] text-[#374151] leading-snug whitespace-pre-wrap">{n.content}</p>
                    <p className="text-[11px] text-[#ABBED1] mt-1.5">
                      <span className="font-semibold text-[#8A9BB5]">{n.author?.name ?? '—'}</span>
                      {' · '}{new Date(n.createdAt).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </div>
                ))}
              </div>

              <div className="px-5 py-3 border-t border-[#F2F4F7]">
                <button onClick={() => setEditingNotes(false)} className="w-full px-4 py-2.5 rounded-xl border border-[#E2E8F0] text-[13px] font-semibold text-[#374151]">Fermer</button>
              </div>
            </div>
          </div>
        </>
      )}


      {showPriceModal && onConfirmQuoteWithPrice && (
        <PriceModal
          item={item}
          onClose={() => setShowPriceModal(false)}
          onConfirm={(montant, prix, tva) => {
            onConfirmQuoteWithPrice({ ...item, montant, vatEnabled: tva, _prix: prix });
            setShowPriceModal(false);
            // Le prix est obligatoire pour confirmer un devis (cf. bouton "Confirmer" ci-dessus,
            // qui ouvre cette modale au lieu de changer le statut directement) — on enchaîne donc
            // ici sur le passage à "Confirmé", sauf si la modale a été ouverte pour modifier le
            // prix d'un devis déjà confirmé (icône crayon), où le statut ne doit pas bouger.
            if (item.statut === 'En attente' && onStatusChange) onStatusChange(item.ref, 'Confirmé');
          }}
        />
      )}

      {templateMode && (
        <TemplatePopover
          item={item}
          mode={templateMode}
          recipientEmail={emailOverride}
          onClose={() => setTemplateMode(null)}
        />
      )}

      {/* Ré-assigner à un autre client */}
      {showReassign && (
        <>
          <div className="fixed inset-0 z-[150] bg-black/40 backdrop-blur-sm" onClick={() => setShowReassign(false)} />
          <div className="fixed inset-0 z-[160] flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto bg-white rounded-2xl shadow-2xl p-5 w-[420px] max-w-[94vw]">
              <p className="text-[15px] font-bold text-[#0F172A] mb-1">Changer de client</p>
              <p className="text-[12px] text-[#8A9BB5] mb-4">Ré-assigner {item.type.toLowerCase()} {item.ref} à un autre client existant.</p>

              <label className="block text-[11px] font-bold text-[#374151] uppercase tracking-wide mb-1.5">Nouveau client</label>
              {reassignPicked ? (
                <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border-2 border-[#4CAF4F] bg-[#F0FDF4]">
                  <span className="text-[13px] font-semibold text-[#0F172A] truncate">{reassignPicked.name}</span>
                  <button onClick={() => { setReassignPicked(null); setReassignSearch(''); }}
                    className="text-[11px] font-bold text-[#8A9BB5] hover:text-[#EF4444] flex-shrink-0">Changer</button>
                </div>
              ) : (
                <ClientAutocomplete
                  value={reassignSearch}
                  onChange={setReassignSearch}
                  placeholder="Rechercher une entreprise…"
                  searchBy="company"
                  inputClass="w-full px-3 py-2.5 rounded-xl border border-[#E2E8F0] text-[13px] text-[#0F172A] focus:outline-none focus:border-[#4CAF4F]"
                  onPick={(c) => { const lbl = c.company || c.name; setReassignPicked({ id: c.id, name: lbl }); setReassignSearch(lbl); }}
                />
              )}

              {/* Justification obligatoire pour les non-admins (enregistrée en note interne) */}
              {!isAdmin && (
                <div className="mt-3">
                  <label className="block text-[11px] font-bold text-[#374151] uppercase tracking-wide mb-1.5">Motif du changement <span className="text-[#EF4444]">*</span></label>
                  <textarea value={reassignReason} onChange={(e) => setReassignReason(e.target.value)} rows={2}
                    placeholder="Pourquoi changez-vous le client ?"
                    className="w-full px-3 py-2 rounded-xl border border-[#E2E8F0] text-[13px] text-[#0F172A] focus:outline-none focus:border-[#4CAF4F] resize-none" />
                  <p className="text-[10px] text-[#ABBED1] mt-1">Enregistré comme note interne (non exporté avec la fiche client).</p>
                </div>
              )}

              <div className="flex gap-2 mt-4">
                <button onClick={() => setShowReassign(false)} className="flex-1 px-4 py-2.5 rounded-xl border border-[#E2E8F0] text-[13px] font-semibold text-[#374151] hover:bg-[#F8FAFC]">Annuler</button>
                <button
                  onClick={() => reassignPicked && reassignClient(reassignPicked.id, reassignReason)}
                  disabled={!reassignPicked || (!isAdmin && !reassignReason.trim())}
                  className="flex-1 px-4 py-2.5 rounded-xl text-[13px] font-bold text-white bg-[#8B5CF6] hover:bg-[#7C3AED] disabled:opacity-50 disabled:cursor-not-allowed">
                  Confirmer
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {pendingAssignChange !== null && (
        <>
          <div className="fixed inset-0 z-[150] bg-black/40 backdrop-blur-sm" onClick={() => setPendingAssignChange(null)} />
          <div className="fixed inset-0 z-[160] flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto bg-white rounded-2xl shadow-2xl p-5 w-[420px] max-w-[94vw]">
              <p className="text-[15px] font-bold text-[#0F172A] mb-1">Changer le responsable ?</p>
              <p className="text-[12px] text-[#8A9BB5] mb-4">
                Ce client est habituellement géré par un autre commercial. Assigner quand même cette demande à{' '}
                <span className="font-semibold text-[#374151]">{users?.find((u) => u.id === pendingAssignChange)?.name ?? 'ce commercial'}</span> ?
              </p>
              <div className="flex gap-2">
                <button onClick={() => setPendingAssignChange(null)} className="flex-1 px-4 py-2.5 rounded-xl border border-[#E2E8F0] text-[13px] font-semibold text-[#374151] hover:bg-[#F8FAFC]">Annuler</button>
                <button
                  onClick={() => { if (item.id && pendingAssignChange !== null) onAssign?.(item.id, item.type, pendingAssignChange || null); setPendingAssignChange(null); }}
                  className="flex-1 px-4 py-2.5 rounded-xl text-[13px] font-bold text-white bg-[#4CAF4F] hover:bg-[#43A047]">
                  Oui, changer
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
