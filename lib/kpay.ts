import { env } from "cloudflare:workers";
import { RequestError } from "./micet-http";
import {
  constantTimeEqual,
  fenToYuan,
  hmacSha256Hex,
  paymentUrl,
  readRawBody,
  sha256Hex,
  yuanToFen,
  type Fields,
} from "./payment-common";

const utf8 = new TextEncoder();
const DEFAULT_API_BASE = "https://api.kaipay.cn";
const DEFAULT_CASHIER_ORIGIN = "https://pay.kaipay.cn";
const MAX_WEBHOOK_BYTES = 262_144;
const MAX_TIMESTAMP_SKEW_SECONDS = 300;
const HEX_64_PATTERN = /^[0-9a-f]{64}$/;
const ORDER_NO_PATTERN = /^[^\r\n\0]{1,100}$/;

export type KPayOrderStatus =
  | "requires_action"
  | "succeeded"
  | "failed"
  | "canceled"
  | "expired"
  | "refunded";

export type KPayNextAction =
  | { type: "open_checkout"; checkoutUrl: string; checkoutSessionId?: string }
  | { type: "redirect"; url: string }
  | { type: "retry"; retryAfterSeconds?: number; message?: string }
  | { type: "poll"; retryAfterSeconds?: number }
  | { type: "none" };

export type KPayOrderSnapshot = {
  orderNo: string;
  merchantOrderNo: string;
  amountFen: number;
  currency: string;
  status: KPayOrderStatus;
  expiresAt: number | null;
  provider: string | null;
  nextAction: KPayNextAction;
};

export type KPayCloseResult = {
  orderNo: string;
  merchantOrderNo?: string;
  amountFen?: number;
  status: KPayOrderStatus;
  idempotentReplay: boolean;
};

export type KPayWebhookEvent = {
  eventId: string;
  eventType: string;
  orderNo: string;
  merchantOrderNo: string;
  amountFen: number | null;
  actualAmountFen: number | null;
  currency: string;
  status: string;
  provider: string | null;
  payMethod: string | null;
  sandbox: boolean;
};

export class KPayGatewayError extends RequestError {
  constructor(
    readonly httpStatus: number,
    readonly gatewayCode: number | null,
    detail: string,
  ) {
    super(httpStatus >= 500 || httpStatus === 0 ? 503 : 502, `凯支付网关请求失败：${detail}`);
  }
}

function apiKey(): string {
  return env.KPAY_API_KEY?.trim() ?? "";
}

function apiSecret(): string {
  return env.KPAY_API_SECRET?.trim() ?? "";
}

function legacyWebhookSecrets(): string[] {
  const raw = env.KPAY_LEGACY_API_SECRETS?.trim();
  if (!raw) return [];
  return raw.split(",").map(item => item.trim()).filter(Boolean);
}

function parseBaseUrl(): URL {
  const raw = env.KPAY_BASE_URL?.trim() || DEFAULT_API_BASE;
  let url: URL;
  try {
    url = new URL(raw.replace(/\/+$/, ""));
  } catch {
    throw new RequestError(503, "凯支付网关地址配置无效。");
  }
  if (url.protocol !== "https:" || url.search || url.hash || url.username || url.password) {
    throw new RequestError(503, "凯支付网关地址配置无效。");
  }
  return url;
}

function apiBaseString(): string {
  const url = parseBaseUrl();
  const pathname = url.pathname.replace(/\/+$/, "");
  return url.origin + pathname;
}

export function kpayEnabled(): boolean {
  return Boolean(apiKey() && apiSecret());
}

export function isKpaySandbox(): boolean {
  const key = apiKey();
  if (key.startsWith("sbx_")) return true;
  try {
    const pathname = parseBaseUrl().pathname.replace(/\/+$/, "");
    return pathname === "/sandbox" || pathname.startsWith("/sandbox/");
  } catch {
    return false;
  }
}

function configuredCashierOrigin(): string | undefined {
  const raw = env.KPAY_CASHIER_ORIGIN?.trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw.replace(/\/+$/, ""));
  } catch {
    throw new RequestError(503, "凯支付收银台域名配置无效。");
  }
  if (url.protocol !== "https:" || url.search || url.hash || url.username || url.password || (url.pathname !== "/" && url.pathname !== "")) {
    throw new RequestError(503, "凯支付收银台域名配置无效。");
  }
  return url.origin;
}

