/**
 * Setup and onboarding API routes
 */
import { createRouter } from "@/server/api/createRouter";
import { prisma } from "@/server/db/client";
import { isSetupComplete, completeSetup } from "@/server/services/setup";
import { importMenu, validateMenuImport, parseMenuCSV } from "@/server/services/menuImport";
import { createStaff, roleMatrix } from "@/server/services/staff";
import { z } from "zod";

export const { GET, POST } = createRouter([
  // GET /api/setup/status — check if setup is complete
  {
    method: "GET",
    path: "status",
    handler: async ({ ctx }) => {
      const complete = await isSetupComplete(prisma, ctx.organizationId);
      return { setupCompleted: complete };
    },
  },

  // POST /api/setup/complete — mark setup as complete (requires OWNER)
  {
    method: "POST",
    path: "complete",
    handler: async ({ ctx }) => {
      await completeSetup(ctx, prisma);
      return { setupCompleted: true };
    },
  },

  // POST /api/setup/menu/validate — validate menu CSV import
  {
    method: "POST",
    path: "menu/validate",
    handler: async ({ ctx, body }) => {
      const payload = z.object({ csv: z.string() }).parse(body);
      const items = parseMenuCSV(payload.csv);
      const result = validateMenuImport(items);
      return result;
    },
  },

  // POST /api/setup/menu/import — import menu items
  {
    method: "POST",
    path: "menu/import",
    handler: async ({ ctx, body }) => {
      const payload = z.object({ csv: z.string(), outletId: z.string() }).parse(body);

      // Parse and validate
      const items = parseMenuCSV(payload.csv);
      const validation = validateMenuImport(items);

      if (validation.invalid.length > 0) {
        return { error: `${validation.invalid.length} invalid rows`, invalid: validation.invalid };
      }

      if (validation.duplicates.length > 0) {
        return { error: "Duplicate menu items found", duplicates: validation.duplicates };
      }

      // Import
      const result = await importMenu(ctx, payload.outletId, validation.valid);
      return result;
    },
  },

  // GET /api/setup/roles — get available roles for staff assignment during setup
  {
    method: "GET",
    path: "roles",
    handler: async ({ ctx }) => {
      return roleMatrix(ctx);
    },
  },

  // POST /api/setup/staff — create staff members during onboarding
  {
    method: "POST",
    path: "staff",
    handler: async ({ ctx, body }) => {
      const payload = z.object({
        staff: z.array(
          z.object({
            email: z.string().email(),
            name: z.string().min(1),
            role: z.string(),
            phone: z.string().optional(),
            outletId: z.string().optional(),
          })
        ),
      }).parse(body);

      const results = [];
      for (const staffMember of payload.staff) {
        try {
          const created = await createStaff(ctx, staffMember);
          results.push({
            success: true,
            email: staffMember.email,
            userId: created.id,
            setupLink: created.setup?.token ? `${process.env.NEXTAUTH_URL || 'http://localhost:3000'}/set-password#token=${created.setup.token}` : null,
          });
        } catch (err) {
          results.push({
            success: false,
            email: staffMember.email,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return { staffCreated: results.filter(r => r.success).length, total: payload.staff.length, results };
    },
  },
]);
