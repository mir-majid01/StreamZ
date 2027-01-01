/**
 * Screens that belong to the private VIP surface. AppNavigator uses this to reset
 * private routes back to `Main` when the app moves out of the active state.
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
      ? (route.params as { privateVault?: unknown; query?: { kind?: unknown } })
      : null;
  if (params?.privateVault === true) return true;
  // The 18+ anime catalog is a VIP-private surface even though it is rendered by ViewMore.
  return route.name === 'ViewMore' && params?.query?.kind === 'animeHentai';
};
