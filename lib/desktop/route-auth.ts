import "server-only";

import { NextResponse } from "next/server";
import { getUserRole } from "@/lib/auth/admin";
import { requireScope, resolveMcpAuth } from "@/lib/oauth/resource-server";

/**
 * Authentification des routes `/api/desktop/*` appelées par l'app Mac :
 * même jeton que le serveur MCP (OAuth `paradeos_oat_` ou jeton personnel
 * `paradeos_pat_`), même règle pour l'écriture (scope `mcp:write`, jamais
 * un compte viewer).
 */
export async function authenticateDesktop(
  req: Request,
  opts: { write: boolean },
): Promise<{ ok: true; userId: string } | { ok: false; response: NextResponse }> {
  const resolved = await resolveMcpAuth(req.headers.get("authorization"));
  if (!resolved.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: resolved.failure.description },
        { status: resolved.failure.status },
      ),
    };
  }
  if (opts.write) {
    const denied = requireScope(resolved.auth, "mcp:write");
    if (denied) {
      return {
        ok: false,
        response: NextResponse.json({ ok: false, error: denied.description }, { status: 403 }),
      };
    }
    if ((await getUserRole(resolved.auth.userId)) === "viewer") {
      return {
        ok: false,
        response: NextResponse.json(
          { ok: false, error: "Compte en lecture seule." },
          { status: 403 },
        ),
      };
    }
  }
  return { ok: true, userId: resolved.auth.userId };
}
