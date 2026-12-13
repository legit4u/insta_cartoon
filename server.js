'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = __dirname;
const authFile = path.join(root, '.instagram-auth.json');
loadEnv(path.join(root, '.env'));
const emailIntake = require('./email-intake');

const port = Number(process.env.PORT || 3000);
const graphVersion = process.env.INSTAGRAM_GRAPH_VERSION || 'v27.0';
const targetUsername = (process.env.INSTAGRAM_USERNAME || 'dailythisthing').replace(/^@/, '').toLowerCase();
const redirectUri = process.env.INSTAGRAM_REDIRECT_URI || '';
const loginConfigId = process.env.META_LOGIN_CONFIG_ID || '';
const loginStateLifetimeMs = 10 * 60 * 1000;
const loginStates = new Map();

const types = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function redirect(res, location, extraHeaders = {}) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...extraHeaders });
  res.end();
}

function sendSetupMessage(res) {
  res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end('<!doctype html><title>Instagram setup needed</title><p>Set the Meta App ID and App Secret, Unified Login configuration ID, HTTPS redirect URI, and poster access key in your local .env file, then restart this app. See README.md for setup steps.</p><p><a href="/">Back to Daily Panel</a></p>');
}

function hasMetaConfig() {
  try {
    return Boolean(process.env.INSTAGRAM_APP_ID && process.env.INSTAGRAM_APP_SECRET && loginConfigId && process.env.POSTER_ACCESS_KEY && new URL(redirectUri).protocol === 'https:');
  } catch {
    return false;
  }
}

function hasLocalAccess(req, res) {
  const configuredKey = process.env.POSTER_ACCESS_KEY || '';
  if (configuredKey.length < 32) {
    sendJson(res, 503, { error: 'Set a random POSTER_ACCESS_KEY of at least 32 characters in .env before starting the app.' });
    return false;
  }
  const match = (req.headers.authorization || '').match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (match) {
    const decoded = Buffer.from(match[1], 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    const username = separator < 0 ? '' : decoded.slice(0, separator);
    const password = separator < 0 ? '' : decoded.slice(separator + 1);
    const actual = Buffer.from(password);
    const expected = Buffer.from(configuredKey);
    if (username === 'poster' && actual.length === expected.length && crypto.timingSafeEqual(actual, expected)) return true;
  }
  res.writeHead(401, {
    'WWW-Authenticate': 'Basic realm="Daily Panel", charset="UTF-8"',
    'Cache-Control': 'no-store',
    'Content-Type': 'text/plain; charset=utf-8'
  });
  res.end('Use username poster and the private POSTER_ACCESS_KEY from .env.');
  return false;
}

function hasSameOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const forwardedProtocol = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  return Boolean(origin && host && ['http', 'https'].includes(forwardedProtocol) && origin === `${forwardedProtocol}://${host}`);
}

function readAuth() {
  try {
    return JSON.parse(fs.readFileSync(authFile, 'utf8'));
  } catch {
    return null;
  }
}

function writeAuth(auth) {
  const temporaryFile = `${authFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify(auth, null, 2), { mode: 0o600 });
  fs.renameSync(temporaryFile, authFile);
}

function readCookie(req, name) {
  const cookies = (req.headers.cookie || '').split(';');
  for (const cookie of cookies) {
    const separator = cookie.indexOf('=');
    if (separator < 0) continue;
    if (cookie.slice(0, separator).trim() === name) return decodeURIComponent(cookie.slice(separator + 1).trim());
  }
  return '';
}

function loginCookie(value, maxAge, secure) {
  const secureAttribute = secure ? '; Secure' : '';
  return `poster_oauth_state=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/auth/instagram/callback; HttpOnly; SameSite=Lax${secureAttribute}`;
}

async function responseJson(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || body.error_message || 'Instagram returned an error.');
  return body;
}

async function verifyInstagramAccount(auth) {
  const url = new URL(`https://graph.facebook.com/${graphVersion}/me/assigned_instagram_accounts`);
  url.searchParams.set('fields', 'id,username');
  url.searchParams.set('access_token', auth.accessToken);
  const response = await fetch(url);
  const result = await responseJson(response);
  const accounts = Array.isArray(result.data) ? result.data : [];
  const profile = auth.userId
    ? accounts.find(account => String(account.id) === String(auth.userId))
    : accounts.find(account => String(account.username || '').toLowerCase() === targetUsername);
  if (!profile?.id || !profile?.username) throw new Error('The connected Instagram account is no longer shared with this app. Reconnect it in Meta.');
  return { userId: String(profile.id), username: String(profile.username).toLowerCase() };
}

