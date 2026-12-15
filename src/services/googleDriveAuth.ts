import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
  signOut
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
export const driveAuth = getAuth(app);

// Combined Workspace scopes: preserves existing drive.file export scope + adds drive.readonly for thesis folder reading
export const SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.readonly'
] as const;

const provider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({ prompt: 'select_account' });

// Strictly in-memory OAuth access token cache (never stored in localStorage or sessionStorage)
let cachedAccessToken: string | null = null;
let isSigningIn = false;

type TokenListener = (user: User | null, token: string | null) => void;
const listeners = new Set<TokenListener>();

function notifyListeners(user: User | null, token: string | null) {
  for (const listener of listeners) {
    listener(user, token);
  }
}

export function initDriveAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
): () => void {
  const tokenListener: TokenListener = (user, token) => {
    if (user && token) {
      onAuthSuccess?.(user, token);
    } else {
      onAuthFailure?.();
    }
  };
  listeners.add(tokenListener);

  const unsubscribeFirebase = onAuthStateChanged(driveAuth, (currentUser) => {
    if (currentUser && cachedAccessToken) {
      onAuthSuccess?.(currentUser, cachedAccessToken);
    } else if (!isSigningIn) {
      cachedAccessToken = null;
      onAuthFailure?.();
    }
  });

  return () => {
    listeners.delete(tokenListener);
    unsubscribeFirebase();
  };
}

export async function googleDriveSignIn(): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(driveAuth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to obtain Google Drive access token from sign-in.');
    }
    cachedAccessToken = credential.accessToken;
    notifyListeners(result.user, cachedAccessToken);
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getDriveAccessToken(): string | null {
  return cachedAccessToken;
}

export function clearDriveAccessToken(): void {
  cachedAccessToken = null;
  notifyListeners(driveAuth.currentUser, null);
}

export async function googleDriveSignOut(): Promise<void> {
  await signOut(driveAuth);
  cachedAccessToken = null;
  notifyListeners(null, null);
}
