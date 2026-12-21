declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    MICET_MODE?: string;
    MICET_BRIDGE_SECRET?: string;
    /** Retired. A value of "1" blocks requests until the deployment is migrated. */
    MICET_PUBLIC_LAUNCH?: string;
    MICET_SELF_HOSTED?: string;
    MICET_SITE_ORIGIN?: string;
    MICET_LOCAL_TEST?: string;
    MICET_STATUS_URL?: string;
    KPAY_BASE_URL?: string;
    KPAY_API_KEY?: string;
    KPAY_API_SECRET?: string;
    KPAY_LEGACY_API_SECRETS?: string;
    KPAY_CASHIER_ORIGIN?: string;
    KPAY_MERCHANT_CODE?: string;
    KPAY_MERCHANT_ID?: string;
    TEBEX_WEBHOOK_SECRET?: string;
    TEBEX_PUBLIC_TOKEN?: string;
    TEBEX_PRIVATE_KEY?: string;
    TEBEX_PACKAGES?: string;
    TEBEX_HEADLESS_URL?: string;
    TEBEX_CASHIER_ORIGIN?: string;
    TEBEX_ALLOWED_IPS?: string;
    MICET_PRICES_FEN?: string;
    MICET_PRICE_MICET_PLUS_FEN?: string;
    MICET_PRICE_VAPE_FEN?: string;
    MICET_PRICE_HEART_FEN?: string;
    [key: `MICET_PRICE_${string}_FEN`]: string | undefined;
    MICET_RECONCILE_TOKEN?: string;
  }
}
