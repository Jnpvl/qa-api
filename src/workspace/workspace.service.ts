import { ConflictException, ForbiddenException, Injectable } from "@nestjs/common"
import { Prisma } from "@prisma/client"
import { PrismaService } from "../prisma.service"
import { ActivityService } from "../activity/activity.service"
import type { AuthenticatedUser } from "../auth/auth.types"

type WorkspacePayload = Record<string, unknown> & { version: 3; projects: Array<Record<string, unknown>>; members?: unknown[] }
const scopedArrays = ["sprints", "suites", "cases", "runs", "plans", "defects", "requirements"]

function isWorkspace(value: unknown): value is WorkspacePayload {
  if (!value || typeof value !== "object") return false
  const data = value as Record<string, unknown>
  return data.version === 3 && Array.isArray(data.projects) && Array.isArray(data.cases) && Array.isArray(data.suites) && Array.isArray(data.runs) && Array.isArray(data.defects)
}

@Injectable()
export class WorkspaceService {
  constructor(private readonly prisma: PrismaService, private readonly activity: ActivityService) {}

  async read(user: AuthenticatedUser) {
    const saved = await this.prisma.workspaceState.findUnique({ where: { organizationId: user.organizationId } })
    if (!saved) return { state: null, revision: 0, updatedAt: null }
    return { state: await this.projectView(user, saved.payload), revision: saved.revision, updatedAt: saved.updatedAt }
  }

