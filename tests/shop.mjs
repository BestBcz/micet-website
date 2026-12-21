import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import miniflarePkg from "miniflare";
const { Miniflare, convertV4MiniflareOptions } = miniflarePkg;
const mfOptions = opts => (typeof convertV4MiniflareOptions === "function" ? convertV4MiniflareOptions(opts) : opts);

const hash = v => createHash("sha256").update(v).digest("hex");
const hmacHex = (secret, message) => createHmac("sha256", secret).update(message).digest("hex");
const nowSec = () => String(Math.floor(Date.now() / 1000));

function verifyKpayOutgoingRequest(req, bodyText, { expectedKey, expectedSecret, seenNonces, expectedPathPrefix = "" }) {
  const h = req.headers;
  assert.equal(h.get("x-api-key"), expectedKey);
  assert.equal(h.get("x-kpay-signature-method"), "HMAC-SHA256");
  const ts = h.get("x-kpay-timestamp");
  const nonce = h.get("x-kpay-nonce");
  const bodySha = h.get("x-kpay-body-sha256");
  const sig = h.get("x-kpay-signature");
  assert.match(ts ?? "", /^\d{10,12}$/);
  assert.ok(Math.abs(Date.now() / 1000 - Number(ts)) <= 300);
  assert.ok(nonce && Buffer.byteLength(nonce) >= 8 && Buffer.byteLength(nonce) <= 128);
  assert.ok(!seenNonces.has(nonce), "Nonce must not be reused across requests");
  seenNonces.add(nonce);
  const actualBodySha = hash(bodyText);
  assert.equal(bodySha, actualBodySha);
  const url = new URL(req.url);
  assert.ok(url.pathname.startsWith(expectedPathPrefix), `Unexpected path ${url.pathname}`);
  const canonical = [req.method, url.pathname + url.search, ts, nonce, actualBodySha].join("\n");
  assert.equal(sig, hmacHex(expectedSecret, canonical));
  return url;
}

function buildKpayWebhookRequest(origin, payload, {
  secret,
  event = payload.eventType ?? "payment.order.paid",
  apiVersion = "v3",
  timestamp = nowSec(),
  nonce = randomUUID().replaceAll("-", ""),
  signatureMethod = "HMAC-SHA256",
  bodyShaOverride,
  signatureOverride,
  sandboxHeader = false,
  rawBodyOverride,
}) {
  const raw = rawBodyOverride ?? JSON.stringify(payload);
  const bodySha = bodyShaOverride ?? hash(raw);
  const stringToSign = [timestamp, nonce, event, bodySha].join("\n");
  const sig = signatureOverride ?? hmacHex(secret, stringToSign);
  return {
    url: origin + "/api/payments/kpay",
    init: {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-KPay-API-Version": apiVersion,
        "X-KPay-Event": event,
        "X-KPay-Timestamp": timestamp,
        "X-KPay-Nonce": nonce,
        "X-KPay-Signature-Method": signatureMethod,
        "X-KPay-Body-SHA256": bodySha,
        "X-KPay-Signature": sig,
        ...(sandboxHeader ? { "X-KPay-Sandbox": "true" } : {}),
      },
      body: raw,
    },
  };
}

