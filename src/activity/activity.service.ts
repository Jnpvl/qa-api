import { Injectable } from "@nestjs/common"
import { Prisma } from "@prisma/client"
import { randomUUID } from "node:crypto"
import { PrismaService } from "../prisma.service"
import { ForbiddenException } from "@nestjs/common"
import type { AuthenticatedUser } from "../auth/auth.types"

type Item = Record<string, unknown> & { id?: unknown; projectId?: unknown }
type EntityArray = { key: string; type: string }
const entities: EntityArray[] = [
  { key: "projects", type: "project" },
  { key: "suites", type: "suite" },
  { key: "cases", type: "case" },
  { key: "requirements", type: "requirement" },
  { key: "sprints", type: "sprint" },
  { key: "plans", type: "plan" },
  { key: "runs", type: "run" },
  { key: "defects", type: "defect" },
]

const labels: Record<string, string> = {
  name: "nombre", key: "clave", description: "descripción", environments: "entornos", parentId: "ubicación",
  title: "título", preconditions: "precondiciones", steps: "pasos", priority: "prioridad", severity: "severidad",
  kind: "tipo", executionType: "ejecución", status: "estado", tags: "etiquetas", sprintIds: "sprints",
  requirementIds: "requisitos", automationStatus: "estado de automatización", automationRef: "referencia de automatización",
  caseIds: "casos", suiteIds: "suites", sprintId: "sprint", assigneeId: "responsable", environment: "entorno",
  build: "build", closedAt: "cierre", closeType: "tipo de cierre", closeNote: "nota de cierre", results: "resultados",
  caseId: "caso relacionado", runId: "corrida relacionada", stepsToReproduce: "pasos para reproducir", expected: "resultado esperado",
  actual: "resultado actual", origin: "origen", originNote: "nota de origen", role: "rol", changes: "bitácora",
  attachments: "adjuntos", updatedAt: "fecha de actualización", createdAt: "fecha de creación",
}

@Injectable()
export class ActivityService {
  constructor(private readonly prisma: PrismaService) {}

  async recordWorkspaceDiff(
    tx: Prisma.TransactionClient,
    organizationId: string,
    userId: string,
    before: unknown,
    after: unknown,
  ) {
    const oldData = asRecord(before)
    const newData = asRecord(after)
    const events: Prisma.ActivityEventCreateManyInput[] = []

    for (const entity of entities) {
      const oldItems = asItems(oldData[entity.key])
      const newItems = asItems(newData[entity.key])
      const oldById = new Map(oldItems.map((item) => [String(item.id ?? ""), item]))
      const newById = new Map(newItems.map((item) => [String(item.id ?? ""), item]))

      for (const [id, item] of newById) {
        if (!id) continue
        const previous = oldById.get(id)
        const action = !previous ? "created" : equalJson(previous, item) ? null : "updated"
        if (!action) continue
        const details = action === "updated" ? changedFields(previous!, item) : []
        events.push(makeEvent(organizationId, userId, entity.type, id, item, action, details))
      }
      for (const [id, item] of oldById) {
        if (id && !newById.has(id)) events.push(makeEvent(organizationId, userId, entity.type, id, item, "deleted", []))
      }
    }

    if (events.length) await tx.activityEvent.createMany({ data: events })
  }

  async record(
    tx: Prisma.TransactionClient,
    input: { organizationId: string; userId: string; entityType: string; entityId: string; entityName: string; action: string; details?: string[]; projectId?: string | null },
  ) {
    await tx.activityEvent.create({
      data: {
        id: randomUUID(), organizationId: input.organizationId, userId: input.userId, projectId: input.projectId ?? null,
        entityType: input.entityType, entityId: input.entityId, entityName: input.entityName, action: input.action,
        details: input.details?.length ? input.details as Prisma.InputJsonValue : Prisma.JsonNull,
      },
    })
  }

  async list(user: AuthenticatedUser, projectId?: string) {
    if (user.role !== "owner") throw new ForbiddenException("La bitácora solo está disponible para el propietario de la organización.")
    const projectFilter = projectId ? { projectId } : {}
    return this.prisma.activityEvent.findMany({
      where: { organizationId: user.organizationId, ...projectFilter },
      orderBy: { createdAt: "desc" },
      take: 300,
      select: {
        id: true, projectId: true, entityType: true, entityId: true, entityName: true, action: true, details: true, createdAt: true,
        user: { select: { id: true, name: true } },
      },
    })
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {}
}

function asItems(value: unknown): Item[] {
  return Array.isArray(value) ? value.filter((item): item is Item => Boolean(item) && typeof item === "object") : []
}

function equalJson(left: unknown, right: unknown) {
  return JSON.stringify(sortJson(left)) === JSON.stringify(sortJson(right))
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sortJson(item)]))
}

function changedFields(before: Item, after: Item) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => key !== "updatedAt" && !equalJson(before[key], after[key]))
    .map((key) => labels[key] ?? key)
}

function makeEvent(
  organizationId: string,
  userId: string,
  entityType: string,
  entityId: string,
  item: Item,
  action: string,
  details: string[],
): Prisma.ActivityEventCreateManyInput {
  const projectId = entityType === "project" ? entityId : typeof item.projectId === "string" ? item.projectId : null
  return {
    id: randomUUID(), organizationId, userId, projectId, entityType, entityId, entityName: getName(item), action,
    details: details.length ? details as Prisma.InputJsonValue : Prisma.JsonNull,
  }
}

function getName(item: Item) {
  for (const key of ["name", "title"]) {
    if (typeof item[key] === "string" && item[key]) return item[key] as string
  }
  return "Sin nombre"
}
