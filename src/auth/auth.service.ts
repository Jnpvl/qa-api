import { ConflictException, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common"
import { Prisma } from "@prisma/client"
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto"
import { promisify } from "node:util"
import { SignJWT, jwtVerify } from "jose"
import { PrismaService } from "../prisma.service"
import type { AuthenticatedUser } from "./auth.types"
import { ActivityService } from "../activity/activity.service"

const scrypt = promisify(scryptCallback)
const issuer = "qa-workspace-api"
const audience = "qa-workspace"
const userSelection = { id: true, email: true, name: true, organizationId: true, role: true, organization: { select: { name: true } } } as const

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService, private readonly activity: ActivityService) {}

  async register(input: { name: string; email: string; password: string; organizationName?: string; invitationToken?: string }) {
    const name = input.name.trim()
    const email = input.email.trim().toLowerCase()
    const organizationName = input.organizationName?.trim() || `Organización de ${name}`
    if (name.length < 2 || name.length > 100) throw new ConflictException("El nombre debe tener entre 2 y 100 caracteres.")
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254) throw new ConflictException("Escribe un correo válido.")
    if (input.password.length < 12 || input.password.length > 200) throw new ConflictException("La contraseña debe tener al menos 12 caracteres.")
    if (organizationName.length > 120) throw new ConflictException("El nombre de la organización no puede superar 120 caracteres.")

    try {
      const passwordHash = await hashPassword(input.password)
      let user
      if (input.invitationToken) {
        const invitation = await this.prisma.invitation.findUnique({
          where: { tokenHash: hashToken(input.invitationToken) },
          include: { organization: true },
        })
        if (!invitation || invitation.acceptedAt || invitation.expiresAt <= new Date()) {
          throw new ConflictException("La invitación no existe, ya se utilizó o venció.")
        }
        if (invitation.email.toLowerCase() !== email) throw new ConflictException("Usa el correo al que se envió la invitación.")
        user = await this.prisma.$transaction(async (tx) => {
          const claimed = await tx.invitation.updateMany({
            where: { id: invitation.id, acceptedAt: null, expiresAt: { gt: new Date() } },
            data: { acceptedAt: new Date() },
          })
          if (claimed.count !== 1) throw new ConflictException("La invitación ya fue utilizada o venció.")
          const joined = await tx.user.create({
            data: { name, email, passwordHash, organizationId: invitation.organizationId, role: invitation.role },
            select: userSelection,
          })
          await this.activity.record(tx, { organizationId: joined.organizationId, userId: joined.id, entityType: "member", entityId: joined.id, entityName: joined.name, action: "joined", details: ["aceptó una invitación"] })
          return joined
        })
      } else {
        user = await this.prisma.$transaction(async (tx) => {
          const created = await tx.user.create({
            data: { name, email, passwordHash, role: "owner", organization: { create: { name: organizationName } } },
            select: userSelection,
          })
          await this.activity.record(tx, { organizationId: created.organizationId, userId: created.id, entityType: "organization", entityId: created.organizationId, entityName: created.organization.name, action: "created", details: ["creó la organización"] })
          return created
        })
      }
      return this.issue(user)
    } catch (error) {
      if (error instanceof ConflictException) throw error
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("Ya existe una cuenta con ese correo.")
      }
      throw error
    }
  }

  async login(input: { email: string; password: string }) {
    const email = input.email.trim().toLowerCase()
    const user = await this.prisma.user.findUnique({ where: { email }, select: { ...userSelection, passwordHash: true } })
    if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
      throw new UnauthorizedException("El correo o la contraseña son incorrectos.")
    }
    return this.issue(user)
  }

  async verifyToken(token: string): Promise<AuthenticatedUser> {
    const { payload } = await jwtVerify(token, getSecret(), { issuer, audience, algorithms: ["HS256"] })
    const userId = String(payload.sub ?? "")
    if (!userId) throw new UnauthorizedException("La sesión no es válida.")
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: userSelection })
    if (!user) throw new UnauthorizedException("La cuenta ya no está activa.")
    return toAuthenticatedUser(user)
  }

  async organization(user: AuthenticatedUser) {
    requireOrganizationOwner(user)
    const organization = await this.prisma.organization.findUnique({
      where: { id: user.organizationId },
      select: {
        id: true,
        name: true,
        users: { select: { id: true, name: true, email: true, role: true, createdAt: true }, orderBy: { createdAt: "asc" } },
        invitations: {
          where: { acceptedAt: null, expiresAt: { gt: new Date() } },
          select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
          orderBy: { createdAt: "desc" },
        },
      },
    })
    if (!organization) throw new UnauthorizedException("No encontramos tu organización.")
    return organization
  }

  async organizationMembers(user: AuthenticatedUser) {
    return this.prisma.user.findMany({
      where: { organizationId: user.organizationId },
      select: { id: true, name: true, email: true, role: true },
      orderBy: { createdAt: "asc" },
    })
  }

  async renameOrganization(user: AuthenticatedUser, name: string) {
    requireOrganizationOwner(user)
    const normalized = name.trim()
    if (normalized.length < 2 || normalized.length > 120) throw new ConflictException("El nombre debe tener entre 2 y 120 caracteres.")
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.organization.update({ where: { id: user.organizationId }, data: { name: normalized }, select: { id: true, name: true } })
      await this.activity.record(tx, { organizationId: user.organizationId, userId: user.id, entityType: "organization", entityId: updated.id, entityName: updated.name, action: "updated", details: ["nombre"] })
      return updated
    })
  }

  async createInvitation(user: AuthenticatedUser, emailInput: string) {
    requireOrganizationOwner(user)
    const email = emailInput.trim().toLowerCase()
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254) throw new ConflictException("Escribe un correo válido.")
    const existing = await this.prisma.user.findUnique({ where: { email }, select: { organizationId: true } })
    if (existing) throw new ConflictException(existing.organizationId === user.organizationId ? "Esa persona ya pertenece a la organización." : "Ese correo ya tiene una cuenta en otra organización.")
    const token = randomBytes(32).toString("base64url")
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    const invitation = await this.prisma.$transaction(async (tx) => {
      const created = await tx.invitation.create({
        data: { organizationId: user.organizationId, email, tokenHash: hashToken(token), role: "member", invitedById: user.id, expiresAt },
        select: { id: true, email: true, expiresAt: true },
      })
      await this.activity.record(tx, { organizationId: user.organizationId, userId: user.id, entityType: "invitation", entityId: created.id, entityName: "Invitación", action: "created", details: ["generó una invitación"] })
      return created
    })
    return { ...invitation, token }
  }

  private async issue(user: { id: string; email: string; name: string; organizationId: string; role: string; organization: { name: string } }) {
    const token = await new SignJWT({ email: user.email, name: user.name, organizationId: user.organizationId, role: user.role })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime("12h")
      .sign(getSecret())
    return { accessToken: token, user: toAuthenticatedUser(user) }
  }
}

function toAuthenticatedUser(user: { id: string; email: string; name: string; organizationId: string; role: string; organization: { name: string } }): AuthenticatedUser {
  return { id: user.id, email: user.email, name: user.name, organizationId: user.organizationId, organizationName: user.organization.name, role: user.role }
}

function requireOrganizationOwner(user: AuthenticatedUser) {
  if (user.role !== "owner") throw new ForbiddenException("Solo el propietario puede ver o administrar la organización.")
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex")
}

function getSecret() {
  const secret = process.env.AUTH_JWT_SECRET
  if (!secret || secret.length < 32) throw new Error("AUTH_JWT_SECRET debe tener al menos 32 caracteres.")
  return new TextEncoder().encode(secret)
}

async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const derived = await scrypt(password, salt, 64) as Buffer
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`
}

async function verifyPassword(password: string, encoded: string) {
  const [scheme, saltHex, hashHex] = encoded.split("$")
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false
  const salt = Buffer.from(saltHex, "hex")
  const expected = Buffer.from(hashHex, "hex")
  const actual = await scrypt(password, salt, expected.length) as Buffer
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}
