import { Body, Controller, Get, Post, Put, Req, UseGuards } from "@nestjs/common"
import { IsEmail, IsString, MaxLength } from "class-validator"
import type { Request } from "express"
import { AuthGuard } from "../auth/auth.guard"
import { AuthService } from "../auth/auth.service"
import type { AuthenticatedUser } from "../auth/auth.types"

class UpdateOrganizationDto {
  @IsString() @MaxLength(120) name!: string
}

class CreateInvitationDto {
  @IsEmail() @MaxLength(254) email!: string
}

@Controller("api/v1/organization")
@UseGuards(AuthGuard)
export class OrganizationController {
  constructor(private readonly auth: AuthService) {}

  @Get("current")
  current(@Req() request: Request & { user?: AuthenticatedUser }) {
    return this.auth.organization(request.user!)
  }

  @Put("current")
  update(@Req() request: Request & { user?: AuthenticatedUser }, @Body() body: UpdateOrganizationDto) {
    return this.auth.renameOrganization(request.user!, body.name)
  }

  @Post("invitations")
  invite(@Req() request: Request & { user?: AuthenticatedUser }, @Body() body: CreateInvitationDto) {
    return this.auth.createInvitation(request.user!, body.email)
  }
}
