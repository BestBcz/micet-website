import { env } from "cloudflare:workers";
import { catalog, type Link } from "./micet-data";
import { orderLookupKey, unlockOrders } from "./shop-lookup";
import { json, RequestError } from "./micet-http";
import type { Fields } from "./payment-common";
import {
  closeKpayOrder,
  createKpayOrder,
  kpayEnabled,
  KPayGatewayError,
  queryKpayOrder,
  readKpayWebhook,
  type KPayOrderSnapshot,
} from "./kpay";
import { createTebexBasket, getTebexBasket, readTebexWebhook, tebexEnabled, tebexPackageId, tebexPackages } from "./tebex";

export type ShopChannel = "KPAY" | "TEBEX";

type ShopOrder = {
  id: string;
  uuid: string;
  player: string;
  sku: string;
  amount: number;
  channel: string;
  status: string;
  created_at: number;
  pay_url: string | null;
  qr_url: string | null;
  expires_at: number | null;
  next_check: number;
  detail: string | null;
  lookup_key: string | null;
  cashier_version: number;
  attempt_request: string | null;
  attempt_until: number;
};

type StateExtras = {
  attemptRequest?: string;
  detail?: string;
};

const KPAY_DEFAULT_TTL_MS = 15 * 60_000;

function parsePriceFen(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isSafeInteger(raw) && raw >= 1 && raw <= 999_999_999 ? raw : null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return /^[1-9]\d{0,8}$/.test(trimmed) ? Number(trimmed) : null;
  }
  return null;
}

function priceMapFromEnv(): Record<string, number> {
  const raw = env.MICET_PRICES_FEN?.trim();
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const fen = parsePriceFen(value);
      if (fen !== null) out[key] = fen;
    }
    return out;
  } catch {
    return {};
  }
}

export function availableChannels(): ShopChannel[] {
  return [
    ...(kpayEnabled() ? (["KPAY"] as const) : []),
    ...(tebexEnabled() ? (["TEBEX"] as const) : []),
  ];
}

export function products() {
  const jsonPrices = priceMapFromEnv();
  const tebexMap = tebexPackages();
  const envMap = env as unknown as Record<string, unknown>;
  return catalog.map(item => {
    const direct = parsePriceFen(envMap[item.priceEnv]);
    const amount = direct ?? jsonPrices[item.name] ?? null;
    return { ...item, amount, tebex: Boolean(tebexMap[item.name]) };
  });
}

export const shopCatalog = () => json({ products: products(), channels: availableChannels() });

const exposed = (o: ShopOrder) => ({
  id: o.id,
  player: o.player,
  sku: o.sku,
  amount: o.amount,
  channel: o.channel,
  status: o.status,
  created_at: o.created_at,
  expires_at: o.expires_at,
  detail: o.detail,
  pay_url: o.status === "pending" && Number(o.expires_at) > Date.now() ? o.pay_url : null,
  qr_url: o.status === "pending" && Number(o.expires_at) > Date.now() ? o.qr_url : null,
});

function visibleOrders(db: D1Database, account: string | null, guest: string | null, key: string | null, suffix: string, ...args: string[]) {
  return key
    ? db.prepare("SELECT * FROM shop_orders WHERE lookup_key=? " + suffix).bind(key, ...args)
    : db.prepare("SELECT * FROM shop_orders WHERE lookup_key IS NULL AND buyer IN (?,?) " + suffix).bind(account, guest, ...args);
}

export async function shopOrders(db: D1Database, account: string | null, guest: string | null, key: string | null) {
  if (!account && !guest && !key) return json({ orders: [], unlocked: false });
  const rows = await visibleOrders(db, account, guest, key, "ORDER BY created_at DESC LIMIT 100").all<ShopOrder>();
  return json({ orders: rows.results.map(exposed), unlocked: Boolean(key) });
}

const merchantOrder = (db: D1Database, id: string) => db.prepare("SELECT * FROM shop_orders WHERE id=?").bind(id).first<ShopOrder>();

