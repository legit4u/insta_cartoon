# Daily Panel — Instagram Cartoon Poster

A local, approval-first app for preparing a cartoon post and publishing it through Meta's official Instagram API.

## Run locally

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env`.
3. Install the app dependencies with `npm install`.
4. Start the app with `npm start`.
5. Open <http://localhost:3000>.

For a manual post, the selected cartoon is previewed in the browser and you provide its public HTTPS image URL. For an email draft, the app uploads the attachment to Cloudinary and fills the image URL automatically.

## Connect Instagram publishing

The app targets **@dailythisthing**. Publishing requires a professional Instagram account (Creator or Business) and Meta's Instagram API with Unified Login. The configuration needs `instagram_basic` and `instagram_content_publish`.

1. Make sure **@dailythisthing** is a Creator or Business account.
2. In the Meta app, select **Instagram > API setup with Unified Login** and create a configuration.
3. Set `META_LOGIN_CONFIG_ID` in `.env` to the configuration ID. The current configuration ID is `1461194312357837`.
4. Start an HTTPS tunnel to local port 3000 with Cloudflare Tunnel:

   ```powershell
   cloudflared tunnel --url http://localhost:3000
   ```

   Keep the command running. Cloudflare prints a public HTTPS URL for the tunnel.
5. Copy the generated URL's host into `.env` as the `INSTAGRAM_REDIRECT_URI`, with the callback path appended. For example, if Cloudflare gives you `https://example.trycloudflare.com`, set:

   ```ini
   INSTAGRAM_REDIRECT_URI=https://example.trycloudflare.com/auth/instagram/callback
   ```

   In Meta Developers, go to **My Apps > Instagram > API setup with Unified Login** and save that exact callback URI as the redirect URL. Keep the tunnel running during login.
6. Make sure the configuration includes `instagram_basic` and `instagram_content_publish`. The default may request additional permissions and assets; remove anything the poster does not use if Meta allows it.
7. Copy the **Meta App ID** and **Meta App Secret** from App settings > Basic into `.env` (copy `.env.example` first). Do not use Instagram-specific credentials.
8. Set `POSTER_ACCESS_KEY` in `.env` to a random value of at least 32 characters. The app requires HTTP Basic Auth before serving pages or API routes; at the browser's login prompt, enter `poster` as the username and the `POSTER_ACCESS_KEY` value as the password. This protects the app while an HTTPS tunnel is open.
9. Restart the local server, open the app using the same HTTPS tunnel URL, and sign in with those Basic Auth credentials. Then click **Connect @dailythisthing with Instagram**. When prompted to choose a login method, choose **Facebook login**. Review the requested permissions and authorize that handle.

Example `.env` values:

```ini
INSTAGRAM_APP_ID=your_meta_app_id
INSTAGRAM_APP_SECRET=your_meta_app_secret
POSTER_ACCESS_KEY=a_random_secret_of_at_least_32_characters
META_LOGIN_CONFIG_ID=1461194312357837
INSTAGRAM_USERNAME=dailythisthing
INSTAGRAM_REDIRECT_URI=https://your-current-tunnel-host/auth/instagram/callback
INSTAGRAM_GRAPH_VERSION=v27.0
PORT=3000
```

The OAuth callback exchanges the code server-side, finds the Instagram accounts shared with the app, and saves the token in the ignored `.instagram-auth.json` file. The app refuses to save a connection unless the username is exactly `dailythisthing`. Before every post it checks that the same account is still shared. Token expiry follows the setting chosen in Meta; reconnect if it expires or is revoked. Treat `.env` and `.instagram-auth.json` as secrets; never share their contents or commit them. Stop the tunnel when you finish connecting the account; open the app locally for everyday use.

## Prepare drafts from Gmail

The app can watch a **dedicated Gmail inbox** while the local server is running. It checks once a minute and also has a **Check now** button. It only imports emails whose subject starts with `[POSTER]`, and it imports exactly one JPEG, PNG, or WebP attachment up to 10 MB. The plain-text email body becomes the draft caption. It does not send, delete, or mark Gmail messages as read. Processed message IDs and pending drafts are stored locally so the same email is not imported twice.

1. Use a dedicated Gmail account for poster messages. Enable 2-Step Verification and create a Google **App Password** for this app. Do not use your regular Google password. Google requires 2-Step Verification for App Passwords, and may not offer them for some managed or protected accounts. See [Google's App Password help](https://support.google.com/mail/answer/185833).
2. In Cloudinary, copy the cloud name, API key, and API secret from the account's API settings. Email images are uploaded as public image assets so Meta can fetch them. Keep the Cloudinary API secret private.
3. Enter the values in local `.env`:

   ```ini
   GMAIL_ADDRESS=your.dedicated.inbox@gmail.com
   GMAIL_APP_PASSWORD=your_16_digit_app_password
   GMAIL_SUBJECT_MARKER=[POSTER]
   GMAIL_POLL_INTERVAL_MS=60000
   CLOUDINARY_CLOUD_NAME=your_cloud_name
   CLOUDINARY_API_KEY=your_cloudinary_api_key
   CLOUDINARY_API_SECRET=your_cloudinary_api_secret
   ```

4. Run `npm install`, restart `node server.js`, and keep it running. Send an email to the dedicated inbox with a subject starting `[POSTER]`, one image attachment, and the caption in the email body. The app checks it automatically or when you press **Check now**.
5. Select **Use draft** to review the attachment and caption. Only pressing **Approve & publish** and confirming publishes it. Removing a draft deletes its local copy and asks Cloudinary to delete its hosted image.

`GMAIL_APP_PASSWORD` and `CLOUDINARY_API_SECRET` are secrets. They belong only in the ignored local `.env`; never commit or share that file. Google App Passwords grant IMAP access to that Gmail inbox, which is why this workflow is designed for a dedicated inbox.

## Approval and publish flow

The app keeps the publish button disabled until @dailythisthing is connected and the image, public URL, and caption are filled in. Clicking the button opens a final confirmation. Only after that confirmation does the server create an Instagram media container and publish it. The server keeps the access token out of browser code.

For manual posts, the app still needs you to host the cartoon at a public HTTPS URL yourself. For email drafts, it automatically uploads the image to Cloudinary, for example:

```text
https://res.cloudinary.com/frrgvcxn/image/upload/v1797157376/13Dec26.png
```

Meta fetches the image from the URL when publishing. Cloudinary images from email drafts are removed when you remove the draft or after it publishes.

## Current boundaries

- Supports a single image post and caption.
- Manual local images are used only for preview; Meta publishes the image at the public HTTPS URL field. Email attachments are uploaded to Cloudinary automatically.
- No AI cartoon generation or automatic daily scheduling is included yet.
- Use an Instagram professional account and Meta app access that permits content publishing.
