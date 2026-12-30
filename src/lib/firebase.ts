// firebase.ts
// Reexporta app y db desde el módulo ligero firebase-firestore.ts
// e inicializa Auth, Storage y GoogleAuthProvider para vistas que los requieren.
import {
  getAuth,
  initializeAuth,
  GoogleAuthProvider,
  browserLocalPersistence,
  indexedDBLocalPersistence,
  browserPopupRedirectResolver,
  type Auth
} from "firebase/auth";
import { getStorage } from "firebase/storage";
import { app, db } from "./firebase-firestore";
import { clearAuthSessionBackup } from "./authSessionGuard";

// Initialize Firebase Authentication
// En el navegador definimos la persistencia al crear la instancia (en lugar de
// llamar setPersistence de forma asíncrona), evitando que la sesión migre entre
// IndexedDB y localStorage en cada carga. localStorage va primero porque es el
// formato que authSessionGuard respalda/restaura.
function createAuth(): Auth {
  if (typeof window === 'undefined') return getAuth(app);
  try {
    return initializeAuth(app, {
      persistence: [browserLocalPersistence, indexedDBLocalPersistence],
      popupRedirectResolver: browserPopupRedirectResolver
    });
  } catch {
    // Ya inicializado (p.ej. HMR en desarrollo)
    return getAuth(app);
  }
}

const auth = createAuth();

// Cualquier cierre de sesión explícito (signOut(auth) o auth.signOut()) debe
// eliminar el respaldo de sesión para que no se restaure automáticamente.
if (typeof window !== 'undefined') {
  const originalSignOut = auth.signOut.bind(auth);
  auth.signOut = async () => {
    clearAuthSessionBackup();
    return originalSignOut();
  };
}

// Initialize Firebase Storage
const storage = getStorage(app);

// Google Auth Provider
const googleProvider = new GoogleAuthProvider();

export {
  app,
  db,
  auth,
  storage,
  googleProvider
};
