export interface MintActivityPolicy {
  window: "one_hour" | "one_day";
  minSales: number;
  minOffers: number;
  minVolume: Record<string, number>;
  blockedCollections: Set<string>;
}

export function mintActivityPolicy(env: NodeJS.ProcessEnv = process.env): MintActivityPolicy {
  const window = env.ALPHA_MINT_ACTIVITY_WINDOW ?? "one_day";
  const minSales = Number(env.ALPHA_MINT_MIN_SALES ?? 5);
  // A valid OpenSea offer minimum is fixed at three. The legacy
  // ALPHA_MINT_MIN_ACTIVE_OFFERS variable no longer raises this eligibility floor.
  const minOffers = 3;
  let minVolume: unknown;
  try {
    minVolume = JSON.parse(env.ALPHA_MINT_MIN_VOLUME_JSON ??
      '{"ETH":0.1,"WETH":0.1,"USDC":100,"USDT":100,"USDG":100}');
  } catch { throw new Error("Invalid mint volume threshold configuration."); }
  if (!["one_hour", "one_day"].includes(window) ||
      !Number.isSafeInteger(minSales) || minSales < 1 ||
      !minVolume || typeof minVolume !== "object" || Array.isArray(minVolume) ||
      !Object.keys(minVolume).length ||
      Object.entries(minVolume).some(([symbol, value]) =>
        !/^[A-Z0-9]{1,20}$/.test(symbol) || typeof value !== "number" ||
        !Number.isFinite(value) || value <= 0)) {
    throw new Error("Invalid mint activity thresholds; alerts disabled until corrected.");
  }
  return { window: window as MintActivityPolicy["window"], minSales, minOffers,
    minVolume: minVolume as Record<string, number>,
    blockedCollections: new Set((env.ALPHA_MINT_BLOCKED_COLLECTIONS ?? "")
      .split(",").map(value => value.trim().toLowerCase()).filter(Boolean)) };
}

export interface WalletHistory {
  // Only a separately verified history source may populate these fields.
  sourceUrl: string;
  trackingName?: string;
  successfulMints?: number;
  profitableTrades?: number;
  winRate?: number;
  scamRugExposures?: number;
}

export function walletExplorer(chain: string, address: string): string | undefined {
  if (!/^0x[a-f0-9]{40}$/i.test(address)) return;
  const host = { ethereum: "etherscan.io", ink: "explorer.inkonchain.com",
    robinhood: "robinhoodchain.blockscout.com" }[chain];
  return host ? `https://${host}/address/${address}` : undefined;
}
