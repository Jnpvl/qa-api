import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common"
import type { Request } from "express"
import { AuthService } from "./auth.service"
import type { AuthenticatedUser } from "./auth.types"

type AuthenticatedRequest = Request & { user?: AuthenticatedUser }

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
    const authorization = request.headers.authorization
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : ""
    if (!token) throw new UnauthorizedException("Falta el token de acceso.")

    try {
      request.user = await this.auth.verifyToken(token)
      return true
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error
      throw new UnauthorizedException("La sesión no es válida o expiró.")
    }
  }
}
