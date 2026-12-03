import { Module } from "@nestjs/common"
import { AuthModule } from "../auth/auth.module"
import { WorkspaceController } from "./workspace.controller"
import { WorkspaceService } from "./workspace.service"
import { ActivityController } from "../activity/activity.controller"
import { ActivityModule } from "../activity/activity.module"
import { ProjectMembersController } from "../projects/project-members.controller"
import { ProjectAccessService } from "../projects/project-access.service"
import { ProjectDefectsController } from "../projects/project-defects.controller"
import { ProjectDefectsService } from "../projects/project-defects.service"
import { ProjectCasesController } from "../projects/project-cases.controller"
import { ProjectCasesService } from "../projects/project-cases.service"
import { ProjectRunsController } from "../projects/project-runs.controller"
import { ProjectRunsService } from "../projects/project-runs.service"
import { ProjectDashboardController } from "../projects/project-dashboard.controller"
import { ProjectDashboardService } from "../projects/project-dashboard.service"
import { ProjectAzureController } from "../projects/project-azure.controller"
import { ProjectAzureService } from "../projects/project-azure.service"

@Module({
  controllers: [
    WorkspaceController,
    ActivityController,
    ProjectMembersController,
    ProjectDefectsController,
    ProjectCasesController,
    ProjectRunsController,
    ProjectDashboardController,
    ProjectAzureController,
  ],
  imports: [AuthModule, ActivityModule],
  providers: [
    WorkspaceService,
    ProjectAccessService,
    ProjectDefectsService,
    ProjectCasesService,
    ProjectRunsService,
    ProjectDashboardService,
    ProjectAzureService,
  ],
})
export class WorkspaceModule {}
