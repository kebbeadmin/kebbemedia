/* Public configuration for the Kebbe Analytics dashboard.
   These two values are PUBLIC by design (Supabase "publishable" key): they only identify the
   project. All analytics data is protected by Supabase Auth + Row Level Security, and the
   database refuses every analytics read unless the signed-in user is on the admin allow-list.
   NEVER put the service_role / secret key here. */
window.KEBBE_ANALYTICS_CONFIG = {
  supabaseUrl: 'https://spxkfizcjmhelyaaxsqx.supabase.co',
  supabaseKey: 'sb_publishable_4l1KGzJwUKJ6hEdNHh4hCw_ohLHc4vX',
  siteUrl: 'https://kebbeadmin.github.io/kebbemedia/',
  idleMinutes: 30,          // sign out after this many minutes without activity
  liveRefreshSeconds: 15,   // Live view polling interval (no Realtime subscriptions)
  dataRefreshMinutes: 5     // background refresh of the other views while visible
};
