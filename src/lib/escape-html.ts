// Toute donnée saisie par un client (site public) ou un utilisateur doit passer par ici avant d'être
// insérée dans du HTML fabriqué à la main (fenêtres d'impression, emails).
export const escapeHtml = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** Échappe toutes les chaînes d'un objet (imbriqué compris) — pour les gabarits d'impression. */
export function escapeDeep<T>(value: T): T {
  if (typeof value === 'string') return escapeHtml(value) as T;
  if (Array.isArray(value)) return value.map(escapeDeep) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, escapeDeep(v)])) as T;
  }
  return value;
}
