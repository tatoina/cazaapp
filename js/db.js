/* ============================================================
   CAZAAPP — Database Module (Firestore)
   Todas las operaciones CRUD de la aplicación
   ============================================================ */

'use strict';

const DB = {

  /* ══════════════════════════════════════════════════════════
     USUARIOS
     ══════════════════════════════════════════════════════════ */

  async getUser(uid) {
    const snap = await db.collection('users').doc(uid).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  },

  async setUser(uid, data) {
    await db.collection('users').doc(uid).set(data, { merge: true });
  },

  async updateUser(uid, data) {
    await db.collection('users').doc(uid).update(data);
  },

  async getAllUsers() {
    const snap = await db.collection('users').orderBy('nombre').get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  },

  async getUsersByRole(role) {
    const snap = await db.collection('users').where('role', '==', role).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  },

  /* ══════════════════════════════════════════════════════════
     MONTES
     ══════════════════════════════════════════════════════════ */

  async createMonte(data) {
    const ref = await db.collection('montes').add({
      ...data,
      createdBy: auth.currentUser.uid,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    return ref.id;
  },

  async getMonte(monteId) {
    const snap = await db.collection('montes').doc(monteId).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  },

  async getAllMontes() {
    const snap = await db.collection('montes').orderBy('nombre').get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  },

  async updateMonte(monteId, data) {
    await db.collection('montes').doc(monteId).update(data);
  },

  async deleteMonte(monteId) {
    // Borrar puestos subcollection primero
    const puestos = await this.getPuestosForMonte(monteId);
    const batch   = db.batch();
    puestos.forEach(p => {
      batch.delete(db.collection('montes').doc(monteId).collection('puestos').doc(p.id));
    });
    batch.delete(db.collection('montes').doc(monteId));
    await batch.commit();
  },

  /* ══════════════════════════════════════════════════════════
     PUESTOS DE CAZA  (subcollection de montes)
     ══════════════════════════════════════════════════════════ */

  async createPuesto(monteId, data) {
    const ref = await db.collection('montes').doc(monteId)
      .collection('puestos').add({
        ...data,
        activo:    true,
        monteId,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    return ref.id;
  },

  async getPuesto(monteId, puestoId) {
    const snap = await db.collection('montes').doc(monteId)
      .collection('puestos').doc(puestoId).get();
    return snap.exists ? { id: snap.id, monteId, ...snap.data() } : null;
  },

  async getPuestosForMonte(monteId) {
    const snap = await db.collection('montes').doc(monteId)
      .collection('puestos').orderBy('numero', 'asc').get();
    return snap.docs.map(d => ({ id: d.id, monteId, ...d.data() }));
  },

  async updatePuesto(monteId, puestoId, data) {
    await db.collection('montes').doc(monteId)
      .collection('puestos').doc(puestoId).update(data);
  },

  async deletePuesto(monteId, puestoId) {
    await db.collection('montes').doc(monteId)
      .collection('puestos').doc(puestoId).delete();
  },

  async togglePuesto(monteId, puestoId, activo) {
    await this.updatePuesto(monteId, puestoId, { activo });
  },

  /* ══════════════════════════════════════════════════════════
     JORNADAS DE CAZA
     Estados: 'abierta' → 'cerrada' → 'sorteo_realizado' → 'finalizada'
     ══════════════════════════════════════════════════════════ */

  async createJornada(data) {
    const ref = await db.collection('jornadas').add({
      ...data,
      estado:    'abierta',
      createdBy: auth.currentUser.uid,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    return ref.id;
  },

  async getJornada(jornadaId) {
    const snap = await db.collection('jornadas').doc(jornadaId).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  },

  async getAllJornadas() {
    const snap = await db.collection('jornadas').orderBy('fecha', 'desc').get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  },

  async getActiveJornadas() {
    const snap = await db.collection('jornadas')
      .where('estado', 'in', ['abierta', 'cerrada', 'sorteo_realizado'])
      .get();
    const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    // Ordenar por fecha en cliente (evita índice compuesto en Firestore)
    return docs.sort((a, b) => (a.fecha || '').localeCompare(b.fecha || ''));
  },

  async updateJornada(jornadaId, data) {
    await db.collection('jornadas').doc(jornadaId).update(data);
  },

  async setJornadaEstado(jornadaId, estado) {
    await this.updateJornada(jornadaId, { estado });
  },

  /* Listener en tiempo real para un cazador */
  listenToActiveJornadas(callback) {
    return db.collection('jornadas')
      .where('estado', 'in', ['abierta', 'cerrada', 'sorteo_realizado'])
      .onSnapshot(snap => {
        const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        docs.sort((a, b) => (a.fecha || '').localeCompare(b.fecha || ''));
        callback(docs);
      });
  },

  listenToAllJornadas(callback) {
    return db.collection('jornadas')
      .orderBy('fecha', 'desc')
      .onSnapshot(snap => callback(snap.docs.map(d => ({ id: d.id, ...d.data() }))));
  },

  listenToJornada(jornadaId, callback) {
    return db.collection('jornadas').doc(jornadaId)
      .onSnapshot(snap => callback(snap.exists ? { id: snap.id, ...snap.data() } : null));
  },

  /* ══════════════════════════════════════════════════════════
     INSCRIPCIONES
     ══════════════════════════════════════════════════════════ */

  async createInscripcion(data) {
    // Verificar que no está ya inscrito
    const existing = await this.getInscripcionForUser(data.jornadaId, data.cazadorId);
    if (existing) throw new Error('Ya estás inscrito en esta jornada');

    const ref = await db.collection('inscripciones').add({
      ...data,
      estado:    'confirmada',
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    return ref.id;
  },

  async getInscripcionForUser(jornadaId, cazadorId) {
    const snap = await db.collection('inscripciones')
      .where('jornadaId', '==', jornadaId)
      .where('cazadorId', '==', cazadorId)
      .limit(1).get();
    if (snap.empty) return null;
    return { id: snap.docs[0].id, ...snap.docs[0].data() };
  },

  async getInscripcionesForJornada(jornadaId) {
    const snap = await db.collection('inscripciones')
      .where('jornadaId', '==', jornadaId)
      .get();
    const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    docs.sort((a, b) => {
      const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
      const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
      return ta - tb;
    });
    return docs;
  },

  async deleteInscripcion(inscripcionId) {
    await db.collection('inscripciones').doc(inscripcionId).delete();
  },

  listenToInscripciones(jornadaId, callback) {
    return db.collection('inscripciones')
      .where('jornadaId', '==', jornadaId)
      .onSnapshot(snap => {
        const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        docs.sort((a, b) => {
          const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
          const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
          return ta - tb;
        });
        callback(docs);
      });
  },

  /* ══════════════════════════════════════════════════════════
     SORTEOS
     ══════════════════════════════════════════════════════════ */

  async createSorteo(jornadaId, asignaciones) {
    // Guardar sorteo
    const ref = await db.collection('sorteos').add({
      jornadaId,
      asignaciones,
      realizadoAt: firebase.firestore.FieldValue.serverTimestamp(),
      realizadoPor: auth.currentUser.uid
    });

    // Marcar jornada como sorteo realizado
    await this.setJornadaEstado(jornadaId, 'sorteo_realizado');

    return ref.id;
  },

  async getSorteoForJornada(jornadaId) {
    const snap = await db.collection('sorteos')
      .where('jornadaId', '==', jornadaId)
      .limit(1).get();
    if (snap.empty) return null;
    return { id: snap.docs[0].id, ...snap.docs[0].data() };
  },

  async getMiAsignacion(jornadaId, cazadorId) {
    const sorteo = await this.getSorteoForJornada(jornadaId);
    if (!sorteo) return null;
    return sorteo.asignaciones.find(a => a.cazadorId === cazadorId) || null;
  },

  /* Para mostrar el sorteo en tiempo real */
  listenToSorteo(jornadaId, callback) {
    return db.collection('sorteos')
      .where('jornadaId', '==', jornadaId)
      .onSnapshot(snap => {
        callback(snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() });
      });
  },

  /* ══════════════════════════════════════════════════════════
     STORAGE — Fotos
     ══════════════════════════════════════════════════════════ */

  async uploadPhoto(file, path) {
    if (!file) return null;
    // Solo aceptar imágenes
    if (!file.type.startsWith('image/')) throw new Error('El archivo debe ser una imagen');
    // Máximo 5MB
    if (file.size > 5 * 1024 * 1024) throw new Error('La imagen no puede superar 5MB');

    const ref  = storage.ref(path);
    const snap = await ref.put(file);
    return snap.ref.getDownloadURL();
  },

  async deletePhoto(url) {
    try {
      await storage.refFromURL(url).delete();
    } catch (e) {
      console.warn('No se pudo borrar la foto:', e.message);
    }
  },

  /* ══════════════════════════════════════════════════════════
     ADMIN — Operaciones exclusivas de administrador
     ══════════════════════════════════════════════════════════ */

  /* Desactivar / activar usuario */
  async setUserActivo(uid, activo) {
    await db.collection('users').doc(uid).update({ activo });
  },

  /* Eliminar usuario de Firestore (la cuenta Auth queda intacta
     pero sin perfil no puede acceder al contenido) */
  async deleteUserDoc(uid) {
    await db.collection('users').doc(uid).delete();
  },

  /* Contar documentos de una colección */
  async countCollection(col) {
    const snap = await db.collection(col).get();
    return snap.size;
  },

  /* Buscar usuarios por texto (client-side filter) */
  async searchUsers(query) {
    const all = await this.getAllUsers();
    if (!query) return all;
    const q = query.toLowerCase();
    return all.filter(u =>
      (u.nombre  || '').toLowerCase().includes(q) ||
      (u.email   || '').toLowerCase().includes(q) ||
      (u.telefono|| '').toLowerCase().includes(q)
    );
  },

  /* Actualizar monte completo */
  async updateMonteFull(monteId, data, fotoFile) {
    let fotoURL = data.fotoURL;
    if (fotoFile) {
      fotoURL = await this.uploadPhoto(fotoFile, `montes/${Date.now()}_${fotoFile.name}`);
    }
    await db.collection('montes').doc(monteId).update({ ...data, fotoURL });
    return fotoURL;
  },

  /* Actualizar puesto completo */
  async updatePuestoFull(monteId, puestoId, data, fotoFile) {
    let fotoURL = data.fotoURL;
    if (fotoFile) {
      fotoURL = await this.uploadPhoto(fotoFile, `puestos/${monteId}/${Date.now()}_${fotoFile.name}`);
    }
    await db.collection('montes').doc(monteId)
      .collection('puestos').doc(puestoId).update({ ...data, fotoURL });
    return fotoURL;
  },

  /* Stats globales para el dashboard admin */
  async getAdminStats() {
    const [users, montes] = await Promise.all([
      db.collection('users').get(),
      db.collection('montes').get()
    ]);
    const usersData   = users.docs.map(d => d.data());
    const puestosSnap = await Promise.all(
      montes.docs.map(d => db.collection('montes').doc(d.id).collection('puestos').get())
    );
    const totalPuestos = puestosSnap.reduce((acc, s) => acc + s.size, 0);
    return {
      totalUsuarios:  usersData.length,
      cazadores:      usersData.filter(u => u.role === 'cazador').length,
      jefes:          usersData.filter(u => u.role === 'jefe_cuadrilla').length,
      admins:         usersData.filter(u => u.role === 'admin').length,
      inactivos:      usersData.filter(u => !u.activo).length,
      totalMontes:    montes.size,
      totalPuestos
    };
  },

  /* ══════════════════════════════════════════════════════════════
     SOLICITUDES DE JEFE DE CUADRILLA
     ══════════════════════════════════════════════════════════════ */

  async createSugerencia(data) {
    const payload = {
      ...data,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    const ref = await db.collection('sugerencias').add(payload);
    return ref.id;
  },

  /* Crear o reenviar solicitud */
  async createSolicitudJefe(uid, nombre, email) {
    const ref = db.collection('solicitudes_jefe').doc(uid);
    const snap = await ref.get();
    if (snap.exists && snap.data().estado === 'pendiente') {
      throw new Error('Ya tienes una solicitud pendiente de revisión');
    }
    await ref.set({
      uid,
      nombre,
      email,
      estado:    'pendiente',
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
  },

  /* Leer solicitud del propio usuario */
  async getSolicitudJefe(uid) {
    const snap = await db.collection('solicitudes_jefe').doc(uid).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  },

  /* Todas las solicitudes pendientes (solo admin) */
  async getSolicitudesJefePendientes() {
    const snap = await db.collection('solicitudes_jefe')
      .where('estado', '==', 'pendiente')
      .get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  },

  /* Aprobar o rechazar (admin) */
  async updateSolicitudJefe(uid, estado) {
    await db.collection('solicitudes_jefe').doc(uid).update({ estado });
  },

  /* ══════════════════════════════════════════════════════════════
     CUADRILLAS
     ══════════════════════════════════════════════════════════════ */

  async createCuadrilla(data) {
    // Generar código de invitación único (8 chars alfanumérico)
    const codigo = Math.random().toString(36).substring(2, 6).toUpperCase() +
                   Math.random().toString(36).substring(2, 6).toUpperCase();
    const ref = await db.collection('cuadrillas').add({
      ...data,
      codigoInvitacion: codigo,
      creadoAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    return ref.id;
  },

  async getCuadrilla(id) {
    const snap = await db.collection('cuadrillas').doc(id).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  },

  async getAllCuadrillas() {
    const snap = await db.collection('cuadrillas').orderBy('nombre').get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  },

  async updateCuadrilla(id, data) {
    await db.collection('cuadrillas').doc(id).update(data);
  },

  async deleteCuadrilla(id) {
    // Desasignar todos los miembros
    const miembros = await this.getMiembrosCuadrilla(id);
    const batch = db.batch();
    miembros.forEach(u => {
      batch.update(db.collection('users').doc(u.id), { cuadrillaId: null });
    });
    batch.delete(db.collection('cuadrillas').doc(id));
    await batch.commit();
  },

  async getMiembrosCuadrilla(cuadrillaId) {
    const snap = await db.collection('users')
      .where('cuadrillaId', '==', cuadrillaId).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  },

  async setUserCuadrilla(uid, cuadrillaId) {
    await db.collection('users').doc(uid).update({ cuadrillaId: cuadrillaId || null });
  },

  /* Unirse a cuadrilla por código de invitación */
  async getCuadrillaByCode(codigo) {
    const snap = await db.collection('cuadrillas')
      .where('codigoInvitacion', '==', codigo.toUpperCase().trim()).limit(1).get();
    if (snap.empty) return null;
    return { id: snap.docs[0].id, ...snap.docs[0].data() };
  },

  async joinCuadrillaByCode(codigo, uid) {
    const cuadrilla = await this.getCuadrillaByCode(codigo);
    if (!cuadrilla) throw new Error('Código de invitación no válido');
    await this.setUserCuadrilla(uid, cuadrilla.id);
    return cuadrilla;
  },

  /* Toggle visibilidad de un monte */
  async toggleMonteVisible(monteId, visible) {
    await db.collection('montes').doc(monteId).update({ visible });
  },

  /* Montes visibles (para cazadores) */
  async getVisibleMontes() {
    const snap = await db.collection('montes')
      .where('visible', '==', true).orderBy('nombre').get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }
};
