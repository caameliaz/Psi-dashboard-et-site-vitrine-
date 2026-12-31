import crypto from 'crypto';

// Jeton du lien « mot de passe oublié » : 64 caractères hexadécimaux, valable 30 min, une seule fois.
// La base ne garde que son empreinte : la lire ne permet pas de fabriquer le lien.
export const RESET_TOKEN_TTL_MS = 30 * 60_000;
export const newResetToken = () => crypto.randomBytes(32).toString('hex');
export const hashResetToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
