# Aperçu Séra dans Expo Go (bac à sable)

Cette page explique comment ouvrir l'application livreur **Séra** sur votre
téléphone. Deux postures existent, choisies par la variable `EXPO_PUBLIC_PROFILE` :

- **Le canal publié (Chemin 1)** déclare le profil `production` (PROFIL-PUBLIÉ,
  décision du fondateur du 2026-09-30 : « aucune page en ligne ne montre de
  bandeau de test ») : aucun bandeau n'y est affiché.
- **Un lancement local (Chemin 2)** laisse la variable vide : c'est le profil
  `preview`, un **bac à sable** sur votre propre téléphone — rien n'y est réel,
  aucun paiement, aucune commande, aucune donnée de production — et le bandeau
  **« Aperçu — bac à sable »** reste affiché en permanence pour le rappeler.

## Chemin 1 — automatique, à chaque fusion sur `main`

1. Ajoutez le secret `EXPO_TOKEN` dans GitHub, dans l'environnement « publication »
   (réservé à `main`) : *Settings → Environments → publication → Add environment secret*
   (un jeton d'accès créé sur expo.dev, compte du projet). Jamais comme secret du dépôt :
   une branche autre que `main` ne doit pas pouvoir le lire.
   Tant que le secret est absent, la publication est simplement sautée avec une note visible —
   rien ne casse.
2. À chaque fusion sur `main`, l'action **expo-preview** publie une mise à jour sur le
   canal `preview` du projet Expo (créé automatiquement au premier passage).
3. Sur expo.dev, ouvrez le projet → *Updates* → branche `preview` → scannez le QR avec
   **Expo Go** sur le téléphone.

## Chemin 2 — local, sans GitHub

1. Sur un ordinateur avec `pnpm` : lancez `apps/rider-app/run-preview.sh`
   (ou `run-preview.bat` sous Windows).
2. Un QR s'affiche dans le terminal. Scannez-le avec **Expo Go** — le téléphone et
   l'ordinateur doivent être sur le même réseau Wi-Fi.

## Version du SDK

Cette application est sur **Expo SDK 58** (mise à niveau du 2026-12-13 : l'Expo Go
de l'iPhone du fondateur est en 58 et n'ouvre que le SDK 58). **L'Expo Go du Play Store est la voie normale** :
installez-le, scannez le QR, l'aperçu s'ouvre directement.

## Aperçu sur iPhone (Expo Go iOS)

Connectez-vous dans **Expo Go** avec le compte Expo du projet : l'application
apparaît sous « Projects ». Ouvrez le projet → branche `preview` → la dernière
mise à jour. (Sur expo.dev, la page de chaque mise à jour porte aussi un QR à
scanner.) **Android reste la vérité produit** : l'appareil de référence, les
budgets de performance et la cible de déploiement ne changent pas — l'aperçu
iOS existe uniquement pour la revue sur le téléphone du fondateur.

## Note locale (cache Metro)

Après avoir changé de profil (variable `EXPO_PUBLIC_PROFILE`), relancez avec
`npx expo start --clear` : le cache de Metro ne se rafraîchit pas tout seul
quand une variable inline change.

## Ce que « bac à sable » veut dire ici

Les écrans montrent le vrai design et les vrais parcours, avec des données d'essai.
Les actions « en attente du réseau » restent en attente : il n'y a pas de serveur —
c'est voulu et affiché honnêtement.
