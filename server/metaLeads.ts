import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, count, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import type { Express, Request, Response } from "express";
import { metaApiSettings, metaLeadAccounts, metaLeadEvents, metaLeadFieldMappings, metaLeadForms, metaLeadPages, metaLeadSettings, metaLeadStates, metaLeads, metaLeadCustomFields, metaLeadWebhookJobs } from "../drizzle/schema";
import { getDb } from "./db";
import { ENV } from "./_core/env";

type MetaField = { name: string; values?: unknown[] };
type MetaLeadPayload = { id: string; created_time?: string; form_id?: string; ad_id?: string; adgroup_id?: string; field_data?: MetaField[] };
type GraphPage<T> = { data?: T[]; paging?: { next?: string; cursors?: { after?: string } }; error?: { message?: string; code?: number } };
type MetaPage = { id: string; name?: string; access_token?: string; tasks?: string[]; permitted_tasks?: string[] };
type MetaAdAccount = { id: string; name?: string; account_status?: number; currency?: string };
type MetaBusiness = { id: string; name?: string };
type MetaLeadForm = { id: string; name?: string; status?: string; questions?: Array<{ key?: string; label?: string; type?: string; options?: string[] }> };

const API_VERSION = ENV.metaGraphApiVersion || "v26.0";
const cipherAlgorithm = "aes-256-gcm";
const oauthScopes = ["leads_retrieval", "pages_show_list", "pages_read_engagement", "pages_manage_metadata", "ads_read", "business_management"];
const MAX_GRAPH_PAGES = 1000;

