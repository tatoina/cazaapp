'use strict';

const admin = require('firebase-admin');
const nodemailer = require('nodemailer');
const { setGlobalOptions, logger } = require('firebase-functions/v2');
const { onDocumentCreated, onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { defineString } = require('firebase-functions/params');

admin.initializeApp();
setGlobalOptions({ region: 'europe-west1', maxInstances: 10 });

const ADMIN_EMAIL = defineString('ADMIN_EMAIL', { default: 'appcaza@gmail.com' });
const SMTP_HOST = defineString('SMTP_HOST', { default: 'smtp.gmail.com' });
const SMTP_PORT = defineString('SMTP_PORT', { default: '587' });
const SMTP_USER = defineString('SMTP_USER', { default: 'appcaza@gmail.com' });
const SMTP_FROM = defineString('SMTP_FROM', { default: 'CazaAPP <appcaza@gmail.com>' });
const SMTP_PASS = defineString('SMTP_PASS', { default: '' });

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  const user = SMTP_USER.value();
  const pass = SMTP_PASS.value();
  const host = SMTP_HOST.value();
  const port = Number(SMTP_PORT.value() || '587');

  if (!user || !pass) {
    throw new Error('SMTP_USER o SMTP_PASS no configurados');
  }

  transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass }
  });

  return transporter;
}

async function sendEmail({ to, subject, text, html }) {
  if (!to) return;
  const tx = getTransporter();
  await tx.sendMail({
    from: SMTP_FROM.value(),
    to,
    subject,
    text,
    html
  });
}

