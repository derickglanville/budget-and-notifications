import { initializeApp, getApps, deleteApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  type Auth,
  type User,
} from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId: string;
}

const STORAGE_KEY = 'bn_firebase_web_config';

export function getEnvFirebaseConfig(): FirebaseWebConfig | null {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY?.trim();
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim();
  const appId = import.meta.env.VITE_FIREBASE_APP_ID?.trim();
  if (!apiKey || !projectId || !appId) return null;
  return {
    apiKey,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim() || `${projectId}.firebaseapp.com`,
    projectId,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || `${projectId}.firebasestorage.app`,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || '',
    appId,
  };
}

export function getSavedFirebaseConfig(): FirebaseWebConfig | null {
  const envCfg = getEnvFirebaseConfig();
  if (envCfg) return envCfg;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.apiKey && parsed?.projectId && parsed?.appId) {
      return parsed as FirebaseWebConfig;
    }
  } catch {
    // ignore invalid local JSON
  }
  return null;
}

export async function saveRuntimeFirebaseConfig(cfg: FirebaseWebConfig): Promise<void> {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  for (const app of getApps()) {
    await deleteApp(app).catch(() => {});
  }
  cachedApp = null;
  cachedAuth = null;
  cachedDb = null;
}

export async function clearRuntimeFirebaseConfig(): Promise<void> {
  localStorage.removeItem(STORAGE_KEY);
  for (const app of getApps()) {
    await deleteApp(app).catch(() => {});
  }
  cachedApp = null;
  cachedAuth = null;
  cachedDb = null;
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;

export function getFirebaseClients(): { app: FirebaseApp; auth: Auth; db: Firestore; config: FirebaseWebConfig } | null {
  const config = getSavedFirebaseConfig();
  if (!config) return null;
  if (!cachedApp) {
    cachedApp = getApps()[0] || initializeApp(config);
    cachedAuth = getAuth(cachedApp);
    cachedDb = getFirestore(cachedApp);
  }
  return { app: cachedApp, auth: cachedAuth!, db: cachedDb!, config };
}

export function isFirebaseConfigured(): boolean {
  return Boolean(getSavedFirebaseConfig());
}

export async function signInCloudWithGoogle(): Promise<User> {
  const fb = getFirebaseClients();
  if (!fb) throw new Error('Firebase is not configured yet.');
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(fb.auth, provider);
  return cred.user;
}

export async function signInCloudWithEmail(email: string, password: string): Promise<User> {
  const fb = getFirebaseClients();
  if (!fb) throw new Error('Firebase is not configured yet.');
  const cred = await signInWithEmailAndPassword(fb.auth, email.trim(), password);
  return cred.user;
}

export async function signOutCloud(): Promise<void> {
  const fb = getFirebaseClients();
  if (!fb) return;
  await signOut(fb.auth);
}

export function subscribeFirebaseAuth(cb: (user: User | null) => void): () => void {
  const fb = getFirebaseClients();
  if (!fb) {
    cb(null);
    return () => {};
  }
  return onAuthStateChanged(fb.auth, cb);
}
