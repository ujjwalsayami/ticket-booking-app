export const TIER_ORDER = ['VIP', 'FRONT_ROW', 'GA'] as const;
export type Tier = (typeof TIER_ORDER)[number];

export const TIER_NAMES: Record<Tier, string> = {
  VIP: 'VIP',
  FRONT_ROW: 'Front Row',
  GA: 'General Admission',
};