function encryptionKey() {
  if (!ENV.cookieSecret) throw new Error("A chave privada do servidor não está configurada; não é seguro persistir tokens Meta.");
  return createHash("sha256").update(ENV.cookieSecret).digest();
}
function encrypt(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(cipherAlgorithm, encryptionKey(), iv);
  const content = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${content.toString("base64url")}`;
}
function decrypt(value: string) {
  const [ivText, tagText, bodyText] = value.split(".");
  if (!ivText || !tagText || !bodyText) throw new Error("Registro protegido inválido.");
  const decipher = createDecipheriv(cipherAlgorithm, encryptionKey(), Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(bodyText, "base64url")), decipher.final()]).toString("utf8");
}

async function getAppCredentials() {
  const db = await getDb();
  const [stored] = db ? await db.select({ appId: metaApiSettings.appId, encryptedAppSecret: metaApiSettings.encryptedAppSecret }).from(metaApiSettings).where(eq(metaApiSettings.id, 1)).limit(1) : [];
  const appId = stored?.appId?.trim() || process.env.META_APP_ID?.trim() || "";
  const appSecret = stored?.encryptedAppSecret ? decrypt(stored.encryptedAppSecret) : process.env.META_APP_SECRET?.trim() || "";
  if (!appId || !appSecret) throw new Error("Configure META_APP_ID e META_APP_SECRET nas configurações protegidas antes de conectar a Meta.");
  return { appId, appSecret };
}

export async function getMetaAppCredentialStatus() {
  const db = await getDb();
  const [stored] = db ? await db.select({ appId: metaApiSettings.appId, encryptedAppSecret: metaApiSettings.encryptedAppSecret }).from(metaApiSettings).where(eq(metaApiSettings.id, 1)).limit(1) : [];
  const appId = stored?.appId?.trim() || process.env.META_APP_ID?.trim() || "";
  const appSecret = stored?.encryptedAppSecret || process.env.META_APP_SECRET?.trim() || "";
  return { appId, appIdConfigured: Boolean(appId), appSecretConfigured: Boolean(appSecret), source: stored?.appId ? "database" as const : "environment" as const };
}

export async function saveMetaAppCredentials(ownerOpenId: string, input: { appId: string; appSecret: string; editPassword: string }) {
  const expected = process.env.META_CREDENTIALS_EDIT_PASSWORD?.trim();
  const supplied = input.editPassword.trim();
  if (!expected) throw new Error("A senha de autorização ainda não foi configurada no servidor.");
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  if (expectedBytes.length !== suppliedBytes.length || !timingSafeEqual(expectedBytes, suppliedBytes)) throw new Error("Senha de autorização incorreta.");
  const appId = input.appId.trim();
  const appSecret = input.appSecret.trim();
  if (!/^\d{5,64}$/.test(appId)) throw new Error("Informe um App ID Meta válido.");
  if (appSecret.length < 20 || appSecret.length > 4096) throw new Error("O App Secret informado parece inválido.");
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível para salvar as credenciais.");
  const encryptedAppSecret = encrypt(appSecret);
  await db.insert(metaApiSettings).values({ id: 1, appId, encryptedAppSecret, updatedByOpenId: ownerOpenId }).onDuplicateKeyUpdate({ set: { appId, encryptedAppSecret, updatedByOpenId: ownerOpenId, updatedAt: new Date() } });
  return getMetaAppCredentialStatus();
}

export function buildMetaLeadOAuthUrl(appId: string, redirectUri: string, state: string, configId = "") {
  const url = new URL(`https://www.facebook.com/${API_VERSION}/dialog/oauth`);
  url.searchParams.set("client_id", appId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  if (configId.trim()) {
    // Login for Business config owns asset and permission selection; do not send a competing scope list.
    url.searchParams.set("config_id", configId.trim());
    url.searchParams.set("override_default_response_type", "true");
  } else {
    url.searchParams.set("scope", oauthScopes.join(","));
    url.searchParams.set("auth_type", "rerequest");
  }
  return url.toString();
}

function appSecretProof(accessToken: string, appSecret: string) {
  return createHmac("sha256", appSecret).update(accessToken).digest("hex");
}

export function verifyMetaWebhookSignature(rawBody: Buffer | undefined, signature: string | undefined, appSecret: string) {
  if (!rawBody || !signature?.startsWith("sha256=")) return false;
  const supplied = signature.slice("sha256=".length);
  const expected = createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const suppliedBytes = Buffer.from(supplied, "hex");
  const expectedBytes = Buffer.from(expected, "hex");
  return suppliedBytes.length === expectedBytes.length && timingSafeEqual(suppliedBytes, expectedBytes);
}

export function getLeadContact(fieldData: MetaField[] | Record<string, unknown>) {
  const entries = Array.isArray(fieldData)
    ? fieldData.map(field => [field.name, field.values?.map(String).join(", ") ?? ""] as const)
    : Object.entries(fieldData).map(([key, value]) => [key, Array.isArray(value) ? value.map(String).join(", ") : String(value ?? "")] as const);
  const fields = Object.fromEntries(entries);
  const get = (...names: string[]) => {
    for (const name of names) {
      const result = Object.entries(fields).find(([key]) => key.toLocaleLowerCase("pt-BR") === name);
      if (result?.[1]) return result[1];
    }
    return "";
  };
  return {
    fields,
    name: get("full_name", "nome_completo", "nome", "name") || [get("first_name", "primeiro_nome"), get("last_name", "sobrenome")].filter(Boolean).join(" ") || "Lead sem nome",
    email: get("email", "e-mail", "email_address"),
    phone: get("phone_number", "phone", "telefone", "mobile_phone"),
  };
}

export function leadContactKey(fieldData: MetaField[] | Record<string, unknown>) {
  const email = getLeadContact(fieldData).email.trim().toLocaleLowerCase("en-US");
  if (!email || !ENV.cookieSecret) return null;
  return createHmac("sha256", ENV.cookieSecret).update(email).digest("hex");
}

function graphUrl(path: string) {
  return new URL(`https://graph.facebook.com/${API_VERSION}/${path.replace(/^\/+/, "")}`);
}

async function graphGet<T>(path: string, params: Record<string, string>, token: string, appSecret?: string): Promise<T> {
  const url = graphUrl(path);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.searchParams.set("access_token", token);
  if (appSecret) url.searchParams.set("appsecret_proof", appSecretProof(token, appSecret));
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  const payload = await response.json() as T & { error?: { message?: string; code?: number } };
  if (!response.ok || payload.error) throw new Error(payload.error?.message ?? `A Meta respondeu com HTTP ${response.status}.`);
  return payload;
}

export async function inspectMetaToken(accessToken: string, appId: string, appSecret: string) {
  const appAccessToken = `${appId}|${appSecret}`;
  const result = await graphGet<{ data?: { app_id?: string; is_valid?: boolean; expires_at?: number; data_access_expires_at?: number; scopes?: string[]; granular_scopes?: Array<{ scope?: string; target_ids?: string[] }> } }>(
    "debug_token",
    { input_token: accessToken },
    appAccessToken,
    appSecret,
  );
  const data = result.data;
  if (!data || data.is_valid !== true) throw new Error("A Meta informou que o token de acesso não é válido ou expirou. Reconecte a Página e confira a configuração do Login for Business.");
  if (data.app_id && data.app_id !== appId) throw new Error("O token foi emitido para outro App ID. Confira as credenciais e o config_id usados no Meta Developers.");
  const scopes = data.scopes ?? [];
  if (!scopes.includes("leads_retrieval")) throw new Error("A autorização não concedeu leads_retrieval. Habilite essa permissão na configuração de Login for Business do Meta Developers e conecte novamente.");
  const expectedScopes = ["business_management", "ads_read", "pages_show_list", "pages_manage_metadata", "pages_read_engagement"];
  return { scopes, missingScopes: expectedScopes.filter(scope => !scopes.includes(scope)) };
}

async function graphWrite(path: string, params: Record<string, string>, token: string, method = "POST", appSecret?: string) {
  const url = graphUrl(path);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.searchParams.set("access_token", token);
  if (appSecret) url.searchParams.set("appsecret_proof", appSecretProof(token, appSecret));
  const response = await fetch(url, { method, headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  const payload = await response.json() as { success?: boolean; error?: { message?: string } };
  if (!response.ok || payload.error) throw new Error(payload.error?.message ?? `A Meta respondeu com HTTP ${response.status}.`);
  return payload;
}

export async function listGraphPages<T>(path: string, params: Record<string, string>, token: string, appSecret?: string) {
  const records: T[] = [];
  const visited = new Set<string>();
  let currentUrl: URL | null = graphUrl(path);
  for (const [key, value] of Object.entries(params)) currentUrl.searchParams.set(key, value);
  currentUrl.searchParams.set("access_token", token);
  if (appSecret) currentUrl.searchParams.set("appsecret_proof", appSecretProof(token, appSecret));

  for (let pageNumber = 0; currentUrl; pageNumber += 1) {
    if (pageNumber >= MAX_GRAPH_PAGES) throw new Error(`A paginação da Meta excedeu o limite de segurança de ${MAX_GRAPH_PAGES} páginas.`);
    if (currentUrl.protocol !== "https:" || currentUrl.hostname !== "graph.facebook.com") throw new Error("A Meta retornou um cursor de paginação com host inválido.");
    const cursorKey = `${currentUrl.pathname}?${Array.from(currentUrl.searchParams.entries()).filter(([key]) => key !== "access_token").sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join("&")}`;
    if (visited.has(cursorKey)) throw new Error("A Meta repetiu um cursor de paginação; a sincronização foi interrompida para evitar duplicação infinita.");
    visited.add(cursorKey);

    let response: globalThis.Response | undefined;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      response = await globalThis.fetch(currentUrl, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (![429, 500, 502, 503, 504].includes(response.status) || attempt === 2) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(500 * (2 ** attempt), 2_000)));
    }
    if (!response) throw new Error("Não foi possível consultar a Graph API da Meta.");
    const page = await response.json() as GraphPage<T>;
    if (!response.ok || page.error) throw new Error(page.error?.message ?? `A Meta respondeu com HTTP ${response.status}.`);
    records.push(...(page.data ?? []));

    const next = page.paging?.next;
    if (!next) currentUrl = null;
    else {
      currentUrl = new URL(next, currentUrl);
      if (currentUrl.protocol !== "https:" || currentUrl.hostname !== "graph.facebook.com") throw new Error("A Meta retornou um cursor de paginação fora da Graph API.");
      if (!currentUrl.searchParams.has("access_token")) currentUrl.searchParams.set("access_token", token);
      if (appSecret) currentUrl.searchParams.set("appsecret_proof", appSecretProof(token, appSecret));
    }
  }
  return records;
}

export function callbackUrl(req: Request) {
  const isLocalHost = (host: string) => /^(localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)(:\d+)?$/i.test(host);
  const browserUrl = req.get("origin") || req.get("referer");
  if (browserUrl) {
    try {
      const origin = new URL(browserUrl);
      if (origin.protocol === "https:" && !isLocalHost(origin.host)) return `${origin.origin}/api/meta-leads/oauth/callback`;
    } catch { /* fall through to trusted reverse-proxy headers */ }
  }
  const forwardedHost = String(req.headers["x-forwarded-host"] ?? "").split(",")[0]?.trim();
  const host = forwardedHost || req.get("host") || "";
  const forwardedProto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim();
  const isHttps = forwardedProto === "https" || req.secure;
  if (!host || /[\s/\\]/.test(host) || isLocalHost(host) || !isHttps) throw new Error("Não foi possível determinar uma origem HTTPS pública para o callback Meta. Acesse o dashboard pela URL pública e tente novamente.");
  return `https://${host}/api/meta-leads/oauth/callback`;
}

export async function createLeadOAuthUrl(ownerOpenId: string, req: Request) {
  const { appId } = await getAppCredentials();
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const state = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  const redirectUri = callbackUrl(req);
  const configId = process.env.META_LOGIN_CONFIG_ID?.trim() ?? "";
  await db.insert(metaLeadStates).values({ stateHash: createHash("sha256").update(state).digest("hex"), ownerOpenId, redirectUri, expiresAt });
  return { url: buildMetaLeadOAuthUrl(appId, redirectUri, state, configId), redirectUri, scopes: configId ? [] : oauthScopes, loginMode: configId ? "business" as const : "standard" as const };
}

async function exchangeCode(code: string, redirectUri: string) {
  const { appId, appSecret } = await getAppCredentials();
  const url = graphUrl("oauth/access_token");
  url.searchParams.set("client_id", appId);
  url.searchParams.set("client_secret", appSecret);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("code", code);
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  const shortToken = await response.json() as { access_token?: string; error?: { message?: string } };
  if (!response.ok || !shortToken.access_token) throw new Error(shortToken.error?.message ?? "Não foi possível trocar o código OAuth por um token.");
  // Business Integration System User tokens are issued by the config and should not be exchanged as classic user tokens.
  if (process.env.META_LOGIN_CONFIG_ID?.trim()) return shortToken.access_token;
  const longUrl = graphUrl("oauth/access_token");
  longUrl.searchParams.set("grant_type", "fb_exchange_token");
  longUrl.searchParams.set("client_id", appId);
  longUrl.searchParams.set("client_secret", appSecret);
  longUrl.searchParams.set("fb_exchange_token", shortToken.access_token);
  const longResponse = await fetch(longUrl, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  const longToken = await longResponse.json() as { access_token?: string; error?: { message?: string } };
  if (!longResponse.ok || !longToken.access_token) throw new Error(longToken.error?.message ?? "Não foi possível obter um token Meta de longa duração.");
  return longToken.access_token;
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!, index);
    }
  }));
  return results;
}

