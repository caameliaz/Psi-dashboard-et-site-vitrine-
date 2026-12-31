'use client';

import { useState } from 'react';
import { usePathname } from 'next/navigation';
import { Modal } from '@/components/ui/Modal';

// Bouton « Signaler un problème » : prévient la propriétaire et le compte « admin2 » (cf. /api/signaler).
export function SignalerButton({ className }: { className: string }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  const close = () => { setOpen(false); setSent(false); setError(''); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setSending(true);
    try {
      const res = await fetch('/api/signaler', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, page: pathname }),
      });
      if (res.ok) { setSent(true); setMessage(''); return; }
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? 'Envoi impossible.');
    } catch {
      setError('Envoi impossible. Vérifiez votre connexion.');
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Signaler un problème" title="Signaler un problème" className={className}>
        <svg width={19} height={19} fill="none" viewBox="0 0 24 24">
          <path d="M4 22V4M4 4h13l-2.5 4.5L17 13H4" stroke="#374151" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <Modal title="Signaler un problème" onClose={close}>
          {sent ? (
            <p className="text-[13px] text-[#166534]">Signalement envoyé, merci.</p>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <textarea
                value={message} onChange={(e) => setMessage(e.target.value)} rows={4} minLength={3} maxLength={500} required autoFocus
                placeholder="Qu'est-ce qui ne marche pas ?"
                className="w-full px-4 py-3 rounded-xl border border-[#E4EBF5] text-[14px] focus:outline-none focus:border-[#4CAF4F]"
              />
              {error && <p className="text-[13px] text-[#EF4444]">{error}</p>}
              <button type="submit" disabled={sending} className="w-full py-3 rounded-xl text-[14px] font-bold text-white bg-[#4CAF4F] disabled:opacity-60">
                {sending ? 'Envoi…' : 'Envoyer'}
              </button>
            </form>
          )}
        </Modal>
      )}
    </>
  );
}
