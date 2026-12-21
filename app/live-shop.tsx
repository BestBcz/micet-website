"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { api } from "@/lib/micet-client";
import {
  catalog,
  formatNameTagPreview,
  formatTagDisplay,
  tagCategoryTabs,
  type CatalogItem,
  type Link,
} from "@/lib/micet-data";
import { enterCards, useSlidingIndicator } from "./site-motion";
import { McText } from "./mc-text";

type Channel = "KPAY" | "TEBEX";
type Product = CatalogItem & { amount: number | null; tebex?: boolean };
type Offer = { products: Product[]; channels: Channel[] };
type Purchase = {
  id: string; player: string; sku: string; amount: number; channel: string;
  status: string; pay_url: string | null; qr_url: string | null; expires_at: number | null;
};
type TagFilter = (typeof tagCategoryTabs)[number]["id"];
type SwitchDirection = "initial" | "forward" | "backward";

const channelLabels: Record<string, string> = {
  KPAY: "支付宝 / 微信支付",
  TEBEX: "Tebex 在线支付",
  WECHAT_H5: "微信支付（旧渠道）",
  ALIPAY_H5: "支付宝（旧渠道）",
};
const channelName = (channel: string) => channelLabels[channel] ?? channel;
const states: Record<string, string> = {
  pending: "待付款", paid: "已付款，等待游戏发放", delivered: "已到账", review: "发放待人工核查",
  closed: "已关闭", failed: "支付失败", duplicate: "重复付款，待人工处理", refunded: "已退款", refund_review: "退款待人工核查",
};
const price = (fen: number) => "¥" + (fen / 100).toFixed(2);
const rankItem = catalog.find(item => item.kind === "rank")!;
const tagItems = catalog.filter(item => item.kind === "tag");

function nameTagSlotBadge(item: CatalogItem): string | null {
  if (item.nameTagPosition === "SUFFIX") return "头顶后缀 " + (item.nameTagSuffix ?? item.prefix);
  if (item.nameTagPosition === "BOTH") return "头顶前后缀 " + (item.nameTagPrefix ?? item.prefix);
  if (item.nameTagPrefix) return "头顶前缀 " + item.nameTagPrefix;
  return null;
}

function Cashier({ order }: { order: Purchase }) {
  const material = order.qr_url || order.pay_url;
  const image = useMemo(() => {
    if (!material) return null;
    const qr = qrcode(0, "M");
    qr.addData(material, "Byte");
    qr.make();
    return qr.createDataURL(5, 20);
  }, [material]);
  if (!order.pay_url || !image) {
    return order.channel === "WECHAT_H5" || order.channel === "ALIPAY_H5"
      ? <p className="muted">该旧支付渠道已下线，请点击下方「关闭订单」后重新下单。</p>
      : <p className="muted">当前没有可用的收银台链接。点击「继续付款」检查原订单。</p>;
  }
  return <div className="qr-card">
    <div className="qr-frame">
      <img src={image} alt={channelName(order.channel) + "收银台二维码"} width={210} height={210} />
    </div>
    <a className="btn primary" href={order.pay_url} rel="noreferrer" referrerPolicy="no-referrer">
      {order.channel === "TEBEX" ? "打开 Tebex 收银台" : "打开收银台（支付宝 / 微信）"}
    </a>
    <small className="label">
      {order.channel === "TEBEX"
        ? "请点击打开 Tebex 收银台（支持支付宝、微信支付及银行卡），或手机扫码打开。"
        : "请点击打开凯支付托管收银台选择支付宝或微信付款，也可手机扫码打开。"}
    </small>
  </div>;
}