export function mergeMetaPages(...lists: MetaPage[][]): MetaPage[] {
  const merged = new Map<string, MetaPage>();
  for (const page of lists.flat()) {
    const previous = merged.get(page.id);
    merged.set(page.id, {
      id: page.id,
      name: page.name || previous?.name || page.id,
      access_token: page.access_token?.trim() || previous?.access_token,
      tasks: Array.from(new Set([...(previous?.tasks ?? []), ...(page.tasks ?? []), ...(page.permitted_tasks ?? [])])),
    });
  }
  return Array.from(merged.values());
}

function mergeMetaAdAccounts(...lists: MetaAdAccount[][]): MetaAdAccount[] {
  const merged = new Map<string, MetaAdAccount>();
  for (const account of lists.flat()) merged.set(account.id, { ...merged.get(account.id), ...account });
  return Array.from(merged.values());
}

export async function discoverBusinessAssets(userToken: string, appSecret: string) {
  const warnings: string[] = [];
  const safeList = async <T,>(label: string, request: Promise<T[]>): Promise<T[]> => {
    try { return await request; }
    catch (error) {
      if (warnings.length < 6) warnings.push(`${label}: ${safeError(error)}`);
      return [];
    }
  };
  const [userAccounts, userPages] = await Promise.all([
    safeList("me/adaccounts", listGraphPages<MetaAdAccount>("me/adaccounts", { fields: "id,name,account_status,currency", limit: "100" }, userToken, appSecret)),
    safeList("me/accounts", listGraphPages<MetaPage>("me/accounts", { fields: "id,name,access_token,tasks", limit: "100" }, userToken, appSecret)),
  ]);
  const businesses = await safeList("me/businesses", listGraphPages<MetaBusiness>("me/businesses", { fields: "id,name", limit: "100" }, userToken, appSecret));

  const portfolioAssets = await mapWithConcurrency(businesses, 4, async business => {
    const label = business.name || business.id;
    const [ownedPages, clientPages, ownedAccounts, clientAccounts] = await Promise.all([
      safeList(`${label}/owned_pages`, listGraphPages<MetaPage>(`${encodeURIComponent(business.id)}/owned_pages`, { fields: "id,name,access_token,tasks", limit: "100" }, userToken, appSecret)),
      safeList(`${label}/client_pages`, listGraphPages<MetaPage>(`${encodeURIComponent(business.id)}/client_pages`, { fields: "id,name,access_token,tasks", limit: "100" }, userToken, appSecret)),
      safeList(`${label}/owned_ad_accounts`, listGraphPages<MetaAdAccount>(`${encodeURIComponent(business.id)}/owned_ad_accounts`, { fields: "id,name,account_status,currency", limit: "100" }, userToken, appSecret)),
      safeList(`${label}/client_ad_accounts`, listGraphPages<MetaAdAccount>(`${encodeURIComponent(business.id)}/client_ad_accounts`, { fields: "id,name,account_status,currency", limit: "100" }, userToken, appSecret)),
    ]);
    return { pages: [...ownedPages, ...clientPages], accounts: [...ownedAccounts, ...clientAccounts] };
  });
  const pages = mergeMetaPages(userPages, ...portfolioAssets.map(result => result.pages));
  const accounts = mergeMetaAdAccounts(userAccounts, ...portfolioAssets.map(result => result.accounts));
  const hydratedPages = await mapWithConcurrency(pages, 5, async page => {
    if (page.access_token) return page;
    try {
      const detail = await graphGet<MetaPage>(encodeURIComponent(page.id), { fields: "id,name,access_token,tasks" }, userToken, appSecret);
      return mergeMetaPages([page], [detail])[0]!;
    } catch {
      return page;
    }
  });
  return { accounts, pages: hydratedPages, warnings };
}

