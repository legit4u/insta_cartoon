'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');

const root = __dirname;
const draftDir = path.join(root, 'email-drafts');
const stateFile = path.join(root, '.email-intake-state.json');
const maxAttachmentBytes = 10 * 1024 * 1024;
const allowedTypes = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp']
]);
const typeByExtension = new Map([
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'], ['.webp', 'image/webp']
]);
let syncPromise = null;
let timerStarted = false;
let gmailAuthPausedMessage = null;

function explainImapError(error) {
  if (error?.authenticationFailed) {
    return 'Gmail rejected the inbox login. Check GMAIL_ADDRESS and regenerate the Google App Password, then restart the poster app. Do not use your regular Google password.';
  }
  const details = [];
  if (error?.responseStatus) details.push(`IMAP status ${error.responseStatus}`);
  if (error?.responseText) details.push(String(error.responseText));
  return details.length ? `${error.message || 'Gmail inbox check failed'} (${details.join('; ')})` : error.message || 'Gmail inbox check failed.';
}

function readState() {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return {
      processed: Array.isArray(state.processed) ? state.processed : [],
      drafts: Array.isArray(state.drafts) ? state.drafts : [],
      lastCheckedAt: state.lastCheckedAt || null,
      lastError: state.lastError || null
    };
  } catch {
    return { processed: [], drafts: [], lastCheckedAt: null, lastError: null };
  }
}