function formatKpayDetail(orderNo: string, provider?: string | null): string {
  const cleanOrderNo = orderNo.trim().slice(0, 64);
  const cleanProvider = provider?.trim().slice(0, 32);
  return cleanProvider ? `KPay ${cleanOrderNo} (${cleanProvider})` : `KPay ${cleanOrderNo}`;
}

export async function resolveRecipient(db: D1Database, player: unknown, sku: unknown, connected: boolean): Promise<Link | null> {
  if (typeof player !== "string" || !/^[A-Za-z0-9_]{1,16}$/.test(player)) throw new RequestError(400, "请输入 1–16 位游戏 ID，仅限字母、数字和下划线。");
  if (!products().some(item => item.name === sku && item.amount)) throw new RequestError(400, "商品尚未开放。");
  if (!connected) throw new RequestError(503, "游戏服桥接暂时离线，请稍后重试。");
  const id = "recipient:" + player.toLowerCase() + ":" + sku;
  const now = Date.now();
  await db.prepare("INSERT INTO bridge_jobs(id,owner,kind,mode,payload,status,created_at,expires_at) " +
    "SELECT ?,'minecraft:shop','shop-recipient','bridge',?,'queued',?,? WHERE " +
    "(SELECT COUNT(*) FROM bridge_jobs WHERE kind='shop-recipient' AND expires_at>? AND status IN ('queued','leased'))<24 " +
    "ON CONFLICT(id) DO UPDATE SET status='queued',created_at=excluded.created_at,expires_at=excluded.expires_at,result=NULL,lease=NULL,lease_until=NULL WHERE bridge_jobs.expires_at<=?")
    .bind(id, JSON.stringify({ player, sku }), now, now + 60_000, now, now).run();
  const job = await db.prepare("SELECT status,result FROM bridge_jobs WHERE id=? AND expires_at>?").bind(id, now).first<{ status: string; result: string | null }>();
  if (!job) throw new RequestError(429, "游戏服核验繁忙，请稍后再试。");
  if (job.status === "failed") throw new RequestError(503, "游戏档案核验失败，请稍后再试。");
  if (job.status !== "done") return null;
  const result = JSON.parse(job.result ?? "null");
  if (result?.found === false) throw new RequestError(404, "未找到唯一匹配的玩家档案，请核对游戏 ID。");
  if (typeof result?.player !== "string" || result.player.toLowerCase() !== player.toLowerCase() ||
      !/^[A-Za-z0-9_]{1,16}$/.test(result.player) || typeof result.uuid !== "string" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(result.uuid) || typeof result.owned !== "boolean") {
    throw new RequestError(503, "游戏服未能确认收货角色。");
  }
  if (result.owned) throw new RequestError(409, "这位玩家已经拥有该商品。");
  return { uuid: result.uuid.toLowerCase(), player: result.player };
}

export async function checkout(db: D1Database, request: Request, body: Fields, link: Link, buyer: string) {
  const item = products().find(i => i.name === body.sku);
  const channel = body.channel as ShopChannel;
  if (!item || !availableChannels().includes(channel) || !item.amount) throw new RequestError(400, "商品或支付渠道未开放。");
  if (channel === "TEBEX" && !tebexPackageId(item.name)) throw new RequestError(400, "该商品尚未绑定 Tebex 套餐。");
  if (body.amount !== item.amount) throw new RequestError(409, "商品价格已变更，请重新打开商店确认。");
  const key = await orderLookupKey(db, request, body, true);
  const now = Date.now();
  const inserted = await db.prepare("INSERT OR IGNORE INTO shop_orders(id,uuid,player,sku,amount,channel,status,created_at,next_check,buyer,lookup_key) " +
    "SELECT ?,?,?,?,?,?,'pending',?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM shop_orders WHERE uuid=? AND sku=? AND status IN ('paid','delivered','review','refund_review','duplicate'))")
    .bind("MC" + crypto.randomUUID().replaceAll("-", ""), link.uuid, link.player, item.name, item.amount, channel, now, now + 60_000, buyer, key, link.uuid, item.name).run();
  const order = await db.prepare("SELECT * FROM shop_orders WHERE buyer=? AND uuid=? AND sku=? AND status='pending'")
    .bind(buyer, link.uuid, item.name).first<ShopOrder>();
  if (!order) throw new RequestError(409, "该角色已有此商品或有订单正在处理，请稍后再试。");
  if (!order.lookup_key) throw new RequestError(409, "已有历史待付订单，请从原购买记录继续。");
  if (order.lookup_key !== key) throw new RequestError(409, "已有待付订单，请使用下单时的查询账号和密码。");
  if (order.amount !== item.amount || order.channel !== channel) {
    throw new RequestError(409, "你已为该角色创建过待付订单，请在「我的订单」继续付款或关闭原订单后再下单。");
  }
  if (order.channel === "TEBEX") {
    if (inserted.meta.changes) await createTebexCashier(db, request, order);
    else await recoverTebexCashier(db, request, order);
  } else if (order.channel === "KPAY") {
    if (inserted.meta.changes) await createKpayCashier(db, order);
    else await recoverKpayCashier(db, order);
  }
  return unlockOrders(db, request, key, json({ order: exposed((await merchantOrder(db, order.id))!) }));
}

