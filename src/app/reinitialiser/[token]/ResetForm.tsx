'use client';

import { useState } from 'react';

const input = 'w-full px-4 py-3 rounded-xl border border-[#E4EBF5] text-[14px] focus:outline-none focus:border-[#4CAF4F] focus:ring-[3px] focus:ring-[#4CAF4F]/15';

export function ResetForm({ token }: { token: string }) {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== again) { setError('Les deux mots de passe ne sont pas identiques.'); return; }
    setError(''); setSending(true);
    try {
      const res = await fetch('/api/password-reset/confirm', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      if (res.ok) { setDone(true); return; }
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? 'La modification a échoué.');
    } catch {
      setError('La modification a échoué. Vérifiez votre connexion.');
    } finally {
      setSending(false);
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center p-6 bg-[#F7FAFC]">
      <div className="bg-white rounded-2xl border border-[#E4EBF5] shadow-sm w-full max-w-sm px-7 py-9 space-y-5">
        <h1 className="text-[20px] font-bold text-[#101828]">Nouveau mot de passe</h1>
        {done ? (
          <>
            <p className="text-[13px] text-[#374151]">Votre mot de passe est enregistré.</p>
            <a href="/admin/login" className="block w-full text-center py-3 rounded-xl text-[14px] font-bold text-white bg-[#4CAF4F]">Se connecter</a>
          </>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <input type="password" autoComplete="new-password" required minLength={6} maxLength={72} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Nouveau mot de passe (6 caractères min.)" className={input} />
            <input type="password" autoComplete="new-password" required minLength={6} maxLength={72} value={again} onChange={(e) => setAgain(e.target.value)} placeholder="Confirmer le mot de passe" className={input} />
            {error && <p className="text-[13px] text-[#EF4444] bg-[#FEF2F2] rounded-xl px-4 py-3 border border-[#FECACA]">{error}</p>}
            <button type="submit" disabled={sending} className="w-full py-3 rounded-xl text-[15px] font-bold text-white bg-[#4CAF4F] disabled:opacity-60">
              {sending ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
