# QA API

Backend independiente del frontend de `qa`, construido con NestJS y PostgreSQL.

## Desarrollo local

La base `qa_workspace` se creó en el contenedor PostgreSQL local `global_postgres`, expuesto en `127.0.0.1:5433`. La conexión está configurada en `.env`, que no se versiona.

```bash
npm install
npm run db:generate
npm run db:deploy
npm run dev
```

La API escucha en `http://localhost:4000`. `GET /health` comprueba tanto la API como PostgreSQL.

El acceso es independiente de Azure. La API usa cuentas propias almacenadas en PostgreSQL, contraseñas con hash scrypt y sesiones JWT de 12 horas. Cada registro crea una organización aislada y su usuario propietario. Solo el propietario puede ver y administrar la organización o crear invitaciones de un solo uso, ligadas a un correo y con vencimiento de siete días. La invitación genera un enlace para compartir; el envío automático de correo aún no está configurado.

## Persistencia actual

El recurso `/api/v1/workspace` conserva el estado completo que genera el frontend actual, con una fila por organización. Cada solicitud usa el identificador de organización asociado a la sesión; una cuenta no puede leer ni modificar los datos de otra organización. Las escrituras usan un número de revisión para rechazar cambios concurrentes en vez de sobrescribirlos silenciosamente.

Los usuarios, organizaciones e invitaciones son entidades relacionales. El contenido QA sigue guardándose como un documento JSON por organización; la revisión detecta escrituras concurrentes, aunque la edición simultánea de campos distintos todavía no se fusiona.

### Lecturas ligeras (paginación por recurso)

Siguen leyendo el JSON org-scoped; el front de Casos y Defectos ya pagina contra estos endpoints.

- `GET /api/v1/projects/:projectId/defects?page=1&pageSize=50&status=abierto` → `{ items, total, page, pageSize, pageCount }`
- `GET /api/v1/projects/:projectId/cases?page=1&pageSize=50&suiteId&sprintId&status&priority&execution&tag&q&lastResult&sort&dir` → `{ items, total, page, pageSize, pageCount, progress }`. Cada ítem incluye `lastResult` (`status`, `at`, `runId`) o `null`. `progress` cuenta passed/failed/blocked/skipped/none sobre el filtro actual sin `lastResult`. `pageSize` se limita a 1…200.

### Azure DevOps (PAT + sync de requisitos)

El PAT se guarda cifrado (AES-256-GCM con clave derivada de `AUTH_JWT_SECRET`) en `ProjectAzureCredential`; nunca viaja de vuelta en claro. La URL base sigue en el JSON del proyecto (`azureBaseUrl`).

- `GET /api/v1/projects/:projectId/azure` → `{ hasPat, azureBaseUrl, lastSyncAt, lastSyncSummary, patScopesHint }`
- `PUT /api/v1/projects/:projectId/azure/pat` → body `{ pat }` o `{ clearPat: true }`
- `POST /api/v1/projects/:projectId/azure/sync/requirements` → importa/actualiza requisitos desde work items (User Story / PBI / Requirement / Feature / Epic). Respuesta: `{ imported, updated, unchanged, linkedCases, linkedDefects, fetched, items, revision }`

**Alcance del PAT requerido:** Work Items Read (`vso.work`).

Los defectos resueltos siguen bloqueados al cambiar estatus salvo `PATCH .../defects/:id` con `{ reopen: true }` (limpia `resolvedAt` y permite un estatus distinto de `resuelto`, por defecto `abierto`).

## Configuración de autenticación

Configura `DATABASE_URL`, `PORT`, `CORS_ORIGIN` y `AUTH_JWT_SECRET`. Genera un secreto aleatorio de al menos 32 caracteres para cada entorno y no lo incluyas en Git. `AUTH_JWT_SECRET` también cifra los PAT de Azure.