async function createTebexCashier(db: D1Database, request: Request, order: ShopOrder) {
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip) throw new RequestError(503, "支付入口未取得买家公网地址。");
  const packageId = tebexPackageId(order.sku);
  if (!packageId) throw new RequestError(400, "该商品尚未绑定 Tebex 套餐。");
  const basket = await createTebexBasket({
    orderId: order.id,
    player: order.player,
    uuid: order.uuid,
    sku: order.sku,
    packageId,
    ip,
    siteOrigin: env.MICET_SITE_ORIGIN!,
  });
  const until = Date.now() + 2 * 60 * 60_000;
  await db.prepare("UPDATE shop_orders SET pay_url=?,qr_url=NULL,expires_at=?,attempt_request=?,attempt_until=0,cashier_version=cashier_version+1 " +
    "WHERE id=? AND status='pending' AND cashier_version=?")
    .bind(basket.checkoutUrl, until, basket.ident, order.id, order.cashier_version).run();
}

async function recoverTebexCashier(db: D1Database, request: Request, order: ShopOrder) {
  if (order.status !== "pending") return;
  if (order.attempt_request) {
    const basket = await getTebexBasket(order.attempt_request);
    if (basket?.complete) {
      await applyState(db, order, "PAYMENT_SUCCEEDED", order.amount);
      return;
    }
    if (basket?.checkoutUrl) {
      const until = Date.now() + 2 * 60 * 60_000;
      await db.prepare("UPDATE shop_orders SET pay_url=?,qr_url=NULL,expires_at=?,cashier_version=cashier_version+1 " +
        "WHERE id=? AND status='pending' AND cashier_version=?")
        .bind(basket.checkoutUrl, until, order.id, order.cashier_version).run();
      return;
    }
  }
  await createTebexCashier(db, request, order);
}

async function createKpayCashier(db: D1Database, order: ShopOrder) {
  const item = catalog.find(entry => entry.name === order.sku);
  const productName = (item?.kind === "rank" ? "MiCet 永久 Rank " : "MiCet 永久称号 ") + order.sku;
  const productDesc = `MiCet 玩家 ${order.player} 永久解锁 ${order.sku}`;
  let snapshot: KPayOrderSnapshot;
  try {
    snapshot = await createKpayOrder({
      merchantOrderNo: order.id,
      amountFen: order.amount,
      productName,
      productDesc,
      siteOrigin: env.MICET_SITE_ORIGIN!,
    });
  } catch (error) {
    if (error instanceof KPayGatewayError && [400, 422].includes(error.httpStatus) && !order.attempt_request && order.expires_at === null) {
      await db.prepare("UPDATE shop_orders SET status='failed' WHERE id=? AND status='pending' AND attempt_request IS NULL AND expires_at IS NULL AND cashier_version=?")
        .bind(order.id, order.cashier_version).run();
    }
    throw error;
  }
  return acceptKpaySnapshot(db, order, snapshot);
}