  async importFirstState(user: AuthenticatedUser, state: unknown) {
    if (!isWorkspace(state)) throw new ConflictException("El espacio recibido no tiene un formato compatible.")
    try {
      const payload = JSON.parse(JSON.stringify(state)) as WorkspacePayload
      payload.members = []
      const saved = await this.prisma.$transaction(async (tx) => {
        const row = await tx.workspaceState.create({ data: { organizationId: user.organizationId, revision: 1, payload: payload as Prisma.InputJsonValue } })
        await this.assignNewProjects(tx, user, [], payload.projects)
        await this.activity.recordWorkspaceDiff(tx, user.organizationId, user.id, null, payload)
        return row
      })
      return { revision: saved.revision, updatedAt: saved.updatedAt }
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("El espacio ya fue importado desde otro navegador.")
      }
      throw error
    }
  }

  async save(user: AuthenticatedUser, state: unknown, expectedRevision: number) {
    if (!isWorkspace(state)) throw new ConflictException("El espacio recibido no tiene un formato compatible.")
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) throw new ConflictException("Falta la revisión actual del espacio.")
    if (expectedRevision === 0) return this.importFirstState(user, state)

    const submitted = JSON.parse(JSON.stringify(state)) as WorkspacePayload
    submitted.members = []
    const payload = JSON.parse(JSON.stringify(submitted)) as WorkspacePayload

    const result = await this.prisma.$transaction(async (tx) => {
      const previous = await tx.workspaceState.findUnique({ where: { organizationId: user.organizationId } })
      if (!previous || previous.revision !== expectedRevision) throw new ConflictException("El espacio cambió en otro navegador. Recarga antes de guardar.")

      const before = previous.payload as WorkspacePayload
      const oldProjectIds = new Set(before.projects.map((item) => String(item.id ?? "")))
      const newProjects = submitted.projects.filter((item) => !oldProjectIds.has(String(item.id ?? "")))
      let persisted: WorkspacePayload

      if (user.role === "owner") {
        persisted = payload
      } else {
        const memberships = await tx.projectMembership.findMany({ where: { organizationId: user.organizationId, userId: user.id }, select: { projectId: true } })
        const visibleIds = new Set(memberships.map((item) => item.projectId))
        for (const project of submitted.projects) {
          const id = String(project.id ?? "")
          if (oldProjectIds.has(id) && !visibleIds.has(id)) throw new ForbiddenException("No tienes acceso a uno de los proyectos enviados.")
        }
        const newIds = new Set(newProjects.map((item) => String(item.id ?? "")))
        persisted = mergeProjectScope(before, submitted, new Set([...visibleIds, ...newIds]))
      }

      const previousIds = new Set(before.projects.map((item) => String(item.id ?? "")))
      for (const project of persisted.projects) {
        if (!previousIds.has(String(project.id ?? ""))) {
          project.createdById = user.id
          project.createdByName = user.name
        }
      }

      const saved = await tx.workspaceState.updateMany({
        where: { organizationId: user.organizationId, revision: expectedRevision },
        data: { payload: persisted as Prisma.InputJsonValue, revision: { increment: 1 } },
      })
      if (saved.count !== 1) throw new ConflictException("El espacio cambió en otro navegador. Recarga antes de guardar.")

      await this.assignNewProjects(tx, user, before.projects, persisted.projects)
      const removedProjectIds = before.projects.map((item) => String(item.id ?? "")).filter((id) => !persisted.projects.some((project) => String(project.id ?? "") === id))
      if (removedProjectIds.length) await tx.projectMembership.deleteMany({ where: { organizationId: user.organizationId, projectId: { in: removedProjectIds } } })

      await this.activity.recordWorkspaceDiff(tx, user.organizationId, user.id, before, persisted)
      return tx.workspaceState.findUniqueOrThrow({ where: { organizationId: user.organizationId } })
    })

    return { state: await this.projectView(user, result.payload), revision: result.revision, updatedAt: result.updatedAt }
  }

  private async assignNewProjects(tx: Prisma.TransactionClient, user: AuthenticatedUser, before: Array<Record<string, unknown>>, after: Array<Record<string, unknown>>) {
    const oldIds = new Set(before.map((item) => String(item.id ?? "")))
    const created = after.map((item) => String(item.id ?? "")).filter((id) => id && !oldIds.has(id))
    if (!created.length) return
    await tx.projectMembership.createMany({
      data: created.map((projectId) => ({ organizationId: user.organizationId, projectId, userId: user.id, assignedById: user.id })),
      skipDuplicates: true,
    })
  }

  private async projectView(user: AuthenticatedUser, raw: unknown) {
    const state = JSON.parse(JSON.stringify(raw)) as WorkspacePayload
    if (user.role !== "owner") {
      const accessible = await this.prisma.projectMembership.findMany({ where: { organizationId: user.organizationId, userId: user.id }, select: { projectId: true } })
      const visible = new Set(accessible.map((item) => item.projectId))
      state.projects = state.projects.filter((item) => visible.has(String(item.id ?? "")))
      for (const key of scopedArrays) {
        const items = Array.isArray(state[key]) ? state[key] as Array<Record<string, unknown>> : []
        state[key] = items.filter((item) => visible.has(String(item.projectId ?? "")))
      }
    }
    const visibleProjectIds = state.projects.map((item) => String(item.id ?? ""))
    const assignments = visibleProjectIds.length ? await this.prisma.projectMembership.findMany({
      where: { organizationId: user.organizationId, projectId: { in: visibleProjectIds } },
      include: { user: { select: { id: true, name: true, role: true } } },
      orderBy: { createdAt: "asc" },
    }) : []
    state.members = assignments.map((membership) => ({ id: membership.user.id, projectId: membership.projectId, name: membership.user.name, role: membership.user.role }))
    return state
  }
}

function mergeProjectScope(before: WorkspacePayload, submitted: WorkspacePayload, allowedProjectIds: Set<string>): WorkspacePayload {
  const merged = { ...before, ...submitted } as WorkspacePayload
  merged.projects = [
    ...before.projects.filter((item) => !allowedProjectIds.has(String(item.id ?? ""))),
    ...submitted.projects.filter((item) => allowedProjectIds.has(String(item.id ?? ""))),
  ]
  for (const key of scopedArrays) {
    const oldItems = Array.isArray(before[key]) ? before[key] as Array<Record<string, unknown>> : []
    const submittedItems = Array.isArray(submitted[key]) ? submitted[key] as Array<Record<string, unknown>> : []
    merged[key] = [
      ...oldItems.filter((item) => !allowedProjectIds.has(String(item.projectId ?? ""))),
      ...submittedItems.filter((item) => allowedProjectIds.has(String(item.projectId ?? ""))),
    ]
  }
  merged.members = []
  return merged
}
