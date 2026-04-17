/* ============================================================
   CAZAAPP — Firebase Configuration
   ============================================================
   INSTRUCCIONES DE CONFIGURACIÓN:
   1. Ve a https://console.firebase.google.com/
   2. Crea un nuevo proyecto llamado "cazaapp" (o el nombre que prefieras)
   3. En la consola, ve a Configuración del proyecto > Tus apps > Añadir app (web)
   4. Registra la app y copia las credenciales aquí abajo
   5. Activa Authentication > Correo/Contraseña
   6. Activa Firestore Database en modo producción
   7. Activa Storage para las fotos
   ============================================================ */

const firebaseConfig = {
  apiKey:            "AIzaSyAylSyMmSUx4nnFsnW_NIc7vjlUQveYs1o",
  authDomain:        "cazaapp-63335.firebaseapp.com",
  projectId:         "cazaapp-63335",
  storageBucket:     "cazaapp-63335.firebasestorage.app",
  messagingSenderId: "284796201943",
  appId:             "1:284796201943:web:b7a5b62f2efccdda443992",
  measurementId:     "G-L4LQHHPCQZ"
};

// Inicializar Firebase
firebase.initializeApp(firebaseConfig);

// Alias globales
const db      = firebase.firestore();
const auth    = firebase.auth();
const storage = firebase.storage();

// Activar cache offline de Firestore (útil en campo sin señal)
// Usamos el método moderno para evitar el warning de deprecación
try {
  db.enableMultiTabIndexedDbPersistence();
} catch(e) {
  // Fallback al método anterior si el moderno no está disponible
  db.enablePersistence({ synchronizeTabs: true }).catch(err => {
    if (err.code !== 'failed-precondition' && err.code !== 'unimplemented') {
      console.warn('Firestore offline no disponible:', err.code);
    }
  });
}

// Analytics (opcional — solo si el SDK está cargado)
if (typeof firebase.analytics === 'function') {
  firebase.analytics();
}

console.log('%cCazaAPP v1.0 — Firebase OK ✓', 'color:#c9a227;font-weight:bold;font-size:12px');
