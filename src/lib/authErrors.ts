function extractAuthErrorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const maybeCode = (error as { code?: unknown }).code;
    if (typeof maybeCode === 'string' && maybeCode.trim()) {
      return maybeCode.trim().toLowerCase();
    }
  }

  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  const match = rawMessage.match(/\b(auth\/[a-z0-9-]+)\b/i);
  return match ? match[1].toLowerCase() : '';
}

function tryFormatStructuredFirestoreError(rawMessage: string): string | null {
  try {
    const parsed = JSON.parse(rawMessage) as { error?: unknown; operationType?: unknown };
    if (parsed && typeof parsed.error === 'string') {
      const lower = parsed.error.toLowerCase();
      if (lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
        return 'Your Google account signed in, but cloud profile access was denied. Ensure your Google account email is verified and try again.';
      }
      if (lower.includes('the client is offline') || lower.includes('unavailable')) {
        return 'Signed in with Google, but CashLens could not reach cloud storage right now. Check your connection and retry.';
      }
      if (lower.includes('resource-exhausted') || lower.includes('quota exceeded')) {
        return 'Cloud database daily usage quota was reached. You can explore the live demo while service quota resets.';
      }
      return 'Signed in with Google, but setting up your cloud workspace profile failed. Please try again.';
    }
  } catch {
    // Not JSON
  }
  return null;
}

/**
 * Translates Firebase Auth and profile-sync errors into clear, actionable messages.
 * Never exposes raw `Firebase: Error (auth/...)` codes, JSON payloads, or stack traces.
 */
export function formatAuthErrorMessage(error: unknown, currentHostname?: string): string {
  const code = extractAuthErrorCode(error);

  switch (code) {
    case 'auth/unauthorized-domain':
      return currentHostname
        ? `Google sign-in is not yet enabled for this web address (${currentHostname}). The app administrator must add this domain to Firebase Authentication Authorized Domains, or you can explore the live demo right now.`
        : 'Google sign-in is not yet enabled for this web address. The app administrator must add this domain to Firebase Authentication Authorized Domains, or you can explore the live demo right now.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Google sign-in was cancelled before finishing. Click Continue with Google whenever you are ready to try again.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google sign-in window. Allow popups for this site and click Continue with Google to try again.';
    case 'auth/network-request-failed':
      return 'Unable to connect to Google sign-in. Check your internet connection and try again.';
    case 'auth/operation-not-allowed':
      return 'Google sign-in is currently disabled for this CashLens project. Contact support or explore the live demo.';
    case 'auth/too-many-requests':
      return 'Too many sign-in attempts were made in a short time. Please wait a minute and try again.';
    case 'auth/user-disabled':
      return 'This Google account has been disabled for access. Please use another Google account or contact support.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with this email using a different sign-in method.';
    case 'auth/invalid-api-key':
    case 'auth/app-not-authorized':
    case 'auth/configuration-not-found':
      return 'Google sign-in configuration needs attention from the app administrator. You can still explore the live demo.';
    default:
      break;
  }

  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  const firestoreMsg = tryFormatStructuredFirestoreError(rawMessage);
  if (firestoreMsg) return firestoreMsg;

  const trimmed = rawMessage.trim();
  if (
    !trimmed ||
    trimmed.toLowerCase().includes('firebase:') ||
    trimmed.toLowerCase().includes('auth/') ||
    trimmed.startsWith('{') ||
    trimmed.includes('\n    at ')
  ) {
    return 'Google sign-in could not be completed right now. Please try again.';
  }

  return trimmed;
}

export function getAuthDiagnosticCode(error: unknown): string {
  return extractAuthErrorCode(error) || 'unknown_auth_error';
}