export async function persistConnections(ownerOpenId: string, userToken: string) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const { appSecret } = await getAppCredentials();
  const { accounts, pages, warnings: discoveryWarnings } = await discoverBusinessAssets(userToken, appSecret);
  const warnings = [...discoveryWarnings];

  // Save the entire discovered asset set before slower per-Page API calls so one timeout cannot leave only the first Pages stored.
  const accountSaved = await mapWithConcurrency(accounts, 8, async account => {
    try {
      await db.insert(metaLeadAccounts).values({ ownerOpenId, accountId: account.id, name: account.name ?? account.id, accountStatus: account.account_status ?? null, currency: account.currency ?? null }).onDuplicateKeyUpdate({ set: { name: account.name ?? account.id, accountStatus: account.account_status ?? null, currency: account.currency ?? null, updatedAt: new Date() } });
      return true;
    } catch (error) {
      console.warn("[Meta Leads] Falha ao salvar uma conta de anúncios:", safeError(error));
      return false;
    }
  });
  const pageAccessTokens = new Map<string, string>();
  const pageSaved = await mapWithConcurrency(pages, 8, async page => {
    const accessToken = page.access_token?.trim() || userToken;
    try {
      const encryptedAccessToken = encrypt(accessToken);
      const lastError = page.access_token ? null : "A Meta não retornou token específico da Página; usando o token autorizado para tentar acessá-la.";
      await db.insert(metaLeadPages).values({ ownerOpenId, pageId: page.id, name: page.name ?? page.id, encryptedAccessToken, tokenLast4: accessToken.slice(-4), tasks: JSON.stringify(page.tasks ?? []), webhookSubscribed: false, lastError }).onDuplicateKeyUpdate({ set: { name: page.name ?? page.id, encryptedAccessToken, tokenLast4: accessToken.slice(-4), tasks: JSON.stringify(page.tasks ?? []), updatedAt: new Date() } });
      pageAccessTokens.set(page.id, accessToken);
      return true;
    } catch (error) {
      console.warn("[Meta Leads] Falha ao salvar os metadados de uma Página:", safeError(error));
      return false;
    }
  });

  const savedPages = pages.filter((_, index) => pageSaved[index]);
  const pageSetup = await mapWithConcurrency(savedPages, 5, async page => {
    const accessToken = pageAccessTokens.get(page.id)!;
    let webhookSubscribed = false;
    let pageError: string | null = page.access_token ? null : "Token específico da Página não retornado; confirmando acesso via token empresarial.";
    try {
      await graphWrite(`${encodeURIComponent(page.id)}/subscribed_apps`, { subscribed_fields: "leadgen" }, accessToken, "POST", appSecret);
      await db.update(metaLeadPages).set({ webhookSubscribed: true, lastError: null, updatedAt: new Date() }).where(and(eq(metaLeadPages.ownerOpenId, ownerOpenId), eq(metaLeadPages.pageId, page.id)));
      webhookSubscribed = true;
    } catch (error) {
      pageError = safeError(error);
      try { await db.update(metaLeadPages).set({ webhookSubscribed: false, lastError: pageError, updatedAt: new Date() }).where(and(eq(metaLeadPages.ownerOpenId, ownerOpenId), eq(metaLeadPages.pageId, page.id))); } catch { /* The Page row is already saved; do not block other assets. */ }
    }
    let forms = 0;
    try { forms = await syncPageForms(ownerOpenId, page.id, accessToken); }
    catch (error) {
      const warning = `Formulários da Página ${page.name ?? page.id}: ${safeError(error)}`;
      if (warnings.length < 6) warnings.push(warning);
      console.warn("[Meta Leads] Falha ao sincronizar formulários de uma Página:", safeError(error));
    }
    return { forms, webhookSubscribed, pageError };
  });
  const summary = {
    accounts: accounts.length,
    accountsSaved: accountSaved.filter(Boolean).length,
    pages: pages.length,
    pagesSaved: pageSaved.filter(Boolean).length,
    pagesFailed: pageSaved.filter(saved => !saved).length,
    forms: pageSetup.reduce((total, result) => total + result.forms, 0),
    webhooksActive: pageSetup.filter(result => result.webhookSubscribed).length,
  };
  console.info(`[Meta Leads] OAuth asset sync: accounts=${summary.accountsSaved}/${summary.accounts}, pages=${summary.pagesSaved}/${summary.pages}, webhooks=${summary.webhooksActive}, forms=${summary.forms}`);
  return { ...summary, warnings: warnings.slice(0, 4) };
}

function safeError(error: unknown) {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "Falha inesperada na integração Meta.";
  return message.replace(/(access_token|appsecret_proof|client_secret)=([^&\s]+)/gi, "$1=[redigido]").replace(/\b(EAA[A-Za-z0-9_-]{20,})\b/g, "[token redigido]").slice(0, 500);
}

async function syncPageForms(ownerOpenId: string, pageId: string, token: string) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const { appSecret } = await getAppCredentials();
  const forms = await listGraphPages<MetaLeadForm>(`${encodeURIComponent(pageId)}/leadgen_forms`, { fields: "id,name,status,questions", limit: "100" }, token, appSecret);
  for (const form of forms) {
    await db.insert(metaLeadForms).values({ ownerOpenId, pageId, formId: form.id, name: form.name ?? form.id, status: form.status ?? null, fields: JSON.stringify(form.questions ?? []), updatedAt: new Date() }).onDuplicateKeyUpdate({ set: { name: form.name ?? form.id, status: form.status ?? null, fields: JSON.stringify(form.questions ?? []), updatedAt: new Date() } });
  }
  return forms.length;
}