export function resolveKpayCheckoutUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || /[\s\\]/.test(trimmed)) return null;
  const restrictedOrigin = configuredCashierOrigin();
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) return null;
    const baseOrigin = restrictedOrigin ?? DEFAULT_CASHIER_ORIGIN;
    try {
      const resolved = new URL(trimmed, baseOrigin);
      if (resolved.protocol === "https:" && resolved.origin === baseOrigin && !resolved.username && !resolved.password) {
        return resolved.href;
      }
    } catch { /* Malformed relative checkout path. */ }
    return null;
  }
  return paymentUrl(trimmed, restrictedOrigin);
}

function parseMerchantSelection(): { selectedMerchantCode?: string; selectedMerchantId?: number } {
  const code = env.KPAY_MERCHANT_CODE?.trim();
  if (code) {
    if (utf8.encode(code).byteLength > 64 || /[\r\n\0]/.test(code)) {
      throw new RequestError(503, "凯支付商户编码配置无效。");
    }
    return { selectedMerchantCode: code };
  }
  const rawId = env.KPAY_MERCHANT_ID?.trim();
  if (rawId) {
    if (!/^[1-9]\d{0,15}$/.test(rawId)) {
      throw new RequestError(503, "凯支付商户 ID 配置无效。");
    }
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new RequestError(503, "凯支付商户 ID 配置无效。");
    }
    return { selectedMerchantId: id };
  }
  return {};
}

function isPlainObject(value: unknown): value is Fields {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function parseStatus(value: unknown): KPayOrderStatus {
  if (
    value === "requires_action"
    || value === "succeeded"
    || value === "failed"
    || value === "canceled"
    || value === "expired"
    || value === "refunded"
  ) {
    return value;
  }
  throw new RequestError(502, "凯支付返回了未知订单状态。");
}

function parseNextAction(raw: unknown): KPayNextAction {
  if (!isPlainObject(raw)) return { type: "none" };
  const type = raw.type;
  if (type === "open_checkout") {
    const checkoutUrl = resolveKpayCheckoutUrl(raw.checkoutUrl);
    if (!checkoutUrl) throw new RequestError(502, "凯支付收银台地址无效。");
    return {
      type: "open_checkout",
      checkoutUrl,
      ...(typeof raw.checkoutSessionId === "string" && raw.checkoutSessionId ? { checkoutSessionId: raw.checkoutSessionId } : {}),
    };
  }
  if (type === "redirect") {
    const url = paymentUrl(raw.url, undefined);
    if (!url) throw new RequestError(502, "凯支付跳转地址无效。");
    return { type: "redirect", url };
  }
  if (type === "retry") {
    return {
      type: "retry",
      retryAfterSeconds: typeof raw.retryAfterSeconds === "number" && Number.isFinite(raw.retryAfterSeconds)
        ? raw.retryAfterSeconds : undefined,
      message: typeof raw.message === "string" ? raw.message : undefined,
    };
  }
  if (type === "poll") {
    return {
      type: "poll",
      retryAfterSeconds: typeof raw.retryAfterSeconds === "number" && Number.isFinite(raw.retryAfterSeconds)
        ? raw.retryAfterSeconds : undefined,
    };
  }
  if (type === "none") return { type: "none" };
  throw new RequestError(502, "凯支付返回了不支持的支付动作。");
}

function parseOrderSnapshot(data: Fields): KPayOrderSnapshot {
  const orderNo = typeof data.orderNo === "string" ? data.orderNo.trim() : "";
  const merchantOrderNo = typeof data.merchantOrderNo === "string" ? data.merchantOrderNo.trim() : "";
  const amountFen = yuanToFen(data.amount);
  const currency = typeof data.currency === "string" ? data.currency.trim().toUpperCase() : "";
  if (!ORDER_NO_PATTERN.test(orderNo) || !ORDER_NO_PATTERN.test(merchantOrderNo) || amountFen === null || currency !== "CNY") {
    throw new RequestError(502, "凯支付返回的订单信息无效。");
  }
  const status = parseStatus(data.status);
  let expiresAt: number | null = null;
  if (typeof data.expiresAt === "string" && data.expiresAt.trim()) {
    const parsed = Date.parse(data.expiresAt);
    if (Number.isFinite(parsed)) expiresAt = parsed;
  }
  const provider = typeof data.provider === "string" && data.provider.trim()
    ? data.provider.trim().slice(0, 32)
    : null;
  const nextAction = status === "requires_action" ? parseNextAction(data.nextAction) : { type: "none" as const };
  return { orderNo, merchantOrderNo, amountFen, currency, status, expiresAt, provider, nextAction };
}

async function kpayRequest(method: "GET" | "POST", pathAndQuery: string, body?: Fields): Promise<Fields> {
  const key = apiKey();
  const secret = apiSecret();
  if (!key || !secret) throw new RequestError(503, "凯支付 API 密钥未配置。");

  const url = new URL(apiBaseString() + pathAndQuery);
  const pathWithQuery = url.pathname + url.search;
  const rawBody = body !== undefined ? JSON.stringify(body) : "";
  const bodyBytes = utf8.encode(rawBody);
  const bodySha256 = await sha256Hex(bodyBytes);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const canonicalText = [method, pathWithQuery, timestamp, nonce, bodySha256].join("\n");
  const signature = await hmacSha256Hex(secret, canonicalText);

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Accept: "application/json",
        "X-API-Key": key,
        "X-KPay-Timestamp": timestamp,
        "X-KPay-Nonce": nonce,
        "X-KPay-Body-SHA256": bodySha256,
        "X-KPay-Signature-Method": "HMAC-SHA256",
        "X-KPay-Signature": signature,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? bodyBytes : undefined,
    });
  } catch {
    throw new RequestError(503, "凯支付网关连接中断，请稍后从原订单重试。");
  }

  const text = await response.text();
  let payload: Fields | null = null;
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (isPlainObject(parsed)) payload = parsed;
    } catch { /* Non-JSON error response. */ }
  }

  const code = typeof payload?.code === "number" ? payload.code : null;
  const msg = typeof payload?.msg === "string" && payload.msg.trim()
    ? payload.msg.trim().slice(0, 160)
    : `HTTP ${response.status}`;

  if (!response.ok || code !== 0 || !isPlainObject(payload?.data)) {
    console.error("KPay V3 request failed", method, url.pathname, response.status, code, msg);
    throw new KPayGatewayError(response.status, code, msg);
  }
  return payload.data;
}

