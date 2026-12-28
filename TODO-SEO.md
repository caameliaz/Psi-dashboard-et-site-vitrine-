# TODO — Référencement (SEO)

État vérifié sur www.psi.dz le 28/12/2026.

**Déjà en place :** les 39 pages du sitemap répondent, `robots.txt` correct, titres et descriptions des pages principales en
français / anglais / arabe, adresses canoniques et `hreflang`, `psi.dz` → `www.psi.dz`, `/cart` et `/checkout` en `noindex`.

## Dans le code

- [ ] **1. Pages produit** : à l'arrivée, la page testée n'affiche que « Chargement… » et n'a pas de titre principal (`h1`).
      Faire afficher le produit dès le serveur, avec un `h1`.
- [ ] **2. Titres en double** : les produits d'une même catégorie ont le même titre (ex. trois « Rouleaux thermiques pour TPE »).
      Ajouter le format (57/40, 80/80) au titre et à la description, dans les 3 langues.
- [ ] **3. Image de partage** (`og:image`) : absente, donc pas d'aperçu sur WhatsApp / Facebook.
- [ ] **4. Données structurées** : entreprise (nom, adresse, téléphone, horaires, logo) et produits.
- [ ] Petit détail : « Papier thermique medical » → « médical » (nom saisi dans l'administration).

Commencer par 1 et 2 ensemble (mêmes pages).

## À faire à la main (cases non cochées dans `TODO-BUREAU.md`, section 4)

- [ ] Search Console : sitemap en « Réussite », nombre de pages indexées, requêtes qui amènent des visiteurs.
- [ ] Fiche Google Business : photos (local, rouleaux, logo), produits, vérifier téléphone et horaires.
- [ ] Associer Search Console à Google Analytics.