async function syncFormLeads(ownerOpenId: string, formId: string) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const [form] = await db.select().from(metaLeadForms).where(and(eq(metaLeadForms.ownerOpenId, ownerOpenId), eq(metaLeadForms.formId, formId))).limit(1);
  if (!form) throw new Error("Formulário não encontrado ou sem permissão.");
  const [page] = await db.select().from(metaLeadPages).where(and(eq(metaLeadPages.ownerOpenId, ownerOpenId), eq(metaLeadPages.pageId, form.pageId))).limit(1);
  if (!page) throw new Error("Página desconectada.");
  const token = decrypt(page.encryptedAccessToken);
  const { appSecret } = await getAppCredentials();
  const leads = await listGraphPages<MetaLeadPayload>(`${encodeURIComponent(formId)}/leads`, { fields: "id,created_time,form_id,ad_id,adgroup_id,field_data", limit: "100" }, token, appSecret);
  let inserted = 0;
  for (const lead of leads) inserted += Number(await saveLead(ownerOpenId, page.pageId, lead));
  await db.update(metaLeadForms).set({ lastSyncedAt: new Date(), updatedAt: new Date() }).where(and(eq(metaLeadForms.ownerOpenId, ownerOpenId), eq(metaLeadForms.formId, formId)));
  return { fetched: leads.length, inserted };
}

export async function syncLeadForm(ownerOpenId: string, formId: string) {
  return syncFormLeads(ownerOpenId, formId);
}

export async function saveLead(ownerOpenId: string, pageId: string, lead: MetaLeadPayload) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const leadId = String(lead.id);
  const found = await db.select({ id: metaLeads.id }).from(metaLeads).where(and(eq(metaLeads.ownerOpenId, ownerOpenId), eq(metaLeads.metaLeadId, leadId))).limit(1);
  const createdAt = lead.created_time ? new Date(lead.created_time) : new Date();
  const validDate = Number.isNaN(createdAt.getTime()) ? new Date() : createdAt;
  const fields = JSON.stringify(lead.field_data ?? []);
  const contactKey = leadContactKey(lead.field_data ?? []);
  const formId = String(lead.form_id ?? "");
  if (!found.length) {
    await db.insert(metaLeads).values({ ownerOpenId, metaLeadId: leadId, pageId, formId, adId: lead.ad_id ?? null, adgroupId: lead.adgroup_id ?? null, encryptedFieldData: encrypt(fields), contactKey, metaCreatedAt: validDate, status: "new", receivedAt: new Date() }).onDuplicateKeyUpdate({ set: { encryptedFieldData: encrypt(fields), contactKey, updatedAt: new Date() } });
  } else {
    await db.update(metaLeads).set({ encryptedFieldData: encrypt(fields), contactKey, updatedAt: new Date() }).where(and(eq(metaLeads.ownerOpenId, ownerOpenId), eq(metaLeads.metaLeadId, leadId)));
  }
  const [row] = await db.select({ id: metaLeads.id }).from(metaLeads).where(and(eq(metaLeads.ownerOpenId, ownerOpenId), eq(metaLeads.metaLeadId, leadId))).limit(1);
  if (row) await db.insert(metaLeadEvents).values({ ownerOpenId, leadId: row.id, eventType: "received", details: `Nova submissão recebida · formulário ${formId || "não informado"}`, sourceMetaLeadId: leadId, createdAt: validDate }).onDuplicateKeyUpdate({ set: { leadId: row.id } });
  return !found.length;
}

async function fetchAndStoreWebhookLead(pageId: string, leadId: string, details: { formId?: string; adId?: string; adgroupId?: string; createdTime?: number }) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const pages = await db.select().from(metaLeadPages).where(eq(metaLeadPages.pageId, pageId));
  if (!pages.length) return;
  const { appSecret } = await getAppCredentials();
  for (const page of pages) {
    const token = decrypt(page.encryptedAccessToken);
    const data = await graphGet<MetaLeadPayload>(encodeURIComponent(leadId), { fields: "id,created_time,form_id,ad_id,adgroup_id,field_data" }, token, appSecret);
    await saveLead(page.ownerOpenId, page.pageId, { ...data, form_id: data.form_id ?? details.formId, ad_id: data.ad_id ?? details.adId, adgroup_id: data.adgroup_id ?? details.adgroupId, created_time: data.created_time ?? (details.createdTime ? new Date(details.createdTime * 1000).toISOString() : undefined) });
  }
}

type MetaLeadWebhookEvent = { pageId: string; leadId: string; formId?: string; adId?: string; adgroupId?: string; createdTime?: number };

export function extractMetaLeadWebhookEvents(payload: unknown): MetaLeadWebhookEvent[] {
  const body = payload as { object?: string; entry?: Array<{ id?: string; changes?: Array<{ field?: string; value?: { leadgen_id?: string | number; page_id?: string | number; form_id?: string | number; ad_id?: string | number; adgroup_id?: string | number; created_time?: number } }> }> };
  if (body?.object !== "page") return [];
  const events = new Map<string, MetaLeadWebhookEvent>();
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      if (change.field !== "leadgen" || !value?.leadgen_id) continue;
      const pageId = String(value.page_id ?? entry.id ?? "");
      if (!pageId) continue;
      const leadId = String(value.leadgen_id);
      const key = `${pageId}:${leadId}`;
      events.set(key, { pageId, leadId, formId: value.form_id ? String(value.form_id) : undefined, adId: value.ad_id ? String(value.ad_id) : undefined, adgroupId: value.adgroup_id ? String(value.adgroup_id) : undefined, createdTime: value.created_time });
    }
  }
  return Array.from(events.values());
}

export async function handleMetaLeadWebhook(payload: unknown) {
  const events = extractMetaLeadWebhookEvents(payload);
  if (!events.length) return { received: true, queued: 0 };
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível para enfileirar o Webhook.");
  const pageIds = Array.from(new Set(events.map(event => event.pageId)));
  const connectedPages = await db.select({ pageId: metaLeadPages.pageId }).from(metaLeadPages).where(inArray(metaLeadPages.pageId, pageIds));
  const knownPages = new Set(connectedPages.map(page => page.pageId));
  const accepted = events.filter(event => knownPages.has(event.pageId));
  await Promise.all(accepted.map(event => db.insert(metaLeadWebhookJobs).values({ pageId: event.pageId, metaLeadId: event.leadId, formId: event.formId ?? null, adId: event.adId ?? null, adgroupId: event.adgroupId ?? null, createdTime: event.createdTime ?? null }).onDuplicateKeyUpdate({ set: { metaLeadId: sql`${metaLeadWebhookJobs.metaLeadId}` } })));
  return { received: true, queued: accepted.length };
}

