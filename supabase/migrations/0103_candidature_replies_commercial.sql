-- =============================================================================
-- Agent candidatures : démarchage commercial archivé sans réponse.
--
-- Troisième sollicitation reconnue par le LLM : quelqu'un veut nous vendre un
-- produit ou un service (SEO, leads, SaaS, publicité…). Pas de réponse : le
-- fil reçoit le libellé Paradeos/Démarchage et quitte la boîte de réception,
-- statut `archived`.
--
-- Idempotent : rejouable sans effet de bord (cf. scripts/apply-supabase-sql.ts).
-- =============================================================================

alter type public.candidature_reply_status add value if not exists 'archived';

alter table public.candidature_replies
  drop constraint if exists candidature_replies_kind_check;

alter table public.candidature_replies
  add constraint candidature_replies_kind_check
  check (kind in ('candidature', 'prestation', 'commercial'));

comment on column public.candidature_replies.kind is
  'Ce que le LLM a reconnu : candidature (emploi, stage, alternance), prestation (freelance, renfort, sous-traitance) ou commercial (démarchage, archivé sans réponse). Null tant qu''il n''a pas tranché.';