function LookupFields({ contact, password, onContact, onPassword, creating = false }: {
  contact: string; password: string; onContact: (s: string) => void; onPassword: (s: string) => void; creating?: boolean;
}) {
  return <>
    <div className="form-field">
      <label htmlFor="order-contact">买家的 QQ 号或邮箱</label>
      <input id="order-contact" className="shop-player" value={contact} onChange={e => onContact(e.target.value)}
        placeholder="用于跨设备查询订单" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={254} required />
    </div>
    <div className="form-field">
      <label htmlFor="order-password">订单查询密码</label>
      <input id="order-password" className="shop-player" type="password" value={password} onChange={e => onPassword(e.target.value)}
        placeholder="至少 5 个字符" autoComplete={creating ? "new-password" : "current-password"} minLength={5} maxLength={128} required />
    </div>
  </>;
}

export function LiveShop({ linked, onOrder }: { linked?: Link | null; onOrder: (id: string) => void }) {
  const [contact, setContact] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [offer, setOffer] = useState<Offer>();
  const [selected, select] = useState<Product>();
  const [filterState, setFilterState] = useState<{ id: TagFilter; dir: SwitchDirection }>({ id: "all", dir: "initial" });
  const filter = filterState.id;
  const [busy, setBusy] = useState(false);
  const [typedPlayer, setPlayer] = useState<string>();
  const player = typedPlayer ?? linked?.player ?? "";
  const [recipient, setRecipient] = useState<Link>();
  const [error, setError] = useState("");
  const [revision, retry] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const checkoutRef = useRef<HTMLElement>(null);
  const filterRef = useSlidingIndicator<HTMLDivElement>(filter, 8);

  useEffect(() => {
    const stop = new AbortController();
    api<Offer>("shop", undefined, stop.signal).then(setOffer).catch(e => { if (!stop.signal.aborted) setError(e.message); });
    return () => { stop.abort(); pending.current?.abort(); };
  }, [revision]);

  useEffect(() => {
    if (selected) checkoutRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selected]);

  async function submit(channel?: Channel) {
    if (!selected || pending.current || (channel && !recipient)) return;
    if (channel && password !== confirm) { setError("两次输入的查询密码不一致。"); return; }
    const stop = new AbortController();
    pending.current = stop;
    setBusy(true); setError("");
    try {
      for (let i = 0; i < 20; i++) {
        const result = await api<{ order?: Purchase; recipient?: Link; checking?: boolean }>(channel ? "checkout" : "recipient",
          { sku: selected.name, player: player.trim(), amount: selected.amount, channel, recipientUuid: recipient?.uuid, ...(channel ? { contact, password } : {}) }, stop.signal);
        if (result.recipient) { setRecipient(result.recipient); return; }
        if (result.order) { onOrder(result.order.id); return; }
        if (!result.checking) break;
        await new Promise(resolve => setTimeout(resolve, 1000));
        stop.signal.throwIfAborted();
      }
      throw new Error("游戏服未能及时核对权益，请稍后再试。");
    } catch (e) { if (!stop.signal.aborted) setError((e as Error).message); }
    finally { pending.current = null; if (!stop.signal.aborted) setBusy(false); }
  }

  const previewName = player.trim() || linked?.player || "KairoPvP";
  const rankProduct = offer?.products.find(i => i.name === rankItem.name);
  const rankSelected = selected?.name === rankItem.name;
  const visibleTags = filter === "all" ? tagItems : tagItems.filter(item => item.category === filter);
  const channelsFor = (product?: Product) => (offer?.channels ?? []).filter(c => c !== "TEBEX" || product?.tebex);
  const selectedChannels = channelsFor(selected);

  function switchFilter(next: TagFilter) {
    setFilterState(previous => {
      if (previous.id === next) return previous;
      const fromIndex = tagCategoryTabs.findIndex(tab => tab.id === previous.id);
      const toIndex = tagCategoryTabs.findIndex(tab => tab.id === next);
      return { id: next, dir: toIndex >= fromIndex ? "forward" : "backward" };
    });
  }

  return <>
    <div className="page-intro">
      <a className="crumb" href="#home">MiCet.cc</a>
      <div className="page-intro-head">
        <div>
          <h1>商店</h1>
          <p>选购 MiCet+ 尊享 Rank 与游戏内永久装饰称号，支持离线到账与赠送好友。</p>
        </div>
        <a className="btn compact" href="#orders">我的订单 <span className="link-arrow" aria-hidden="true">→</span></a>
      </div>
    </div>

    <section
      className={"panel card vstack tag-card rank-showcase" + (rankSelected ? " shop-card-selected" : "")}
      data-tag-color={rankItem.color}
      aria-label="Micet+ 尊享 Rank"
    >
      <span className="tag-card-corners" aria-hidden="true" />
      <div className="shop-card-top">
        <div className="catalog-tag-name">
          <div className="shop-meta-row">
            <span className="rank-brand-display">
              <span className="tag-aqua">Mi</span>
              <span className="tag-white">cet</span>
              <span className="tag-yellow">+</span>
            </span>
            <span className="shop-badge accent">唯一付费 Rank</span>
            <span className="shop-badge">永久有效</span>
          </div>
          <span className="catalog-tag-caption"><McText text={rankItem.description} /></span>
        </div>
        {rankProduct?.amount ? <span className="shop-price">{price(rankProduct.amount)}</span> : null}
      </div>

      <div className="rank-preview-grid">
        <div className="mc-chat-preview" aria-label="Micet+ 聊天效果预览">
          <span className="mc-chat-prefix tag-aqua"><McText text="✦" /></span>
          <span className="mc-chat-name tag-aqua">{previewName}:</span>
          <span className="mc-chat-msg">gg</span>
          <span className="mc-chat-label">聊天 1</span>
        </div>
        <div className="mc-chat-preview" aria-label="Micet+ 品牌聊标预览">
          <span className="mc-chat-prefix">
            <span className="tag-aqua">Mi</span>
            <span className="tag-white">cet</span>
            <span className="tag-yellow">+</span>
          </span>
          <span className="mc-chat-name tag-aqua">{previewName}:</span>
          <span className="mc-chat-msg">gg</span>
          <span className="mc-chat-label">聊天 2</span>
        </div>
        <div className="mc-chat-preview mc-nametag-preview" aria-label="Micet+ 头顶效果预览">
          <span className="mc-nametag-sample">
            <span className="mc-chat-prefix tag-aqua"><McText text="✦" /></span>
            <span className="mc-chat-name tag-aqua">{previewName}</span>
          </span>
          <span className="mc-chat-label">头顶标</span>
        </div>
      </div>

      {rankItem.perks && <ul className="rank-perks">
        {rankItem.perks.map(perk => <li key={perk}><McText text={perk} /></li>)}
      </ul>}

      <div className="form-actions">
        {rankProduct?.amount && channelsFor(rankProduct).length
          ? <button className="btn primary" disabled={busy} onClick={() => { select(rankProduct); setRecipient(undefined); setError(""); }}>
            {rankSelected ? "已选 Micet+" : "购买 Micet+"}
          </button>
          : <small className="label">仅供展示</small>}
      </div>
    </section>

    <section className="section" aria-label="装饰标签">
      <div className="section-title">
        <div>
          <h2>装饰称号 · Tags</h2>
          <p>共 {tagItems.length} 款永久标签；头顶前缀与后缀只要不冲突即可同时佩戴。</p>
        </div>
      </div>

      <div className="panel shop-filter-bar">
        <div className="pills" ref={filterRef} aria-label="标签分类">
          {tagCategoryTabs.map(tab => {
            const count = tab.id === "all" ? tagItems.length : tagItems.filter(i => i.category === tab.id).length;
            return <button type="button" key={tab.id} className="pill" aria-pressed={filter === tab.id} onClick={() => switchFilter(tab.id)}>
              <span>{tab.label}</span>
              <span className="pill-count">({count})</span>
            </button>;
          })}
          <span className="sliding-beam" aria-hidden="true" />
        </div>
      </div>

      <div className="cards tag-cards" key={filter} data-switch-dir={filterState.dir} ref={enterCards}>{visibleTags.map(tag => {
        const product = offer?.products.find(i => i.name === tag.name);
        const isSelected = selected?.name === tag.name;
        const display = formatTagDisplay(tag);
        const slotBadge = nameTagSlotBadge(tag);
        const head = formatNameTagPreview(tag);
        const showHeadPreview = Boolean(slotBadge);
        return <article
          className={"panel card vstack tag-card" + (isSelected ? " shop-card-selected" : "")}
          key={tag.name}
          data-tag-card=""
          data-tag-color={tag.color}
        >
          <span className="tag-card-corners" aria-hidden="true" />
          <div className="vstack shop-card-body">
            <div className="shop-card-top">
              <h3 className="catalog-tag-name">
                <span className={"tag tag-" + tag.color}><McText text={display} /></span>
                <span className="catalog-tag-caption">{tag.name}</span>
              </h3>
              {product?.amount ? <span className="shop-price">{price(product.amount)}</span> : null}
            </div>
            <div className="shop-meta-row">
              {tag.borderless && <span className="shop-badge">无边框</span>}
              {slotBadge && <span className="shop-badge accent"><span><McText text={slotBadge} /></span></span>}
              {tag.stackable && <span className="shop-badge">可堆叠 ×{tag.stackable}</span>}
            </div>
            <p className="shop-desc"><McText text={tag.description} /></p>
            <div className="mc-chat-preview" aria-label={"游戏内聊天效果预览：" + tag.name}>
              <span className={"mc-chat-prefix tag-" + tag.color}><McText text={display} /></span>
              <span className="mc-chat-name">{previewName}:</span>
              <span className="mc-chat-msg">gg</span>
              <span className="mc-chat-label">聊天</span>
            </div>
            {showHeadPreview && <div className="mc-chat-preview mc-nametag-preview" aria-label={"游戏内头顶效果预览：" + tag.name}>
              <span className="mc-nametag-sample">
                {head.prefix && <span className={"mc-chat-prefix tag-" + tag.color}><McText text={head.prefix} /></span>}
                <span className="mc-chat-name">{previewName}</span>
                {head.suffix && <span className={"mc-chat-prefix tag-" + tag.color}><McText text={head.suffix} /></span>}
              </span>
              <span className="mc-chat-label">头顶</span>
            </div>}
          </div>
          {product?.amount && channelsFor(product).length
            ? <button className={isSelected ? "btn primary" : "btn"} disabled={busy} onClick={() => { select(product); setRecipient(undefined); setError(""); }}>
              {isSelected ? "已选 " + tag.name : "购买 " + tag.name}
            </button>
            : <small className="label">仅供展示</small>}
        </article>;
      })}</div>
    </section>

    {selected && <section ref={checkoutRef} className="panel card vstack checkout-panel" aria-label="确认订单">
      <div className="step-track" aria-label="购买步骤">
        <span className={"step-item " + (recipient ? "done" : "active")}><span className="step-num">01</span>核验收货角色</span>
        <span className={"step-item " + (recipient ? "active" : "")}><span className="step-num">02</span>设置查询密码</span>
        <span className="step-item"><span className="step-num">03</span>支付并自动发奖</span>
      </div>
      <div className="shop-card-top">
        <h2>购买 {selected.name} {selected.kind === "rank" ? "· 永久 Rank" : "· 永久称号"}</h2>
        {selected.amount && <span className="shop-price">{price(selected.amount)}</span>}
      </div>
      <form className="vstack" onSubmit={e => { e.preventDefault(); void submit(); }}>
        <div className="form-field">
          <label htmlFor="shop-player">收货玩家的游戏 ID</label>
          <input id="shop-player" className="shop-player" value={player} maxLength={16} autoCapitalize="none" autoCorrect="off" spellCheck={false}
            placeholder="输入 Minecraft ID" required pattern="[A-Za-z0-9_]{1,16}" disabled={busy} aria-describedby="shop-hint"
            onChange={e => { setPlayer(e.target.value); setRecipient(undefined); setError(""); }} />
          <small id="shop-hint" className="label">填自己或朋友的游戏 ID，收货玩家可以离线。</small>
        </div>
        {!recipient && <button className="btn primary" disabled={busy || !player.trim()}>{busy ? "正在查找玩家档案…" : "核验收货玩家"}</button>}
      </form>
      {recipient && <>
        <div className="recipient-summary" role="status">
          <span>收货角色 <strong>{recipient.player}</strong> · 永久解锁</span>
          <strong>实付 {price(selected.amount!)}</strong>
        </div>
        <form className="vstack" onSubmit={e => {
          e.preventDefault();
          const button = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
          const channel = offer?.channels.find(c => c === button?.value);
          if (channel) void submit(channel);
        }}>
          <small className="label">请为这笔订单设一个独立查询密码（至少 5 个字符）。换设备时，用同一组 QQ 号或邮箱和密码查询。</small>
          <LookupFields creating contact={contact} password={password} onContact={setContact} onPassword={setPassword} />
          <div className="form-field">
            <label htmlFor="order-confirm">确认查询密码</label>
            <input id="order-confirm" className="shop-player" type="password" autoComplete="new-password" value={confirm}
              placeholder="再次输入查询密码" onChange={e => setConfirm(e.target.value)} minLength={5} maxLength={128} required />
          </div>
          <div className="form-actions">
            {selectedChannels.map(c => <button key={c} value={c} disabled={busy} className="btn primary">{channelName(c)}</button>)}
          </div>
        </form>
      </>}
      {busy && <p className="label" role="status">{recipient ? "正在准备收银台…" : "正在查找玩家档案…"}</p>}
    </section>}
    {error && <p className="inline-error" role="alert">{error} {!offer && <button className="btn compact" onClick={() => { setError(""); retry(n => n + 1); }}>重试</button>}</p>}
  </>;
}

