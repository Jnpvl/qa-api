import { Controller, Get } from "@nestjs/common"
import { PrismaService } from "./prisma.service"

@Controller("health")
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async health() {
    await this.prisma.$queryRaw`SELECT 1`
    return { status: "ok", database: "connected" }
  }
}
