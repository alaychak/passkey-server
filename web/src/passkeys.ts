import './styles.css';
import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import { ApiError, api, currentUser, type PasskeySummary } from './api.ts';
import { getElement } from './dom.ts';
import { describeError, showStatus } from './feedback.ts';

const greeting = getElement('#greeting', HTMLElement);
const list = getElement('#passkey-list', HTMLUListElement);
const template = getElement('#passkey-template', HTMLTemplateElement);
const addButton = getElement('#add-passkey', HTMLButtonElement);
const signOutButton = getElement('#sign-out', HTMLButtonElement);
const status = getElement('#status', HTMLElement);

let signedInUsername = '';

const TRANSPORT_LABELS: Record<string, string> = {
  internal: 'this device',
  hybrid: 'phone or tablet',
  usb: 'USB',
  nfc: 'NFC',
  ble: 'Bluetooth',
  'smart-card': 'smart card',
};

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function describeStorage(passkey: PasskeySummary): string {
  if (passkey.backedUp) {
    return 'Synced across your devices';
  }
  if (passkey.deviceType === 'multiDevice') {
    return 'Can sync, not backed up yet';
  }
  return 'Stored on one device only';
}

function describeTransports(transports: string[]): string {
  if (transports.length === 0) {
    return 'Not reported';
  }
  return transports.map((transport) => TRANSPORT_LABELS[transport] ?? transport).join(', ');
}

function field<T extends HTMLElement>(item: HTMLElement, name: string, type: new () => T): T {
  return getElement(`[data-field="${name}"]`, type, item);
}

function renderPasskey(passkey: PasskeySummary, isOnlyPasskey: boolean): HTMLLIElement {
  const item = template.content.firstElementChild?.cloneNode(true);
  if (!(item instanceof HTMLLIElement)) {
    throw new Error('Passkey template must contain an <li>');
  }

  field(item, 'name', HTMLElement).textContent = passkey.name;
  field(item, 'created', HTMLElement).textContent = dateFormat.format(new Date(passkey.createdAt));
  field(item, 'last-used', HTMLElement).textContent = passkey.lastUsedAt
    ? dateFormat.format(new Date(passkey.lastUsedAt))
    : 'Never';
  field(item, 'storage', HTMLElement).textContent = describeStorage(passkey);
  field(item, 'transports', HTMLElement).textContent = describeTransports(passkey.transports);

  const renameButton = field(item, 'rename', HTMLButtonElement);
  const deleteButton = field(item, 'delete', HTMLButtonElement);
  const renameForm = field(item, 'rename-form', HTMLFormElement);
  const nameInput = field(item, 'name-input', HTMLInputElement);
  const cancelButton = field(item, 'cancel', HTMLButtonElement);

  renameButton.setAttribute('aria-label', `Rename ${passkey.name}`);
  deleteButton.setAttribute('aria-label', `Remove ${passkey.name}`);

  if (isOnlyPasskey) {
    deleteButton.disabled = true;
    field(item, 'only-note', HTMLElement).hidden = false;
  }

  renameButton.addEventListener('click', () => {
    renameForm.hidden = false;
    nameInput.value = passkey.name;
    nameInput.select();
  });
  cancelButton.addEventListener('click', () => {
    renameForm.hidden = true;
    renameButton.focus();
  });
  renameForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    await run(async () => {
      await api.patch(`/api/passkeys/${encodeURIComponent(passkey.id)}`, { name: nameInput.value });
      await refresh();
      showStatus(status, 'Passkey renamed.', 'success');
    });
  });
  deleteButton.addEventListener('click', async () => {
    if (
      !window.confirm(`Remove "${passkey.name}"? You will no longer be able to sign in with it.`)
    ) {
      return;
    }
    await run(async () => {
      await api.delete(`/api/passkeys/${encodeURIComponent(passkey.id)}`);
      await refresh();
      showStatus(status, 'Passkey removed.', 'success');
    });
  });

  return item;
}

async function refresh(): Promise<void> {
  const { passkeys } = await api.get<{ passkeys: PasskeySummary[] }>('/api/passkeys');
  list.replaceChildren(...passkeys.map((passkey) => renderPasskey(passkey, passkeys.length === 1)));
}

/** Signs in again with one of this account's passkeys, which starts a fresh session. */
async function reauthenticate(): Promise<void> {
  const optionsJSON = await api.post<PublicKeyCredentialRequestOptionsJSON>(
    '/api/authentication/options',
    { username: signedInUsername },
  );
  const response = await startAuthentication({ optionsJSON });
  await api.post('/api/authentication/verify', { response });
}

/**
 * Runs an action and shows any failure. Adding or removing a passkey needs a
 * recent sign-in, so when the server asks for one the user confirms with a
 * passkey and the action is tried once more.
 */
async function run(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (!(error instanceof ApiError && error.code === 'REAUTH_REQUIRED')) {
      showStatus(status, describeError(error), 'error');
      return;
    }
    showStatus(status, 'To make this change, first confirm it is you with a passkey.');
    try {
      await reauthenticate();
      await action();
    } catch (retryError) {
      showStatus(status, describeError(retryError), 'error');
    }
  }
}

addButton.addEventListener('click', async () => {
  addButton.disabled = true;
  showStatus(status, 'Follow the prompt to create a new passkey.');
  await run(async () => {
    const optionsJSON =
      await api.post<PublicKeyCredentialCreationOptionsJSON>('/api/passkeys/options');
    const response = await startRegistration({ optionsJSON });
    await api.post('/api/passkeys', { response });
    await refresh();
    showStatus(status, 'Passkey added.', 'success');
  });
  addButton.disabled = false;
});

signOutButton.addEventListener('click', async () => {
  await run(async () => {
    await api.post('/api/session/sign-out');
    window.location.assign('/');
  });
});

async function init(): Promise<void> {
  const user = await currentUser();
  if (!user) {
    window.location.replace('/');
    return;
  }
  signedInUsername = user.username;
  greeting.textContent = `Signed in as ${user.displayName} (${user.username})`;
  await refresh();
}

init().catch((error: unknown) => showStatus(status, describeError(error), 'error'));
