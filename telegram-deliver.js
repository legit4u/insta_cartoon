'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = __dirname;

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
}

async function main() {
  loadEnv(path.join(root, '.env'));
  const requestedFile = process.argv[2];
  if (!requestedFile) throw new Error('Usage: node telegram-deliver.js .telegram-outbox/message.txt');
  const outbox = path.join(root, '.telegram-outbox');
  const filePath = path.resolve(root, requestedFile);
  if (!filePath.startsWith(`${outbox}${path.sep}`)) throw new Error('Message file must be inside .telegram-outbox.');
  const message = fs.readFileSync(filePath, 'utf8').trim();
  if (!message) throw new Error('Message file is empty.');
  const { sendMessage } = require('./telegram');
  const sent = await sendMessage(message);
  fs.rmSync(filePath, { force: true });
  process.stdout.write(`Delivered Telegram candidate message in ${sent.length} part(s).\n`);
}

main().catch(error => {
  process.stderr.write(`${error.message || 'Telegram delivery failed.'}\n`);
  process.exitCode = 1;
});