async function connectInstagram(code) {
  const tokenUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
  tokenUrl.searchParams.set('client_id', process.env.INSTAGRAM_APP_ID);
  tokenUrl.searchParams.set('client_secret', process.env.INSTAGRAM_APP_SECRET);
  tokenUrl.searchParams.set('code', code);
  tokenUrl.searchParams.set('redirect_uri', redirectUri);
  const tokenResult = await responseJson(await fetch(tokenUrl));
  if (!tokenResult?.access_token) throw new Error('Meta did not return an access token.');
  const auth = {
    accessToken: tokenResult.access_token,
    userId: '',
    expiresAt: tokenResult.expires_in ? Date.now() + Number(tokenResult.expires_in) * 1000 : null
  };
  const account = await verifyInstagramAccount(auth);
  if (account.username !== targetUsername) {
    throw new Error(`You connected @${account.username}; this app is set to @${targetUsername}. The account was not saved.`);
  }
  auth.userId = account.userId;
  auth.username = account.username;
  auth.connectedAt = new Date().toISOString();
  writeAuth(auth);
}

function isPublicImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  } catch {
    return false;
  }
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 20000) throw new Error('Request is too large.');
  }
  return JSON.parse(body || '{}');
}

async function publishPost({ imageUrl, caption, auth }) {
  const account = await verifyInstagramAccount(auth);
  if (account.userId !== auth.userId || account.username !== targetUsername) {
    throw new Error(`Connected account check failed. Nothing was posted to Instagram.`);
  }

  const baseUrl = `https://graph.facebook.com/${graphVersion}`;
  const createParams = new URLSearchParams({ image_url: imageUrl, caption, access_token: auth.accessToken });
  const created = await responseJson(await fetch(`${baseUrl}/${encodeURIComponent(auth.userId)}/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: createParams
  }));
  if (!created.id) throw new Error('Instagram did not return a media container ID.');

  const publishParams = new URLSearchParams({ creation_id: created.id, access_token: auth.accessToken });
  const published = await responseJson(await fetch(`${baseUrl}/${encodeURIComponent(auth.userId)}/media_publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: publishParams
  }));
  if (!published.id) throw new Error('Instagram did not return a published media ID.');
  return published.id;
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, 'http://localhost');
  const pathname = requestUrl.pathname;
  if (!hasLocalAccess(req, res)) return;

  if (req.method === 'GET' && pathname === '/api/status') {
    const auth = readAuth();
    const expired = Boolean(auth?.expiresAt && auth.expiresAt <= Date.now());
    const connected = Boolean(auth?.accessToken && auth?.userId && auth?.username && !expired);
    return sendJson(res, 200, {
      hasMetaConfig: hasMetaConfig(),
      targetUsername,
      connected,
      connectedUsername: connected ? auth.username : null,
      accountMatches: connected && auth.username === targetUsername,
      expired,
      expiresAt: connected ? auth.expiresAt : null
    });
  }

  if (req.method === 'GET' && pathname === '/api/email/status') {
    return sendJson(res, 200, emailIntake.getStatus());
  }

  if (req.method === 'POST' && pathname === '/api/email/sync') {
    if (!hasSameOrigin(req)) return sendJson(res, 403, { error: 'Request origin check failed. Reload the poster app before checking Gmail.' });
    try {
      return sendJson(res, 200, await emailIntake.checkInbox());
    } catch (error) {
      return sendJson(res, 502, { error: error.message || 'Could not check the Gmail inbox.' });
    }
  }

  const emailImageMatch = pathname.match(/^\/api\/email\/drafts\/([0-9a-f-]{36})\/image$/i);
  if (req.method === 'GET' && emailImageMatch) {
    const image = emailIntake.getDraftImage(emailImageMatch[1]);
    if (!image) return sendJson(res, 404, { error: 'Draft image not found.' });
    res.writeHead(200, {
      'Content-Type': image.mimeType,
      'Content-Length': image.buffer.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.end(image.buffer);
  }

  const deleteDraftMatch = pathname.match(/^\/api\/email\/drafts\/([0-9a-f-]{36})$/i);
  if (req.method === 'DELETE' && deleteDraftMatch) {
    if (!hasSameOrigin(req)) return sendJson(res, 403, { error: 'Request origin check failed. Reload the poster app before removing a draft.' });
    const removed = await emailIntake.removeDraft(deleteDraftMatch[1]);
    return sendJson(res, removed ? 200 : 404, removed ? { removed: true } : { error: 'Draft not found.' });
  }

  if (req.method === 'GET' && pathname === '/auth/instagram') {
    if (!hasMetaConfig()) return sendSetupMessage(res);
    const state = crypto.randomBytes(32).toString('hex');
    loginStates.set(state, Date.now() + loginStateLifetimeMs);
    const authorizeUrl = new URL('https://www.facebook.com/dialog/oauth');
    authorizeUrl.searchParams.set('client_id', process.env.INSTAGRAM_APP_ID);
    authorizeUrl.searchParams.set('config_id', loginConfigId);
    authorizeUrl.searchParams.set('redirect_uri', redirectUri);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('display', 'popup');
    authorizeUrl.searchParams.set('prompt', 'login');
    authorizeUrl.searchParams.set('state', state);
    const secure = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
    return redirect(res, authorizeUrl.toString(), { 'Set-Cookie': loginCookie(state, 600, secure) });
  }

  if (req.method === 'GET' && pathname === '/auth/instagram/callback') {
    const state = requestUrl.searchParams.get('state') || '';
    const cookieState = readCookie(req, 'poster_oauth_state');
    const expiresAt = loginStates.get(state);
    loginStates.delete(state);
    const secure = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
    const clearCookie = loginCookie('', 0, secure);
    if (!state || !cookieState || state !== cookieState || !expiresAt || expiresAt < Date.now()) {
      return redirect(res, '/?instagram=invalid_state', { 'Set-Cookie': clearCookie });
    }
    if (requestUrl.searchParams.has('error')) {
      return redirect(res, '/?instagram=cancelled', { 'Set-Cookie': clearCookie });
    }
    if (!hasMetaConfig() || !requestUrl.searchParams.get('code')) {
      return redirect(res, '/?instagram=connection_failed', { 'Set-Cookie': clearCookie });
    }
    try {
      await connectInstagram(requestUrl.searchParams.get('code').replace(/#_$/, ''));
      return redirect(res, '/?instagram=connected', { 'Set-Cookie': clearCookie });
    } catch (error) {
      console.error(`Instagram connection failed: ${error.message}`);
      const result = error.message.includes('connected @') ? 'wrong_account' : 'connection_failed';
      return redirect(res, `/?instagram=${result}`, { 'Set-Cookie': clearCookie });
    }
  }

  if (req.method === 'POST' && pathname === '/api/publish') {
    try {
      if (!hasSameOrigin(req)) return sendJson(res, 403, { error: 'Request origin check failed. Reload the poster app before publishing.' });
      const { imageUrl, caption, draftId } = await readJson(req);
      let auth = readAuth();
      if (!hasMetaConfig() || !auth?.accessToken) {
        return sendJson(res, 503, { error: 'Connect Instagram before publishing.' });
      }
      if (typeof caption !== 'string' || caption.trim().length === 0 || caption.length > 2200) {
        return sendJson(res, 400, { error: 'Enter a caption between 1 and 2,200 characters.' });
      }
      if (typeof imageUrl !== 'string' || !isPublicImageUrl(imageUrl)) {
        return sendJson(res, 400, { error: 'Enter a publicly accessible HTTPS image URL. Instagram must be able to fetch it.' });
      }
      const mediaId = await publishPost({ imageUrl, caption: caption.trim(), auth });
      if (typeof draftId === 'string') await emailIntake.removeDraft(draftId);
      return sendJson(res, 200, { mediaId });
    } catch (error) {
      const status = error instanceof SyntaxError ? 400 : 502;
      return sendJson(res, status, { error: error.message || 'Could not publish this post.' });
    }
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end('Method not allowed');
  }
  const requested = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
  if (requested.startsWith('/email-drafts/')) {
    res.writeHead(404);
    return res.end('Not found');
  }
  const filePath = path.resolve(root, `.${requested}`);
  if (!filePath.startsWith(`${root}${path.sep}`)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (error, content) => {
    if (error) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : content);
  });
});

server.on('error', error => {
  console.error(`Could not start poster app: ${error.message}`);
  process.exitCode = 1;
});

server.listen(port, 'localhost', () => {
  console.log(`Instagram Cartoon Poster is ready at http://localhost:${port}`);
  emailIntake.startPolling();
});
