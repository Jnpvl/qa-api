import { Injectable } from "@nestjs/common"
import { PrismaService } from "../prisma.service"
import type { AuthenticatedUser } from "../auth/auth.types"
import { asRows, assertCanAccessProject, type WorkspacePayload } from "./workspace-mutator"

type ResultStatus = string

function summarizeResults(results: unknown) {
  const rows = Array.isArray(results) ? results : []
  const count = (status: ResultStatus) =>
    rows.filter((item) => String((item as { status?: unknown }).status ?? "") === status).length
  const total = rows.length
  const passed = count("passed")
  const failed = count("failed")
  const blocked = count("blocked")
  const skipped = count("skipped")
  const pending = count("pendiente")
  const done = total - pending
  const decided = passed + failed
  return {
    total,
    passed,
    failed,
    blocked,
    skipped,
    pending,
    done,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
    passRate: decided === 0 ? null : Math.round((passed / decided) * 100),
  }
}

function descendantIds(suites: Array<Record<string, unknown>>, rootId: string) {
  const ids = [rootId]
  const walk = (id: string) => {
    for (const child of suites.filter((suite) => String(suite.parentId ?? "") === id)) {
      const childId = String(child.id ?? "")
      if (!childId) continue
      ids.push(childId)
      walk(childId)
    }
  }
  walk(rootId)
  return ids
}

function planCaseIdSet(
  plan: Record<string, unknown>,
  cases: Array<Record<string, unknown>>,
  suites: Array<Record<string, unknown>>,
) {
  const projectId = String(plan.projectId ?? "")
  const active = cases.filter(
    (item) => String(item.projectId ?? "") === projectId && String(item.status ?? "") !== "obsoleto",
  )
  const allowedIds = new Set(active.map((item) => String(item.id ?? "")))
  const ids = new Set(
    (Array.isArray(plan.caseIds) ? plan.caseIds : [])
      .map((id) => String(id))
      .filter((id) => allowedIds.has(id)),
  )
  const projectSuites = suites.filter((item) => String(item.projectId ?? "") === projectId)
  for (const suiteId of Array.isArray(plan.suiteIds) ? plan.suiteIds.map(String) : []) {
    const allowed = new Set(descendantIds(projectSuites, suiteId))
    for (const item of active) {
      if (allowed.has(String(item.suiteId ?? ""))) ids.add(String(item.id ?? ""))
    }
  }
  return ids
}

function caseCode(key: string, number: number, idPrefix?: string, customId?: string) {
  if (customId?.trim()) return customId.trim()
  return `${idPrefix?.trim() || key}-${String(number).padStart(3, "0")}`
}