function fmtFecha(ts) {
  if (!ts || !ts.toDate) return 'Fecha por confirmar';
  return ts.toDate().toLocaleDateString('es-ES', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

exports.onUserCreatedWelcome = onDocumentCreated(
  { document: 'users/{uid}' },
  async event => {
    const user = event.data?.data();
    if (!user || !user.email) return;

    const nombre = user.nombre || 'Cazador';
    const subject = 'Bienvenido a CazaAPP';
    const text = [
      `Hola ${nombre},`,
      '',
      'Tu cuenta de CazaAPP se ha creado correctamente.',
      'En cuanto formes parte de una cuadrilla recibirás avisos de jornadas y sorteos.',
      '',
      'Buen lance.'
    ].join('\n');

    const html = `
      <h2>Bienvenido a CazaAPP</h2>
      <p>Hola <b>${esc(nombre)}</b>,</p>
      <p>Tu cuenta se ha creado correctamente.</p>
      <p>En cuanto formes parte de una cuadrilla recibirás avisos de jornadas y sorteos.</p>
    `;

    try {
      await sendEmail({ to: user.email, subject, text, html });
      logger.info('Mail bienvenida usuario enviado', { uid: event.params.uid, to: user.email });
    } catch (err) {
      logger.error('Error enviando bienvenida de usuario', { uid: event.params.uid, err: err.message });
    }
  }
);

exports.onUserCreatedNotifyAdmin = onDocumentCreated(
  { document: 'users/{uid}' },
  async event => {
    const user = event.data?.data();
    if (!user) return;

    const adminEmail = ADMIN_EMAIL.value() || 'appcaza@gmail.com';
    const nombre = user.nombre || 'Sin nombre';
    const email = user.email || 'Sin email';
    const role = user.role || 'cazador';
    const telefono = user.telefono || 'No informado';
    const licencia = user.licencia || 'No informada';

    const subject = `Nuevo usuario registrado: ${nombre}`;
    const text = [
      'Se ha registrado un nuevo usuario en CazaAPP.',
      '',
      `Nombre: ${nombre}`,
      `Email: ${email}`,
      `Rol: ${role}`,
      `Telefono: ${telefono}`,
      `Licencia: ${licencia}`,
      `UID: ${event.params.uid}`
    ].join('\n');

    const html = `
      <h2>Nuevo usuario registrado</h2>
      <p>Se ha registrado un nuevo usuario en CazaAPP.</p>
      <ul>
        <li><b>Nombre:</b> ${nombre}</li>
        <li><b>Email:</b> ${email}</li>
        <li><b>Rol:</b> ${role}</li>
        <li><b>Telefono:</b> ${telefono}</li>
        <li><b>Licencia:</b> ${licencia}</li>
        <li><b>UID:</b> ${event.params.uid}</li>
      </ul>
    `;

    try {
      await sendEmail({ to: adminEmail, subject, text, html });
      logger.info('Mail admin enviado por alta de usuario', { uid: event.params.uid, to: adminEmail });
    } catch (err) {
      logger.error('Error enviando mail de alta a admin', { err: err.message, uid: event.params.uid });
    }
  }
);

exports.onUserAddedToCuadrillaWelcome = onDocumentUpdated(
  { document: 'users/{uid}' },
  async event => {
    const before = event.data?.before?.data();
    const after = event.data?.after?.data();
    if (!before || !after) return;

    const prev = before.cuadrillaId || null;
    const next = after.cuadrillaId || null;

    if (!next || prev === next) return;
    if (!after.email) return;

    let cuadrillaNombre = 'tu cuadrilla';
    try {
      const sq = await admin.firestore().collection('cuadrillas').doc(next).get();
      if (sq.exists) cuadrillaNombre = sq.data().nombre || cuadrillaNombre;
    } catch (e) {
      logger.warn('No se pudo leer nombre de cuadrilla', { cuadrillaId: next, err: e.message });
    }

    const nombre = after.nombre || 'Cazador';
    const subject = `Bienvenido a la cuadrilla ${cuadrillaNombre}`;
    const text = [
      `Hola ${nombre},`,
      '',
      `Te damos la bienvenida a la cuadrilla ${cuadrillaNombre}.`,
      'Ya puedes entrar en CazaAPP y revisar jornadas y avisos de tu equipo.',
      '',
      'Buena caza.'
    ].join('\n');

    const html = `
      <h2>Bienvenido a tu cuadrilla</h2>
      <p>Hola ${nombre},</p>
      <p>Te damos la bienvenida a la cuadrilla <b>${cuadrillaNombre}</b>.</p>
      <p>Ya puedes entrar en CazaAPP y revisar jornadas y avisos de tu equipo.</p>
    `;

    try {
      await sendEmail({ to: after.email, subject, text, html });
      logger.info('Mail bienvenida cuadrilla enviado', { uid: event.params.uid, cuadrillaId: next });
    } catch (err) {
      logger.error('Error enviando bienvenida cuadrilla', { uid: event.params.uid, err: err.message });
    }
  }
);

exports.onJornadaCreatedNotifyCuadrilla = onDocumentCreated(
  { document: 'jornadas/{jornadaId}' },
  async event => {
    const jornada = event.data?.data();
    if (!jornada) return;

    const createdBy = jornada.createdBy;
    if (!createdBy) return;

    const creatorSnap = await admin.firestore().collection('users').doc(createdBy).get();
    if (!creatorSnap.exists) return;

    const creator = creatorSnap.data();
    const cuadrillaId = creator.cuadrillaId || null;
    if (!cuadrillaId) {
      logger.info('Jornada creada sin cuadrilla asociada en creador', { jornadaId: event.params.jornadaId, createdBy });
      return;
    }

    const membersSnap = await admin.firestore()
      .collection('users')
      .where('cuadrillaId', '==', cuadrillaId)
      .get();

    const recipients = membersSnap.docs
      .map(d => d.data())
      .filter(u => !!u.email && u.activo !== false)
      .map(u => ({ email: u.email, nombre: u.nombre || 'Cazador' }));

    if (!recipients.length) {
      logger.info('Sin destinatarios para jornada nueva', { jornadaId: event.params.jornadaId, cuadrillaId });
      return;
    }

    const monte = jornada.monteNombre || 'Monte sin nombre';
    const fecha = fmtFecha(jornada.fecha);
    const desc = jornada.descripcion ? `\nDescripcion: ${jornada.descripcion}` : '';

    const subject = `Nueva jornada de caza: ${monte}`;

    await Promise.all(recipients.map(async r => {
      const text = [
        `Hola ${r.nombre},`,
        '',
        'Se ha creado una nueva jornada de caza para tu cuadrilla.',
        `Monte: ${monte}`,
        `Fecha: ${fecha}`,
        'Ya puedes entrar en CazaAPP e inscribirte.',
        desc
      ].join('\n');

      const html = `
        <h2>Nueva jornada disponible</h2>
        <p>Hola ${r.nombre},</p>
        <p>Se ha creado una nueva jornada de caza para tu cuadrilla.</p>
        <ul>
          <li><b>Monte:</b> ${monte}</li>
          <li><b>Fecha:</b> ${fecha}</li>
        </ul>
        <p>Ya puedes entrar en CazaAPP e inscribirte.</p>
        ${jornada.descripcion ? `<p><b>Descripcion:</b> ${jornada.descripcion}</p>` : ''}
      `;

      try {
        await sendEmail({ to: r.email, subject, text, html });
      } catch (err) {
        logger.error('Error enviando mail jornada', { jornadaId: event.params.jornadaId, to: r.email, err: err.message });
      }
    }));

    logger.info('Mails de jornada enviados', {
      jornadaId: event.params.jornadaId,
      cuadrillaId,
      total: recipients.length
    });
  }
);

exports.onSorteoCreatedNotifyAsignaciones = onDocumentCreated(
  { document: 'sorteos/{sorteoId}' },
  async event => {
    const sorteo = event.data?.data();
    if (!sorteo) return;

    const jornadaId = sorteo.jornadaId;
    if (!jornadaId) return;

    const asignaciones = Array.isArray(sorteo.asignaciones) ? sorteo.asignaciones : [];
    if (!asignaciones.length) {
      logger.info('Sorteo sin asignaciones, no se envian mails', { sorteoId: event.params.sorteoId, jornadaId });
      return;
    }

    const db = admin.firestore();
    const jornadaSnap = await db.collection('jornadas').doc(jornadaId).get();
    const jornada = jornadaSnap.exists ? jornadaSnap.data() : null;
    const fecha = fmtFecha(jornada?.fecha);
    const monte = jornada?.monteNombre || asignaciones[0]?.monteNombre || 'Monte sin nombre';

    const cazadorIds = [...new Set(asignaciones.map(a => a?.cazadorId).filter(Boolean))];
    const userSnaps = await Promise.all(cazadorIds.map(uid => db.collection('users').doc(uid).get()));
    const usersById = new Map(
      userSnaps
        .filter(snap => snap.exists)
        .map(snap => [snap.id, snap.data()])
    );

    await Promise.all(asignaciones.map(async asignacion => {
      const uid = asignacion?.cazadorId;
      if (!uid) return;

      const user = usersById.get(uid);
      if (!user?.email) {
        logger.warn('Asignacion sin email de destino', { uid, jornadaId, sorteoId: event.params.sorteoId });
        return;
      }

      const nombre = user.nombre || asignacion.cazadorNombre || 'Cazador';
      const puestoNumero = asignacion.puestoNumero ?? '-';
      const puestoNombre = asignacion.puestoNombre || 'Puesto sin nombre';
      const puestoDescripcion = asignacion.puestoDescripcion || '';

      const subject = `Resultado del sorteo: ${monte}`;
      const text = [
        `Hola ${nombre},`,
        '',
        'Ya se ha realizado el sorteo de puestos.',
        `Jornada: ${fecha}`,
        `Monte: ${monte}`,
        `Puesto asignado: ${puestoNumero} - ${puestoNombre}`,
        puestoDescripcion ? `Detalle del puesto: ${puestoDescripcion}` : '',
        '',
        'Revisa la app para ver todos los detalles.'
      ].filter(Boolean).join('\n');

      const html = `
        <h2>Resultado del sorteo</h2>
        <p>Hola <b>${esc(nombre)}</b>,</p>
        <p>Ya se ha realizado el sorteo de puestos.</p>
        <ul>
          <li><b>Jornada:</b> ${esc(fecha)}</li>
          <li><b>Monte:</b> ${esc(monte)}</li>
          <li><b>Puesto asignado:</b> ${esc(puestoNumero)} - ${esc(puestoNombre)}</li>
          ${puestoDescripcion ? `<li><b>Detalle:</b> ${esc(puestoDescripcion)}</li>` : ''}
        </ul>
        <p>Revisa la app para ver todos los detalles.</p>
      `;

      try {
        await sendEmail({ to: user.email, subject, text, html });
      } catch (err) {
        logger.error('Error enviando mail de sorteo', {
          uid,
          jornadaId,
          sorteoId: event.params.sorteoId,
          err: err.message
        });
      }
    }));

    logger.info('Mails de sorteo procesados', {
      jornadaId,
      sorteoId: event.params.sorteoId,
      totalAsignaciones: asignaciones.length
    });
  }
);

exports.onSugerenciaCreatedNotifyAdmin = onDocumentCreated(
  { document: 'sugerencias/{sugerenciaId}' },
  async event => {
    const sugerencia = event.data?.data();
    if (!sugerencia) return;

    const adminEmail = ADMIN_EMAIL.value() || 'appcaza@gmail.com';
    const nombre = sugerencia.nombre || 'Usuario';
    const email = sugerencia.email || 'Sin email';
    const asunto = sugerencia.asunto || 'Sugerencia sin asunto';
    const mensaje = sugerencia.mensaje || '';

    const subject = `Nueva sugerencia: ${asunto}`;
    const text = [
      'Se ha recibido una nueva sugerencia desde la app.',
      '',
      `Asunto: ${asunto}`,
      `Usuario: ${nombre}`,
      `Email: ${email}`,
      `UID: ${sugerencia.uid || 'N/D'}`,
      '',
      'Mensaje:',
      mensaje
    ].join('\n');

    const html = `
      <h2>Nueva sugerencia de usuario</h2>
      <ul>
        <li><b>Asunto:</b> ${esc(asunto)}</li>
        <li><b>Usuario:</b> ${esc(nombre)}</li>
        <li><b>Email:</b> ${esc(email)}</li>
        <li><b>UID:</b> ${esc(sugerencia.uid || 'N/D')}</li>
      </ul>
      <p><b>Mensaje:</b></p>
      <p>${esc(mensaje).replace(/\n/g, '<br>')}</p>
    `;

    try {
      await sendEmail({ to: adminEmail, subject, text, html });
      logger.info('Mail de sugerencia enviado a admin', {
        sugerenciaId: event.params.sugerenciaId,
        to: adminEmail
      });
    } catch (err) {
      logger.error('Error enviando mail de sugerencia', {
        sugerenciaId: event.params.sugerenciaId,
        err: err.message
      });
    }
  }
);
