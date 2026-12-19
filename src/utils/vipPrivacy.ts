/**
 * Screens that belong to the private VIP surface. Android's FLAG_SECURE stays set while the
 * current route matches this, so the recent-apps card, screenshots and screen recordings never
 * expose adult catalog artwork or playback.
 */
export interface PrivateVipRouteLike {
  name?: string | null;
  params?: unknown;
}

export const isPrivateVipRoute = (route: PrivateVipRouteLike | null | undefined): boolean => {
  if (!route) return false;
  if (route.name === 'AdultVault' || route.name === 'VipDetail') return true;
  const params =
    route.params && typeof route.params === 'object'
      ? (route.params as { privateVault?: unknown })
      : null;
  return params?.privateVault === true;
};
