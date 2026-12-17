import { PROJECT_STATUSES } from "../config/constants.js";
import { prisma } from "../config/prisma.js";

export async function getDashboardStats() {
  const [grouped, archived, recent] = await Promise.all([
    prisma.project.groupBy({ by: ["status"], where: { archivedAt: null }, _count: { _all: true } }),
    prisma.project.count({ where: { archivedAt: { not: null } } }),
    prisma.project.findMany({
      where: { archivedAt: null },
      orderBy: { updatedAt: "desc" },
      take: 5,
    }),
  ]);
  const byStatus = Object.fromEntries(PROJECT_STATUSES.map((s) => [s, 0])) as Record<string, number>;
  for (const g of grouped) byStatus[g.status] = g._count._all;
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
  return { total, archived, byStatus, recent };
}
