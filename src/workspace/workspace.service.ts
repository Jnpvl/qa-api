import { ConflictException, ForbiddenException, Injectable } from "@nestjs/common"
import { Prisma } from "@prisma/client"
import { PrismaService } from "../prisma.service"
import { ActivityService } from "../activity/activity.service"
import type { AuthenticatedUser } from "../auth/auth.types"

type WorkspacePayload = Record<string, unknown> & {
  version: 3
  projects: Array<Record<string, unknown>>
  members?: unknown[]
  shell?: boolean
  counts?: WorkspaceCounts
  deleted?: Partial<Record<(typeof heavyArrays)[number], string[]>>
}

type WorkspaceCounts = {
  byProject: Record<
    string,
    {
      cases: number
      runs: number
      openRuns: number
      defects: number
      suites: number
      plans: number
      requirements: number
      maxCaseNumber: number
      maxDefectNumber: number
    }
  >
  bySuite: Record<string, number>
  bySprint: Record<string, { cases: number; runs: number }>
}

const scopedArrays = ["sprints", "suites", "cases", "runs", "plans", "defects", "requirements"] as const
const heavyArrays = ["cases", "runs", "defects"] as const
const lightScopedArrays = ["sprints", "suites", "plans", "requirements"] as const

export type WorkspaceReadMode = "shell" | "full"

function isWorkspace(value: unknown): value is WorkspacePayload {
  if (!value || typeof value !== "object") return false
  const data = value as Record<string, unknown>
  const hasHeavies =
    Array.isArray(data.cases) && Array.isArray(data.runs) && Array.isArray(data.defects)
  const shellOk = data.shell === true && Array.isArray(data.projects) && Array.isArray(data.suites)
  return data.version === 3 && Array.isArray(data.projects) && Array.isArray(data.suites) && (hasHeavies || shellOk)
}

function asRows(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? (value as Array<Record<string, unknown>>) : []
}

/** Stable PREFIX-001 numbers for legacy defects missing `number`, scoped per project. */
function ensureDefectNumbers(items: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const byProject = new Map<string, Array<Record<string, unknown>>>()
  for (const item of items) {
    const projectId = String(item.projectId ?? "")
    const list = byProject.get(projectId) ?? []
    list.push(item)
    byProject.set(projectId, list)
  }
  const assigned = new Map<string, number>()
  for (const list of byProject.values()) {
    const ordered = [...list].sort(
      (a, b) =>
        String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) ||
        String(a.id ?? "").localeCompare(String(b.id ?? "")),
    )
    let next = 1
    for (const item of ordered) {
      const existing = Number(item.number)
      if (Number.isFinite(existing) && existing > 0) next = Math.max(next, Math.floor(existing) + 1)
    }
    for (const item of ordered) {
      const id = String(item.id ?? "")
      if (!id) continue
      const existing = Number(item.number)
      if (Number.isFinite(existing) && existing > 0) assigned.set(id, Math.floor(existing))
      else {
        assigned.set(id, next)
        next += 1
      }
    }
  }
  return items.map((item) => {
    const id = String(item.id ?? "")
    const number = assigned.get(id)
    return number ? { ...item, number } : item
  })
}

