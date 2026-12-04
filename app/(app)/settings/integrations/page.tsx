import { eq } from "drizzle-orm";
import { PageHeader } from "@/components/page-header";
import { dougsSessions } from "@/db/schema/dougs";
import { getAppUrl } from "@/lib/app-url";
import { getCurrentUserRole } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/server";
import { getLinkedinSettingsSummary } from "@/lib/db/queries/linkedin";
import { db } from "@/lib/db/server";
import { getSyncTokensForUser } from "@/lib/dougs/sync-tokens";
import { getSetting, getSettingStatus, SETTING_KEYS } from "@/lib/settings";
import { ApiTokensSection } from "./api-tokens-section";
import { BrandLogosSection } from "./brand-logos-section";
import { CalendarTimeSection } from "./calendar-time-section";
import { CandidaturesSection } from "./candidatures-section";
import { ClaudeModSection } from "./claude-mod-section";
import { CoworkingAutoSendSection } from "./coworking-autosend-section";
import { DesktopAppSection } from "./desktop-app-section";
import { DevAutoConfirmSection } from "./dev-auto-confirm-section";
import { DougsSection } from "./dougs-section";
import { DriveTranscriptsSection } from "./drive-transcripts-section";
import { EmailTranscriptsSection } from "./email-transcripts-section";
import { GithubTokenForm } from "./github-token-form";
import { GmailAutoArchiveSection } from "./gmail-auto-archive-section";
import { GmailSection } from "./gmail-section";
import { GoogleCalendarSection } from "./google-calendar-section";
import { GoogleDriveSection } from "./google-drive-section";
import { IntegrationsTabs } from "./integrations-tabs";
import { InvoiceFilingSection } from "./invoice-filing-section";
import { LinkedinSection } from "./linkedin-section";
import { LlmConfigForm } from "./llm-config-form";
import { OauthCallbackToast } from "./oauth-callback-toast";
import { OpenAiKeyForm } from "./openai-key-form";
import { SalesInvoiceDriveSection } from "./sales-invoice-drive-section";
import { TaskCompletionSection } from "./task-completion-section";

