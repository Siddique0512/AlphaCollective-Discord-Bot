import {
  OpenSeaError,
  OpenSeaMintProvider,
  OpenSeaTransportError,
  object,
  type MintAlert,
  type MintEvent,
} from "./mint-provider";
import { evaluateMintQuality, type QualityEvidence, type QualityPolicy, type QualityResult } from "./mint-quality";

export interface QualityRepository {
  policy(): Promise<QualityPolicy>;
  audit(alert: Pick<MintAlert, "chain" | "contract" | "slug">,
    result: QualityResult, evidence: QualityEvidence, observations: string[]): Promise<void>;
}
export interface RiskSource {
  inspect(alert: MintAlert, signal?: AbortSignal): Promise<{
    evidence: QualityEvidence; observations: string[];
  }>;
}

// Public, read-only GoPlus NFT API. Unlike "not on a blocklist", an explicit 0
// is a non-risk finding only for that particular documented field.
export class GoPlusNftRiskSource implements RiskSource {
  constructor(private readonly request: typeof fetch = fetch) {}
  async inspect(alert: MintAlert, signal?: AbortSignal) {
    const evidence: QualityEvidence = {};
    const observations: string[] = [];
    // Do not substitute Ethereum security data for another chain's same address.
    if (alert.chain !== "ethereum") return { evidence,
      observations: ["SECURITY_NETWORK_UNSUPPORTED: GoPlus NFT support not verified for this network."] };
    const source = `https://api.gopluslabs.io/api/v1/nft_security/1?contract_addresses=${alert.contract}`;
    const response = await this.request(source, {
      redirect: "error", headers: { accept: "application/json" },
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
    });
    if (!response.ok) throw new Error("Security provider unavailable.");
    const body = object(await response.json());
    const data = object(body.result);
    if (body.code !== 1 || data.nft_address?.toString().toLowerCase() !== alert.contract) {
      throw new Error("Security provider identity mismatch or incomplete response.");
    }
    const boolean = (value: unknown) => value === 1 || value === "1" ? true :
      value === 0 || value === "0" ? false : undefined;
    const permissions = [
      object(data.privileged_minting).value, data.oversupply_minting,
      object(data.self_destruct).value, object(data.transfer_without_approval).value,
      object(data.privileged_burn).value,
    ].map(boolean);
    const checkedAt = Math.floor(Date.now() / 1000);
    evidence.security = { source, checkedAt, chain: alert.chain, contract: alert.contract,
      value: { malicious: boolean(data.malicious_nft_contract),
        suspiciousPermissions: permissions.includes(true) ? true :
          permissions.every(value => value === false) ? false : undefined,
        // GoPlus NFT response does not establish exhaustive scam/rug/impersonator
        // coverage or a clean warning registry. Leave those unknown, not false.
      } };
    const social = typeof data.twitter_url === "string" ?
      data.twitter_url.replace(/^https:\/\/(?:www\.)?(?:twitter|x)\.com\//i, "").replace(/^@/, "").replace(/\/$/, "") : "";
    const name = (value: unknown) => typeof value === "string" ?
      value.toLowerCase().replace(/[^a-z0-9]/g, "") : "";
    if (boolean(data.nft_verified) === true && name(data.nft_name) &&
        name(data.nft_name) === name(alert.name) && alert.mintUrl?.startsWith("https://opensea.io/") &&
        /^[a-z0-9_]{1,15}$/i.test(social) && alert.twitterUrl?.toLowerCase() === `https://x.com/${social}`.toLowerCase()) {
      evidence.identity = { source, checkedAt, chain: alert.chain, contract: alert.contract,
        value: { verified: true, mintUrl: alert.mintUrl, twitterUrl: alert.twitterUrl } };
    } else observations.push("IDENTITY_INDEPENDENT_MATCH_MISSING: Verified contract/social identity and live OpenSea mint required.");
    observations.push("RUG_SCAM_REGISTRY_UNAVAILABLE: NFT API does not establish complete rug/scam/warning clearance.",
      "WASH_TRADE_SCREEN_UNAVAILABLE: Aggregate statistics do not establish genuine volume.",
      "HOLDER_ANALYTICS_UNAVAILABLE: Complete age/distribution/clustering evidence not connected.",
      "EXECUTABLE_LIQUIDITY_UNAVAILABLE: Offer status alone does not prove funded, fillable orders.");
    return { evidence, observations };
  }
}

// A mandatory wrapper in production, before claim/send. Audit writes must
// succeed or no alert is returned. Failures in an optional provider never
// become a fabricated "all clear".
export class QualityMintProvider {
  constructor(private readonly base: Pick<OpenSeaMintProvider, "events" | "enrich">,
    private readonly risk: RiskSource, private readonly repository: QualityRepository) {}
  events(after: number, before: number, next?: string, signal?: AbortSignal) {
    return this.base.events(after, before, next, signal);
  }
  async enrich(events: MintEvent[], signal?: AbortSignal): Promise<MintAlert | undefined> {
    const event = events[0];
    if (!event) return;
    const policy = await this.repository.policy();
    const observations: string[] = [];
    let alert: MintAlert | undefined;
    try {
      alert = await this.base.enrich(events, signal, reason => observations.push(reason));
    } catch (error) {
      // Provider outages are not failed eligibility checks. Bubble them up so
      // the poller retains its current page and retries instead of advancing.
      if (error instanceof OpenSeaError && error.status === 404) {
        observations.push("MARKET_PROVIDER_UNAVAILABLE: Current market data could not be verified.");
      } else if (error instanceof OpenSeaError || error instanceof OpenSeaTransportError) {
        throw error;
      } else {
        observations.push("MARKET_PROVIDER_UNAVAILABLE: Current market data could not be verified.");
      }
    }
    if (!alert) {
      const result: QualityResult = {
        status: "rejected", score: 0, threshold: 0, label: "Rejected",
        reasons: observations.length ? observations : ["MARKET_ELIGIBILITY_FAILED"],
        components: [], checkedAt: Math.floor(Date.now() / 1000),
      };
      await this.repository.audit(event, result, {}, observations);
      return;
    }
    let evidence: QualityEvidence = {};
    try {
      const inspected = await this.risk.inspect(alert, signal);
      evidence = inspected.evidence;
      observations.push(...inspected.observations);
    } catch {
      observations.push("SECURITY_PROVIDER_UNAVAILABLE: No clearance inferred from provider failure.");
    }
    const result = evaluateMintQuality(alert, evidence, policy);
    await this.repository.audit(alert, result, evidence, observations);
    if (result.status !== "passed") return;
    // Re-read settings after provider calls: a tightened setting must not be
    // bypassed by an in-flight assessment made using the previous thresholds.
    const current = await this.repository.policy();
    if (JSON.stringify(current) !== JSON.stringify(policy)) return;
    return { ...alert, quality: result };
  }
}
