import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, createHmac, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const hash = v => createHash("sha256").update(v).digest("hex");
const now = () => String(Math.floor(Date.now()/1000));
const keyPair = () => generateKeyPairSync("rsa",{modulusLength:2048,privateKeyEncoding:{format:"pem",type:"pkcs8"},publicKeyEncoding:{format:"pem",type:"spki"}});
const merchant = keyPair(), provider = keyPair();
const signLines = (lines, key) => sign("sha256",Buffer.from(lines.join("\n")),key).toString("base64");

test("signed checkout, order isolation, reconciliation, delivery leases and refunds",async t=>{
  const origin="https://shop.test", uuid=randomUUID(), token="ab".repeat(32);
  const secret="bridge-fixture-only-01234567890123456789", cash="https://cashier.test";
  const records=new Map();
  const attempts=new Map(), attemptIds=[];
  let afterAttempt, nextAlipayQr;
  let breakSignature=false;
  const root=resolve("dist/server");
  const config=JSON.parse(await readFile(resolve(root,"wrangler.json"),"utf8"));
  const files=(await readdir(root,{recursive:true})).filter(f=>/\.m?js$/.test(f));
  const mf=new Miniflare(convertV4MiniflareOptions({modulesRoot:root,modules:[config.main,...files.filter(f=>f!==config.main)].map(f=>({type:"ESModule",path:resolve(root,f)})),
    compatibilityDate:config.compatibility_date,compatibilityFlags:config.compatibility_flags,d1Databases:{DB:"shop"},
    bindings:{MICET_SELF_HOSTED:"1",MICET_SITE_ORIGIN:origin,MICET_BRIDGE_SECRET:secret,MICET_PRICE_VAPE_FEN:"500",MICET_PRICE_HEART_FEN:"600",
      MICET_PRICES_FEN:JSON.stringify({"Micet+":3800,Sakura:1200,Snowflake:800,Vape:999}),
      MICET_RECONCILE_TOKEN:"local-scheduler",XD_CHANNELS:"WECHAT_H5,ALIPAY_H5",XD_BASE_URL:"https://gateway.test",
      XD_APP_ID:"fixture",XD_KEY_ID:"merchant",XD_PRIVATE_KEY:merchant.privateKey,XD_PLATFORM_KEYS:JSON.stringify({provider:provider.publicKey})},
    outboundService:async req=>{
      const h=req.headers, path=new URL(req.url).pathname, body=await req.text(), rid=h.get("X-XD-Request-Id");
      const signed=["XD-Signature-v1",req.method,path,"",h.get("X-XD-Timestamp"),h.get("X-XD-Nonce"),"fixture","merchant",rid,h.get("Content-Type")??"",hash(body)].join("\n");
      assert(verify("sha256",Buffer.from(signed),merchant.publicKey,Buffer.from(h.get("X-XD-Sign"),"base64")));
      let order, status=200;
      if(req.method==="POST" && path.endsWith("/attempts")){
        const stored=records.get(path.split("/").at(-2));
        assert.deepEqual(JSON.parse(body),{});
        attemptIds.push(rid);
        if(!attempts.has(rid)){
          assert.equal(stored.nextAction,"CREATE_ATTEMPT");
          Object.assign(stored,{payUrl:cash+"/attempt/"+rid,qrCode:stored.channel==="ALIPAY_H5" ? nextAlipayQr??null : null,nextAction:null});
          attempts.set(rid,{...stored});
        }
        order=attempts.get(rid);
        if(afterAttempt) await afterAttempt();
      }else if(req.method==="POST"){
        const input=JSON.parse(body);
        assert.equal(input.payerClientIp,"8.8.8.8");
        assert.equal(input.returnUrl,origin+"/api/payments/return");
        order=records.get(input.outTradeNo)??{...input,status:"CREATED",expireAt:new Date(Date.now()+900000).toISOString(),
          payUrl:cash+"/order/"+input.outTradeNo,qrCode:input.channel==="ALIPAY_H5"?"https://qr.alipay.com/test":null};
        records.set(input.outTradeNo,order);
      }else {
        const stored=records.get(path.split("/").pop());
        if(!stored) status=404;
        order=stored ? {...stored,payUrl:null,qrCode:null} : {code:"OPEN_API_NOT_FOUND"};
      }
      const data=JSON.stringify(order), ts=now(), nonce=randomUUID();
      return new Response(data,{status,headers:{"Content-Type":"application/json",
        "X-XD-Response-Key-Id":"provider","X-XD-Response-Timestamp":ts,"X-XD-Response-Nonce":nonce,
        "X-XD-Response-Sign":signLines(["XD-Response-v1",String(status),"application/json",rid,ts,nonce,"provider",hash(data)],breakSignature?merchant.privateKey:provider.privateKey)}});
    }}));
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database("DB");
  const legacyUuid=randomUUID();
  for(const file of (await readdir("drizzle")).filter(f=>f.endsWith(".sql")).sort()){
    if(file.startsWith("0003_")) await db.prepare("INSERT INTO shop_orders(id,uuid,player,sku,amount,channel,status,created_at,next_check) VALUES('legacy',?,'Legacy','Vape',500,'WECHAT_H5','delivered',0,0)").bind(legacyUuid).run();
    for(const sql of (await readFile("drizzle/"+file,"utf8")).split("--> statement-breakpoint").map(v=>v.trim()).filter(Boolean))await db.prepare(sql).run();
  }
  assert.equal((await db.prepare("SELECT buyer FROM shop_orders WHERE id='legacy'").first()).buyer,"account:"+legacyUuid);
  await db.prepare("INSERT INTO web_sessions VALUES(?,?,?,?)").bind(hash(token),uuid,"Buyer",Date.now()+3600000).run();
  const http=(path,body,headers={})=>mf.dispatchFetch(origin+"/api/"+path,{method:body===undefined?"GET":"POST",
    headers:{Origin:origin,"Content-Type":"application/json",...headers},body:body===undefined?undefined:JSON.stringify(body)});
  const sessions=new WeakMap();
  async function json(path,body,headers,status=200){
    const saved=headers && sessions.get(headers);
    const r=await http(path,body,saved?{...headers,Cookie:[headers.Cookie,saved].filter(Boolean).join("; ")}:headers);
    const cookie=r.headers.get("Set-Cookie");
    if(headers && cookie?.startsWith("__Host-micet-lookup=")) sessions.set(headers,cookie.split(";")[0]);
    const j=await r.json();assert.equal(r.status,status,JSON.stringify(j));return j;
  }
  const auth={Cookie:"__Host-micet-session="+token,"CF-Connecting-IP":"8.8.8.8"};
  const bridge=(action,body)=>json("bridge/"+action,body,{"X-Micet-Bridge":secret});
  const poll=async()=> (await bridge("poll",{shop:2})).job;
  const receipt=(job,outcome,data=null)=>bridge("receipt",{id:job.id,lease:job.lease,outcome,data});
  const buyerKeys={contact:"123456789",password:"example-check-buyer"};
  const buy=(sku,status=200)=>json("micet/checkout",{...buyerKeys,sku,amount:sku==="Vape"?500:600,channel:sku==="Vape"?"WECHAT_H5":"ALIPAY_H5"},auth,status);
  const orders=async()=>(await json("micet/orders",undefined,auth)).orders;
  const resume=(id,headers=auth,status=200)=>json("micet/continue-payment",{id},headers,status);
  async function reconcileNow(){
    await db.prepare("UPDATE shop_orders SET next_check=0").run();
    await json("payments/reconcile",{}, {Authorization:"Bearer local-scheduler"});
  }
  async function event(order,type,{id=randomUUID(),amount=order.amount,bad=false,gross=order.amount}={}){
    const ts=now(),nonce=randomUUID(),state=type.split("_")[1];
    const e={eventId:id,eventType:type,appId:"fixture",outTradeNo:order.id,status:state,grossAmountFen:gross,eventAmountFen:amount};
    const data=JSON.stringify(e);
    return http("payments/xiaodou",e,{"X-XD-Webhook-Event-Id":id,"X-XD-Webhook-Event-Type":type,
      "X-XD-Webhook-Key-Id":"provider","X-XD-Webhook-Timestamp":ts,"X-XD-Webhook-Nonce":nonce,
      "X-XD-Webhook-Signature":signLines(["XD-Webhook-v1",id,type,ts,nonce,"provider",hash(data)],bad?merchant.privateKey:provider.privateKey)});
  }
  assert.deepEqual((await json("micet/orders")).orders,[]);
  const shopData=await json("micet/shop");
  assert.equal(shopData.products.length,26);
  assert.equal(shopData.products.find(p=>p.name==="Vape").amount,500);
  assert.equal(shopData.products.find(p=>p.name==="Micet+").amount,3800);
  assert.equal(shopData.products.find(p=>p.name==="Sakura").amount,1200);
  assert.equal(shopData.products.find(p=>p.name==="Snowflake").amount,800);
  assert.equal(shopData.products.find(p=>p.name==="Eclipse").amount,null);
  const legacyToken="ef".repeat(32);
  await db.prepare("INSERT INTO web_sessions VALUES(?,?,?,?)").bind(hash(legacyToken),legacyUuid,"Legacy",Date.now()+60000).run();
  assert.deepEqual((await json("micet/orders",undefined,{Cookie:"__Host-micet-session="+legacyToken})).orders.map(o=>o.id),["legacy"]);
  assert.equal((await resume("legacy",{Cookie:"__Host-micet-session="+legacyToken})).order.status,"delivered");
  await resume("legacy",{},404);
  const back=await mf.dispatchFetch(origin+"/api/payments/return?status=SUCCEEDED",{redirect:"manual"});
  assert.equal(back.status,303);
  assert.equal(new URL(back.headers.get("Location"),origin).hash,"#orders");
  await poll();
  assert((await buy("Vape",202)).checking);
  assert.equal((await bridge("poll",{})).job,null);
  assert.equal((await bridge("poll",{shop:1})).job,null);
  const confirmed={uuid,player:"Buyer",owned:false};
  const check=await poll();assert.equal(check.kind,"shop-recipient");await receipt(check,"ok",confirmed);
  breakSignature=true;await buy("Vape",401);breakSignature=false;
  const [a,b]=await Promise.all([buy("Vape"),buy("Vape")]);assert.equal(a.order.id,b.order.id);assert.equal(records.size,1);
  const vape=a.order;
  assert.equal(vape.pay_url,cash+"/order/"+vape.id);
  assert.equal(vape.qr_url,null);
  await resume(vape.id,{},404);
  await json("micet/continue-payment",{id:vape.id,amount:1},auth,400);
  await json("micet/continue-payment",{id:vape.id},{...auth,Origin:"https://other.test"},403);
  assert.equal((await resume(vape.id)).order.pay_url,vape.pay_url);
  assert.equal(attempts.size,0);
  assert.equal((await event(vape,"PAYMENT_SUCCEEDED",{bad:true})).status,401);
  assert.equal((await event(vape,"PAYMENT_SUCCEEDED",{gross:1})).status,409);
  assert.equal((await orders())[0].status,"pending");
  await db.prepare("UPDATE shop_orders SET next_check=0").run();
  await json("payments/reconcile",{}, {Authorization:"Bearer local-scheduler"});
  assert.equal((await orders())[0].pay_url,vape.pay_url);
  const storedVape=records.get(vape.id);
  Object.assign(storedVape,{nextAction:"CREATE_ATTEMPT",closeState:"CLOSE_PENDING"});
  await reconcileNow();
  assert.equal((await orders())[0].pay_url,null);
  assert.equal((await resume(vape.id)).order.pay_url,null);
  assert.equal(attempts.size,0);
  delete storedVape.closeState;
  storedVape.status="UNKNOWN";
  assert.equal((await resume(vape.id)).order.pay_url,null);
  assert.equal(attempts.size,0);
  storedVape.status="CREATED";
  storedVape.latestAttempt={status:"UNKNOWN"};
  assert.equal((await resume(vape.id)).order.pay_url,null);
  assert.equal(attempts.size,0);
  delete storedVape.latestAttempt;
  const secondDevice={"CF-Connecting-IP":"1.1.1.1"};
  await json("micet/order-lookup",buyerKeys,secondDevice);
  const reached=Promise.withResolvers(), release=Promise.withResolvers();
  afterAttempt=async()=>{reached.resolve();await release.promise;};
  const renewing=resume(vape.id,secondDevice);
  try {
    await reached.promise;
    assert.equal((await resume(vape.id)).order.pay_url,null);
    assert.equal((await buy("Vape")).order.id,vape.id);
    assert.equal(attemptIds.length,1);
  } finally {release.resolve();}
  const refreshed=(await renewing).order;
  afterAttempt=undefined;
  assert.equal(refreshed.id,vape.id);
  assert.equal(refreshed.pay_url,storedVape.payUrl);
  assert.notEqual(refreshed.pay_url,vape.pay_url);
  storedVape.nextAction="CREATE_ATTEMPT";
  afterAttempt=()=>new Promise(resolve=>setTimeout(resolve,8500));
  await resume(vape.id,auth,503);
  afterAttempt=undefined;
  const recovered=(await buy("Vape")).order;
  assert.equal(recovered.pay_url,storedVape.payUrl);
  assert.equal(attemptIds.at(-1),attemptIds.at(-2));
  assert.equal(attempts.size,2);
  // A lost receipt can be retried after that attempt has itself expired.
  const previousId=attemptIds.at(-1);
  await db.prepare("UPDATE shop_orders SET attempt_request=?,pay_url=NULL WHERE id=?").bind(previousId,vape.id).run();
  storedVape.nextAction="CREATE_ATTEMPT";
  assert.equal((await resume(vape.id)).order.pay_url,null);
  assert.equal(attemptIds.at(-1),previousId);
  assert.notEqual((await resume(vape.id)).order.pay_url,recovered.pay_url);
  assert.notEqual(attemptIds.at(-1),previousId);
  records.get(vape.id).status="SUCCEEDED";
  await db.prepare("UPDATE shop_orders SET next_check=0").run();
  await json("payments/reconcile",{}, {Authorization:"Bearer local-scheduler"});
  const eid=randomUUID();
  assert.equal(await (await event(vape,"PAYMENT_SUCCEEDED",{id:eid})).text(),"success");
  assert.equal(await (await event(vape,"PAYMENT_SUCCEEDED",{id:eid})).text(),"success");
  const job=await poll();assert.equal(job.kind,"shop-deliver");await receipt(job,"retry");
  assert.equal((await orders())[0].status,"paid");
  await db.prepare("UPDATE bridge_jobs SET lease_until=0 WHERE id=?").bind(job.id).run();
  const next=await poll();assert.notEqual(next.lease,job.lease);await receipt(job,"ok");
  assert.equal((await orders())[0].status,"paid");await receipt(next,"ok");
  await event(vape,"PAYMENT_CLOSED",{amount:0});assert.equal((await orders())[0].status,"delivered");
  assert.equal((await event(vape,"REFUND_SUCCEEDED")).status,200);assert.equal((await orders())[0].status,"refund_review");
  await buy("Heart",202);const heartCheck=await poll();await receipt(heartCheck,"ok",{...confirmed,owned:true});await buy("Heart",409);
  await db.prepare("DELETE FROM bridge_jobs WHERE id=?").bind(heartCheck.id).run();
  await buy("Heart",202);await receipt(await poll(),"ok",confirmed);const {order:heart}=await buy("Heart");
  assert.equal(heart.qr_url,"https://qr.alipay.com/test");
  records.get(heart.id).nextAction="CREATE_ATTEMPT";
  const previousAttempts=attemptIds.length;
  await reconcileNow();
  const invalidated=(await orders()).find(o=>o.id===heart.id);
  assert.equal(invalidated.pay_url,null);
  assert.equal(invalidated.qr_url,null);
  assert.equal(attemptIds.length,previousAttempts);
  const renewedHeart=(await buy("Heart")).order;
  assert.equal(renewedHeart.id,heart.id);
  assert.equal(renewedHeart.qr_url,null);
  assert.notEqual(renewedHeart.pay_url,heart.pay_url);
  nextAlipayQr="https://qr.alipay.com/new";
  records.get(heart.id).nextAction="CREATE_ATTEMPT";
  const newCode=(await resume(heart.id)).order;
  assert.equal(newCode.qr_url,nextAlipayQr);
  assert.notEqual(newCode.pay_url,renewedHeart.pay_url);
  nextAlipayQr=undefined;
  await event(heart,"PAYMENT_CLOSED",{amount:0});await event(heart,"PAYMENT_SUCCEEDED");await event(heart,"REFUND_SUCCEEDED");
  assert.equal(await poll(),null);await event(heart,"PAYMENT_SUCCEEDED");
  assert.equal((await orders()).find(o=>o.id===heart.id).status,"refunded");
  const first=(await buy("Heart")).order;
  await event(first,"PAYMENT_CLOSED",{amount:0});
  const second=(await buy("Heart")).order;
  assert.notEqual(first.id,second.id);
  await event(first,"PAYMENT_SUCCEEDED");
  assert.equal((await orders()).find(o=>o.id===first.id).status,"paid");
  assert.equal((await orders()).find(o=>o.id===second.id).status,"closed");
  const repeated=randomUUID();
  const results=await Promise.all([event(second,"PAYMENT_SUCCEEDED",{id:repeated}),event(second,"PAYMENT_SUCCEEDED",{id:repeated})]);
  assert.deepEqual(results.map(r=>r.status),[200,200]);
  assert.equal((await orders()).find(o=>o.id===second.id).status,"duplicate");
  assert.equal((await poll()).id,first.id);
  assert.equal(await poll(),null);
  const other="cd".repeat(32);
  await db.prepare("INSERT INTO web_sessions VALUES(?,?,?,?)").bind(hash(other),randomUUID(),"Other",Date.now()+3600000).run();
  const otherAuth={...auth,Cookie:"__Host-micet-session="+other};
  assert.deepEqual((await json("micet/orders",undefined,otherAuth)).orders,[]);
  const lookup={sku:"Heart",player:"fRiEnd"};
  const firstVisit=await http("micet/recipient",lookup);
  const cookie=firstVisit.headers.get("Set-Cookie");
  assert.match(cookie,/HttpOnly/);
  const guest={...auth,Cookie:cookie.split(";")[0]}, friend=randomUUID();
  await json("micet/recipient",{...lookup,player:"bad name!"},guest,400);
  await json("micet/recipient",lookup,guest,202);
  const lookupJob=await poll();
  await receipt(lookupJob,"ok",{found:false});
  await json("micet/recipient",lookup,guest,404);
  await db.prepare("DELETE FROM bridge_jobs WHERE id=?").bind(lookupJob.id).run();
  await json("micet/recipient",lookup,guest,202);
  await receipt(await poll(),"ok",{uuid:friend,player:"Friend",owned:false});
  assert.deepEqual((await json("micet/recipient",lookup,guest)).recipient,{uuid:friend,player:"Friend"});
  const guestKeys={contact:"  Gift@Example.COM ",password:"12345"};
  const gift={...lookup,...guestKeys,amount:600,channel:"ALIPAY_H5",recipientUuid:friend};
  await json("micet/checkout",{...gift,recipientUuid:uuid},guest,409);
  for(const who of [guest,otherAuth]){
    await json("micet/checkout",{...gift,password:""},who,400);
    await json("micet/checkout",{...gift,password:"1234"},who,400);
    await json("micet/checkout",{...gift,contact:""},who,400);
  }
  const guestOrder=(await json("micet/checkout",gift,guest)).order;
  await json("micet/checkout",gift,otherAuth,409);
  assert.deepEqual((await json("micet/orders",undefined,guest)).orders.map(o=>o.id),[guestOrder.id]);
  assert.deepEqual((await json("micet/orders",undefined,otherAuth)).orders,[]);
  records.get(guestOrder.id).nextAction="CREATE_ATTEMPT";
  afterAttempt=async()=>{assert.equal((await event(guestOrder,"PAYMENT_SUCCEEDED")).status,200);};
  const paidDuringRenewal=(await resume(guestOrder.id,guest)).order;
  afterAttempt=undefined;
  assert.equal(paidDuringRenewal.status,"paid");
  assert.equal(paidDuringRenewal.pay_url,null);
  assert.equal(paidDuringRenewal.qr_url,null);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM bridge_jobs WHERE id=? AND kind='shop-deliver'").bind(guestOrder.id).first()).n,1);
  const grant=await poll();assert.equal(grant.payload.uuid,friend);await receipt(grant,"ok");
  assert.equal((await json("micet/orders",undefined,guest)).orders[0].status,"delivered");
  const boundGift={...gift,password:"independent-password",sku:"Vape",channel:"WECHAT_H5",amount:500};
  await json("micet/checkout",boundGift,otherAuth,202);
  await receipt(await poll(),"ok",{uuid:friend,player:"Friend",owned:false});
  const loggedOrder=(await json("micet/checkout",boundGift,otherAuth)).order;
  assert.deepEqual((await json("micet/orders",undefined,otherAuth)).orders.map(o=>o.id),[loggedOrder.id]);
  assert.deepEqual((await json("micet/orders",undefined,guest)).orders.map(o=>o.id),[guestOrder.id]);
  assert.deepEqual((await json("micet/orders",undefined,{...guest})).orders,[]);
  assert.deepEqual((await json("micet/orders",undefined,{...otherAuth})).orders,[]);
  const phone={"CF-Connecting-IP":"1.1.1.1"};
  await json("micet/order-lookup",{...guestKeys,password:"1234"},phone,400);
  const wrong=await json("micet/order-lookup",{contact:"gift@example.com",password:"wrongpassword"},phone,401);
  const missing=await json("micet/order-lookup",{contact:"another@example.com",password:"wrongpassword"},phone,401);
  assert.equal(wrong.error,missing.error);
  await json("micet/order-lookup",{...guestKeys,contact:"gift@example.com"},phone);
  assert.deepEqual((await json("micet/orders",undefined,phone)).orders.map(o=>o.id),[guestOrder.id]);
  const priorTicket=sessions.get(phone);
  await json("micet/order-lookup",{close:true},phone);
  assert.deepEqual((await json("micet/orders",undefined,{Cookie:priorTicket})).orders,[]);
  assert.deepEqual((await json("micet/orders",undefined,phone)).orders,[]);
  await json("micet/order-lookup",buyerKeys,phone);
  assert((await json("micet/orders",undefined,phone)).orders.some(o=>o.id===vape.id));
  await db.prepare("UPDATE shop_lookup_sessions SET expires_at=0").run();
  assert.deepEqual((await json("micet/orders",undefined,phone)).orders,[]);
  await db.prepare("UPDATE shop_lookup_limits SET attempts=60").run();
  await json("micet/order-lookup",buyerKeys,phone,429);
  await db.prepare("DELETE FROM shop_lookup_limits").run();

  // Verify Micet+ Rank & new Tag (Sakura) end-to-end recipient check, checkout, subject, and delivery.
  const rankCheckout=()=>json("micet/checkout",{...buyerKeys,sku:"Micet+",amount:3800,channel:"WECHAT_H5"},auth,200);
  assert((await json("micet/checkout",{...buyerKeys,sku:"Micet+",amount:3800,channel:"WECHAT_H5"},auth,202)).checking);
  const rankCheck=await poll();
  assert.equal(rankCheck.kind,"shop-recipient");
  assert.equal(rankCheck.payload.sku,"Micet+");
  await receipt(rankCheck,"ok",confirmed);
  const rankOrder=(await rankCheckout()).order;
  assert.equal(records.get(rankOrder.id).subject,"MiCet 永久 Rank Micet+");
  assert.equal((await event(rankOrder,"PAYMENT_SUCCEEDED")).status,200);
  const rankDeliver=await poll();
  assert.equal(rankDeliver.kind,"shop-deliver");
  assert.equal(rankDeliver.payload.sku,"Micet+");
  await receipt(rankDeliver,"ok");
  assert.equal((await orders()).find(o=>o.id===rankOrder.id).status,"delivered");

  assert((await json("micet/checkout",{...buyerKeys,sku:"Sakura",amount:1200,channel:"ALIPAY_H5"},auth,202)).checking);
  const tagCheck=await poll();
  assert.equal(tagCheck.kind,"shop-recipient");
  assert.equal(tagCheck.payload.sku,"Sakura");
  await receipt(tagCheck,"ok",confirmed);
  const sakuraOrder=(await json("micet/checkout",{...buyerKeys,sku:"Sakura",amount:1200,channel:"ALIPAY_H5"},auth,200)).order;
  assert.equal(records.get(sakuraOrder.id).subject,"MiCet 永久称号 Sakura");
  assert.equal((await event(sakuraOrder,"PAYMENT_SUCCEEDED")).status,200);
  const tagDeliver=await poll();
  assert.equal(tagDeliver.kind,"shop-deliver");
  assert.equal(tagDeliver.payload.sku,"Sakura");
  await receipt(tagDeliver,"ok");
  assert.equal((await orders()).find(o=>o.id===sakuraOrder.id).status,"delivered");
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
  const mf = new Miniflare(convertV4MiniflareOptions({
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

  // 4. Cancel-order unblocks a stale pending Xiaodou order so the buyer can re-checkout with TEBEX
  const staleId = "MClegacyxiaodou0001";
  const lookupRow = await db.prepare("SELECT lookup_key FROM shop_orders WHERE id=?").bind(order.id).first();
  await db.prepare(
    "INSERT INTO shop_orders(id,uuid,player,sku,amount,channel,status,pay_url,expires_at,created_at,next_check,buyer,lookup_key) VALUES(?,?,?,?,?,'WECHAT_H5','pending',?,?,?,?,?,?)",
  ).bind(staleId, uuid, "TebexBuyer", "Sakura", 1200, "https://cashier.old/pay", Date.now() + 600_000, Date.now(), Date.now() + 60_000, "account:" + uuid, lookupRow.lookup_key).run();

  // Blocked while stale Xiaodou pending order exists
  await jsonReq("micet/checkout", { ...buyerKeys, sku: "Sakura", amount: 1200, channel: "TEBEX" }, auth, 409);
  // Unauthorized caller cannot cancel
  await jsonReq("micet/cancel-order", { id: staleId }, {}, 404);
  // Delivered order cannot be cancelled
  await jsonReq("micet/cancel-order", { id: order.id }, auth, 409);
  // Owner cancels stale Xiaodou pending order -> closed and unblocked immediately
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