export default async function IntegrationsSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ google?: string; tab?: string }>;
}) {
  const user = await requireUser();
  const role = await getCurrentUserRole(user);
  const isAdmin = role === "admin";

  const [llmKey, llmModel, openAiKey, githubToken, params, conn] = await Promise.all([
    isAdmin ? getSettingStatus(SETTING_KEYS.OPENROUTER_API_KEY) : Promise.resolve(null),
    isAdmin ? getSetting(SETTING_KEYS.LLM_MODEL) : Promise.resolve(null),
    isAdmin ? getSettingStatus(SETTING_KEYS.OPENAI_API_KEY) : Promise.resolve(null),
    isAdmin ? getSettingStatus(SETTING_KEYS.GITHUB_TOKEN) : Promise.resolve(null),
    searchParams,
    db(),
  ]);

  const [[dougsSession], syncTokensRaw, appUrl, linkedin] = await Promise.all([
    conn
      .select({
        companyId: dougsSessions.companyId,
        lastUsedAt: dougsSessions.lastUsedAt,
        expiresAt: dougsSessions.expiresAt,
      })
      .from(dougsSessions)
      .where(eq(dougsSessions.userId, user.id))
      .limit(1),
    getSyncTokensForUser(user.id),
    getAppUrl(),
    getLinkedinSettingsSummary(user.id),
  ]);

  const comptaTab = (
    <>
      <DougsSection
        connected={Boolean(dougsSession)}
        companyId={dougsSession?.companyId ?? null}
        lastUsedAt={dougsSession?.lastUsedAt?.toISOString() ?? null}
        expiresAt={dougsSession?.expiresAt?.toISOString() ?? null}
        appUrl={appUrl}
        syncTokens={syncTokensRaw
          .filter((t) => !t.revokedAt)
          .map((t) => ({
            id: t.id,
            label: t.label,
            createdAt: t.createdAt.toISOString(),
            lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
          }))}
      />
      {isAdmin ? <BrandLogosSection /> : null}
      {isAdmin ? <CoworkingAutoSendSection /> : null}
      {isAdmin ? <SalesInvoiceDriveSection /> : null}
      <LinkedinSection
        appUrl={appUrl}
        syncTokens={linkedin.syncTokens}
        lastConversationsSyncAt={linkedin.lastConversationsSyncAt}
        lastConnectionsSyncAt={linkedin.lastConnectionsSyncAt}
        lastError={linkedin.lastError}
        conversationCount={linkedin.conversationCount}
        pendingMatchCount={linkedin.pendingMatchCount}
      />
    </>
  );

  const googleTab = (
    <>
      <GoogleDriveSection userId={user.id} />
      <GoogleCalendarSection userId={user.id} />
      {isAdmin ? <CalendarTimeSection /> : null}
      <GmailSection userId={user.id} />
      <GmailAutoArchiveSection userId={user.id} />
      <InvoiceFilingSection userId={user.id} />
      {isAdmin ? <CandidaturesSection userId={user.id} /> : null}
      {isAdmin ? <TaskCompletionSection /> : null}
      {isAdmin ? <DevAutoConfirmSection /> : null}
      {isAdmin ? <DriveTranscriptsSection /> : null}
      {isAdmin ? <EmailTranscriptsSection userId={user.id} /> : null}
    </>
  );

  const apiTab = (
    <>
      <ApiTokensSection userId={user.id} />
      {isAdmin && llmKey ? (
        <section className="rounded-lg border bg-card p-6">
          <header className="mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 className="font-medium text-sm">LLM (OpenRouter)</h2>
              <p className="mt-1 text-muted-foreground text-xs">
                OpenRouter expose 200+ modèles (Claude, GPT, Gemini, Llama…) via une API unique.
                Utilisé pour les résumés de meetings et l'extraction de tâches / contacts /
                opportunités. Accès admin uniquement.
              </p>
            </div>
            <Status status={llmKey} />
          </header>
          <LlmConfigForm currentKeyPreview={llmKey.preview} currentModel={llmModel} />
        </section>
      ) : null}
      {isAdmin && openAiKey ? (
        <section className="rounded-lg border bg-card p-6">
          <header className="mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 className="font-medium text-sm">Transcription audio (OpenAI Whisper)</h2>
              <p className="mt-1 text-muted-foreground text-xs">
                Clé OpenAI directe pour transcrire les fichiers audio importés sur les réunions
                (Whisper). OpenRouter ne propose pas la transcription, d'où une clé séparée. Accès
                admin uniquement.
              </p>
            </div>
            <Status status={openAiKey} />
          </header>
          <OpenAiKeyForm currentKeyPreview={openAiKey.preview} />
        </section>
      ) : null}
      {isAdmin && githubToken ? (
        <section className="rounded-lg border bg-card p-6">
          <header className="mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 className="font-medium text-sm">GitHub</h2>
              <p className="mt-1 text-muted-foreground text-xs">
                Jeton qui lit les issues des dépôts rattachés aux projets, pour les afficher sur la
                fiche projet. Accès admin uniquement.
              </p>
            </div>
            <Status status={githubToken} />
          </header>
          <GithubTokenForm currentKeyPreview={githubToken.preview} />
        </section>
      ) : null}
    </>
  );

  const claudeTab = (
    <div className="space-y-6">
      <DesktopAppSection userId={user.id} />
      <ClaudeModSection userId={user.id} />
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Réglages"
        title="Intégrations"
        description="Connexions personnelles (Google Drive…) et clés API partagées des pipelines automatisés."
      />

      {params.google ? <OauthCallbackToast status={params.google} /> : null}

      <IntegrationsTabs compta={comptaTab} google={googleTab} api={apiTab} claude={claudeTab} />
    </div>
  );
}

function Status({ status }: { status: NonNullable<Awaited<ReturnType<typeof getSettingStatus>>> }) {
  if (!status.set) {
    return (
      <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-amber-700 text-xs dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300">
        Non configurée
      </span>
    );
  }
  return (
    <span className="rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-emerald-700 text-xs dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
      {status.source === "env" ? "Variable d'env" : "Configurée"}
    </span>
  );
}