test("KPay V3 hosted checkout, signing, retry, webhook security, close, reconciliation, delivery and isolation", async t => {
  const origin = "https://shop.test";
  const uuid = randomUUID();
  const token = "ab".repeat(32);
  const bridgeSecret = "bridge-fixture-only-01234567890123456789";
  const kpayApiKey = "pk_live_micet_fixture";
  const kpayApiSecret = "kpay-live-secret-0123456789abcdef";
  const kpayLegacySecret = "kpay-old-secret-fedcba9876543210";
  const seenNonces = new Set();
  const byMerchantNo = new Map();
  const byOrderNo = new Map();
  const createBodies = new Map();
  let nextSeq = 1;
  let createMode = "normal"; // "normal" | "retry_once" | "bad_checkout_url" | "http_400" | "network_503"
  let closeBehavior = "normal"; // "normal" | "code7_then_ok" | "code7_already_paid"

  const root = resolve("dist/server");
  const config = JSON.parse(await readFile(resolve(root, "wrangler.json"), "utf8"));
  const files = (await readdir(root, { recursive: true })).filter(f => /\.m?js$/.test(f));
  const mf = new Miniflare(mfOptions({
    modulesRoot: root,
    modules: [config.main, ...files.filter(f => f !== config.main)].map(f => ({ type: "ESModule", path: resolve(root, f) })),
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    d1Databases: { DB: "shop-kpay" },
    bindings: {
      MICET_SELF_HOSTED: "1",
      MICET_SITE_ORIGIN: origin,
      MICET_BRIDGE_SECRET: bridgeSecret,
      MICET_PRICE_VAPE_FEN: "500",
      MICET_PRICE_HEART_FEN: "600",
      MICET_PRICES_FEN: JSON.stringify({ "Micet+": 3800, Sakura: 1200, Snowflake: 800, Vape: 999 }),
      MICET_RECONCILE_TOKEN: "local-scheduler",
      KPAY_BASE_URL: "https://api.kpay.test",
      KPAY_API_KEY: kpayApiKey,
      KPAY_API_SECRET: kpayApiSecret,
      KPAY_LEGACY_API_SECRETS: kpayLegacySecret,
      KPAY_MERCHANT_CODE: "M21759897497",
    },
    outboundService: async req => {
      const bodyText = await req.text();
      const url = verifyKpayOutgoingRequest(req, bodyText, {
        expectedKey: kpayApiKey,
        expectedSecret: kpayApiSecret,
        seenNonces,
        expectedPathPrefix: "/pay/api/v3/",
      });

      if (req.method === "POST" && url.pathname === "/pay/api/v3/order/create") {
        const input = JSON.parse(bodyText);
        assert.equal(input.paymentMode, "checkout");
        assert.equal(input.notifyUrl, origin + "/api/payments/kpay");
        assert.equal(input.returnUrl, origin + "/api/payments/return");
        assert.equal(input.selectedMerchantCode, "M21759897497");
        assert.equal(input.selectedMerchantId, undefined);

        if (createMode === "http_400") {
          createMode = "normal";
          return Response.json({ code: 400, msg: "参数校验失败", data: {} }, { status: 400 });
        }
        if (createMode === "network_503") {
          createMode = "normal";
          return Response.json({ code: 503, msg: "上游繁忙", data: {} }, { status: 503 });
        }

        // Enforce KPay idempotent retry contract: same merchantOrderNo must keep identical parameters.
        if (createBodies.has(input.merchantOrderNo)) {
          assert.equal(bodyText, createBodies.get(input.merchantOrderNo), "Retried create request must send identical body");
        } else {
          createBodies.set(input.merchantOrderNo, bodyText);
        }

        let record = byMerchantNo.get(input.merchantOrderNo);
        if (!record) {
          const orderNo = `P20261221${String(nextSeq++).padStart(4, "0")}`;
          const sessionId = `cs_live_${orderNo}`;
          record = {
            apiVersion: "v3",
            orderNo,
            merchantOrderNo: input.merchantOrderNo,
            amount: input.amount,
            currency: "CNY",
            status: "requires_action",
            paymentMode: "checkout",
            scene: "checkout",
            checkoutSessionId: sessionId,
            checkoutUrl: `/checkout/${sessionId}`,
            checkoutReady: true,
            expiresAt: new Date(Date.now() + 900_000).toISOString(),
            provider: null,
            productName: input.productName,
            nextAction: {
              type: "open_checkout",
              checkoutSessionId: sessionId,
              checkoutUrl: `/checkout/${sessionId}`,
            },
          };
          byMerchantNo.set(input.merchantOrderNo, record);
          byOrderNo.set(orderNo, record);
        }

        if (createMode === "retry_once") {
          createMode = "normal";
          record.checkoutReady = false;
          record.nextAction = { type: "retry", retryAfterSeconds: 2, message: "收银台初始化中" };
          return Response.json({ code: 0, msg: "成功", data: record });
        }
        if (createMode === "bad_checkout_url") {
          createMode = "normal";
          return Response.json({
            code: 0,
            msg: "成功",
            data: { ...record, nextAction: { type: "open_checkout", checkoutUrl: "//evil.test/phish" } },
          });
        }
        if (record.nextAction?.type === "retry") {
          record.checkoutReady = true;
          record.nextAction = {
            type: "open_checkout",
            checkoutSessionId: record.checkoutSessionId,
            checkoutUrl: record.checkoutUrl,
          };
        }
        return Response.json({ code: 0, msg: "成功", data: record });
      }

      if (req.method === "GET" && url.pathname === "/pay/api/v3/order/query") {
        assert.equal(bodyText, "");
        const orderNo = url.searchParams.get("orderNo");
        const record = byOrderNo.get(orderNo);
        if (!record) return Response.json({ code: 404, msg: "订单不存在", data: {} }, { status: 404 });
        return Response.json({ code: 0, msg: "成功", data: record });
      }

      if (req.method === "POST" && url.pathname === "/pay/api/v3/order/close") {
        const input = JSON.parse(bodyText);
        const record = byOrderNo.get(input.orderNo);
        if (!record) return Response.json({ code: 404, msg: "订单不存在", data: {} }, { status: 404 });
        if (closeBehavior === "code7_then_ok") {
          closeBehavior = "normal";
          return Response.json({ code: 7, msg: "上游状态确认中，请查单后重试", data: {} }, { status: 200 });
        }
        if (closeBehavior === "code7_already_paid") {
          closeBehavior = "normal";
          record.status = "succeeded";
          record.provider = "wechat";
          record.nextAction = { type: "none" };
          return Response.json({ code: 7, msg: "订单已支付，无法关单", data: {} }, { status: 409 });
        }
        const alreadyClosed = record.status === "canceled";
        record.status = "canceled";
        record.nextAction = { type: "none" };
        // Match v3-close-order.md response example (minimal fields)
        return Response.json({
          code: 0,
          msg: "成功",
          data: {
            apiVersion: "v3",
            orderNo: record.orderNo,
            status: "canceled",
            rawStatus: "cancelled",
            provider: record.provider ?? "alipay",
            providerStatus: "CLOSED",
            nextAction: { type: "none" },
            idempotentReplay: alreadyClosed,
          },
        });
      }

      return Response.json({ code: 404, msg: "未知接口", data: {} }, { status: 404 });
    },
  }));
  t.after(() => mf.dispose());

  const db = await mf.getD1Database("DB");
  const legacyUuid = randomUUID();
  for (const file of (await readdir("drizzle")).filter(f => f.endsWith(".sql")).sort()) {
    if (file.startsWith("0003_")) {
      await db.prepare("INSERT INTO shop_orders(id,uuid,player,sku,amount,channel,status,created_at,next_check) VALUES('legacy',?,'Legacy','Vape',500,'WECHAT_H5','delivered',0,0)").bind(legacyUuid).run();
    }
    for (const sql of (await readFile("drizzle/" + file, "utf8")).split("--> statement-breakpoint").map(v => v.trim()).filter(Boolean)) {
      await db.prepare(sql).run();
    }
  }
  assert.equal((await db.prepare("SELECT buyer FROM shop_orders WHERE id='legacy'").first()).buyer, "account:" + legacyUuid);
  await db.prepare("INSERT INTO web_sessions VALUES(?,?,?,?)").bind(hash(token), uuid, "Buyer", Date.now() + 3_600_000).run();

  const http = (path, body, headers = {}) => mf.dispatchFetch(origin + "/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { Origin: origin, "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sessions = new WeakMap();
  async function jsonReq(path, body, headers, status = 200) {
    const saved = headers && sessions.get(headers);
    const r = await http(path, body, saved ? { ...headers, Cookie: [headers.Cookie, saved].filter(Boolean).join("; ") } : headers);
    const cookie = r.headers.get("Set-Cookie");
    if (headers && cookie?.startsWith("__Host-micet-lookup=")) sessions.set(headers, cookie.split(";")[0]);
    const j = await r.json();
    assert.equal(r.status, status, JSON.stringify(j));
    return j;
  }

  const auth = { Cookie: "__Host-micet-session=" + token, "CF-Connecting-IP": "8.8.8.8" };
  const bridge = (action, body) => jsonReq("bridge/" + action, body, { "X-Micet-Bridge": bridgeSecret });
  const poll = async () => (await bridge("poll", { shop: 2 })).job;
  const receipt = (job, outcome, data = null) => bridge("receipt", { id: job.id, lease: job.lease, outcome, data });
  const buyerKeys = { contact: "123456789", password: "example-check-buyer" };
  const buy = (sku, status = 200, amount = sku === "Vape" ? 500 : 600) =>
    jsonReq("micet/checkout", { ...buyerKeys, sku, amount, channel: "KPAY" }, auth, status);
  const orders = async () => (await jsonReq("micet/orders", undefined, auth)).orders;
  const resume = (id, headers = auth, status = 200) => jsonReq("micet/continue-payment", { id }, headers, status);
  const cancel = (id, headers = auth, status = 200) => jsonReq("micet/cancel-order", { id }, headers, status);

  async function reconcileNow() {
    await db.prepare("UPDATE shop_orders SET next_check=0").run();
    await jsonReq("payments/reconcile", {}, { Authorization: "Bearer local-scheduler" });
  }

  async function sendKpayWebhook(order, overrides = {}) {
    const remote = byMerchantNo.get(order.id);
    const orderNo = overrides.orderNo ?? remote?.orderNo ?? "P_MISSING";
    const amountYuan = overrides.amount ?? Number((order.amount / 100).toFixed(2));
    const actualAmountYuan = overrides.actualAmount ?? amountYuan;
    const payload = {
      apiVersion: overrides.bodyApiVersion ?? "v3",
      eventId: overrides.eventId ?? `payment.order.paid:${orderNo}`,
      eventType: overrides.eventType ?? "payment.order.paid",
      occurredAt: new Date().toISOString(),
      orderNo,
      merchantOrderNo: overrides.merchantOrderNo ?? order.id,
      amount: amountYuan,
      actualAmount: actualAmountYuan,
      currency: overrides.currency ?? "CNY",
      provider: overrides.provider ?? "alipay",
      status: overrides.status ?? "paid",
      payMethod: overrides.payMethod ?? "alipay",
      payTime: new Date().toISOString(),
      ...(overrides.sandboxBody ? { sandbox: true } : {}),
    };
    const built = buildKpayWebhookRequest(origin, payload, {
      secret: overrides.secret ?? kpayApiSecret,
      event: overrides.eventHeader ?? payload.eventType,
      apiVersion: overrides.apiVersionHeader ?? "v3",
      timestamp: overrides.timestamp,
      nonce: overrides.nonce,
      signatureMethod: overrides.signatureMethod,
      bodyShaOverride: overrides.bodyShaOverride,
      signatureOverride: overrides.signatureOverride,
      sandboxHeader: overrides.sandboxHeader ?? false,
      rawBodyOverride: overrides.rawBodyOverride,
    });
    return mf.dispatchFetch(built.url, built.init);
  }

  // 1. Xiaodou webhook route is gone; shop exposes KPAY only
  assert.equal((await http("payments/xiaodou", {})).status, 404);
  assert.deepEqual((await jsonReq("micet/orders")).orders, []);
  const shopData = await jsonReq("micet/shop");
  assert.deepEqual(shopData.channels, ["KPAY"]);
  assert.equal(shopData.products.length, 26);
  assert.equal(shopData.products.find(p => p.name === "Vape").amount, 500);
  assert.equal(shopData.products.find(p => p.name === "Micet+").amount, 3800);
  assert.equal(shopData.products.find(p => p.name === "Sakura").amount, 1200);
  assert.equal(shopData.products.find(p => p.name === "Snowflake").amount, 800);
  assert.equal(shopData.products.find(p => p.name === "Eclipse").amount, null);

  // Legacy delivered Xiaodou order still visible & safe on continue-payment
  const legacyToken = "ef".repeat(32);
  await db.prepare("INSERT INTO web_sessions VALUES(?,?,?,?)").bind(hash(legacyToken), legacyUuid, "Legacy", Date.now() + 60_000).run();
  assert.deepEqual((await jsonReq("micet/orders", undefined, { Cookie: "__Host-micet-session=" + legacyToken })).orders.map(o => o.id), ["legacy"]);
  assert.equal((await resume("legacy", { Cookie: "__Host-micet-session=" + legacyToken })).order.status, "delivered");
  await resume("legacy", {}, 404);

  // Return redirect does not settle orders
  const back = await mf.dispatchFetch(origin + "/api/payments/return?status=succeeded", { redirect: "manual" });
  assert.equal(back.status, 303);
  assert.equal(new URL(back.headers.get("Location"), origin).hash, "#orders");

  // 2. Recipient verification + definitive 400 failure + protocol-relative URL rejection + network timeout retry
  await poll();
  assert((await buy("Vape", 202)).checking);
  assert.equal((await bridge("poll", {})).job, null);
  assert.equal((await bridge("poll", { shop: 1 })).job, null);
  const confirmed = { uuid, player: "Buyer", owned: false };
  const check = await poll();
  assert.equal(check.kind, "shop-recipient");
  await receipt(check, "ok", confirmed);

  // HTTP 400 before remote creation marks order failed cleanly so buyer can retry fresh
  createMode = "http_400";
  await buy("Vape", 502);
  const failedAttempt = await db.prepare("SELECT status FROM shop_orders WHERE uuid=? AND sku='Vape'").bind(uuid).first();
  assert.equal(failedAttempt.status, "failed");

  // Transient 503 keeps pending order; buyer can unlock via order-lookup and retry with exact same merchantOrderNo
  createMode = "network_503";
  await buy("Vape", 503);
  await jsonReq("micet/order-lookup", buyerKeys, auth, 200);
  const pendingAfter503 = (await orders()).find(o => o.status === "pending");
  assert.ok(pendingAfter503);
  assert.equal(pendingAfter503.pay_url, null);

  // Protocol-relative checkoutUrl (//evil.test/phish) is rejected with 502
  createMode = "bad_checkout_url";
  await resume(pendingAfter503.id, auth, 502);

  // nextAction=retry stores orderNo with pay_url=null, then continue-payment queries -> sees retry -> re-creates with same merchantOrderNo & body
  createMode = "retry_once";
  const retryingOrder = (await resume(pendingAfter503.id)).order;
  assert.equal(retryingOrder.id, pendingAfter503.id);
  assert.equal(retryingOrder.pay_url, null);

  // Concurrent buy + resume resolves to the single KPay checkout URL resolved against https://pay.kaipay.cn
  const [a, b] = await Promise.all([buy("Vape"), resume(pendingAfter503.id)]);
  assert.equal(a.order.id, pendingAfter503.id);
  assert.equal(b.order.id, pendingAfter503.id);
  const vape = a.order;
  const vapeRemote = byMerchantNo.get(vape.id);
  assert.equal(vape.pay_url, `https://pay.kaipay.cn/checkout/${vapeRemote.checkoutSessionId}`);
  assert.equal(vape.qr_url, null);
  assert.equal(byMerchantNo.size, 1);

  // Authorization & Origin guards on continue-payment
  await resume(vape.id, {}, 404);
  await jsonReq("micet/continue-payment", { id: vape.id, amount: 1 }, auth, 400);
  await jsonReq("micet/continue-payment", { id: vape.id }, { ...auth, Origin: "https://other.test" }, 403);

  // 3. KPay V3 webhook security checks
  assert.equal((await sendKpayWebhook(vape, { apiVersionHeader: "v2" })).status, 400);
  assert.equal((await sendKpayWebhook(vape, { signatureMethod: "MD5" })).status, 401);
  assert.equal((await sendKpayWebhook(vape, { timestamp: String(Math.floor(Date.now() / 1000) - 600) })).status, 401);
  assert.equal((await sendKpayWebhook(vape, { bodyShaOverride: "0".repeat(64) })).status, 401);
  assert.equal((await sendKpayWebhook(vape, { signatureOverride: "a".repeat(64) })).status, 401);
  assert.equal((await sendKpayWebhook(vape, { secret: "wrong-secret" })).status, 401);
  assert.equal((await sendKpayWebhook(vape, { sandboxHeader: true })).status, 403);
  assert.equal((await sendKpayWebhook(vape, { sandboxBody: true })).status, 403);
  assert.equal((await sendKpayWebhook(vape, { amount: 0.01 })).status, 409);
  assert.equal((await sendKpayWebhook(vape, { actualAmount: 4.99 })).status, 409);
  assert.equal((await sendKpayWebhook(vape, { orderNo: "P_DIFFERENT" })).status, 409);
  assert.equal((await sendKpayWebhook(vape, { status: "pending" })).status, 409);
  assert.equal((await sendKpayWebhook(vape, { currency: "USD" })).status, 409);
  assert.equal((await orders()).find(o => o.id === vape.id).status, "pending");

  // Reconcile while still requires_action preserves pay_url
  await reconcileNow();
  assert.equal((await orders()).find(o => o.id === vape.id).pay_url, vape.pay_url);

  // Valid payment.order.paid webhook (including concurrent duplicate replay) -> 204 No Content
  const vapeEventId = `payment.order.paid:${vapeRemote.orderNo}`;
  const [wh1, wh2] = await Promise.all([
    sendKpayWebhook(vape, { eventId: vapeEventId, provider: "alipay" }),
    sendKpayWebhook(vape, { eventId: vapeEventId, provider: "alipay" }),
  ]);
  assert.equal(wh1.status, 204);
  assert.equal(wh2.status, 204);
  const paidVape = (await orders()).find(o => o.id === vape.id);
  assert.equal(paidVape.status, "paid");
  assert.equal(paidVape.pay_url, null);
  assert.equal(paidVape.detail, `KPay ${vapeRemote.orderNo} (alipay)`);

  // Delivery lease retry & stale lease rejection
  const job = await poll();
  assert.equal(job.kind, "shop-deliver");
  assert.equal(job.id, vape.id);
  await receipt(job, "retry");
  assert.equal((await orders()).find(o => o.id === vape.id).status, "paid");
  await db.prepare("UPDATE bridge_jobs SET lease_until=0 WHERE id=?").bind(job.id).run();
  const nextJob = await poll();
  assert.notEqual(nextJob.lease, job.lease);
  await receipt(job, "ok"); // stale lease ignored
  assert.equal((await orders()).find(o => o.id === vape.id).status, "paid");
  await receipt(nextJob, "ok");
  assert.equal((await orders()).find(o => o.id === vape.id).status, "delivered");

  // Replaying webhook after delivery is idempotent and does not re-queue delivery
  assert.equal((await sendKpayWebhook(vape, { eventId: vapeEventId })).status, 204);
  assert.equal(await poll(), null);

  // 4. Already owned check & KPay V3 close-order flows (including code=7 query+retry & already-paid protection)
  await buy("Heart", 202);
  const heartCheck = await poll();
  await receipt(heartCheck, "ok", { ...confirmed, owned: true });
  await buy("Heart", 409);
  await db.prepare("DELETE FROM bridge_jobs WHERE id=?").bind(heartCheck.id).run();
  await buy("Heart", 202);
  await receipt(await poll(), "ok", confirmed);

  // Create Heart order -> cancel with code=7 transient error -> query sees requires_action -> retries close -> canceled!
  const heart1 = (await buy("Heart")).order;
  closeBehavior = "code7_then_ok";
  const closedHeart1 = (await cancel(heart1.id)).order;
  assert.equal(closedHeart1.status, "closed");
  assert.equal(byMerchantNo.get(heart1.id).status, "canceled");

  // Re-checkout Heart -> cancel when code=7 because payment just succeeded -> promoted to paid, never discarded!
  const heart2 = (await buy("Heart")).order;
  assert.notEqual(heart2.id, heart1.id);
  closeBehavior = "code7_already_paid";
  const protectedHeart2 = (await cancel(heart2.id)).order;
  assert.equal(protectedHeart2.status, "paid");
  assert.equal((await poll()).id, heart2.id);

  // Late webhook on closed heart1 after heart2 already paid -> marked duplicate, no second delivery job
  const dupRes = await sendKpayWebhook(heart1, { secret: kpayLegacySecret, provider: "wechat" });
  assert.equal(dupRes.status, 204);
  assert.equal((await orders()).find(o => o.id === heart1.id).status, "duplicate");
  assert.equal(await poll(), null);

  // 5. Reconcile catches missed payment + refunded status on KPay query
  assert((await buy("Micet+", 202, 3800)).checking);
  const rankCheck = await poll();
  assert.equal(rankCheck.payload.sku, "Micet+");
  await receipt(rankCheck, "ok", confirmed);
  const rankOrder = (await buy("Micet+", 200, 3800)).order;
  assert.equal(byMerchantNo.get(rankOrder.id).productName, "MiCet 永久 Rank Micet+");
  assert.equal(byMerchantNo.get(rankOrder.id).amount, 38);

  byMerchantNo.get(rankOrder.id).status = "succeeded";
  byMerchantNo.get(rankOrder.id).provider = "wechat";
  byMerchantNo.get(rankOrder.id).nextAction = { type: "none" };
  await reconcileNow();
  const paidRank = (await orders()).find(o => o.id === rankOrder.id);
  assert.equal(paidRank.status, "paid");
  assert.equal(paidRank.detail, `KPay ${byMerchantNo.get(rankOrder.id).orderNo} (wechat)`);
  const rankDeliver = await poll();
  assert.equal(rankDeliver.kind, "shop-deliver");
  assert.equal(rankDeliver.payload.sku, "Micet+");
  await receipt(rankDeliver, "ok");
  assert.equal((await orders()).find(o => o.id === rankOrder.id).status, "delivered");

  // Reconcile expired order closes it cleanly
  assert((await buy("Snowflake", 202, 800)).checking);
  await receipt(await poll(), "ok", confirmed);
  const snowOrder = (await buy("Snowflake", 200, 800)).order;
  byMerchantNo.get(snowOrder.id).status = "expired";
  byMerchantNo.get(snowOrder.id).nextAction = { type: "none" };
  await reconcileNow();
  assert.equal((await orders()).find(o => o.id === snowOrder.id).status, "closed");

  // 6. Legacy pending Xiaodou order: continue-payment returns 410, cancel-order closes and unblocks KPay checkout
  const staleId = "MClegacyxiaodou0001";
  const lookupRow = await db.prepare("SELECT lookup_key FROM shop_orders WHERE id=?").bind(vape.id).first();
  await db.prepare(
    "INSERT INTO shop_orders(id,uuid,player,sku,amount,channel,status,pay_url,expires_at,created_at,next_check,buyer,lookup_key) VALUES(?,?,?,?,?,'WECHAT_H5','pending',?,?,?,?,?,?)",
  ).bind(staleId, uuid, "Buyer", "Sakura", 1200, "https://cashier.old/pay", Date.now() + 600_000, Date.now(), Date.now() + 60_000, "account:" + uuid, lookupRow.lookup_key).run();

  await resume(staleId, auth, 410);
  const closedLegacy = (await cancel(staleId, auth, 200)).order;
  assert.equal(closedLegacy.status, "closed");

  // Re-checkout Sakura with KPay immediately succeeds
  assert((await buy("Sakura", 202, 1200)).checking);
  await receipt(await poll(), "ok", confirmed);
  const sakuraOrder = (await buy("Sakura", 200, 1200)).order;
  assert.equal(byMerchantNo.get(sakuraOrder.id).productName, "MiCet 永久称号 Sakura");
  assert.equal((await sendKpayWebhook(sakuraOrder)).status, 204);
  const sakuraDeliver = await poll();
  assert.equal(sakuraDeliver.payload.sku, "Sakura");
  await receipt(sakuraDeliver, "ok");
  assert.equal((await orders()).find(o => o.id === sakuraOrder.id).status, "delivered");

  // 7. Account isolation, guest gift orders, cross-device lookup, session expiry & rate limit
  const other = "cd".repeat(32);
  await db.prepare("INSERT INTO web_sessions VALUES(?,?,?,?)").bind(hash(other), randomUUID(), "Other", Date.now() + 3_600_000).run();
  const otherAuth = { ...auth, Cookie: "__Host-micet-session=" + other };
  assert.deepEqual((await jsonReq("micet/orders", undefined, otherAuth)).orders, []);

  const lookup = { sku: "Heart", player: "fRiEnd" };
  const firstVisit = await http("micet/recipient", lookup);
  const cookie = firstVisit.headers.get("Set-Cookie");
  assert.match(cookie, /HttpOnly/);
  const guest = { ...auth, Cookie: cookie.split(";")[0] };
  const friend = randomUUID();
  await jsonReq("micet/recipient", { ...lookup, player: "bad name!" }, guest, 400);
  await jsonReq("micet/recipient", lookup, guest, 202);
  const lookupJob = await poll();
  await receipt(lookupJob, "ok", { found: false });
  await jsonReq("micet/recipient", lookup, guest, 404);
  await db.prepare("DELETE FROM bridge_jobs WHERE id=?").bind(lookupJob.id).run();
  await jsonReq("micet/recipient", lookup, guest, 202);
  await receipt(await poll(), "ok", { uuid: friend, player: "Friend", owned: false });
  assert.deepEqual((await jsonReq("micet/recipient", lookup, guest)).recipient, { uuid: friend, player: "Friend" });

  const guestKeys = { contact: "  Gift@Example.COM ", password: "12345" };
  const gift = { ...lookup, ...guestKeys, amount: 600, channel: "KPAY", recipientUuid: friend };
  await jsonReq("micet/checkout", { ...gift, recipientUuid: uuid }, guest, 409);
  for (const who of [guest, otherAuth]) {
    await jsonReq("micet/checkout", { ...gift, password: "" }, who, 400);
    await jsonReq("micet/checkout", { ...gift, password: "1234" }, who, 400);
    await jsonReq("micet/checkout", { ...gift, contact: "" }, who, 400);
  }
  const guestOrder = (await jsonReq("micet/checkout", gift, guest)).order;
  await jsonReq("micet/checkout", gift, otherAuth, 409);
  assert.deepEqual((await jsonReq("micet/orders", undefined, guest)).orders.map(o => o.id), [guestOrder.id]);
  assert.deepEqual((await jsonReq("micet/orders", undefined, otherAuth)).orders, []);
  assert.equal((await sendKpayWebhook(guestOrder)).status, 204);
  const grant = await poll();
  assert.equal(grant.payload.uuid, friend);
  await receipt(grant, "ok");
  assert.equal((await jsonReq("micet/orders", undefined, guest)).orders[0].status, "delivered");

  const phone = { "CF-Connecting-IP": "1.1.1.1" };
  await jsonReq("micet/order-lookup", { ...guestKeys, password: "1234" }, phone, 400);
  const wrong = await jsonReq("micet/order-lookup", { contact: "gift@example.com", password: "wrongpassword" }, phone, 401);
  const missing = await jsonReq("micet/order-lookup", { contact: "another@example.com", password: "wrongpassword" }, phone, 401);
  assert.equal(wrong.error, missing.error);
  await jsonReq("micet/order-lookup", { ...guestKeys, contact: "gift@example.com" }, phone);
  assert.deepEqual((await jsonReq("micet/orders", undefined, phone)).orders.map(o => o.id), [guestOrder.id]);
  const priorTicket = sessions.get(phone);
  await jsonReq("micet/order-lookup", { close: true }, phone);
  assert.deepEqual((await jsonReq("micet/orders", undefined, { Cookie: priorTicket })).orders, []);
  assert.deepEqual((await jsonReq("micet/orders", undefined, phone)).orders, []);
  await jsonReq("micet/order-lookup", buyerKeys, phone);
  assert((await jsonReq("micet/orders", undefined, phone)).orders.some(o => o.id === vape.id));
  await db.prepare("UPDATE shop_lookup_sessions SET expires_at=0").run();
  assert.deepEqual((await jsonReq("micet/orders", undefined, phone)).orders, []);
  await db.prepare("UPDATE shop_lookup_limits SET attempts=60").run();
  await jsonReq("micet/order-lookup", buyerKeys, phone, 429);
  await db.prepare("DELETE FROM shop_lookup_limits").run();
});

test("KPay V3 sandbox mode signs /sandbox paths and accepts sandbox webhooks", async t => {
  const origin = "https://shop.test";
  const bridgeSecret = "bridge-sandbox-fixture-01234567890123456789";
  const sandboxKey = "sbx_test_micet_key";
  const sandboxSecret = "sbx-secret-0123456789abcdef";
  const seenNonces = new Set();
  const ordersMap = new Map();

  const root = resolve("dist/server");
  const config = JSON.parse(await readFile(resolve(root, "wrangler.json"), "utf8"));
  const files = (await readdir(root, { recursive: true })).filter(f => /\.m?js$/.test(f));
  const mf = new Miniflare(mfOptions({
    modulesRoot: root,
    modules: [config.main, ...files.filter(f => f !== config.main)].map(f => ({ type: "ESModule", path: resolve(root, f) })),
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    d1Databases: { DB: "shop-kpay-sandbox" },
    bindings: {
      MICET_SELF_HOSTED: "1",
      MICET_SITE_ORIGIN: origin,
      MICET_BRIDGE_SECRET: bridgeSecret,
      MICET_PRICES_FEN: JSON.stringify({ Vape: 1 }),
      KPAY_BASE_URL: "https://api.kpay.test/sandbox",
      KPAY_API_KEY: sandboxKey,
      KPAY_API_SECRET: sandboxSecret,
      KPAY_CASHIER_ORIGIN: "https://sandbox-pay.kpay.test",
    },
    outboundService: async req => {
      const bodyText = await req.text();
      const url = verifyKpayOutgoingRequest(req, bodyText, {
        expectedKey: sandboxKey,
        expectedSecret: sandboxSecret,
        seenNonces,
        expectedPathPrefix: "/sandbox/pay/api/v3/",
      });
      if (req.method === "POST" && url.pathname === "/sandbox/pay/api/v3/order/create") {
        const input = JSON.parse(bodyText);
        assert.equal(input.amount, 0.01);
        const orderNo = "PSBX0001";
        const rec = {
          apiVersion: "v3",
          orderNo,
          merchantOrderNo: input.merchantOrderNo,
          amount: 0.01,
          currency: "CNY",
          status: "requires_action",
          paymentMode: "checkout",
          scene: "checkout",
          checkoutReady: true,
          nextAction: { type: "open_checkout", checkoutUrl: "/checkout/cs_sbx_1" },
        };
        ordersMap.set(orderNo, rec);
        return Response.json({ code: 0, msg: "成功", data: rec });
      }
      if (req.method === "GET" && url.pathname === "/sandbox/pay/api/v3/order/query") {
        const rec = ordersMap.get(url.searchParams.get("orderNo"));
        return Response.json({ code: 0, msg: "成功", data: rec });
      }
      return Response.json({ code: 404, msg: "not found", data: {} }, { status: 404 });
    },
  }));
  t.after(() => mf.dispose());

  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("drizzle")).filter(f => f.endsWith(".sql")).sort()) {
    for (const sql of (await readFile("drizzle/" + file, "utf8")).split("--> statement-breakpoint").map(v => v.trim()).filter(Boolean)) {
      await db.prepare(sql).run();
    }
  }

  const uuid = randomUUID();
  const token = "22".repeat(32);
  await db.prepare("INSERT INTO web_sessions VALUES(?,?,?,?)").bind(hash(token), uuid, "SandboxBuyer", Date.now() + 3_600_000).run();
  const auth = { Cookie: "__Host-micet-session=" + token, "CF-Connecting-IP": "8.8.8.8" };
  const sessions = new WeakMap();
  const reqJson = async (path, body, headers = {}, status = 200) => {
    const saved = sessions.get(headers);
    const r = await mf.dispatchFetch(origin + "/api/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...headers,
        ...(saved ? { Cookie: [headers.Cookie, saved].filter(Boolean).join("; ") } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const cookie = r.headers.get("Set-Cookie");
    if (cookie?.startsWith("__Host-micet-lookup=")) sessions.set(headers, cookie.split(";")[0]);
    const j = await r.json();
    assert.equal(r.status, status, JSON.stringify(j));
    return j;
  };
  const bridge = (action, body) => reqJson("bridge/" + action, body, { "X-Micet-Bridge": bridgeSecret });
  await bridge("poll", { shop: 2 });
  const buyerKeys = { contact: "100001", password: "sandbox-password" };
  await reqJson("micet/checkout", { ...buyerKeys, sku: "Vape", amount: 1, channel: "KPAY" }, auth, 202);
  const checkJob = (await bridge("poll", { shop: 2 })).job;
  await bridge("receipt", { id: checkJob.id, lease: checkJob.lease, outcome: "ok", data: { uuid, player: "SandboxBuyer", owned: false } });

  const { order } = await reqJson("micet/checkout", { ...buyerKeys, sku: "Vape", amount: 1, channel: "KPAY" }, auth, 200);
  // Missing expiresAt falls back to a valid future expiry, and relative checkoutUrl resolves against KPAY_CASHIER_ORIGIN
  assert.equal(order.pay_url, "https://sandbox-pay.kpay.test/checkout/cs_sbx_1");

  // Query via continue-payment verifies /sandbox/pay/api/v3/order/query?orderNo=PSBX0001 signature
  const resumed = (await reqJson("micet/continue-payment", { id: order.id }, auth, 200)).order;
  assert.equal(resumed.pay_url, order.pay_url);

  // Sandbox webhook with X-KPay-Sandbox: true and body sandbox: true is accepted in sandbox mode
  const built = buildKpayWebhookRequest(origin, {
    apiVersion: "v3",
    eventId: "payment.order.paid:PSBX0001",
    eventType: "payment.order.paid",
    orderNo: "PSBX0001",
    merchantOrderNo: order.id,
    amount: 0.01,
    actualAmount: 0.01,
    currency: "CNY",
    provider: "alipay",
    status: "paid",
    sandbox: true,
  }, { secret: sandboxSecret, sandboxHeader: true });
  const wh = await mf.dispatchFetch(built.url, built.init);
  assert.equal(wh.status, 204);

  const deliver = (await bridge("poll", { shop: 2 })).job;
  assert.equal(deliver.kind, "shop-deliver");
  assert.equal(deliver.id, order.id);
});

test("Tebex webhook validation, signature checks, headless checkout, delivery and refunds", async t => {
  const origin = "https://shop.test";
  const secret = "bridge-tebex-fixture-01234567890123456789";
  const webhookSecret = "tebex-webhook-secret-fixture-0123456789";
  const publicToken = "tbx-public-token-fixture";
  const privateKey = "tbx-private-key-fixture";
  const expectedAuth = "Basic " + Buffer.from(`${publicToken}:${privateKey}`).toString("base64");
  const baskets = new Map();
  let nextBasketNum = 1;

  const root = resolve("dist/server");
  const config = JSON.parse(await readFile(resolve(root, "wrangler.json"), "utf8"));
  const files = (await readdir(root, { recursive: true })).filter(f => /\.m?js$/.test(f));
  const mf = new Miniflare(mfOptions({
    modulesRoot: root,
    modules: [config.main, ...files.filter(f => f !== config.main)].map(f => ({ type: "ESModule", path: resolve(root, f) })),
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    d1Databases: { DB: "shop-tebex" },
    bindings: {
      MICET_SELF_HOSTED: "1",
      MICET_SITE_ORIGIN: origin,
      MICET_BRIDGE_SECRET: secret,
      MICET_RECONCILE_TOKEN: "local-scheduler",
      MICET_PRICES_FEN: JSON.stringify({ "Micet+": 3800, Sakura: 1200, Heart: 600 }),
      TEBEX_WEBHOOK_SECRET: webhookSecret,
      TEBEX_PUBLIC_TOKEN: publicToken,
      TEBEX_PRIVATE_KEY: privateKey,
      TEBEX_PACKAGES: JSON.stringify({ "Micet+": "6276316", Sakura: "pkg_sakura_1" }),
      TEBEX_HEADLESS_URL: "https://headless.tebex.test",
      TEBEX_ALLOWED_IPS: "18.209.80.3,54.87.231.232",
    },
    outboundService: async req => {
      const url = new URL(req.url);
      assert.equal(url.origin, "https://headless.tebex.test");
      if (req.method === "POST" && url.pathname === `/api/accounts/${publicToken}/baskets`) {
        assert.equal(req.headers.get("authorization"), expectedAuth);
        const input = JSON.parse(await req.text());
        assert.equal(input.complete_url, origin + "/api/payments/return");
        assert.equal(input.cancel_url, origin + "/#orders");
        assert.equal(input.ip_address, "8.8.8.8");
        const ident = `tbx-basket-${nextBasketNum++}`;
        const record = { ident, complete: false, packages: [], custom: input.custom, username: input.username, checkout: `https://pay.tebex.io/${ident}` };
        baskets.set(ident, record);
        return Response.json({ data: { ident, complete: false, links: { checkout: record.checkout } } });
      }
      const addMatch = url.pathname.match(/^\/api\/baskets\/([^/]+)\/packages$/);
      if (req.method === "POST" && addMatch) {
        const record = baskets.get(addMatch[1]);
        if (!record) return Response.json({ error: "not found" }, { status: 404 });
        const input = JSON.parse(await req.text());
        record.packages.push(input);
        return Response.json({ data: { ident: record.ident, complete: record.complete, links: { checkout: record.checkout } } });
      }
      const getMatch = url.pathname.match(new RegExp(`^/api/accounts/${publicToken}/baskets/([^/]+)$`));
      if (req.method === "GET" && getMatch) {
        const record = baskets.get(getMatch[1]);
        if (!record) return Response.json({ error: "not found" }, { status: 404 });
        return Response.json({ data: { ident: record.ident, complete: record.complete, links: record.complete ? {} : { checkout: record.checkout } } });
      }
      return Response.json({ error: "unexpected" }, { status: 404 });
    },
  }));
  t.after(() => mf.dispose());

  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("drizzle")).filter(f => f.endsWith(".sql")).sort()) {
    for (const sql of (await readFile("drizzle/" + file, "utf8")).split("--> statement-breakpoint").map(v => v.trim()).filter(Boolean)) {
      await db.prepare(sql).run();
    }
  }

  const tebexSign = raw => createHmac("sha256", webhookSecret).update(hash(raw)).digest("hex");
  const sendTebexWebhook = (payload, { ip = "18.209.80.3", sig } = {}) => {
    const raw = JSON.stringify(payload);
    return mf.dispatchFetch(origin + "/api/payments/tebex", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": ip,
        "X-Signature": sig ?? tebexSign(raw),
      },
      body: raw,
    });
  };

  // 1. Endpoint validation handshake + IP & signature guards
  const validationId = "2c116b11-1110-91e0-b266-b792c8da5f11";
  const validationPayload = { id: validationId, type: "validation.webhook", date: new Date().toISOString(), subject: {} };
  assert.equal((await sendTebexWebhook(validationPayload, { ip: "1.2.3.4" })).status, 404);
  assert.equal((await sendTebexWebhook(validationPayload, { sig: "0".repeat(64) })).status, 401);
  const validRes = await sendTebexWebhook(validationPayload);
  assert.equal(validRes.status, 200);
  assert.deepEqual(await validRes.json(), { id: validationId });

  // Unmatched test webhook returns 200 ignored instead of failing
  const ignoredRes = await sendTebexWebhook({ id: randomUUID(), type: "payment.completed", subject: { transaction_id: "tbx-test" } });
  assert.equal(ignoredRes.status, 200);
  assert.deepEqual(await ignoredRes.json(), { ok: true, ignored: true });

  // 2. Catalog exposes TEBEX channel and per-product package flag
  const http = (path, body, headers = {}) => mf.dispatchFetch(origin + "/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { Origin: origin, "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sessions = new WeakMap();
  const jsonReq = async (path, body, headers, status = 200) => {
    const saved = headers && sessions.get(headers);
    const r = await http(path, body, saved ? { ...headers, Cookie: [headers.Cookie, saved].filter(Boolean).join("; ") } : headers);
    const cookie = r.headers.get("Set-Cookie");
    if (headers && cookie?.startsWith("__Host-micet-lookup=")) sessions.set(headers, cookie.split(";")[0]);
    const j = await r.json();
    assert.equal(r.status, status, JSON.stringify(j));
    return j;
  };
  const shopData = await jsonReq("micet/shop");
  assert.deepEqual(shopData.channels, ["TEBEX"]);
  assert.equal(shopData.products.find(p => p.name === "Micet+").tebex, true);
  assert.equal(shopData.products.find(p => p.name === "Heart").tebex, false);

  // 3. Checkout with TEBEX channel -> Headless basket -> webhook completed -> bridge delivery -> refund & dispute
  const uuid = randomUUID();
  const token = "11".repeat(32);
  await db.prepare("INSERT INTO web_sessions VALUES(?,?,?,?)").bind(hash(token), uuid, "TebexBuyer", Date.now() + 3600_000).run();
  const auth = { Cookie: "__Host-micet-session=" + token, "CF-Connecting-IP": "8.8.8.8" };
  const bridge = (action, body) => jsonReq("bridge/" + action, body, { "X-Micet-Bridge": secret });
  const buyerKeys = { contact: "987654321", password: "tebex-order-password" };

  await bridge("poll", { shop: 2 });
  assert((await jsonReq("micet/checkout", { ...buyerKeys, sku: "Micet+", amount: 3800, channel: "TEBEX" }, auth, 202)).checking);
  const checkJob = (await bridge("poll", { shop: 2 })).job;
  await bridge("receipt", { id: checkJob.id, lease: checkJob.lease, outcome: "ok", data: { uuid, player: "TebexBuyer", owned: false } });

  // Unmapped SKU on TEBEX fails cleanly
  await jsonReq("micet/checkout", { ...buyerKeys, sku: "Heart", amount: 600, channel: "TEBEX" }, auth, 202);
  const heartJob = (await bridge("poll", { shop: 2 })).job;
  await bridge("receipt", { id: heartJob.id, lease: heartJob.lease, outcome: "ok", data: { uuid, player: "TebexBuyer", owned: false } });
  await jsonReq("micet/checkout", { ...buyerKeys, sku: "Heart", amount: 600, channel: "TEBEX" }, auth, 400);

  const created = await jsonReq("micet/checkout", { ...buyerKeys, sku: "Micet+", amount: 3800, channel: "TEBEX" }, auth, 200);
  const order = created.order;
  assert.equal(order.channel, "TEBEX");
  assert.equal(order.status, "pending");
  assert.equal(order.pay_url, "https://pay.tebex.io/tbx-basket-1");

  // Package mismatch on completed webhook is rejected
  const badPkgRes = await sendTebexWebhook({
    id: randomUUID(),
    type: "payment.completed",
    subject: { transaction_id: "tbx-bad", status: { id: 1, description: "Complete" }, custom: { orderId: order.id }, products: [{ id: 999999, quantity: 1 }] },
  });
  assert.equal(badPkgRes.status, 409);

  // Valid payment.completed webhook + replay idempotency
  const completeEvent = {
    id: randomUUID(),
    type: "payment.completed",
    subject: {
      transaction_id: "tbx-26929122a56954-0e15be",
      status: { id: 1, description: "Complete" },
      custom: { orderId: order.id },
      products: [{ id: 6276316, name: "Micet+", quantity: 1 }],
    },
  };
  assert.equal((await sendTebexWebhook(completeEvent)).status, 200);
  assert.equal((await sendTebexWebhook(completeEvent)).status, 200);

  const deliverJob = (await bridge("poll", { shop: 2 })).job;
  assert.equal(deliverJob.id, order.id);
  assert.equal(deliverJob.kind, "shop-deliver");
  await bridge("receipt", { id: deliverJob.id, lease: deliverJob.lease, outcome: "ok" });

  const afterDelivery = (await jsonReq("micet/orders", undefined, auth)).orders.find(o => o.id === order.id);
  assert.equal(afterDelivery.status, "delivered");
  assert.equal(afterDelivery.detail, "Tebex tbx-26929122a56954-0e15be");

  // Dispute and refund after delivery enter refund_review
  const disputeRes = await sendTebexWebhook({
    id: randomUUID(),
    type: "payment.dispute.opened",
    subject: { transaction_id: "tbx-26929122a56954-0e15be", custom: { orderId: order.id } },
  });
  assert.equal(disputeRes.status, 200);
  assert.equal((await jsonReq("micet/orders", undefined, auth)).orders.find(o => o.id === order.id).status, "refund_review");

  // Second SKU: declined + reconcile fallback completion
  assert((await jsonReq("micet/checkout", { ...buyerKeys, sku: "Sakura", amount: 1200, channel: "TEBEX" }, auth, 202)).checking);
  const sakuraCheck = (await bridge("poll", { shop: 2 })).job;
  await bridge("receipt", { id: sakuraCheck.id, lease: sakuraCheck.lease, outcome: "ok", data: { uuid, player: "TebexBuyer", owned: false } });
  const sakuraOrder = (await jsonReq("micet/checkout", { ...buyerKeys, sku: "Sakura", amount: 1200, channel: "TEBEX" }, auth, 200)).order;
  assert.equal((await sendTebexWebhook({
    id: randomUUID(),
    type: "payment.declined",
    subject: { transaction_id: "tbx-dec", custom: { orderId: sakuraOrder.id } },
  })).status, 200);
  assert.equal((await jsonReq("micet/orders", undefined, auth)).orders.find(o => o.id === sakuraOrder.id).status, "failed");

  // Reconcile catches a basket completed even if webhook was missed, and refund cancels un-leased delivery
  baskets.get("tbx-basket-2").complete = true;
  await db.prepare("UPDATE shop_orders SET next_check=0 WHERE id=?").bind(sakuraOrder.id).run();
  await jsonReq("payments/reconcile", {}, { Authorization: "Bearer local-scheduler" });
  assert.equal((await jsonReq("micet/orders", undefined, auth)).orders.find(o => o.id === sakuraOrder.id).status, "paid");

  const refundRes = await sendTebexWebhook({
    id: randomUUID(),
    type: "payment.refunded",
    subject: { transaction_id: "tbx-sakura-ref", custom: { orderId: sakuraOrder.id } },
  });
  assert.equal(refundRes.status, 200);
  assert.equal((await jsonReq("micet/orders", undefined, auth)).orders.find(o => o.id === sakuraOrder.id).status, "refunded");
  assert.equal((await bridge("poll", { shop: 2 })).job, null);

  // 4. Cancel-order unblocks a stale pending legacy order so the buyer can re-checkout with TEBEX
  const staleId = "MClegacyxiaodou0001";
  const lookupRow = await db.prepare("SELECT lookup_key FROM shop_orders WHERE id=?").bind(order.id).first();
  await db.prepare(
    "INSERT INTO shop_orders(id,uuid,player,sku,amount,channel,status,pay_url,expires_at,created_at,next_check,buyer,lookup_key) VALUES(?,?,?,?,?,'WECHAT_H5','pending',?,?,?,?,?,?)",
  ).bind(staleId, uuid, "TebexBuyer", "Sakura", 1200, "https://cashier.old/pay", Date.now() + 600_000, Date.now(), Date.now() + 60_000, "account:" + uuid, lookupRow.lookup_key).run();

  // Blocked while stale legacy pending order exists
  await jsonReq("micet/checkout", { ...buyerKeys, sku: "Sakura", amount: 1200, channel: "TEBEX" }, auth, 409);
  // Unauthorized caller cannot cancel
  await jsonReq("micet/cancel-order", { id: staleId }, {}, 404);
  // Delivered order cannot be cancelled
  await jsonReq("micet/cancel-order", { id: order.id }, auth, 409);
  // Owner cancels stale legacy pending order -> closed and unblocked immediately
  const cancelled = (await jsonReq("micet/cancel-order", { id: staleId }, auth, 200)).order;
  assert.equal(cancelled.status, "closed");
  assert.equal(cancelled.pay_url, null);

  // Immediately re-checkout Sakura with TEBEX succeeds
  const replacement = (await jsonReq("micet/checkout", { ...buyerKeys, sku: "Sakura", amount: 1200, channel: "TEBEX" }, auth, 200)).order;
  assert.notEqual(replacement.id, staleId);
  assert.equal(replacement.channel, "TEBEX");
  assert.equal(replacement.status, "pending");

  // Cancelling a Tebex order that already completed remotely promotes it to paid instead of closing
  baskets.get("tbx-basket-3").complete = true;
  const protectedOrder = (await jsonReq("micet/cancel-order", { id: replacement.id }, auth, 200)).order;
  assert.equal(protectedOrder.status, "paid");
});
