import { Module } from "@nestjs/common"
import { PrismaModule } from "../prisma.module"
import { AuthController } from "./auth.controller"
import { AuthService } from "./auth.service"
import { AuthGuard } from "./auth.guard"
import { ActivityModule } from "../activity/activity.module"

@Module({ imports: [PrismaModule, ActivityModule], controllers: [AuthController], providers: [AuthService, AuthGuard], exports: [AuthService, AuthGuard] })
export class AuthModule {}
