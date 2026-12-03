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
import { ProjectCasesService } from "./project-cases.service"

@Controller("api/v1/projects/:projectId/cases")
@UseGuards(AuthGuard)
export class ProjectCasesController {
  constructor(private readonly cases: ProjectCasesService) {}

  @Get()
  list(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Query("suiteId") suiteId?: string,
    @Query("sprintId") sprintId?: string,
    @Query("status") status?: string,
    @Query("priority") priority?: string,
    @Query("execution") execution?: string,
    @Query("tag") tag?: string,
    @Query("q") q?: string,
    @Query("lastResult") lastResult?: string,
    @Query("sort") sort?: string,
    @Query("dir") dir?: string,
  ) {
    return this.cases.list(request.user!, projectId, {
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
      suiteId,
      sprintId,
      status,
      priority,
      execution,
      tag,
      q,
      lastResult,
      sort,
      dir,
    })
  }

  @Post()
  create(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Body() body: { item?: Record<string, unknown>; expectedRevision?: number } & Record<string, unknown>,
  ) {
    return this.cases.create(request.user!, projectId, body, body.expectedRevision)
  }

  @Post("bulk-delete")
  bulkDelete(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Body() body: { ids?: string[]; expectedRevision?: number },
  ) {
    return this.cases.removeMany(request.user!, projectId, body.ids ?? [], body.expectedRevision)
  }

  @Get(":caseId")
  getOne(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Param("caseId") caseId: string,
  ) {
    return this.cases.getOne(request.user!, projectId, caseId)
  }

  @Patch(":caseId")
  update(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Param("caseId") caseId: string,
    @Body() body: { item?: Record<string, unknown>; expectedRevision?: number } & Record<string, unknown>,
  ) {
    return this.cases.update(request.user!, projectId, caseId, body, body.expectedRevision)
  }

  @Delete(":caseId")
  remove(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Param("caseId") caseId: string,
    @Body() body?: { expectedRevision?: number },
  ) {
    return this.cases.remove(request.user!, projectId, caseId, body?.expectedRevision)
  }
}
