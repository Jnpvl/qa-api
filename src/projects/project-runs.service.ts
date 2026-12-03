import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common"
import { PrismaService } from "../prisma.service"
import type { AuthenticatedUser } from "../auth/auth.types"
import { asRows, mutateWorkspacePayload, type WorkspacePayload } from "./workspace-mutator"

type ResultStatus = string

function summarizeResults(results: unknown) {
  const rows = Array.isArray(results) ? results : []
  const count = (status: ResultStatus) => rows.filter((item) => String((item as { status?: unknown }).status ?? "") === status).length
  const total = rows.length
  const passed = count("passed")
  const failed = count("failed")
  const blocked = count("blocked")
  const skipped = count("skipped")
  const pending = count("pendiente")
  const done = total - pending
  const decided = passed + failed
  return {
    total,
    passed,
    failed,
    blocked,
    skipped,
    pending,
    done,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
    passRate: decided === 0 ? null : Math.round((passed / decided) * 100),
  }
}

@Injectable()
export class ProjectRunsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    user: AuthenticatedUser,
    projectId: string,
    query: { page?: number; pageSize?: number; status?: string },
  ) {
    await this.assertCanReadProject(user, projectId)

    const workspace = await this.prisma.workspaceState.findUnique({
      where: { organizationId: user.organizationId },
      select: { payload: true },
    })
    const payload = (workspace?.payload ?? {}) as WorkspacePayload
    let items = Array.isArray(payload.runs)
      ? payload.runs.filter((item) => String(item.projectId ?? "") === projectId)
      : []

    const status = query.status?.trim()
    if (status && status !== "todos") {
      items = items.filter((item) => String(item.status ?? "") === status)
    }

    items = [...items].sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))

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
    const slice = items.slice(start, start + pageSize).map((run) => {
      const { results: _results, ...rest } = run
      return {
        ...rest,
        resultCount: Array.isArray(run.results) ? run.results.length : 0,
        stats: summarizeResults(run.results),
      }
    })

    return {
      items: slice,
      total,
      page: safePage,
      pageSize,
      pageCount,
    }
  }

  async getOne(user: AuthenticatedUser, projectId: string, runId: string) {
    await this.assertCanReadProject(user, projectId)
    const workspace = await this.prisma.workspaceState.findUnique({
      where: { organizationId: user.organizationId },
      select: { payload: true },
    })
    const payload = (workspace?.payload ?? {}) as WorkspacePayload
    const run = Array.isArray(payload.runs)
      ? payload.runs.find((item) => String(item.id ?? "") === runId && String(item.projectId ?? "") === projectId)
      : undefined
    if (!run) throw new NotFoundException("No encontramos esa corrida.")
    return { item: run }
  }

  async create(
    user: AuthenticatedUser,
    projectId: string,
    body: Record<string, unknown>,
    expectedRevision?: number,
  ) {
    const item = body?.item && typeof body.item === "object" ? (body.item as Record<string, unknown>) : body
    if (!item || typeof item !== "object") throw new BadRequestException("Falta la corrida.")
    const id = String(item.id ?? "")
    if (!id) throw new BadRequestException("La corrida necesita un id.")
    if (String(item.projectId ?? "") !== projectId) {
      throw new BadRequestException("La corrida no pertenece a este proyecto.")
    }

    const saved = await mutateWorkspacePayload(this.prisma, user, projectId, expectedRevision, (payload) => {
      const runs = asRows(payload.runs)
      if (runs.some((row) => String(row.id ?? "") === id)) {
        throw new BadRequestException("Ya existe una corrida con ese id.")
      }
      const next = { ...item, projectId }
      payload.runs = [...runs, next]
      return next
    })
    return { item: saved.data, revision: saved.revision, updatedAt: saved.updatedAt }
  }

  async update(
    user: AuthenticatedUser,
    projectId: string,
    runId: string,
    body: Record<string, unknown>,
    expectedRevision?: number,
  ) {
    const patch = body?.item && typeof body.item === "object" ? (body.item as Record<string, unknown>) : body
    if (!patch || typeof patch !== "object") throw new BadRequestException("Falta la corrida.")

    const saved = await mutateWorkspacePayload(this.prisma, user, projectId, expectedRevision, (payload) => {
      const runs = asRows(payload.runs)
      const index = runs.findIndex(
        (row) => String(row.id ?? "") === runId && String(row.projectId ?? "") === projectId,
      )
      if (index < 0) throw new NotFoundException("No encontramos esa corrida.")
      const next = {
        ...runs[index],
        ...patch,
        id: runId,
        projectId,
      }
      runs[index] = next
      payload.runs = runs
      return next
    })
    return { item: saved.data, revision: saved.revision, updatedAt: saved.updatedAt }
  }

  async patchResult(
    user: AuthenticatedUser,
    projectId: string,
    runId: string,
    caseId: string,
    body: Record<string, unknown>,
    expectedRevision?: number,
  ) {
    const patch = body?.result && typeof body.result === "object" ? (body.result as Record<string, unknown>) : body
    if (!patch || typeof patch !== "object") throw new BadRequestException("Falta el resultado.")

    const saved = await mutateWorkspacePayload(this.prisma, user, projectId, expectedRevision, (payload) => {
      const runs = asRows(payload.runs)
      const run = runs.find(
        (row) => String(row.id ?? "") === runId && String(row.projectId ?? "") === projectId,
      )
      if (!run) throw new NotFoundException("No encontramos esa corrida.")
      if (String(run.status ?? "") === "cerrada") {
        throw new BadRequestException("La corrida está cerrada.")
      }
      const results = Array.isArray(run.results) ? [...(run.results as Array<Record<string, unknown>>)] : []
      const index = results.findIndex((row) => String(row.caseId ?? "") === caseId)
      if (index < 0) throw new NotFoundException("No encontramos ese caso en la corrida.")
      results[index] = { ...results[index], ...patch, caseId }
      run.results = results
      payload.runs = runs
      return { run, result: results[index] }
    })
    return { item: saved.data.run, result: saved.data.result, revision: saved.revision, updatedAt: saved.updatedAt }
  }

  async remove(
    user: AuthenticatedUser,
    projectId: string,
    runId: string,
    expectedRevision?: number,
  ) {
    const saved = await mutateWorkspacePayload(this.prisma, user, projectId, expectedRevision, (payload) => {
      const runs = asRows(payload.runs)
      const existing = runs.find(
        (row) => String(row.id ?? "") === runId && String(row.projectId ?? "") === projectId,
      )
      if (!existing) throw new NotFoundException("No encontramos esa corrida.")
      payload.runs = runs.filter((row) => String(row.id ?? "") !== runId)
      return { id: runId }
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
