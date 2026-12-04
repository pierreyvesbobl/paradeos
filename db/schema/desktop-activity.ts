import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "./projects";
import { tasks } from "./tasks";
import { timeEntries } from "./time-entries";
import { users } from "./users";

/**
 * Suivi automatique du temps par l'app Mac « Parade Temps » (`desktop/`).
 *
 * L'app relève l'app au premier plan, le titre de sa fenêtre et l'URL de
 * l'onglet actif, fusionne les relevés en segments et les pousse ici. Comme
 * `claude_code_activity`, c'est un **signal** : rien ne compte comme réalisé
 * tant que l'humain n'a pas validé (bloc imputé ou « Valider la journée »),
 * ce qui crée un `time_entries` en `source = 'desktop'`.
 *
 * Données personnelles : chacun ne lit que ses propres segments, admins
 * compris ; le détail (titre, URL) est effacé après validation (`purgedAt`).
 */

/** `active` : quelqu'un travaille au clavier. `away` : inactivité, veille ou
 * verrouillage au-delà du seuil, gardé pour que l'humain tranche au retour. */
export const desktopActivityKind = pgEnum("desktop_activity_kind", ["active", "away"]);

/** Verdict de l'humain sur un segment `away` (fenêtre « tu étais en pause ? »). */
export const desktopAwayVerdict = pgEnum("desktop_away_verdict", ["break", "worked"]);

/**
 * - `suggested` : un projet est proposé (règle ou signaux), à valider
 * - `unmatched` : rien de sûr, le segment va dans l'onglet Tri
 * - `manual`    : l'humain a choisi le projet ; le classement ne le touche plus
 * - `ignored`   : hors travail (l'humain l'a écarté), jamais imputé
 */
export const desktopMatchStatus = pgEnum("desktop_match_status", [
  "suggested",
  "unmatched",
  "manual",
  "ignored",
]);

/** Portée d'une règle de classement, à la TraceTime. */
export const activityRuleScope = pgEnum("activity_rule_scope", [
  "app",
  "title_contains",
  "title_starts",
  "url_host",
  "url_prefix",
]);

/** Niveau de capture par app : complet, anonyme (nom d'app seul), exclu. */
export const desktopPrivacyLevel = pgEnum("desktop_privacy_level", [
  "full",
  "anonymous",
  "excluded",
]);

export const desktopDevices = pgTable(
  "desktop_devices",
  {
    /** Généré par l'app au premier lancement, stable ensuite. */
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name"),
    appVersion: text("app_version"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().default(sql`now()`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (table) => ({
    userIdx: index("desktop_devices_user_idx").on(table.userId),
  }),
);

export const activityRules = pgTable(
  "activity_rules",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    /** Null = règle d'équipe (posée par un admin), sinon règle personnelle. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    scope: activityRuleScope("scope").notNull(),
    /** Bundle id pour `app`, mots (tous requis) pour `title_contains`, hôte
     * pour `url_host`, hôte + début de chemin pour `url_prefix`. */
    pattern: text("pattern").notNull(),
    /** Restreint une règle de titre à une app (bundle id), facultatif. */
    appBundleId: text("app_bundle_id"),
    /** Null avec `ignore = true` : la règle écarte au lieu d'affecter. */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    ignore: boolean("ignore").notNull().default(false),
    priority: integer("priority").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (table) => ({
    userIdx: index("activity_rules_user_idx").on(table.userId),
  }),
);

export const desktopActivity = pgTable(
  "desktop_activity",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").references(() => desktopDevices.id, { onDelete: "set null" }),
    /** `<deviceId>:<n°>` : l'app réécrit le segment ouvert en étendant
     * `endedAt`, l'upsert est idempotent. */
    sourceRef: text("source_ref").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
    kind: desktopActivityKind("kind").notNull().default("active"),
    awayVerdict: desktopAwayVerdict("away_verdict"),
    appBundleId: text("app_bundle_id"),
    appName: text("app_name"),
    windowTitle: text("window_title"),
    urlHost: text("url_host"),
    urlPath: text("url_path"),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    matchStatus: desktopMatchStatus("match_status").notNull().default("unmatched"),
    matchScore: numeric("match_score", { precision: 4, scale: 2 }),
    /** Indices qui ont mené à la proposition, pour l'afficher (« dépôt relié », …). */
    matchReasons: jsonb("match_reasons").$type<string[]>(),
    ruleId: uuid("rule_id").references(() => activityRules.id, { onDelete: "set null" }),
    timeEntryId: uuid("time_entry_id").references(() => timeEntries.id, { onDelete: "set null" }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (table) => ({
    sourceRefUnique: uniqueIndex("desktop_activity_source_ref_unique").on(
      table.userId,
      table.sourceRef,
    ),
    userStartIdx: index("desktop_activity_user_start_idx").on(table.userId, table.startedAt),
    timeEntryIdx: index("desktop_activity_time_entry_idx").on(table.timeEntryId),
  }),
);

export const activityAppPrivacy = pgTable(
  "activity_app_privacy",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    appBundleId: text("app_bundle_id").notNull(),
    appName: text("app_name"),
    level: desktopPrivacyLevel("level").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (table) => ({
    userAppUnique: uniqueIndex("activity_app_privacy_user_app_unique").on(
      table.userId,
      table.appBundleId,
    ),
  }),
);

export type DesktopDevice = typeof desktopDevices.$inferSelect;
export type DesktopActivity = typeof desktopActivity.$inferSelect;
export type NewDesktopActivity = typeof desktopActivity.$inferInsert;
export type ActivityRule = typeof activityRules.$inferSelect;
export type ActivityAppPrivacy = typeof activityAppPrivacy.$inferSelect;
