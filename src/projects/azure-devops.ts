/** Parse `https://dev.azure.com/{org}/{project}` (optional `/_workitems/edit`). */
export function parseAzureProjectBaseUrl(raw: string | undefined): {
  organization: string
  project: string
  baseUrl: string
} | null {
  const value = String(raw ?? "").trim().replace(/\/+$/, "")
  if (!value || !/^https?:\/\//i.test(value)) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  const parts = url.pathname.split("/").filter(Boolean)
  if (host === "dev.azure.com") {
    const organization = parts[0]
    const project = parts[1]
    if (!organization || !project) return null
    return {
      organization: decodeURIComponent(organization),
      project: decodeURIComponent(project),
      baseUrl: `${url.protocol}//${url.host}/${organization}/${project}`,
    }
  }
  // https://{org}.visualstudio.com/{project}
  if (host.endsWith(".visualstudio.com")) {
    const organization = host.replace(/\.visualstudio\.com$/i, "")
    const project = parts[0]
    if (!organization || !project) return null
    return {
      organization,
      project: decodeURIComponent(project),
      baseUrl: `${url.protocol}//${url.host}/${project}`,
    }
  }
  return null
}

export function azureWorkItemEditUrl(baseUrl: string, id: number | string) {
  const base = baseUrl.replace(/\/+$/, "").replace(/\/_workitems\/edit$/i, "")
  return `${base}/_workitems/edit/${id}`
}

export function stripHtml(value: string) {
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\s+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim()
}

export type RequirementStatus = "propuesto" | "activo" | "completado" | "cancelado"

export function mapAzureStateToRequirementStatus(state: string | undefined): RequirementStatus {
  const value = String(state ?? "").trim().toLowerCase()
  if (!value) return "activo"
  if (/(removed|cut|deleted)/.test(value)) return "cancelado"
  if (/(done|closed|completed|resolved|shipped)/.test(value)) return "completado"
  if (/(new|proposed|to do|todo|approved)/.test(value)) return "propuesto"
  return "activo"
}

/** Work item types treated as requisitos (not bugs/tasks). */
export const REQUIREMENT_WIQL_TYPES = [
  "User Story",
  "Product Backlog Item",
  "Requirement",
  "Feature",
  "Epic",
  "Historia de usuario",
  "Elemento de backlog del producto",
  "Requisito",
  "Característica",
]

export function buildRequirementsWiql() {
  const types = REQUIREMENT_WIQL_TYPES.map((type) => `'${type.replace(/'/g, "''")}'`).join(", ")
  return `Select [System.Id] From WorkItems Where [System.TeamProject] = @project AND [System.WorkItemType] IN (${types}) Order By [System.ChangedDate] Desc`
}

export type AzureWorkItem = {
  id: number
  fields: Record<string, unknown>
}

export async function fetchAzureRequirementWorkItems(input: {
  organization: string
  project: string
  pat: string
  apiFetch?: typeof fetch
}): Promise<AzureWorkItem[]> {
  const apiFetch = input.apiFetch ?? fetch
  const auth = Buffer.from(`:${input.pat}`).toString("base64")
  const headers = {
    Authorization: `Basic ${auth}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  }
  const org = encodeURIComponent(input.organization)
  const project = encodeURIComponent(input.project)
  const wiqlUrl = `https://dev.azure.com/${org}/${project}/_apis/wit/wiql?api-version=7.1`
  const wiqlResponse = await apiFetch(wiqlUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ query: buildRequirementsWiql() }),
  })
  const wiqlBody = await readAzureJson<{ workItems?: Array<{ id?: number }> }>(wiqlResponse)
  const ids = (wiqlBody.workItems ?? [])
    .map((item) => Number(item.id))
    .filter((id) => Number.isFinite(id) && id > 0)
  if (!ids.length) return []

  const items: AzureWorkItem[] = []
  const chunkSize = 200
  for (let offset = 0; offset < ids.length; offset += chunkSize) {
    const chunk = ids.slice(offset, offset + chunkSize)
    const batchUrl = `https://dev.azure.com/${org}/${project}/_apis/wit/workitems?ids=${chunk.join(",")}&fields=System.Id,System.Title,System.Description,System.State,System.WorkItemType,System.ChangedDate&api-version=7.1`
    const batchResponse = await apiFetch(batchUrl, { method: "GET", headers })
    const batchBody = await readAzureJson<{ value?: AzureWorkItem[] }>(batchResponse)
    items.push(...(batchBody.value ?? []))
  }
  return items
}

async function readAzureJson<T>(response: Response): Promise<T> {
  const text = await response.text().catch(() => "")
  if (!response.ok) throw new Error(azureHttpError(response.status, text))
  if (!text.trim()) throw new Error(azureHttpError(response.status, "respuesta vacía"))
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(azureHttpError(response.status, text))
  }
}

function azureHttpError(status: number, body: string) {
  if (status === 401 || status === 403) {
    return "Azure rechazó el PAT. Revisa el token y el alcance Work Items (Read)."
  }
  if (status === 404) {
    return "No encontramos el proyecto en Azure. Revisa la URL base del proyecto."
  }
  const trimmed = body.trim()
  if (/<!DOCTYPE|<html/i.test(trimmed)) {
    return status >= 400
      ? `Azure respondió ${status} (HTML). Revisa URL base, PAT y alcance Work Items (Read).`
      : "Azure devolvió HTML en lugar de JSON. Revisa URL base, PAT y alcance Work Items (Read)."
  }
  const snippet = trimmed.slice(0, 240)
  return snippet ? `Azure respondió ${status}: ${snippet}` : `Azure respondió ${status}.`
}