let webhookWorkerTimer: ReturnType<typeof setInterval> | undefined;
let webhookWorkerRunning = false;

async function claimWebhookJobs() {
  const db = await getDb();
  if (!db) return [];
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + 120_000);
  return db.transaction(async tx => {
    const due = await tx.select().from(metaLeadWebhookJobs).where(and(isNull(metaLeadWebhookJobs.processedAt), lte(metaLeadWebhookJobs.nextAttemptAt, now))).orderBy(asc(metaLeadWebhookJobs.nextAttemptAt)).limit(10).for("update");
    if (!due.length) return [];
    await tx.update(metaLeadWebhookJobs).set({ attempts: sql`${metaLeadWebhookJobs.attempts} + 1`, nextAttemptAt: leaseUntil }).where(inArray(metaLeadWebhookJobs.id, due.map(job => job.id)));
    return due.map(job => ({ ...job, attempts: job.attempts + 1 }));
  });
}

async function processWebhookJob(job: Awaited<ReturnType<typeof claimWebhookJobs>>[number]) {
  const db = await getDb();
  if (!db) return;
  try {
    await fetchAndStoreWebhookLead(job.pageId, job.metaLeadId, { formId: job.formId ?? undefined, adId: job.adId ?? undefined, adgroupId: job.adgroupId ?? undefined, createdTime: job.createdTime ?? undefined });
    await db.update(metaLeadWebhookJobs).set({ processedAt: new Date(), lastError: null, updatedAt: new Date() }).where(eq(metaLeadWebhookJobs.id, job.id));
  } catch (error) {
    const delayMs = Math.min(5_000 * (2 ** Math.min(job.attempts - 1, 10)), 3_600_000);
    await db.update(metaLeadWebhookJobs).set({ nextAttemptAt: new Date(Date.now() + delayMs), lastError: safeError(error), updatedAt: new Date() }).where(eq(metaLeadWebhookJobs.id, job.id));
    console.warn(`[Meta Leads] Falha no job ${job.id}; nova tentativa em ${Math.round(delayMs / 1000)}s:`, safeError(error));
  }
}

async function runMetaLeadWebhookWorker() {
  if (webhookWorkerRunning) return;
  webhookWorkerRunning = true;
  try {
    const jobs = await claimWebhookJobs();
    await Promise.all(jobs.map(processWebhookJob));
  } catch (error) {
    console.error("[Meta Leads] Worker de Webhooks indisponível:", safeError(error));
  } finally {
    webhookWorkerRunning = false;
  }
}

function startMetaLeadWebhookWorker() {
  if (webhookWorkerTimer) return;
  webhookWorkerTimer = setInterval(() => { void runMetaLeadWebhookWorker(); }, 5_000);
  webhookWorkerTimer.unref?.();
  void runMetaLeadWebhookWorker();
}

export async function getLeadWebhookVerificationToken() {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const [current] = await db.select().from(metaLeadSettings).where(eq(metaLeadSettings.id, 1)).limit(1);
  if (current?.encryptedVerifyToken) return decrypt(current.encryptedVerifyToken);
  const token = randomBytes(32).toString("base64url");
  await db.insert(metaLeadSettings).values({ id: 1, encryptedVerifyToken: encrypt(token), updatedAt: new Date() }).onDuplicateKeyUpdate({ set: { encryptedVerifyToken: encrypt(token), updatedAt: new Date() } });
  return token;
}

export async function getLeadIntegrationSummary(ownerOpenId: string) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const [accounts, pages, forms] = await Promise.all([
    db.select().from(metaLeadAccounts).where(eq(metaLeadAccounts.ownerOpenId, ownerOpenId)).orderBy(desc(metaLeadAccounts.updatedAt)),
    db.select().from(metaLeadPages).where(eq(metaLeadPages.ownerOpenId, ownerOpenId)).orderBy(desc(metaLeadPages.updatedAt)),
    db.select().from(metaLeadForms).where(eq(metaLeadForms.ownerOpenId, ownerOpenId)).orderBy(desc(metaLeadForms.updatedAt)),
  ]);
  return {
    accounts: accounts.map(account => ({ id: account.accountId, name: account.name, status: account.accountStatus, currency: account.currency, updatedAt: account.updatedAt.toISOString() })),
    pages: pages.map(page => ({ id: page.pageId, name: page.name, tokenLast4: page.tokenLast4, tasks: safeJson<string[]>(page.tasks, []), webhookSubscribed: page.webhookSubscribed, lastError: page.lastError, updatedAt: page.updatedAt.toISOString() })),
    forms: forms.map(form => ({ id: form.formId, pageId: form.pageId, name: form.name, status: form.status, fields: safeJson<MetaLeadForm["questions"]>(form.fields, []), lastSyncedAt: form.lastSyncedAt?.toISOString() ?? null })),
  };
}

function safeJson<T>(value: string | null, fallback: T): T { try { return value ? JSON.parse(value) as T : fallback; } catch { return fallback; } }

export async function refreshLeadConnections(ownerOpenId: string) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const pages = await db.select().from(metaLeadPages).where(eq(metaLeadPages.ownerOpenId, ownerOpenId));
  let forms = 0;
  for (const page of pages) forms += await syncPageForms(ownerOpenId, page.pageId, decrypt(page.encryptedAccessToken));
  return { pages: pages.length, forms };
}

export async function disconnectLeadPage(ownerOpenId: string, pageId: string) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const [page] = await db.select().from(metaLeadPages).where(and(eq(metaLeadPages.ownerOpenId, ownerOpenId), eq(metaLeadPages.pageId, pageId))).limit(1);
  if (!page) return { success: true };
  try {
    const accessToken = decrypt(page.encryptedAccessToken);
    const { appSecret } = await getAppCredentials();
    await graphWrite(`${encodeURIComponent(pageId)}/subscribed_apps`, {}, accessToken, "DELETE", appSecret);
  } catch (error) { console.warn("[Meta Leads] Desinscrição da página não confirmada:", safeError(error)); }
  const forms = await db.select({ formId: metaLeadForms.formId }).from(metaLeadForms).where(and(eq(metaLeadForms.ownerOpenId, ownerOpenId), eq(metaLeadForms.pageId, pageId)));
  await db.delete(metaLeadPages).where(and(eq(metaLeadPages.ownerOpenId, ownerOpenId), eq(metaLeadPages.pageId, pageId)));
  await db.delete(metaLeadForms).where(and(eq(metaLeadForms.ownerOpenId, ownerOpenId), eq(metaLeadForms.pageId, pageId)));
  for (const form of forms) await db.delete(metaLeadFieldMappings).where(and(eq(metaLeadFieldMappings.ownerOpenId, ownerOpenId), eq(metaLeadFieldMappings.formId, form.formId)));
  return { success: true };
}

