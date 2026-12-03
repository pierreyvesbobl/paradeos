import { z } from "zod";

/** Taille max d'un fichier de clé importé. Une clé RSA 4096 en PEM fait ~3 Ko. */
export const SECRET_FILE_MAX_BYTES = 64 * 1024;

/** Extensions proposées par le sélecteur de fichier (pas un filtre côté serveur). */
export const SECRET_FILE_ACCEPT =
  ".key,.pem,.p8,.p12,.pfx,.crt,.cer,.der,.pub,.asc,.gpg,.jks,.keystore,.ppk,.json,.txt";

const labelField = z.string().trim().min(1).max(120);
const valueField = z.string().min(1).max(10_000);
const optionalEncField = z
  .string()
  .max(10_000)
  .optional()
  .transform((v) => (v && v.length > 0 ? v : undefined));
const urlField = z
  .string()
  .trim()
  .max(2048)
  .optional()
  .transform((v) => (v && v.length > 0 ? v : undefined));

const fileField = z.object({
  name: z.string().trim().min(1).max(255),
  contentBase64: z
    .string()
    .min(1, "Fichier vide.")
    .max(Math.ceil(SECRET_FILE_MAX_BYTES / 3) * 4, "Fichier trop lourd (64 Ko max).")
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, "Contenu de fichier invalide."),
});

export const createProjectSecretSchema = z
  .object({
    projectId: z.string().uuid(),
    label: labelField,
    url: urlField,
    username: optionalEncField,
    value: valueField.optional(),
    file: fileField.optional(),
    notes: optionalEncField,
  })
  .refine((v) => (v.value ? !v.file : Boolean(v.file)), {
    message: "Renseigne une valeur ou importe un fichier.",
    path: ["value"],
  });

/**
 * Pour l'update on accepte `value` vide (= "ne pas changer"). Idem
 * `username`/`notes` : `undefined` = inchangé, chaîne vide = effacer.
 * `file` remplace le contenu par un fichier ; une `value` non vide sur un
 * secret fichier le repasse en valeur saisie.
 */
export const updateProjectSecretSchema = z
  .object({
    id: z.string().uuid(),
    label: labelField,
    url: urlField,
    username: z.string().max(10_000).optional(),
    value: z.string().max(10_000).optional(),
    file: fileField.optional(),
    notes: z.string().max(10_000).optional(),
  })
  .refine((v) => !(v.value && v.file), {
    message: "Une valeur ou un fichier, pas les deux.",
    path: ["value"],
  });

export const deleteProjectSecretSchema = z.object({
  id: z.string().uuid(),
});

export const revealProjectSecretSchema = z.object({
  id: z.string().uuid(),
});

export type CreateProjectSecretInput = z.infer<typeof createProjectSecretSchema>;
export type UpdateProjectSecretInput = z.infer<typeof updateProjectSecretSchema>;
