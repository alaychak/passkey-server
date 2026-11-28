import './styles.css';
import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  type PublicKeyCredentialRequestOptionsJSON,
  sendSignal,
  startAuthentication,
} from '@simplewebauthn/browser';
import { ApiError, api, currentUser } from './api.ts';
import { getElement } from './dom.ts';
import { describeError, isAbort, showStatus } from './feedback.ts';
import { createRearmPolicy } from './rearm-policy.ts';

const form = getElement('#sign-in-form', HTMLFormElement);
const usernameInput = getElement('#username', HTMLInputElement);
const submitButton = getElement('#sign-in-button', HTMLButtonElement);
const status = getElement('#status', HTMLElement);

// A failed autofill request is restarted after a short pause, at most three
// times a minute. Returning to the tab also restarts a request old enough that
// its server challenge may have expired (five minutes by default).
const REARM_DELAY_MS = 1_000;
const STALE_AUTOFILL_MS = 4 * 60 * 1000;
const rearmPolicy = createRearmPolicy({ maxAttempts: 3, windowMs: 60_000 });

let autofillSupported = false;
let autofillStartedAt = 0;
let modalInProgress = false;

async function signIn(username: string, useBrowserAutofill: boolean): Promise<void> {
  const optionsJSON = await api.post<PublicKeyCredentialRequestOptionsJSON>(
    '/api/authentication/options',
    { username },
  );
  const response = await startAuthentication({ optionsJSON, useBrowserAutofill });

  try {
    await api.post('/api/authentication/verify', { response });
  } catch (error) {
    // Tell the password manager this passkey is gone, so it stops offering it.
    if (error instanceof ApiError && error.code === 'PASSKEY_NOT_RECOGNIZED' && optionsJSON.rpId) {
      await sendSignal({
        signalName: 'unknownCredential',
        rpID: optionsJSON.rpId,
        credentialID: response.id,
      }).catch(() => undefined);
    }
    throw error;
  }
  window.location.assign('/passkeys/');
}

/**
 * Conditional UI: the browser lists passkeys in the username field's
 * autofill menu and the ceremony resolves once the user picks one.
 */
function startAutofill(): void {
  if (!autofillSupported) {
    return;
  }
  autofillStartedAt = Date.now();
  signIn('', true).catch((error: unknown) => {
    // An abort means a newer request replaced this one, which is already running.
    if (isAbort(error)) {
      return;
    }
    showStatus(status, describeError(error), 'error');
    if (rearmPolicy.allow(Date.now())) {
      window.setTimeout(() => {
        // Starting autofill would cancel a sign-in the user started meanwhile.
        if (!modalInProgress) {
          startAutofill();
        }
      }, REARM_DELAY_MS);
    }
  });
}

document.addEventListener('visibilitychange', () => {
  const isStale = Date.now() - autofillStartedAt > STALE_AUTOFILL_MS;
  if (document.visibilityState === 'visible' && isStale && !modalInProgress) {
    startAutofill();
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  submitButton.disabled = true;
  modalInProgress = true;
  rearmPolicy.reset();
  showStatus(status, 'Follow the prompt from your browser or device.');
  try {
    await signIn(usernameInput.value.trim(), false);
  } catch (error) {
    if (!isAbort(error)) {
      showStatus(status, describeError(error), 'error');
      startAutofill();
    }
  } finally {
    modalInProgress = false;
    submitButton.disabled = false;
  }
});

async function init(): Promise<void> {
  if (await currentUser()) {
    window.location.replace('/passkeys/');
    return;
  }
  if (!browserSupportsWebAuthn()) {
    submitButton.disabled = true;
    showStatus(status, 'This browser does not support passkeys.', 'error');
    return;
  }
  autofillSupported = await browserSupportsWebAuthnAutofill();
  startAutofill();
}

init().catch((error: unknown) => showStatus(status, describeError(error), 'error'));
