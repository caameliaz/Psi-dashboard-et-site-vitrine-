import { prisma } from './prisma';

// Anti brute-force partagé (mot de passe + code de connexion), par email : 5 échecs → blocage 15 min.
// Compté en base (valable sur toutes les instances Vercel). Chaque essai est enregistré AVANT la
// vérification, pour que des requêtes lancées en parallèle ne passent pas toutes sous la limite.
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000;

const keyOf = (scope: string, email: string) => `${scope}:${email.trim().toLowerCase()}`;

/**
 * Réserve un essai. `null` = bloqué. Sinon : ne rien faire si l'essai échoue (il reste compté),
 * ou appeler `release()` s'il est bon mais que la connexion n'est pas terminée.
 */
export async function takeAttempt(scope: string, email: string) {
  const key = keyOf(scope, email);
  const since = new Date(Date.now() - WINDOW_MS);
  await prisma.loginAttempt.deleteMany({ where: { key, createdAt: { lt: since } } });
  const attempt = await prisma.loginAttempt.create({ data: { key } });
  const release = async () => { await prisma.loginAttempt.deleteMany({ where: { id: attempt.id } }); };
  if ((await prisma.loginAttempt.count({ where: { key, createdAt: { gte: since } } })) > MAX_ATTEMPTS) {
    await release(); // un essai refusé ne prolonge pas le blocage
    return null;
  }
  return { release };
}

/** Connexion réussie : le compteur repart de zéro. */
export async function recordSuccess(scope: string, email: string) {
  await prisma.loginAttempt.deleteMany({ where: { key: keyOf(scope, email) } });
}
