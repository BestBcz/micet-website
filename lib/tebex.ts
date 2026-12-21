import { env } from "cloudflare:workers";
import { RequestError } from "./micet-http";
import { paymentUrl, type Fields } from "./xiaodou";

const utf8 = new TextEncoder();
const MAX_WEBHOOK_BYTES = 262_144;
const PACKAGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export type TebexWebhookEvent = {
  id: string;
  type: string;
  date?: string;
  subject: Fields;
};

async function sha256Hex(raw: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", raw);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    utf8.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, utf8.encode(message));
  return Array.from(new Uint8Array(mac), byte => byte.toString(16).padStart(2, "0")).join("");
}

function headlessBaseUrl(): string {
  const raw = env.TEBEX_HEADLESS_URL?.trim() || "https://headless.tebex.io";
  const url = new URL(raw.replace(/\/$/, ""));
  if (url.protocol !== "https:" || url.search || url.hash) {
    throw new RequestError(503, "Tebex 网关地址配置无效。");
  }
  return url.origin + url.pathname.replace(/\/$/, "");
}

export function tebexPackages(): Record<string, string> {
  const raw = env.TEBEX_PACKAGES?.trim();
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const id = typeof value === "number" && Number.isSafeInteger(value) && value > 0
        ? String(value)
        : typeof value === "string" ? value.trim() : "";
      if (PACKAGE_ID_PATTERN.test(id)) out[key] = id;
    }
    return out;
  } catch {
    return {};
  }
}

export function tebexPackageId(sku: string): string | null {
  return tebexPackages()[sku] ?? null;
}

export function tebexEnabled(): boolean {
  return Boolean(
    env.TEBEX_PUBLIC_TOKEN?.trim()
    && env.TEBEX_WEBHOOK_SECRET?.trim()
    && Object.keys(tebexPackages()).length > 0,
  );
}

export async function readTebexWebhook(request: Request): Promise<TebexWebhookEvent> {
  const secret = env.TEBEX_WEBHOOK_SECRET?.trim();
  if (!secret) throw new RequestError(503, "Tebex Webhook 密钥未配置。");

  const allowedIps = env.TEBEX_ALLOWED_IPS?.split(",").map(item => item.trim()).filter(Boolean) ?? [];
  if (allowedIps.length) {
    const clientIp = request.headers.get("cf-connecting-ip")?.trim() ?? "";
    if (!allowedIps.includes(clientIp)) throw new RequestError(404, "找不到页面。");
  }

  const signature = request.headers.get("x-signature")?.trim().toLowerCase() ?? "";
  if (!/^[0-9a-f]{64}$/.test(signature)) throw new RequestError(401, "Tebex 签名头无效。");

  const reader = request.body?.getReader();
  if (!reader) throw new RequestError(400, "回调为空。");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_WEBHOOK_BYTES) {
      await reader.cancel();
      throw new RequestError(413, "回调过大。");
    }
    chunks.push(value);
  }
  const raw = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    raw.set(chunk, offset);
    offset += chunk.length;
  }

  // Tebex X-Signature = HMAC-SHA256(key = webhook_secret, data = hex(SHA-256(raw_body)))
  const bodyHash = await sha256Hex(raw);
  const expected = await hmacSha256Hex(secret, bodyHash);
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  if (mismatch) throw new RequestError(401, "Tebex 签名无效。");

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new RequestError(400, "回调格式无效。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RequestError(400, "回调格式无效。");
  }
  const record = parsed as Fields;
  if (typeof record.id !== "string" || !record.id || typeof record.type !== "string" || !record.type) {
    throw new RequestError(400, "Tebex 回调缺少事件字段。");
  }
  const subject = record.subject && typeof record.subject === "object" && !Array.isArray(record.subject)
    ? (record.subject as Fields)
    : {};
  return {
    id: record.id,
    type: record.type,
    date: typeof record.date === "string" ? record.date : undefined,
    subject,
  };
}