@Injectable()
export class ProjectDashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async get(
    user: AuthenticatedUser,
    projectId: string,
    query: { sprintId?: string; planId?: string; assigneeId?: string },
  ) {
    await assertCanAccessProject(this.prisma, user, projectId)

    const workspace = await this.prisma.workspaceState.findUnique({
      where: { organizationId: user.organizationId },
      select: { payload: true },
    })
    const payload = (workspace?.payload ?? {}) as WorkspacePayload
    const project = asRows(payload.projects).find((item) => String(item.id ?? "") === projectId)
    const projectKey = String(project?.key ?? "QA")
    const suites = asRows(payload.suites).filter((item) => String(item.projectId ?? "") === projectId)
    const plans = asRows(payload.plans).filter((item) => String(item.projectId ?? "") === projectId)
    const sprintId = query.sprintId?.trim()
    const planId = query.planId?.trim()
    const assigneeId = query.assigneeId?.trim()

    const selectedPlan = planId && planId !== "todos" ? plans.find((item) => String(item.id ?? "") === planId) : null
    const planIds = selectedPlan ? planCaseIdSet(selectedPlan, asRows(payload.cases), suites) : null

    let cases = asRows(payload.cases).filter((item) => String(item.projectId ?? "") === projectId)
    if (planIds) cases = cases.filter((item) => planIds.has(String(item.id ?? "")))
    if (sprintId && sprintId !== "todos") {
      cases = cases.filter((item) => {
        const ids = Array.isArray(item.sprintIds) ? item.sprintIds.map(String) : []
        return ids.includes(sprintId)
      })
    }

    let runs = asRows(payload.runs).filter((item) => String(item.projectId ?? "") === projectId)
    if (sprintId && sprintId !== "todos") {
      runs = runs.filter((item) => String(item.sprintId ?? "") === sprintId)
    }
    if (planId && planId !== "todos") {
      runs = runs.filter((item) => String(item.planId ?? "") === planId)
    }
    if (assigneeId && assigneeId !== "todos") {
      runs = runs.filter((item) => {
        if (String(item.assigneeId ?? "") === assigneeId) return true
        const results = Array.isArray(item.results) ? item.results : []
        return results.some((result) => String((result as { assigneeId?: unknown }).assigneeId ?? "") === assigneeId)
      })
    }
    runs = [...runs].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")))

    const caseIdSet = new Set(cases.map((item) => String(item.id ?? "")))
    const latest = new Map<string, string>()
    for (const run of runs) {
      const results = Array.isArray(run.results) ? run.results : []
      for (const result of results) {
        if (!result || typeof result !== "object") continue
        const row = result as Record<string, unknown>
        const caseId = String(row.caseId ?? "")
        const status = String(row.status ?? "")
        if (!caseIdSet.has(caseId) || status === "pendiente") continue
        latest.set(caseId, status)
      }
    }

    let passed = 0
    let failed = 0
    let blocked = 0
    let skipped = 0
    for (const status of latest.values()) {
      if (status === "passed") passed += 1
      else if (status === "failed") failed += 1
      else if (status === "blocked") blocked += 1
      else if (status === "skipped") skipped += 1
    }
    const decided = passed + failed
    const coverage = {
      assigned: cases.length,
      withResult: latest.size,
      passed,
      failed,
      blocked,
      skipped,
      passRate: decided === 0 ? null : Math.round((passed / decided) * 100),
    }

    const executionMix = {
      manual: cases.filter((item) => String(item.executionType ?? "") === "manual").length,
      automatizado: cases.filter((item) => String(item.executionType ?? "") === "automatizado").length,
      ambos: cases.filter((item) => String(item.executionType ?? "") === "ambos").length,
      total: cases.length,
    }

    const fails = new Map<string, number>()
    const passes = new Map<string, number>()
    const failureLatest = new Map<string, string>()
    for (const run of runs) {
      const results = Array.isArray(run.results) ? run.results : []
      for (const result of results) {
        if (!result || typeof result !== "object") continue
        const row = result as Record<string, unknown>
        const caseId = String(row.caseId ?? "")
        const status = String(row.status ?? "")
        if (!caseId) continue
        if (status === "failed") fails.set(caseId, (fails.get(caseId) ?? 0) + 1)
        if (status === "passed") passes.set(caseId, (passes.get(caseId) ?? 0) + 1)
        if (status !== "pendiente") failureLatest.set(caseId, status)
      }
    }

    const caseById = new Map(cases.map((item) => [String(item.id ?? ""), item]))
    const failures = [...fails.entries()]
      .map(([caseId, failCount]) => {
        const testCase = caseById.get(caseId) ?? asRows(payload.cases).find((item) => String(item.id ?? "") === caseId)
        if (!testCase) return null
        return {
          caseId,
          failCount,
          passCount: passes.get(caseId) ?? 0,
          latest: failureLatest.get(caseId) ?? "pendiente",
          code: caseCode(
            projectKey,
            Number(testCase.number ?? 0),
            testCase.idPrefix ? String(testCase.idPrefix) : undefined,
            testCase.customId ? String(testCase.customId) : undefined,
          ),
          title: String(testCase.title ?? ""),
        }
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row))
      .sort((a, b) => b.failCount - a.failCount || a.caseId.localeCompare(b.caseId))
      .slice(0, 25)

    const runSummaries = runs.map((run) => {
      const stats = summarizeResults(run.results)
      return {
        id: String(run.id ?? ""),
        name: String(run.name ?? ""),
        status: String(run.status ?? ""),
        createdAt: String(run.createdAt ?? ""),
        closedAt: run.closedAt ? String(run.closedAt) : null,
        sprintId: run.sprintId ? String(run.sprintId) : null,
        planId: run.planId ? String(run.planId) : null,
        assigneeId: run.assigneeId ? String(run.assigneeId) : null,
        stats,
      }
    })

    return {
      coverage,
      executionMix,
      failures,
      runs: runSummaries,
      filters: {
        sprintId: sprintId && sprintId !== "todos" ? sprintId : "todos",
        planId: planId && planId !== "todos" ? planId : "todos",
        assigneeId: assigneeId && assigneeId !== "todos" ? assigneeId : "todos",
      },
    }
  }
}
