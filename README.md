# pnglive

PNGTuber studio in one HTML file (`index.html`), plus an optional relay (`relay/`) that adds Discord on desktop **and** mobile, short links and a phone mute button.

## What works with what

| You want | You need |
|---|---|
| Mic-driven PNGTuber, preview, portable stream link | Just host `index.html` anywhere static (Vercel, GitHub Pages…). No relay. |
| Short links, phone mute button, "send my mic to my overlay" | The relay (no Discord bot needed) |
| Discord speaking/mute on desktop **and** mobile | The relay with a Discord bot |

Why a relay for Discord: a web page can't see who is speaking in a Discord call, and Discord's desktop-only local API isn't there on phones. The relay's bot joins your voice channel and reports speaking and mute state, so nothing has to run on your device.

## 1. Host the page

Put `index.html` on any HTTPS host. Opening it from a file works for testing, but links it makes won't work in other apps.

## 2. (Optional) run the relay

Needs Node 22.12+ and HTTPS in production, because an `https` page can only open `wss` sockets.

```
cd relay
npm install
cp .env.example .env     # fill in below
npm start
```

If `index.html` sits next to `relay/`, the relay also serves it at `/`, and the page finds the relay automatically. Otherwise paste the relay URL in settings, or open the page with `?r=https://your-relay`.

### Discord bot setup

1. discord.com/developers → New Application. Copy the **Application ID** into `DISCORD_CLIENT_ID`.
2. Bot tab → Reset Token → `DISCORD_TOKEN`. No privileged intents needed.
3. OAuth2 → Redirects → add the exact URL of your pnglive page (for example `https://pnglive.example.com/`). Users sign in with the `identify` scope only.
4. Restart the relay. In the app: **authorize on discord**, then **add bot to server** (settings → discord), then join a voice channel. The bot follows you in and leaves when you do.

Limits: one voice channel per server at a time (a Discord bot restriction). The bot has to be in the server you talk in.

## Using the link

- **OBS / Streamlabs Desktop / TikTok LIVE Studio:** Browser source, paste the link.
- **Streamlabs Mobile:** Scenes → Layers → Add a custom item → Add a URL.
- Backgrounds: transparent by default. If an app shows a solid background, pick a chroma colour in the link dialog and key it out. You can also append `&bg=green`, `&bg=ff00aa` or `&scale=80` to any link.
- Voice source in an overlay: Discord/relay if you chose that or turned on "send my mic to my overlay", otherwise the overlay uses its own mic. OBS browser sources and phone apps often can't use a mic, which is why those two options exist.
- Phone mute button: `?mode=remote&room=…` (shown in the link dialog when a relay is set).

## Mobile and "can't find the microphone"

The editor now says exactly why the mic failed. The usual causes on phones:

- **The page is on `http://`.** Browsers hide the microphone API entirely on non-https pages (except localhost). Host the page on https.
- **In-app browser** (Discord, Instagram, TikTok…). They don't pass the mic to web pages. Open the link in Chrome or Safari.
- **Mic is busy.** Phones let one app hold the mic. If you're in a Discord call or streaming from another app, the browser can't get it. Use the Discord source (the bot hears the call) or push-to-talk.
- **Permission blocked.** Set Microphone to Allow in the site settings.

No mic at all? Switch to **push-to-talk** in settings: hold the preview (or space) to talk, and it can publish to your overlay like a mic.

## More features

- **Expressions** (up to 9): tap or press 1-9, synced to your overlay. Name one "sleep" and it appears after you've been quiet (set the delay in settings).
- **Phone remote** with mute and expression buttons (link in the stream-link dialog).
- **Stage mode** (full screen avatar on a chroma colour) for screen capture.
- Glow while talking, name tag, mic boost, loudness-driven mouth flap speed, keep-screen-awake, vibration feedback.

## Notes

- Alternate image: blinks on idle/muted, flaps while speaking.
- Mic mode keeps detecting when the tab is in the background on desktop; phone browsers suspend background tabs, so use Discord there.
- Images are stored in this browser's IndexedDB. Settings → export project to move them.
- Room IDs are the only secret protecting your overlay's feed and mute control. Links and rooms aren't listed anywhere, but treat the remote link like a password.