async function tebexJson(path: string, body?: Fields, authHeader?: string): Promise<{ status: number; data: Fields | null; raw: string }> {
  const url = headlessBaseUrl() + path;
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
    headers: {
      Accept: "application/json",
      ...(authHeader ? { Authorization: authHeader } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => {
    throw new RequestError(503, "Tebex 支付网关连接中断，请稍后重试。");
  });
  const text = await response.text();
  let parsed: Fields | null = null;
  if (text) {
    try {
      const value: unknown = JSON.parse(text);
      if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as Fields;
    } catch { /* Non-JSON gateway error. */ }
  }
  return { status: response.status, data: parsed, raw: text };
}

function tebexErrorDetail(res: { status: number; data: Fields | null; raw: string }): string {
  const detail = res.data?.detail ?? res.data?.message ?? res.data?.error ?? res.data?.title;
  if (typeof detail === "string" && detail.trim()) return detail.trim().slice(0, 160);
  return res.raw.trim().slice(0, 160) || "HTTP " + res.status;
}

function tebexBasicAuth(token: string): string | undefined {
  const privateKey = env.TEBEX_PRIVATE_KEY?.trim();
  if (!privateKey) return undefined;
  return "Basic " + btoa(token + ":" + privateKey);
}

function extractCheckoutUrl(payload: Fields | null): string | null {
  const data = payload?.data as Fields | undefined;
  const links = data?.links as Fields | undefined;
  return paymentUrl(links?.checkout, env.TEBEX_CASHIER_ORIGIN?.trim() || undefined);
}

export async function createTebexBasket(input: {
  orderId: string;
  player: string;
  uuid: string;
  sku: string;
  packageId: string;
  ip: string;
  siteOrigin: string;
}): Promise<{ ident: string; checkoutUrl: string }> {
  const token = env.TEBEX_PUBLIC_TOKEN?.trim();
  if (!token) throw new RequestError(503, "Tebex 公共令牌未配置。");
  const auth = tebexBasicAuth(token);

  const basketBody: Fields = {
    username: input.player,
    complete_url: new URL("/api/payments/return", input.siteOrigin).href,
    cancel_url: new URL("/#orders", input.siteOrigin).href,
    complete_auto_redirect: true,
    ...(auth ? { ip_address: input.ip } : {}),
    custom: {
      orderId: input.orderId,
      uuid: input.uuid,
      sku: input.sku,
    },
  };
  const created = await tebexJson("/api/accounts/" + encodeURIComponent(token) + "/baskets", basketBody, auth);
  if (created.status < 200 || created.status >= 300) {
    const detail = tebexErrorDetail(created);
    console.error("Tebex create basket failed", created.status, detail);
    throw new RequestError(503, `Tebex 创建订单失败（HTTP ${created.status}）：${detail}`);
  }
  const ident = (created.data?.data as Fields | undefined)?.ident;
  if (typeof ident !== "string" || !ident) {
    console.error("Tebex create basket missing ident", created.raw.slice(0, 200));
    throw new RequestError(503, "Tebex 未返回有效的购物车编号。");
  }

  const updated = await tebexJson("/api/baskets/" + encodeURIComponent(ident) + "/packages", {
    package_id: input.packageId,
    quantity: 1,
    custom: {
      orderId: input.orderId,
    },
  });
  if (updated.status < 200 || updated.status >= 300) {
    const detail = tebexErrorDetail(updated);
    console.error("Tebex add package failed", updated.status, detail);
    throw new RequestError(503, `Tebex 添加商品失败（HTTP ${updated.status}）：${detail}`);
  }

  let checkoutUrl = extractCheckoutUrl(updated.data) ?? extractCheckoutUrl(created.data);
  if (!checkoutUrl) {
    const fetched = await getTebexBasket(ident);
    checkoutUrl = fetched?.checkoutUrl ?? null;
  }
  if (!checkoutUrl) {
    console.error("Tebex checkout URL missing", ident);
    throw new RequestError(503, "Tebex 收银台地址无效。");
  }
  return { ident, checkoutUrl };
}

export async function getTebexBasket(ident: string): Promise<{ complete: boolean; checkoutUrl: string | null } | null> {
  const token = env.TEBEX_PUBLIC_TOKEN?.trim();
  if (!token) return null;
  const response = await tebexJson(
    "/api/accounts/" + encodeURIComponent(token) + "/baskets/" + encodeURIComponent(ident),
    undefined,
    tebexBasicAuth(token),
  );
  if (response.status === 404) return null;
  if (response.status < 200 || response.status >= 300) {
    console.error("Tebex get basket failed", response.status, tebexErrorDetail(response));
    throw new RequestError(502, "Tebex 订单状态查询失败。");
  }
  const data = response.data?.data as Fields | undefined;
  return {
    complete: data?.complete === true,
    checkoutUrl: extractCheckoutUrl(response.data),
  };
}
