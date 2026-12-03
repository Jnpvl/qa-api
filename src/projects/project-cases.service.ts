import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common"
import { PrismaService } from "../prisma.service"
import type { AuthenticatedUser } from "../auth/auth.types"
import { asRows, mutateWorkspacePayload, type WorkspacePayload } from "./workspace-mutator"

type LastResult = { status: string; at: string; runId: string }

const RESULT_STATUSES = new Set(["passed", "failed", "blocked", "skipped"])

@Injectable()
export class ProjectCasesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    user: AuthenticatedUser,
    projectId: string,
    query: {
      page?: number
      pageSize?: number
      suiteId?: string
      sprintId?: string
      status?: string
      priority?: string
      execution?: string
      tag?: string
      q?: string
      lastResult?: string
      sort?: string
      dir?: string
    },
  ) {
    await this.assertCanReadProject(user, projectId)

    const workspace = await this.prisma.workspaceState.findUnique({
      where: { organizationId: user.organizationId },
      select: { payload: true },
    })
    const payload = (workspace?.payload ?? {}) as WorkspacePayload
    const project = (payload.projects ?? []).find((item) => String(item.id ?? "") === projectId)
    const projectKey = String(project?.key ?? "")
    const suites = Array.isArray(payload.suites)
      ? payload.suites.filter((item) => String(item.projectId ?? "") === projectId)
      : []
    const runs = Array.isArray(payload.runs)
      ? payload.runs.filter((item) => String(item.projectId ?? "") === projectId)
      : []
    const lastByCase = lastResultsByCase(runs)

    let items = Array.isArray(payload.cases)
      ? payload.cases.filter((item) => String(item.projectId ?? "") === projectId)
      : []

    const suiteId = query.suiteId?.trim()
    if (suiteId && suiteId !== "todas") {
      const allowed = new Set(descendantIds(suites, suiteId))
      items = items.filter((item) => allowed.has(String(item.suiteId ?? "")))
    }

    const status = query.status?.trim()
    if (status && status !== "todos") {
      items = items.filter((item) => String(item.status ?? "") === status)
    }

    const sprintId = query.sprintId?.trim()
    if (sprintId && sprintId !== "todos") {
      items = items.filter((item) => {
        const ids = Array.isArray(item.sprintIds) ? item.sprintIds.map((id) => String(id)) : []
        return ids.includes(sprintId)
      })
    }

    const priority = query.priority?.trim()
    if (priority && priority !== "todas") {
      items = items.filter((item) => String(item.priority ?? "") === priority)
    }

    const execution = query.execution?.trim()
    if (execution && execution !== "todas") {
      items = items.filter((item) => String(item.executionType ?? "") === execution)
    }

    const tag = query.tag?.trim()
    if (tag && tag !== "todas") {
      const needle = normalize(tag)
      items = items.filter((item) => {
        const tags = Array.isArray(item.tags) ? item.tags.map((value) => String(value)) : []
        return tags.some((value) => normalize(value) === needle)
      })
    }

    const q = query.q?.trim()
    if (q) {
      const needle = normalize(q)
      items = items.filter((item) => {
        const code = caseCode(
          projectKey,
          Number(item.number ?? 0),
          item.idPrefix ? String(item.idPrefix) : undefined,
          item.customId ? String(item.customId) : undefined,
        )
        const tags = Array.isArray(item.tags) ? item.tags.map((value) => String(value)) : []
        const haystack = normalize([code, String(item.title ?? ""), String(item.preconditions ?? ""), ...tags].join(" "))
        return haystack.includes(needle)
      })
    }

    const progress = {
      passed: 0,
      failed: 0,
      blocked: 0,
      skipped: 0,
      none: 0,
      total: items.length,
    }
    for (const item of items) {
      const last = lastByCase.get(String(item.id ?? ""))
      if (!last) progress.none += 1
      else if (last.status === "passed") progress.passed += 1
      else if (last.status === "failed") progress.failed += 1
      else if (last.status === "blocked") progress.blocked += 1
      else if (last.status === "skipped") progress.skipped += 1
      else progress.none += 1
    }

    const lastResult = query.lastResult?.trim()
    if (lastResult && lastResult !== "todos") {
      if (lastResult === "sin_resultado") {
        items = items.filter((item) => !lastByCase.has(String(item.id ?? "")))
      } else if (RESULT_STATUSES.has(lastResult)) {
        items = items.filter((item) => lastByCase.get(String(item.id ?? ""))?.status === lastResult)
      }
    }

    const sortKey = query.sort?.trim() || "number"
    const dir = query.dir === "desc" ? -1 : 1
    items = [...items].sort((a, b) => {
      let diff = 0
      if (sortKey === "title") diff = String(a.title ?? "").localeCompare(String(b.title ?? ""), "es")
      else if (sortKey === "priority") diff = priorityRank(String(a.priority ?? "")) - priorityRank(String(b.priority ?? ""))
      else if (sortKey === "updated") diff = String(a.updatedAt ?? "").localeCompare(String(b.updatedAt ?? ""))
      else diff = Number(a.number ?? 0) - Number(b.number ?? 0)
      return diff * dir
    })

    const pageSizeRaw = Number(query.pageSize)
    const pageSize = Number.isFinite(pageSizeRaw)
      ? Math.min(200, Math.max(1, Math.floor(pageSizeRaw)))
      : 50
    const pageRaw = Number(query.page)
    const page = Number.isFinite(pageRaw) ? Math.max(1, Math.floor(pageRaw)) : 1
    const total = items.length
    const pageCount = Math.max(1, Math.ceil(total / pageSize))
    const safePage = Math.min(page, pageCount)
    const start = (safePage - 1) * pageSize
    const slice = items.slice(start, start + pageSize).map((item) => {
      const id = String(item.id ?? "")
      return {
        ...item,
        lastResult: lastByCase.get(id) ?? null,
      }
    })

    return {
      items: slice,
      total,
      page: safePage,
      pageSize,
      pageCount,
      progress,
    }
  }

  async getOne(user: AuthenticatedUser, projectId: string, caseId: string) {
    await this.assertCanReadProject(user, projectId)
    const workspace = await this.prisma.workspaceState.findUnique({
      where: { organizationId: user.organizationId },
      select: { payload: true },
    })
    const payload = (workspace?.payload ?? {}) as WorkspacePayload
    const item = Array.isArray(payload.cases)
      ? payload.cases.find((row) => String(row.id ?? "") === caseId && String(row.projectId ?? "") === projectId)
      : undefined
    if (!item) throw new NotFoundException("No encontramos ese caso.")
    const runs = Array.isArray(payload.runs)
      ? payload.runs.filter((row) => String(row.projectId ?? "") === projectId)
      : []
    const lastByCase = lastResultsByCase(runs)
    return {
      item: {
        ...item,
        lastResult: lastByCase.get(String(item.id ?? "")) ?? null,
      },
    }
  }

  async create(
    user: AuthenticatedUser,
    projectId: string,
    body: Record<string, unknown>,
    expectedRevision?: number,
  ) {
    const item = body?.item && typeof body.item === "object" ? (body.item as Record<string, unknown>) : body
    if (!item || typeof item !== "object") throw new BadRequestException("Falta el caso.")
    const id = String(item.id ?? "")
    if (!id) throw new BadRequestException("El caso necesita un id.")
    if (String(item.projectId ?? "") !== projectId) {
      throw new BadRequestException("El caso no pertenece a este proyecto.")
    }

    const saved = await mutateWorkspacePayload(this.prisma, user, projectId, expectedRevision, (payload) => {
      const cases = asRows(payload.cases)
      if (cases.some((row) => String(row.id ?? "") === id)) {
        throw new BadRequestException("Ya existe un caso con ese id.")
      }
      const next = { ...item, projectId }
      payload.cases = [...cases, next]
      return next
    })
    return { item: saved.data, revision: saved.revision, updatedAt: saved.updatedAt }
  }

  async update(
    user: AuthenticatedUser,
    projectId: string,
    caseId: string,
    body: Record<string, unknown>,
    expectedRevision?: number,
  ) {
    const patch = body?.item && typeof body.item === "object" ? (body.item as Record<string, unknown>) : body
    if (!patch || typeof patch !== "object") throw new BadRequestException("Falta el caso.")

    const saved = await mutateWorkspacePayload(this.prisma, user, projectId, expectedRevision, (payload) => {
      const cases = asRows(payload.cases)
      const index = cases.findIndex(
        (row) => String(row.id ?? "") === caseId && String(row.projectId ?? "") === projectId,
      )
      if (index < 0) throw new NotFoundException("No encontramos ese caso.")
      const next = {
        ...cases[index],
        ...patch,
        id: caseId,
        projectId,
      }
      cases[index] = next
      payload.cases = cases
      return next
    })
    return { item: saved.data, revision: saved.revision, updatedAt: saved.updatedAt }
  }

  async remove(
    user: AuthenticatedUser,
    projectId: string,
    caseId: string,
    expectedRevision?: number,
  ) {
    return this.removeMany(user, projectId, [caseId], expectedRevision)
  }

  async removeMany(
    user: AuthenticatedUser,
    projectId: string,
    ids: string[],
    expectedRevision?: number,
  ) {
    const drop = new Set(ids.map(String).filter(Boolean))
    if (!drop.size) throw new BadRequestException("Indica al menos un caso.")

    const saved = await mutateWorkspacePayload(this.prisma, user, projectId, expectedRevision, (payload) => {
      const before = asRows(payload.cases)
      const removed = before.filter(
        (row) => drop.has(String(row.id ?? "")) && String(row.projectId ?? "") === projectId,
      )
      if (!removed.length) throw new NotFoundException("No encontramos esos casos.")
      const removedIds = new Set(removed.map((row) => String(row.id ?? "")))
      payload.cases = before.filter((row) => !removedIds.has(String(row.id ?? "")))
      payload.runs = asRows(payload.runs).map((run) => {
        if (String(run.projectId ?? "") !== projectId) return run
        const results = Array.isArray(run.results) ? run.results : []
        return {
          ...run,
          results: results.filter((result) => !removedIds.has(String((result as { caseId?: unknown }).caseId ?? ""))),
        }
      })
      payload.plans = asRows(payload.plans).map((plan) => {
        if (String(plan.projectId ?? "") !== projectId) return plan
        const caseIds = Array.isArray(plan.caseIds) ? plan.caseIds.map(String) : []
        return { ...plan, caseIds: caseIds.filter((id) => !removedIds.has(id)) }
      })
      payload.defects = asRows(payload.defects).filter((defect) => {
        const caseId = String(defect.caseId ?? "")
        if (!caseId) return true
        return !(removedIds.has(caseId) && String(defect.projectId ?? "") === projectId)
      })
      return { ids: [...removedIds] }
    })
    return { ...saved.data, revision: saved.revision, updatedAt: saved.updatedAt }
  }

  private async assertCanReadProject(user: AuthenticatedUser, projectId: string) {
    const workspace = await this.prisma.workspaceState.findUnique({
      where: { organizationId: user.organizationId },
      select: { payload: true },
    })
    const payload = workspace?.payload as WorkspacePayload | undefined
    if (!payload?.projects?.some((project) => String(project.id ?? "") === projectId)) {
      throw new NotFoundException("No encontramos ese proyecto en la organización.")
    }
    if (user.role === "owner") return
    const membership = await this.prisma.projectMembership.findFirst({
      where: { organizationId: user.organizationId, projectId, userId: user.id },
      select: { id: true },
    })
    if (!membership) throw new ForbiddenException("No tienes acceso a este proyecto.")
  }
}

