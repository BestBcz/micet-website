export type Mode = "demo" | "bridge";
export type Link = { uuid: string; player: string };
export type Score = { id: string; name: string; elo: number | null; wins: number; losses: number };
export type Profile = Link & { scores: Score[] };
export type Entry = Link & { elo: number };
export type Board = { id: string; name: string; entries: Entry[] };
export type Match = { id: string; kit: string; opponents: string[]; result: "win" | "loss" | "draw"; endedAt: number; ranked: boolean; delta: number | null };
export type Order = { id: string; sku: string; player: string; status: "pending" | "paid" | "delivered" | "failed"; mode: Mode; created_at: number; detail?: string | null };

export type CatalogKind = "rank" | "tag";
export type CatalogCategory = "Rank" | "Titles" | "Text" | "Symbols";
export type TagColor =
  | "aqua"
  | "dark-gray"
  | "gold"
  | "dark-purple"
  | "light-purple"
  | "yellow"
  | "blue"
  | "red"
  | "dark-red"
  | "green"
  | "gray"
  | "white"
  | "black";
export type NameTagPosition = "PREFIX" | "SUFFIX" | "BOTH";

export type CatalogItem = {
  readonly name: string;
  readonly kind: CatalogKind;
  readonly category: CatalogCategory;
  readonly prefix: string;
  readonly color: TagColor;
  readonly borderless: boolean;
  readonly nameTagPosition: NameTagPosition;
  readonly nameTagPrefix?: string;
  readonly nameTagSuffix?: string;
  readonly stackable?: number;
  readonly description: string;
  readonly perks?: readonly string[];
  readonly priceEnv: string;
};

export const TEST_SKU = "micet-test";
export const DEMO_PLAYER = "KairoPvP";
export const testTag = { tag: "MICET TEST", name: "测试标签", description: "用于验证站内结账和游戏内 Tag 发放。" };

export const tagCategoryTabs = [
  { id: "all", label: "全部标签" },
  { id: "Titles", label: "主题头衔" },
  { id: "Text", label: "纯文本" },
  { id: "Symbols", label: "符号与颜文字" },
] as const;