function PaymentDetails({ order, onUpdate }: { order: Purchase; onUpdate: (order: Purchase) => void }) {
  const [checking, setChecking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [notice, setNotice] = useState("");
  const [unverifiedUrl, setUnverifiedUrl] = useState<string | null>(null);
  const busy = checking || cancelling;
  async function resume() {
    setChecking(true);
    setConfirmCancel(false);
    setNotice("");
    try {
      const result = await api<{ order: Purchase }>("continue-payment", { id: order.id });
      setUnverifiedUrl(null);
      onUpdate(result.order);
      if (result.order.status === "pending" && !result.order.pay_url) setNotice("支付状态正在核对，请稍后再试。");
    } catch (e) { setUnverifiedUrl(order.pay_url); setNotice((e as Error).message); }
    finally { setChecking(false); }
  }
  async function closeOrder() {
    setCancelling(true);
    setNotice("");
    try {
      const result = await api<{ order: Purchase }>("cancel-order", { id: order.id });
      setConfirmCancel(false);
      onUpdate(result.order);
      if (result.order.status === "paid" || result.order.status === "delivered") {
        setNotice("检测到该订单已完成付款，已自动为你同步状态。");
      }
    } catch (e) { setNotice((e as Error).message); }
    finally { setCancelling(false); }
  }
  return <div className="vstack">
    {!checking && (!unverifiedUrl || unverifiedUrl !== order.pay_url) && <Cashier order={order} />}
    <div className="form-actions">
      <button className="btn" disabled={busy} onClick={() => void resume()}>{checking ? "正在核对订单…" : "继续付款"}</button>
      {!confirmCancel
        ? <button className="btn" disabled={busy} onClick={() => setConfirmCancel(true)}>关闭订单</button>
        : <>
          <button className="btn primary" disabled={busy} onClick={() => void closeOrder()}>{cancelling ? "正在关闭…" : "确认关闭"}</button>
          <button className="btn" disabled={busy} onClick={() => setConfirmCancel(false)}>取消</button>
        </>}
    </div>
    {confirmCancel && <small className="label">关闭后该笔待付订单将作废，你可以重新下单或更换支付方式。</small>}
    {notice && <p className="label" role="status">{notice}</p>}
  </div>;
}

export function LiveOrders({ linked, focus }: { linked?: Link | null; focus?: string }) {
  const [orders, setOrders] = useState<Purchase[]>();
  const [contact, setContact] = useState("");
  const [password, setPassword] = useState("");
  const [unlocked, setUnlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [expanded, expand] = useState<string | null>(focus ?? null);

  useEffect(() => {
    const stop = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const data = await api<{ orders: Purchase[]; unlocked: boolean }>("orders", undefined, stop.signal);
        if (stop.signal.aborted) return;
        setOrders(data.orders); setUnlocked(data.unlocked); setError("");
        if (data.orders.some(o => o.status === "pending" || o.status === "paid")) timer = setTimeout(update, 3500);
        else if (data.unlocked) timer = setTimeout(update, 60000);
      } catch (e) { if (!stop.signal.aborted) setError((e as Error).message); }
    }
    void update(); return () => { stop.abort(); clearTimeout(timer); };
  }, [linked, revision]);

  async function lookup(close = false) {
    setBusy(true); setLookupError("");
    try {
      await api("order-lookup", close ? { close: true } : { contact, password });
      setPassword(""); setOrders(undefined); setUnlocked(!close);
      if (close) setContact("");
      refresh(n => n + 1);
    } catch (e) { setLookupError((e as Error).message); }
    finally { setBusy(false); }
  }

  return <>
    <div className="page-intro">
      <a className="crumb" href="#shop">返回商店</a>
      <div className="page-intro-head">
        <div>
          <h1>我的订单</h1>
          <p>查看历史购买记录、付款状态与游戏内权益发放进度。</p>
        </div>
        {unlocked && <button className="btn compact" disabled={busy} onClick={() => void lookup(true)}>退出订单查询</button>}
      </div>
    </div>

    {error && <p className="inline-error" role="alert">{error} <button className="btn compact" onClick={() => refresh(n => n + 1)}>重试</button></p>}

    {!unlocked && <form className="panel card vstack" onSubmit={e => { e.preventDefault(); void lookup(); }}>
      <p>输入下单时填写的 QQ 号或邮箱和查询密码，可在任何设备查看对应订单。</p>
      <LookupFields contact={contact} password={password} onContact={setContact} onPassword={setPassword} />
      <button className="btn primary" disabled={busy}>{busy ? "正在查询…" : "查询订单"}</button>
    </form>}

    {lookupError && <p className="inline-error" role="alert">{lookupError}</p>}

    <div className="section vstack">
      {!unlocked && Boolean(orders?.length) && <h2>历史购买记录</h2>}
      {!orders ? <div className="panel"><div className="skeleton-wrap" role="status" aria-label="正在读取订单">
        <div className="skeleton-row"><span className="skeleton-bar" /><span className="skeleton-bar" /><span className="skeleton-bar" /></div>
        <div className="skeleton-row"><span className="skeleton-bar" /><span className="skeleton-bar short" /><span className="skeleton-bar" /></div>
      </div></div>
        : !orders.length ? (unlocked && <div className="panel"><p className="message">暂无订单。</p></div>)
        : orders.map((o, index) => <article key={o.id} className={"panel card vstack" + (focus === o.id ? " order-focus" : "")}>
          <div className="order-header">
            <h2>{o.sku} · {price(o.amount)}</h2>
            <span className={"status-chip " + o.status} role="status">{states[o.status] ?? "待核查"}</span>
          </div>
          <p>{o.player} · 永久解锁 · {channelName(o.channel)}</p>
          {o.status === "paid" && <small className="label">正在向收货角色发放，离线也可到账。</small>}
          {o.status === "pending" && <>
            <button className="btn" onClick={() => expand((expanded ?? orders[0].id) === o.id ? "" : o.id)}>
              {(expanded === o.id || (expanded === null && index === 0)) ? "收起付款详情" : "展开付款详情"}
            </button>
            {(expanded === o.id || (expanded === null && index === 0)) && <PaymentDetails order={o} onUpdate={updated => {
              setOrders(list => list?.map(existing => existing.id === updated.id ? updated : existing));
              refresh(n => n + 1);
            }} />}
          </>}
          <small className="label">订单 {o.id}</small>
        </article>)}
    </div>
  </>;
}
