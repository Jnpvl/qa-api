import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common"
import type { Request } from "express"
import { AuthGuard } from "../auth/auth.guard"
import type { AuthenticatedUser } from "../auth/auth.types"
import { ProjectRunsService } from "./project-runs.service"

@Controller("api/v1/projects/:projectId/runs")
@UseGuards(AuthGuard)
export class ProjectRunsController {
  constructor(private readonly runs: ProjectRunsService) {}

  @Get()
  list(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Query("status") status?: string,
  ) {
    return this.runs.list(request.user!, projectId, {
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
      status,
    })
  }

  @Post()
  create(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Body() body: { item?: Record<string, unknown>; expectedRevision?: number } & Record<string, unknown>,
  ) {
    return this.runs.create(request.user!, projectId, body, body.expectedRevision)
  }

  @Get(":runId")
  getOne(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Param("runId") runId: string,
  ) {
    return this.runs.getOne(request.user!, projectId, runId)
  }

  @Patch(":runId")
  update(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Param("runId") runId: string,
    @Body() body: { item?: Record<string, unknown>; expectedRevision?: number } & Record<string, unknown>,
  ) {
    return this.runs.update(request.user!, projectId, runId, body, body.expectedRevision)
  }

  @Patch(":runId/results/:caseId")
  patchResult(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Param("runId") runId: string,
    @Param("caseId") caseId: string,
    @Body() body: { result?: Record<string, unknown>; expectedRevision?: number } & Record<string, unknown>,
  ) {
    return this.runs.patchResult(request.user!, projectId, runId, caseId, body, body.expectedRevision)
  }

  @Delete(":runId")
  remove(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Param("runId") runId: string,
    @Body() body?: { expectedRevision?: number },
  ) {
    return this.runs.remove(request.user!, projectId, runId, body?.expectedRevision)
  }
}
