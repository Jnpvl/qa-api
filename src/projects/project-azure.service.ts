import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common"
import { randomBytes } from "node:crypto"
import { Prisma } from "@prisma/client"
import { PrismaService } from "../prisma.service"
import type { AuthenticatedUser } from "../auth/auth.types"
import {
  asRows,
  assertCanAccessProject,
  mutateWorkspacePayload,
  type WorkspacePayload,
} from "./workspace-mutator"
import { decryptSecret, encryptSecret } from "./secret-crypto"
import {
  azureWorkItemEditUrl,
  fetchAzureRequirementWorkItems,
  mapAzureStateToRequirementStatus,
  parseAzureProjectBaseUrl,
  stripHtml,
} from "./azure-devops"

function createRequirementId() {
  return `req_${randomBytes(8).toString("hex")}`
}

@Injectable()
export class ProjectAzureService {
  constructor(private readonly prisma: PrismaService) {}

  async status(user: AuthenticatedUser, projectId: string) {
    await assertCanAccessProject(this.prisma, user, projectId)
    const project = await this.readProject(user.organizationId, projectId)
    const credential = await this.prisma.projectAzureCredential.findUnique({
      where: {
        organizationId_projectId: {
          organizationId: user.organizationId,
          projectId,
        },
      },
      select: {
        lastSyncAt: true,
        lastSyncSummary: true,
        updatedAt: true,
      },
    })
    return {
      azureBaseUrl: project.azureBaseUrl ?? null,
      hasPat: Boolean(credential),
      lastSyncAt: credential?.lastSyncAt?.toISOString() ?? null,
      lastSyncSummary: credential?.lastSyncSummary ?? null,
      patUpdatedAt: credential?.updatedAt?.toISOString() ?? null,
      patScopesHint:
        "Work Items → Read (alcance vso.work). El token debe poder leer work items del proyecto de la URL base.",
    }
  }

  async savePat(
    user: AuthenticatedUser,
    projectId: string,
    body: { pat?: string; clearPat?: boolean },
  ) {
    await assertCanAccessProject(this.prisma, user, projectId)
    await this.readProject(user.organizationId, projectId)

    if (body.clearPat) {
      await this.prisma.projectAzureCredential.deleteMany({
        where: { organizationId: user.organizationId, projectId },
      })
      return this.status(user, projectId)
    }

    const pat = String(body.pat ?? "").trim()
    if (!pat) throw new BadRequestException("Escribe el PAT de Azure DevOps.")
    if (pat.length < 20) {
      throw new BadRequestException("El PAT parece incompleto.")
    }

    const encrypted = encryptSecret(pat)
    await this.prisma.projectAzureCredential.upsert({
      where: {
        organizationId_projectId: {
          organizationId: user.organizationId,
          projectId,
        },
      },
      create: {
        organizationId: user.organizationId,
        projectId,
        patCiphertext: encrypted.ciphertext,
        patIv: encrypted.iv,
        patTag: encrypted.tag,
      },
      update: {
        patCiphertext: encrypted.ciphertext,
        patIv: encrypted.iv,
        patTag: encrypted.tag,
      },
    })
    return this.status(user, projectId)
  }

  async syncRequirements(
    user: AuthenticatedUser,
    projectId: string,
    expectedRevision?: number,
  ) {
    await assertCanAccessProject(this.prisma, user, projectId)
    const project = await this.readProject(user.organizationId, projectId)
    const parsed = parseAzureProjectBaseUrl(project.azureBaseUrl)
    if (!parsed) {
      throw new BadRequestException(
        "Configura la URL base de Azure del proyecto (p. ej. https://dev.azure.com/org/proyecto).",
      )
    }

    const credential = await this.prisma.projectAzureCredential.findUnique({
      where: {
        organizationId_projectId: {
          organizationId: user.organizationId,
          projectId,
        },
      },
    })
    if (!credential) {
      throw new BadRequestException("Guarda un PAT de Azure DevOps en Configuración del proyecto.")
    }

    let pat: string
    try {
      pat = decryptSecret({
        ciphertext: credential.patCiphertext,
        iv: credential.patIv,
        tag: credential.patTag,
      })
    } catch {
      throw new BadRequestException("No se pudo leer el PAT guardado. Vuelve a guardarlo.")
    }

    let workItems
    try {
      workItems = await fetchAzureRequirementWorkItems({
        organization: parsed.organization,
        project: parsed.project,
        pat,
      })
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "No se pudo consultar Azure DevOps.",
      )
    }

