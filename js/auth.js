/* ============================================================
   CAZAAPP — Authentication Module
   ============================================================ */

'use strict';

const Auth = {

  /* ── Login ─────────────────────────────────────────────── */
  async login(email, password) {
    return auth.signInWithEmailAndPassword(email.trim(), password);
  },

  /* ── Registro ──────────────────────────────────────────── */
  async register({ email, password, nombre, role, telefono, licencia }) {
    // Crear usuario en Firebase Auth
    const cred = await auth.createUserWithEmailAndPassword(email.trim(), password);
    const uid  = cred.user.uid;

    // Actualizar displayName
    await cred.user.updateProfile({ displayName: nombre.trim() });

    // Crear documento en Firestore
    await db.collection('users').doc(uid).set({
      uid,
      email:    email.trim().toLowerCase(),
      nombre:   nombre.trim(),
      role:     role || 'cazador',   // 'cazador' | 'jefe_cuadrilla' | 'admin'
      telefono: telefono || '',
      licencia: licencia || '',
      activo:   true,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });

    return cred.user;
  },

  /* ── Logout ────────────────────────────────────────────── */
  async logout() {
    await auth.signOut();
    window.location.href = 'login.html';
  },

  /* ── Recuperar contraseña ──────────────────────────────── */
  async resetPassword(email) {
    await auth.sendPasswordResetEmail(email.trim());
  },

  /* ── Usuario actual ────────────────────────────────────── */
  getCurrentUser() {
    return auth.currentUser;
  },

  /* ── Observador estado auth ────────────────────────────── */
  onStateChanged(callback) {
    return auth.onAuthStateChanged(callback);
  }
};
