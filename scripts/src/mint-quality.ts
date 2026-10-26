import type { MintAlert } from "./mint-provider";
import { isOpenSeaCollectionUrl } from "./mint-provider";
import { checkMintAge, type MintStartEvidence } from "./mint-age";

// Scores are informational only. OpenSea eligibility is enforced separately
// from the score and cannot be weakened by changing this value.
export const minimumMintQualityScore = 0;

export interface QualityPolicy {
  minScore: number;
  minAgeHours: number;
  minHolders: number;
  maxTopHolderPct: number;
  maxTop10HolderPct: number;
  maxEvidenceAgeMinutes: number;
}
export const defaultQualityPolicy: Readonly<QualityPolicy> = Object.freeze({
  // Retain the legacy database field value for schema compatibility; it no
  // longer affects whether an otherwise eligible mint is sent.
  minScore: 65, minAgeHours: 24, minHolders: 25,
  maxTopHolderPct: 20, maxTop10HolderPct: 60, maxEvidenceAgeMinutes: 60,
});
export function validateQualityPolicy(value: QualityPolicy): QualityPolicy {
  if (!value || Object.keys(value).some(key => !(key in defaultQualityPolicy)) ||
      Object.keys(defaultQualityPolicy).some(key => typeof value[key as keyof QualityPolicy] !== "number") ||
      !Number.isInteger(value.minScore) || value.minScore < 1 || value.minScore > 100 ||
      !Number.isFinite(value.minAgeHours) || value.minAgeHours < 1 || value.minAgeHours > 8760 ||
      !Number.isInteger(value.minHolders) || value.minHolders < 2 || value.minHolders > 1_000_000 ||
      !Number.isFinite(value.maxTopHolderPct) || value.maxTopHolderPct <= 0 || value.maxTopHolderPct > 100 ||
      !Number.isFinite(value.maxTop10HolderPct) || value.maxTop10HolderPct < value.maxTopHolderPct ||
      value.maxTop10HolderPct > 100 ||
      !Number.isInteger(value.maxEvidenceAgeMinutes) || value.maxEvidenceAgeMinutes < 1 ||
      value.maxEvidenceAgeMinutes > 60) throw new Error("Invalid mint quality thresholds.");
  return { ...value };
}
export type QualityStatus = "passed" | "rejected" | "manual_review";
export interface QualityComponent {
  check: string; points: number; maximum: number; mandatory: boolean;
  status: "pass" | "fail" | "unknown"; reason: string;
}
export interface QualityResult {
  status: QualityStatus; score: number; threshold: number;
  label: "OpenSea criteria met" | "Rejected" | "Manual review required";
  reasons: string[]; components: QualityComponent[]; checkedAt: number;
  mintStart?: MintStartEvidence;
}
export interface SourcedEvidence<T> {
  value: T;
  // Only server-side provider adapters produce evidence; never accept a
  // member-submitted URL, an admin-provided score, or pasted JSON as proof.
  source: string; checkedAt: number;
  chain: string; contract: string;
}
export interface QualityEvidence {
  security?: SourcedEvidence<Partial<{
    malicious: boolean; confirmedRug: boolean; knownScam: boolean;
    impersonator: boolean; suspiciousPermissions: boolean; warnings: string[];
  }>>;
  identity?: SourcedEvidence<{ verified: boolean; mintUrl: string; twitterUrl: string }>;
  trading?: SourcedEvidence<{ genuineSales: boolean; washTradingDetected: boolean }>;
  ownership?: SourcedEvidence<{
    ageHours: number; holders: number; topHolderPct: number; top10HolderPct: number;
    suspiciousClusters: boolean;
  }>;
  liquidity?: SourcedEvidence<{ executableOffers: number; reliable: boolean }>;
  wallets?: SourcedEvidence<{ analyzed: number; positiveTrackRecords: number; knownScamInteractions: number }>;
}
export function qualityStatus(components: QualityComponent[], score: number,
  configuredMinimum = minimumMintQualityScore): QualityStatus {
  // Retain the argument for compatibility with historical callers/settings;
  // the score and configured minimum no longer determine eligibility.
  void configuredMinimum;
  const failed = components.some(item => item.mandatory && item.status === "fail");
  if (failed || !Number.isInteger(score) || score < 0 || score > 100) return "rejected";
  return "passed";
}
export function evaluateMintQuality(alert: MintAlert, evidence: QualityEvidence,
  policy: QualityPolicy = defaultQualityPolicy, now = Date.now() / 1000): QualityResult {
  validateQualityPolicy(policy);
  const components: QualityComponent[] = [];
  const add = (check: string, maximum: number, mandatory: boolean,
    status: QualityComponent["status"], reason: string) =>
    components.push({ check, maximum, mandatory, status,
      points: status === "pass" ? maximum : 0, reason });
  const age = checkMintAge(alert, Math.round(now * 1000), policy.maxEvidenceAgeMinutes);
  add("Mint start age", 0, true, age.status, age.reason);
  const mintPage = isOpenSeaCollectionUrl(alert.mintUrl, alert.slug) &&
    checkMintAge(alert, Math.round(now * 1000), policy.maxEvidenceAgeMinutes).status === "pass";
  add("OpenSea mint availability", 0, true, mintPage ? "pass" : "fail",
    mintPage ? "OPENSEA_MINT_PASS: OpenSea confirms the matching drop is currently minting." :
      "OPENSEA_MINT_UNVERIFIED: A matching live OpenSea mint page is required.");
  const offersPass = Number.isSafeInteger(alert.activeOffers) && alert.activeOffers >= 3;
  add("Active OpenSea offers", 0, true, offersPass ? "pass" : "fail",
    offersPass ? `OFFERS_PASS: ${alert.activeOffers} distinct active OpenSea offers verified.` :
      "OFFERS_INSUFFICIENT: At least three valid active OpenSea offers are required.");
  const listingRatio = Number.isSafeInteger(alert.activeListings) &&
    alert.activeListings >= 0 && Number.isSafeInteger(alert.totalSupply) &&
    alert.totalSupply > 0 && alert.activeListings <= alert.totalSupply
    ? Number((alert.activeListings * 100 / alert.totalSupply).toFixed(2))
    : undefined;
  const listingPass = listingRatio !== undefined &&
    BigInt(alert.activeListings) * 100n >= BigInt(alert.totalSupply) * 3n &&
    alert.listingPercent === listingRatio;
  add("Active listings vs total supply", 0, true, listingPass ? "pass" : "fail",
    listingPass ? `LISTINGS_PASS: ${alert.activeListings}/${alert.totalSupply} (${listingRatio}%) verified.` :
      "LISTINGS_UNVERIFIED_OR_LOW: At least 3% of verified collection supply must be actively listed.");
  const fresh = <T>(item: SourcedEvidence<T> | undefined): item is SourcedEvidence<T> => {
    if (!item || !item.value || typeof item.value !== "object" ||
      item.chain !== alert.chain || typeof item.contract !== "string" || item.contract.toLowerCase() !== alert.contract ||
      !Number.isSafeInteger(item.checkedAt) || item.checkedAt > now + 30 ||
      item.checkedAt < now - policy.maxEvidenceAgeMinutes * 60) return false;
    try {
      const url = new URL(item.source);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch { return false; }
  };
  const security = evidence.security;
  if (!fresh(security)) add("Contract security", 25, true, "unknown",
    "SECURITY_UNVERIFIED: Complete, fresh security/rug/scam/permission evidence unavailable.");
  else {
    const risk = security.value;
    const complete = [risk.malicious, risk.confirmedRug, risk.knownScam,
      risk.impersonator, risk.suspiciousPermissions].every(value => typeof value === "boolean") &&
      Array.isArray(risk.warnings) && risk.warnings.every(value => typeof value === "string");
    const critical = [risk.malicious, risk.confirmedRug, risk.knownScam, risk.impersonator,
      risk.suspiciousPermissions].some(value => value === true) ||
      (Array.isArray(risk.warnings) && risk.warnings.length > 0);
    add("Contract security", 25, true, critical ? "fail" : !complete ? "unknown" : "pass",
      critical ? `SECURITY_CRITICAL: ${JSON.stringify(risk)}` : !complete ?
        "SECURITY_INCOMPLETE: Provider omitted mandatory risk checks." :
        "SECURITY_PASS: Mandatory security checks have explicit non-risk findings.");
  }
  const identity = evidence.identity;
  const identityFresh = fresh(identity);
  const identityContradictory = identityFresh &&
    (identity.value.verified === false ||
      (typeof identity.value.mintUrl === "string" && identity.value.mintUrl !== alert.mintUrl) ||
      (typeof identity.value.twitterUrl === "string" && !!alert.twitterUrl &&
        identity.value.twitterUrl !== alert.twitterUrl));
  const independentlyVerifiedIdentity = identityFresh && identity.value.verified === true &&
    identity.value.mintUrl === alert.mintUrl &&
    (!alert.twitterUrl || identity.value.twitterUrl === alert.twitterUrl);
  add("OpenSea collection identity", 20, true,
    identityContradictory ? "fail" :
      mintPage && independentlyVerifiedIdentity ? "pass" : "unknown",
    identityContradictory ? "IDENTITY_CONTRADICTORY: Verified project identity disagrees with OpenSea." :
      independentlyVerifiedIdentity ? "IDENTITY_PASS: OpenSea drop, collection, chain and contract match." :
        "IDENTITY_UNVERIFIED: Matching OpenSea drop identity unavailable.");
  const trading = evidence.trading;
  const market = !!alert.activity && Number.isFinite(alert.activity.volume) && alert.activity.volume > 0 &&
    Number.isSafeInteger(alert.activity.sales) && alert.activity.sales > 0 && offersPass;
  const tradeComplete = fresh(trading) && typeof trading.value.genuineSales === "boolean" &&
    typeof trading.value.washTradingDetected === "boolean";
  add("Genuine trading activity", 20, true, !market ? "fail" : !tradeComplete ? "unknown" :
    trading.value.genuineSales && !trading.value.washTradingDetected ? "pass" : "fail",
  !market ? "MARKET_INACTIVE: Required recent market activity missing." : !tradeComplete ?
    "WASH_SCREEN_UNAVAILABLE: Aggregate volume alone does not verify genuine sales." :
    trading.value.washTradingDetected ? "WASH_TRADING_DETECTED: Suspicious sales excluded." :
    trading.value.genuineSales ? "TRADING_PASS: Recent sales and anti-wash checks passed." : "GENUINE_SALES_UNVERIFIED");
  const owners = evidence.ownership;
  const ownerComplete = fresh(owners) && [owners.value.ageHours, owners.value.holders,
    owners.value.topHolderPct, owners.value.top10HolderPct].every(Number.isFinite) &&
    Number.isSafeInteger(owners.value.holders) && owners.value.ageHours >= 0 &&
    owners.value.holders >= 1 && owners.value.topHolderPct >= 0 &&
    owners.value.top10HolderPct >= owners.value.topHolderPct && owners.value.top10HolderPct <= 100 &&
    typeof owners.value.suspiciousClusters === "boolean";
  const ownersPass = ownerComplete && owners.value.ageHours >= policy.minAgeHours &&
    owners.value.holders >= policy.minHolders && owners.value.topHolderPct <= policy.maxTopHolderPct &&
    owners.value.top10HolderPct <= policy.maxTop10HolderPct && !owners.value.suspiciousClusters;
  add("Age and holder distribution", 15, true, !ownerComplete ? "unknown" : ownersPass ? "pass" : "fail",
    !ownerComplete ? "OWNERSHIP_UNAVAILABLE: Age, concentration, distribution or clustering evidence incomplete." :
      ownersPass ? "OWNERSHIP_PASS: Age and distribution thresholds met." :
      "OWNERSHIP_RISK: Age, holder count, concentration or wallet clustering failed.");
  add("OpenSea offers and listings", 10, true, offersPass && listingPass ? "pass" : "fail",
    offersPass && listingPass ? "MARKETPLACE_PASS: Active offers and listed-supply threshold verified on OpenSea." :
      "MARKETPLACE_UNVERIFIED: Required OpenSea offers or listings are missing.");
  const wallets = evidence.wallets;
  const walletComplete = fresh(wallets) && [wallets.value.analyzed, wallets.value.positiveTrackRecords,
    wallets.value.knownScamInteractions].every(value => Number.isSafeInteger(value) && value >= 0) &&
    wallets.value.analyzed > 0 && wallets.value.positiveTrackRecords <= wallets.value.analyzed;
  add("Wallet track record", 10, false, !walletComplete ? "unknown" :
    wallets.value.positiveTrackRecords > 0 && wallets.value.knownScamInteractions === 0 ? "pass" : "fail",
  !walletComplete ? "WALLET_HISTORY_INSUFFICIENT: No points awarded; optional history is not assumed safe." :
    `WALLET_HISTORY: ${JSON.stringify(wallets.value)}`);
  const score = components.reduce((sum, item) => sum + item.points, 0);
  const threshold = 0;
  const status = qualityStatus(components, score);
  return { status, score, threshold,
    label: status === "passed" ? "OpenSea criteria met" : status === "rejected" ? "Rejected" : "Manual review required",
    reasons: [...components.filter(item => item.status !== "pass").map(item => item.reason),
      `INFORMATIONAL_SCORE: ${score}/100; score does not determine eligibility.`],
    components, checkedAt: Math.floor(now), mintStart: alert.mintStart };
}

export function requireQualityPass(alert: MintAlert, nowMs = Date.now()) {
  const result = alert.quality;
  const mandatory = ["Mint start age", "OpenSea mint availability", "Active OpenSea offers",
    "Active listings vs total supply"];
  const listingPercent = Number.isSafeInteger(alert.activeListings) &&
    alert.activeListings >= 0 && Number.isSafeInteger(alert.totalSupply) &&
    alert.totalSupply > 0 && alert.activeListings <= alert.totalSupply
    ? Number((alert.activeListings * 100 / alert.totalSupply).toFixed(2))
    : undefined;
  const meetsListingFloor = listingPercent !== undefined &&
    BigInt(alert.activeListings) * 100n >= BigInt(alert.totalSupply) * 3n;
  if (!result || result.status !== "passed" ||
      !Number.isInteger(result.score) || result.score < result.threshold || result.score > 100 ||
       result.threshold !== 0 ||
      checkMintAge(alert, nowMs).status !== "pass" ||
       !isOpenSeaCollectionUrl(alert.mintUrl, alert.slug) ||
       !Number.isSafeInteger(alert.activeOffers) || alert.activeOffers < 3 ||
       !meetsListingFloor || alert.listingPercent !== listingPercent ||
       !mandatory.every(check => result.components.some(item =>
         item.check === check && item.mandatory && item.status === "pass")) ||
      result.score !== result.components.reduce((sum, item) => sum + item.points, 0) ||
       result.components.some(item => item.mandatory && item.status === "fail") ||
      !Number.isSafeInteger(result.checkedAt) || result.checkedAt > Math.floor(nowMs / 1000) + 30 ||
      result.checkedAt < Math.floor(nowMs / 1000) - 300) {
    throw new Error("Mint alert blocked: fresh mandatory quality checks must pass.");
  }
}
