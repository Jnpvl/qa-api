import { Body, Controller, Get, Post, Req, UseGuards } from "@nestjs/common"
import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from "class-validator"
import type { Request } from "express"
import { AuthGuard } from "./auth.guard"
import { AuthService } from "./auth.service"
import type { AuthenticatedUser } from "./auth.types"

class RegisterDto {
  @IsString() @MinLength(2) @MaxLength(100) name!: string
  @IsEmail() @MaxLength(254) email!: string
  @IsString() @MinLength(12) @MaxLength(200) password!: string
  @IsOptional() @IsString() @MaxLength(120) organizationName?: string
  @IsOptional() @IsString() @MaxLength(200) invitationToken?: string
}

class LoginDto {
  @IsEmail() @MaxLength(254) email!: string
  @IsString() @MinLength(1) @MaxLength(200) password!: string
}

@Controller("api/v1/auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("register")
  register(@Body() body: RegisterDto) { return this.auth.register(body) }

  @Post("login")
  login(@Body() body: LoginDto) { return this.auth.login(body) }

  @Get("me")
  @UseGuards(AuthGuard)
  me(@Req() request: Request & { user?: AuthenticatedUser }) { return request.user }
}
