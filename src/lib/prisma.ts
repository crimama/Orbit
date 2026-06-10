import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

const prismaClient = globalForPrisma.prisma ?? new PrismaClient();

// Enable WAL mode and busy_timeout for SQLite concurrency optimization
if (!globalForPrisma.prisma) {
  prismaClient
    .$executeRawUnsafe("PRAGMA journal_mode=WAL;")
    .then(() => {
      console.log("[Prisma] SQLite journal_mode set to WAL");
    })
    .catch((err) => {
      console.error("[Prisma] Failed to set SQLite journal_mode to WAL:", err);
    });

  prismaClient
    .$executeRawUnsafe("PRAGMA busy_timeout=5000;")
    .catch(() => {});

  // Centralized cache invalidation middleware
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (prismaClient as any).$use(async (params: any, next: any) => {
    const result = await next(params);

    const isRuleOrModeModel =
      params.model === "InterceptorRule" ||
      params.model === "InterceptorMode" ||
      params.model === "Config";

    const isWriteAction = [
      "create",
      "update",
      "delete",
      "createMany",
      "updateMany",
      "deleteMany",
      "upsert",
    ].includes(params.action);

    if (isRuleOrModeModel && isWriteAction) {
      import("@/server/pty/interceptor")
        .then(({ commandInterceptor }) => {
          commandInterceptor.invalidateCache();
          console.log("[Prisma Hook] Interceptor cache invalidated automatically");
        })
        .catch(() => {});
    }

    return result;
  });
}

export const prisma = prismaClient;

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