async function acceptKpaySnapshot(
  db: D1Database,
  order: ShopOrder,
  snapshot: KPayOrderSnapshot,
  checking = false,
): Promise<"active" | "retry" | "wait" | "terminal"> {
  if (snapshot.merchantOrderNo !== order.id || snapshot.amountFen !== order.amount || snapshot.currency !== "CNY") {
    throw new RequestError(502, "凯支付网关订单不匹配。");
  }
  if (order.attempt_request && snapshot.orderNo !== order.attempt_request) {
    throw new RequestError(502, "凯支付平台订单号不匹配。");
  }
  const detail = formatKpayDetail(snapshot.orderNo, snapshot.provider);
  if (snapshot.status === "succeeded") {
    await applyState(db, order, "PAYMENT_SUCCEEDED", order.amount, undefined, { attemptRequest: snapshot.orderNo, detail });
    return "terminal";
  }
  if (snapshot.status === "failed") {
    await applyState(db, order, "PAYMENT_FAILED", 0, undefined, { attemptRequest: snapshot.orderNo });
    return "terminal";
  }
  if (snapshot.status === "canceled" || snapshot.status === "expired") {
    await applyState(db, order, "PAYMENT_CLOSED", 0, undefined, { attemptRequest: snapshot.orderNo });
    return "terminal";
  }
  if (snapshot.status === "refunded") {
    await applyState(db, order, "REFUND_SUCCEEDED", order.amount, undefined, { attemptRequest: snapshot.orderNo });
    return "terminal";
  }

  // status === "requires_action"
  const now = Date.now();
  const action = snapshot.nextAction;
  if (action.type === "open_checkout" || action.type === "redirect") {
    const payUrl = action.type === "open_checkout" ? action.checkoutUrl : action.url;
    const until = snapshot.expiresAt ?? (order.expires_at && order.expires_at > now ? order.expires_at : now + KPAY_DEFAULT_TTL_MS);
    if (until <= now) {
      const changed = await db.prepare("UPDATE shop_orders SET pay_url=NULL,qr_url=NULL,expires_at=?,attempt_request=COALESCE(attempt_request,?),attempt_until=0,cashier_version=cashier_version+1 " +
        "WHERE id=? AND status='pending' AND cashier_version=?")
        .bind(until, snapshot.orderNo, order.id, order.cashier_version).run();
      if (changed.meta.changes) {
        order.cashier_version++;
        order.attempt_request = order.attempt_request ?? snapshot.orderNo;
      }
      return "wait";
    }
    if (!checking || order.pay_url !== payUrl || order.attempt_request !== snapshot.orderNo || order.expires_at !== until) {
      const changed = await db.prepare("UPDATE shop_orders SET pay_url=?,qr_url=NULL,expires_at=?,attempt_request=COALESCE(attempt_request,?),attempt_until=0,cashier_version=cashier_version+1 " +
        "WHERE id=? AND status='pending' AND cashier_version=?")
        .bind(payUrl, until, snapshot.orderNo, order.id, order.cashier_version).run();
      if (changed.meta.changes) {
        order.cashier_version++;
        order.attempt_request = order.attempt_request ?? snapshot.orderNo;
      }
    }
    return "active";
  }

  const changed = await db.prepare("UPDATE shop_orders SET pay_url=NULL,qr_url=NULL,attempt_request=COALESCE(attempt_request,?),attempt_until=0,cashier_version=cashier_version+1 " +
    "WHERE id=? AND status='pending' AND cashier_version=?")
    .bind(snapshot.orderNo, order.id, order.cashier_version).run();
  if (changed.meta.changes) {
    order.cashier_version++;
    order.attempt_request = order.attempt_request ?? snapshot.orderNo;
  }
  return action.type === "retry" ? "retry" : "wait";
}

async function recoverKpayCashier(db: D1Database, order: ShopOrder) {
  if (order.status !== "pending") return;
  if (!order.attempt_request) {
    await createKpayCashier(db, order);
    return;
  }
  const snapshot = await queryKpayOrder(order.attempt_request);
  const state = await acceptKpaySnapshot(db, order, snapshot, false);
  if (state === "retry") {
    const fresh = await merchantOrder(db, order.id);
    if (fresh && fresh.status === "pending") await createKpayCashier(db, fresh);
  }
}