export async function createKpayOrder(input: {
  merchantOrderNo: string;
  amountFen: number;
  productName: string;
  productDesc: string;
  siteOrigin: string;
}): Promise<KPayOrderSnapshot> {
  const notifyUrl = new URL("/api/payments/kpay", input.siteOrigin).href;
  const returnUrl = new URL("/api/payments/return", input.siteOrigin).href;
  if (!notifyUrl.startsWith("https://") || !returnUrl.startsWith("https://")) {
    throw new RequestError(503, "站点公网 HTTPS 地址配置无效。");
  }
  const merchant = parseMerchantSelection();
  const data = await kpayRequest("POST", "/pay/api/v3/order/create", {
    merchantOrderNo: input.merchantOrderNo,
    amount: fenToYuan(input.amountFen),
    paymentMode: "checkout",
    productName: input.productName,
    productDesc: input.productDesc,
    notifyUrl,
    returnUrl,
    ...merchant,
  });
  return parseOrderSnapshot(data);
}

export async function queryKpayOrder(orderNo: string): Promise<KPayOrderSnapshot> {
  if (!ORDER_NO_PATTERN.test(orderNo)) throw new RequestError(400, "凯支付平台订单号无效。");
  const data = await kpayRequest("GET", "/pay/api/v3/order/query?orderNo=" + encodeURIComponent(orderNo));
  return parseOrderSnapshot(data);
}

export async function closeKpayOrder(orderNo: string, reason = "用户主动取消"): Promise<KPayCloseResult> {
  if (!ORDER_NO_PATTERN.test(orderNo)) throw new RequestError(400, "凯支付平台订单号无效。");
  const cleanReason = reason.replace(/[\r\n\0]/g, " ").trim().slice(0, 200);
  const data = await kpayRequest("POST", "/pay/api/v3/order/close", {
    orderNo,
    ...(cleanReason ? { reason: cleanReason } : {}),
  });
  const returnedOrderNo = typeof data.orderNo === "string" ? data.orderNo.trim() : "";
  if (returnedOrderNo !== orderNo) throw new RequestError(502, "凯支付关单响应订单号不匹配。");
  const status = parseStatus(data.status);
  const merchantOrderNo = typeof data.merchantOrderNo === "string" && data.merchantOrderNo.trim()
    ? data.merchantOrderNo.trim() : undefined;
  const amountFen = data.amount !== undefined ? (yuanToFen(data.amount) ?? undefined) : undefined;
  return {
    orderNo: returnedOrderNo,
    merchantOrderNo,
    amountFen,
    status,
    idempotentReplay: data.idempotentReplay === true,
  };
}

function requiredHeader(headers: Headers, name: string, maxLen = 256): string {
  const value = headers.get(name)?.trim() ?? "";
  if (!value || value.length > maxLen || /[\r\n]/.test(value)) {
    throw new RequestError(400, "凯支付通知请求头无效。");
  }
  return value;
}

