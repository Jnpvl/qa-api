import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common"
import { PrismaService } from "../prisma.service"
import { ActivityService } from "../activity/activity.service"
import type { AuthenticatedUser } from "../auth/auth.types"

@Injectable()
export class ProjectAccessService {
  constructor(private readonly prisma: PrismaService, private readonly activity: ActivityService) {}

  async members(user: AuthenticatedUser, projectId: string) {
    await this.assertProject(user.organizationId, projectId)
    const assignments = await this.prisma.projectMembership.findMany({
      where: { organizationId: user.organizationId, projectId },
      include: { user: { select: { id: true, name: true, role: true } } },
      orderBy: { createdAt: "asc" },
    })
    if (user.role === "owner") {
      const organizationMembers = await this.prisma.user.findMany({
        where: { organizationId: user.organizationId },
        select: { id: true, name: true, email: true, role: true },
        orderBy: { createdAt: "asc" },
      })
      return { canManage: true, members: organizationMembers, assignedIds: assignments.map((item) => item.userId) }
    }
    if (!assignments.some((item) => item.userId === user.id)) throw new ForbiddenException("No tienes acceso a este proyecto.")
    return {
      canManage: false,
      members: assignments.map((item) => ({ id: item.user.id, name: item.user.name, role: item.user.role })),
      assignedIds: assignments.map((item) => item.userId),
    }
  }

  async setMembers(user: AuthenticatedUser, projectId: string, memberIds: string[]) {
    if (user.role !== "owner") throw new ForbiddenException("Solo el propietario puede asignar personas a proyectos.")
    await this.assertProject(user.organizationId, projectId)
    const uniqueIds = [...new Set(memberIds)]
    const users = await this.prisma.user.findMany({
      where: { organizationId: user.organizationId, id: { in: uniqueIds } },
      select: { id: true, name: true },
    })
    if (users.length !== uniqueIds.length) throw new ConflictException("Solo puedes asignar miembros de tu organización.")

    await this.prisma.$transaction(async (tx) => {
      const current = await tx.projectMembership.findMany({ where: { organizationId: user.organizationId, projectId }, select: { userId: true } })
      const currentIds = new Set(current.map((item) => item.userId))
      const nextIds = new Set(uniqueIds)
      const added = users.filter((item) => !currentIds.has(item.id))
      const removed = await tx.user.findMany({ where: { id: { in: [...currentIds].filter((id) => !nextIds.has(id)) }, organizationId: user.organizationId }, select: { id: true, name: true } })

      if (removed.length) {
        await tx.projectMembership.deleteMany({ where: { organizationId: user.organizationId, projectId, userId: { in: removed.map((item) => item.id) } } })
      }
      if (added.length) {
        await tx.projectMembership.createMany({ data: added.map((item) => ({ organizationId: user.organizationId, projectId, userId: item.id, assignedById: user.id })), skipDuplicates: true })
      }
      for (const member of added) {
        await this.activity.record(tx, { organizationId: user.organizationId, userId: user.id, projectId, entityType: "project_member", entityId: member.id, entityName: member.name, action: "assigned", details: ["asignó al proyecto"] })
      }
      for (const member of removed) {
        await this.activity.record(tx, { organizationId: user.organizationId, userId: user.id, projectId, entityType: "project_member", entityId: member.id, entityName: member.name, action: "unassigned", details: ["quitó la asignación al proyecto"] })
      }
    })
    return this.members(user, projectId)
  }

  private async assertProject(organizationId: string, projectId: string) {
    const workspace = await this.prisma.workspaceState.findUnique({ where: { organizationId }, select: { payload: true } })
    const payload = workspace?.payload as { projects?: Array<{ id?: unknown }> } | undefined
    if (!payload?.projects?.some((project) => project.id === projectId)) throw new NotFoundException("No encontramos ese proyecto en la organización.")
  }
}
