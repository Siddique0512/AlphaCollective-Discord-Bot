const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

export type WinningBidSplit = {
  burned: number;
  treasury: number;
};

export function parseAuctionEndTime(
  value: string,
  now = Date.now(),
): Date {
  const input = value.trim();
  const durationMatch = /^(\d+)(m|h|d)$/i.exec(input);
  let endTime: number;

  if (durationMatch) {
    const amount = Number(durationMatch[1]);
    const unit = durationMatch[2]?.toLowerCase();
    const multiplier = unit === "m" ? minute : unit === "h" ? hour : day;
    endTime = now + amount * multiplier;
  } else {
    const zonedIso =
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i;
    if (!zonedIso.test(input)) {
      throw new Error(
        "End time must be a duration like 10h or an ISO date-time with a timezone, like 2026-10-24T18:00+05:00.",
      );
    }
    endTime = Date.parse(input);
  }

  if (!Number.isFinite(endTime) || endTime - now < minute) {
    throw new Error("End time must be at least one minute in the future.");
  }

  return new Date(endTime);
}

export function splitWinningBid(
  amount: number,
  burnPercentage = 0,
): WinningBidSplit {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error("Winning bid must be a non-negative whole Alpha$ amount.");
  }
  if (
    !Number.isInteger(burnPercentage) ||
    burnPercentage < 0 ||
    burnPercentage > 100
  ) {
    throw new Error("Burn percentage must be a whole number from 0 to 100.");
  }

  const burned = Math.floor((amount * burnPercentage) / 100);
  return { burned, treasury: amount - burned };
}

