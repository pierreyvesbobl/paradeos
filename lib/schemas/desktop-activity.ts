import { z } from "zod";

/**
 * Contrat entre l'app Mac « Parade Temps » (desktop/) et
 * POST /api/desktop/activity. Toute évolution se fait dans le même commit
 * que la struct Swift correspondante (desktop/ParadeTemps/Sources/Api.swift).
 */

export const MAX_SEGMENTS_PER_BATCH = 500;

const trimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max * 2)
    .transform((s) => (s.length > max ? s.slice(0, max) : s))
    .nullish()
    .transform((s) => (s ? s : null));

export const desktopSegmentSchema = z
  .object({
    /** Numéro de segment propre à l'appareil ; `sourceRef = <deviceId>:<ref>`. */
    ref: z.string().trim().min(1).max(64),
    startedAt: z.iso.datetime({ offset: true }),
    endedAt: z.iso.datetime({ offset: true }),
    kind: z.enum(["active", "away"]).default("active"),
    awayVerdict: z.enum(["break", "worked"]).nullish(),
    /** Projet choisi par l'humain dans la fenêtre de retour de pause. */
    projectId: z.uuid().nullish(),
    appBundleId: trimmed(200),
    appName: trimmed(200),
    windowTitle: trimmed(500),
    urlHost: trimmed(255),
    urlPath: trimmed(500),
  })
  .refine((s) => new Date(s.endedAt) > new Date(s.startedAt), {
    message: "endedAt doit suivre startedAt.",
  });

export const desktopDeviceSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().max(120).nullish(),
  appVersion: z.string().trim().max(40).nullish(),
});

/**
 * Un segment invalide (par exemple d'une durée inférieure à la seconde,
 * que l'app arrondit à début = fin) est écarté, sans faire refuser le lot :
 * sinon la file de l'app reste bloquée sur lui indéfiniment.
 */
const segmentsSchema = z
  .array(z.unknown())
  .max(MAX_SEGMENTS_PER_BATCH)
  .transform((items) =>
    items.flatMap((item) => {
      const r = desktopSegmentSchema.safeParse(item);
      return r.success ? [r.data] : [];
    }),
  );

export const desktopIngestSchema = z.object({
  device: desktopDeviceSchema,
  segments: segmentsSchema,
});

export type DesktopIngestPayload = z.infer<typeof desktopIngestSchema>;
export type DesktopSegmentInput = z.infer<typeof desktopSegmentSchema>;