    const saved = await mutateWorkspacePayload(
      this.prisma,
      user,
      projectId,
      expectedRevision,
      (payload) => this.upsertRequirementsFromWorkItems(payload, projectId, parsed.baseUrl, workItems),
    )

    const summary = {
      imported: saved.data.imported,
      updated: saved.data.updated,
      unchanged: saved.data.unchanged,
      linkedCases: saved.data.linkedCases,
      linkedDefects: saved.data.linkedDefects,
      fetched: workItems.length,
      at: new Date().toISOString(),
    }

    await this.prisma.projectAzureCredential.update({
      where: { id: credential.id },
      data: {
        lastSyncAt: new Date(),
        lastSyncSummary: summary as Prisma.InputJsonValue,
      },
    })

    return {
      ...summary,
      items: saved.data.items,
      revision: saved.revision,
      updatedAt: saved.updatedAt,
    }
  }

  private upsertRequirementsFromWorkItems(
    payload: WorkspacePayload,
    projectId: string,
    azureBaseUrl: string,
    workItems: Array<{ id: number; fields: Record<string, unknown> }>,
  ) {
    const requirements = asRows(payload.requirements)
    const cases = asRows(payload.cases)
    const defects = asRows(payload.defects)
    let imported = 0
    let updated = 0
    let unchanged = 0
    const touched: Array<Record<string, unknown>> = []

    for (const workItem of workItems) {
      const id = String(workItem.id)
      const title = String(workItem.fields["System.Title"] ?? "").trim() || `Work item ${id}`
      const description = stripHtml(String(workItem.fields["System.Description"] ?? ""))
      const status = mapAzureStateToRequirementStatus(String(workItem.fields["System.State"] ?? ""))
      const externalUrl = azureWorkItemEditUrl(azureBaseUrl, id)

      const existingIndex = requirements.findIndex(
        (row) =>
          String(row.projectId ?? "") === projectId &&
          (String(row.key ?? "") === id ||
            String(row.externalUrl ?? "").includes(`/_workitems/edit/${id}`)),
      )

      if (existingIndex < 0) {
        const next = {
          id: createRequirementId(),
          projectId,
          key: id,
          title,
          description,
          externalUrl,
          status,
          createdAt: new Date().toISOString(),
        }
        requirements.push(next)
        touched.push(next)
        imported += 1
        continue
      }

      const existing = requirements[existingIndex]!
      const next = {
        ...existing,
        key: String(existing.key ?? "").trim() || id,
        title,
        description: description || String(existing.description ?? ""),
        externalUrl,
        status,
        projectId,
      }
      const changed =
        String(existing.title ?? "") !== next.title ||
        String(existing.description ?? "") !== String(next.description ?? "") ||
        String(existing.externalUrl ?? "") !== next.externalUrl ||
        String(existing.status ?? "") !== next.status ||
        String(existing.key ?? "") !== next.key
      requirements[existingIndex] = next
      touched.push(next)
      if (changed) updated += 1
      else unchanged += 1
    }

    payload.requirements = requirements

    const touchedKeys = new Set(
      touched.map((item) => String(item.key ?? "")).filter((key) => /^\d+$/.test(key)),
    )
    const linkedCases = cases.filter((item) => {
      if (String(item.projectId ?? "") !== projectId) return false
      const ids = Array.isArray(item.requirementIds) ? item.requirementIds.map(String) : []
      return touched.some((req) => ids.includes(String(req.id ?? "")))
    }).length
    const linkedDefects = defects.filter((item) => {
      if (String(item.projectId ?? "") !== projectId) return false
      const externalId = String(item.externalId ?? "").trim()
      return Boolean(externalId && touchedKeys.has(externalId))
    }).length

    return {
      imported,
      updated,
      unchanged,
      linkedCases,
      linkedDefects,
      items: touched,
    }
  }

  private async readProject(organizationId: string, projectId: string) {
    const workspace = await this.prisma.workspaceState.findUnique({
      where: { organizationId },
      select: { payload: true },
    })
    const payload = workspace?.payload as WorkspacePayload | undefined
    const project = asRows(payload?.projects).find((item) => String(item.id ?? "") === projectId)
    if (!project) throw new NotFoundException("No encontramos ese proyecto en la organización.")
    return {
      id: projectId,
      azureBaseUrl: String(project.azureBaseUrl ?? "").trim() || undefined,
    }
  }
}
