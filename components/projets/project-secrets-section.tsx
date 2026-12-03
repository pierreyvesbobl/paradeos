"use client";

import {
  ArrowSquareOut,
  Check,
  Copy,
  DownloadSimple,
  Eye,
  EyeSlash,
  FileLock,
  Key,
  Note,
  PencilSimple,
  Plus,
  TextT,
  Trash,
  UploadSimple,
  User,
} from "@phosphor-icons/react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field-error";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  createProjectSecret,
  deleteProjectSecret,
  revealProjectSecret,
  updateProjectSecret,
} from "@/lib/actions/project-secrets";
import type { ProjectSecretListItem } from "@/lib/db/queries/project-secrets";
import { SECRET_FILE_ACCEPT, SECRET_FILE_MAX_BYTES } from "@/lib/schemas/project-secrets";
import { cn } from "@/lib/utils";

const REVEAL_AUTO_HIDE_MS = 30_000;

type Revealed = {
  value: string | null;
  file: { name: string; contentBase64: string } | null;
  username: string | null;
  notes: string | null;
};

function formatBytes(n: number): string {
  if (n < 1024) return `${n} o`;
  return `${(n / 1024).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Ko`;
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function downloadBase64(name: string, contentBase64: string) {
  const binary = atob(contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Props = {
  projectId: string;
  secrets: ProjectSecretListItem[];
};

export function ProjectSecretsSection({ projectId, secrets }: Props) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ProjectSecretListItem | null>(null);
  const [confirm, setConfirm] = useState<ProjectSecretListItem | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  function openCreate() {
    setEditing(null);
    setDialogOpen(true);
  }

  function openEdit(s: ProjectSecretListItem) {
    setEditing(s);
    setDialogOpen(true);
  }

  function onConfirmDelete() {
    if (!confirm) return;
    startTransition(async () => {
      const result = await deleteProjectSecret({ id: confirm.id });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success("Secret supprimé.");
      setConfirm(null);
      router.refresh();
    });
  }

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="font-medium text-sm">Secrets ({secrets.length})</h2>
        <Button size="sm" onClick={openCreate}>
          <Plus className="-ms-1 me-1" size={14} aria-hidden="true" />
          Ajouter un secret
        </Button>
      </div>

      {secrets.length === 0 ? (
        <EmptyState
          icon={Key}
          title="Aucun secret enregistré."
          description="Stocke ici les mdp, clés API, tokens et fichiers de clé (.key, .pem, .p8, .txt…) liés au projet. Tout est chiffré côté serveur."
        />
      ) : (
        <ul className="divide-y rounded-md border bg-card">
          {secrets.map((s) => (
            <SecretRow
              key={s.id}
              secret={s}
              onEdit={() => openEdit(s)}
              onDelete={() => setConfirm(s)}
            />
          ))}
        </ul>
      )}

      <SecretDialog
        key={editing?.id ?? "new"}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        projectId={projectId}
        initial={editing}
      />

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(v) => !v && setConfirm(null)}
        title={`Supprimer "${confirm?.label}" ?`}
        description="Le secret sera définitivement effacé."
        confirmLabel="Supprimer"
        variant="destructive"
        pending={pending}
        onConfirm={onConfirmDelete}
      />
    </section>
  );
}

