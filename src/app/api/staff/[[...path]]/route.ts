import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter, outletQuery } from "@/server/api/router";
import { TaskStatus } from "@/constants/enums";
import {
  listStaff, createStaff, assignMembership, revokeMembership, setUserActive, issuePasswordLink, revokePasswordLink,
  checkIn, checkOut, correctAttendance, listShifts, createShift, requestLeave, approveLeave, rejectLeave,
  listTasks, createTask, transitionTask, cancelTask,
} from "@/server/services/staff";
import { roleMatrix, listAssignmentIssues, listAttendance, listLeave } from "@/server/services/adminQueries";
import { assignShift, unassignShift, roster, myShifts, createChecklistTemplate, updateChecklistTemplate, listChecklistTemplates, startChecklist } from "@/server/services/staffOps";
import { emailPasswordLink, inviteOptions, sendStaffInvite } from "@/server/services/staffInvite";
import { getDiscountPolicy, updateDiscountPolicy } from "@/server/services/orderDiscountPolicy";
import { resetRolePermissions, rolePermissionsView, setRolePermissions } from "@/server/auth/roleOverrides";

export const runtime = "nodejs";

const page = z.object({ take: z.coerce.number().int().positive().max(200).optional(), cursor: z.string().optional() });

export const { GET, POST, PATCH, DELETE } = createRouter([
  { method: "GET", path: "", permission: "staff.schedule", handler: ({ ctx, query }) => listStaff(prisma, ctx, page.extend({ outletId: z.string().optional() }).parse(query)) },
  {
    method: "POST", path: "", permission: ["staff.manage", "role.manage"], reauth: "staff.manage",
    handler: async ({ ctx, body }) => {
      const { emailInvite, ...rest } = z.object({ emailInvite: z.boolean().optional() }).passthrough().parse(body);
      const created = await createStaff(ctx, rest as never);
      if (!emailInvite) return created;
      // The link the creator is shown is the one that is e-mailed; a failure to send never loses it.
      return { ...created, invite: await emailPasswordLink(ctx, { userId: created.id, email: created.email, name: created.name, ...created.setup }) };
    },
  },
  { method: "GET", path: "roles", permission: ["staff.manage", "role.manage"], handler: async ({ ctx }) => roleMatrix(ctx) },
  // Roles & permissions (Owner, 2026-11-25): what each staff role may do in this organization; password re-entered to change.
  { method: "GET", path: "roles/permissions", permission: "org.manage", handler: ({ ctx }) => rolePermissionsView(prisma, ctx) },
  { method: "POST", path: "roles/:role/permissions", permission: "org.manage", reauth: "settings.manage", handler: ({ ctx, params, body }) => setRolePermissions(ctx, params.role, body as never) },
  { method: "POST", path: "roles/:role/reset", permission: "org.manage", reauth: "settings.manage", handler: ({ ctx, params }) => resetRolePermissions(ctx, params.role) },
  // Read-only: the address a setup link is built on and whether an invitation e-mail can be sent (names settings, never values).
  { method: "GET", path: "invite-options", permission: ["staff.manage", "role.manage"], handler: ({ ctx }) => inviteOptions(ctx) },
  // Read-only: assignments that grant nothing (invalid scope, inactive outlet), with the fixes this actor may make (Stage A5).
  { method: "GET", path: "assignment-issues", permission: ["staff.manage", "role.manage"], handler: ({ ctx }) => listAssignmentIssues(prisma, ctx) },
  // Staff discount limits (off until the Owner enforces them); the reply includes the caller's own limit at the outlet.
  { method: "GET", path: "discount-policy", permission: ["org.manage", "order.discount"], handler: ({ ctx, query }) => getDiscountPolicy(ctx, query) },
  { method: "PATCH", path: "discount-policy", permission: "org.manage", reauth: "settings.manage", handler: ({ ctx, body }) => updateDiscountPolicy(ctx, body as never) },
  { method: "GET", path: "attendance", access: "signed-in", /* the caller's own attendance; other people's needs staff.schedule in the service */ handler: ({ ctx, query }) => listAttendance(prisma, ctx, query) },
  { method: "GET", path: "leave", access: "signed-in", /* the caller's own leave; other people's needs staff.schedule in the service */ handler: ({ ctx, query }) => listLeave(prisma, ctx, query) },
  { method: "POST", path: "memberships", permission: ["staff.manage", "role.manage"], reauth: "staff.manage", handler: ({ ctx, body }) => assignMembership(ctx, body as never) },
  { method: "DELETE", path: "memberships/:id", permission: ["staff.manage", "role.manage"], reauth: "staff.manage", handler: ({ ctx, params }) => revokeMembership(ctx, params.id) },
  { method: "POST", path: "users/:id/active", permission: ["staff.manage", "role.manage"], reauth: "staff.manage", handler: ({ ctx, params, body }) => setUserActive(ctx, params.id, z.object({ active: z.boolean() }).parse(body).active) },
  { method: "POST", path: "users/:id/invite", permission: ["staff.manage", "role.manage"], reauth: "staff.manage", handler: ({ ctx, params }) => sendStaffInvite(ctx, params.id) },
  { method: "POST", path: "users/:id/password-link", permission: ["staff.manage", "role.manage"], reauth: "staff.manage", handler: ({ ctx, params }) => issuePasswordLink(ctx, params.id) },
  { method: "DELETE", path: "users/:id/password-link", permission: ["staff.manage", "role.manage"], reauth: "staff.manage", handler: ({ ctx, params }) => revokePasswordLink(ctx, params.id) },
  { method: "POST", path: "attendance/check-in", access: "signed-in", /* the caller's own check-in; checking in someone else needs staff.schedule in the service */ handler: ({ ctx, body }) => checkIn(ctx, body as never) },
  { method: "POST", path: "attendance/:id/check-out", access: "signed-in", /* the caller's own check-out; checking out someone else needs staff.schedule in the service */ handler: ({ ctx, params }) => checkOut(ctx, params.id) },
  { method: "PATCH", path: "attendance/:id", permission: "staff.schedule", handler: ({ ctx, params, body }) => correctAttendance(ctx, params.id, body as never) },
  { method: "GET", path: "shifts", access: "signed-in", /* the shift definitions of an outlet the caller works at (outlet access checked in the service) */ handler: ({ ctx, query }) => listShifts(prisma, ctx, outletQuery.parse(query).outletId) },
  { method: "POST", path: "shifts", permission: "staff.schedule", handler: ({ ctx, body }) => createShift(ctx, body as never) },
  // Roster: who works which shift on which day.
  { method: "GET", path: "roster", permission: "staff.schedule", handler: ({ ctx, query }) => roster(prisma, ctx, query as never) },
  { method: "GET", path: "my-shifts", access: "signed-in", /* the caller's own rostered shifts */ handler: ({ ctx, query }) => myShifts(prisma, ctx, query as never) },
  { method: "POST", path: "roster", permission: "staff.schedule", handler: ({ ctx, body }) => assignShift(ctx, body as never) },
  { method: "DELETE", path: "roster/:id", permission: "staff.schedule", handler: ({ ctx, params }) => unassignShift(ctx, params.id) },
  // Checklist templates: opening / closing / training duty lists that become the day's tasks.
  { method: "GET", path: "checklists", permission: "task.view", handler: ({ ctx, query }) => listChecklistTemplates(prisma, ctx, query as never) },
  { method: "POST", path: "checklists", permission: "task.manage", handler: ({ ctx, body }) => createChecklistTemplate(ctx, body as never) },
  { method: "PATCH", path: "checklists/:id", permission: "task.manage", handler: ({ ctx, params, body }) => updateChecklistTemplate(ctx, params.id, body as never) },
  { method: "POST", path: "checklists/:id/start", permission: "task.manage", handler: ({ ctx, params, body }) => startChecklist(ctx, params.id, body as never) },
  { method: "POST", path: "leave", access: "signed-in", /* the caller's own leave request */ handler: ({ ctx, body }) => requestLeave(ctx, body as never) },
  { method: "POST", path: "leave/:id/approve", permission: "staff.schedule", handler: ({ ctx, params }) => approveLeave(ctx, params.id) },
  { method: "POST", path: "leave/:id/reject", permission: "staff.schedule", handler: ({ ctx, params }) => rejectLeave(ctx, params.id) },
  { method: "GET", path: "tasks", permission: "task.view", handler: ({ ctx, query }) => listTasks(prisma, ctx, page.extend({ outletId: z.string(), status: TaskStatus.zod.optional(), assignedToId: z.string().optional() }).parse(query)) },
  { method: "POST", path: "tasks", permission: "task.manage", handler: ({ ctx, body }) => createTask(ctx, body as never) },
  { method: "POST", path: "tasks/:id/transition", permission: "task.view", handler: ({ ctx, params, body }) => transitionTask(ctx, params.id, z.object({ to: z.enum(["OPEN", "IN_PROGRESS", "DONE", "VERIFIED"]) }).parse(body).to) },
  { method: "POST", path: "tasks/:id/cancel", permission: "task.manage", handler: ({ ctx, params }) => cancelTask(ctx, params.id) },
]);
