# MiCet 商店上线

现有 VPS 继续运行网站，现有 Practice 后端负责检查并发放 AquaCore 的永久 Rank（`Micet+`）与永久 Tag（25 款公开售卖标签）。支持通过 `MICET_PRICES_FEN` JSON 一次性配置或通过单项 `MICET_PRICE_<SKU>_FEN` 分别定价，价格留空时该商品只展示。网站订单保存在网站自己的 D1 中，玩家权益由游戏服保存。

## 1. 准备凯支付（KPay V3 托管收银台）商户配置

在凯支付控制台完成以下准备：

1. 完成商户申请并开通所需收款通道（如支付宝、微信支付）。
2. 在「API 密钥」页面创建标准 API Key，勾选 **创建订单**（含关单）、**查询订单** 权限（若后续需要接口退款也可勾选退款），并立即保存只展示一次的 **API Secret**。
3. 为该 API Key 添加并验证异步通知授权域名 `micet.cc.cd`（网站下单时会自动传入通知地址 `https://micet.cc.cd/api/payments/kpay` 与回跳地址 `https://micet.cc.cd/api/payments/return`）。

将以下条目合并到 **仓库外保存的现有私有配置文件**（同时可以移除此前废弃的 `XD_*` 环境变量）。示例中的尖括号需要替换。价格填整数分，100 分等于 1 元。

```dotenv
MICET_SELF_HOSTED=1
MICET_SITE_ORIGIN=https://micet.cc.cd
MICET_BRIDGE_SECRET=<现有网站和游戏服共用的密钥>

# 凯支付 KPay V3 托管收银台配置（必填）
KPAY_API_KEY=<凯支付 API Key，例如 pk_live_xxx>
KPAY_API_SECRET=<凯支付 API Secret，仅保存在服务端>

# 选填：接口根地址，留空默认 https://api.kaipay.cn
# 若使用沙箱联调，填 https://api.kaipay.cn/sandbox 并配 sbx_ 开头的沙箱密钥
KPAY_BASE_URL=
# 选填：托管收银台域名，留空默认使用 https://pay.kaipay.cn 解析相对收银台路径
KPAY_CASHIER_ORIGIN=
# 选填：若 API Key 未绑定固定收款商户且账号下有多个商户，二选一填写商户编码或商户 ID；已绑定固定商户请留空
KPAY_MERCHANT_CODE=
KPAY_MERCHANT_ID=
# 选填：重置 API Secret 轮换期间，可用英文逗号保留旧 Secret 以继续验证历史订单异步通知；无历史待结单可留空
KPAY_LEGACY_API_SECRETS=

# 推荐：用 JSON 一次性配置各商品价格（单位：分，100 分 = 1 元）；留空的商品仅展示
MICET_PRICES_FEN='{"Micet+":3800,"Mythic":1200,"Sakura":1200,"FLASH":1500,"Eclipse":1200,"Inferno":1500,"Premium":800,"Master":800,"Legend":800,"Vape":500,"Heart":600}'
# 也兼容单项环境变量（优先级高于 MICET_PRICES_FEN）
MICET_PRICE_MICET_PLUS_FEN=
MICET_PRICE_VAPE_FEN=
MICET_PRICE_HEART_FEN=
```

要临时暂停凯支付新单，可清空 `KPAY_API_KEY` 后重启（若仍有未结订单需继续接收回调，请保留 `KPAY_API_SECRET`）。公网自托管使用 `MICET_SELF_HOSTED=1`，移除 `MICET_LOCAL_TEST` 和已废弃的 `MICET_PUBLIC_LAUNCH`、`XD_*` 配置。API Secret 仅放在 VPS 的私有文件中，切勿提交到 Git 仓库或暴露到前端。

## 2. 更新网站和游戏服

使用 Node 24，保留现有 D1 路径和仓库外的私有配置。停止原网站进程后备份 `.wrangler/state`，部署新源码和锁文件，执行以下命令。**接入凯支付无需额外数据库迁移**（复用已有的 `0000`–`0005` 表结构）。

```sh
npm ci --include=dev --include=optional --prefer-offline --maxsockets=1
npm run build
```

全新数据库按 `drizzle/0000` 至 `0005` 顺序各执行一次；已升级过 `0005_cashier_recovery.sql` 的现有数据库直接沿用即可。

```sh
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0005_cashier_recovery.sql
```

将以下命令中的配置来源路径替换为上一步的私有文件。每次重新构建后重新安装私有配置；若网站已有 systemd 服务，使用原服务重启即可。

```sh
install -m 600 /path/to/private/micet.dev.vars dist/server/.dev.vars
npm start -- --port 8787
```

