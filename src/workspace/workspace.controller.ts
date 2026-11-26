import { Body, Controller, Get, Post, Put, Req, UseGuards } from "@nestjs/common"
import type { Request } from "express"
import { AuthGuard } from "../auth/auth.guard"
import type { AuthenticatedUser } from "../auth/auth.types"
import { WorkspaceService } from "./workspace.service"

@Controller("api/v1/workspace")
@UseGuards(AuthGuard)
export class WorkspaceController {
  constructor(private readonly workspace: WorkspaceService) {}

  @Get()
  read(@Req() request: Request & { user?: AuthenticatedUser }) {
    return this.workspace.read(request.user!)
  }

  @Post("import")
  import(@Req() request: Request & { user?: AuthenticatedUser }, @Body() body: { state?: unknown }) {
    return this.workspace.importFirstState(request.user!, body?.state)
  }

  @Put()
  save(@Req() request: Request & { user?: AuthenticatedUser }, @Body() body: { state?: unknown; expectedRevision?: number }) {
    return this.workspace.save(request.user!, body?.state, Number(body?.expectedRevision))
  }
}
