import React, { useState, useEffect } from 'react';
import { initializeApp, getApps } from 'firebase/app';
import { getAuth, signInWithPopup, GoogleAuthProvider, onAuthStateChanged, User, signOut } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { Cloud, Upload, CheckCircle2, AlertCircle, Loader2, ExternalLink } from 'lucide-react';

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
provider.addScope('https://www.googleapis.com/auth/drive');

const TARGET_FOLDER_ID = '1-s_0R6aKoSmic4B_Wt-cFSoQDV0gGgxA';
const TARGET_FOLDER_URL = `https://drive.google.com/drive/folders/${TARGET_FOLDER_ID}`;

let cachedAccessToken: string | null = null;
let isSigningIn = false;

interface GoogleDriveExporterProps {
  lang: 'it' | 'en';
}

export const GoogleDriveExporter: React.FC<GoogleDriveExporterProps> = ({ lang }) => {
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadSuccess, setUploadSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      if (!currentUser) {
        cachedAccessToken = null;
        setAccessToken(null);
      }
    });
    return () => unsubscribe();
  }, []);

  const handleGoogleSignIn = async () => {
    setIsLoggingIn(true);
    setErrorMsg(null);
    try {
      isSigningIn = true;
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (!credential?.accessToken) {
        throw new Error('Failed to retrieve OAuth access token from Google sign-in.');
      }
      cachedAccessToken = credential.accessToken;
      setUser(result.user);
      setAccessToken(cachedAccessToken);
    } catch (err: any) {
      console.error('Google Sign-In error:', err);
      setErrorMsg(err.message || 'Authentication failed.');
    } finally {
      isSigningIn = false;
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    cachedAccessToken = null;
    setAccessToken(null);
    setUploadSuccess(false);
  };

  const handleUploadToDrive = async () => {
    if (!accessToken) {
      setErrorMsg('Not authenticated with Google Drive access token.');
      return;
    }

    setIsUploading(true);
    setErrorMsg(null);
    setUploadSuccess(false);

    try {
      // 1. Fetch the thesis zip from server endpoint
      const zipRes = await fetch('/api/thesis-zip');
      if (!zipRes.ok) {
        throw new Error('Could not retrieve thesis archive (/api/thesis-zip). Please rebuild the project.');
      }
      const zipBlob = await zipRes.blob();

      // 2. Prepare multipart upload to Google Drive v3
      const metadata = {
        name: 'tesi_casualwatt_latex.zip',
        parents: [TARGET_FOLDER_ID],
        description: 'Tesi di Laurea Magistrale CasualWatt (LaTeX modulare)'
      };

      const form = new FormData();
      form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
      form.append('file', zipBlob);

      const uploadRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`
        },
        body: form
      });

      if (!uploadRes.ok) {
        const errJson = await uploadRes.json().catch(() => ({}));
        throw new Error(errJson.error?.message || `Google Drive upload failed (HTTP ${uploadRes.status})`);
      }

      setUploadSuccess(true);
    } catch (err: any) {
      console.error('Drive upload error:', err);
      setErrorMsg(err.message || 'Upload to Google Drive failed.');
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl mb-8">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Cloud className="w-5 h-5 text-emerald-400" />
            {lang === 'it' ? 'Esportazione Diretta in Google Drive' : 'Direct Google Drive Export'}
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            {lang === 'it'
              ? 'Connetti il tuo account Google e carica l\'archivio LaTeX completo della tesi direttamente nella tua cartella Drive.'
              : 'Connect your Google account and upload the complete LaTeX thesis archive directly into your Drive folder.'}
          </p>
        </div>
        <a
          href={TARGET_FOLDER_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1 shrink-0 bg-slate-800/80 px-3 py-1.5 rounded-lg border border-slate-700"
        >
          <span>{lang === 'it' ? 'Apri Cartella Drive' : 'Open Drive Folder'}</span>
          <ExternalLink className="w-3.5 h-3.5" />
        </a>
      </div>

      {errorMsg && (
        <div className="mb-4 bg-rose-500/10 border border-rose-500/20 text-rose-300 px-3 py-2 rounded-xl text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {uploadSuccess && (
        <div className="mb-4 bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 px-3 py-2 rounded-xl text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            <span>
              {lang === 'it'
                ? 'Archivio tesi caricato con successo nella cartella Google Drive!'
                : 'Thesis archive successfully uploaded to Google Drive folder!'}
            </span>
          </div>
          <a
            href={TARGET_FOLDER_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-emerald-400 underline font-semibold ml-2"
          >
            {lang === 'it' ? 'Visualizza' : 'View'}
          </a>
        </div>
      )}

      {!user ? (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 bg-slate-950/60 p-4 rounded-xl border border-slate-800">
          <div className="text-xs text-slate-300">
            {lang === 'it'
              ? 'Accedi con Google per abilitare l\'accesso alla cartella Drive con permessi di scrittura.'
              : 'Sign in with Google to enable write access to your Drive folder.'}
          </div>
          <button
            onClick={handleGoogleSignIn}
            disabled={isLoggingIn}
            className="gsi-material-button flex items-center gap-2 bg-white text-slate-900 px-4 py-2 rounded-xl font-medium text-xs shadow hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
          >
            {isLoggingIn ? (
              <Loader2 className="w-4 h-4 animate-spin text-slate-900" />
            ) : (
              <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" className="w-4 h-4">
                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                <path fill="none" d="M0 0h48v48H0z"></path>
              </svg>
            )}
            <span>{lang === 'it' ? 'Accedi con Google' : 'Sign in with Google'}</span>
          </button>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 bg-slate-950/60 p-4 rounded-xl border border-slate-800">
          <div className="flex items-center gap-3">
            {user.photoURL ? (
              <img src={user.photoURL} alt={user.displayName || 'User'} className="w-8 h-8 rounded-full border border-slate-700" />
            ) : (
              <div className="w-8 h-8 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center font-bold text-xs">
                {user.email?.[0]?.toUpperCase() || 'U'}
              </div>
            )}
            <div>
              <div className="text-xs font-semibold text-white">{user.displayName || user.email}</div>
              <div className="text-[11px] text-slate-400">{user.email}</div>
            </div>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              onClick={handleUploadToDrive}
              disabled={isUploading}
              className="flex-1 sm:flex-none flex items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              {isUploading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{lang === 'it' ? 'Caricamento in corso...' : 'Uploading...'}</span>
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4" />
                  <span>{lang === 'it' ? 'Carica tesi in Google Drive' : 'Upload Thesis to Drive'}</span>
                </>
              )}
            </button>

            <button
              onClick={handleSignOut}
              className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-medium transition-colors cursor-pointer"
            >
              {lang === 'it' ? 'Esci' : 'Sign out'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