export async function readKpayWebhook(request: Request): Promise<KPayWebhookEvent> {
  const currentSecret = apiSecret();
  const secrets = [currentSecret, ...legacyWebhookSecrets()].filter(Boolean);
  if (!secrets.length) throw new RequestError(503, "凯支付 API 密钥未配置。");

  const raw = await readRawBody(request, MAX_WEBHOOK_BYTES);
  if (!raw.byteLength) throw new RequestError(400, "回调为空。");

  const headers = request.headers;
  const apiVersion = requiredHeader(headers, "x-kpay-api-version", 16);
  if (apiVersion !== "v3") throw new RequestError(400, "凯支付通知协议版本不受支持。");

  const eventHeader = requiredHeader(headers, "x-kpay-event", 128);
  const timestamp = requiredHeader(headers, "x-kpay-timestamp", 32);
  if (!/^\d{10,12}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_TIMESTAMP_SKEW_SECONDS) {
    throw new RequestError(401, "凯支付通知时间戳已过期。");
  }

  const nonce = requiredHeader(headers, "x-kpay-nonce", 256);
  const signatureMethod = requiredHeader(headers, "x-kpay-signature-method", 32);
  if (signatureMethod !== "HMAC-SHA256") {
    throw new RequestError(401, "凯支付通知签名算法无效。");
  }

  const bodyShaHeader = requiredHeader(headers, "x-kpay-body-sha256", 64);
  const signatureHeader = requiredHeader(headers, "x-kpay-signature", 64);
  if (!HEX_64_PATTERN.test(bodyShaHeader) || !HEX_64_PATTERN.test(signatureHeader)) {
    throw new RequestError(401, "凯支付通知签名头格式无效。");
  }

  const sandboxHeader = headers.get("x-kpay-sandbox")?.trim().toLowerCase() === "true";
  if (sandboxHeader && !isKpaySandbox()) {
    throw new RequestError(403, "正式环境拒绝沙箱支付通知。");
  }

  const calculatedBodySha256 = await sha256Hex(raw);
  if (!constantTimeEqual(calculatedBodySha256, bodyShaHeader)) {
    throw new RequestError(401, "凯支付通知正文校验失败。");
  }

  const stringToSign = [timestamp, nonce, eventHeader, calculatedBodySha256].join("\n");
  let verified = false;
  for (const secret of secrets) {
    const expected = await hmacSha256Hex(secret, stringToSign);
    if (constantTimeEqual(expected, signatureHeader)) {
      verified = true;
      break;
    }
  }
  if (!verified) throw new RequestError(401, "凯支付通知签名无效。");

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new RequestError(400, "回调格式无效。");
  }
  if (!isPlainObject(parsed)) throw new RequestError(400, "回调格式无效。");

  const bodySandbox = parsed.sandbox === true;
  if (bodySandbox && !isKpaySandbox()) {
    throw new RequestError(403, "正式环境拒绝沙箱支付通知。");
  }
  if (parsed.apiVersion !== "v3") {
    throw new RequestError(400, "凯支付通知正文字段不匹配。");
  }

  const eventId = typeof parsed.eventId === "string" ? parsed.eventId.trim() : "";
  const eventType = typeof parsed.eventType === "string" ? parsed.eventType.trim() : "";
  const orderNo = typeof parsed.orderNo === "string" ? parsed.orderNo.trim() : "";
  const merchantOrderNo = typeof parsed.merchantOrderNo === "string" ? parsed.merchantOrderNo.trim() : "";
  if (!eventId || eventId.length > 200 || eventType !== eventHeader || !ORDER_NO_PATTERN.test(orderNo) || !ORDER_NO_PATTERN.test(merchantOrderNo)) {
    throw new RequestError(400, "凯支付通知缺少必要订单字段。");
  }

  return {
    eventId,
    eventType,
    orderNo,
    merchantOrderNo,
    amountFen: yuanToFen(parsed.amount),
    actualAmountFen: yuanToFen(parsed.actualAmount),
    currency: typeof parsed.currency === "string" ? parsed.currency.trim().toUpperCase() : "",
    status: typeof parsed.status === "string" ? parsed.status.trim() : "",
    provider: typeof parsed.provider === "string" && parsed.provider.trim() ? parsed.provider.trim().slice(0, 32) : null,
    payMethod: typeof parsed.payMethod === "string" && parsed.payMethod.trim() ? parsed.payMethod.trim().slice(0, 32) : null,
    sandbox: sandboxHeader || bodySandbox,
  };
}