function SecretRow({
  secret,
  onEdit,
  onDelete,
}: {
  secret: ProjectSecretListItem;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [pending, startTransition] = useTransition();
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, []);

  function scheduleHide() {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setRevealed(null), REVEAL_AUTO_HIDE_MS);
  }

  function onToggleReveal() {
    if (revealed) {
      setRevealed(null);
      if (hideTimer.current) clearTimeout(hideTimer.current);
      return;
    }
    startTransition(async () => {
      const result = await revealProjectSecret({ id: secret.id });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      setRevealed(result.data);
      scheduleHide();
    });
  }

  function onCopy() {
    startTransition(async () => {
      const result = await revealProjectSecret({ id: secret.id });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      if (result.data.value === null) {
        toast.error("Fichier binaire : télécharge-le plutôt.");
        return;
      }
      try {
        await navigator.clipboard.writeText(result.data.value);
        toast.success(secret.fileName ? "Contenu du fichier copié." : "Valeur copiée.");
      } catch {
        toast.error("Impossible d'accéder au presse-papier.");
      }
    });
  }

  function onDownload() {
    startTransition(async () => {
      const result = await revealProjectSecret({ id: secret.id });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      if (!result.data.file) {
        toast.error("Ce secret ne contient pas de fichier.");
        return;
      }
      downloadBase64(result.data.file.name, result.data.file.contentBase64);
    });
  }

  const RowIcon = secret.fileName ? FileLock : Key;

  return (
    <li className="flex flex-col gap-2 px-3 py-2.5 hover:bg-muted/40">
      <div className="flex items-center gap-3">
        <RowIcon className="shrink-0 text-muted-foreground" size={14} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium text-sm">{secret.label}</span>
            {secret.hasUsername ? (
              <User className="text-muted-foreground" size={12} aria-label="Username défini" />
            ) : null}
            {secret.hasNotes ? (
              <Note className="text-muted-foreground" size={12} aria-label="Notes définies" />
            ) : null}
          </div>
          {secret.fileName ? (
            <div className="truncate font-mono text-muted-foreground text-xs">
              {secret.fileName}
              {secret.fileSize != null ? ` · ${formatBytes(secret.fileSize)}` : ""}
            </div>
          ) : null}
          {secret.url ? (
            <a
              href={secret.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-muted-foreground text-xs hover:underline"
            >
              <span className="truncate">{secret.url}</span>
              <ArrowSquareOut className="shrink-0" size={10} aria-hidden="true" />
            </a>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={onToggleReveal}
            disabled={pending}
            aria-label={revealed ? "Masquer" : "Révéler"}
          >
            {revealed ? <EyeSlash size={14} /> : <Eye size={14} />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={onCopy}
            disabled={pending}
            aria-label={secret.fileName ? "Copier le contenu" : "Copier la valeur"}
          >
            <Copy size={14} />
          </Button>
          {secret.fileName ? (
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              onClick={onDownload}
              disabled={pending}
              aria-label="Télécharger le fichier"
            >
              <DownloadSimple size={14} />
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={onEdit}
            aria-label="Modifier"
          >
            <PencilSimple size={14} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-destructive hover:text-destructive"
            onClick={onDelete}
            aria-label="Supprimer"
          >
            <Trash size={14} />
          </Button>
        </div>
      </div>

      {revealed ? (
        <RevealedPanel
          data={revealed}
          hasUsername={secret.hasUsername}
          hasNotes={secret.hasNotes}
        />
      ) : null}
    </li>
  );
}

function RevealedPanel({
  data,
  hasUsername,
  hasNotes,
}: {
  data: Revealed;
  hasUsername: boolean;
  hasNotes: boolean;
}) {
  return (
    <div className="space-y-2 rounded-md border border-dashed bg-muted/30 p-2.5 text-xs">
      {hasUsername && data.username !== null ? (
        <RevealedField label="Username" value={data.username} mono />
      ) : null}
      {data.value !== null ? (
        <RevealedField
          label={data.file ? "Fichier" : "Valeur"}
          value={data.value}
          mono
          preserveWhitespace={data.file !== null}
        />
      ) : (
        <p className="text-muted-foreground">
          Fichier binaire, non affichable : utilise le bouton de téléchargement.
        </p>
      )}
      {hasNotes && data.notes !== null ? (
        <RevealedField label="Notes" value={data.notes} preserveWhitespace />
      ) : null}
      <p className="text-[10px] text-muted-foreground">Auto-masquage dans 30 s.</p>
    </div>
  );
}

function RevealedField({
  label,
  value,
  mono,
  preserveWhitespace,
}: {
  label: string;
  value: string;
  mono?: boolean;
  preserveWhitespace?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  async function onCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Impossible d'accéder au presse-papier.");
    }
  }
  return (
    <div className="flex items-start gap-2">
      <span className="w-16 shrink-0 text-[10px] text-muted-foreground uppercase tracking-wide">
        {label}
      </span>
      <span
        className={cn(
          "max-h-64 min-w-0 flex-1 overflow-y-auto break-all",
          mono && "font-mono",
          preserveWhitespace && "whitespace-pre-wrap",
        )}
      >
        {value}
      </span>
      <Button
        variant="ghost"
        size="icon"
        className="size-5 shrink-0"
        onClick={onCopy}
        aria-label={`Copier ${label}`}
      >
        {copied ? <Check size={12} /> : <Copy size={12} />}
      </Button>
    </div>
  );
}

type DialogProps = {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projectId: string;
  initial: ProjectSecretListItem | null;
};

function SecretDialog({ open, onOpenChange, projectId, initial }: DialogProps) {
  const router = useRouter();
  const isEdit = initial !== null;
  const [label, setLabel] = useState(initial?.label ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [username, setUsername] = useState("");
  const [value, setValue] = useState("");
  const [mode, setMode] = useState<"value" | "file">(initial?.fileName ? "file" : "value");
  const [file, setFile] = useState<{ name: string; size: number; contentBase64: string } | null>(
    null,
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const [notes, setNotes] = useState("");
  const [showValue, setShowValue] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[] | undefined>>({});
  const [pending, startTransition] = useTransition();
  // En édition, username et notes sont préremplis avec leur valeur actuelle :
  // un champ vide qui veut dire « conserver » se lisait comme un effacement.
  // Tant qu'ils ne sont pas chargés, on ne les envoie pas (= inchangés).
  const needsExtras = isEdit && (initial.hasUsername || initial.hasNotes);
  const [extrasLoaded, setExtrasLoaded] = useState(!needsExtras);

  useEffect(() => {
    if (!open || !needsExtras || extrasLoaded || !initial) return;
    let cancelled = false;
    revealProjectSecret({ id: initial.id }).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      setUsername(result.data.username ?? "");
      setNotes(result.data.notes ?? "");
      setExtrasLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [open, needsExtras, extrasLoaded, initial]);

  function reset() {
    setLabel(initial?.label ?? "");
    setUrl(initial?.url ?? "");
    setUsername("");
    setValue("");
    setMode(initial?.fileName ? "file" : "value");
    setFile(null);
    if (fileInput.current) fileInput.current.value = "";
    setNotes("");
    setShowValue(false);
    setErrors({});
    setExtrasLoaded(!needsExtras);
  }

  async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    if (!picked) return;
    if (picked.size === 0) {
      toast.error("Fichier vide.");
      e.target.value = "";
      return;
    }
    if (picked.size > SECRET_FILE_MAX_BYTES) {
      toast.error(`Fichier trop lourd (${formatBytes(SECRET_FILE_MAX_BYTES)} max).`);
      e.target.value = "";
      return;
    }
    const contentBase64 = await fileToBase64(picked);
    setFile({ name: picked.name, size: picked.size, contentBase64 });
    if (!label.trim()) setLabel(picked.name);
  }

  const filePayload =
    mode === "file" && file ? { name: file.name, contentBase64: file.contentBase64 } : undefined;
  const textValue = mode === "value" ? value : "";
  const hasContent = mode === "file" ? file !== null : value.length > 0;

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErrors({});
    startTransition(async () => {
      const result = isEdit
        ? await updateProjectSecret({
            id: initial.id,
            label,
            url: url || undefined,
            // Préremplis : on envoie tel quel ("" = effacer). Non chargés : undefined = inchangé.
            username: extrasLoaded ? username : undefined,
            value: textValue.length > 0 ? textValue : undefined,
            file: filePayload,
            notes: extrasLoaded ? notes : undefined,
          })
        : await createProjectSecret({
            projectId,
            label,
            url: url || undefined,
            username: username || undefined,
            value: textValue || undefined,
            file: filePayload,
            notes: notes || undefined,
          });

      if (!result.ok) {
        if (result.fieldErrors) setErrors(result.fieldErrors);
        toast.error(result.message);
        return;
      }
      toast.success(isEdit ? "Secret mis à jour." : "Secret ajouté.");
      onOpenChange(false);
      reset();
      router.refresh();
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) reset();
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Modifier le secret" : "Nouveau secret"}</DialogTitle>
        </DialogHeader>

        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="secret-label">Label *</Label>
            <Input
              id="secret-label"
              required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="OpenAI API key, Wifi bureau client…"
              disabled={pending}
              autoFocus
            />
            <FieldError messages={errors.label} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="secret-url">URL (optionnel)</Label>
            <Input
              id="secret-url"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://platform.openai.com"
              disabled={pending}
            />
            <FieldError messages={errors.url} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="secret-username">Username (optionnel)</Label>
            <Input
              id="secret-username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={extrasLoaded ? "pierre@paradeos.fr" : "Chargement…"}
              disabled={pending || !extrasLoaded}
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor={mode === "file" ? "secret-file" : "secret-value"}>
                {mode === "file" ? "Fichier" : "Valeur"} {isEdit ? "" : "*"}
              </Label>
              <div className="inline-flex rounded-md border p-0.5 text-xs">
                {(
                  [
                    { key: "value", label: "Valeur", icon: TextT },
                    { key: "file", label: "Fichier", icon: FileLock },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => setMode(m.key)}
                    disabled={pending}
                    aria-pressed={mode === m.key}
                    className={cn(
                      "inline-flex items-center gap-1 rounded px-2 py-0.5 text-muted-foreground",
                      mode === m.key && "bg-muted font-medium text-foreground",
                    )}
                  >
                    <m.icon size={12} aria-hidden="true" />
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {mode === "value" ? (
              <div className="relative">
                <Input
                  id="secret-value"
                  type={showValue ? "text" : "password"}
                  required={!isEdit}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  placeholder={
                    isEdit
                      ? initial?.fileName
                        ? "Remplacera le fichier actuel"
                        : "Laisser vide pour conserver"
                      : "sk-…"
                  }
                  disabled={pending}
                  className="pe-9 font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowValue((v) => !v)}
                  className="absolute inset-e-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  aria-label={showValue ? "Masquer" : "Afficher"}
                  tabIndex={-1}
                >
                  {showValue ? <EyeSlash size={14} /> : <Eye size={14} />}
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-md border border-dashed px-3 py-2">
                <FileLock className="shrink-0 text-muted-foreground" size={14} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs">
                  {file ? (
                    `${file.name} · ${formatBytes(file.size)}`
                  ) : initial?.fileName ? (
                    <span className="text-muted-foreground">
                      {initial.fileName} (actuel, choisir pour remplacer)
                    </span>
                  ) : (
                    <span className="text-muted-foreground">
                      .key, .pem, .p8, .p12, .txt… (64 Ko max)
                    </span>
                  )}
                </span>
                <input
                  ref={fileInput}
                  id="secret-file"
                  type="file"
                  accept={SECRET_FILE_ACCEPT}
                  onChange={onPickFile}
                  className="sr-only"
                  disabled={pending}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => fileInput.current?.click()}
                  disabled={pending}
                >
                  <UploadSimple className="-ms-1 me-1" size={14} aria-hidden="true" />
                  {file || initial?.fileName ? "Remplacer" : "Choisir"}
                </Button>
              </div>
            )}
            <FieldError messages={errors.value ?? errors.file} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="secret-notes">Notes (optionnel)</Label>
            <Textarea
              id="secret-notes"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={extrasLoaded ? "Codes MFA backup, contexte…" : "Chargement…"}
              disabled={pending || !extrasLoaded}
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              Annuler
            </Button>
            <Button type="submit" disabled={pending || !label.trim() || (!isEdit && !hasContent)}>
              {pending ? "Enregistrement…" : isEdit ? "Enregistrer" : "Ajouter"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
