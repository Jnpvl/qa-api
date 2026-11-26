import { Controller, Get, Query, Req, UseGuards } from "@nestjs/common"
import type { Request } from "express"
import { AuthGuard } from "../auth/auth.guard"
import type { AuthenticatedUser } from "../auth/auth.types"
import { ActivityService } from "./activity.service"

@Controller("api/v1/activity")
@UseGuards(AuthGuard)
export class ActivityController {
  constructor(private readonly activity: ActivityService) {}

  @Get()
  list(@Req() request: Request & { user?: AuthenticatedUser }, @Query("projectId") projectId?: string) {
    return this.activity.list(request.user!, projectId)
  }
}
