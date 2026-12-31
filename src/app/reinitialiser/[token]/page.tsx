import type { Metadata } from 'next';
import { ResetForm } from './ResetForm';

// Page PUBLIQUE ouverte depuis le mail « mot de passe oublié ». Le jeton n'est vérifié qu'à l'envoi.
export const metadata: Metadata = { title: 'Nouveau mot de passe — PSI', robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <ResetForm token={token} />;
}