function buildCounts(state: WorkspacePayload): WorkspaceCounts {
  const byProject: WorkspaceCounts["byProject"] = {}
  const bySuite: WorkspaceCounts["bySuite"] = {}
  const bySprint: WorkspaceCounts["bySprint"] = {}

  for (const project of state.projects) {
    const id = String(project.id ?? "")
    if (!id) continue
    byProject[id] = {
      cases: 0,
      runs: 0,
      openRuns: 0,
      defects: 0,
      suites: 0,
      plans: 0,
      requirements: 0,
      maxCaseNumber: 0,
      maxDefectNumber: 0,
    }
  }

  for (const sprint of asRows(state.sprints)) {
    const sprintId = String(sprint.id ?? "")
    if (sprintId) bySprint[sprintId] = { cases: 0, runs: 0 }
  }

  for (const suite of asRows(state.suites)) {
    const projectId = String(suite.projectId ?? "")
    const suiteId = String(suite.id ?? "")
    if (byProject[projectId]) byProject[projectId].suites += 1
    if (suiteId) bySuite[suiteId] = 0
  }

  for (const item of asRows(state.cases)) {
    const projectId = String(item.projectId ?? "")
    const suiteId = String(item.suiteId ?? "")
    const number = Number(item.number)
    if (byProject[projectId]) {
      byProject[projectId].cases += 1
      if (Number.isFinite(number)) {
        byProject[projectId].maxCaseNumber = Math.max(byProject[projectId].maxCaseNumber, number)
      }
    }
    if (suiteId) bySuite[suiteId] = (bySuite[suiteId] ?? 0) + 1
    const sprintIds = Array.isArray(item.sprintIds) ? item.sprintIds.map(String) : []
    for (const sprintId of sprintIds) {
      if (!bySprint[sprintId]) bySprint[sprintId] = { cases: 0, runs: 0 }
      bySprint[sprintId].cases += 1
    }
  }

  for (const item of asRows(state.runs)) {
    const projectId = String(item.projectId ?? "")
    if (!byProject[projectId]) continue
    byProject[projectId].runs += 1
    if (String(item.status ?? "") !== "cerrada") byProject[projectId].openRuns += 1
    const sprintId = String(item.sprintId ?? "")
    if (sprintId) {
      if (!bySprint[sprintId]) bySprint[sprintId] = { cases: 0, runs: 0 }
      bySprint[sprintId].runs += 1
    }
  }

  for (const item of asRows(state.defects)) {
    const projectId = String(item.projectId ?? "")
    if (!byProject[projectId]) continue
    byProject[projectId].defects += 1
    const number = Number(item.number)
    if (Number.isFinite(number) && number > 0) {
      byProject[projectId].maxDefectNumber = Math.max(byProject[projectId].maxDefectNumber, Math.floor(number))
    }
  }

  for (const item of asRows(state.plans)) {
    const projectId = String(item.projectId ?? "")
    if (byProject[projectId]) byProject[projectId].plans += 1
  }

  for (const item of asRows(state.requirements)) {
    const projectId = String(item.projectId ?? "")
    if (byProject[projectId]) byProject[projectId].requirements += 1
  }

  return { byProject, bySuite, bySprint }
}

function toShellState(state: WorkspacePayload): WorkspacePayload {
  const shell: WorkspacePayload = {
    ...state,
    version: 3,
    projects: state.projects,
    sprints: asRows(state.sprints),
    suites: asRows(state.suites),
    plans: asRows(state.plans),
    requirements: asRows(state.requirements),
    members: Array.isArray(state.members) ? state.members : [],
    cases: [],
    runs: [],
    defects: [],
    shell: true,
    counts: buildCounts(state),
    autoAdvance: state.autoAdvance,
    initialized: state.initialized,
  }
  delete shell.deleted
  return shell
}

function mergeHeavyCollection(
  beforeItems: Array<Record<string, unknown>>,
  submittedItems: Array<Record<string, unknown>>,
  deletedIds: Set<string>,
  allowedProjectIds: Set<string> | null,
): Array<Record<string, unknown>> {
  const byId = new Map<string, Record<string, unknown>>()
  for (const item of beforeItems) {
    const id = String(item.id ?? "")
    if (!id) continue
    if (allowedProjectIds && !allowedProjectIds.has(String(item.projectId ?? ""))) {
      byId.set(id, item)
      continue
    }
    if (deletedIds.has(id)) continue
    byId.set(id, item)
  }

  for (const item of submittedItems) {
    const id = String(item.id ?? "")
    if (!id || deletedIds.has(id)) continue
    if (allowedProjectIds && !allowedProjectIds.has(String(item.projectId ?? ""))) continue
    byId.set(id, item)
  }

  for (const id of deletedIds) {
    const existing = byId.get(id)
    if (!existing) continue
    if (allowedProjectIds && !allowedProjectIds.has(String(existing.projectId ?? ""))) continue
    byId.delete(id)
  }

  return [...byId.values()]
}

@Injectable()
export class WorkspaceService {
  constructor(private readonly prisma: PrismaService, private readonly activity: ActivityService) {}

  async read(user: AuthenticatedUser, mode: WorkspaceReadMode = "shell") {
    const saved = await this.prisma.workspaceState.findUnique({ where: { organizationId: user.organizationId } })
    if (!saved) return { state: null, revision: 0, updatedAt: null }
    const view = await this.projectView(user, saved.payload)
    return {
      state: mode === "full" ? { ...view, shell: false } : toShellState(view),
      revision: saved.revision,
      updatedAt: saved.updatedAt,
    }
  }

