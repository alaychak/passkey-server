import './styles.css';
import {
  browserSupportsWebAuthn,
  type PublicKeyCredentialCreationOptionsJSON,
  startRegistration,
} from '@simplewebauthn/browser';
import { ApiError, api } from './api.ts';
import { getElement } from './dom.ts';
import { describeError, showStatus } from './feedback.ts';

const form = getElement('#register-form', HTMLFormElement);
const usernameInput = getElement('#username', HTMLInputElement);
const usernameError = getElement('#username-error', HTMLElement);
const displayNameInput = getElement('#display-name', HTMLInputElement);
const submitButton = getElement('#register-button', HTMLButtonElement);
const status = getElement('#status', HTMLElement);

function setUsernameError(message: string): void {
  usernameError.textContent = message;
  usernameError.hidden = message === '';
  usernameInput.setAttribute('aria-invalid', String(message !== ''));
}

usernameInput.addEventListener('input', () => setUsernameError(''));

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  setUsernameError('');
  submitButton.disabled = true;
  showStatus(status, 'Follow the prompt to create your passkey.');

  try {
    const optionsJSON = await api.post<PublicKeyCredentialCreationOptionsJSON>(
      '/api/registration/options',
      { username: usernameInput.value, displayName: displayNameInput.value },
    );
    const response = await startRegistration({ optionsJSON });
    await api.post('/api/registration/verify', { response });
    window.location.assign('/passkeys/');
  } catch (error) {
    if (error instanceof ApiError && error.code === 'USERNAME_TAKEN') {
      showStatus(status, '');
      setUsernameError(error.message);
      usernameInput.focus();
    } else {
      showStatus(status, describeError(error), 'error');
    }
  } finally {
    submitButton.disabled = false;
  }
});

if (!browserSupportsWebAuthn()) {
  submitButton.disabled = true;
  showStatus(status, 'This browser does not support passkeys.', 'error');
}
