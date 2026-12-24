// Ghost-Band public client settings. No secret lives here: the
// Pusher secret is held only by the auth endpoint (auth-worker/),
// which registers meetings, verifies join codes, and signs
// private-channel subscriptions. The app key and cluster are
// public identifiers, safe to commit and to hand to participants.
window.GHOST_BAND_CONFIG = {
  "pusherKey": "2b17d50193428423f3e8",
  "pusherCluster": "ap3",
  "authEndpoint": "https://ghost-band-auth.masanori-satake.workers.dev",
  "participantPageUrl": "https://masanori-satake.github.io/meeting-pointer/"
};
