// Calculs communs (serveur + navigateur) : arrondis, totaux, timbre, dates, fusion modèle/réglages.
import { DEFAULT_SETTINGS, DEFAULT_TEMPLATES } from './defaults';
import { stampDuty, type StampDutyConfig } from './stamp-duty';
import type { DocLine, DocTotals, DocumentKind, DocumentSettingsData, DocumentTemplateConfig } from './types';

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** 298560 → « 298 560,00 » (espaces fines insécables remplacées par des espaces simples pour l'impression / Excel). */
export function fmtMoney(n: number): string {
  return round2(n).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/[\u202f\u00a0]/g, ' ');
}
export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ');
}
/** ISO ou Date → « 08/11/2026 ». */
export function fmtDate(d: string | Date | null | undefined): string {
  if (!d) return '';
  const date = typeof d === 'string' ? new Date(d) : d;
  if (isNaN(date.getTime())) return String(d);
  return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
}

export const isCash = (paymentMethod: string | null | undefined) => /esp[eè]ces?/i.test(paymentMethod ?? '');

/** Totaux d'une facture / proforma : HT, TVA, TTC, timbre (si espèces), net à payer. */
export function computeTotals(lines: Pick<DocLine, 'quantity' | 'unitPrice'>[], vatRate: number, paymentMethod: string, stamp: StampDutyConfig): DocTotals {
  const ht = round2(lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0), 0));
  const vat = round2((ht * vatRate) / 100);
  const ttc = round2(ht + vat);
  const st = isCash(paymentMethod) ? stampDuty(ttc, stamp) : 0;
  return { ht, vat, ttc, stamp: st, net: round2(ttc + st) };
}

export const lineAmount = (l: Pick<DocLine, 'quantity' | 'unitPrice'>) => round2((Number(l.quantity) || 0) * (Number(l.unitPrice) || 0));

// ── Fusion « enregistré + défauts » (les nouveaux champs ajoutés plus tard au modèle d'origine ne cassent rien) ──
// Ancien numéro de PSI (remplacé en déc. 2026) : un réglage encore enregistré avec lui prend le nouveau.
const OLD_PSI_PHONE = /^(\+?213|0)770169060$/;
// Le même ancien numéro écrit n'importe comment dans un texte (« 0770169060 », « 0770 16 90 60 », « +213 770 169 060 »…).
const OLD_PSI_PHONE_IN_TEXT = /(?<!\d)(?:\+?213[\s.-]?(?:\(0\)[\s.-]?)?|0)7[\s.-]?7[\s.-]?0[\s.-]?1[\s.-]?6[\s.-]?9[\s.-]?0[\s.-]?6[\s.-]?0(?!\d)/g;

/**
 * Remplace l'ancien numéro de PSI par le nouveau (celui des réglages si on le donne) dans tout un objet : réglages,
 * modèle, document déjà émis. Un document garde une copie figée du cadre « Entreprise » (lue aussi par l'en-tête),
 * du pied de page et des champs ajoutés : sans ça, les documents émis avant le changement affichaient l'ancien numéro.
 */
export function replaceOldPsiPhone<T>(value: T, phone: string = DEFAULT_SETTINGS.psi.phone): T {
  if (value == null) return value;
  const json = JSON.stringify(value);
  const fixed = json.replace(OLD_PSI_PHONE_IN_TEXT, JSON.stringify(phone).slice(1, -1));
  return fixed === json ? value : (JSON.parse(fixed) as T);
}

export function mergeSettings(saved: unknown): DocumentSettingsData {
  const s = replaceOldPsiPhone((saved ?? {}) as Partial<DocumentSettingsData>);
  const psi = { ...DEFAULT_SETTINGS.psi, ...(s.psi ?? {}) };
  if (OLD_PSI_PHONE.test(String(psi.phone ?? '').replace(/[\s.-]/g, ''))) psi.phone = DEFAULT_SETTINGS.psi.phone;
  return {
    ...DEFAULT_SETTINGS,
    ...s,
    psi,
    stampDuty: { ...DEFAULT_SETTINGS.stampDuty, ...(s.stampDuty ?? {}), tiers: s.stampDuty?.tiers?.length ? s.stampDuty.tiers : DEFAULT_SETTINGS.stampDuty.tiers },
    numberFormats: { ...DEFAULT_SETTINGS.numberFormats, ...(s.numberFormats ?? {}) },
  };
}

// Cadre enregistré + champs standard apparus depuis (ex. « AI » côté entreprise), insérés à leur place d'origine.
function mergeParty(d: DocumentTemplateConfig['partyA'], s?: Partial<DocumentTemplateConfig['partyA']>): DocumentTemplateConfig['partyA'] {
  const merged = { ...d, ...(s ?? {}) };
  if (!s?.fields) return merged;
  const fields = [...s.fields];
  d.fields.forEach((df, i) => {
    if (fields.some((f) => f.id === df.id)) return;
    const prev = i > 0 ? fields.findIndex((f) => f.id === d.fields[i - 1].id) : -1;
    fields.splice(prev >= 0 ? prev + 1 : fields.length, 0, df);
  });
  return { ...merged, fields };
}

/** Pied de page enregistré avec un numéro écrit en dur (« Tel: +213… ») → « Tel: {tel} », rempli depuis les réglages. */
function migrateFooter(footer: DocumentTemplateConfig['footer']): DocumentTemplateConfig['footer'] {
  const lines = (footer.lines ?? []).map((l) => String(l).replace(/(T[ée]l(?:[ée]phone)?\.?\s*:?\s*)\+?\d[\d\s.]{7,}\d/i, '$1{tel}'));
  return { ...footer, lines };
}

/** Lignes du pied de page à imprimer, {tel} remplacé par le téléphone de PSI. */
export function footerLines(lines: string[], phone: string | undefined): string[] {
  return lines.map((l) => l.replace(/\{tel\}/gi, phone ?? ''));
}

export function mergeTemplate(type: DocumentKind, saved: unknown): DocumentTemplateConfig {
  const d = DEFAULT_TEMPLATES[type];
  const s = replaceOldPsiPhone((saved ?? {}) as Partial<DocumentTemplateConfig>);
  return {
    ...d,
    ...s,
    partyA: mergeParty(d.partyA, s.partyA),
    partyB: mergeParty(d.partyB, s.partyB),
    orderLine: { ...d.orderLine, ...(s.orderLine ?? {}) },
    totals: { ...d.totals, ...(s.totals ?? {}) },
    amountInWords: { ...d.amountInWords, ...(s.amountInWords ?? {}) },
    deliveryInfo: { ...d.deliveryInfo, ...(s.deliveryInfo ?? {}) },
    signatures: { ...d.signatures, ...(s.signatures ?? {}) },
    notes: { ...d.notes, ...(s.notes ?? {}) },
    footer: migrateFooter({ ...d.footer, ...(s.footer ?? {}) }),
    headerFields: s.headerFields ?? d.headerFields,
    columns: s.columns ?? d.columns,
    customFields: s.customFields ?? d.customFields,
  };
}
