import { WebAuthnError } from '@simplewebauthn/browser';
import { ApiError } from './api.ts';

export type StatusKind = 'info' | 'success' | 'error';

/** Writes to a live region so screen readers announce the change. */
export function showStatus(element: HTMLElement, message: string, kind: StatusKind = 'info'): void {
  element.textContent = message;
  element.dataset.kind = kind;
  element.hidden = message === '';
}

/** True when a ceremony was cancelled because a newer one replaced it. */
export function isAbort(error: unknown): boolean {
  return error instanceof WebAuthnError && error.code === 'ERROR_CEREMONY_ABORTED';
}

/** Turns API and WebAuthn failures into a sentence a person can act on. */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  if (error instanceof WebAuthnError) {
    switch (error.code) {
      case 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED':
        return 'This device already has a passkey for your account.';
      case 'ERROR_INVALID_DOMAIN':
      case 'ERROR_INVALID_RP_ID':
        return 'Passkeys are not set up for this address. Open the site from its usual URL.';
      default:
        break;
    }
  }
  if (error instanceof Error && error.name === 'NotAllowedError') {
    return 'The passkey prompt was closed or timed out. Try again when you are ready.';
  }
  return 'Something went wrong with your passkey. Try again.';
}
