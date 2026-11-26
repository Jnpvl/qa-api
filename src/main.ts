import "dotenv/config"
import "reflect-metadata"
import { ValidationPipe } from "@nestjs/common"
import { NestFactory } from "@nestjs/core"
import { AppModule } from "./app.module"

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false })
  const express = require("express")
  app.use(express.json({ limit: "10mb" }))
  app.use(express.urlencoded({ extended: true, limit: "10mb" }))
  app.enableCors({
    origin: (process.env.CORS_ORIGIN ?? "http://localhost:3000").split(",").map((item) => item.trim()),
    methods: ["GET", "POST", "PUT", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }))
  app.enableShutdownHooks()
  const port = Number(process.env.PORT ?? 4000)
  const host = process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1"
  await app.listen(port, host)
  console.log(`QA API listening on port ${port}`)
}

void bootstrap()
