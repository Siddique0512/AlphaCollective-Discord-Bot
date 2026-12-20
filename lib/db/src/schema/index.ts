// Export your models here. Add one export per file
// export * from "./posts";
//
// Each model/table should ideally be split into different files.
// Each model/table should define a Drizzle table, insert schema, and types:
//
//   import { pgTable, text, serial } from "drizzle-orm/pg-core";
//   import { createInsertSchema } from "drizzle-zod";
//   import { z } from "zod/v4";
//
//   export const postsTable = pgTable("posts", {
//     id: serial("id").primaryKey(),
//     title: text("title").notNull(),
//   });
//
//   export const insertPostSchema = createInsertSchema(postsTable).omit({ id: true });
//   export type InsertPost = z.infer<typeof insertPostSchema>;
//   export type Post = typeof postsTable.$inferSelect;

export * from "./alpha-balances";
export * from "./alpha-balance-transactions";
export * from "./alpha-auctions";
export * from "./alpha-raids";
export * from "./alpha-mint-alerts";
export * from "./alpha-mint-quality";
export * from "./alpha-chat-rewards";
export * from "./alpha-tessera-daily-mints";
export * from "./alpha-marketplace";
export * from "./alpha-collect-wallets";
export * from "./alpha-collabs";
export * from "./alpha-collab-targets";
export * from "./alpha-linked-accounts";
