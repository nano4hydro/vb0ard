# vb0ard 1.2.0

**every message, one satisfying flip.**

vb0ard is a split-flap web app for your Vestaboard. Write a message, pull one from the message generator, or
schedule it, and watch every tile flip into place. Sign-in is through Cloudflare Access, and the board settings come
from the hydrocloud console (with a backup console). Add it to your iPhone home screen and it works like an app.

Powered by /hydrocloud.

---
A split-flap web app for your Vestaboard: new message, message generator, schedules, saved messages,
the 20-second break, and clear & resend. Everyone signs in through Cloudflare Access. Powered by hydrocloud.

One Docker container, one port (8080). No dependencies beyond Node 20.

## What's where

| | |
|---|---|
| `server.js` | the server: Cloudflare Access check, board proxy, console API |
| `lib/hydrocloud.js` | gets the board's API settings from the primary or backup console |
| `lib/vestaboard-extras.js` | 20s break, message library, schedules, clear & resend |
| `public/` | the web app (connect screen, board, icons, service worker) |
| `/data/config.json` | saved messages |
| `/data/console-cache.json` | the last settings a console sent (so a restart works while both consoles are down) |
| `/library/*.txt` | message generator categories, one message per line |

## Settings (environment)

| Variable | |
|---|---|
| `HYDROCLOUD_CONSOLE` | **required**: primary console, e.g. `192.168.1.20:8090` or `https://console.lan` |
| `HYDROCLOUD_CONSOLE_BACKUP` | optional: backup console, asked when the primary doesn't answer |
| `HYDROCLOUD_TOKEN` | 16+ characters, shared with the console (both directions) |
| `HYDROCLOUD_APP` | which app's settings to ask for (default `vb0ard`) |
| `HYDROCLOUD_POLL` | seconds between checks (default 60, minimum 15) |
| `HYDROCLOUD_INSECURE=1` | accept a self-signed https certificate on the console |
| `CF_TEAM_DOMAIN`, `CF_AUD` | required: your Zero Trust team and the Access app's AUD tag |
| `TZ` | time zone for schedules |
| `VB0ARD_OPEN=1` | no sign-in, for testing on your own network only |
| `VB0ARD_LAUNCHER=1` | serve only the connect screen (for vb0ard.com itself) |

## How vb0ard gets the board's API settings

At start and every minute, vb0ard asks the **primary** console. If it doesn't answer within 5 seconds, or
answers with an error, vb0ard asks the **backup**. If neither answers, it keeps using the last settings it got
(also after a restart, from `/data/console-cache.json`). With no settings at all, the app shows
"not connected" with the reason, and checks again every 10 seconds.

The console has to answer:

```
GET <console>/api/apps/vb0ard/settings
Authorization: Bearer <HYDROCLOUD_TOKEN>

200 {"board": {"mode": "local", "host": "192.168.1.50", "key": "<local api key>", "size": "note"}}
    {"board": {"mode": "cloud", "cloudKey": "<cloud api key>", "size": "flagship"}}
```

`size` is `note` (3×15) or `flagship` (6×22). A 401/403 means the token is wrong, 404 means the console has no
settings for that app name.

## Calls the console can make to vb0ard

With `Authorization: Bearer <HYDROCLOUD_TOKEN>`:

```
GET  /api/console           status: which console is in use, errors, board, library, schedules
POST /api/console/refresh   fetch the settings now (call after changing them in the console)
POST /api/console/test      read the board with the current settings
```

Users can't change the board connection; they only manage saved messages and schedules.

## Who can do what

Anyone Cloudflare Access lets in can use the board. Control who that is in the Access policy
(emails or a group). Service tokens are refused: vb0ard needs a person's email.
