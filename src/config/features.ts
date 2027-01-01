// Spec §2 and §16: these surfaces are hidden in Phase 1A by flag, not deleted.
// Flip a flag back to true to restore the corresponding code path.
export const FEATURES = {
  // Live TV is fully ported from upstream (LiveTvScreen, LivePlayerScreen,
  // DaddyLiveService, LivePlayerChannelDrawer) and its only data source is the
  // remote M3U playlist (LIVE_TV_M3U_CONFIG), which is always enabled. Flip on.
  // Note: without EXPO_PUBLIC_FLIXQUEST_API_URL the guide/EPG and DLHD paths in
  // DaddyLiveService have no host, so the tab shows real channels + playback but
  // no programme schedule. That limitation is reported, not papered over.
  liveTv: true,
  watchParty: false,
  tvLayout: false,
  // The signed release build checks Firestore `releasePolicy/latest` at boot and in Settings.
  // A missing/unreachable policy is non-blocking, so enabling the path is safe before the first
  // release document is published; the verified installer still refuses files without a policy.
  updateChecker: true,
  // DEF-05: third-party scraper-backed Adult Vault is disabled pending a
  // documented rights, age-assurance, content-safety, and takedown review.
  // Keep @StreamZorg announcements separate and unaffected.
  adultVault: false,
} as const;