async function applyState(db: D1Database, order: ShopOrder, type: string, amount: number, eventId?: string, extras?: StateExtras) {
  const id = order.id, now = Date.now();
  const statements: D1PreparedStatement[] = [];
  // Every transition is monotonic and replay-safe across both webhook and query paths.
  if (type === "PAYMENT_SUCCEEDED") {
    if (amount !== order.amount) throw new RequestError(409, "实付金额不匹配。");
    // A late first payment wins over an unpaid replacement. If both settle, only one can grant the Tag.
    statements.push(db.prepare("UPDATE shop_orders SET status='closed',pay_url=NULL,qr_url=NULL WHERE id<>? AND uuid=? AND sku=? AND status='pending' AND EXISTS(SELECT 1 FROM shop_orders WHERE id=? AND status IN ('pending','closed','failed'))")
      .bind(id, order.uuid, order.sku, id));
    statements.push(db.prepare("UPDATE shop_orders SET status=CASE WHEN EXISTS (SELECT 1 FROM shop_orders s WHERE s.id<>? AND s.uuid=? AND s.sku=? AND s.status IN ('paid','delivered','review','refund_review')) THEN 'duplicate' ELSE 'paid' END," +
      "pay_url=NULL,qr_url=NULL,attempt_request=COALESCE(attempt_request,?),detail=COALESCE(detail,?) WHERE id=? AND status IN ('pending','closed','failed')")
      .bind(id, order.uuid, order.sku, extras?.attemptRequest ?? null, extras?.detail ?? null, id));
    statements.push(db.prepare("INSERT OR IGNORE INTO bridge_jobs(id,owner,kind,mode,payload,status,created_at) SELECT id,?,'shop-deliver','bridge',?,'queued',? FROM shop_orders WHERE id=? AND status='paid'")
      .bind("minecraft:" + order.uuid, JSON.stringify({ uuid: order.uuid, player: order.player, sku: order.sku }), now, id));
  } else if (type === "REFUND_SUCCEEDED") {
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > order.amount) throw new RequestError(409, "退款金额不匹配。");
    statements.push(db.prepare("UPDATE shop_orders SET status=CASE WHEN status IN ('delivered','review','duplicate','refund_review') OR ?<>amount OR EXISTS(SELECT 1 FROM bridge_jobs WHERE id=? AND lease IS NOT NULL) THEN 'refund_review' ELSE 'refunded' END," +
      "attempt_request=COALESCE(attempt_request,?),detail='退款已记录' WHERE id=?")
      .bind(amount, id, extras?.attemptRequest ?? null, id));
    statements.push(db.prepare("UPDATE bridge_jobs SET status='cancelled' WHERE id=? AND kind='shop-deliver'").bind(id));
  } else if (type === "PAYMENT_CLOSED" || type === "PAYMENT_FAILED") {
    statements.push(db.prepare("UPDATE shop_orders SET status=?,pay_url=NULL,qr_url=NULL,attempt_request=COALESCE(attempt_request,?) WHERE id=? AND status='pending'")
      .bind(type === "PAYMENT_CLOSED" ? "closed" : "failed", extras?.attemptRequest ?? null, id));
  } else if (type !== "REFUND_FAILED") {
    throw new RequestError(400, "未知支付事件。");
  }
  if (eventId) {
    statements.push(db.prepare("INSERT INTO shop_events(id,order_id,kind,amount,created_at) VALUES(?,?,?,?,?)").bind(eventId, id, type, amount, now));
  }
  if (statements.length) await db.batch(statements);
}

export async function continuePayment(db: D1Database, request: Request, body: Fields, account: string | null, guest: string | null, key: string | null) {
  if (Object.keys(body).length !== 1 || typeof body.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(body.id)) throw new RequestError(400, "订单号无效。");
  const order = await visibleOrders(db, account, guest, key, "AND id=?", body.id).first<ShopOrder>();
  if (!order) throw new RequestError(404, "找不到该订单。");
  if (order.channel === "KPAY") {
    await recoverKpayCashier(db, order);
  } else if (order.channel === "TEBEX") {
    await recoverTebexCashier(db, request, order);
  } else if (order.status === "pending") {
    throw new RequestError(410, "该旧支付渠道已下线，请关闭此订单后重新下单。");
  }
  return json({ order: exposed((await merchantOrder(db, order.id))!) });
}