Practice 后端沿用 MicetSiteBridge 0.6.0（同时支持 `Micet+` Rank 与 25 款商店 Tag 的在线/离线发放）及现有的 `self-hosted`、`site-url` 和 `bridge-secret` 配置即可。

## 3. Tunnel、WAF 与首单验收

保留现有网站及桥接规则。Tunnel 的网站目标为 `http://127.0.0.1:8787`，主机名路径字段留空。若 Cloudflare WAF 对路径或方法做了限制，确认放行以下入口（并可移除旧的 `/api/payments/xiaodou` 规则）：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/micet/shop`、`/api/micet/orders`、`/api/payments/return` | 商品、当前买家的订单、从收银台返回订单页 |
| POST | `/api/micet/recipient`、`/api/micet/checkout`、`/api/micet/order-lookup`、`/api/micet/continue-payment`、`/api/micet/cancel-order` | 收货角色核验、下单、订单查询、继续付款和关闭待付订单 |
| POST | `/api/payments/kpay` | 凯支付 V3 异步通知回调，必须允许直接到源站，对该路径免浏览器挑战（Managed Challenge / JS Challenge）及登录拦截 |
| POST | `/api/payments/tebex` | Tebex Webhook 回调（若同时启用 Tebex），允许直接到源站，免浏览器挑战及登录拦截 |

`/api/payments/reconcile` 只供网站启动进程在 VPS 本机调用，公网规则可拦截这个路径。应用通过 `X-KPay-Signature`（HMAC-SHA256）、`X-KPay-Body-SHA256`、`X-KPay-Timestamp` 严格验签，再核对商户单号、平台单号、订单金额与实付金额后入账，不会仅凭页面回跳入账。

打开 `https://micet.cc.cd/#shop`，输入自己或朋友的游戏 ID，核验收货角色后填写 QQ 号或邮箱并设置查询密码，点击「支付宝 / 微信支付」即可生成凯支付托管收银台入口。买家可直接点击「打开收银台（支付宝 / 微信）」跳转，或用手机扫码打开收银台付款。付款后即使关闭浏览器，网站进程也会每分钟查单对账，并自动向游戏服（包括离线玩家）发放对应 Rank 或 Tag。

## 对账、关单与退款

* **继续付款**：买家在「我的订单」展开待付订单点击「继续付款」时，网站会调用凯支付 V3 查单接口确认最新状态；若返回 `nextAction=retry`，会自动使用原 `merchantOrderNo` 与原下单参数安全重试，不产生重复单号。
* **关闭订单**：买家点击「关闭订单」时，网站会先调用凯支付 V3 关单接口；若遇超时或状态冲突，会先查单核实，已付款订单会自动转为已付款并触发发货，避免误关已付单。
* **历史旧单**：此前通过小豆遗留的未付款旧单仍可在「我的订单」中点击「关闭订单」直接作废，之后可立即改用凯支付重新下单。
* **对账与退款**：每笔已付订单的详情中都会记录凯支付平台订单号（`KPay P...`），可在凯支付控制台按商户订单号（`MC...`）或平台订单号核对。在凯支付控制台操作退款后，自动流程不会扣除已发放的游戏内 Tag/Rank，请由服主按售后流程核查处理。

## 4. Tebex 支付与 Webhook 配置（可选）

如果后续仍希望同时开启或切换回 Tebex，只需在私有 `.dev.vars` 中保留或填入以下环境变量；不需要 Tebex 时全部留空或删掉即可，商店将只显示凯支付。

```dotenv
# 必填：Tebex Dashboard -> Integrations -> Webhooks 页面获取的 Secret Key
TEBEX_WEBHOOK_SECRET=<Tebex Webhook Secret>
# 站内 Headless 结账必填：Integrations -> API Keys 中的 Public Token
TEBEX_PUBLIC_TOKEN=<Tebex Public Token>
# 强烈推荐：Integrations -> API Keys 中的 Private Key
TEBEX_PRIVATE_KEY=<Tebex Private Key>
# 站内 Headless 结账必填：商品 SKU 到 Tebex Package ID 的 JSON 映射
TEBEX_PACKAGES='{"Micet+":"6276316","Sakura":"6276317"}'
# 选填：启用官方来源 IP 白名单
TEBEX_ALLOWED_IPS=18.209.80.3,54.87.231.232
# 选填：留空默认 https://headless.tebex.io
TEBEX_HEADLESS_URL=
# 选填：限定收银台域名（如 https://pay.tebex.io）
TEBEX_CASHIER_ORIGIN=
```
