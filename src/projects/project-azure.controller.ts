import { Body, Controller, Get, Param, Post, Put, Req, UseGuards } from "@nestjs/common"
import type { Request } from "express"
import { AuthGuard } from "../auth/auth.guard"
import type { AuthenticatedUser } from "../auth/auth.types"
import { ProjectAzureService } from "./project-azure.service"

@Controller("api/v1/projects/:projectId/azure")
@UseGuards(AuthGuard)
export class ProjectAzureController {
  constructor(private readonly azure: ProjectAzureService) {}

  @Get()
  status(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
  ) {
    return this.azure.status(request.user!, projectId)
  }

  @Put("pat")
  savePat(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Body() body: { pat?: string; clearPat?: boolean },
  ) {
    return this.azure.savePat(request.user!, projectId, body ?? {})
  }

  @Post("sync/requirements")
  syncRequirements(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Body() body?: { expectedRevision?: number },
  ) {
    return this.azure.syncRequirements(request.user!, projectId, body?.expectedRevision)
  }
}