export async function listLeadRecords(ownerOpenId: string, input: { pageId?: string; formId?: string; status?: string; page?: number; pageSize?: number }) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const conditions = [eq(metaLeads.ownerOpenId, ownerOpenId)];
  if (input.pageId) conditions.push(eq(metaLeads.pageId, input.pageId));
  if (input.formId) conditions.push(eq(metaLeads.formId, input.formId));
  if (input.status) conditions.push(eq(metaLeads.status, input.status as "new" | "contacted" | "qualified" | "converted" | "lost"));
  const condition = and(...conditions);
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 25));
  const [totalRow] = await db.select({ total: count() }).from(metaLeads).where(condition);
  const total = Number(totalRow?.total ?? 0);
  const rows = await db.select().from(metaLeads).where(condition).orderBy(desc(metaLeads.metaCreatedAt), desc(metaLeads.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [forms, pages] = await Promise.all([
    db.select({ formId: metaLeadForms.formId, name: metaLeadForms.name }).from(metaLeadForms).where(eq(metaLeadForms.ownerOpenId, ownerOpenId)),
    db.select({ pageId: metaLeadPages.pageId, name: metaLeadPages.name }).from(metaLeadPages).where(eq(metaLeadPages.ownerOpenId, ownerOpenId)),
  ]);
  const formNames = new Map(forms.map(item => [item.formId, item.name]));
  const pageNames = new Map(pages.map(item => [item.pageId, item.name]));
  const items = rows.map(row => {
    const contact = getLeadContact(safeJson<MetaField[]>(decrypt(row.encryptedFieldData), []));
    return { id: row.id, metaLeadId: row.metaLeadId, pageId: row.pageId, pageName: pageNames.get(row.pageId) ?? row.pageId, formId: row.formId, formName: formNames.get(row.formId) ?? row.formId, name: contact.name, email: contact.email, phone: contact.phone, fields: contact.fields, adId: row.adId, adgroupId: row.adgroupId, status: row.status, createdAt: row.metaCreatedAt.toISOString(), receivedAt: row.receivedAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
  });
  return { items, total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
}

export async function openLeadRecord(ownerOpenId: string, id: number) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const [row] = await db.select().from(metaLeads).where(and(eq(metaLeads.ownerOpenId, ownerOpenId), eq(metaLeads.id, id))).limit(1);
  if (!row) throw new Error("Lead não encontrado.");
  await db.insert(metaLeadEvents).values({ ownerOpenId, leadId: id, eventType: "opened", details: "Lead aberto pelo operador" });
  return getLeadRecordDetails(ownerOpenId, row);
}

async function getLeadRecordDetails(ownerOpenId: string, row: typeof metaLeads.$inferSelect) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const [events, mappings, customFields] = await Promise.all([
    (async () => {
      let leadIds = [row.id];
      if (row.contactKey) leadIds = (await db.select({ id: metaLeads.id }).from(metaLeads).where(and(eq(metaLeads.ownerOpenId, ownerOpenId), eq(metaLeads.contactKey, row.contactKey)))).map(item => item.id);
      return db.select().from(metaLeadEvents).where(and(eq(metaLeadEvents.ownerOpenId, ownerOpenId), inArray(metaLeadEvents.leadId, leadIds))).orderBy(desc(metaLeadEvents.createdAt));
    })(),
    db.select().from(metaLeadFieldMappings).where(and(eq(metaLeadFieldMappings.ownerOpenId, ownerOpenId), eq(metaLeadFieldMappings.formId, row.formId))),
    db.select().from(metaLeadCustomFields).where(eq(metaLeadCustomFields.ownerOpenId, ownerOpenId)),
  ]);
  const contact = getLeadContact(safeJson<MetaField[]>(decrypt(row.encryptedFieldData), []));
  const labels = new Map(customFields.map(field => [field.id, field.label]));
  const mappedFields = mappings.filter(mapping => mapping.customFieldId && labels.has(mapping.customFieldId)).map(mapping => ({ key: mapping.metaFieldKey, label: labels.get(mapping.customFieldId!)!, value: contact.fields[mapping.metaFieldKey] ?? "" }));
  return { id: row.id, metaLeadId: row.metaLeadId, pageId: row.pageId, formId: row.formId, adId: row.adId, adgroupId: row.adgroupId, status: row.status, createdAt: row.metaCreatedAt.toISOString(), fields: contact.fields, mappedFields, events: events.map(event => ({ id: event.id, type: event.eventType, details: event.details, createdAt: event.createdAt.toISOString() })) };
}

export async function updateLeadStatus(ownerOpenId: string, id: number, status: "new" | "contacted" | "qualified" | "converted" | "lost") {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const [row] = await db.select({ id: metaLeads.id, status: metaLeads.status }).from(metaLeads).where(and(eq(metaLeads.ownerOpenId, ownerOpenId), eq(metaLeads.id, id))).limit(1);
  if (!row) throw new Error("Lead não encontrado.");
  if (row.status !== status) {
    await db.update(metaLeads).set({ status, updatedAt: new Date() }).where(and(eq(metaLeads.ownerOpenId, ownerOpenId), eq(metaLeads.id, id)));
    await db.insert(metaLeadEvents).values({ ownerOpenId, leadId: id, eventType: status === "converted" ? "conversion" : "status_changed", details: `Status alterado para ${status}` });
  }
  return { success: true };
}

export async function listLeadCustomFields(ownerOpenId: string) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  return db.select().from(metaLeadCustomFields).where(eq(metaLeadCustomFields.ownerOpenId, ownerOpenId)).orderBy(desc(metaLeadCustomFields.createdAt));
}

