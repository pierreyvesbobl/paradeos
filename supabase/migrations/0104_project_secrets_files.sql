-- =============================================================================
-- Secrets de projet : fichiers de clé (.key, .pem, .p8, .p12…).
--
-- Un secret peut désormais porter un fichier au lieu d'une valeur saisie.
-- Le contenu reste dans `value_enc`, chiffré comme le reste (AES-256-GCM),
-- encodé en base64 avant chiffrement pour accepter les formats binaires
-- (DER, PKCS#12). `file_name` non nul = secret de type fichier ; nom et
-- taille restent en clair pour l'affichage, comme `label`.
--
-- Idempotent : rejouable sans effet de bord (cf. scripts/apply-supabase-sql.ts).
-- =============================================================================

alter table public.project_secrets
  add column if not exists file_name text,
  add column if not exists file_size integer;

comment on column public.project_secrets.file_name is
  'Nom du fichier importé (ex. AuthKey_ABC123.p8). Non nul = value_enc contient le fichier en base64, chiffré.';
comment on column public.project_secrets.file_size is
  'Taille du fichier en octets, pour l''affichage.';
