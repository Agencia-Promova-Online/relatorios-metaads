import { boolean, index, int, mysqlEnum, mysqlTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export const metaApiSettings = mysqlTable("meta_api_settings", {
  id: int("id").primaryKey(),
  encryptedAccessToken: text("encryptedAccessToken"),
  appId: varchar("appId", { length: 64 }),
  encryptedAppSecret: text("encryptedAppSecret"),
  tokenLast4: varchar("tokenLast4", { length: 8 }),
  updatedByOpenId: varchar("updatedByOpenId", { length: 64 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export const shareLinks = mysqlTable("share_links", {
  id: int("id").autoincrement().primaryKey(),
  token: varchar("token", { length: 96 }).notNull().unique(),
  name: varchar("name", { length: 160 }).notNull(),
  accountIds: text("accountIds").notNull(),
  period: mysqlEnum("period", ["last_7d", "last_30d", "last_90d", "this_month", "custom"]).default("last_30d").notNull(),
  customSince: varchar("customSince", { length: 10 }),
  customUntil: varchar("customUntil", { length: 10 }),
  settings: text("settings").notNull(),
  createdByOpenId: varchar("createdByOpenId", { length: 64 }).notNull(),
  expiresAt: timestamp("expiresAt"),
  revokedAt: timestamp("revokedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  lastViewedAt: timestamp("lastViewedAt"),
});

export const metaLeadStates = mysqlTable("meta_lead_oauth_states", {
  id: int("id").autoincrement().primaryKey(),
  stateHash: varchar("stateHash", { length: 64 }).notNull().unique(),
  ownerOpenId: varchar("ownerOpenId", { length: 64 }).notNull(),
  redirectUri: varchar("redirectUri", { length: 512 }).notNull(),
  expiresAt: timestamp("expiresAt").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const metaLeadAccounts = mysqlTable("meta_lead_accounts", {
  id: int("id").autoincrement().primaryKey(),
  ownerOpenId: varchar("ownerOpenId", { length: 64 }).notNull(),
  accountId: varchar("accountId", { length: 64 }).notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  accountStatus: int("accountStatus"),
  currency: varchar("currency", { length: 8 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [uniqueIndex("meta_lead_accounts_owner_account_unique").on(table.ownerOpenId, table.accountId)]);

export const metaLeadPages = mysqlTable("meta_lead_pages", {
  id: int("id").autoincrement().primaryKey(),
  ownerOpenId: varchar("ownerOpenId", { length: 64 }).notNull(),
  pageId: varchar("pageId", { length: 64 }).notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  encryptedAccessToken: text("encryptedAccessToken").notNull(),
  tokenLast4: varchar("tokenLast4", { length: 8 }).notNull(),
  tasks: text("tasks"),
  webhookSubscribed: boolean("webhookSubscribed").default(false).notNull(),
  lastError: text("lastError"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [uniqueIndex("meta_lead_pages_owner_page_unique").on(table.ownerOpenId, table.pageId)]);

export const metaLeadForms = mysqlTable("meta_lead_forms", {
  id: int("id").autoincrement().primaryKey(),
  ownerOpenId: varchar("ownerOpenId", { length: 64 }).notNull(),
  pageId: varchar("pageId", { length: 64 }).notNull(),
  formId: varchar("formId", { length: 64 }).notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  status: varchar("status", { length: 32 }),
  fields: text("fields"),
  lastSyncedAt: timestamp("lastSyncedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [uniqueIndex("meta_lead_forms_owner_form_unique").on(table.ownerOpenId, table.formId)]);

export const metaLeads = mysqlTable("meta_leads", {
  id: int("id").autoincrement().primaryKey(),
  ownerOpenId: varchar("ownerOpenId", { length: 64 }).notNull(),
  metaLeadId: varchar("metaLeadId", { length: 128 }).notNull(),
  pageId: varchar("pageId", { length: 64 }).notNull(),
  formId: varchar("formId", { length: 64 }).notNull(),
  adId: varchar("adId", { length: 64 }),
  adgroupId: varchar("adgroupId", { length: 64 }),
  encryptedFieldData: text("encryptedFieldData").notNull(),
  contactKey: varchar("contactKey", { length: 64 }),
  metaCreatedAt: timestamp("metaCreatedAt").notNull(),
  receivedAt: timestamp("receivedAt").defaultNow().notNull(),
  status: mysqlEnum("status", ["new", "contacted", "qualified", "converted", "lost"]).default("new").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [uniqueIndex("meta_leads_owner_meta_lead_unique").on(table.ownerOpenId, table.metaLeadId)]);

export const metaLeadEvents = mysqlTable("meta_lead_events", {
  id: int("id").autoincrement().primaryKey(),
  ownerOpenId: varchar("ownerOpenId", { length: 64 }).notNull(),
  leadId: int("leadId").notNull(),
  eventType: mysqlEnum("eventType", ["received", "opened", "status_changed", "conversion"]).notNull(),
  details: text("details"),
  sourceMetaLeadId: varchar("sourceMetaLeadId", { length: 128 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => [uniqueIndex("meta_lead_events_owner_source_unique").on(table.ownerOpenId, table.sourceMetaLeadId), index("meta_lead_events_owner_lead_idx").on(table.ownerOpenId, table.leadId)]);

export const metaLeadCustomFields = mysqlTable("meta_lead_custom_fields", {
  id: int("id").autoincrement().primaryKey(),
  ownerOpenId: varchar("ownerOpenId", { length: 64 }).notNull(),
  label: varchar("label", { length: 120 }).notNull(),
  fieldKey: varchar("fieldKey", { length: 120 }).notNull(),
  fieldType: mysqlEnum("fieldType", ["text", "email", "phone", "date", "number"]).default("text").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => [uniqueIndex("meta_lead_custom_fields_owner_key_unique").on(table.ownerOpenId, table.fieldKey)]);

export const metaLeadFieldMappings = mysqlTable("meta_lead_field_mappings", {
  id: int("id").autoincrement().primaryKey(),
  ownerOpenId: varchar("ownerOpenId", { length: 64 }).notNull(),
  formId: varchar("formId", { length: 64 }).notNull(),
  metaFieldKey: varchar("metaFieldKey", { length: 120 }).notNull(),
  customFieldId: int("customFieldId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [uniqueIndex("meta_lead_field_mapping_unique").on(table.ownerOpenId, table.formId, table.metaFieldKey)]);

export const metaLeadSettings = mysqlTable("meta_lead_settings", {
  id: int("id").primaryKey(),
  encryptedVerifyToken: text("encryptedVerifyToken"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export const metaLeadWebhookJobs = mysqlTable("meta_lead_webhook_jobs", {
  id: int("id").autoincrement().primaryKey(),
  pageId: varchar("pageId", { length: 64 }).notNull(),
  metaLeadId: varchar("metaLeadId", { length: 128 }).notNull(),
  formId: varchar("formId", { length: 64 }),
  adId: varchar("adId", { length: 64 }),
  adgroupId: varchar("adgroupId", { length: 64 }),
  createdTime: int("createdTime"),
  attempts: int("attempts").default(0).notNull(),
  nextAttemptAt: timestamp("nextAttemptAt").defaultNow().notNull(),
  processedAt: timestamp("processedAt"),
  lastError: varchar("lastError", { length: 500 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [
  uniqueIndex("meta_lead_webhook_page_lead_unique").on(table.pageId, table.metaLeadId),
  index("meta_lead_webhook_pending_idx").on(table.processedAt, table.nextAttemptAt),
]);

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type ShareLink = typeof shareLinks.$inferSelect;
export type InsertShareLink = typeof shareLinks.$inferInsert;
export type MetaApiSettings = typeof metaApiSettings.$inferSelect;
export type InsertMetaApiSettings = typeof metaApiSettings.$inferInsert;
