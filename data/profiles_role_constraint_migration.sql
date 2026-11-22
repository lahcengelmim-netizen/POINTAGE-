-- =====================================================================
-- MIGRATION SQL MINIMALE ET CIBLÉE — CONTRAINTE DE RÔLE SUR PROFILES
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
--
-- OBJECTIF UNIQUE :
--   * Mettre à jour exclusivement la contrainte CHECK `profiles_role_check`
--     sur la table `public.profiles` pour accepter les 4 rôles officiels :
--     'admin', 'caporal', 'caporal_contractuel', 'lecteur'.
--
-- RÈGLES STRICTES RESPECTÉES :
--   * Zéro ajout de colonne, zéro création d'index.
--   * Zéro modification de fonctions, zéro modification RLS (pas de drop/create policy).
--   * Zéro modification de données existantes.
--   * Préservation intégrale des clés primaires, étrangères et autres contraintes.
-- =====================================================================

BEGIN;

-- 1. Suppression sécurisée de l'ancienne contrainte check si elle existe
ALTER TABLE public.profiles 
  DROP CONSTRAINT IF EXISTS profiles_role_check;

-- 2. Ajout de la nouvelle contrainte check acceptant exactement les 4 rôles
ALTER TABLE public.profiles 
  ADD CONSTRAINT profiles_role_check 
  CHECK (LOWER(BTRIM(role)) IN ('admin', 'caporal', 'caporal_contractuel', 'lecteur'));

COMMIT;
