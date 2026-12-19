// The comparison table uses short cells, the plan card uses full descriptions.
export const freeFeatures = [
  { label: "Lists", free: "5", paid: "Unlimited", description: "Up to 5 lists" },
  { label: "Collaborators per list", free: "3", paid: "Unlimited", description: "Up to 3 collaborators per list" },
  { label: "Pages", free: "1 on *.boop.ad", paid: "5 + custom domains", description: "1 page on *.boop.ad" },
  { label: "Real-time sync" },
  { label: "Offline support" },
  { label: "Basic DID identity" },
  { label: "API access for your agents" },
];

export const proMonthly = "$5";
const annualPrice = 48;
export const proYearly = `$${annualPrice}`;
export const proEquivalent = `$${annualPrice / 12}/month`;
export const proYearlyDetail = `a year (${proEquivalent}), or ${proMonthly} monthly`;
export const proRates = `${proYearly} ${proYearlyDetail}`;
