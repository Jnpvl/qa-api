import { ArrayMaxSize, IsArray, IsString, MaxLength } from "class-validator"
import { Body, Controller, Get, Param, Put, Req, UseGuards } from "@nestjs/common"
import type { Request } from "express"
import { AuthGuard } from "../auth/auth.guard"
import type { AuthenticatedUser } from "../auth/auth.types"
import { ProjectAccessService } from "./project-access.service"

class ProjectMembersDto {
  @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) @MaxLength(128, { each: true }) memberIds!: string[]
}

@Controller("api/v1/projects/:projectId/members")
@UseGuards(AuthGuard)
export class ProjectMembersController {
  constructor(private readonly access: ProjectAccessService) {}

  @Get()
  list(@Req() request: Request & { user?: AuthenticatedUser }, @Param("projectId") projectId: string) {
    return this.access.members(request.user!, projectId)
  }

  @Put()
  update(@Req() request: Request & { user?: AuthenticatedUser }, @Param("projectId") projectId: string, @Body() body: ProjectMembersDto) {
    return this.access.setMembers(request.user!, projectId, body.memberIds)
  }
}