// AquaCore Rank & Tags currently offered to the public (synchronized with AquaCore store-config & MicetSiteBridge 0.6.0).
export const catalog: readonly CatalogItem[] = [
  // Unique Paid Rank
  {
    name: "Micet+",
    kind: "rank",
    category: "Rank",
    prefix: "✦",
    color: "aqua",
    borderless: true,
    nameTagPosition: "PREFIX",
    nameTagPrefix: "✦",
    description: "全服唯一付费尊享 Rank：青色基础名色、/color 15 色改名、/tags 单色改色、免发言冷却，附赠 ✦ 与 Micet+ 两款专属聊标及 ✦ 专属头顶标。",
    perks: [
      "青色基础名色 & 15 色 /color 改名（不含深红）",
      "/tags 单色标签自由换色权限",
      "免除公屏聊天发言冷却",
      "自带 ✦（聊天 + 头顶）与 Micet+（聊天）两款专属标",
    ],
    priceEnv: "MICET_PRICE_MICET_PLUS_FEN",
  },

  // Titles (5)
  {
    name: "Mythic",
    kind: "tag",
    category: "Titles",
    prefix: "Mythic☪",
    color: "dark-purple",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "深紫星月神话头衔，聊天与头顶前缀同显 [Mythic☪]",
    priceEnv: "MICET_PRICE_MYTHIC_FEN",
  },
  {
    name: "Sakura",
    kind: "tag",
    category: "Titles",
    prefix: "Sakura✿",
    color: "light-purple",
    borderless: false,
    nameTagPosition: "SUFFIX",
    nameTagSuffix: "✿",
    description: "粉色樱花头衔，头顶为独立后缀 ✿（可与前缀 NameTag 同时佩戴）",
    priceEnv: "MICET_PRICE_SAKURA_FEN",
  },
  {
    name: "FLASH",
    kind: "tag",
    category: "Titles",
    prefix: "⚡FLASH⚡",
    color: "yellow",
    borderless: false,
    nameTagPosition: "BOTH",
    nameTagPrefix: "⚡",
    nameTagSuffix: "⚡",
    description: "亮黄闪电头衔，头顶同时环绕前后缀 ⚡",
    priceEnv: "MICET_PRICE_FLASH_FEN",
  },
  {
    name: "Eclipse",
    kind: "tag",
    category: "Titles",
    prefix: "Eclipse☾",
    color: "blue",
    borderless: false,
    nameTagPosition: "PREFIX",
    nameTagPrefix: "☾",
    description: "靛蓝日蚀头衔，头顶为独立弯月前缀 ☾（可与后缀 NameTag 同时佩戴）",
    priceEnv: "MICET_PRICE_ECLIPSE_FEN",
  },
  {
    name: "Inferno",
    kind: "tag",
    category: "Titles",
    prefix: "⚔Inferno⚔",
    color: "red",
    borderless: false,
    nameTagPosition: "BOTH",
    nameTagPrefix: "⚔",
    nameTagSuffix: "⚔",
    description: "猩红战焰头衔，头顶同时环绕双剑前后缀 ⚔",
    priceEnv: "MICET_PRICE_INFERNO_FEN",
  },

  // Text (11)
  {
    name: "Premium",
    kind: "tag",
    category: "Text",
    prefix: "Premium",
    color: "aqua",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "青色经典纯文本标签（聊天与头顶前缀通用）",
    priceEnv: "MICET_PRICE_PREMIUM_FEN",
  },
  {
    name: "Master",
    kind: "tag",
    category: "Text",
    prefix: "Master",
    color: "dark-gray",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "深灰硬核纯文本标签（聊天与头顶前缀通用）",
    priceEnv: "MICET_PRICE_MASTER_FEN",
  },
  {
    name: "Legend",
    kind: "tag",
    category: "Text",
    prefix: "Legend",
    color: "gold",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "鎏金传奇纯文本标签（聊天与头顶前缀通用）",
    priceEnv: "MICET_PRICE_LEGEND_FEN",
  },
  {
    name: "Vape",
    kind: "tag",
    category: "Text",
    prefix: "Vape",
    color: "red",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "经典红色 Vape 纯文本标签",
    priceEnv: "MICET_PRICE_VAPE_FEN",
  },
  {
    name: "BestWW",
    kind: "tag",
    category: "Text",
    prefix: "BestWW",
    color: "red",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "红标世界最强（Best Worldwide）纯文本标签",
    priceEnv: "MICET_PRICE_BESTWW_FEN",
  },
  {
    name: "GOD",
    kind: "tag",
    category: "Text",
    prefix: "GOD",
    color: "yellow",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "亮黄极简 GOD 纯文本标签",
    priceEnv: "MICET_PRICE_GOD_FEN",
  },
  {
    name: "0ms",
    kind: "tag",
    category: "Text",
    prefix: "0ms",
    color: "aqua",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "青色零延迟 PvP 纯文本标签",
    priceEnv: "MICET_PRICE_0MS_FEN",
  },
  {
    name: "Aura",
    kind: "tag",
    category: "Text",
    prefix: "Aura",
    color: "light-purple",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "粉紫气场潮流纯文本标签",
    priceEnv: "MICET_PRICE_AURA_FEN",
  },
  {
    name: "Rich",
    kind: "tag",
    category: "Text",
    prefix: "$$$",
    color: "green",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "亮绿 [$$$] 财富炫耀纯文本标签",
    priceEnv: "MICET_PRICE_RICH_FEN",
  },
  {
    name: "FW",
    kind: "tag",
    category: "Text",
    prefix: "FW",
    color: "gray",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "灰色趣味纯文本标签",
    priceEnv: "MICET_PRICE_FW_FEN",
  },
  {
    name: "Snow",
    kind: "tag",
    category: "Text",
    prefix: "Snow",
    color: "white",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "纯白雪景风格纯文本标签",
    priceEnv: "MICET_PRICE_SNOW_FEN",
  },

  // Symbols — Bordered (3) + Borderless (6)
  {
    name: "Heart",
    kind: "tag",
    category: "Symbols",
    prefix: "❤",
    color: "dark-red",
    borderless: false,
    nameTagPosition: "PREFIX",
    stackable: 3,
    description: "深红带框爱心 [❤]，聊天最多可堆叠 3 层",
    priceEnv: "MICET_PRICE_HEART_FEN",
  },
  {
    name: "Cat",
    kind: "tag",
    category: "Symbols",
    prefix: "=^.^=",
    color: "light-purple",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "粉紫带框猫咪颜文字 [=^.^=]",
    priceEnv: "MICET_PRICE_CAT_FEN",
  },
  {
    name: "Warning",
    kind: "tag",
    category: "Symbols",
    prefix: "⚠",
    color: "yellow",
    borderless: false,
    nameTagPosition: "PREFIX",
    description: "亮黄带框警示符号 [⚠]",
    priceEnv: "MICET_PRICE_WARNING_FEN",
  },
  {
    name: "Verified",
    kind: "tag",
    category: "Symbols",
    prefix: "✔",
    color: "aqua",
    borderless: true,
    nameTagPosition: "PREFIX",
    description: "青色无边框认证对勾符号 ✔",
    priceEnv: "MICET_PRICE_VERIFIED_FEN",
  },
  {
    name: "YinYang",
    kind: "tag",
    category: "Symbols",
    prefix: "☯",
    color: "black",
    borderless: true,
    nameTagPosition: "PREFIX",
    description: "玄黑无边框太极阴阳符号 ☯",
    priceEnv: "MICET_PRICE_YINYANG_FEN",
  },
  {
    name: "Snowflake",
    kind: "tag",
    category: "Symbols",
    prefix: "❄",
    color: "white",
    borderless: true,
    nameTagPosition: "PREFIX",
    stackable: 3,
    description: "纯白无边框雪花符号 ❄，聊天最多可堆叠 3 层",
    priceEnv: "MICET_PRICE_SNOWFLAKE_FEN",
  },
  {
    name: "Crown",
    kind: "tag",
    category: "Symbols",
    prefix: "♚",
    color: "gold",
    borderless: true,
    nameTagPosition: "PREFIX",
    description: "金色无边框王者皇冠符号 ♚",
    priceEnv: "MICET_PRICE_CROWN_FEN",
  },
  {
    name: "Sun",
    kind: "tag",
    category: "Symbols",
    prefix: "☀",
    color: "yellow",
    borderless: true,
    nameTagPosition: "PREFIX",
    description: "亮黄无边框烈日符号 ☀",
    priceEnv: "MICET_PRICE_SUN_FEN",
  },
  {
    name: "Diamond",
    kind: "tag",
    category: "Symbols",
    prefix: "❖",
    color: "aqua",
    borderless: true,
    nameTagPosition: "PREFIX",
    description: "青色无边框菱钻符号 ❖",
    priceEnv: "MICET_PRICE_DIAMOND_FEN",
  },
] as const;