  async importFirstState(user: AuthenticatedUser, state: unknown) {
    if (!isWorkspace(state) || state.shell === true) throw new ConflictException("El espacio recibido no tiene un formato compatible.")
    try {
      const payload = JSON.parse(JSON.stringify(state)) as WorkspacePayload
      payload.members = []
      delete payload.shell
      delete payload.counts
      delete payload.deleted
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
    const shellSave = submitted.shell === true
    const payload = JSON.parse(JSON.stringify(submitted)) as WorkspacePayload

    const result = await this.prisma.$transaction(async (tx) => {
      const previous = await tx.workspaceState.findUnique({ where: { organizationId: user.organizationId } })
      if (!previous || previous.revision !== expectedRevision) throw new ConflictException("El espacio cambió en otro navegador. Recarga antes de guardar.")

      const before = previous.payload as WorkspacePayload
      const oldProjectIds = new Set(before.projects.map((item) => String(item.id ?? "")))
      const newProjects = submitted.projects.filter((item) => !oldProjectIds.has(String(item.id ?? "")))
      let persisted: WorkspacePayload

      if (user.role === "owner") {
        persisted = shellSave ? mergeShellSave(before, payload, null) : stripShellMeta(payload)
      } else {
        const memberships = await tx.projectMembership.findMany({ where: { organizationId: user.organizationId, userId: user.id }, select: { projectId: true } })
        const visibleIds = new Set(memberships.map((item) => item.projectId))
        for (const project of submitted.projects) {
          const id = String(project.id ?? "")
          if (oldProjectIds.has(id) && !visibleIds.has(id)) throw new ForbiddenException("No tienes acceso a uno de los proyectos enviados.")
        }
        const newIds = new Set(newProjects.map((item) => String(item.id ?? "")))
        const allowed = new Set([...visibleIds, ...newIds])
        persisted = shellSave ? mergeShellSave(before, payload, allowed) : mergeProjectScope(before, stripShellMeta(payload), allowed)
      }

      const previousIds = new Set(before.projects.map((item) => String(item.id ?? "")))
      for (const project of persisted.projects) {
        if (!previousIds.has(String(project.id ?? ""))) {
          project.createdById = user.id
          project.createdByName = user.name
        }
      }

      persisted.defects = ensureDefectNumbers(asRows(persisted.defects))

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

    const view = await this.projectView(user, result.payload)
    return {
      state: shellSave ? toShellState(view) : { ...view, shell: false },
      revision: result.revision,
      updatedAt: result.updatedAt,
    }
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

function stripShellMeta(payload: WorkspacePayload): WorkspacePayload {
  const next = { ...payload }
  delete next.shell
  delete next.counts
  delete next.deleted
  return next
}

function mergeShellSave(
  before: WorkspacePayload,
  submitted: WorkspacePayload,
  allowedProjectIds: Set<string> | null,
): WorkspacePayload {
  const base = allowedProjectIds ? mergeProjectScope(before, submitted, allowedProjectIds, lightScopedArrays) : {
    ...before,
    ...submitted,
    projects: submitted.projects,
  } as WorkspacePayload

  if (!allowedProjectIds) {
    for (const key of lightScopedArrays) {
      base[key] = asRows(submitted[key])
    }
  }

  const deleted = submitted.deleted ?? {}
  for (const key of heavyArrays) {
    const deletedIds = new Set((deleted[key] ?? []).map(String))
    base[key] = mergeHeavyCollection(
      asRows(before[key]),
      asRows(submitted[key]),
      deletedIds,
      allowedProjectIds,
    )
  }

  return stripShellMeta(base)
}

function mergeProjectScope(
  before: WorkspacePayload,
  submitted: WorkspacePayload,
  allowedProjectIds: Set<string>,
  arrays: readonly string[] = scopedArrays,
): WorkspacePayload {
  const merged = { ...before, ...submitted } as WorkspacePayload
  merged.projects = [
    ...before.projects.filter((item) => !allowedProjectIds.has(String(item.id ?? ""))),
    ...submitted.projects.filter((item) => allowedProjectIds.has(String(item.id ?? ""))),
  ]
  for (const key of arrays) {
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
