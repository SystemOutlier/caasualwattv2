import React, { useState, useEffect, useMemo } from 'react';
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
import {
  Cloud,
  Upload,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ExternalLink,
  FolderOpen,
  ShieldCheck,
  X
} from 'lucide-react';

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
const auth = getAuth(app);

const SCOPES = ['https://www.googleapis.com/auth/drive.file'];

const provider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  provider.addScope(scope);
}

const DRIVE_FOLDER_NAME = 'CasualWatt Reports';

// Strictly in-memory OAuth access token cache (never localStorage or sessionStorage)
let cachedAccessToken: string | null = null;
let isSigningIn = false;

export interface DriveExportArtifact {
  id: string;
  label: string;
  fileName: string;
  mimeType: string;
  description?: string;
  getContent: () => string | Blob;
}

interface GoogleDriveExporterProps {
  lang: 'it' | 'en';
  artifacts: DriveExportArtifact[];
  contextLabel?: string;
  emptyMessage?: string;
  className?: string;
}

interface DriveFolderRef {
  id: string;
  name: string;
  webViewLink: string;
}

interface UploadedFileRef {
  id: string;
  name: string;
  webViewLink: string;
  folderUrl: string;
}

async function ensureCasualWattDriveFolder(accessToken: string): Promise<DriveFolderRef> {
  const query = encodeURIComponent(
    `mimeType='application/vnd.google-apps.folder' and name='${DRIVE_FOLDER_NAME}' and trashed=false`
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&spaces=drive&fields=files(id,name,webViewLink)&pageSize=1`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );

  if (searchRes.status === 401) {
    throw new Error('TOKEN_EXPIRED');
  }
  if (!searchRes.ok) {
    const errJson = await searchRes.json().catch(() => ({}));
    throw new Error(errJson.error?.message || `Drive folder lookup failed (HTTP ${searchRes.status})`);
  }

  const searchData = (await searchRes.json()) as {
    files?: Array<{ id: string; name: string; webViewLink?: string }>;
  };
  const existing = searchData.files?.[0];
  if (existing?.id) {
    return {
      id: existing.id,
      name: existing.name,
      webViewLink: existing.webViewLink || `https://drive.google.com/drive/folders/${existing.id}`
    };
  }

  const createRes = await fetch(
    'https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name: DRIVE_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder'
      })
    }
  );

  if (createRes.status === 401) {
    throw new Error('TOKEN_EXPIRED');
  }
  if (!createRes.ok) {
    const errJson = await createRes.json().catch(() => ({}));
    throw new Error(errJson.error?.message || `Drive folder creation failed (HTTP ${createRes.status})`);
  }

  const created = (await createRes.json()) as { id: string; name: string; webViewLink?: string };
  return {
    id: created.id,
    name: created.name,
    webViewLink: created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`
  };
}

export const GoogleDriveExporter: React.FC<GoogleDriveExporterProps> = ({
  lang,
  artifacts,
  contextLabel,
  emptyMessage,
  className = 'mb-8'
}) => {
  const isIt = lang === 'it';
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(cachedAccessToken);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string>(artifacts[0]?.id || '');
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadedFile, setUploadedFile] = useState<UploadedFileRef | null>(null);
  const [userFolderUrl, setUserFolderUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (artifacts.length === 0) {
      setSelectedArtifactId('');
      setPendingConfirm(false);
      return;
    }
    if (!artifacts.some((a) => a.id === selectedArtifactId)) {
      setSelectedArtifactId(artifacts[0].id);
    }
  }, [artifacts, selectedArtifactId]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      if (currentUser && cachedAccessToken) {
        setAccessToken(cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        setAccessToken(null);
      }
    });
    return () => unsubscribe();
  }, []);

  const selectedArtifact = useMemo(
    () => artifacts.find((a) => a.id === selectedArtifactId) || artifacts[0] || null,
    [artifacts, selectedArtifactId]
  );

  const isConnected = Boolean(user && accessToken);

  const handleGoogleSignIn = async () => {
    setIsLoggingIn(true);
    setErrorMsg(null);
    try {
      isSigningIn = true;
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (!credential?.accessToken) {
        throw new Error(
          isIt
            ? 'Impossibile ottenere il token di accesso Google Drive.'
            : 'Failed to retrieve Google Drive access token.'
        );
      }
      cachedAccessToken = credential.accessToken;
      setUser(result.user);
      setAccessToken(cachedAccessToken);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Google Sign-In error:', err);
      setErrorMsg(msg || (isIt ? 'Autenticazione Google non riuscita.' : 'Google authentication failed.'));
    } finally {
      isSigningIn = false;
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    cachedAccessToken = null;
    setAccessToken(null);
    setUploadedFile(null);
    setUserFolderUrl(null);
    setPendingConfirm(false);
    setErrorMsg(null);
  };

  const handleConfirmUpload = async () => {
    if (!accessToken) {
      setErrorMsg(
        isIt
          ? 'Sessione Google scaduta: effettua nuovamente l\'accesso.'
          : 'Google session expired: please sign in again.'
      );
      setPendingConfirm(false);
      return;
    }
    if (!selectedArtifact) {
      setErrorMsg(
        isIt
          ? 'Nessun report disponibile da caricare.'
          : 'No report available to upload.'
      );
      setPendingConfirm(false);
      return;
    }

    setPendingConfirm(false);
    setIsUploading(true);
    setErrorMsg(null);
    setUploadedFile(null);

    try {
      const folder = await ensureCasualWattDriveFolder(accessToken);
      setUserFolderUrl(folder.webViewLink);

      const rawContent = selectedArtifact.getContent();
      const fileBlob =
        rawContent instanceof Blob
          ? rawContent
          : new Blob([rawContent], { type: selectedArtifact.mimeType });

      const metadata = {
        name: selectedArtifact.fileName,
        parents: [folder.id],
        description:
          selectedArtifact.description ||
          `CasualWatt Benchmark Export (${selectedArtifact.label}) — ${new Date().toISOString()}`
      };

      const form = new FormData();
      form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
      form.append('file', fileBlob);

      const uploadRes = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`
          },
          body: form
        }
      );

      if (uploadRes.status === 401) {
        throw new Error('TOKEN_EXPIRED');
      }
      if (!uploadRes.ok) {
        const errJson = await uploadRes.json().catch(() => ({}));
        throw new Error(errJson.error?.message || `Google Drive upload failed (HTTP ${uploadRes.status})`);
      }

      const uploaded = (await uploadRes.json()) as { id: string; name: string; webViewLink?: string };
      setUploadedFile({
        id: uploaded.id,
        name: uploaded.name || selectedArtifact.fileName,
        webViewLink: uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`,
        folderUrl: folder.webViewLink
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'TOKEN_EXPIRED') {
        cachedAccessToken = null;
        setAccessToken(null);
        setErrorMsg(
          isIt
            ? 'Token Google Drive scaduto: accedi nuovamente per completare il salvataggio.'
            : 'Google Drive session expired: please sign in again to complete the upload.'
        );
      } else {
        console.error('Drive upload error:', err);
        setErrorMsg(msg || (isIt ? 'Caricamento su Google Drive non riuscito.' : 'Upload to Google Drive failed.'));
      }
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div className={`bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl ${className}`.trim()}>
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 mb-4">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Cloud className="w-5 h-5 text-emerald-400" />
            {isIt ? 'Esporta Report su Google Drive' : 'Export Report to Google Drive'}
            {contextLabel && (
              <span className="text-[10px] font-mono font-semibold text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-md">
                {contextLabel}
              </span>
            )}
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            {isIt
              ? `Funziona con qualsiasi account Google: salva i report selezionati nella cartella personale "${DRIVE_FOLDER_NAME}" con accesso limitato ai soli file creati da CasualWatt.`
              : `Works with any Google account: saves your selected report into your personal "${DRIVE_FOLDER_NAME}" folder with per-file access limited to CasualWatt exports.`}
          </p>
        </div>

        {userFolderUrl && (
          <a
            href={userFolderUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1.5 shrink-0 bg-slate-800/80 px-3 py-1.5 rounded-lg border border-slate-700"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>{isIt ? `Apri "${DRIVE_FOLDER_NAME}"` : `Open "${DRIVE_FOLDER_NAME}"`}</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </div>

      {/* Format Selector */}
      {artifacts.length > 0 ? (
        <div className="mb-4 bg-slate-950/60 border border-slate-800 rounded-xl p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {isIt ? 'Formato da salvare su Drive' : 'Format to save to Drive'}
            </span>
            {selectedArtifact && (
              <span className="text-[11px] font-mono text-slate-300 truncate max-w-xs sm:max-w-md">
                {DRIVE_FOLDER_NAME}/{selectedArtifact.fileName}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {artifacts.map((art) => {
              const active = selectedArtifact?.id === art.id;
              return (
                <button
                  key={art.id}
                  type="button"
                  onClick={() => {
                    setSelectedArtifactId(art.id);
                    setUploadedFile(null);
                    setPendingConfirm(false);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                    active
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                      : 'bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-700 hover:text-white'
                  }`}
                >
                  {art.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="mb-4 bg-slate-950/50 border border-slate-800/80 rounded-xl px-3.5 py-2.5 text-xs text-slate-400">
          {emptyMessage ||
            (isIt
              ? 'Carica o genera almeno un report per abilitare il salvataggio diretto nel tuo Google Drive.'
              : 'Load or generate at least one report to enable direct saving to your Google Drive.')}
        </div>
      )}

      {errorMsg && (
        <div className="mb-4 bg-rose-500/10 border border-rose-500/20 text-rose-300 px-3 py-2 rounded-xl text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {uploadedFile && (
        <div className="mb-4 bg-emerald-500/10 border border-emerald-500/25 text-emerald-200 px-3.5 py-2.5 rounded-xl text-xs flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            <span>
              {isIt ? 'Salvato su Google Drive:' : 'Saved to Google Drive:'}{' '}
              <span className="font-mono font-semibold text-white">{uploadedFile.name}</span>
            </span>
          </div>
          <div className="flex items-center gap-3">
            <a
              href={uploadedFile.webViewLink}
              target="_blank"
              rel="noopener noreferrer"
              className="text-emerald-300 hover:text-emerald-200 underline font-semibold inline-flex items-center gap-1"
            >
              <span>{isIt ? 'Apri file' : 'Open file'}</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={uploadedFile.folderUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-slate-300 hover:text-white underline inline-flex items-center gap-1"
            >
              <span>{isIt ? 'Cartella' : 'Folder'}</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Panel before creating/uploading files in Drive */}
      {pendingConfirm && selectedArtifact && isConnected && (
        <div className="mb-4 bg-amber-500/10 border border-amber-500/35 rounded-xl p-3.5 space-y-2.5 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="font-bold text-amber-200 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
                {isIt ? 'Conferma caricamento su Google Drive' : 'Confirm Google Drive upload'}
              </div>
              <p className="text-slate-300 leading-relaxed">
                {isIt ? (
                  <>
                    Stai per salvare <span className="font-mono text-white">{selectedArtifact.fileName}</span> nella
                    cartella <span className="font-mono text-emerald-300">{DRIVE_FOLDER_NAME}</span> dell&apos;account{' '}
                    <span className="font-semibold text-white">{user?.email}</span>.
                  </>
                ) : (
                  <>
                    You are about to save <span className="font-mono text-white">{selectedArtifact.fileName}</span>{' '}
                    into folder <span className="font-mono text-emerald-300">{DRIVE_FOLDER_NAME}</span> on account{' '}
                    <span className="font-semibold text-white">{user?.email}</span>.
                  </>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPendingConfirm(false)}
              className="text-slate-400 hover:text-white p-1"
              aria-label={isIt ? 'Chiudi conferma' : 'Dismiss confirmation'}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setPendingConfirm(false)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold cursor-pointer"
            >
              {isIt ? 'Annulla' : 'Cancel'}
            </button>
            <button
              type="button"
              onClick={handleConfirmUpload}
              className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold cursor-pointer"
            >
              {isIt ? 'Conferma e Salva' : 'Confirm & Save'}
            </button>
          </div>
        </div>
      )}

      {!isConnected ? (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 bg-slate-950/60 p-4 rounded-xl border border-slate-800">
          <div className="text-xs text-slate-300">
            {isIt
              ? 'Accedi con il tuo account Google per creare la cartella "CasualWatt Reports" nel tuo Drive e salvare i tuoi report.'
              : 'Sign in with your Google account to create a "CasualWatt Reports" folder in your Drive and save your reports.'}
          </div>
          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={isLoggingIn}
            className="gsi-material-button flex items-center gap-2 bg-white text-slate-900 px-4 py-2 rounded-xl font-medium text-xs shadow hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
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
            <span>{isIt ? 'Accedi con Google' : 'Sign in with Google'}</span>
          </button>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 bg-slate-950/60 p-4 rounded-xl border border-slate-800">
          <div className="flex items-center gap-3">
            {user?.photoURL ? (
              <img
                src={user.photoURL}
                alt={user.displayName || 'User'}
                className="w-8 h-8 rounded-full border border-slate-700"
              />
            ) : (
              <div className="w-8 h-8 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center font-bold text-xs">
                {user?.email?.[0]?.toUpperCase() || 'U'}
              </div>
            )}
            <div>
              <div className="text-xs font-semibold text-white">{user?.displayName || user?.email}</div>
              <div className="text-[11px] text-slate-400">{user?.email}</div>
            </div>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setPendingConfirm(true)}
              disabled={isUploading || !selectedArtifact}
              className="flex-1 sm:flex-none flex items-center justify-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isUploading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{isIt ? 'Salvataggio in corso...' : 'Saving to Drive...'}</span>
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4" />
                  <span>{isIt ? 'Salva su Google Drive' : 'Save to Google Drive'}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleSignOut}
              className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-medium transition-colors cursor-pointer"
            >
              {isIt ? 'Esci' : 'Sign out'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