async function closeKpayBeforeCancel(db: D1Database, order: ShopOrder): Promise<"close" | "synced"> {
  const orderNo = order.attempt_request!;
  const validateClose = (res: { merchantOrderNo?: string; amountFen?: number }) => {
    if (res.merchantOrderNo && res.merchantOrderNo !== order.id) throw new RequestError(502, "凯支付关单响应商户单号不匹配。");
    if (res.amountFen !== undefined && res.amountFen !== order.amount) throw new RequestError(502, "凯支付关单响应金额不匹配。");
  };

  try {
    const closed = await closeKpayOrder(orderNo, "用户主动取消");
    validateClose(closed);
    if (closed.status === "canceled") return "close";
    if (closed.status === "succeeded") {
      await applyState(db, order, "PAYMENT_SUCCEEDED", order.amount, undefined, { attemptRequest: orderNo, detail: formatKpayDetail(orderNo) });
      return "synced";
    }
  } catch {
    // Timeout, code=7, or state conflict: query the V3 order first per KPay close-order spec.
  }

  const queried = await queryKpayOrder(orderNo);
  const state = await acceptKpaySnapshot(db, order, queried, true);
  if (state === "terminal") return "synced";
  if (queried.status === "requires_action") {
    const retried = await closeKpayOrder(orderNo, "用户主动取消");
    validateClose(retried);
    if (retried.status === "canceled") return "close";
  }
  throw new RequestError(502, "支付平台暂未确认关单，请稍后重试。");
}

export async function cancelOrder(db: D1Database, body: Fields, account: string | null, guest: string | null, key: string | null) {
  if (Object.keys(body).length !== 1 || typeof body.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(body.id)) throw new RequestError(400, "订单号无效。");
  const order = await visibleOrders(db, account, guest, key, "AND id=?", body.id).first<ShopOrder>();
  if (!order) throw new RequestError(404, "找不到该订单。");
  if (order.status === "closed" || order.status === "failed") return json({ order: exposed(order) });
  if (order.status !== "pending") throw new RequestError(409, "当前订单状态不支持关闭。");

  // Best-effort / protocol-compliant remote close before closing locally so paid orders are never discarded.
  if (order.channel === "KPAY" && kpayEnabled() && order.attempt_request) {
    const outcome = await closeKpayBeforeCancel(db, order);
    if (outcome === "synced") return json({ order: exposed((await merchantOrder(db, order.id))!) });
  } else if (order.channel === "TEBEX" && env.TEBEX_PUBLIC_TOKEN && order.attempt_request) {
    try {
      const basket = await getTebexBasket(order.attempt_request);
      if (basket?.complete) {
        await applyState(db, order, "PAYMENT_SUCCEEDED", order.amount);
        return json({ order: exposed((await merchantOrder(db, order.id))!) });
      }
    } catch { /* Allow cancelling if gateway check is temporarily unavailable. */ }
  }

  await db.prepare("UPDATE shop_orders SET status='closed',pay_url=NULL,qr_url=NULL,attempt_until=0," +
    "next_check=?,cashier_version=cashier_version+1,detail=COALESCE(detail,'买家已关闭订单') " +
    "WHERE id=? AND status='pending' AND cashier_version=?")
    .bind(Date.now() + 86_400_000, order.id, order.cashier_version).run();
  return json({ order: exposed((await merchantOrder(db, order.id))!) });
}

