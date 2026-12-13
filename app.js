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
const emailStatus = document.querySelector('#emailStatus');
const emailDrafts = document.querySelector('#emailDrafts');
const checkEmailButton = document.querySelector('#checkEmailButton');
let previewObjectUrl;
let canPublish = false;
let activeEmailDraftId = null;

function setStatus(message, type) {
  statusMessage.textContent = message;
  statusMessage.className = `status-message${type ? ` is-${type}` : ''}`;
}

function updateButton() {
  publishButton.disabled = !canPublish || (!fileInput.files[0] && !activeEmailDraftId) || !caption.value.trim() || !imageUrl.value.trim();
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  if (!file) return;
  activeEmailDraftId = null;
  fileInput.required = true;
  imageUrl.value = '';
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

function updateCaptionPreview() {
  captionPreview.textContent = caption.value.trim() || 'Your caption will appear here…';
  charCount.textContent = `${caption.value.length.toLocaleString()} / 2,200`;
}

function selectEmailDraft(draft) {
  activeEmailDraftId = draft.id;
  fileInput.value = '';
  fileInput.required = false;
  if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
  previewObjectUrl = null;
  previewImage.src = `/api/email/drafts/${encodeURIComponent(draft.id)}/image`;
  previewImage.hidden = false;
  document.querySelector('.empty-art').hidden = true;
  fileName.textContent = `Email: ${draft.filename}`;
  caption.value = draft.caption || '';
  imageUrl.value = draft.imageUrl || '';
  updateCaptionPreview();
  setStatus('Email draft loaded. Review the image and caption before publishing.', 'success');
  updateButton();
}

function renderEmailDrafts(drafts) {
  emailDrafts.replaceChildren();
  if (!drafts.length) {
    const empty = document.createElement('p');
    empty.className = 'email-empty';
    empty.textContent = 'No matching email drafts yet.';
    emailDrafts.append(empty);
    return;
  }
  for (const draft of drafts) {
    const row = document.createElement('div');
    row.className = 'email-draft';
    const copy = document.createElement('div');
    copy.className = 'email-draft-copy';
    const title = document.createElement('strong');
    title.textContent = draft.subject || draft.filename;
    const detail = document.createElement('span');
    const received = draft.receivedAt ? new Date(draft.receivedAt).toLocaleString() : '';
    detail.textContent = `${draft.filename}${received ? ` · ${received}` : ''}`;
    copy.append(title, detail);
    const useButton = document.createElement('button');
    useButton.type = 'button';
    useButton.className = 'email-draft-action';
    useButton.textContent = 'Use draft';
    useButton.addEventListener('click', () => selectEmailDraft(draft));
    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'email-draft-action is-remove';
    removeButton.textContent = 'Remove';
    removeButton.addEventListener('click', () => removeEmailDraft(draft.id));
    row.append(copy, useButton, removeButton);
    emailDrafts.append(row);
  }
}

async function loadEmailDrafts(checkNow = false) {
  emailStatus.classList.remove('is-error');
  if (checkNow) {
    checkEmailButton.disabled = true;
    checkEmailButton.textContent = 'Checking…';
    emailStatus.textContent = 'Checking the dedicated Gmail inbox…';
  }
  try {
    const response = await fetch(checkNow ? '/api/email/sync' : '/api/email/status', {
      method: checkNow ? 'POST' : 'GET',
      headers: checkNow ? { 'Content-Type': 'application/json' } : undefined,
      body: checkNow ? '{}' : undefined
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not check the Gmail inbox.');
    renderEmailDrafts(data.drafts || []);
    if (!data.configured) {
      emailStatus.textContent = 'Add the dedicated Gmail app password and Cloudinary API credentials to .env; see README.md.';
    } else if (data.lastError) {
      emailStatus.textContent = `Inbox check failed: ${data.lastError}`;
      emailStatus.classList.add('is-error');
    } else {
      const checked = data.lastCheckedAt ? new Date(data.lastCheckedAt).toLocaleTimeString() : 'not checked yet';
      emailStatus.textContent = `Watching ${data.mailbox} for ${data.subjectMarker} emails · last checked ${checked}.`;
    }
  } catch (error) {
    emailStatus.textContent = error.message;
    emailStatus.classList.add('is-error');
  } finally {
    if (checkNow) {
      checkEmailButton.disabled = false;
      checkEmailButton.textContent = 'Check now';
    }
  }
}

async function removeEmailDraft(id) {
  try {
    const response = await fetch(`/api/email/drafts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not remove the draft.');
    if (activeEmailDraftId === id) {
      activeEmailDraftId = null;
      fileInput.value = '';
      fileInput.required = true;
      imageUrl.value = '';
      caption.value = '';
      previewImage.hidden = true;
      document.querySelector('.empty-art').hidden = false;
      fileName.textContent = '';
      updateCaptionPreview();
      setStatus('', '');
      updateButton();
    }
    await loadEmailDrafts();
  } catch (error) {
    emailStatus.textContent = error.message;
    emailStatus.classList.add('is-error');
  }
}

checkEmailButton.addEventListener('click', () => loadEmailDrafts(true));
loadEmailDrafts();
setInterval(() => loadEmailDrafts(), 60000);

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
      body: JSON.stringify({ imageUrl: imageUrl.value.trim(), caption: caption.value.trim(), draftId: activeEmailDraftId })
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error(`Poster server returned a non-JSON response (HTTP ${response.status}). Check that the local server is running.`);
    }
    if (!response.ok) throw new Error(result.error || 'Instagram could not publish the post.');
    setStatus(`Published successfully. Instagram media ID: ${result.mediaId}`, 'success');
    activeEmailDraftId = null;
    form.reset();
    fileInput.required = true;
    previewImage.hidden = true;
    document.querySelector('.empty-art').hidden = false;
    fileName.textContent = '';
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
    updateCaptionPreview();
    await loadEmailDrafts();
  } catch (error) {
    setStatus(error.message, 'error');
  } finally {
    publishButton.innerHTML = 'Approve &amp; publish <span aria-hidden="true">↗</span>';
    updateButton();
  }
});
