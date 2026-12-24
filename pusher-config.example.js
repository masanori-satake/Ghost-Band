// Ghost-Band Prototype - dedicated Pusher app settings.
//
// App name: meeting-pointer (cluster ap3, client events enabled).
// Copy this file to pusher-config.js (git-ignored) and replace only
// the secret value with the dedicated app's secret on your local
// machine. Never commit pusher-config.js or a generated
// participant-standalone.html that contains the real secret.
// Until then, the host and participant pages show a configuration
// warning and do not start Pusher acceptance or joining.
window.MP_PUSHER_CONFIG = {
  "appId": "2221820",
  "key": "2b17d50193428423f3e8",
  "secret": "REPLACE_WITH_MEETING_POINTER_SECRET",
  "cluster": "ap3"
};
