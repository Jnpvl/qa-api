import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common"
import { PrismaService } from "../prisma.service"
import type { AuthenticatedUser } from "../auth/auth.types"
import { asRows, mutateWorkspacePayload, type WorkspacePayload } from "./workspace-mutator"

/** Stable PREFIX-001 numbers for legacy rows missing `number`. */
function ensureDefectNumbers(items: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const ordered = [...items].sort(
    (a, b) =>
      String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) ||
      String(a.id ?? "").localeCompare(String(b.id ?? "")),
  )
  const assigned = new Map<string, number>()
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
  return items.map((item) => {
    const id = String(item.id ?? "")
    const number = assigned.get(id)
    return number ? { ...item, number } : item
  })
}

@Injectable()
export class ProjectDefectsService {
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
    let items = Array.isArray(payload.defects)
      ? payload.defects.filter((item) => String(item.projectId ?? "") === projectId)
      : []

    items = ensureDefectNumbers(items)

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
    const slice = items.slice(start, start + pageSize)

    return {
      items: slice,
      total,
      page: safePage,
      pageSize,
      pageCount,
    }
  }

  async create(
    user: AuthenticatedUser,
    projectId: string,
    body: Record<string, unknown>,
    expectedRevision?: number,
  ) {
    const item = body?.item && typeof body.item === "object" ? (body.item as Record<string, unknown>) : body
    if (!item || typeof item !== "object") throw new BadRequestException("Falta el defecto.")
    const id = String(item.id ?? "")
    if (!id) throw new BadRequestException("El defecto necesita un id.")
    if (String(item.projectId ?? "") !== projectId) {
      throw new BadRequestException("El defecto no pertenece a este proyecto.")
    }

    const saved = await mutateWorkspacePayload(this.prisma, user, projectId, expectedRevision, (payload) => {
      const defects = ensureDefectNumbers(asRows(payload.defects))
      if (defects.some((row) => String(row.id ?? "") === id)) {
        throw new BadRequestException("Ya existe un defecto con ese id.")
      }
      const status = String(item.status ?? "abierto")
      const resolvedAt =
        status === "resuelto"
          ? String(item.resolvedAt ?? "").trim() || new Date().toISOString()
          : item.resolvedAt ?? null
      const next = { ...item, projectId, resolvedAt }
      payload.defects = ensureDefectNumbers([...defects, next])
      return payload.defects.find((row) => String(row.id ?? "") === id) ?? next
    })
    return { item: saved.data, revision: saved.revision, updatedAt: saved.updatedAt }
  }

  async update(
    user: AuthenticatedUser,
    projectId: string,
    defectId: string,
    body: Record<string, unknown>,
    expectedRevision?: number,
  ) {
    const patch = body?.item && typeof body.item === "object" ? (body.item as Record<string, unknown>) : body
    if (!patch || typeof patch !== "object") throw new BadRequestException("Falta el defecto.")
    const reopen = body?.reopen === true || patch.reopen === true

    const saved = await mutateWorkspacePayload(this.prisma, user, projectId, expectedRevision, (payload) => {
      const defects = asRows(payload.defects)
      const index = defects.findIndex(
        (row) => String(row.id ?? "") === defectId && String(row.projectId ?? "") === projectId,
      )
      if (index < 0) throw new NotFoundException("No encontramos ese defecto.")
      const existing = defects[index]
      const previousStatus = String(existing.status ?? "")
      let nextStatus =
        patch.status !== undefined ? String(patch.status ?? "") : previousStatus
      if (reopen) {
        if (previousStatus !== "resuelto") {
          throw new BadRequestException("Solo se puede reabrir un defecto resuelto.")
        }
        if (!nextStatus || nextStatus === "resuelto") nextStatus = "abierto"
      } else if (previousStatus === "resuelto" && patch.status !== undefined && nextStatus !== "resuelto") {
        throw new BadRequestException("Un defecto resuelto no puede cambiar de estatus.")
      }
      let resolvedAt: string | null =
        existing.resolvedAt != null && String(existing.resolvedAt).trim()
          ? String(existing.resolvedAt)
          : null
      if (reopen) {
        resolvedAt = null
      } else if (previousStatus !== "resuelto" && nextStatus === "resuelto") {
        resolvedAt = new Date().toISOString()
      } else if (nextStatus === "resuelto" && !resolvedAt) {
        resolvedAt = new Date().toISOString()
      }
      const { reopen: _reopenFlag, ...safePatch } = patch
      const next = {
        ...existing,
        ...safePatch,
        id: defectId,
        projectId,
        status: nextStatus,
        resolvedAt,
      }
      defects[index] = next
      payload.defects = ensureDefectNumbers(defects)
      return payload.defects.find((row) => String(row.id ?? "") === defectId) ?? next
    })
    return { item: saved.data, revision: saved.revision, updatedAt: saved.updatedAt }
  }

  async remove(
    user: AuthenticatedUser,
    projectId: string,
    defectId: string,
    expectedRevision?: number,
  ) {
    const saved = await mutateWorkspacePayload(this.prisma, user, projectId, expectedRevision, (payload) => {
      const defects = asRows(payload.defects)
      const existing = defects.find(
        (row) => String(row.id ?? "") === defectId && String(row.projectId ?? "") === projectId,
      )
      if (!existing) throw new NotFoundException("No encontramos ese defecto.")
      payload.defects = defects.filter((row) => String(row.id ?? "") !== defectId)
      return { id: defectId }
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