export async function kpayPaymentEvent(db: D1Database, request: Request) {
  const event = await readKpayWebhook(request);
  if (event.eventType !== "payment.order.paid") {
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }

  const order = await merchantOrder(db, event.merchantOrderNo);
  if (!order || order.channel !== "KPAY") throw new RequestError(409, "支付事件与订单不符。");
  if (order.attempt_request && order.attempt_request !== event.orderNo) {
    throw new RequestError(409, "支付事件平台单号不符。");
  }
  if (event.status !== "paid" || event.currency !== "CNY") {
    throw new RequestError(409, "凯支付订单状态或币种不符。");
  }
  if (event.amountFen !== order.amount || event.actualAmountFen !== order.amount) {
    throw new RequestError(409, "实付金额不匹配。");
  }

  const eventId = "kpay:" + event.eventId;
  const detail = formatKpayDetail(event.orderNo, event.provider ?? event.payMethod);
  const recorded = async () => {
    const prior = await db.prepare("SELECT order_id,kind,amount FROM shop_events WHERE id=?").bind(eventId).first();
    if (prior && (prior.order_id !== order.id || prior.kind !== "PAYMENT_SUCCEEDED" || prior.amount !== order.amount)) {
      throw new RequestError(409, "支付事件冲突。");
    }
    return Boolean(prior);
  };

  if (!await recorded()) {
    try {
      await applyState(db, order, "PAYMENT_SUCCEEDED", order.amount, eventId, {
        attemptRequest: event.orderNo,
        detail,
      });
    } catch (error) {
      if (!await recorded()) throw error;
    }
  }
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

function extractTebexOrderId(subject: Fields): string | null {
  const fromCustom = (obj: unknown) => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    const rec = obj as Fields;
    const raw = rec.orderId ?? rec.order_id;
    return typeof raw === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : null;
  };
  const direct = fromCustom(subject.custom);
  if (direct) return direct;
  if (Array.isArray(subject.products)) {
    for (const item of subject.products) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const nested = fromCustom((item as Fields).custom);
        if (nested) return nested;
      }
    }
  }
  return null;
}

export async function tebexPaymentEvent(db: D1Database, request: Request) {
  const event = await readTebexWebhook(request);
  if (event.type === "validation.webhook") return json({ id: event.id });

  const subject = event.subject;
  const orderId = extractTebexOrderId(subject);
  const order = orderId ? await merchantOrder(db, orderId) : null;
  if (!order) return json({ ok: true, ignored: true });
  if (order.channel !== "TEBEX") throw new RequestError(409, "支付事件与订单不符。");

  const eventId = "tebex:" + event.id;
  const txId = typeof subject.transaction_id === "string" ? subject.transaction_id.trim().slice(0, 64) : "";
  const recordCheck = async (kind: string, amount: number) => {
    const prior = await db.prepare("SELECT order_id,kind,amount FROM shop_events WHERE id=?").bind(eventId).first();
    if (prior && (prior.order_id !== order.id || prior.kind !== kind || prior.amount !== amount)) {
      throw new RequestError(409, "支付事件冲突。");
    }
    return Boolean(prior);
  };

  if (event.type === "payment.completed") {
    const status = subject.status && typeof subject.status === "object" && !Array.isArray(subject.status)
      ? (subject.status as Fields) : null;
    if (status && status.id !== 1 && !(typeof status.description === "string" && /complete/i.test(status.description))) {
      throw new RequestError(409, "Tebex 支付状态未完成。");
    }
    const expectedPkg = tebexPackageId(order.sku);
    if (expectedPkg && Array.isArray(subject.products)) {
      const matched = subject.products.some(item => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return false;
        const rec = item as Fields;
        const pid = rec.id ?? rec.package_id;
        return (typeof pid === "string" || typeof pid === "number") && String(pid).trim() === expectedPkg;
      });
      if (!matched) throw new RequestError(409, "Tebex 商品与订单不符。");
    }
    if (!await recordCheck("PAYMENT_SUCCEEDED", order.amount)) {
      try {
        await applyState(db, order, "PAYMENT_SUCCEEDED", order.amount, eventId, txId ? { detail: "Tebex " + txId } : undefined);
      } catch (error) {
        if (!await recordCheck("PAYMENT_SUCCEEDED", order.amount)) throw error;
      }
    }
    return json({ ok: true });
  }

  if (event.type === "payment.declined") {
    if (!await recordCheck("PAYMENT_FAILED", 0)) {
      try {
        await applyState(db, order, "PAYMENT_FAILED", 0, eventId);
      } catch (error) {
        if (!await recordCheck("PAYMENT_FAILED", 0)) throw error;
      }
    }
    return json({ ok: true });
  }

  if (event.type === "payment.refunded") {
    if (!await recordCheck("REFUND_SUCCEEDED", order.amount)) {
      try {
        await applyState(db, order, "REFUND_SUCCEEDED", order.amount, eventId);
      } catch (error) {
        if (!await recordCheck("REFUND_SUCCEEDED", order.amount)) throw error;
      }
    }
    return json({ ok: true });
  }

  if (event.type === "payment.dispute.opened" || event.type === "payment.dispute.lost") {
    const kind = event.type === "payment.dispute.lost" ? "DISPUTE_LOST" : "DISPUTE_OPENED";
    const note = event.type === "payment.dispute.lost" ? "Tebex 争议判负" : "Tebex 争议已开启";
    if (!await recordCheck(kind, order.amount)) {
      try {
        await db.batch([
          db.prepare("UPDATE shop_orders SET status=CASE WHEN status IN ('paid','delivered','review','duplicate','refund_review') THEN 'refund_review' ELSE status END,detail=? WHERE id=?")
            .bind(note, order.id),
          db.prepare("UPDATE bridge_jobs SET status='cancelled' WHERE id=? AND kind='shop-deliver' AND lease IS NULL").bind(order.id),
          db.prepare("INSERT INTO shop_events(id,order_id,kind,amount,created_at) VALUES(?,?,?,?,?)")
            .bind(eventId, order.id, kind, order.amount, Date.now()),
        ]);
      } catch (error) {
        if (!await recordCheck(kind, order.amount)) throw error;
      }
    }
    return json({ ok: true });
  }

  if (event.type === "payment.dispute.won" || event.type === "payment.dispute.closed") {
    const kind = event.type === "payment.dispute.won" ? "DISPUTE_WON" : "DISPUTE_CLOSED";
    await db.prepare("INSERT OR IGNORE INTO shop_events(id,order_id,kind,amount,created_at) VALUES(?,?,?,?,?)")
      .bind(eventId, order.id, kind, order.amount, Date.now()).run();
    return json({ ok: true });
  }

  return json({ ok: true, ignored: true });
}

