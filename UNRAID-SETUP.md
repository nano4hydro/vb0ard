# vb0ard on Unraid · peck.vb0ard.com

Updating from 1.0.0: the `VB_*` board settings are gone. Add the hydrocloud console fields below
(Edit the container after copying the new template), then Apply.

## 1. Copy and build

1. Unzip `vb0ard.zip` and copy the `vb0ard` folder to `/mnt/user/appdata/vb0ard-src` (use the SMB share or the
   Unraid file manager).
2. Open the Unraid terminal (`>_` at the top right) and run:
   ```
   cd /mnt/user/appdata/vb0ard-src
   docker build -t vb0ard:latest .
   cp vb0ard.xml /boot/config/plugins/dockerMan/templates-user/my-vb0ard.xml
   ```

## 2. Create the container

1. **Docker › Add Container**, then pick **vb0ard** from the Template list (under User templates).
2. Fill in:
   - **Web port**: 8085 (or any free port)
   - **hydrocloud console (primary)**: the console's address on your network, e.g. `192.168.1.20:8090`
   - **hydrocloud console (backup)**: optional, a second console
   - **hydrocloud token**: 16+ random characters; put the same token on vb0ard in the console
   - **Message library**: optional, e.g. `/mnt/user/library/vestaboard` (the same folder of .txt files h0me uses)
   - **Cloudflare team** and **Cloudflare AUD tag**: from step 3, you can fill these in after
3. **Apply**. The log shows which console it's using, e.g.
   `[hydrocloud] board settings from the primary console (http://192.168.1.20:8090)`.
   If it says `connection refused` or `refused the token`, check the address and that the token matches.

The board's address, API keys and size are set in the hydrocloud console, not here. Until the console serves
`/api/apps/vb0ard/settings` (see README.md), the app shows "not connected" with the reason.

To try it before Cloudflare is ready, add a variable `VB0ARD_OPEN` = `1` and open `http://<unraid-ip>:8085`
on your own network. Remove it before step 3.

## 3. Cloudflare

**Tunnel** (Zero Trust › Networks › Tunnels › your tunnel › Public Hostname › Add):
- Subdomain `peck`, domain `vb0ard.com`, type HTTP, URL `<unraid-ip>:8085`.

**Access app** (Zero Trust › Access › Applications › Add › Self-hosted):
- Name `vb0ard`, domain `peck.vb0ard.com`, identity provider: your Entra ID (and/or one-time PIN).
- Policy: Allow, with the emails (or group) who can use the board.
- Save, open the app, and copy the **Application Audience (AUD) tag** into the container's
  **Cloudflare AUD tag**. **Cloudflare team** is the name before `.cloudflareaccess.com`
  (Zero Trust › Settings › Custom Pages shows it).

**Optional bypass** so the home-screen icon loads before sign-in: add a second Access app for
`peck.vb0ard.com/icon-512.png`, `/apple-touch-icon.png`, `/icon.svg`, `/manifest.webmanifest` and `/sw.js`
with a single **Bypass** policy for Everyone.

Edit the container, fill in both Cloudflare fields, **Apply**. The log now says
`Cloudflare Access required (team yourteam.cloudflareaccess.com)`.

## 4. Use it

Open **https://peck.vb0ard.com**, sign in, and on iPhone use Share › Add to Home Screen.
The connect screen (enter `peck.vb0ard.com`, press connect) shows on vb0ard.com itself or when a saved address
can't be reached.

## Updating

Copy the new files over `vb0ard-src`, run `docker build -t vb0ard:latest .` again, then **Edit › Apply** on the
container (Restart keeps the old image).
