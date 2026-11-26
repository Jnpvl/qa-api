import { Module } from "@nestjs/common"
import { AuthModule } from "../auth/auth.module"
import { WorkspaceController } from "./workspace.controller"
import { WorkspaceService } from "./workspace.service"
import { ActivityController } from "../activity/activity.controller"
import { ActivityModule } from "../activity/activity.module"
import { ProjectMembersController } from "../projects/project-members.controller"
import { ProjectAccessService } from "../projects/project-access.service"

@Module({
  controllers: [WorkspaceController, ActivityController, ProjectMembersController],
  imports: [AuthModule, ActivityModule],
  providers: [WorkspaceService, ProjectAccessService],
})
export class WorkspaceModule {}
