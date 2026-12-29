'use strict';

const fs = require('node:fs');
const path = require('node:path');

const settingsFile = path.join(__dirname, '.telegram-settings.json');
const botUsername = 'Dailythisthing_tg_bot';
let pollerStarted = false;

function readSettings() {
  try {
    const value = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    return {
      chatId: value.chatId ? String(value.chatId) : '',
      updateOffset: Number.isSafeInteger(value.updateOffset) ? value.updateOffset : null
    };
  } catch {
    return { chatId: '', updateOffset: null };
  }
}

function writeSettings(settings) {
  const temporary = `${settingsFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, settingsFile);
}

function hasToken() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
}

function getStatus() {
  const settings = readSettings();
  return {
    botUsername,
    tokenConfigured: hasToken(),
    chatConfigured: Boolean(settings.chatId),
    configured: hasToken() && Boolean(settings.chatId)
  };
}

async function telegramRequest(method, payload = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) throw new Error('Add TELEGRAM_BOT_TOKEN to .env, then restart the poster app.');
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) {
    throw new Error(result.description || `Telegram request failed (HTTP ${response.status}).`);
  }
  return result.result;
}

async function findStartedChats() {
  if (pollerStarted) {
    const settings = readSettings();
    return settings.chatId ? [{ id: settings.chatId, name: 'Connected private chat', username: null }] : [];
  }
  const updates = await telegramRequest('getUpdates', { limit: 100, timeout: 0 });
  const chats = new Map();
  for (const update of updates || []) {
    const message = update.message;
    const chat = message?.chat;
    if (chat?.type !== 'private' || !/^\/start(?:@\w+)?(?:\s|$)/i.test(message.text || '')) continue;
    const id = String(chat.id);
    chats.set(id, {
      id,
      name: [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || 'Telegram chat',
      username: chat.username || null
    });
  }
  return [...chats.values()];
}

async function chooseChat(chatId) {
  const id = String(chatId || '');
  if (!/^\-?\d+$/.test(id)) throw new Error('Choose a Telegram private chat first.');
  const chats = await findStartedChats();
  const chat = chats.find(item => item.id === id);
  if (!chat) throw new Error('That chat has not started this bot. Open the bot in Telegram, send /start, then find the chat again.');
  writeSettings({ ...readSettings(), chatId: id });
  return { name: chat.name, username: chat.username };
}

function splitMessage(text) {
  const limit = 3800;
  const chunks = [];
  let rest = String(text || '').trim();
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.6) cut = limit;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function sendMessage(text) {
  const { chatId } = readSettings();
  if (!chatId) throw new Error('Connect your Telegram chat first.');
  const chunks = splitMessage(text);
  if (!chunks.length) throw new Error('There is no message to send.');
  const sent = [];
  for (const chunk of chunks) sent.push(await telegramRequest('sendMessage', { chat_id: chatId, text: chunk }));
  return sent;
}

async function sendTestMessage() {
  const sent = await sendMessage('Telegram is connected to Daily Panel. Daily cartoon candidates can be delivered here once the generator is connected.');
  return { messageId: sent.at(-1)?.message_id };
}

function imageType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}

async function downloadImage(fileId) {
  const file = await telegramRequest('getFile', { file_id: fileId });
  if (!file?.file_path) throw new Error('Telegram did not provide the image file. Please send it again.');
  const token = process.env.TELEGRAM_BOT_TOKEN.trim();
  const response = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`);
  if (!response.ok) throw new Error('Could not download the image from Telegram. Please send it again.');
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > 10 * 1024 * 1024) throw new Error('The image must be 10 MB or smaller.');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > 10 * 1024 * 1024) throw new Error('The image must be 10 MB or smaller.');
  const mimeType = imageType(buffer);
  if (!mimeType) throw new Error('Send a JPEG, PNG, or WebP image.');
  return { buffer, mimeType };
}

async function readSubmission(message) {
  if (!message || String(message.chat?.id || '') !== readSettings().chatId) return null;
  const caption = String(message.caption || '').trim();
  let fileId = '';
  let filename = '';
  if (Array.isArray(message.photo) && message.photo.length) {
    fileId = message.photo.at(-1).file_id;
    filename = `telegram-${message.message_id}.jpg`;
  } else if (message.document?.file_id) {
    fileId = message.document.file_id;
    filename = message.document.file_name || `telegram-${message.message_id}`;
  } else {
    return null;
  }
  if (!caption) {
    await sendMessage('I received the image, but there is no caption. Please resend the image with the Instagram caption attached. That submission publishes directly.');
    return null;
  }
  if (caption.length > 2200) {
    await sendMessage('The caption is over Instagram’s 2,200 character limit. Please resend the image with a shorter caption.');
    return null;
  }
  const image = await downloadImage(fileId);
  return { ...image, caption, filename };
}

async function startPolling(onSubmission) {
  if (pollerStarted || !hasToken() || !readSettings().chatId) return;
  pollerStarted = true;
  let settings = readSettings();
  let offset = settings.updateOffset;
  try {
    if (offset === null) {
      // Ignore messages sent before the direct-publish feature was enabled.
      let updates;
      do {
        updates = await telegramRequest('getUpdates', { limit: 100, timeout: 0, ...(offset === null ? {} : { offset }) });
        if (updates.length) offset = Math.max(...updates.map(update => update.update_id)) + 1;
      } while (updates.length === 100);
      if (offset !== null) writeSettings({ ...readSettings(), updateOffset: offset });
    }
  } catch (error) {
    console.error(`Telegram intake could not initialize: ${error.message}`);
    pollerStarted = false;
    return;
  }

  (async () => {
    while (pollerStarted) {
      try {
        const updates = await telegramRequest('getUpdates', { limit: 100, timeout: 25, ...(offset === null ? {} : { offset }) });
        for (const update of updates) {
          offset = update.update_id + 1;
          writeSettings({ ...readSettings(), updateOffset: offset });
          try {
            const submission = await readSubmission(update.message);
            if (submission) await onSubmission(submission, update.update_id);
          } catch (error) {
            console.error(`Telegram image intake failed: ${error.message}`);
            await sendMessage(`I couldn't publish that image: ${error.message}`).catch(sendError => console.error(`Telegram reply failed: ${sendError.message}`));
          }
        }
      } catch (error) {
        console.error(`Telegram intake poll failed: ${error.message}`);
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
    }
  })();
}

module.exports = { findStartedChats, getStatus, chooseChat, sendMessage, sendTestMessage, startPolling };
