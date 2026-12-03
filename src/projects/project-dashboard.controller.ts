import { Controller, Get, Param, Query, Req, UseGuards } from "@nestjs/common"
import type { Request } from "express"
import { AuthGuard } from "../auth/auth.guard"
import type { AuthenticatedUser } from "../auth/auth.types"
import { ProjectDashboardService } from "./project-dashboard.service"

@Controller("api/v1/projects/:projectId/dashboard")
@UseGuards(AuthGuard)
export class ProjectDashboardController {
  constructor(private readonly dashboard: ProjectDashboardService) {}

  @Get()
  get(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Query("sprintId") sprintId?: string,
    @Query("planId") planId?: string,
    @Query("assigneeId") assigneeId?: string,
  ) {
    return this.dashboard.get(request.user!, projectId, { sprintId, planId, assigneeId })
  }
}