export function formatTagDisplay(item: Pick<CatalogItem, "prefix" | "borderless">): string {
  return item.borderless ? item.prefix : `[${item.prefix}]`;
}

export function formatNameTagPreview(item: CatalogItem): { prefix: string; suffix: string } {
  const fallback = formatTagDisplay(item);
  const prefix = item.nameTagPosition === "PREFIX" || item.nameTagPosition === "BOTH"
    ? (item.nameTagPrefix ?? fallback)
    : "";
  const suffix = item.nameTagPosition === "SUFFIX" || item.nameTagPosition === "BOTH"
    ? (item.nameTagSuffix ?? fallback)
    : "";
  return { prefix, suffix };
}

const kits = [
  { id: "global", name: "综合" },
  { id: "nodebuff", name: "NoDebuff" },
  { id: "boxing", name: "Boxing" },
  { id: "sumo", name: "Sumo" },
  { id: "builduhc", name: "BuildUHC" },
];
const roster = [
  { player: DEMO_PLAYER, ratings: [2184, 2256, 2196, 2060, 2224], record: [164, 37] },
  { player: "Veltrix", ratings: [2067, 2074, 2213, 1984, 1997], record: [131, 52] },
  { player: "NyxBlade", ratings: [1992, 2031, 1840, 2150, 1947], record: [121, 44] },
  { player: "Frosted", ratings: [1876, 1889, 1915, 1740, 1960], record: [112, 61] },
  { player: "AstraCombo", ratings: [1799, 1779, 1844, 1725, 1848], record: [98, 60] },
  { player: "LunarFox", ratings: [1726, 1717, 1772, 1684, 1731], record: [73, 48] },
  { player: "PixelRush", ratings: [1654, 1632, 1710, 1608, 1666], record: [71, 53] },
  { player: "EchoFlint", ratings: [1621, 1638, 1580, 1714, 1552], record: [57, 45] },
  { player: "RiftKnight", ratings: [1532, 1533, 1480, 1580, 1535], record: [44, 37] },
  { player: "QuartzX", ratings: [1498, 1421, 1497, 1524, 1550], record: [42, 40] },
];
const demoUuid = (index: number) => "90484eac-090d-4f4a-b131-7e34d92000" + String(index).padStart(2, "0");

export const demoBoards: Board[] = kits.map((kit, kitIndex) => ({
  ...kit,
  entries: roster.map(({ player, ratings }, i) => ({ uuid: demoUuid(i), player, elo: ratings[kitIndex] }))
    .sort((a, b) => b.elo - a.elo || a.player.localeCompare(b.player)),
}));

export function getDemoProfile(name: string): Profile | null {
  const index = roster.findIndex(row => row.player.toLowerCase() === name.toLowerCase());
  if (index < 0) return null;
  const { player, ratings, record: [wins, losses] } = roster[index];
  return {
    uuid: demoUuid(index), player,
    scores: kits.map((kit, kitIndex) => ({
      ...kit, elo: ratings[kitIndex],
      wins: kitIndex ? Math.floor(wins / 4) + (kitIndex <= wins % 4 ? 1 : 0) : wins,
      losses: kitIndex ? Math.floor(losses / 4) + (kitIndex <= losses % 4 ? 1 : 0) : losses,
    })),
  };
}

export function getDemoMatches(uuid: string, now = Date.now()): Match[] {
  if (uuid !== demoUuid(0)) return [];
  return [
    { id: "demo-1", kit: "NoDebuff", opponents: ["NyxBlade"], result: "win", endedAt: now - 1_800_000, ranked: true, delta: 17 },
    { id: "demo-2", kit: "Boxing", opponents: ["Veltrix"], result: "loss", endedAt: now - 3_960_000, ranked: true, delta: -12 },
    { id: "demo-3", kit: "Sumo", opponents: ["Frosted"], result: "win", endedAt: now - 86_400_000, ranked: false, delta: null },
    { id: "demo-4", kit: "BuildUHC", opponents: ["AstraCombo"], result: "draw", endedAt: now - 172_800_000, ranked: false, delta: null },
  ];
}
