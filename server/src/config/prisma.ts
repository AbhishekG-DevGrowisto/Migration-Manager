import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../generated/prisma/client.js";
import { DATABASE_FILE } from "./paths.js";

const adapter = new PrismaBetterSqlite3({ url: `file:${DATABASE_FILE.replace(/\\/g, "/")}` });

export const prisma = new PrismaClient({ adapter });
