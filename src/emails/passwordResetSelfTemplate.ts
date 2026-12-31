import { wrapEmail } from './shared';
import { escapeHtml } from '@/lib/escape-html';

// Email envoyé à l'utilisateur qui a demandé « mot de passe oublié » : un lien à usage unique,
// sur lequel il choisit lui-même son nouveau mot de passe.
export function renderPasswordResetSelfEmail(params: { name: string; link: string }): { subject: string; html: string } {
  const { name, link } = params;

  const body = `
    <p style="margin:0 0 4px;font-size:20px;font-weight:800;color:#0F172A">Choisissez un nouveau mot de passe</p>
    <p style="margin:0 0 20px;font-size:13px;color:#8A9BB5">Bonjour ${escapeHtml(name)}, une demande « mot de passe oublié » a été faite pour votre compte.</p>

    <a href="${link}" style="display:inline-block;background:#4CAF4F;color:#fff;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:13px;font-weight:700">Choisir mon mot de passe →</a>

    <p style="margin:20px 0 0;font-size:12px;color:#374151">Ce lien est valable 30 minutes et ne fonctionne qu'une fois.</p>
    <p style="margin:8px 0 0;font-size:12px;color:#8A9BB5">Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre mot de passe reste inchangé.</p>
  `;

  return { subject: 'PSI — réinitialisation de votre mot de passe', html: wrapEmail(body) };
}
