'use strict';

const form = document.querySelector('#postForm');
const fileInput = document.querySelector('#imageFile');
const fileName = document.querySelector('#fileName');
const previewImage = document.querySelector('#previewImage');
const caption = document.querySelector('#caption');
const captionPreview = document.querySelector('#captionPreview');
const charCount = document.querySelector('#charCount');
const imageUrl = document.querySelector('#imageUrl');
const publishButton = document.querySelector('#publishButton');
const statusMessage = document.querySelector('#statusMessage');
const dropzone = document.querySelector('#dropzone');
let previewObjectUrl;
let canPublish = false;

function setStatus(message, type) {
  statusMessage.textContent = message;
  statusMessage.className = `status-message${type ? ` is-${type}` : ''}`;
}

function updateButton() {
  publishButton.disabled = !canPublish || !fileInput.files[0] || !caption.value.trim() || !imageUrl.value.trim();
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    setStatus('Choose an image file to preview.', 'error');
    fileInput.value = '';
    updateButton();
    return;
  }
  if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
  previewObjectUrl = URL.createObjectURL(file);
  previewImage.src = previewObjectUrl;
  previewImage.hidden = false;
  document.querySelector('.empty-art').hidden = true;
  fileName.textContent = file.name;
  setStatus('', '');
  updateButton();
});

caption.addEventListener('input', () => {
  captionPreview.textContent = caption.value.trim() || 'Your caption will appear here…';
  charCount.textContent = `${caption.value.length.toLocaleString()} / 2,200`;
  updateButton();
});

imageUrl.addEventListener('input', updateButton);

for (const eventName of ['dragenter', 'dragover']) {
  dropzone.addEventListener(eventName, event => {
    event.preventDefault();
    dropzone.classList.add('is-dragging');
  });
}
for (const eventName of ['dragleave', 'drop']) {
  dropzone.addEventListener(eventName, event => {
    event.preventDefault();
    dropzone.classList.remove('is-dragging');
  });
}
dropzone.addEventListener('drop', event => {
  const [file] = event.dataTransfer.files;
  if (!file) return;
  const transfer = new DataTransfer();
  transfer.items.add(file);
  fileInput.files = transfer.files;
  fileInput.dispatchEvent(new Event('change'));
});

fetch('/api/status')
  .then(response => response.json())
  .then(({ hasMetaConfig, connected, connectedUsername, accountMatches, expired, targetUsername }) => {
    canPublish = Boolean(hasMetaConfig && connected && accountMatches);
    const connection = document.querySelector('.connection');
    const connectionText = document.querySelector('#connectionText');
    const connectButton = document.querySelector('#connectButton');
    if (targetUsername) {
      document.querySelector('#accountHandle').textContent = `@${targetUsername}`;
      document.querySelector('.preview-caption strong').textContent = `@${targetUsername}`;
    }
    connectButton.hidden = !hasMetaConfig || canPublish;
    connectButton.textContent = `Connect @${targetUsername || 'dailythisthing'} with Instagram ↗`;
    connection.classList.toggle('is-ready', canPublish);
    if (!hasMetaConfig) {
      connectionText.textContent = `Meta setup needed · target @${targetUsername || 'dailythisthing'}`;
      setStatus('Add your Meta App ID and Secret, Unified Login configuration ID, and HTTPS callback URL to .env. See README.md for the steps.', '');
    } else if (canPublish) {
      connectionText.textContent = `Connected: @${connectedUsername}`;
      setStatus('Connected to the selected Instagram handle. Review each post and approve it before publishing.', 'success');
    } else if (expired) {
      connectionText.textContent = `Reconnect @${targetUsername}`;
      setStatus(`The saved Instagram connection expired. Reconnect @${targetUsername} to publish again.`, 'error');
    } else if (connected && !accountMatches) {
      connectionText.textContent = `Wrong handle · target @${targetUsername}`;
      setStatus(`The saved connection is @${connectedUsername}. Reconnect and select @${targetUsername}.`, 'error');
    } else {
      connectionText.textContent = `Connect @${targetUsername || 'dailythisthing'}`;
      setStatus(`Connect the Instagram professional account @${targetUsername || 'dailythisthing'} to enable publishing.`, '');
    }
    updateButton();
    const query = new URLSearchParams(window.location.search);
    const outcomes = {
      connected: 'Instagram connected to @dailythisthing.',
      wrong_account: 'That was a different handle. Nothing was posted; connect @dailythisthing instead.',
      cancelled: 'Instagram connection was cancelled.',
      invalid_state: 'The login session expired. Start the Instagram connection again.',
      connection_failed: 'Instagram could not connect. Check the Meta app settings and try again.',
      setup_needed: 'Add your Meta App ID and Secret, Unified Login configuration ID, and HTTPS callback URL to .env, then restart the local server.'
    };
    if (outcomes[query.get('instagram')]) setStatus(outcomes[query.get('instagram')], query.get('instagram') === 'connected' ? 'success' : 'error');
  })
  .catch(() => {
    document.querySelector('#connectionText').textContent = 'Could not reach the local app';
  });

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (publishButton.disabled) return;
  const confirmed = window.confirm('Approve and publish this cartoon to Instagram now?');
  if (!confirmed) return;

  publishButton.disabled = true;
  publishButton.textContent = 'Publishing…';
  setStatus('Sending your approved post to Instagram…', '');
  try {
    const response = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageUrl: imageUrl.value.trim(), caption: caption.value.trim() })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Instagram could not publish the post.');
    setStatus(`Published successfully. Instagram media ID: ${result.mediaId}`, 'success');
  } catch (error) {
    setStatus(error.message, 'error');
  } finally {
    publishButton.innerHTML = 'Approve &amp; publish <span aria-hidden="true">↗</span>';
    updateButton();
  }
});