async function reconcileOne(db: D1Database, order: ShopOrder) {
  if (order.channel === "KPAY") {
    if (!kpayEnabled()) return;
    if (order.attempt_request) {
      const snapshot = await queryKpayOrder(order.attempt_request);
      await acceptKpaySnapshot(db, order, snapshot, true);
      return;
    }
    if (order.status === "pending" && order.expires_at === null && Date.now() - order.created_at > KPAY_DEFAULT_TTL_MS) {
      await db.prepare("UPDATE shop_orders SET status='closed' WHERE id=? AND status='pending' AND expires_at IS NULL AND attempt_request IS NULL AND cashier_version=?")
        .bind(order.id, order.cashier_version).run();
    }
    return;
  }
  if (order.channel === "TEBEX") {
    if (!env.TEBEX_PUBLIC_TOKEN || !order.attempt_request) return;
    const basket = await getTebexBasket(order.attempt_request);
    if (basket?.complete) {
      await applyState(db, order, "PAYMENT_SUCCEEDED", order.amount);
    } else if (!basket && order.status === "pending" && Date.now() - order.created_at > 86_400_000) {
      await db.prepare("UPDATE shop_orders SET status='closed' WHERE id=? AND status='pending' AND cashier_version=?")
        .bind(order.id, order.cashier_version).run();
    }
    return;
  }
}

export async function reconcile(db: D1Database) {
  if (!kpayEnabled() && !env.TEBEX_PUBLIC_TOKEN) return;
  const now = Date.now();
  const { results } = await db.prepare("SELECT * FROM shop_orders WHERE status IN ('pending','failed','closed') AND next_check<=? ORDER BY next_check LIMIT 8").bind(now).all<ShopOrder>();
  for (const order of results) {
    const interval = order.status === "pending" && now - order.created_at < 86_400_000 ? 60_000 : 86_400_000;
    const claimed = await db.prepare("UPDATE shop_orders SET next_check=? WHERE id=? AND next_check=?").bind(now + interval, order.id, order.next_check).run();
    if (claimed.meta.changes) {
      try { await reconcileOne(db, order); } catch { console.warn("Payment reconciliation deferred", order.id); }
    }
  }
}
