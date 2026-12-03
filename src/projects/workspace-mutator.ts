import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common"
import { Prisma } from "@prisma/client"
import { PrismaService } from "../prisma.service"
import type { AuthenticatedUser } from "../auth/auth.types"

export type WorkspacePayload = Record<string, unknown> & {
  version?: number
  projects?: Array<Record<string, unknown>>
  sprints?: Array<Record<string, unknown>>
  suites?: Array<Record<string, unknown>>
  plans?: Array<Record<string, unknown>>
  requirements?: Array<Record<string, unknown>>
  cases?: Array<Record<string, unknown>>
  runs?: Array<Record<string, unknown>>
  defects?: Array<Record<string, unknown>>
  members?: unknown[]
}

export async function assertCanAccessProject(
  prisma: PrismaService,
  user: AuthenticatedUser,
  projectId: string,
) {
  const workspace = await prisma.workspaceState.findUnique({
    where: { organizationId: user.organizationId },
    select: { payload: true },
  })
  const payload = workspace?.payload as WorkspacePayload | undefined
  if (!payload?.projects?.some((project) => String(project.id ?? "") === projectId)) {
    throw new NotFoundException("No encontramos ese proyecto en la organización.")
  }
  if (user.role === "owner") return
  const membership = await prisma.projectMembership.findFirst({
    where: { organizationId: user.organizationId, projectId, userId: user.id },
    select: { id: true },
  })
  if (!membership) throw new ForbiddenException("No tienes acceso a este proyecto.")
}

/**
 * Optimistic JSON-blob mutation for resource writes (cases/defects/runs).
 * Bumps workspace revision; optional expectedRevision rejects stale clients.
 */
export async function mutateWorkspacePayload<T>(
  prisma: PrismaService,
  user: AuthenticatedUser,
  projectId: string,
  expectedRevision: number | undefined,
  mutator: (payload: WorkspacePayload) => T,
): Promise<{ data: T; revision: number; updatedAt: Date }> {
  await assertCanAccessProject(prisma, user, projectId)

  const result = await prisma.$transaction(async (tx) => {
    const previous = await tx.workspaceState.findUnique({ where: { organizationId: user.organizationId } })
    if (!previous) throw new ConflictException("El espacio todavía no está inicializado.")
    if (
      expectedRevision !== undefined &&
      (!Number.isInteger(expectedRevision) || previous.revision !== expectedRevision)
    ) {
      throw new ConflictException("El espacio cambió en otro navegador. Recarga antes de guardar.")
    }

    const payload = JSON.parse(JSON.stringify(previous.payload ?? {})) as WorkspacePayload
    if (!Array.isArray(payload.projects)) payload.projects = []
    if (!Array.isArray(payload.cases)) payload.cases = []
    if (!Array.isArray(payload.runs)) payload.runs = []
    if (!Array.isArray(payload.defects)) payload.defects = []
    if (!Array.isArray(payload.suites)) payload.suites = []
    if (!Array.isArray(payload.plans)) payload.plans = []
    if (!Array.isArray(payload.sprints)) payload.sprints = []
    if (!Array.isArray(payload.requirements)) payload.requirements = []

    const data = mutator(payload)

    const saved = await tx.workspaceState.updateMany({
      where: {
        organizationId: user.organizationId,
        ...(expectedRevision === undefined ? {} : { revision: expectedRevision }),
      },
      data: {
        payload: payload as Prisma.InputJsonValue,
        revision: { increment: 1 },
      },
    })
    if (saved.count !== 1) {
      throw new ConflictException("El espacio cambió en otro navegador. Recarga antes de guardar.")
    }
    const row = await tx.workspaceState.findUniqueOrThrow({ where: { organizationId: user.organizationId } })
    return { data, revision: row.revision, updatedAt: row.updatedAt }
  })

  return result
}

export function asRows(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? (value as Array<Record<string, unknown>>) : []
}