export async function createLeadCustomField(ownerOpenId: string, input: { label: string; key: string; type: "text" | "email" | "phone" | "date" | "number" }) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  await db.insert(metaLeadCustomFields).values({ ownerOpenId, label: input.label.trim(), fieldKey: input.key.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_"), fieldType: input.type });
  return { success: true };
}

export async function deleteLeadCustomField(ownerOpenId: string, id: number) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  await db.delete(metaLeadFieldMappings).where(and(eq(metaLeadFieldMappings.ownerOpenId, ownerOpenId), eq(metaLeadFieldMappings.customFieldId, id)));
  await db.delete(metaLeadCustomFields).where(and(eq(metaLeadCustomFields.ownerOpenId, ownerOpenId), eq(metaLeadCustomFields.id, id)));
  return { success: true };
}

export async function saveLeadFieldMapping(ownerOpenId: string, input: { formId: string; metaFieldKey: string; customFieldId: number | null }) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  const [form] = await db.select({ formId: metaLeadForms.formId }).from(metaLeadForms).where(and(eq(metaLeadForms.ownerOpenId, ownerOpenId), eq(metaLeadForms.formId, input.formId))).limit(1);
  if (!form) throw new Error("Formulário não autorizado.");
  if (input.customFieldId !== null) {
    const [field] = await db.select({ id: metaLeadCustomFields.id }).from(metaLeadCustomFields).where(and(eq(metaLeadCustomFields.ownerOpenId, ownerOpenId), eq(metaLeadCustomFields.id, input.customFieldId))).limit(1);
    if (!field) throw new Error("Campo personalizado não encontrado.");
  }
  await db.insert(metaLeadFieldMappings).values({ ownerOpenId, formId: input.formId, metaFieldKey: input.metaFieldKey, customFieldId: input.customFieldId }).onDuplicateKeyUpdate({ set: { customFieldId: input.customFieldId, updatedAt: new Date() } });
  return { success: true };
}

export async function listLeadFieldMappings(ownerOpenId: string) {
  const db = await getDb();
  if (!db) throw new Error("Banco de dados indisponível.");
  return db.select({ formId: metaLeadFieldMappings.formId, metaFieldKey: metaLeadFieldMappings.metaFieldKey, customFieldId: metaLeadFieldMappings.customFieldId }).from(metaLeadFieldMappings).where(eq(metaLeadFieldMappings.ownerOpenId, ownerOpenId));
}

export async function getWebhookEndpointInfo(req: Request) {
  return { endpoint: `${callbackUrl(req).replace("/api/meta-leads/oauth/callback", "/api/webhooks/meta-leads")}`, oauthRedirectUri: callbackUrl(req), verifyToken: await getLeadWebhookVerificationToken(), fields: ["leadgen"], object: "page" };
}

export function registerMetaLeadsRoutes(app: Express) {
  startMetaLeadWebhookWorker();
  app.get("/api/meta-leads/oauth/callback", async (req: Request, res: Response) => {
    const metaError = typeof req.query.error_description === "string" ? req.query.error_description : typeof req.query.error === "string" ? req.query.error : "";
    if (metaError) {
      const query = new URLSearchParams({ meta_leads: "error", message: safeError(metaError) });
      res.redirect(302, `/?${query.toString()}#meta-leads`);
      return;
    }
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const state = typeof req.query.state === "string" ? req.query.state : "";
    if (!code || !state) { res.redirect(302, "/?meta_leads=cancelled#meta-leads"); return; }
    try {
      const db = await getDb();
      if (!db) throw new Error("Banco de dados indisponível.");
      const stateHash = createHash("sha256").update(state).digest("hex");
      const [stored] = await db.select().from(metaLeadStates).where(eq(metaLeadStates.stateHash, stateHash)).limit(1);
      if (!stored || stored.expiresAt.getTime() < Date.now()) { res.status(403).send("OAuth expirado ou inválido. Volte ao painel e conecte a Página novamente."); return; }
      await db.delete(metaLeadStates).where(eq(metaLeadStates.stateHash, stateHash));
      const userToken = await exchangeCode(code, stored.redirectUri);
      const credentials = await getAppCredentials();
      const tokenDiagnostic = await inspectMetaToken(userToken, credentials.appId, credentials.appSecret);
      const result = await persistConnections(stored.ownerOpenId, userToken);
      const query = new URLSearchParams({ meta_leads: "connected", pages: String(result.pages), savedPages: String(result.pagesSaved), failedPages: String(result.pagesFailed), accounts: String(result.accounts), savedAccounts: String(result.accountsSaved), forms: String(result.forms), webhooks: String(result.webhooksActive) });
      if (tokenDiagnostic.missingScopes.length) query.set("missingScopes", tokenDiagnostic.missingScopes.join(","));
      if (result.warnings.length) query.set("diagnostics", result.warnings.join(" · ").slice(0, 700));
      res.redirect(302, `/?${query.toString()}#meta-leads`);
    } catch (error) {
      const message = safeError(error);
      console.error("[Meta Leads] OAuth callback failed:", message);
      const query = new URLSearchParams({ meta_leads: "error", message });
      res.redirect(302, `/?${query.toString()}#meta-leads`);
    }
  });

  app.get("/api/webhooks/meta-leads", async (req: Request, res: Response) => {
    const mode = typeof req.query["hub.mode"] === "string" ? req.query["hub.mode"] : "";
    const token = typeof req.query["hub.verify_token"] === "string" ? req.query["hub.verify_token"] : "";
    const challenge = typeof req.query["hub.challenge"] === "string" ? req.query["hub.challenge"] : "";
    try {
      const expected = await getLeadWebhookVerificationToken();
      if (mode === "subscribe" && token && timingSafeEqual(Buffer.from(token), Buffer.from(expected))) { res.status(200).send(challenge); return; }
    } catch (error) { console.error("[Meta Leads] Webhook verification unavailable:", safeError(error)); }
    res.sendStatus(403);
  });

  app.post("/api/webhooks/meta-leads", async (req: Request, res: Response) => {
    let secret: string;
    try { secret = (await getAppCredentials()).appSecret; } catch { res.sendStatus(503); return; }
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    const signature = req.header("x-hub-signature-256");
    if (!verifyMetaWebhookSignature(rawBody, signature, secret)) { res.sendStatus(401); return; }
    try {
      const result = await handleMetaLeadWebhook(req.body);
      res.status(200).json(result);
    } catch (error) {
      console.error("[Meta Leads] Webhook delivery failed:", safeError(error));
      res.sendStatus(500);
    }
  });
}
