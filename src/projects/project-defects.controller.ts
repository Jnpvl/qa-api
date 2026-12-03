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
import { ProjectDefectsService } from "./project-defects.service"

@Controller("api/v1/projects/:projectId/defects")
@UseGuards(AuthGuard)
export class ProjectDefectsController {
  constructor(private readonly defects: ProjectDefectsService) {}

  @Get()
  list(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Query("status") status?: string,
  ) {
    return this.defects.list(request.user!, projectId, {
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
    return this.defects.create(request.user!, projectId, body, body.expectedRevision)
  }

  @Patch(":defectId")
  update(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Param("defectId") defectId: string,
    @Body() body: { item?: Record<string, unknown>; expectedRevision?: number } & Record<string, unknown>,
  ) {
    return this.defects.update(request.user!, projectId, defectId, body, body.expectedRevision)
  }

  @Delete(":defectId")
  remove(
    @Req() request: Request & { user?: AuthenticatedUser },
    @Param("projectId") projectId: string,
    @Param("defectId") defectId: string,
    @Body() body?: { expectedRevision?: number },
  ) {
    return this.defects.remove(request.user!, projectId, defectId, body?.expectedRevision)
  }
}