function writeState(state) {
  fs.mkdirSync(draftDir, { recursive: true });
  const temporary = `${stateFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, stateFile);
}

function isConfigured() {
  return Boolean(
    process.env.GMAIL_ADDRESS &&
    process.env.GMAIL_APP_PASSWORD &&
    process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET
  );
}

function getStatus() {
  const state = readState();
  return {
    configured: isConfigured(),
    mailbox: process.env.GMAIL_ADDRESS || null,
    subjectMarker: process.env.GMAIL_SUBJECT_MARKER || '[POSTER]',
    lastCheckedAt: state.lastCheckedAt,
    lastError: state.lastError,
    pendingCount: state.drafts.length,
    drafts: state.drafts.map(({ id, subject, filename, caption, receivedAt, imageUrl }) => ({
      id, subject, filename, caption, receivedAt, imageUrl
    }))
  };
}

function uploadToCloudinary(buffer, publicId) {
  const cloudinary = require('cloudinary').v2;
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true
  });
  return new Promise((resolve, reject) => {
    const upload = cloudinary.uploader.upload_stream({
      folder: 'dailythisthing/inbox',
      public_id: publicId,
      resource_type: 'image',
      overwrite: true,
      unique_filename: false
    }, (error, result) => {
      if (error) return reject(error);
      if (!result?.public_id) return reject(new Error('Image hosting did not return an image URL.'));
      const imageUrl = cloudinary.url(result.public_id, {
        secure: true,
        format: 'jpg',
        version: result.version,
        resource_type: 'image',
        type: 'upload'
      });
      resolve({ imageUrl, publicId: result.public_id });
    });
    Readable.from([buffer]).pipe(upload);
  });
}

function detectSupportedImage(attachment) {
  const bytes = attachment.content;
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  const mimeType = String(attachment.contentType || '').toLowerCase().split(';')[0].trim();
  if (allowedTypes.has(mimeType)) return mimeType;
  const ext = path.extname(String(attachment.filename || '')).toLowerCase();
  return typeByExtension.get(ext) || null;
}

async function checkInbox() {
  if (!isConfigured()) return getStatus();
  if (gmailAuthPausedMessage) throw new Error(gmailAuthPausedMessage);
  if (syncPromise) return syncPromise;
  syncPromise = syncInbox();
  try {
    return await syncPromise;
  } finally {
    syncPromise = null;
  }
}

async function syncInbox() {
  const state = readState();
  const marker = (process.env.GMAIL_SUBJECT_MARKER || '[POSTER]').trim().toLowerCase();
  const maxDays = 30;
  const since = new Date(Date.now() - maxDays * 24 * 60 * 60 * 1000);
  let client;
  try {
    const { ImapFlow } = await import('imapflow');
    const { simpleParser } = require('mailparser');
    client = new ImapFlow({
      host: 'imap.gmail.com',
      port: 993,
      secure: true,
      auth: { user: process.env.GMAIL_ADDRESS, pass: process.env.GMAIL_APP_PASSWORD.replace(/\s/g, '') },
      logger: false,
      connectionTimeout: 15000,
      greetingTimeout: 10000,
      socketTimeout: 20000
    });
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const uids = await client.search({ subject: marker, since }, { uid: true });
      if (!Array.isArray(uids) || uids.length === 0) {
        state.lastCheckedAt = new Date().toISOString();
        state.lastError = null;
        writeState(state);
        return getStatus();
      }
      const messages = await client.fetchAll(uids, {
        uid: true,
        source: true,
        envelope: true,
        internalDate: true,
        size: true
      }, { uid: true });
      let itemError = null;
      for (const message of messages) {
        try {
          const messageKey = String(message.id || message.envelope?.messageId || message.uid);
          if (state.processed.includes(messageKey)) continue;
          const parsed = await simpleParser(message.source, { maxHtmlLengthToParse: 200000 });
          const subject = String(parsed.subject || message.envelope?.subject || '').trim();
          if (!subject.toLowerCase().startsWith(marker)) continue;
          const attachments = (parsed.attachments || []).filter(attachment => attachment.filename);
          const supportedImages = attachments
            .map(attachment => ({
              attachment,
              mimeType: detectSupportedImage(attachment),
              inline: attachment.contentDisposition === 'inline' || Boolean(attachment.cid)
            }))
            .filter(item => item.mimeType);
          const regularImages = supportedImages.filter(item => !item.inline);
          const inlineImages = supportedImages.filter(item => item.inline);
          // Prefer normal attachments. If there aren't any, accept one inline image
          // (for example, an image inserted into the Gmail message body).
          const imageAttachments = regularImages.length ? regularImages : inlineImages;
          if (imageAttachments.length !== 1) {
            const location = regularImages.length
              ? `${regularImages.length} supported file attachment(s)`
              : `${inlineImages.length} supported inline image(s)`;
            throw new Error(`Email needs exactly one JPEG, PNG, or WebP image; found ${location}. Attach one image file, and remove extra images such as signature logos.`);
          }
          const { attachment, mimeType } = imageAttachments[0];
          const buffer = Buffer.from(attachment.content);
          if (!buffer.length || buffer.length > maxAttachmentBytes) {
            throw new Error(`Image “${attachment.filename}” must be smaller than 10 MB.`);
          }
          const id = crypto.randomUUID();
          const extension = allowedTypes.get(mimeType);
          const storedName = `${id}${extension}`;
          fs.mkdirSync(draftDir, { recursive: true });
          fs.writeFileSync(path.join(draftDir, storedName), buffer, { flag: 'wx', mode: 0o600 });
          let hostedImage;
          try {
            hostedImage = await uploadToCloudinary(buffer, `email-${messageKey.replace(/[^a-z0-9_-]/gi, '').slice(-40) || id}`);
          } catch (error) {
            fs.rmSync(path.join(draftDir, storedName), { force: true });
            throw error;
          }
          const receivedAt = message.internalDate instanceof Date
            ? message.internalDate.toISOString()
            : new Date().toISOString();
          state.drafts.unshift({
            id,
            messageKey,
            subject,
            filename: path.basename(attachment.filename),
            mimeType,
            storedName,
            caption: String(parsed.text || '').trim().slice(0, 2200),
            imageUrl: hostedImage.imageUrl,
            cloudinaryPublicId: hostedImage.publicId,
            receivedAt
          });
          state.processed.push(messageKey);
        } catch (error) {
          itemError ||= error.message || 'An email could not be imported.';
          console.error(`Gmail email import failed: ${error.message}`);
        }
      }
      state.lastCheckedAt = new Date().toISOString();
      state.lastError = itemError;
      writeState(state);
      return getStatus();
    } finally {
      lock.release();
    }
  } catch (error) {
    const explanation = explainImapError(error);
    state.lastCheckedAt = new Date().toISOString();
    state.lastError = explanation;
    if (error?.authenticationFailed) gmailAuthPausedMessage = explanation;
    writeState(state);
    throw new Error(explanation);
  } finally {
    if (client) await client.logout().catch(() => {});
  }
}

function getDraftImage(id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const draft = readState().drafts.find(item => item.id === id);
  if (!draft?.storedName || path.basename(draft.storedName) !== draft.storedName) return null;
  const filePath = path.join(draftDir, draft.storedName);
  try {
    return { buffer: fs.readFileSync(filePath), mimeType: draft.mimeType };
  } catch {
    return null;
  }
}

async function removeDraft(id) {
  const state = readState();
  const index = state.drafts.findIndex(item => item.id === id);
  if (index < 0) return false;
  const [draft] = state.drafts.splice(index, 1);
  if (draft.cloudinaryPublicId && process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET) {
    try {
      const cloudinary = require('cloudinary').v2;
      cloudinary.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
        api_key: process.env.CLOUDINARY_API_KEY,
        api_secret: process.env.CLOUDINARY_API_SECRET,
        secure: true
      });
      await cloudinary.uploader.destroy(draft.cloudinaryPublicId, { resource_type: 'image', type: 'upload' });
    } catch (error) {
      console.error(`Could not remove hosted email image: ${error.message}`);
    }
  }
  if (draft.storedName && path.basename(draft.storedName) === draft.storedName) {
    fs.rmSync(path.join(draftDir, draft.storedName), { force: true });
  }
  writeState(state);
  return true;
}

function startPolling() {
  if (timerStarted) return;
  timerStarted = true;
  const interval = Number(process.env.GMAIL_POLL_INTERVAL_MS || 60000);
  const timer = setInterval(() => {
    if (!isConfigured() || gmailAuthPausedMessage) return;
    checkInbox().catch(error => console.error(`Gmail intake failed: ${error.message}`));
  }, Math.max(interval, 30000));
  timer.unref?.();
}

module.exports = { checkInbox, getDraftImage, getStatus, isConfigured, removeDraft, startPolling };