function descendantIds(suites: Array<Record<string, unknown>>, rootId: string) {
  const ids = [rootId]
  const walk = (id: string) => {
    for (const child of suites.filter((suite) => String(suite.parentId ?? "") === id)) {
      const childId = String(child.id ?? "")
      if (!childId) continue
      ids.push(childId)
      walk(childId)
    }
  }
  walk(rootId)
  return ids
}

function lastResultsByCase(runs: Array<Record<string, unknown>>) {
  const map = new Map<string, LastResult>()
  const sorted = [...runs].sort((a, b) => {
    const aAt = String(a.closedAt || a.createdAt || "")
    const bAt = String(b.closedAt || b.createdAt || "")
    return bAt.localeCompare(aAt)
  })
  for (const run of sorted) {
    const at = String(run.closedAt || run.createdAt || "")
    const runId = String(run.id ?? "")
    const results = Array.isArray(run.results) ? run.results : []
    for (const result of results) {
      if (!result || typeof result !== "object") continue
      const row = result as Record<string, unknown>
      const status = String(row.status ?? "")
      if (status === "pendiente" || !RESULT_STATUSES.has(status)) continue
      const caseId = String(row.caseId ?? "")
      if (!caseId || map.has(caseId)) continue
      map.set(caseId, { status, at, runId })
    }
  }
  return map
}

function normalize(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
}

function caseCode(key: string, number: number, idPrefix?: string, customId?: string) {
  if (customId?.trim()) return customId.trim()
  return `${idPrefix?.trim() || key}-${String(number).padStart(3, "0")}`
}

function priorityRank(priority: string) {
  if (priority === "critica") return 0
  if (priority === "alta") return 1
  if (priority === "media") return 2
  if (priority === "baja") return 3
  return 4
}
