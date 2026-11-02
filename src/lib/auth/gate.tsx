/**
 * SERVER-ONLY page gate for back-office surfaces. Resolves the session (or
 * redirects to /login with a return path) and renders a "not allowed" page when
 * the user lacks the surface's permission at the selected outlet. The
 * permission comes from the nav entry owning the path (single source), unless
 * given explicitly. The APIs the screen calls still authorize every request.
 *
 * A surface whose nav entry belongs to a deferred feature (lib/edition.ts) is a
 * plain 404 in an edition that does not serve it, before the session is read.
 */
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { PATH_HEADER } from "@/constants/auth";
import { requireShell } from "@/lib/auth/shell";
import { checkSetupRequired } from "@/lib/auth/setupCheck";
import { navAllowed, navFor } from "@/lib/nav";
import { ForbiddenPage } from "@/components/ui/States";
import { isFeatureEnabled } from "@/server/config/edition";
import type { Feature } from "@/lib/edition";
import type { Permission } from "@/server/auth/rbac";

/** Pages outside the (app) shell (phone apps, guest storefront): 404 when the edition does not serve `feature`. */
export function requireFeature(feature: Feature): void {
  if (!isFeatureEnabled(feature)) notFound();
}

export async function gated(path: string, render: () => React.ReactNode, need?: { permission?: Permission; anyOf?: Permission[] }) {
  const owner = navFor(path);
  if (owner?.feature) requireFeature(owner.feature);
  const { shell, ctx } = await requireShell(path);
  // Owner onboarding (lib/auth/setupCheck.ts), as a page-level redirect: the actual URL path from the middleware
  // when present (so ?next= returns to the same screen), otherwise this page's own path.
  await checkSetupRequired(ctx, (await headers()).get(PATH_HEADER) ?? path);
  const rule = need ?? owner ?? {};
  if (!navAllowed(rule, new Set(shell.permissions))) {
    return <ForbiddenPage title="Not available" reason="Your role doesn't include access to this screen at the selected outlet." />;
  }
  if (!shell.outletId) return null; // the shell explains that no outlet is accessible
  return render();
}
