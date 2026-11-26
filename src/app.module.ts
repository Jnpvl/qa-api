import { Module } from "@nestjs/common"
import { AppController } from "./app.controller"
import { PrismaModule } from "./prisma.module"
import { WorkspaceModule } from "./workspace/workspace.module"
import { AuthModule } from "./auth/auth.module"
import { OrganizationModule } from "./organization/organization.module"

@Module({
  imports: [PrismaModule, AuthModule, OrganizationModule, WorkspaceModule],
  controllers: [AppController],
})
export class AppModule {}
