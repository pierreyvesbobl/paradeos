import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import { projectSecrets } from "@/db/schema/project-secrets";
import { projects } from "@/db/schema/projects";
import {
  createProjectSecret,
  revealProjectSecret,
  updateProjectSecret,
} from "@/lib/actions/project-secrets";
import { getProjectSecretsList } from "@/lib/db/queries/project-secrets";
import { createTestDb, seedUser, type TestUser } from "./db";
import { actAs, useTestDb } from "./setup";

let db: Database;
let close: () => Promise<void>;
let actor: TestUser;
let projectId: string;

const PEM =
  "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49\n-----END PRIVATE KEY-----\n";
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");

beforeAll(async () => {
  process.env.SECRETS_ENC_KEY ??= randomBytes(32).toString("base64");
  ({ db, close } = await createTestDb());
  useTestDb(db);
  actor = await seedUser(db, { role: "admin", fullName: "Pierre-Yves Sage" });
  actAs(actor);
  const [p] = await db
    .insert(projects)
    .values({ name: "Apple Push", kind: "client", status: "active" })
    .returning({ id: projects.id });
  if (!p) throw new Error("seed project");
  projectId = p.id;
});

afterAll(async () => {
  useTestDb(null);
  await close();
});

async function create(input: Omit<Parameters<typeof createProjectSecret>[0], "projectId">) {
  const res = await createProjectSecret({ projectId, ...input });
  if (!res.ok) throw new Error(res.message);
  if (!res.data.id) throw new Error("id manquant");
  return res.data.id;
}

async function reveal(id: string) {
  const res = await revealProjectSecret({ id });
  if (!res.ok) throw new Error(res.message);
  return res.data;
}

describe("secrets de projet : fichiers de clé", () => {
  it("chiffre un fichier .p8 et le rend lisible et téléchargeable", async () => {
    const id = await create({
      label: "APNs",
      file: { name: "AuthKey_ABC123.p8", contentBase64: b64(PEM) },
    });

    const [row] = await db.select().from(projectSecrets).where(eq(projectSecrets.id, id));
    expect(row?.fileName).toBe("AuthKey_ABC123.p8");
    expect(row?.fileSize).toBe(Buffer.byteLength(PEM));
    expect(row?.valueEnc).not.toContain("BEGIN");

    const data = await reveal(id);
    expect(data.value).toBe(PEM);
    expect(data.file).toEqual({ name: "AuthKey_ABC123.p8", contentBase64: b64(PEM) });

    const listed = (await getProjectSecretsList(projectId)).find((s) => s.id === id);
    expect(listed?.fileName).toBe("AuthKey_ABC123.p8");
  });

  it("garde un binaire (.p12) intact sans prétendre l'afficher", async () => {
    const bytes = Buffer.from([0x30, 0x82, 0x00, 0xff, 0xfe, 0x01]);
    const id = await create({
      label: "Certificat",
      file: { name: "cert.p12", contentBase64: b64(bytes) },
    });
    const data = await reveal(id);
    expect(data.value).toBeNull();
    expect(Buffer.from(data.file?.contentBase64 ?? "", "base64").equals(bytes)).toBe(true);
  });

  it("laisse une valeur saisie telle quelle", async () => {
    const id = await create({ label: "OpenAI", value: "sk-test" });
    const data = await reveal(id);
    expect(data.value).toBe("sk-test");
    expect(data.file).toBeNull();
  });

  it("refuse ni valeur ni fichier, ou les deux", async () => {
    expect((await createProjectSecret({ projectId, label: "Vide" })).ok).toBe(false);
    const both = await createProjectSecret({
      projectId,
      label: "Les deux",
      value: "x",
      file: { name: "a.key", contentBase64: b64("x") },
    });
    expect(both.ok).toBe(false);
  });

  it("passe d'une valeur à un fichier et inversement", async () => {
    const id = await create({ label: "Bascule", value: "ancienne" });

    await updateProjectSecret({
      id,
      label: "Bascule",
      file: { name: "server.key", contentBase64: b64(PEM) },
    });
    let data = await reveal(id);
    expect(data.file?.name).toBe("server.key");
    expect(data.value).toBe(PEM);

    // Edition sans toucher au contenu : le fichier reste.
    await updateProjectSecret({ id, label: "Bascule renommée" });
    data = await reveal(id);
    expect(data.file?.name).toBe("server.key");

    await updateProjectSecret({ id, label: "Bascule", value: "nouvelle" });
    data = await reveal(id);
    expect(data.value).toBe("nouvelle");
    expect(data.file).toBeNull();
  });
});
