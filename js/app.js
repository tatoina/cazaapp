/* ============================================================
   CAZAAPP — Main Application Controller
   Views: Cazador | Jefe de Cuadrilla | Admin
   ============================================================ */

'use strict';

/* ── Auto-actualización: limpia caché si hay nueva versión ───
   Cambia APP_VERSION en cada deploy para forzar recarga en
   dispositivos con la versión anterior cacheada.             */
const APP_VERSION = '3.21';
(async function _checkAppVersion() {
  try {
    const prev = localStorage.getItem('caza_app_v');
    if (prev && prev !== APP_VERSION) {
      // Nueva versión detectada → limpiar toda la caché del SW
      if ('serviceWorker' in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map(reg => reg.unregister()));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
      localStorage.setItem('caza_app_v', APP_VERSION);
      window.location.reload(true);
      return;
    }
    localStorage.setItem('caza_app_v', APP_VERSION);
  } catch(e) { /* nada */ }
})();

/* ══════════════════════════════════════════════════════════════
   ESTADO GLOBAL
   ══════════════════════════════════════════════════════════════ */
const App = {
  user:        null,   // Firebase User
  profile:     null,   // Firestore user doc
  currentView: null,
  unsubscribers: [],   // Firestore listeners para limpiar al navegar
  navStack:    []      // Para el botón atrás
};

/* ══════════════════════════════════════════════════════════════
   DOM HELPERS
   ══════════════════════════════════════════════════════════════ */
const $   = id  => document.getElementById(id);
const $$  = sel => document.querySelectorAll(sel);
const el  = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls)  e.className   = cls;
  if (html) e.innerHTML   = html;
  return e;
};

/* ══════════════════════════════════════════════════════════════
   UI HELPERS: Toast, Modal, Loading
   ══════════════════════════════════════════════════════════════ */
let _toastTimer;
function toast(msg, type = 'info') {
  const t  = $('toast');
  t.textContent = msg;
  t.className   = `toast show toast-${type}`;
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => { t.className = 'toast'; }, 3400);
}

function openModal(html, { onClose } = {}) {
  const overlay = $('modal-overlay');
  const content = $('modal-content');
  content.innerHTML = `<div class="modal-handle"></div>${html}`;
  overlay.classList.remove('hidden');
  // Cerrar al hacer clic en el overlay (no en el contenido)
  overlay.onclick = e => { if (e.target === overlay) closeModal(onClose); };
}

function closeModal(cb) {
  $('modal-overlay').classList.add('hidden');
  if (typeof cb === 'function') cb();
}

function setLoading(show, text = 'Cargando...') {
  const overlay = $('loading-overlay');
  if (!overlay) return;
  const textEl = overlay.querySelector('.spinner-text');
  if (textEl) textEl.textContent = text;
  overlay.classList.toggle('hidden', !show);
}

/* ══════════════════════════════════════════════════════════════
   UTILS
   ══════════════════════════════════════════════════════════════ */
function formatDate(ts) {
  if (!ts) return '—';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleDateString('es-ES', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
}

function formatDateShort(ts) {
  if (!ts) return '—';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleDateString('es-ES', { day:'2-digit', month:'2-digit', year:'numeric' });
}

function estadoBadge(estado) {
  const map = {
    abierta:          '<span class="badge badge-success">✓ Inscripciones abiertas</span>',
    cerrada:          '<span class="badge badge-warning">🔒 Cerrada</span>',
    sorteo_realizado: '<span class="badge badge-gold">🎯 Sorteo realizado</span>',
    finalizada:       '<span class="badge badge-muted">✓ Finalizada</span>'
  };
  return map[estado] || `<span class="badge badge-muted">${estado}</span>`;
}

function rolLabel(role) {
  const map = { cazador:'Cazador', jefe_cuadrilla:'Jefe de Cuadrilla', admin:'Administrador' };
  return map[role] || role;
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function clearListeners() {
  App.unsubscribers.forEach(fn => { try { fn(); } catch(e) {} });
  App.unsubscribers = [];
}

function navigate(view, params = {}, pushStack = true) {
  clearListeners();
  // Destruir mapas activos
  Object.keys(Maps._instances).forEach(k => Maps.destroy(k));

  if (pushStack && App.currentView) {
    App.navStack.push({ view: App.currentView, params: App.currentParams || {} });
  }

  App.currentView   = view;
  App.currentParams = params;

  // Botón atrás
  const btnBack = $('app-header').querySelector('.btn-back');
  if (App.navStack.length > 0) {
    btnBack?.classList.remove('hidden');
  } else {
    btnBack?.classList.add('hidden');
  }

  // Tab bar
  renderTabBar(App.profile?.role);

  // Ejecutar la view
  const viewFn = VIEWS[view];
  if (viewFn) {
    viewFn(params).catch(err => {
      console.error('[View error]', err);
      toast('Error cargando la pantalla: ' + err.message, 'danger');
    });
  } else {
    console.warn('Vista no encontrada:', view);
  }
}

function goBack() {
  if (App.navStack.length > 0) {
    const prev = App.navStack.pop();
    navigate(prev.view, prev.params, false);
  }
}

function setContent(html) {
  const main = $('app-main');
  main.innerHTML = html;
  main.classList.add('view-enter');
  void main.offsetWidth; // reflow
}

function setTitle(title) {
  $('header-title').textContent = title;
}

/* ══════════════════════════════════════════════════════════════
   TAB BAR
   ══════════════════════════════════════════════════════════════ */
function renderTabBar(role) {
  const bar = $('tab-bar');
  if (!role) { bar.innerHTML = ''; return; }

  const tabs = {
    cazador: [
      { view:'cazador_inicio',    icon:'📅',  label:'Jornadas'  },
      { view:'cazador_mi_puesto', icon:'🎯',  label:'Mi Puesto' },
      { view:'perfil',            icon:'👤',  label:'Perfil'    }
    ],
    jefe_cuadrilla: [
      { view:'jefe_jornadas',       icon:'📅',  label:'Jornadas'   },
      { view:'jefe_montes',         icon:'⛰',   label:'Montes'     },
      { view:'jefe_puestos_lista',  icon:'🎯',  label:'Puestos'    },
      { view:'jefe_mi_cuadrilla',   icon:'👥',  label:'Cuadrilla'  },
      { view:'perfil',              icon:'👤',  label:'Perfil'     }
    ],
    admin: [
      { view:'admin_usuarios',        icon:'👥',  label:'Usuarios'   },
      { view:'admin_cuadrillas',      icon:'🎯',  label:'Cuadrillas' },
      { view:'admin_montes',          icon:'⛰',   label:'Montes'     },
      { view:'jefe_puestos_lista',    icon:'📍',  label:'Puestos'    },
      { view:'perfil',                icon:'⚙️',  label:'Config'     }
    ]
  };

  const list = tabs[role] || tabs.cazador;
  bar.innerHTML = list.map(t => `
    <div class="tab-item ${App.currentView === t.view ? 'active' : ''}"
         onclick="navigate('${t.view}')">
      <span class="tab-icon">${t.icon}</span>
      <span>${t.label}</span>
    </div>`).join('');
}

/* ══════════════════════════════════════════════════════════════
   ╔════════════════════════════════╗
   ║  VISTAS — CAZADOR              ║
   ╚════════════════════════════════╝
   ══════════════════════════════════════════════════════════════ */

async function viewCazadorInicio() {
  setTitle('CazaAPP');
  setContent(`
    <div class="view-container">
      <div id="jornadas-list">
        <div class="empty-state"><div class="spinner-sm spinner"></div></div>
      </div>
    </div>`);

  const renderList = async (jornadas) => {
    const list = $('jornadas-list');
    if (!list) return;

    if (!jornadas.length) {
      list.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🌲</div>
          <div class="empty-title">No hay jornadas abiertas</div>
          <div class="empty-text">El jefe de cuadrilla publicará las próximas fechas aquí</div>
        </div>`;
      return;
    }

    const uid       = App.user.uid;
    const inscSnapPromises = jornadas.map(j => DB.getInscripcionForUser(j.id, uid));
    const inscripciones    = await Promise.all(inscSnapPromises);

    list.innerHTML = jornadas.map((j, i) => {
      const insc = inscripciones[i];
      return `
      <div class="jornada-card">
        <div class="jornada-card-header" onclick="navigate('cazador_jornada_detalle', {jornadaId:'${j.id}'})">
          <div>
            <div class="jornada-date">📅 ${formatDate(j.fecha)}</div>
            <div class="jornada-monte">⛰ ${j.monteNombre || 'Monte no especificado'}</div>
          </div>
          ${estadoBadge(j.estado)}
        </div>
        <div class="jornada-card-body">
          ${j.puntoEncuentroDesc ? `<p style="font-size:.85rem;color:var(--text-2);margin-bottom:var(--md)">📍 ${j.puntoEncuentroDesc}</p>` : ''}
          ${insc
            ? `<div class="inscripcion-confirmed">
                <div class="check-icon">✅</div>
                <h3>Estás inscrito</h3>
                ${j.estado === 'sorteo_realizado'
                  ? `<button class="btn btn-primary btn-sm mt-sm" onclick="navigate('cazador_mi_puesto')">Ver mi puesto 🎯</button>`
                  : '<p style="font-size:.8rem;color:var(--success);margin-top:6px">Pendiente del sorteo</p>'}
              </div>`
            : j.estado === 'abierta'
              ? `<button class="btn btn-primary btn-block" onclick="showInscripcionModal('${j.id}','${j.monteNombre || ''}')">
                   📝 Inscribirme en esta jornada
                 </button>`
              : `<div class="info-box">ℹ️ Las inscripciones están cerradas</div>`
          }
          ${j.puntoEncuentroLat ? `
            <button class="btn btn-ghost btn-sm mt-sm" onclick="navigate('cazador_navegar_encuentro',{lat:${j.puntoEncuentroLat},lng:${j.puntoEncuentroLng},nombre:'Punto de encuentro'})">
              🗺 Ver punto de encuentro
            </button>` : ''}
        </div>
      </div>`;
    }).join('');
  };

  // Listener tiempo real
  const unsub = DB.listenToActiveJornadas(jornadas => renderList(jornadas));
  App.unsubscribers.push(unsub);
}

/* ─── Modal inscripción ─────────────────────────────────────── */
async function showInscripcionModal(jornadaId, monteNombre) {
  openModal(`
    <div class="modal-title">📝 Inscripción</div>
    <p style="font-size:.85rem;color:var(--text-2);margin-bottom:var(--lg);text-align:center">
      ⛰ ${monteNombre}
    </p>
    <div class="form-group">
      <label class="form-label">Tipo de arma</label>
      <select id="ins-arma" class="form-select">
        <option value="rifle">Rifle</option>
        <option value="escopeta">Escopeta</option>
        <option value="arco">Arco</option>
        <option value="otra">Otra</option>
      </select>
    </div>
    <div class="form-group">
      <label class="form-label">Nº Licencia de caza</label>
      <input id="ins-licencia" class="form-input" type="text" placeholder="Número de licencia"
             value="${App.profile?.licencia || ''}">
    </div>
    <div class="toggle-wrap">
      <span class="toggle-label">¿Traes perros?</span>
      <label class="toggle">
        <input type="checkbox" id="ins-perros" onchange="document.getElementById('perros-count').classList.toggle('hidden',!this.checked)">
        <span class="toggle-slider"></span>
      </label>
    </div>
    <div id="perros-count" class="form-group hidden">
      <label class="form-label">Número de perros</label>
      <input id="ins-num-perros" class="form-input" type="number" min="1" max="10" value="1">
    </div>
    <div class="form-group">
      <label class="form-label">Notas adicionales</label>
      <textarea id="ins-notas" class="form-textarea" placeholder="Cualquier información relevante..."></textarea>
    </div>
    <div class="modal-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-primary" id="btn-inscribirse" onclick="submitInscripcion('${jornadaId}')">Confirmar inscripción</button>
    </div>`);
}

window.showInscripcionModal = showInscripcionModal;

async function submitInscripcion(jornadaId) {
  const btn = $('btn-inscribirse');
  btn.classList.add('btn-loading');
  btn.disabled = true;

  try {
    const arma       = $('ins-arma').value;
    const licencia   = $('ins-licencia').value.trim();
    const traPerros  = $('ins-perros').checked;
    const numPerros  = traPerros ? parseInt($('ins-num-perros').value) : 0;
    const notas      = $('ins-notas').value.trim();

    await DB.createInscripcion({
      jornadaId,
      cazadorId:    App.user.uid,
      cazadorNombre: App.profile.nombre,
      cazadorEmail:  App.profile.email,
      cazadorTel:    App.profile.telefono || '',
      arma,
      licencia,
      traPerros,
      numPerros,
      notas
    });

    closeModal();
    toast('¡Inscripción confirmada! Estarás en el sorteo 🎯', 'success');
  } catch(e) {
    toast(e.message, 'danger');
    btn.classList.remove('btn-loading');
    btn.disabled = false;
  }
}

window.submitInscripcion = submitInscripcion;

/* ─── Vista: Detalle jornada (cazador) ─────────────────────── */
async function viewCazadorJornadaDetalle({ jornadaId }) {
  setLoading(true);
  const jornada = await DB.getJornada(jornadaId);
  setLoading(false);
  if (!jornada) { toast('Jornada no encontrada', 'danger'); return; }

  setTitle(formatDateShort(jornada.fecha));
  setContent(`
    <div class="view-container">
      <div class="card card-hero mb-md">
        <div style="font-family:var(--font-display);font-size:1.2rem;color:var(--accent)">${formatDate(jornada.fecha)}</div>
        <div style="font-size:.85rem;color:var(--text-3);margin-top:4px">⛰ ${jornada.monteNombre || '—'}</div>
        <div style="margin-top:var(--md)">${estadoBadge(jornada.estado)}</div>
      </div>
      ${jornada.descripcion ? `<div class="card mb-md"><p style="font-size:.9rem;color:var(--text-2)">${jornada.descripcion}</p></div>` : ''}
      ${jornada.puntoEncuentroDesc || jornada.puntoEncuentroLat ? `
        <div class="card mb-md">
          <div style="font-weight:600;color:var(--accent);margin-bottom:var(--sm)">📍 Punto de encuentro</div>
          ${jornada.puntoEncuentroDesc ? `<p style="font-size:.88rem;color:var(--text-2);margin-bottom:var(--sm)">${jornada.puntoEncuentroDesc}</p>` : ''}
          ${jornada.puntoEncuentroLat ? `
            <div class="coords-display"><span class="coords-icon">📌</span>${jornada.puntoEncuentroLat.toFixed(5)}, ${jornada.puntoEncuentroLng.toFixed(5)}</div>
            <button class="btn btn-outline btn-block" onclick="navigate('cazador_navegar_encuentro',{lat:${jornada.puntoEncuentroLat},lng:${jornada.puntoEncuentroLng},nombre:'Punto de encuentro'})">
              🗺 Ver en mapa
            </button>` : ''}
        </div>` : ''}
    </div>`);
}

/* ─── Vista: Mi puesto asignado ─────────────────────────────── */
async function viewCazadorMiPuesto() {
  setTitle('Mi Puesto');
  setContent(`
    <div class="view-container">
      <div id="puesto-content">
        <div class="empty-state"><div class="spinner"></div></div>
      </div>
    </div>`);

  const uid = App.user.uid;
  let jornadas;
  try {
    jornadas = await DB.getActiveJornadas();
  } catch (err) {
    const container = $('puesto-content');
    if (container) container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">⚠️</div>
        <div class="empty-title">Error al cargar</div>
        <div class="empty-text">No se pudieron obtener los datos. Comprueba tu conexión e inténtalo de nuevo.</div>
      </div>`;
    return;
  }

  // Buscar la jornada con sorteo realizado más reciente
  const jornadaConSorteo = jornadas.find(j => j.estado === 'sorteo_realizado');

  const container = $('puesto-content');
  if (!container) return;

  if (!jornadaConSorteo) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">⏳</div>
        <div class="empty-title">Sorteo pendiente</div>
        <div class="empty-text">El jefe de cuadrilla realizará el sorteo antes de la jornada. Inscríbete primero si aún no lo has hecho.</div>
      </div>`;
    return;
  }

  const asignacion = await DB.getMiAsignacion(jornadaConSorteo.id, uid);

  if (!asignacion) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📋</div>
        <div class="empty-title">No estás en el sorteo</div>
        <div class="empty-text">No apareces en el sorteo de la jornada activa. Comprueba si estás inscrito.</div>
      </div>`;
    return;
  }

  const { puestoNumero, puestoNombre, puestoDescripcion, puestoUbicacion, monteNombre } = asignacion;

  container.innerHTML = `
    <div class="mi-puesto-hero">
      <div class="mi-puesto-num">${puestoNumero}</div>
      <div class="mi-puesto-nombre">${puestoNombre}</div>
      <div class="mi-puesto-monte">⛰ ${monteNombre || '—'} · ${formatDateShort(jornadaConSorteo.fecha)}</div>
      ${puestoDescripcion ? `<div class="mi-puesto-desc">${puestoDescripcion}</div>` : ''}
    </div>

    ${puestoUbicacion ? `
      <div id="map-mi-puesto" class="map-container" style="height:260px"></div>
      <div id="dist-badge" class="distance-badge hidden">📏 Calculando distancia...</div>

      <div style="display:flex;gap:var(--sm);margin-top:var(--md)">
        <button class="btn btn-primary" style="flex:1" onclick="navegarAlPuesto(${puestoUbicacion.lat},${puestoUbicacion.lng},'${puestoNombre}')">
          🧭 LLÉVAME AL PUESTO
        </button>
        <button class="btn btn-secondary" onclick="abrirEnGoogleMaps(${puestoUbicacion.lat},${puestoUbicacion.lng})">
          🗺
        </button>
      </div>` : `
      <div class="warning-box">⚠️ Este puesto no tiene coordenadas GPS registradas</div>`}`;

  // Inicializar mapa si hay coordenadas
  if (puestoUbicacion) {
    setTimeout(async () => {
      const map = Maps.init('map-mi-puesto', {
        lat:  puestoUbicacion.lat,
        lng:  puestoUbicacion.lng,
        zoom: 15,
        tile: 'topo',
        interactive: true,
        layerControl: true
      });

      Maps.createPuestoMarker(
        puestoUbicacion.lat, puestoUbicacion.lng,
        puestoNumero, puestoNombre, '#c9a227'
      ).addTo(map).openPopup();

      // Obtener posición y mostrar distancia
      try {
        const pos   = await Maps.getCurrentPosition();
        const distM = Maps.distance(pos.lat, pos.lng, puestoUbicacion.lat, puestoUbicacion.lng);
        const bdg    = $('dist-badge');
        if (bdg) {
          bdg.textContent = `📏 Tu distancia al puesto: ${Maps.formatDistance(distM)}`;
          bdg.classList.remove('hidden');
        }
        Maps.updateUserPosition('map-mi-puesto', pos.lat, pos.lng, pos.accuracy);
        Maps.drawRoute('map-mi-puesto', pos.lat, pos.lng, puestoUbicacion.lat, puestoUbicacion.lng);

        // Seguimiento GPS en tiempo real
        Maps.startWatch('map-mi-puesto', p => {
          Maps.updateUserPosition('map-mi-puesto', p.lat, p.lng, p.accuracy);
          const d = Maps.distance(p.lat, p.lng, puestoUbicacion.lat, puestoUbicacion.lng);
          const b = $('dist-badge');
          if (b) b.textContent = `📏 Distancia al puesto: ${Maps.formatDistance(d)}`;
        });
      } catch(e) {
        /* GPS no disponible, no es crítico */
      }
    }, 150);
  }
}

window.navegarAlPuesto = function(lat, lng, nombre) {
  navigate('cazador_navegar', { lat, lng, nombre });
};
window.abrirEnGoogleMaps = function(lat, lng) {
  Maps.openNativeNav(lat, lng);
};

/* ─── Vista: Navegación GPS en pantalla completa ─────────────── */
async function viewCazadorNavegar({ lat, lng, nombre }) {
  setTitle(`Navegando → ${nombre}`);
  setContent(`
    <div style="height:100%;display:flex;flex-direction:column;">
      <div id="nav-map" class="map-container" style="flex:1;border-radius:0;border:none;position:relative;">
      </div>
      <div style="padding:var(--md);background:var(--surface);">
        <div class="gps-bar">
          <div class="gps-dot searching" id="nav-gps-dot"></div>
          <div class="gps-text" id="nav-gps-text">Obteniendo GPS...</div>
          <div class="gps-coords" id="nav-coords"></div>
        </div>
        <div id="nav-dist" class="distance-badge" style="display:none"></div>
        <button class="btn btn-primary btn-block mt-sm"
                onclick="Maps.openNativeNav(${lat},${lng})">
          🗺 Abrir en Google Maps / Apple Maps
        </button>
      </div>
    </div>`);

  setTimeout(async () => {
    const map = Maps.init('nav-map', {
      lat, lng, zoom: 16, tile: 'topo', interactive: true, layerControl: true
    });

    // Marcador del destino
    Maps.createPuestoMarker(lat, lng, '🎯', nombre, '#c9a227').addTo(map).openPopup();

    const dot   = $('nav-gps-dot');
    const txt   = $('nav-gps-text');
    const crds  = $('nav-coords');
    const distEl = $('nav-dist');

    const updatePos = (pos) => {
      dot.className = 'gps-dot';
      txt.textContent = `GPS activo · Precisión ±${pos.accuracy}m`;
      crds.textContent = `${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`;
      Maps.updateUserPosition('nav-map', pos.lat, pos.lng, pos.accuracy);
      Maps.drawRoute('nav-map', pos.lat, pos.lng, lat, lng);
      const d = Maps.distance(pos.lat, pos.lng, lat, lng);
      if (distEl) { distEl.style.display='inline-flex'; distEl.textContent = `📏 ${Maps.formatDistance(d)} al destino`; }
    };

    try {
      const pos = await Maps.getCurrentPosition();
      updatePos(pos);
    } catch(e) {
      dot.className = 'gps-dot error';
      txt.textContent = e.message;
    }

    Maps.startWatch('nav-map', updatePos);
    App.unsubscribers.push(() => Maps.stopWatch('nav-map'));
  }, 150);
}

/* ─── Vista: Navegar a punto de encuentro ─────────────────────── */
async function viewCazadorNavegarEncuentro({ lat, lng, nombre }) {
  return viewCazadorNavegar({ lat, lng, nombre: nombre || 'Punto de encuentro' });
}

/* ══════════════════════════════════════════════════════════════
   ╔════════════════════════════════╗
   ║  VISTAS — JEFE DE CUADRILLA    ║
   ╚════════════════════════════════╝
   ══════════════════════════════════════════════════════════════ */

/* ─── Vista: Lista de Jornadas ──────────────────────────────── */
async function viewJefeJornadas() {
  setTitle('Jornadas de Caza');
  setContent(`
    <div class="view-container">
      <div id="jornadas-jefe-list">
        <div class="empty-state"><div class="spinner"></div></div>
      </div>
    </div>
    <button class="fab" onclick="navigate('jefe_nueva_jornada')">＋</button>`);

  const unsub = DB.listenToAllJornadas(jornadas => {
    const list = $('jornadas-jefe-list');
    if (!list) return;
    if (!jornadas.length) {
      list.innerHTML = `<div class="empty-state">
        <div class="empty-icon">📅</div>
        <div class="empty-title">Sin jornadas</div>
        <div class="empty-text">Pulsa el + para crear la primera jornada</div></div>`;
      return;
    }
    list.innerHTML = jornadas.map(j => `
      <div class="list-item" onclick="navigate('jefe_jornada_detalle',{jornadaId:'${j.id}'})">
        <div class="list-item-icon">📅</div>
        <div class="list-item-body">
          <div class="list-item-title">${formatDateShort(j.fecha)} — ${j.monteNombre || 'Sin monte'}</div>
          <div class="list-item-sub">${estadoBadge(j.estado)}</div>
        </div>
        <div class="list-item-arrow">›</div>
      </div>`).join('');
  });
  App.unsubscribers.push(unsub);
}

/* ─── Vista: Nueva Jornada ──────────────────────────────────── */
async function viewJefeNuevaJornada() {
  setTitle('Nueva Jornada');
  setLoading(true);
  const montes = await DB.getAllMontes();
  setLoading(false);

  if (!montes.length) {
    setContent(`
      <div class="view-container">
        <div class="warning-box">⚠️ Primero debes crear al menos un Monte con puestos de caza antes de crear jornadas.</div>
        <button class="btn btn-primary btn-block" onclick="navigate('jefe_nuevo_monte')">Crear Monte ahora</button>
      </div>`);
    return;
  }

  // Estado temporal del picker
  window._jornadaForm = { lat: null, lng: null };

  setContent(`
    <div class="view-container">
      <div class="form-group">
        <label class="form-label">Monte</label>
        <select id="jf-monte" class="form-select" onchange="onJornadaMonteChange(this.value)">
          <option value="">— Selecciona un monte —</option>
          ${montes.map(m => `<option value="${m.id}" data-nombre="${m.nombre}">${m.nombre}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Fecha de caza</label>
        <input id="jf-fecha" class="form-input" type="date">
      </div>
      <div class="form-group">
        <label class="form-label">Descripción / Instrucciones</label>
        <textarea id="jf-desc" class="form-textarea" placeholder="Información para los cazadores..."></textarea>
      </div>

      <div class="divider"></div>
      <div style="font-weight:600;color:var(--text-2);margin-bottom:var(--md)">📍 Punto de encuentro</div>
      <div class="form-group">
        <label class="form-label">Descripción del lugar</label>
        <input id="jf-enc-desc" class="form-input" type="text" placeholder="Ej: Aparcamiento junto a la ermita">
      </div>
      <div class="form-group">
        <label class="form-label">Coordenadas GPS</label>
        <div class="coords-display" id="jf-enc-coords"><span class="coords-icon">📌</span>Sin coordenadas</div>
        <button class="btn btn-secondary btn-sm" onclick="captureJornadaGPS()">📡 Usar GPS actual</button>
      </div>
      <div class="form-group">
        <label class="form-label">🔍 Buscar dirección en el mapa</label>
        <div style="position:relative">
          <input id="jf-search" class="form-input" type="text" placeholder="Escribe una calle, pueblo..."
            oninput="buscarDireccionJornada()" autocomplete="off">
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">O selecciona en el mapa</label>
        <div id="jf-map" class="map-container" style="height:240px"></div>
      </div>

      <div class="modal-actions mt-lg">
        <button class="btn btn-ghost" onclick="goBack()">Cancelar</button>
        <button class="btn btn-primary" id="btn-crear-jornada" onclick="submitNuevaJornada()">Crear Jornada</button>
      </div>
    </div>`);

  // Mapa picker
  setTimeout(() => {
    const map = Maps.init('jf-map', { lat:40.4168, lng:-3.7038, zoom:10, tile:'topo', interactive:true, layerControl:false });
    Maps.setupPicker('jf-map', null, null, pos => {
      window._jornadaForm = { lat: pos.lat, lng: pos.lng };
      const el = $('jf-enc-coords');
      if (el) el.innerHTML = `<span class="coords-icon">📌</span>${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`;
    });
  }, 150);
}

window.onJornadaMonteChange = function(monteId) {};

window.captureJornadaGPS = async function() {
  const btn = document.querySelector('[onclick="captureJornadaGPS()"]');
  if (btn) { btn.textContent = '⌛ Obteniendo...'; btn.disabled = true; }
  try {
    const pos = await Maps.getCurrentPosition();
    window._jornadaForm = { lat: pos.lat, lng: pos.lng };
    const el = $('jf-enc-coords');
    if (el) el.innerHTML = `<span class="coords-icon">📌</span>${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)} (±${pos.accuracy}m)`;
    toast(`GPS capturado 📡 precisión ±${pos.accuracy}m`, 'success');
    // Mover el picker del mapa
    const map = Maps.get('jf-map');
    if (map) map.setView([pos.lat, pos.lng], 16);
  } catch(e) {
    toast(e.message, 'danger');
  } finally {
    if (btn) { btn.textContent = '📡 Usar GPS actual'; btn.disabled = false; }
  }
};

window.submitNuevaJornada = async function() {
  const btn = $('btn-crear-jornada');
  btn.classList.add('btn-loading'); btn.disabled = true;

  const monteSelect = $('jf-monte');
  const monteId     = monteSelect.value;
  const monteNombre = monteSelect.selectedOptions[0]?.dataset.nombre || '';
  const fecha       = $('jf-fecha').value;
  const desc        = $('jf-desc').value.trim();
  const encDesc     = $('jf-enc-desc').value.trim();
  const { lat, lng } = window._jornadaForm;

  if (!monteId) { toast('Selecciona un monte', 'warning'); btn.classList.remove('btn-loading'); btn.disabled=false; return; }
  if (!fecha)   { toast('Selecciona una fecha', 'warning'); btn.classList.remove('btn-loading'); btn.disabled=false; return; }

  try {
    await DB.createJornada({
      monteId,
      monteNombre,
      fecha:               firebase.firestore.Timestamp.fromDate(new Date(fecha + 'T12:00:00')),
      descripcion:         desc,
      puntoEncuentroDesc:  encDesc,
      puntoEncuentroLat:   lat || null,
      puntoEncuentroLng:   lng || null
    });
    toast('¡Jornada creada! 📅', 'success');
    navigate('jefe_jornadas');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
    btn.classList.remove('btn-loading'); btn.disabled = false;
  }
};

/* ─── Vista: Detalle Jornada (Jefe) ─────────────────────────── */
async function viewJefeJornadaDetalle({ jornadaId }) {
  setLoading(true);
  const [jornada, inscripciones] = await Promise.all([
    DB.getJornada(jornadaId),
    DB.getInscripcionesForJornada(jornadaId)
  ]);
  setLoading(false);

  if (!jornada) { toast('Jornada no encontrada', 'danger'); return; }

  let puestosActivos = [];
  if (jornada.monteId) {
    const todos = await DB.getPuestosForMonte(jornada.monteId);
    puestosActivos = todos.filter(p => p.activo);
  }

  const sorteo = await DB.getSorteoForJornada(jornadaId);

  setTitle(formatDateShort(jornada.fecha));
  setContent(`
    <div class="view-container">
      ${estadoBadge(jornada.estado)}

      <div class="stats-grid mt-md">
        <div class="stat-card accent-border">
          <div class="stat-num">${inscripciones.length}</div>
          <div class="stat-label">Cazadores inscritos</div>
        </div>
        <div class="stat-card ${inscripciones.length === puestosActivos.length ? 'accent-border' : ''}">
          <div class="stat-num">${puestosActivos.length}</div>
          <div class="stat-label">Puestos activos</div>
        </div>
      </div>

      ${inscripciones.length !== puestosActivos.length && jornada.estado !== 'sorteo_realizado'
        ? `<div class="${inscripciones.length > puestosActivos.length ? 'error-box' : 'warning-box'}">
            ${inscripciones.length > puestosActivos.length
              ? `⚠️ Faltan ${inscripciones.length - puestosActivos.length} puestos activos`
              : `ℹ️ Sobran ${puestosActivos.length - inscripciones.length} puestos activos`}
           </div>` : ''}

      <!-- Control de estado -->
      ${jornada.estado !== 'sorteo_realizado' && jornada.estado !== 'finalizada' ? `
      <div class="card mb-md">
        <div style="font-weight:600;color:var(--text-2);margin-bottom:var(--sm)">Estado de la jornada</div>
        <div style="display:flex;gap:var(--sm);flex-wrap:wrap">
          <button class="btn btn-sm ${jornada.estado==='abierta'?'btn-success':'btn-ghost'}"
            onclick="cambiarEstadoJornada('${jornadaId}','abierta')">✓ Abierta</button>
          <button class="btn btn-sm ${jornada.estado==='cerrada'?'btn-warning':'btn-ghost'}"
            onclick="cambiarEstadoJornada('${jornadaId}','cerrada')">🔒 Cerrar inscripciones</button>
        </div>
      </div>` : ''}

      <!-- Sorteo -->
      ${jornada.estado === 'finalizada'
        ? `<button class="btn btn-outline btn-block mb-md" onclick="navigate('jefe_sorteo',{jornadaId:'${jornadaId}'})">
             🎯 Ver resultados del sorteo
           </button>`
        : jornada.estado !== 'sorteo_realizado'
          ? `<button class="btn btn-primary btn-block mb-md"
              ${inscripciones.length === 0 || puestosActivos.length === 0 || inscripciones.length > puestosActivos.length ? 'disabled' : ''}
              onclick="navigate('jefe_sorteo',{jornadaId:'${jornadaId}'})">
             🎲 Realizar Sorteo de Puestos
           </button>`
          : `<button class="btn btn-outline btn-block mb-md" onclick="navigate('jefe_sorteo',{jornadaId:'${jornadaId}'})">
             🎯 Ver resultados del sorteo
           </button>`}

      <!-- Inscripciones -->
      <div class="section-header">
        <div class="section-title">Cazadores inscritos</div>
      </div>
      ${inscripciones.length
        ? inscripciones.map(ins => `
          <div class="list-item" style="cursor:default">
            <div class="user-avatar">${ins.cazadorNombre.charAt(0).toUpperCase()}</div>
            <div class="list-item-body">
              <div class="list-item-title">${ins.cazadorNombre}</div>
              <div class="list-item-sub">${ins.arma || '—'} · ${ins.traPerros ? `🐕 ${ins.numPerros} perro${ins.numPerros>1?'s':''}` : 'Sin perros'}</div>
            </div>
            ${jornada.estado !== 'finalizada' ? `<button class="btn btn-ghost btn-sm" onclick="eliminarInscripcion('${ins.id}','${jornadaId}')">✕</button>` : ''}
          </div>`).join('')
        : '<div class="empty-state"><div class="empty-icon">📋</div><div class="empty-text">Ningún cazador inscrito aún</div></div>'}

      <!-- Puestos activos para esta jornada -->
      <div class="section-header mt-md">
        <div class="section-title">Puestos activos</div>
        <button class="btn btn-sm btn-ghost" onclick="navigate('jefe_monte_detalle',{monteId:'${jornada.monteId}'})">Gestionar</button>
      </div>
      <div id="puestos-toggle-list">Cargando...</div>

      ${jornada.estado !== 'finalizada' ? `
      <div class="divider"></div>
      <button class="btn btn-danger btn-block btn-sm" onclick="finalizarJornada('${jornadaId}')">Finalizar jornada</button>` : ''}
    </div>`);

  // Cargar puestos con toggle
  if (jornada.monteId) {
    const todos = await DB.getPuestosForMonte(jornada.monteId);
    const container = $('puestos-toggle-list');
    if (container && todos.length) {
      container.innerHTML = todos.map(p => `
        <div class="puesto-toggle-item">
          <div class="puesto-toggle-info">
            <div class="puesto-num-badge">${p.numero}</div>
            <span class="puesto-toggle-name">${p.nombre}</span>
          </div>
          <label class="toggle">
            <input type="checkbox" ${p.activo ? 'checked' : ''}
              onchange="DB.togglePuesto('${jornada.monteId}','${p.id}',this.checked).then(()=>toast(this.checked?'Puesto activado':'Puesto desactivado'))">
            <span class="toggle-slider"></span>
          </label>
        </div>`).join('');
    } else if (container) {
      container.innerHTML = '<div class="empty-state"><div class="empty-text">No hay puestos en este monte</div></div>';
    }
  }
}

window.cambiarEstadoJornada = async function(jornadaId, estado) {
  await DB.setJornadaEstado(jornadaId, estado);
  toast('Estado actualizado', 'success');
  navigate('jefe_jornada_detalle', { jornadaId }, false);
};

window.eliminarInscripcion = async function(inscripcionId, jornadaId) {
  if (!confirm('¿Eliminar la inscripción de este cazador?')) return;
  await DB.deleteInscripcion(inscripcionId);
  toast('Inscripción eliminada', 'success');
  navigate('jefe_jornada_detalle', { jornadaId }, false);
};

window.finalizarJornada = async function(jornadaId) {
  if (!confirm('¿Marcar esta jornada como finalizada?')) return;
  await DB.setJornadaEstado(jornadaId, 'finalizada');
  toast('Jornada finalizada', 'success');
  navigate('jefe_jornadas');
};

/* ─── Vista: SORTEO ─────────────────────────────────────────── */
async function viewJefeSorteo({ jornadaId }) {
  setTitle('Sorteo de Puestos');
  setLoading(true);
  const [jornada, inscripciones, sorteoExistente] = await Promise.all([
    DB.getJornada(jornadaId),
    DB.getInscripcionesForJornada(jornadaId),
    DB.getSorteoForJornada(jornadaId)
  ]);

  let puestosActivos = [];
  if (jornada?.monteId) {
    const todos = await DB.getPuestosForMonte(jornada.monteId);
    puestosActivos = todos.filter(p => p.activo);
  }
  setLoading(false);

  // Si la jornada está finalizada: solo ver resultados, nunca sortear
  if (jornada?.estado === 'finalizada') {
    if (sorteoExistente) {
      renderSorteoResultados(sorteoExistente.asignaciones, formatDate(jornada?.fecha));
    } else {
      setContent(`
        <div class="view-container">
          <div class="empty-state">
            <div class="empty-icon">🔒</div>
            <div class="empty-title">Jornada finalizada</div>
            <div class="empty-text">Esta jornada está cerrada y no se puede sortear.</div>
          </div>
          <button class="btn btn-ghost btn-block" onclick="goBack()">← Volver</button>
        </div>`);
    }
    return;
  }

  // Si ya existe sorteo → mostrar resultados
  if (sorteoExistente) {
    renderSorteoResultados(sorteoExistente.asignaciones, formatDate(jornada?.fecha));
    return;
  }

  // Validaciones
  const errores = [];
  if (inscripciones.length === 0)   errores.push('No hay cazadores inscritos');
  if (puestosActivos.length === 0)  errores.push('No hay puestos activos');
  if (inscripciones.length > puestosActivos.length)
    errores.push(`Faltan ${inscripciones.length - puestosActivos.length} puestos (hay ${inscripciones.length} cazadores y solo ${puestosActivos.length} puestos activos)`);

  if (errores.length) {
    setContent(`
      <div class="view-container">
        ${errores.map(e => `<div class="error-box">❌ ${e}</div>`).join('')}
        <button class="btn btn-secondary btn-block" onclick="goBack()">Volver</button>
      </div>`);
    return;
  }

  const avisoSobra = puestosActivos.length > inscripciones.length
    ? `<div class="warning-box">⚠️ Hay ${puestosActivos.length - inscripciones.length} puestos de sobra. Solo se asignarán ${inscripciones.length}.</div>`
    : '';

  setContent(`
    <div class="view-container">
      <div class="sorteo-header">
        <div class="trophy">🎲</div>
        <h2>${formatDate(jornada?.fecha)}</h2>
        <p style="color:var(--text-3);font-size:.85rem;margin-top:4px">⛰ ${jornada?.monteNombre}</p>
      </div>
      ${avisoSobra}
      <div class="stats-grid mb-md">
        <div class="stat-card accent-border">
          <div class="stat-num">${inscripciones.length}</div>
          <div class="stat-label">Cazadores</div>
        </div>
        <div class="stat-card">
          <div class="stat-num">${puestosActivos.length}</div>
          <div class="stat-label">Puestos</div>
        </div>
      </div>
      <div style="font-weight:600;color:var(--text-2);margin-bottom:var(--sm)">Cazadores inscritos:</div>
      ${inscripciones.map(i=>`<div style="padding:6px;font-size:.88rem;color:var(--text-2)">· ${i.cazadorNombre}</div>`).join('')}
      <button class="btn btn-primary btn-block mt-lg" id="btn-sorteo"
              onclick="ejecutarSorteo('${jornadaId}')">
        🎲 REALIZAR SORTEO AHORA
      </button>
    </div>`);
}

async function ejecutarSorteo(jornadaId) {
  // Guardia de seguridad: no sortear si la jornada ya está finalizada
  const jornadaCheck = await DB.getJornada(jornadaId);
  if (!jornadaCheck || jornadaCheck.estado === 'finalizada' || jornadaCheck.estado === 'sorteo_realizado') {
    toast('Esta jornada no permite realizar el sorteo.', 'danger');
    navigate('jefe_jornada_detalle', { jornadaId }, false);
    return;
  }

  const btn = $('btn-sorteo');
  if (btn) btn.disabled = true;

  // Animación del tambor
  const main = $('app-main');
  main.innerHTML = `
    <div class="view-container">
      <div class="sorteo-spinner">
        <div class="sorteo-drum">🎲</div>
        <div style="font-family:var(--font-display);color:var(--accent);font-size:1.2rem">Sorteando puestos...</div>
        <div style="color:var(--text-3);font-size:.85rem">El azar decide</div>
      </div>
    </div>`;

  // Obtener datos frescos
  const [inscripciones, todos] = await Promise.all([
    DB.getInscripcionesForJornada(jornadaId),
    DB.getPuestosForMonte((await DB.getJornada(jornadaId)).monteId)
  ]);
  const jornada      = await DB.getJornada(jornadaId);
  const puestosAct   = todos.filter(p => p.activo);
  const puestosShuffle = shuffle(puestosAct).slice(0, inscripciones.length);

  const asignaciones = inscripciones.map((caz, i) => ({
    cazadorId:      caz.cazadorId,
    cazadorNombre:  caz.cazadorNombre,
    puestoId:       puestosShuffle[i].id,
    puestoNumero:   puestosShuffle[i].numero,
    puestoNombre:   puestosShuffle[i].nombre,
    puestoDescripcion: puestosShuffle[i].descripcion || '',
    puestoUbicacion:   puestosShuffle[i].ubicacion || null,
    monteNombre:    jornada.monteNombre
  }));

  // Guardar en Firestore (2 seg de drama visual)
  await new Promise(r => setTimeout(r, 2200));
  await DB.createSorteo(jornadaId, asignaciones);

  toast('¡Sorteo realizado! 🎯', 'success');
  renderSorteoResultados(asignaciones, formatDate(jornada.fecha));
}

window.ejecutarSorteo = ejecutarSorteo;

function renderSorteoResultados(asignaciones, fechaLabel) {
  const main = $('app-main');
  main.innerHTML = `
    <div class="view-container">
      <div class="sorteo-header">
        <div class="trophy">🏆</div>
        <h2>Resultados del Sorteo</h2>
        <p style="color:var(--text-3);font-size:.85rem;margin-top:4px">${fechaLabel || ''}</p>
      </div>
      <div id="asignaciones-list"></div>
      <button class="btn btn-ghost btn-block mt-lg" onclick="navigate('jefe_jornadas')">← Volver a Jornadas</button>
    </div>`;

  const list = $('asignaciones-list');
  asignaciones.forEach((a, i) => {
    const card = document.createElement('div');
    card.className = 'sorteo-card';
    card.style.animationDelay = `${i * 0.28}s`;
    card.innerHTML = `
      <div class="card-num">${a.puestoNumero}</div>
      <div class="card-info">
        <div class="card-puesto">Puesto ${a.puestoNumero} — ${a.puestoNombre}</div>
        <div class="card-cazador">👤 ${a.cazadorNombre}</div>
      </div>`;
    list.appendChild(card);
  });
}

/* ─── Vista: Lista de Montes (Jefe) ─────────────────────────── */
async function viewJefeMontes() {
  setTitle('Montes de Caza');
  setContent(`
    <div class="view-container">
      <div id="montes-list"><div class="empty-state"><div class="spinner"></div></div></div>
    </div>
    <button class="fab" onclick="navigate('jefe_nuevo_monte')">＋</button>`);

  setLoading(true);
  const montes = await DB.getAllMontes();
  setLoading(false);
  const list = $('montes-list');
  if (!list) return;

  if (!montes.length) {
    list.innerHTML = `<div class="empty-state">
      <div class="empty-icon">⛰</div>
      <div class="empty-title">Sin montes</div>
      <div class="empty-text">Pulsa el + para crear el primer monte de caza</div></div>`;
    return;
  }

  list.innerHTML = montes.map(m => `
    <div class="card mb-sm">
      <div style="display:flex;align-items:center;gap:10px">
        ${m.fotoURL ? `<img src="${m.fotoURL}" style="width:48px;height:48px;border-radius:var(--r-md);object-fit:cover;flex-shrink:0">` : '<div style="width:48px;height:48px;border-radius:var(--r-md);background:var(--surface-2);display:flex;align-items:center;justify-content:center;font-size:1.4rem;flex-shrink:0">⛰</div>'}
        <div style="flex:1;min-width:0" onclick="navigate('jefe_monte_detalle',{monteId:'${m.id}'})">
          <div style="font-weight:700">${m.nombre}</div>
          <div style="font-size:.8rem;color:var(--text-muted)">${m.descripcion ? m.descripcion.slice(0,60) + (m.descripcion.length > 60 ? '…' : '') : 'Sin descripción'}</div>
          <span class="badge ${m.visible !== false ? 'badge-success' : 'badge-muted'}" style="font-size:.66rem;margin-top:4px;display:inline-block">${m.visible !== false ? '🟢 Visible' : '🔴 Oculto'}</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;flex-shrink:0">
          <button class="btn btn-outline" style="font-size:.75rem;padding:4px 10px" onclick="navigate('jefe_monte_detalle',{monteId:'${m.id}'})">Ver ›</button>
          <button class="btn ${m.visible !== false ? 'btn-ghost' : 'btn-outline'}" style="font-size:.72rem;padding:4px 8px" onclick="jefeToggleMonteVisible('${m.id}',${m.visible !== false ? 'false' : 'true'})">${m.visible !== false ? '🔴 Ocultar' : '🟢 Publicar'}</button>
        </div>
      </div>
    </div>`).join('');
}

window.jefeToggleMonteVisible = async function(monteId, visible) {
  try {
    await DB.toggleMonteVisible(monteId, visible);
    const montes = await DB.getAllMontes();
    const list = $('montes-list');
    if (list) {
      list.innerHTML = montes.map(m => `
    <div class="card mb-sm">
      <div style="display:flex;align-items:center;gap:10px">
        ${m.fotoURL ? `<img src="${m.fotoURL}" style="width:48px;height:48px;border-radius:var(--r-md);object-fit:cover;flex-shrink:0">` : '<div style="width:48px;height:48px;border-radius:var(--r-md);background:var(--surface-2);display:flex;align-items:center;justify-content:center;font-size:1.4rem;flex-shrink:0">⛰</div>'}
        <div style="flex:1;min-width:0" onclick="navigate('jefe_monte_detalle',{monteId:'${m.id}'})">
          <div style="font-weight:700">${m.nombre}</div>
          <div style="font-size:.8rem;color:var(--text-muted)">${m.descripcion ? m.descripcion.slice(0,60) + (m.descripcion.length > 60 ? '…' : '') : 'Sin descripción'}</div>
          <span class="badge ${m.visible !== false ? 'badge-success' : 'badge-muted'}" style="font-size:.66rem;margin-top:4px;display:inline-block">${m.visible !== false ? '🟢 Visible' : '🔴 Oculto'}</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;flex-shrink:0">
          <button class="btn btn-outline" style="font-size:.75rem;padding:4px 10px" onclick="navigate('jefe_monte_detalle',{monteId:'${m.id}'})">Ver ›</button>
          <button class="btn ${m.visible !== false ? 'btn-ghost' : 'btn-outline'}" style="font-size:.72rem;padding:4px 8px" onclick="jefeToggleMonteVisible('${m.id}',${m.visible !== false ? 'false' : 'true'})">${m.visible !== false ? '🔴 Ocultar' : '🟢 Publicar'}</button>
        </div>
      </div>
    </div>`).join('');
    }
    toast(visible ? 'Monte publicado 🟢' : 'Monte ocultado 🔴', 'info');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

/* ─── Vista: Crear Monte ─────────────────────────────────────── */
async function viewJefeNuevoMonte() {
  setTitle('Nuevo Monte');
  window._monteForm = { lat: null, lng: null, fotoFile: null };

  setContent(`
    <div class="view-container">
      <div class="form-group">
        <label class="form-label">Nombre del Monte</label>
        <input id="mn-nombre" class="form-input" type="text" placeholder="Ej: Monte de los Olivos">
      </div>
      <div class="form-group">
        <label class="form-label">Descripción</label>
        <textarea id="mn-desc" class="form-textarea" placeholder="Tipo de terreno, vegetación..."></textarea>
      </div>
      <div class="form-group">
        <label class="form-label">Pistas de acceso</label>
        <textarea id="mn-pistas" class="form-textarea" placeholder="Cómo llegar, caminos, puntos de referencia..."></textarea>
      </div>
      <div class="form-group">
        <label class="form-label">Foto del Monte</label>
        <div class="photo-upload" id="mn-foto-wrap">
          <div class="photo-upload-icon">📷</div>
          <div class="photo-upload-text">Añadir foto del monte</div>
        </div>
        <div style="display:flex;gap:8px;margin-top:6px">
          <label class="btn btn-outline" style="flex:1;cursor:pointer;justify-content:center">
            📷 Cámara
            <input type="file" accept="image/*" capture="environment" style="display:none" onchange="previewMonteFoto(this)">
          </label>
          <label class="btn btn-outline" style="flex:1;cursor:pointer;justify-content:center">
            🖼️ Galería
            <input type="file" accept="image/*" style="display:none" onchange="previewMonteFoto(this)">
          </label>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">📍 Punto de Encuentro <small style="color:var(--text-muted)">— lugar donde se reúnen los cazadores</small></label>
        <div class="coords-display" id="mn-coords"><span class="coords-icon">📌</span>Sin coordenadas</div>
        <button class="btn btn-secondary btn-sm" onclick="captureMnGPS()">📡 GPS actual (estoy aquí)</button>
      </div>
      <div class="form-group">
        <label class="form-label">🔍 Buscar dirección en el mapa</label>
        <div style="position:relative">
          <input id="mn-search" class="form-input" type="text" placeholder="Escribe una calle, pueblo..."
            oninput="buscarDireccionMonte()" autocomplete="off">
        </div>
      </div>
      <label class="form-label mt-sm">O selecciona en el mapa</label>
      <div id="mn-map" class="map-container" style="height:220px"></div>

      <div class="modal-actions mt-lg">
        <button class="btn btn-ghost" onclick="goBack()">Cancelar</button>
        <button class="btn btn-primary" id="btn-crear-monte" onclick="submitNuevoMonte()">Crear Monte</button>
      </div>
    </div>`);

  setTimeout(() => {
    Maps.init('mn-map', { lat:40.4168, lng:-3.7038, zoom:8, tile:'topo', interactive:true, layerControl:false });
    Maps.setupPicker('mn-map', null, null, pos => {
      window._monteForm.lat = pos.lat;
      window._monteForm.lng = pos.lng;
      const e = $('mn-coords');
      if (e) e.innerHTML = `<span class="coords-icon">📌</span>${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`;
    });
  }, 150);
}

window.previewMonteFoto = function(input) {
  const file = input.files[0];
  if (!file) return;
  window._monteForm.fotoFile = file;
  const wrap = $('mn-foto-wrap');
  const reader = new FileReader();
  reader.onload = e => {
    wrap.classList.add('has-photo');
    wrap.innerHTML = `<img src="${e.target.result}"><input type="file" accept="image/*" onchange="previewMonteFoto(this)" style="position:absolute;inset:0;opacity:0;cursor:pointer">`;
  };
  reader.readAsDataURL(file);
};

/* ─── Geocodificación de direcciones (Nominatim/OSM) ────────── */
/* --- Autocomplete de dirección (Nominatim) --- */
window._buscarDirTimer = null;
window._buscarDirDrop  = null;

function _cerrarDropDir() {
  if (window._buscarDirDrop) { window._buscarDirDrop.remove(); window._buscarDirDrop = null; }
}

window.buscarDireccionInput = function(inputId, mapId, onResult) {
  clearTimeout(window._buscarDirTimer);
  const input = $(inputId);
  if (!input) return;
  const q = input.value.trim();
  _cerrarDropDir();
  if (q.length < 3) return;
  window._buscarDirTimer = setTimeout(async () => {
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=6&q=${encodeURIComponent(q)}`;
      const res  = await fetch(url, { headers: { 'Accept-Language': 'es' } });
      const data = await res.json();
      if (!data.length) return;
      const ul = document.createElement('ul');
      ul.className = 'addr-dropdown';
      data.forEach(item => {
        const li = document.createElement('li');
        li.textContent = item.display_name;
        li.addEventListener('mousedown', e => {
          e.preventDefault();
          input.value = item.display_name.split(',').slice(0, 3).join(',').trim();
          _cerrarDropDir();
          const pos = { lat: parseFloat(item.lat), lng: parseFloat(item.lon) };
          const map = Maps.get(mapId);
          if (map) map.setView([pos.lat, pos.lng], 16);
          onResult(pos, item.display_name);
          toast('📍 ' + item.display_name.split(',').slice(0, 2).join(','), 'success');
        });
        ul.appendChild(li);
      });
      input.parentNode.appendChild(ul);
      window._buscarDirDrop = ul;
    } catch(e) {}
  }, 380);
  // cerrar dropdown al perder foco
  input.onblur = () => setTimeout(_cerrarDropDir, 200);
};

window.buscarDireccionMonte = function() {
  buscarDireccionInput('mn-search', 'mn-map', pos => {
    window._monteForm.lat = pos.lat;
    window._monteForm.lng = pos.lng;
    const e = $('mn-coords');
    if (e) e.innerHTML = `<span class="coords-icon">📌</span>${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`;
  });
};

window.buscarDireccionJornada = function() {
  buscarDireccionInput('jf-search', 'jf-map', pos => {
    window._jornadaForm = { lat: pos.lat, lng: pos.lng };
    const el = $('jf-enc-coords');
    if (el) el.innerHTML = `<span class="coords-icon">📌</span>${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`;
  });
};

window.buscarDireccionPuesto = function() {
  buscarDireccionInput('ps-search', 'ps-map', pos => {
    window._puestoForm.lat = pos.lat;
    window._puestoForm.lng = pos.lng;
    updatePuestoCoords(pos.lat, pos.lng, null);
  });
};

window.captureMnGPS = async function() {
  const btn = document.querySelector('[onclick="captureMnGPS()"]');
  if (btn) { btn.textContent='⌛ Obteniendo...'; btn.disabled=true; }
  try {
    const pos = await Maps.getCurrentPosition();
    window._monteForm.lat = pos.lat;
    window._monteForm.lng = pos.lng;
    const e = $('mn-coords');
    if (e) e.innerHTML = `<span class="coords-icon">📌</span>${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)} (±${pos.accuracy}m)`;
    const map = Maps.get('mn-map');
    if (map) map.setView([pos.lat, pos.lng], 14);
    toast('GPS capturado ✓', 'success');
  } catch(e) { toast(e.message, 'danger'); }
  finally { if (btn) { btn.textContent='📡 GPS actual'; btn.disabled=false; } }
};

window.submitNuevoMonte = async function() {
  const btn = $('btn-crear-monte');
  btn.classList.add('btn-loading'); btn.disabled = true;
  const nombre = $('mn-nombre').value.trim();
  const desc   = $('mn-desc').value.trim();
  const pistas = $('mn-pistas').value.trim();
  const { lat, lng, fotoFile } = window._monteForm;

  if (!nombre) { toast('El nombre es obligatorio', 'warning'); btn.classList.remove('btn-loading'); btn.disabled=false; return; }

  try {
    let fotoURL = null;
    if (fotoFile) {
      toast('Subiendo foto...', 'info');
      fotoURL = await DB.uploadPhoto(fotoFile, `montes/${Date.now()}_${fotoFile.name}`);
    }
    await DB.createMonte({ nombre, descripcion: desc, pistas, fotoURL, puntoEncuentro: lat ? { lat, lng } : null, visible: false });
    toast('Monte creado (oculto) — publícalo cuando esté listo ✓', 'success');
    navigate('jefe_montes');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
    btn.classList.remove('btn-loading'); btn.disabled=false;
  }
};

/* ─── Vista: Detalle Monte + Puestos ────────────────────────── */
async function viewJefeMonteDetalle({ monteId }) {
  setLoading(true);
  const [monte, puestos] = await Promise.all([
    DB.getMonte(monteId),
    DB.getPuestosForMonte(monteId)
  ]);
  setLoading(false);
  if (!monte) { toast('Monte no encontrado', 'danger'); return; }

  const pe = monte.puntoEncuentro || monte.ubicacion;
  const _monteNombreEnc = encodeURIComponent(monte.nombre);
  setTitle(monte.nombre);
  setContent(`
    <div class="view-container">
      ${monte.fotoURL ? `<img src="${monte.fotoURL}" style="width:100%;height:180px;object-fit:cover;border-radius:var(--r-lg);margin-bottom:var(--md)">` : ''}
      <div class="card card-gold mb-md">
        <div style="font-family:var(--font-display);font-size:1.2rem;color:var(--accent);margin-bottom:var(--sm)">${monte.nombre}</div>
        ${monte.descripcion ? `<p style="font-size:.88rem;color:var(--text-2)">${monte.descripcion}</p>` : ''}
        ${monte.pistas ? `<div class="divider"></div><div style="font-size:.8rem;color:var(--text-3)">🗺 Pistas</div><p style="font-size:.85rem;color:var(--text-2);margin-top:4px">${monte.pistas}</p>` : ''}
        ${pe ? `<div style="margin-top:var(--sm)"><div style="font-size:.72rem;font-weight:700;letter-spacing:.06em;color:var(--accent-dk);margin-bottom:3px">📍 PUNTO DE ENCUENTRO</div><div class="coords-display"><span class="coords-icon">📌</span>${pe.lat.toFixed(5)}, ${pe.lng.toFixed(5)}</div><button class="btn btn-sm btn-outline mt-sm" onclick="Maps.openNativeNav(${pe.lat},${pe.lng})">🧭 Navegar al punto de encuentro</button></div>` : '<div style="margin-top:var(--sm);font-size:.82rem;color:var(--warning)">⚠️ Sin punto de encuentro definido</div>'}
      </div>

      <div class="section-header">
        <div class="section-title">Puestos de caza (${puestos.length})</div>
        <button class="btn btn-sm btn-outline" onclick="navigate('jefe_nuevo_puesto',{monteId:'${monteId}',monteNombre:'${monte.nombre}'})">+ Puesto</button>
      </div>

      ${!puestos.length
        ? `<div class="empty-state">
            <div class="empty-icon">🎯</div>
            <div class="empty-title">Sin puestos</div>
            <div class="empty-text">Añade los puestos donde cazan. Puedes grabar sus coordenadas GPS in situ.</div>
            <button class="btn btn-primary mt-md" onclick="navigate('jefe_nuevo_puesto',{monteId:'${monteId}',monteNombre:'${_monteNombreEnc}'})">+ Añadir primer puesto</button>
           </div>`
        : `<div id="puestos-map" class="map-container mb-md" style="height:200px"></div>
           <div id="puestos-list">${puestos.map(p => renderPuestoItem(p, monteId)).join('')}</div>`}

      <div class="divider"></div>
      <button class="btn btn-danger btn-sm" onclick="eliminarMonte('${monteId}')">Eliminar monte</button>
    </div>
    <button class="fab" onclick="navigate('jefe_nuevo_puesto',{monteId:'${monteId}',monteNombre:'${_monteNombreEnc}'})" title="Nuevo puesto">+</button>`);

  // Mapa con todos los puestos
  if (puestos.length) {
    setTimeout(() => {
      const center = puestos[0].ubicacion || monte.puntoEncuentro || monte.ubicacion || { lat:40.4168, lng:-3.7038 };
      const map    = Maps.init('puestos-map', { lat: center.lat, lng: center.lng, zoom: 14, tile:'topo', interactive:true, layerControl:false });
      puestos.forEach(p => {
        if (p.ubicacion) {
          Maps.createPuestoMarker(p.ubicacion.lat, p.ubicacion.lng, p.numero, p.nombre)
            .addTo(map);
        }
      });
      if (puestos.filter(p=>p.ubicacion).length > 1) {
        const bounds = puestos.filter(p=>p.ubicacion).map(p=>[p.ubicacion.lat, p.ubicacion.lng]);
        map.fitBounds(bounds, { padding:[30,30] });
      }
    }, 150);
  }
}

function renderPuestoItem(p, monteId) {
  return `
    <div class="puesto-toggle-item" style="margin-bottom:var(--sm);border-radius:var(--r-md)">
      <div class="puesto-toggle-info" onclick="navigate('jefe_puesto_detalle',{monteId:'${monteId}',puestoId:'${p.id}'})">
        <div class="puesto-num-badge">${p.numero}</div>
        <div>
          <span class="puesto-toggle-name">${p.nombre}</span>
          ${p.ubicacion ? `<div style="font-size:.72rem;color:var(--text-3)">📌 ${p.ubicacion.lat.toFixed(4)},${p.ubicacion.lng.toFixed(4)}</div>` : '<div style="font-size:.72rem;color:var(--warning)">Sin GPS</div>'}
        </div>
      </div>
      <label class="toggle">
        <input type="checkbox" ${p.activo ? 'checked' : ''}
          onchange="DB.togglePuesto('${monteId}','${p.id}',this.checked)">
        <span class="toggle-slider"></span>
      </label>
    </div>`;
}

window.eliminarMonte = async function(monteId) {
  if (!confirm('¿Eliminar este monte y todos sus puestos? Esta acción no se puede deshacer.')) return;
  setLoading(true);
  await DB.deleteMonte(monteId);
  setLoading(false);
  toast('Monte eliminado', 'success');
  navigate('jefe_montes');
};

/* ─── Vista: Crear Puesto ────────────────────────────────────── */
async function viewJefeNuevoPuesto({ monteId = '', monteNombre = '' } = {}) {
  setTitle('Nuevo Puesto');
  window._puestoForm = { lat: null, lng: null, fotoFile: null };

  let monteSeleccionadoId = monteId;
  let monteLabel = monteNombre ? decodeURIComponent(monteNombre) : '';
  let montesDisponibles = [];

  // Si no viene monte preseleccionado, el jefe lo elige en un selector
  if (!monteSeleccionadoId) {
    montesDisponibles = await DB.getAllMontes();
    if (!montesDisponibles.length) {
      setContent(`
        <div class="view-container">
          <div class="empty-state">
            <div class="empty-icon">⛰</div>
            <div class="empty-title">No hay montes</div>
            <div class="empty-text">Primero crea un monte para poder crear puestos</div>
            <button class="btn btn-primary mt-md" onclick="navigate('jefe_nuevo_monte')">+ Crear monte</button>
          </div>
        </div>`);
      return;
    }
    monteSeleccionadoId = montesDisponibles[0].id;
    monteLabel = montesDisponibles[0].nombre || 'Monte';
  }

  // Número automático
  const puestos    = await DB.getPuestosForMonte(monteSeleccionadoId);
  const nextNumero = puestos.length > 0 ? Math.max(...puestos.map(p => p.numero || 0)) + 1 : 1;

  setContent(`
    <div class="view-container">
      ${monteId
        ? `<div id="ps-monte-label" style="font-size:.85rem;color:var(--text-3);margin-bottom:var(--md)">⛰ ${monteLabel || 'Monte'}</div>
           <input id="ps-monte" type="hidden" value="${monteId}">`
        : `<div class="form-group">
             <label class="form-label">Monte *</label>
             <select id="ps-monte" class="form-select" onchange="onNuevoPuestoMonteChange(this.value)">
               ${montesDisponibles.map(m => `<option value="${m.id}" ${m.id === monteSeleccionadoId ? 'selected' : ''}>${m.nombre}</option>`).join('')}
             </select>
           </div>
           <div id="ps-monte-label" style="font-size:.85rem;color:var(--text-3);margin-bottom:var(--md)">⛰ ${monteLabel || 'Monte'}</div>`}
      <div class="form-group">
        <label class="form-label">Número de puesto</label>
        <input id="ps-num" class="form-input" type="number" min="1" value="${nextNumero}">
      </div>
      <div class="form-group">
        <label class="form-label">Nombre del puesto *</label>
        <input id="ps-nombre" class="form-input" type="text" placeholder="Ej: El Robledal, La Peña Alta, El Pinar…">
      </div>
      <div class="form-group">
        <label class="form-label">Descripción del puesto</label>
        <textarea id="ps-desc" class="form-textarea" placeholder="Vegetación, tipo de caza esperada, cómo llegar desde el punto de encuentro…"></textarea>
      </div>
      <div class="form-group">
        <label class="form-label">Foto del Puesto</label>
        <div class="photo-upload" id="ps-foto-wrap">
          <div class="photo-upload-icon">📷</div>
          <div class="photo-upload-text">Añadir foto del puesto</div>
        </div>
        <div style="display:flex;gap:8px;margin-top:6px">
          <label class="btn btn-outline" style="flex:1;cursor:pointer;justify-content:center">
            📷 Cámara
            <input type="file" accept="image/*" capture="environment" style="display:none" onchange="previewPuestoFoto(this)">
          </label>
          <label class="btn btn-outline" style="flex:1;cursor:pointer;justify-content:center">
            🖼️ Galería
            <input type="file" accept="image/*" style="display:none" onchange="previewPuestoFoto(this)">
          </label>
        </div>
      </div>

      <div class="divider"></div>
      <div style="font-weight:600;color:var(--text-2);margin-bottom:var(--md)">📡 Coordenadas GPS del Puesto</div>
      <div class="gps-bar" id="ps-gps-bar">
        <div class="gps-dot searching"></div>
        <div class="gps-text">Sin coordenadas</div>
      </div>
      <div class="coords-display" id="ps-coords"><span class="coords-icon">📌</span>Sin coordenadas</div>

      <button class="btn btn-primary btn-block mt-sm" id="btn-gps-puesto" onclick="capturePuestoGPS()">
        📡 Grabar GPS AQUÍ (estoy en el puesto)
      </button>
      <div class="form-group">
        <label class="form-label">🔍 Buscar dirección en el mapa</label>
        <div style="position:relative">
          <input id="ps-search" class="form-input" type="text" placeholder="Escribe una calle, pueblo..."
            oninput="buscarDireccionPuesto()" autocomplete="off">
        </div>
      </div>
      <p style="font-size:.75rem;color:var(--text-3);text-align:center;margin:var(--sm) 0">O selecciona el punto en el mapa</p>
      <div id="ps-map" class="map-container" style="height:240px"></div>

      <div class="modal-actions mt-lg">
        <button class="btn btn-ghost" onclick="goBack()">Cancelar</button>
        <button class="btn btn-primary" id="btn-crear-puesto" onclick="submitNuevoPuesto()">Crear Puesto</button>
      </div>
    </div>`);

  setTimeout(() => {
    Maps.init('ps-map', { lat:40.4168, lng:-3.7038, zoom:13, tile:'topo', interactive:true, layerControl:false });
    Maps.setupPicker('ps-map', null, null, pos => {
      window._puestoForm.lat = pos.lat;
      window._puestoForm.lng = pos.lng;
      updatePuestoCoords(pos.lat, pos.lng, null);
    });
  }, 150);
}

window.onNuevoPuestoMonteChange = async function(monteId) {
  if (!monteId) return;
  const select = $('ps-monte');
  const label = $('ps-monte-label');
  if (label && select) {
    const idx = select.selectedIndex;
    const texto = idx >= 0 ? select.options[idx].text : 'Monte';
    label.textContent = `⛰ ${texto}`;
  }

  try {
    const puestos = await DB.getPuestosForMonte(monteId);
    const nextNumero = puestos.length > 0 ? Math.max(...puestos.map(p => p.numero || 0)) + 1 : 1;
    const numInput = $('ps-num');
    if (numInput) numInput.value = nextNumero;
  } catch(e) {
    console.warn('No se pudo recalcular el número de puesto', e);
  }
};

function updatePuestoCoords(lat, lng, accuracy) {
  const coords = $('ps-coords');
  const bar    = $('ps-gps-bar');
  if (coords) coords.innerHTML = `<span class="coords-icon">📌</span>${lat.toFixed(6)}, ${lng.toFixed(6)}${accuracy ? ` (±${accuracy}m)` : ''}`;
  if (bar) bar.innerHTML = `<div class="gps-dot"></div><div class="gps-text">Coordenadas capturadas${accuracy ? ` · Precisión ±${accuracy}m` : ''}</div>`;
}

window.previewPuestoFoto = function(input) {
  const file = input.files[0];
  if (!file) return;
  window._puestoForm.fotoFile = file;
  const wrap   = $('ps-foto-wrap');
  const reader = new FileReader();
  reader.onload = e => {
    wrap.classList.add('has-photo');
    wrap.innerHTML = `<img src="${e.target.result}"><input type="file" accept="image/*" onchange="previewPuestoFoto(this)" style="position:absolute;inset:0;opacity:0;cursor:pointer">`;
  };
  reader.readAsDataURL(file);
};

window.capturePuestoGPS = async function() {
  const btn = $('btn-gps-puesto');
  btn.textContent = '⌛ Obteniendo GPS (alta precisión)...';
  btn.disabled = true;
  const bar = $('ps-gps-bar');
  if (bar) bar.innerHTML = `<div class="gps-dot searching"></div><div class="gps-text">Obteniendo GPS...</div>`;

  try {
    const pos = await Maps.getCurrentPosition(true);
    window._puestoForm.lat = pos.lat;
    window._puestoForm.lng = pos.lng;
    updatePuestoCoords(pos.lat, pos.lng, pos.accuracy);
    const map = Maps.get('ps-map');
    if (map) map.setView([pos.lat, pos.lng], 17);
    toast(`✅ GPS grabado — precisión ±${pos.accuracy}m`, 'success');
  } catch(e) {
    if (bar) bar.innerHTML = `<div class="gps-dot error"></div><div class="gps-text">${e.message}</div>`;
    toast(e.message, 'danger');
  } finally {
    btn.textContent = '📡 Grabar GPS AQUÍ (estoy en el puesto)';
    btn.disabled = false;
  }
};

window.submitNuevoPuesto = async function() {
  const btn  = $('btn-crear-puesto');
  btn.classList.add('btn-loading'); btn.disabled = true;
  const monteId = $('ps-monte')?.value || '';
  const numero = parseInt($('ps-num').value);
  const nombre = $('ps-nombre').value.trim();
  const desc   = $('ps-desc').value.trim();
  const { lat, lng, fotoFile } = window._puestoForm;

  if (!monteId) { toast('Selecciona un monte', 'warning'); btn.classList.remove('btn-loading'); btn.disabled=false; return; }
  if (!nombre) { toast('El nombre es obligatorio', 'warning'); btn.classList.remove('btn-loading'); btn.disabled=false; return; }

  try {
    let fotoURL = null;
    if (fotoFile) {
      toast('Subiendo foto...', 'info');
      fotoURL = await DB.uploadPhoto(fotoFile, `puestos/${monteId}/${Date.now()}_${fotoFile.name}`);
    }
    await DB.createPuesto(monteId, {
      numero,
      nombre,
      descripcion: desc,
      fotoURL,
      ubicacion: lat ? { lat, lng } : null
    });
    toast('Puesto creado ✓', 'success');
    goBack();
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
    btn.classList.remove('btn-loading'); btn.disabled=false;
  }
};

/* ─── Vista: Detalle Puesto ──────────────────────────────────── */
async function viewJefePuestoDetalle({ monteId, puestoId }) {
  setLoading(true);
  const p = await DB.getPuesto(monteId, puestoId);
  setLoading(false);
  if (!p) { toast('Puesto no encontrado', 'danger'); return; }

  setTitle(`Puesto ${p.numero}`);
  setContent(`
    <div class="view-container">
      ${p.fotoURL ? `<img src="${p.fotoURL}" style="width:100%;height:200px;object-fit:cover;border-radius:var(--r-lg);margin-bottom:var(--md)">` : ''}
      <div class="card card-gold mb-md">
        <div style="font-family:var(--font-display);font-size:1.3rem;color:var(--accent)">Puesto ${p.numero} — ${p.nombre}</div>
        ${p.descripcion ? `<p style="font-size:.88rem;color:var(--text-2);margin-top:var(--sm)">${p.descripcion}</p>` : ''}
        ${p.ubicacion
          ? `<div class="coords-display mt-sm"><span class="coords-icon">📌</span>${p.ubicacion.lat.toFixed(6)}, ${p.ubicacion.lng.toFixed(6)}</div>`
          : '<div class="warning-box mt-sm">⚠️ Sin coordenadas GPS</div>'}
      </div>

      ${p.ubicacion ? `<div id="det-map" class="map-container mb-md" style="height:220px"></div>` : ''}

      <div class="toggle-wrap">
        <span class="toggle-label">Puesto activo</span>
        <label class="toggle">
          <input type="checkbox" ${p.activo ? 'checked' : ''} onchange="DB.togglePuesto('${monteId}','${puestoId}',this.checked).then(()=>toast('Estado actualizado'))">
          <span class="toggle-slider"></span>
        </label>
      </div>

      <div class="divider"></div>
      <div style="display:flex;gap:var(--sm)">
        ${p.ubicacion ? `<button class="btn btn-primary" style="flex:1" onclick="Maps.openNativeNav(${p.ubicacion.lat},${p.ubicacion.lng})">🧭 Navegar</button>` : ''}
        <button class="btn btn-danger btn-sm" onclick="eliminarPuesto('${monteId}','${puestoId}')">Eliminar</button>
      </div>
    </div>`);

  if (p.ubicacion) {
    setTimeout(() => {
      const map = Maps.init('det-map', { lat:p.ubicacion.lat, lng:p.ubicacion.lng, zoom:15, tile:'topo', interactive:true, layerControl:true });
      Maps.createPuestoMarker(p.ubicacion.lat, p.ubicacion.lng, p.numero, p.nombre).addTo(map).openPopup();
    }, 150);
  }
}

window.eliminarPuesto = async function(monteId, puestoId) {
  if (!confirm('¿Eliminar este puesto?')) return;
  await DB.deletePuesto(monteId, puestoId);
  toast('Puesto eliminado', 'success');
  goBack();
};

/* ─── Vista: Pestaña Puestos — listado directo de puestos ─────── */
async function viewJefePuestosLista() {
  setTitle('Puestos de Caza');
  setContent(`
    <div class="view-container">
      <div id="puestos-tab-content"><div class="empty-state"><div class="spinner"></div></div></div>
    </div>
    <button class="fab" onclick="navigate('jefe_nuevo_puesto')" title="Nuevo puesto">+</button>`);

  setLoading(true);
  const montes = await DB.getAllMontes();
  setLoading(false);
  const container = $('puestos-tab-content');
  if (!container) return;

  if (!montes.length) {
    container.innerHTML = `<div class="empty-state">
      <div class="empty-icon">⛰</div>
      <div class="empty-title">Sin montes</div>
      <div class="empty-text">Primero crea un monte en la pestaña Montes</div>
      <button class="btn btn-primary mt-md" onclick="navigate('jefe_nuevo_monte')">+ Crear monte</button>
    </div>`;
    return;
  }

  const puestosPorMonte = await Promise.all(
    montes.map(async m => ({
      monteId: m.id,
      monteNombre: m.nombre || 'Monte',
      puestos: await DB.getPuestosForMonte(m.id).catch(() => [])
    }))
  );

  const puestos = puestosPorMonte
    .flatMap(x => x.puestos.map(p => ({ ...p, monteId: x.monteId, monteNombre: x.monteNombre })))
    .sort((a, b) => {
      const na = Number.isFinite(a.numero) ? a.numero : 999999;
      const nb = Number.isFinite(b.numero) ? b.numero : 999999;
      if (na !== nb) return na - nb;
      return (a.nombre || '').localeCompare(b.nombre || '', 'es');
    });

  if (!puestos.length) {
    container.innerHTML = `
      <div class="section-header">
        <div class="section-title">Puestos de caza (0)</div>
        <button class="btn btn-sm btn-outline" onclick="navigate('jefe_nuevo_puesto')">+ Puesto</button>
      </div>
      <div class="empty-state">
        <div class="empty-icon">🎯</div>
        <div class="empty-title">Sin puestos</div>
        <div class="empty-text">Añade los puestos donde cazan. Puedes grabar sus coordenadas GPS in situ.</div>
        <button class="btn btn-primary mt-md" onclick="navigate('jefe_nuevo_puesto')">+ Añadir primer puesto</button>
      </div>`;
    return;
  }

  container.innerHTML = `
    <div class="section-header">
      <div class="section-title">Puestos de caza (${puestos.length})</div>
      <button class="btn btn-sm btn-outline" onclick="navigate('jefe_nuevo_puesto')">+ Puesto</button>
    </div>
    <div id="puestos-tab-list">
      ${puestos.map(p => `
        <div class="list-item" onclick="navigate('jefe_puesto_detalle',{monteId:'${p.monteId}',puestoId:'${p.id}'})" style="cursor:pointer">
          <div style="width:42px;height:42px;border-radius:50%;background:var(--primary-dk);border:2px solid var(--border);display:flex;align-items:center;justify-content:center;font-size:.95rem;font-weight:700;color:var(--accent);flex-shrink:0">${p.numero || '—'}</div>
          ${p.fotoURL ? `<img src="${p.fotoURL}" style="width:44px;height:44px;border-radius:var(--r-sm);object-fit:cover;flex-shrink:0">` : ''}
          <div style="flex:1;min-width:0">
            <div style="font-weight:600">${p.nombre}</div>
            ${p.descripcion ? `<div style="font-size:.8rem;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${p.descripcion}</div>` : ''}
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:2px">
              <span class="badge badge-gold" style="font-size:.66rem">⛰ ${p.monteNombre}</span>
              ${p.ubicacion
                ? `<span style="font-size:.74rem">📌 ${p.ubicacion.lat.toFixed(4)}, ${p.ubicacion.lng.toFixed(4)}</span>`
                : '<span style="font-size:.74rem;color:var(--warning)">⚠ Sin GPS</span>'}
            </div>
          </div>
          <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex-shrink:0">
            ${p.activo === false ? '<span class="badge badge-muted" style="font-size:.68rem">Inactivo</span>' : '<span class="badge" style="background:var(--primary-dk);font-size:.68rem">Activo</span>'}
            <span style="color:var(--text-muted)">›</span>
          </div>
        </div>`).join('')}
    </div>`;
}

/* ─── Vista: Puestos de un monte concreto ───────────────────── */
async function viewJefePuestosDelMonte({ monteId, monteNombre }) {
  const mNombre = decodeURIComponent(monteNombre || '');
  setTitle(mNombre);
  setContent(`
    <div class="view-container">
      <div id="pdm-list"><div class="empty-state"><div class="spinner"></div></div></div>
    </div>
    <button class="fab" onclick="navigate('jefe_nuevo_puesto',{monteId:'${monteId}',monteNombre:encodeURIComponent('${mNombre.replace(/'/g, "\\'")}')})" title="Nuevo puesto">+</button>`);

  setLoading(true);
  const puestos = await DB.getPuestosForMonte(monteId);
  setLoading(false);
  const list = $('pdm-list');
  if (!list) return;

  if (!puestos.length) {
    list.innerHTML = `<div class="empty-state">
      <div class="empty-icon">🎯</div>
      <div class="empty-title">Sin puestos</div>
      <div class="empty-text">Pulsa el + para añadir puestos. Puedes grabar el GPS estando en el puesto (in situ).</div>
    </div>`;
    return;
  }

  const conGPS = puestos.filter(p => p.ubicacion);
  const mapHtml = conGPS.length
    ? `<div id="pdm-map" class="map-container mb-md" style="height:200px"></div>` : '';

  list.innerHTML = mapHtml + puestos.map(p => `
    <div class="list-item" onclick="navigate('jefe_puesto_detalle',{monteId:'${monteId}',puestoId:'${p.id}'})" style="cursor:pointer">
      <div style="width:42px;height:42px;border-radius:50%;background:var(--primary-dk);border:2px solid var(--border);display:flex;align-items:center;justify-content:center;font-size:.95rem;font-weight:700;color:var(--accent);flex-shrink:0">${p.numero || '—'}</div>
      ${p.fotoURL ? `<img src="${p.fotoURL}" style="width:44px;height:44px;border-radius:var(--r-sm);object-fit:cover;flex-shrink:0">` : ''}
      <div style="flex:1;min-width:0">
        <div style="font-weight:600">${p.nombre}</div>
        ${p.descripcion ? `<div style="font-size:.8rem;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${p.descripcion}</div>` : ''}
        <div style="font-size:.74rem;margin-top:2px">${p.ubicacion ? `📌 ${p.ubicacion.lat.toFixed(4)}, ${p.ubicacion.lng.toFixed(4)}` : '<span style="color:var(--warning)">⚠ Sin GPS</span>'}</div>
      </div>
      <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex-shrink:0">
        ${p.activo === false ? '<span class="badge badge-muted" style="font-size:.68rem">Inactivo</span>' : '<span class="badge" style="background:var(--primary-dk);font-size:.68rem">Activo</span>'}
        <span style="color:var(--text-muted)">›</span>
      </div>
    </div>`).join('');

  if (conGPS.length) {
    setTimeout(() => {
      const center = conGPS[0].ubicacion;
      const map = Maps.init('pdm-map', { lat:center.lat, lng:center.lng, zoom:14, tile:'topo', interactive:true, layerControl:false });
      conGPS.forEach(p => Maps.createPuestoMarker(p.ubicacion.lat, p.ubicacion.lng, p.numero, p.nombre).addTo(map));
      if (conGPS.length > 1) map.fitBounds(conGPS.map(p => [p.ubicacion.lat, p.ubicacion.lng]), { padding:[30,30] });
    }, 150);
  }
}

/* ══════════════════════════════════════════════════════════════
   ╔════════════════════════════════╗
   ║  VISTAS — ADMIN                ║
   ╚════════════════════════════════╝
   ══════════════════════════════════════════════════════════════ */

/* ══════════════════════════════════════════════════════════════
   ADMIN — PANEL COMPLETO
   ══════════════════════════════════════════════════════════════ */

// Estado compartido de las vistas admin
let _adminUsers       = [];
let _adminFiltroRol   = 'todos';
let _adminEditUsuario = null;
let _adminEditMonte   = null;
let _adminEditPuesto  = null;
window._adminMontes       = [];
window._adminPuestosCache = { monteId: '', monteNombre: '', puestos: [] };
window._adminMonteNewFotoFile  = null;
window._adminPuestoNewFotoFile = null;

// ── USUARIOS ────────────────────────────────────────────────────
async function viewAdminUsuarios() {
  setTitle('Gestión de Usuarios');
  setContent(`
    <div class="view-container">
      <div id="admin-solicitudes-section"></div>
      <div class="stats-grid" id="admin-user-stats">
        <div class="stat-card"><span class="stat-num">—</span>&nbsp;<span class="stat-lbl">Total</span></div>
        <div class="stat-card"><span class="stat-num">—</span>&nbsp;<span class="stat-lbl">Cazadores</span></div>
        <div class="stat-card"><span class="stat-num">—</span>&nbsp;<span class="stat-lbl">Jefes</span></div>
        <div class="stat-card"><span class="stat-num">—</span>&nbsp;<span class="stat-lbl">Inactivos</span></div>
      </div>
      <div class="form-group mt-md mb-sm">
        <input id="admin-user-search" class="form-input" type="search" placeholder="🔍 Buscar por nombre o email…" oninput="adminFiltrarUsuarios()">
      </div>
      <div class="filter-tabs mb-md">
        <button class="filter-tab active" onclick="adminSetFiltroRol('todos',this)">Todos</button>
        <button class="filter-tab" onclick="adminSetFiltroRol('cazador',this)">Cazadores</button>
        <button class="filter-tab" onclick="adminSetFiltroRol('jefe_cuadrilla',this)">Jefes</button>
        <button class="filter-tab" onclick="adminSetFiltroRol('admin',this)">Admins</button>
      </div>
      <div id="admin-users-list"><div class="empty-state"><div class="spinner"></div></div></div>
    </div>`);

  setLoading(true);
  const [users, solicitudes] = await Promise.all([
    DB.getAllUsers(),
    DB.getSolicitudesJefePendientes().catch(() => [])
  ]);
  _adminUsers = users;
  _adminFiltroRol = 'todos';
  setLoading(false);

  // Solicitudes pendientes de jefe
  const soliEl = $('admin-solicitudes-section');
  if (soliEl && solicitudes.length) {
    soliEl.innerHTML = `
      <div class="card card-gold mb-md">
        <div class="section-title mb-sm">🔔 Solicitudes de Jefe de Cuadrilla (${solicitudes.length})</div>
        ${solicitudes.map(s => `
          <div class="list-item mb-sm">
            <div class="user-avatar">${(s.nombre || s.email || '?').charAt(0).toUpperCase()}</div>
            <div style="flex:1;min-width:0">
              <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${s.nombre || '—'}</div>
              <div style="font-size:.8rem;color:var(--text-muted)">${s.email}</div>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0">
              <button class="btn btn-primary" style="padding:6px 14px;font-size:.82rem"
                      onclick="adminAprobarSolicitud('${s.id}','${(s.nombre || '').replace(/'/g, "\\'")}')">✓ Aprobar</button>
              <button class="btn btn-danger" style="padding:6px 10px;font-size:.82rem"
                      onclick="adminRechazarSolicitud('${s.id}','${(s.nombre || '').replace(/'/g, "\\'")}')">✗</button>
            </div>
          </div>`).join('')}
      </div>`;
  }

  adminRenderUsers();

  const statsEl = $('admin-user-stats');
  if (statsEl) {
    const total    = _adminUsers.length;
    const cazadores= _adminUsers.filter(u => u.role === 'cazador').length;
    const jefes    = _adminUsers.filter(u => u.role === 'jefe_cuadrilla').length;
    const inactivos= _adminUsers.filter(u => !u.activo).length;
    statsEl.innerHTML = `
      <div class="stat-card"><span class="stat-num">${total}</span>&nbsp;<span class="stat-lbl">Total</span></div>
      <div class="stat-card"><span class="stat-num">${cazadores}</span>&nbsp;<span class="stat-lbl">Cazadores</span></div>
      <div class="stat-card"><span class="stat-num">${jefes}</span>&nbsp;<span class="stat-lbl">Jefes</span></div>
      <div class="stat-card" style="${inactivos ? 'border-color:var(--danger)' : ''}">
        <span class="stat-num" style="${inactivos ? 'color:var(--danger)' : ''}">${inactivos}</span>&nbsp;<span class="stat-lbl">Inactivos</span>
      </div>`;
  }
}

window.adminAprobarSolicitud = async function(uid, nombre) {
  try {
    await Promise.all([
      DB.updateUser(uid, { role: 'jefe_cuadrilla' }),
      DB.updateSolicitudJefe(uid, 'aprobada')
    ]);
    toast(`✓ ${nombre} ahora es Jefe de Cuadrilla`, 'success');
    navigate('admin_usuarios');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

window.adminRechazarSolicitud = function(uid, nombre) {
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div style="font-size:2rem;margin-bottom:var(--sm)">✗</div>
      <div class="modal-title">¿Rechazar solicitud?</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">
        Se rechazará la solicitud de <strong>${nombre}</strong>. El usuario podrá volver a solicitarlo.
      </p>
      <button class="btn btn-danger btn-block" onclick="adminConfirmarRechazar('${uid}','${nombre.replace(/'/g, "\\'")}')">Rechazar</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.adminConfirmarRechazar = async function(uid, nombre) {
  closeModal();
  try {
    await DB.updateSolicitudJefe(uid, 'rechazada');
    toast(`Solicitud de ${nombre} rechazada`, 'warning');
    navigate('admin_usuarios');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

function adminRenderUsers() {
  const list = $('admin-users-list');
  if (!list) return;
  const q = ($('admin-user-search')?.value || '').toLowerCase();
  let filtered = _adminUsers;
  if (_adminFiltroRol !== 'todos') filtered = filtered.filter(u => u.role === _adminFiltroRol);
  if (q) filtered = filtered.filter(u =>
    (u.nombre || '').toLowerCase().includes(q) ||
    (u.email  || '').toLowerCase().includes(q)
  );
  if (!filtered.length) {
    list.innerHTML = '<div class="empty-state"><div class="empty-text">No se encontraron usuarios</div></div>';
    return;
  }

  const rolBadge = {
    cazador:        '<span class="badge" style="font-size:.65rem;background:var(--primary-dk);color:var(--accent)">Cazador</span>',
    jefe_cuadrilla: '<span class="badge badge-gold" style="font-size:.65rem">Jefe</span>',
    admin:          '<span class="badge" style="font-size:.65rem;background:#6b3a1a;color:#e07b39">Admin</span>'
  };
  const rolColor = { cazador: '#5a8a5a', jefe_cuadrilla: '#c9a227', admin: '#e07b39' };
  const rolNombre = { cazador: 'Cazador', jefe_cuadrilla: 'Jefe', admin: 'Admin' };

  list.innerHTML = filtered.map(u => {
    const inicial = (u.nombre || u.email || '?').charAt(0).toUpperCase();
    const esSelf  = u.id === App.user?.uid;
    const avatarHtml = u.fotoURL
      ? `<img src="${u.fotoURL}" style="width:36px;height:36px;border-radius:50%;object-fit:cover;flex-shrink:0;border:2px solid var(--border);${!u.activo ? 'opacity:.35;filter:grayscale(1)' : ''}">`
      : `<div style="width:36px;height:36px;border-radius:50%;background:var(--primary-dk);border:2px solid var(--border);display:flex;align-items:center;justify-content:center;font-size:.95rem;font-weight:700;color:var(--accent);flex-shrink:0;${!u.activo ? 'opacity:.35' : ''}">${inicial}</div>`;
    return `
    <div class="admin-user-row" id="aur-${u.id}" style="padding:8px 10px;gap:8px;align-items:center">
      ${avatarHtml}
      <!-- Nombre + email + rol (clickable para editar) -->
      <div style="flex:1;min-width:0;cursor:pointer" onclick="navigate('admin_usuario_detalle',{uid:'${u.id}'})">
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
          <span style="font-weight:600;font-size:.9rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:140px">${u.nombre || '<i style="color:var(--text-muted)">Sin nombre</i>'}</span>
          ${rolBadge[u.role] || ''}
          ${!u.activo ? '<span class="badge badge-muted" style="font-size:.62rem">Inactivo</span>' : ''}
        </div>
        <div style="font-size:.73rem;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${u.email}</div>
      </div>
      <!-- Botones de acción con iconos -->
      <div style="display:flex;gap:4px;flex-shrink:0;align-items:center">
        <!-- Cambiar rol -->
        <div style="position:relative;display:inline-block">
          <button class="btn btn-ghost" style="padding:5px 7px;font-size:.8rem;line-height:1" title="Cambiar rol"
                  onclick="adminAbrirMenuRol('${u.id}',this,${esSelf})">👑</button>
        </div>
        <!-- Editar -->
        <button class="btn btn-ghost" style="padding:5px 7px;font-size:.8rem" title="Editar"
                onclick="navigate('admin_usuario_detalle',{uid:'${u.id}'})">✏️</button>
        <!-- Reset password -->
        <button class="btn btn-ghost" style="padding:5px 7px;font-size:.8rem" title="Restablecer contraseña"
                onclick="adminResetPassRapido('${u.id}','${(u.email||'').replace(/'/g,"\\'")}')" >🔑</button>
        <!-- Activar/Desactivar -->
        <button class="btn btn-ghost" style="padding:5px 7px;font-size:.8rem${esSelf ? ';opacity:.3;pointer-events:none' : ''}" title="${u.activo ? 'Desactivar' : 'Activar'}"
                onclick="adminToggleActivo('${u.id}',${!u.activo})">${u.activo ? '🔒' : '✅'}</button>
        <!-- Eliminar -->
        <button class="btn btn-ghost" style="padding:5px 7px;font-size:.8rem;color:var(--danger)${esSelf ? ';opacity:.3;pointer-events:none' : ''}" title="Eliminar usuario"
                onclick="adminEliminarUsuarioRapido('${u.id}','${(u.nombre||u.email||'').replace(/'/g,"\\'")}')" >🗑</button>
      </div>
    </div>`;
  }).join('');
}

window.adminAbrirMenuRol = function(uid, btn, esSelf) {
  if (esSelf) { toast('No puedes cambiar tu propio rol', 'warning'); return; }
  const u = _adminUsers.find(x => x.id === uid);
  const rolColor  = { cazador: '#5a8a5a', jefe_cuadrilla: '#c9a227', admin: '#e07b39' };
  const rolNombre = { cazador: 'Cazador', jefe_cuadrilla: 'Jefe de Cuadrilla', admin: 'Administrador' };
  openModal(`
    <div class="modal-title">👑 Cambiar rol</div>
    <p style="font-size:.82rem;color:var(--text-muted);margin-bottom:var(--md)">${u?.nombre || u?.email || uid}</p>
    ${['cazador','jefe_cuadrilla','admin'].map(r => `
      <button class="btn ${u?.role === r ? 'btn-primary' : 'btn-outline'} btn-block mb-sm"
              style="justify-content:flex-start;gap:10px;border-color:${rolColor[r]};${u?.role === r ? `background:${rolColor[r]}` : ''}"
              onclick="adminCambiarRolInline('${uid}','${r}',null);closeModal()">
        ${u?.role === r ? '✓ ' : ''}${rolNombre[r]}
      </button>`).join('')}
    <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>`);
};

window.adminResetPassRapido = function(uid, email) {
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div style="font-size:2rem;margin-bottom:var(--sm)">🔑</div>
      <div class="modal-title">Restablecer contraseña</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">
        Se enviará un enlace a <strong>${email}</strong>
      </p>
      <button class="btn btn-primary btn-block" onclick="adminConfirmarResetPassRapido('${email}')">Enviar enlace</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.adminConfirmarResetPassRapido = async function(email) {
  closeModal();
  try {
    await Auth.resetPassword(email);
    toast('Enlace enviado ✓', 'success');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

window.adminEliminarUsuarioRapido = function(uid, nombre) {
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div style="font-size:2.5rem;margin-bottom:var(--sm)">⚠️</div>
      <div class="modal-title">¿Eliminar usuario?</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">
        Se eliminará el perfil de <strong>${nombre}</strong>. Esta acción no se puede deshacer.
      </p>
      <button class="btn btn-danger btn-block" onclick="adminConfirmarEliminarRapido('${uid}')">Sí, eliminar</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.adminConfirmarEliminarRapido = async function(uid) {
  closeModal();
  try {
    await DB.deleteUserDoc(uid);
    _adminUsers = _adminUsers.filter(u => u.id !== uid);
    adminRenderUsers();
    toast('Usuario eliminado', 'success');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

window.adminSetFiltroRol = function(rol, el) {
  _adminFiltroRol = rol;
  document.querySelectorAll('.filter-tab').forEach(b => b.classList.remove('active'));
  el.classList.add('active');
  adminRenderUsers();
};
window.adminFiltrarUsuarios = function() { adminRenderUsers(); };

window.adminCambiarRolInline = async function(uid, nuevoRol, chipEl) {
  // Actualizar cache local de inmediato
  const u = _adminUsers.find(x => x.id === uid);
  if (u) u.role = nuevoRol;
  adminRenderUsers(); // Re-render para que el menú refleje el nuevo rol
  try {
    await DB.updateUser(uid, { role: nuevoRol });
    toast('Rol actualizado ✓', 'success');
  } catch(e) {
    // Revertir cache
    if (u) u.role = u.role; // (ya se revierte en el siguiente re-render)
    toast('Error: ' + e.message, 'danger');
    adminRenderUsers();
  }
};

window.adminToggleActivo = async function(uid, nuevoActivo) {
  try {
    await DB.setUserActivo(uid, nuevoActivo);
    const u = _adminUsers.find(x => x.id === uid);
    if (u) u.activo = nuevoActivo;
    adminRenderUsers();
    toast(nuevoActivo ? 'Usuario activado ✓' : 'Usuario desactivado', nuevoActivo ? 'success' : 'warning');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

// ── DETALLE / EDICIÓN DE USUARIO ────────────────────────────────
async function viewAdminUsuarioDetalle({ uid }) {
  setTitle('Editar Usuario');
  setContent(`<div class="view-container"><div class="empty-state"><div class="spinner"></div></div></div>`);
  setLoading(true);
  const u = await DB.getUser(uid);
  setLoading(false);
  if (!u) { toast('Usuario no encontrado', 'danger'); goBack(); return; }
  _adminEditUsuario = { ...u, id: uid };
  const esSelf = uid === App.user?.uid;
  setContent(`
    <div class="view-container">
      <div style="text-align:center;padding:var(--lg) 0 var(--md)">
        ${u.fotoURL
          ? `<img src="${u.fotoURL}" style="width:72px;height:72px;border-radius:50%;object-fit:cover;margin:0 auto var(--sm);display:block;border:2px solid var(--border);${!u.activo ? 'opacity:.45' : ''}">`
          : `<div class="user-avatar" style="width:72px;height:72px;font-size:2rem;margin:0 auto var(--sm);${!u.activo ? 'opacity:.45' : ''}">
          ${(u.nombre || u.email || '?').charAt(0).toUpperCase()}
        </div>`}
        <div style="font-size:1.1rem;font-weight:600">${u.nombre || '—'}</div>
        <div style="font-size:.85rem;color:var(--text-muted)">${u.email}</div>
      </div>
      <div class="card mb-md">
        <div class="form-group">
          <label class="form-label">Nombre completo</label>
          <input id="edu-nombre" class="form-input" value="${u.nombre || ''}">
        </div>
        <div class="form-group">
          <label class="form-label">Teléfono</label>
          <input id="edu-tel" class="form-input" type="tel" value="${u.telefono || ''}">
        </div>
        <div class="form-group">
          <label class="form-label">Nº Licencia de caza</label>
          <input id="edu-licencia" class="form-input" value="${u.licencia || ''}">
        </div>
        <div class="form-group">
          <label class="form-label">Rol</label>
          <select id="edu-role" class="form-select" ${esSelf ? 'disabled' : ''}>
            <option value="cazador"        ${u.role === 'cazador'        ? 'selected' : ''}>Cazador</option>
            <option value="jefe_cuadrilla" ${u.role === 'jefe_cuadrilla' ? 'selected' : ''}>Jefe de cuadrilla</option>
            <option value="admin"          ${u.role === 'admin'          ? 'selected' : ''}>Administrador</option>
          </select>
        </div>
        <div class="form-group" style="flex-direction:row;align-items:center;justify-content:space-between">
          <label class="form-label" style="margin:0">Cuenta activa</label>
          <div class="toggle ${u.activo ? 'active' : ''}" id="edu-activo-toggle"
               onclick="this.classList.toggle('active')" ${esSelf ? 'style="pointer-events:none;opacity:.5"' : ''}>
            <div class="toggle-slider"></div>
          </div>
        </div>
      </div>
      <button class="btn btn-primary btn-block mb-sm" id="btn-admin-guardar-usuario" onclick="adminGuardarUsuario()">
        Guardar cambios
      </button>
      <button class="btn btn-outline btn-block mb-sm" onclick="adminEnviarResetPass()">
        📧 Enviar restablecimiento de contraseña
      </button>
      ${!esSelf ? `<button class="btn btn-danger btn-block mt-sm" onclick="adminConfirmarEliminarUsuario()">
        🗑 Eliminar usuario
      </button>` : ''}
    </div>`);
}

window.adminGuardarUsuario = async function() {
  const btn = $('btn-admin-guardar-usuario');
  btn.classList.add('btn-loading'); btn.disabled = true;
  try {
    const nombre   = $('edu-nombre').value.trim();
    const telefono = $('edu-tel').value.trim();
    const licencia = $('edu-licencia').value.trim();
    const role     = $('edu-role').value;
    const activo   = $('edu-activo-toggle').classList.contains('active');
    await DB.updateUser(_adminEditUsuario.id, { nombre, telefono, licencia, role, activo });
    toast('Usuario actualizado ✓', 'success');
    goBack();
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
    btn.classList.remove('btn-loading'); btn.disabled = false;
  }
};

window.adminEnviarResetPass = function() {
  const email = _adminEditUsuario?.email;
  if (!email) return;
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div style="font-size:2rem;margin-bottom:var(--sm)">📧</div>
      <div class="modal-title">Restablecer contraseña</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">
        Se enviará un email a <strong>${email}</strong> con el enlace para cambiar la contraseña.
      </p>
      <button class="btn btn-primary btn-block" onclick="adminConfirmarResetPass()">Enviar email</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.adminConfirmarResetPass = async function() {
  closeModal();
  try {
    await Auth.resetPassword(_adminEditUsuario.email);
    toast('Email de restablecimiento enviado ✓', 'success');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

window.adminConfirmarEliminarUsuario = function() {
  const nombre = _adminEditUsuario?.nombre || _adminEditUsuario?.email || 'este usuario';
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div style="font-size:2.5rem;margin-bottom:var(--sm)">⚠️</div>
      <div class="modal-title">¿Eliminar usuario?</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">
        Se eliminará el perfil de <strong>${nombre}</strong>. La cuenta de acceso queda intacta pero el usuario no podrá usar la app.
      </p>
      <button class="btn btn-danger btn-block" onclick="adminEliminarUsuario()">Sí, eliminar perfil</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.adminEliminarUsuario = async function() {
  closeModal();
  try {
    await DB.deleteUserDoc(_adminEditUsuario.id);
    toast('Usuario eliminado', 'success');
    navigate('admin_usuarios');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

// ── MONTES (Admin) ───────────────────────────────────────────────
async function viewAdminMontes() {
  setTitle('Gestión de Montes');
  setContent(`
    <div class="view-container">
      <div class="stats-grid" id="admin-montes-stats">
        <div class="stat-card"><span class="stat-num">—</span>&nbsp;<span class="stat-lbl">Total</span></div>
        <div class="stat-card"><span class="stat-num">—</span>&nbsp;<span class="stat-lbl">Visibles</span></div>
        <div class="stat-card"><span class="stat-num">—</span>&nbsp;<span class="stat-lbl">Ocultos</span></div>
      </div>
      <div class="form-group">
        <input id="admin-montes-search" class="form-input" type="search" placeholder="🔍 Buscar monte…" oninput="adminFiltrarMontes()">
      </div>
      <div id="admin-montes-list"><div class="empty-state"><div class="spinner"></div></div></div>
    </div>
    <button class="fab" onclick="navigate('admin_editar_monte',{monteId:'nuevo'})" title="Nuevo monte">+</button>`);

  setLoading(true);
  window._adminMontes = await DB.getAllMontes();
  setLoading(false);

  const statsEl = $('admin-montes-stats');
  if (statsEl) {
    const total    = window._adminMontes.length;
    const visibles = window._adminMontes.filter(m => m.visible !== false).length;
    const ocultos  = total - visibles;
    statsEl.innerHTML = `
      <div class="stat-card"><span class="stat-num">${total}</span>&nbsp;<span class="stat-lbl">Total</span></div>
      <div class="stat-card"><span class="stat-num">${visibles}</span>&nbsp;<span class="stat-lbl">Visibles</span></div>
      <div class="stat-card" style="${ocultos ? 'border-color:var(--danger)' : ''}">
        <span class="stat-num" style="${ocultos ? 'color:var(--danger)' : ''}">${ocultos}</span>&nbsp;<span class="stat-lbl">Ocultos</span>
      </div>`;
  }

  await adminRenderMontes();
}

async function adminRenderMontes() {
  const list = $('admin-montes-list');
  if (!list) return;
  const q = ($('admin-montes-search')?.value || '').toLowerCase();
  const filtered = q
    ? window._adminMontes.filter(m =>
        (m.nombre || '').toLowerCase().includes(q) ||
        (m.descripcion || '').toLowerCase().includes(q))
    : window._adminMontes;

  if (!filtered.length) {
    list.innerHTML = `<div class="empty-state"><div class="empty-icon">⛰</div><div class="empty-text">${q ? 'Sin resultados' : 'No hay montes registrados'}</div></div>`;
    return;
  }

  // Conteo de puestos en paralelo
  const counts = await Promise.all(filtered.map(m =>
    DB.getPuestosForMonte(m.id).then(p => p.length).catch(() => 0)
  ));

  list.innerHTML = filtered.map((m, i) => `
    <div class="card mb-sm">
      ${m.fotoURL ? `<img src="${m.fotoURL}" style="width:100%;height:120px;object-fit:cover;border-radius:var(--radius) var(--radius) 0 0;margin-bottom:var(--sm);display:block">` : ''}
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:var(--sm)">
        <div style="flex:1;min-width:0;margin-right:var(--sm)">
          <div style="font-weight:700;font-size:1.05rem">${m.nombre}</div>
          ${m.descripcion ? `<div style="font-size:.82rem;color:var(--text-muted);margin-top:2px">${m.descripcion.slice(0, 80)}${m.descripcion.length > 80 ? '…' : ''}</div>` : ''}
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
          <span class="badge badge-gold">${counts[i]} puestos</span>
          <span class="badge ${m.visible !== false ? 'badge-success' : 'badge-muted'}" style="font-size:.68rem">${m.visible !== false ? '🟢 Visible' : '🔴 Oculto'}</span>
        </div>
      </div>
      <div style="display:flex;gap:var(--sm);flex-wrap:wrap">
        <button class="btn btn-outline" style="flex:1;font-size:.82rem" onclick="navigate('admin_editar_monte',{monteId:'${m.id}'})">✏️ Editar</button>
        <button class="btn btn-outline" style="flex:1;font-size:.82rem" onclick="navigate('admin_puestos',{monteId:'${m.id}',monteNombre:encodeURIComponent('${m.nombre.replace(/'/g, "\\'")}')})">🎯 Puestos</button>
        <button class="btn ${m.visible !== false ? 'btn-ghost' : 'btn-outline'}" style="font-size:.78rem;padding:6px 10px" onclick="adminToggleMonteVisible('${m.id}',${m.visible !== false ? 'false' : 'true'})">${m.visible !== false ? '🔴 Ocultar' : '🟫 Publicar'}</button>
        <button class="btn btn-danger" style="padding:0 12px" onclick="adminConfirmarEliminarMonte('${m.id}','${m.nombre.replace(/'/g, "\\'")}')">🗑</button>
      </div>
    </div>`).join('');
}

window.adminFiltrarMontes = function() { adminRenderMontes(); };

window.adminToggleMonteVisible = async function(monteId, visible) {
  try {
    await DB.toggleMonteVisible(monteId, visible);
    window._adminMontes = window._adminMontes.map(m => m.id === monteId ? { ...m, visible } : m);
    adminRenderMontes();
    toast(visible ? 'Monte publicado 🟫' : 'Monte ocultado 🔴', 'info');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

window.adminConfirmarEliminarMonte = function(monteId, nombre) {
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div style="font-size:2.5rem;margin-bottom:var(--sm)">⚠️</div>
      <div class="modal-title">¿Eliminar monte?</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">
        Se eliminará <strong>${nombre}</strong> y todos sus puestos permanentemente.
      </p>
      <button class="btn btn-danger btn-block" onclick="adminEliminarMonte('${monteId}')">Sí, eliminar todo</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.adminEliminarMonte = async function(monteId) {
  closeModal();
  setLoading(true);
  try {
    const puestos = await DB.getPuestosForMonte(monteId);
    await Promise.all(puestos.map(p => DB.deletePuesto(monteId, p.id)));
    await DB.deleteMonte(monteId);
    toast('Monte eliminado ✓', 'success');
    navigate('admin_montes');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
    setLoading(false);
  }
};

// ── EDITAR MONTE (Admin) ─────────────────────────────────────────
async function viewAdminEditarMonte({ monteId }) {
  const isNew = !monteId || monteId === 'nuevo';
  setTitle(isNew ? 'Nuevo Monte' : 'Editar Monte');
  setContent(`<div class="view-container"><div class="empty-state"><div class="spinner"></div></div></div>`);
  window._adminMonteNewFotoFile = null;

  let m = { nombre: '', descripcion: '', pistas: [], lat: '', lng: '', fotoURL: '' };
  if (!isNew) {
    setLoading(true);
    const data = await DB.getMonte(monteId);
    setLoading(false);
    if (!data) { toast('Monte no encontrado', 'danger'); goBack(); return; }
    m = { ...data, lat: data.lat || data.ubicacion?.lat || '', lng: data.lng || data.ubicacion?.lng || '' };
  }
  _adminEditMonte = isNew ? null : { ...m, id: monteId };

  setContent(`
    <div class="view-container">
      <div class="card mb-md">
        <div class="form-group">
          <label class="form-label">Nombre del monte *</label>
          <input id="em-nombre" class="form-input" placeholder="Ej. Monte Palomares" value="${m.nombre || ''}">
        </div>
        <div class="form-group">
          <label class="form-label">Descripción</label>
          <textarea id="em-desc" class="form-textarea" rows="3" placeholder="Descripción general…">${m.descripcion || ''}</textarea>
        </div>
        <div class="form-group">
          <label class="form-label">Pistas / Accesos <small style="color:var(--text-muted)">(una por línea)</small></label>
          <textarea id="em-pistas" class="form-textarea" rows="4" placeholder="Pista del Roble\nCamino del Puente…">${(m.pistas || []).join('\n')}</textarea>
        </div>
      </div>

      <div class="card mb-md">
        <div class="section-title mb-sm">📍 Punto de Encuentro <small style="font-size:.78rem;font-weight:400;color:var(--text-muted)">— lugar donde se reúnen los cazadores</small></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--sm)">
          <div class="form-group">
            <label class="form-label">Latitud</label>
            <input id="em-lat" class="form-input" type="number" step="any" placeholder="40.4168" value="${m.puntoEncuentro?.lat || m.ubicacion?.lat || m.lat || ''}">
          </div>
          <div class="form-group">
            <label class="form-label">Longitud</label>
            <input id="em-lng" class="form-input" type="number" step="any" placeholder="-3.7038" value="${m.puntoEncuentro?.lng || m.ubicacion?.lng || m.lng || ''}">
          </div>
        </div>
        <button class="btn btn-outline btn-block" onclick="adminObtenerUbicacionMonte()">📡 Usar mi ubicación actual</button>
      </div>

      <div class="card mb-md">
        <div class="section-title mb-sm">📷 Foto del monte</div>
        ${m.fotoURL ? `<img id="em-foto-preview" src="${m.fotoURL}" style="width:100%;border-radius:var(--radius);margin-bottom:var(--sm);max-height:200px;object-fit:cover;display:block">` : '<div id="em-foto-preview"></div>'}
        <input type="hidden" id="em-foto-url" value="${m.fotoURL || ''}">
        <div style="display:flex;gap:8px;margin-top:4px">
          <label class="btn btn-outline" style="flex:1;cursor:pointer;justify-content:center">
            📷 Cámara
            <input type="file" accept="image/*" capture="environment" style="display:none" onchange="adminPreviewFotoMonte(this)">
          </label>
          <label class="btn btn-outline" style="flex:1;cursor:pointer;justify-content:center">
            🖼️ Galería
            <input type="file" accept="image/*" style="display:none" onchange="adminPreviewFotoMonte(this)">
          </label>
        </div>
      </div>

      <button class="btn btn-primary btn-block mb-md" id="btn-admin-guardar-monte"
              onclick="adminGuardarMonte(${isNew}, ${isNew ? 'null' : `'${monteId}'`})">
        ${isNew ? 'Crear monte' : 'Guardar cambios'}
      </button>
    </div>`);
}

window.adminObtenerUbicacionMonte = async function() {
  try {
    const pos = await Maps.getCurrentPosition();
    $('em-lat').value = pos.lat.toFixed(6);
    $('em-lng').value = pos.lng.toFixed(6);
    toast('Ubicación obtenida ✓', 'success');
  } catch(e) {
    toast('No se pudo obtener la ubicación', 'warning');
  }
};

window.adminPreviewFotoMonte = function(input) {
  const file = input.files[0];
  if (!file) return;
  window._adminMonteNewFotoFile = file;
  const reader = new FileReader();
  reader.onload = e => {
    const prev = $('em-foto-preview');
    if (prev) prev.outerHTML = `<img id="em-foto-preview" src="${e.target.result}" style="width:100%;border-radius:var(--radius);margin-bottom:var(--sm);max-height:200px;object-fit:cover;display:block">`;
  };
  reader.readAsDataURL(file);
};

window.adminGuardarMonte = async function(isNew, monteId) {
  const btn = $('btn-admin-guardar-monte');
  btn.classList.add('btn-loading'); btn.disabled = true;
  try {
    const nombre = $('em-nombre').value.trim();
    if (!nombre) { toast('El nombre es obligatorio', 'warning'); btn.classList.remove('btn-loading'); btn.disabled = false; return; }
    const descripcion = $('em-desc').value.trim();
    const pistas = $('em-pistas').value.split('\n').map(s => s.trim()).filter(Boolean);
    const lat = parseFloat($('em-lat').value) || null;
    const lng = parseFloat($('em-lng').value) || null;
    let fotoFinal = $('em-foto-url').value;
    if (window._adminMonteNewFotoFile) {
      fotoFinal = await DB.uploadPhoto(window._adminMonteNewFotoFile, `montes/${Date.now()}_${window._adminMonteNewFotoFile.name}`);
      window._adminMonteNewFotoFile = null;
    }
    const data = { nombre, descripcion, pistas, fotoURL: fotoFinal, puntoEncuentro: (lat && lng) ? { lat, lng } : null };
    if (isNew) {
      await DB.createMonte({ ...data, visible: false }); // Empieza oculto, el jefe lo publica cuando esté listo
      toast('Monte creado (oculto) — pubícalo cuando esté listo ✓', 'success');
    } else {
      await DB.updateMonte(monteId, data);
      toast('Monte actualizado ✓', 'success');
    }
    navigate('admin_montes');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
    btn.classList.remove('btn-loading'); btn.disabled = false;
  }
};

// ── PUESTOS POR MONTE (Admin) ────────────────────────────────────
async function viewAdminPuestos({ monteId, monteNombre }) {
  const mNombre = decodeURIComponent(monteNombre || '');
  setTitle(`Puestos — ${mNombre}`);
  setContent(`
    <div class="view-container">
      <div class="form-group">
        <input id="admin-puestos-search" class="form-input" type="search" placeholder="🔍 Buscar puesto…" oninput="adminFiltrarPuestos()">
      </div>
      <div id="admin-puestos-list"><div class="empty-state"><div class="spinner"></div></div></div>
    </div>
    <button class="fab" onclick="navigate('admin_editar_puesto',{monteId:'${monteId}',puestoId:'nuevo',monteNombre:'${monteNombre || ''}'})" title="Nuevo puesto">+</button>`);

  setLoading(true);
  const puestos = await DB.getPuestosForMonte(monteId);
  setLoading(false);
  window._adminPuestosCache = { monteId, monteNombre: monteNombre || '', puestos };
  adminRenderPuestos();
}

function adminRenderPuestos() {
  const list = $('admin-puestos-list');
  if (!list) return;
  const q = ($('admin-puestos-search')?.value || '').toLowerCase();
  const { monteId, monteNombre, puestos } = window._adminPuestosCache;
  const filtered = q
    ? puestos.filter(p =>
        (p.nombre || '').toLowerCase().includes(q) ||
        String(p.numero || '').includes(q))
    : puestos;

  if (!filtered.length) {
    list.innerHTML = `<div class="empty-state"><div class="empty-icon">🎯</div><div class="empty-text">${q ? 'Sin resultados' : 'No hay puestos en este monte'}</div><div class="empty-sub">Pulsa + para añadir puestos</div></div>`;
    return;
  }

  list.innerHTML = filtered.map(p => `
    <div class="list-item">
      <div style="width:44px;height:44px;border-radius:50%;background:var(--primary-dk);border:2px solid var(--border);display:flex;align-items:center;justify-content:center;font-size:1rem;font-weight:700;color:var(--accent);flex-shrink:0">
        ${p.numero || '—'}
      </div>
      <div style="flex:1;min-width:0">
        <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${p.nombre || 'Puesto ' + p.numero}</div>
        ${p.descripcion ? `<div style="font-size:.8rem;color:var(--text-muted)">${p.descripcion.slice(0, 60)}${p.descripcion.length > 60 ? '…' : ''}</div>` : ''}
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
        ${p.activo === false ? '<span class="badge badge-muted" style="font-size:.7rem">Inactivo</span>' : ''}
        <button class="btn btn-outline" style="padding:6px 10px;font-size:.8rem"
                onclick="navigate('admin_editar_puesto',{monteId:'${monteId}',puestoId:'${p.id}',monteNombre:'${monteNombre}'})">✏️</button>
        <button class="btn btn-danger" style="padding:6px 10px;font-size:.8rem"
                onclick="adminConfirmarEliminarPuesto('${monteId}','${p.id}','${(p.nombre || 'Puesto ' + p.numero).replace(/'/g, "\\'")}')">🗑</button>
      </div>
    </div>`).join('');
}

window.adminFiltrarPuestos = function() { adminRenderPuestos(); };

window.adminConfirmarEliminarPuesto = function(monteId, puestoId, nombre) {
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div style="font-size:2.5rem;margin-bottom:var(--sm)">⚠️</div>
      <div class="modal-title">¿Eliminar puesto?</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">
        Se eliminará <strong>${nombre}</strong> permanentemente.
      </p>
      <button class="btn btn-danger btn-block" onclick="adminEliminarPuesto('${monteId}','${puestoId}')">Sí, eliminar</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.adminEliminarPuesto = async function(monteId, puestoId) {
  closeModal();
  try {
    await DB.deletePuesto(monteId, puestoId);
    window._adminPuestosCache.puestos = window._adminPuestosCache.puestos.filter(p => p.id !== puestoId);
    adminRenderPuestos();
    toast('Puesto eliminado ✓', 'success');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

// ── EDITAR PUESTO (Admin) ────────────────────────────────────────
async function viewAdminEditarPuesto({ monteId, puestoId, monteNombre }) {
  const isNew = !puestoId || puestoId === 'nuevo';
  setTitle(isNew ? 'Nuevo Puesto' : 'Editar Puesto');
  setContent(`<div class="view-container"><div class="empty-state"><div class="spinner"></div></div></div>`);
  window._adminPuestoNewFotoFile = null;

  let p = { nombre: '', numero: '', descripcion: '', lat: '', lng: '', fotoURL: '', activo: true };
  if (!isNew) {
    setLoading(true);
    const data = await DB.getPuesto(monteId, puestoId);
    setLoading(false);
    if (!data) { toast('Puesto no encontrado', 'danger'); goBack(); return; }
    p = { ...data, lat: data.lat || data.ubicacion?.lat || '', lng: data.lng || data.ubicacion?.lng || '' };
  }
  _adminEditPuesto = isNew ? null : { ...p, id: puestoId };

  setContent(`
    <div class="view-container">
      <div class="card mb-md">
        <div style="display:grid;grid-template-columns:90px 1fr;gap:var(--sm)">
          <div class="form-group">
            <label class="form-label">Nº Puesto</label>
            <input id="ep-numero" class="form-input" type="number" min="1" placeholder="1" value="${p.numero || ''}">
          </div>
          <div class="form-group">
            <label class="form-label">Nombre del puesto *</label>
            <input id="ep-nombre" class="form-input" placeholder="Ej. El Roble Grande" value="${p.nombre || ''}">
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">Descripción / Observaciones</label>
          <textarea id="ep-desc" class="form-textarea" rows="3" placeholder="Detalles del puesto…">${p.descripcion || ''}</textarea>
        </div>
        <div class="form-group" style="flex-direction:row;align-items:center;justify-content:space-between">
          <label class="form-label" style="margin:0">Puesto activo</label>
          <div class="toggle ${p.activo !== false ? 'active' : ''}" id="ep-activo-toggle"
               onclick="this.classList.toggle('active')">
            <div class="toggle-slider"></div>
          </div>
        </div>
      </div>

      <div class="card mb-md">
        <div class="section-title mb-sm">📍 Ubicación GPS</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--sm)">
          <div class="form-group">
            <label class="form-label">Latitud</label>
            <input id="ep-lat" class="form-input" type="number" step="any" placeholder="40.4168" value="${p.lat || p.ubicacion?.lat || ''}">
          </div>
          <div class="form-group">
            <label class="form-label">Longitud</label>
            <input id="ep-lng" class="form-input" type="number" step="any" placeholder="-3.7038" value="${p.lng || p.ubicacion?.lng || ''}">
          </div>
        </div>
        <button class="btn btn-outline btn-block" onclick="adminObtenerUbicacionPuesto()">📡 Usar mi ubicación actual</button>
      </div>

      <div class="card mb-md">
        <div class="section-title mb-sm">📷 Foto del puesto</div>
        ${p.fotoURL ? `<img id="ep-foto-preview" src="${p.fotoURL}" style="width:100%;border-radius:var(--radius);margin-bottom:var(--sm);max-height:200px;object-fit:cover;display:block">` : '<div id="ep-foto-preview"></div>'}
        <input type="hidden" id="ep-foto-url" value="${p.fotoURL || ''}">
        <div style="display:flex;gap:8px;margin-top:4px">
          <label class="btn btn-outline" style="flex:1;cursor:pointer;justify-content:center">
            📷 Cámara
            <input type="file" accept="image/*" capture="environment" style="display:none" onchange="adminPreviewFotoPuesto(this)">
          </label>
          <label class="btn btn-outline" style="flex:1;cursor:pointer;justify-content:center">
            🖼️ Galería
            <input type="file" accept="image/*" style="display:none" onchange="adminPreviewFotoPuesto(this)">
          </label>
        </div>
      </div>

      <button class="btn btn-primary btn-block mb-md" id="btn-admin-guardar-puesto"
              onclick="adminGuardarPuesto(${isNew}, '${monteId}', ${isNew ? 'null' : `'${puestoId}'`}, '${monteNombre || ''}')">
        ${isNew ? 'Crear puesto' : 'Guardar cambios'}
      </button>
    </div>`);
}

window.adminObtenerUbicacionPuesto = async function() {
  try {
    const pos = await Maps.getCurrentPosition();
    $('ep-lat').value = pos.lat.toFixed(6);
    $('ep-lng').value = pos.lng.toFixed(6);
    toast('Ubicación obtenida ✓', 'success');
  } catch(e) {
    toast('No se pudo obtener la ubicación', 'warning');
  }
};

window.adminPreviewFotoPuesto = function(input) {
  const file = input.files[0];
  if (!file) return;
  window._adminPuestoNewFotoFile = file;
  const reader = new FileReader();
  reader.onload = e => {
    const prev = $('ep-foto-preview');
    if (prev) prev.outerHTML = `<img id="ep-foto-preview" src="${e.target.result}" style="width:100%;border-radius:var(--radius);margin-bottom:var(--sm);max-height:200px;object-fit:cover;display:block">`;
  };
  reader.readAsDataURL(file);
};

window.adminGuardarPuesto = async function(isNew, monteId, puestoId, monteNombre) {
  const btn = $('btn-admin-guardar-puesto');
  btn.classList.add('btn-loading'); btn.disabled = true;
  try {
    const numero = parseInt($('ep-numero').value) || 0;
    const nombre = $('ep-nombre').value.trim();
    if (!nombre) { toast('El nombre es obligatorio', 'warning'); btn.classList.remove('btn-loading'); btn.disabled = false; return; }
    const descripcion = $('ep-desc').value.trim();
    const activo = $('ep-activo-toggle').classList.contains('active');
    const lat = parseFloat($('ep-lat').value) || null;
    const lng = parseFloat($('ep-lng').value) || null;
    let fotoFinal = $('ep-foto-url').value;
    if (window._adminPuestoNewFotoFile) {
      fotoFinal = await DB.uploadPhoto(window._adminPuestoNewFotoFile, `puestos/${monteId}/${Date.now()}_${window._adminPuestoNewFotoFile.name}`);
      window._adminPuestoNewFotoFile = null;
    }
    const data = { nombre, numero, descripcion, activo, lat, lng, fotoURL: fotoFinal };
    if (isNew) {
      await DB.createPuesto(monteId, data);
      toast('Puesto creado ✓', 'success');
    } else {
      await DB.updatePuesto(monteId, puestoId, data);
      toast('Puesto actualizado ✓', 'success');
    }
    navigate('admin_puestos', { monteId, monteNombre });
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
    btn.classList.remove('btn-loading'); btn.disabled = false;
  }
};

/* ══════════════════════════════════════════════════════════════
   PERFIL
   ══════════════════════════════════════════════════════════════ */
async function viewPerfil() {
  const p = App.profile;
  const role = p?.role || 'cazador';
  setTitle('Mi Perfil');

  // Para cazadores, cargar estado de solicitud y cuadrilla antes de renderizar
  let solicitud = null;
  let cuadrilla = null;
  if (role === 'cazador') {
    [solicitud, cuadrilla] = await Promise.all([
      DB.getSolicitudJefe(App.user.uid).catch(() => null),
      p?.cuadrillaId ? DB.getCuadrilla(p.cuadrillaId).catch(() => null) : null
    ]);
  }

  // Bloque HTML de solicitud de jefe (solo cazadores)
  let solicitudHtml = '';
  if (role === 'cazador') {
    if (!solicitud || solicitud.estado === 'rechazada') {
      solicitudHtml = `
      <div class="card mb-md" style="border-color:var(--accent-dk)">
        <div class="section-title mb-sm" style="color:var(--accent)">⭐ ¿Quieres ser Jefe de Cuadrilla?</div>
        <p style="font-size:.88rem;color:var(--text-muted);margin-bottom:var(--md)">
          Podrás crear jornadas, gestionar montes y asignar puestos al resto de cazadores.
          Tu solicitud será revisada por el administrador.
        </p>
        ${solicitud?.estado === 'rechazada' ? '<div class="form-hint" style="color:var(--danger);margin-bottom:var(--sm)">⚠️ Tu solicitud anterior fue rechazada. Puedes volver a solicitarlo.</div>' : ''}
        <button class="btn btn-outline btn-block" onclick="perfilSolicitarJefe()">
          Solicitar ser Jefe de Cuadrilla
        </button>
      </div>`;
    } else if (solicitud.estado === 'pendiente') {
      solicitudHtml = `
      <div class="card mb-md" style="border-color:var(--accent-dk)">
        <div style="display:flex;align-items:center;gap:var(--sm)">
          <span style="font-size:1.5rem">⏳</span>
          <div>
            <div style="font-weight:600;color:var(--accent)">Solicitud pendiente</div>
            <div style="font-size:.82rem;color:var(--text-muted)">Tu solicitud de Jefe de Cuadrilla está siendo revisada por el administrador.</div>
          </div>
        </div>
      </div>`;
    }
  }

  setContent(`
    <div class="view-container">
      <!-- Avatar con opción de cambiar foto -->
      <div style="text-align:center;padding:var(--lg) 0 var(--md)">
        <div style="position:relative;display:inline-block;margin-bottom:var(--md)">
          ${p?.fotoURL
            ? `<img id="pf-avatar-img" src="${p.fotoURL}" style="width:88px;height:88px;border-radius:50%;object-fit:cover;border:3px solid var(--accent);display:block">`
            : `<div id="pf-avatar-img" style="width:88px;height:88px;border-radius:50%;background:linear-gradient(135deg,var(--primary),var(--accent-dk));display:flex;align-items:center;justify-content:center;font-size:2.2rem;border:3px solid var(--border)">${(p?.nombre || '?').charAt(0).toUpperCase()}</div>`
          }
          <!-- Botón cámara superpuesto -->
          <label for="pf-foto-input" style="position:absolute;bottom:0;right:0;width:28px;height:28px;border-radius:50%;background:var(--accent);border:2px solid var(--surface);display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:.85rem" title="Cambiar foto">
            📷
          </label>
          <!-- Input oculto: acepta cámara + galería -->
          <input type="file" id="pf-foto-input" accept="image/*" capture="user" style="display:none" onchange="perfilPreviewFoto(this)">
        </div>
        <div style="font-size:.75rem;color:var(--text-muted);margin-bottom:2px">Toca 📷 para cambiar la foto</div>
        <div style="font-family:var(--font-display);font-size:1.3rem;color:var(--accent)">${p?.nombre || '—'}</div>
        <div style="margin-top:4px">${estadoBadge(role).replace('badge-gold','badge-muted')}</div>
      </div>

      <div class="card mb-md">
        <div class="form-group"><label class="form-label">Nombre</label><input id="pf-nombre" class="form-input" value="${p?.nombre || ''}"></div>
        <div class="form-group"><label class="form-label">Teléfono</label><input id="pf-tel" class="form-input" type="tel" value="${p?.telefono || ''}"></div>
        <div class="form-group"><label class="form-label">Nº Licencia de caza</label><input id="pf-licencia" class="form-input" value="${p?.licencia || ''}"></div>
        <div class="form-group"><label class="form-label">Email</label><input class="form-input" value="${p?.email || ''}" disabled></div>
        <button class="btn btn-primary btn-block mt-sm" id="btn-guardar-perfil" onclick="guardarPerfil()">Guardar cambios</button>
      </div>

      <!-- Fotos de la licencia de caza -->
      <div class="card mb-md">
        <div style="font-weight:700;font-size:.9rem;margin-bottom:var(--sm);display:flex;align-items:center;gap:6px">
          🪪 Fotos de la licencia de caza
          <span style="font-size:.72rem;font-weight:400;color:var(--text-muted)">(para mostrar al guarda civil)</span>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <!-- Anverso -->
          <div>
            <div style="font-size:.75rem;color:var(--text-muted);margin-bottom:4px;text-align:center">ANVERSO</div>
            <div id="pf-lic-anverso-wrap" style="position:relative;border-radius:var(--r-md);overflow:hidden;border:2px dashed var(--border);aspect-ratio:85/54;background:var(--surface-2);display:flex;align-items:center;justify-content:center;cursor:pointer"
                 onclick="${p?.licenciaAnverso ? `perfilVerFotoLicencia('${p.licenciaAnverso}','Anverso')` : "document.getElementById('pf-lic-anverso-input').click()"}">
              ${p?.licenciaAnverso
                ? `<img id="pf-lic-anverso-img" src="${p.licenciaAnverso}" style="width:100%;height:100%;object-fit:cover">`
                : `<div id="pf-lic-anverso-img" style="text-align:center;padding:10px;color:var(--text-muted)"><div style="font-size:1.6rem">📷</div><div style="font-size:.72rem;margin-top:4px">Añadir foto</div></div>`
              }
              ${p?.licenciaAnverso ? `<div style="position:absolute;bottom:4px;right:4px;background:rgba(0,0,0,.55);border-radius:4px;padding:2px 6px;font-size:.68rem;color:#fff">🔍 Ver</div>` : ''}
            </div>
            <div style="display:flex;gap:4px;margin-top:4px">
              <button class="btn btn-ghost" style="flex:1;font-size:.72rem;padding:4px" onclick="document.getElementById('pf-lic-anverso-input').click()">
                ${p?.licenciaAnverso ? '↺ Cambiar' : '📷 Añadir'}
              </button>
              ${p?.licenciaAnverso ? `<button class="btn btn-ghost" style="font-size:.72rem;padding:4px 8px;color:var(--danger)" onclick="perfilEliminarFotoLicencia('anverso')" title="Eliminar">🗑</button>` : ''}
            </div>
            <input type="file" id="pf-lic-anverso-input" accept="image/*" style="display:none" onchange="perfilPreviewLicencia(this,'anverso')">
          </div>
          <!-- Reverso -->
          <div>
            <div style="font-size:.75rem;color:var(--text-muted);margin-bottom:4px;text-align:center">REVERSO</div>
            <div id="pf-lic-reverso-wrap" style="position:relative;border-radius:var(--r-md);overflow:hidden;border:2px dashed var(--border);aspect-ratio:85/54;background:var(--surface-2);display:flex;align-items:center;justify-content:center;cursor:pointer"
                 onclick="${p?.licenciaReverso ? `perfilVerFotoLicencia('${p.licenciaReverso}','Reverso')` : "document.getElementById('pf-lic-reverso-input').click()"}">
              ${p?.licenciaReverso
                ? `<img id="pf-lic-reverso-img" src="${p.licenciaReverso}" style="width:100%;height:100%;object-fit:cover">`
                : `<div id="pf-lic-reverso-img" style="text-align:center;padding:10px;color:var(--text-muted)"><div style="font-size:1.6rem">📷</div><div style="font-size:.72rem;margin-top:4px">Añadir foto</div></div>`
              }
              ${p?.licenciaReverso ? `<div style="position:absolute;bottom:4px;right:4px;background:rgba(0,0,0,.55);border-radius:4px;padding:2px 6px;font-size:.68rem;color:#fff">🔍 Ver</div>` : ''}
            </div>
            <div style="display:flex;gap:4px;margin-top:4px">
              <button class="btn btn-ghost" style="flex:1;font-size:.72rem;padding:4px" onclick="document.getElementById('pf-lic-reverso-input').click()">
                ${p?.licenciaReverso ? '↺ Cambiar' : '📷 Añadir'}
              </button>
              ${p?.licenciaReverso ? `<button class="btn btn-ghost" style="font-size:.72rem;padding:4px 8px;color:var(--danger)" onclick="perfilEliminarFotoLicencia('reverso')" title="Eliminar">🗑</button>` : ''}
            </div>
            <input type="file" id="pf-lic-reverso-input" accept="image/*" style="display:none" onchange="perfilPreviewLicencia(this,'reverso')">
          </div>
        </div>
        <p style="font-size:.72rem;color:var(--text-muted);margin-top:var(--sm);margin-bottom:0">
          💡 Las fotos se guardan al pulsar "Guardar cambios" arriba
        </p>
      </div>

      <button class="btn btn-outline btn-block mb-sm" onclick="perfilCambiarPass()">🔑 Cambiar contraseña</button>
      <button class="btn btn-outline btn-block mb-sm" onclick="perfilAbrirSugerencia()">💡 Enviar sugerencia</button>

      ${solicitudHtml}

      ${role === 'cazador' ? `
      <div class="card mb-md" style="margin-top:var(--md)">
        <div style="display:flex;align-items:center;gap:var(--sm)">
          <span style="font-size:1.5rem">🎯</span>
          <div>
            <div style="font-weight:600;color:var(--text-2)">Mi Cuadrilla</div>
            <div style="font-size:.9rem;color:${cuadrilla ? 'var(--accent)' : 'var(--text-muted)'}">
              ${cuadrilla ? cuadrilla.nombre : 'Sin cuadrilla asignada'}
            </div>
            ${cuadrilla ? `<div style="font-size:.78rem;color:var(--text-muted)">Jefe: ${cuadrilla.jefeNombre || '—'}</div>` : ''}
          </div>
        </div>
      </div>` : ''}

      <button class="btn btn-danger btn-block mt-sm" onclick="Auth.logout()">Cerrar sesión</button>
    </div>`);
}

window.perfilPreviewFoto = function(input) {
  const file = input.files[0];
  if (!file) return;
  window._perfilFotoFile = file;
  const reader = new FileReader();
  reader.onload = e => {
    const avatar = $('pf-avatar-img');
    if (!avatar) return;
    // Reemplazar div de iniciales o img existente por una img con la preview
    const img = document.createElement('img');
    img.id = 'pf-avatar-img';
    img.src = e.target.result;
    img.style.cssText = 'width:88px;height:88px;border-radius:50%;object-fit:cover;border:3px solid var(--accent);display:block';
    avatar.replaceWith(img);
    toast('Foto seleccionada — guarda el perfil para subir', 'info');
  };
  reader.readAsDataURL(file);
};

/* ── Fotos de licencia ─────────────────────────────────────── */
window._perfilLicFiles = { anverso: null, reverso: null };

window.perfilPreviewLicencia = function(input, lado) {
  const file = input.files[0];
  if (!file) return;
  window._perfilLicFiles[lado] = file;
  const reader = new FileReader();
  reader.onload = e => {
    const wrap = $(`pf-lic-${lado}-wrap`);
    const old  = $(`pf-lic-${lado}-img`);
    if (!old) return;
    const img = document.createElement('img');
    img.id = `pf-lic-${lado}-img`;
    img.src = e.target.result;
    img.style.cssText = 'width:100%;height:100%;object-fit:cover';
    old.replaceWith(img);
    // Actualizar onclick del wrap para ver la preview
    if (wrap) wrap.onclick = () => perfilVerFotoLicencia(e.target.result, lado === 'anverso' ? 'Anverso' : 'Reverso');
    toast(`Foto ${lado} seleccionada — guarda el perfil`, 'info');
  };
  reader.readAsDataURL(file);
};

window.perfilVerFotoLicencia = function(url, titulo) {
  openModal(`
    <div style="text-align:center">
      <div class="modal-title" style="margin-bottom:var(--sm)">🪪 Licencia — ${titulo}</div>
      <img src="${url}" style="max-width:100%;max-height:60vh;border-radius:var(--r-md);object-fit:contain;border:2px solid var(--border)">
      <button class="btn btn-ghost btn-block mt-md" onclick="closeModal()">Cerrar</button>
    </div>`);
};

window.perfilEliminarFotoLicencia = function(lado) {
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div style="font-size:2rem;margin-bottom:var(--sm)">🗑</div>
      <div class="modal-title">¿Eliminar foto ${lado}?</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">Se eliminará la foto del ${lado} de la licencia.</p>
      <button class="btn btn-danger btn-block" onclick="perfilConfirmarEliminarLicencia('${lado}')">Sí, eliminar</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.perfilConfirmarEliminarLicencia = async function(lado) {
  closeModal();
  const key = lado === 'anverso' ? 'licenciaAnverso' : 'licenciaReverso';
  const oldUrl = App.profile?.[key];
  try {
    if (oldUrl) await DB.deletePhoto(oldUrl).catch(() => {});
    await DB.updateUser(App.user.uid, { [key]: null });
    App.profile = { ...App.profile, [key]: null };
    window._perfilLicFiles[lado] = null;
    toast(`Foto ${lado} eliminada ✓`, 'success');
    viewPerfil(); // Re-render
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

window.guardarPerfil = async function() {
  const btn = $('btn-guardar-perfil');
  btn.classList.add('btn-loading'); btn.disabled = true;
  try {
    const nombre   = $('pf-nombre').value.trim();
    const telefono = $('pf-tel').value.trim();
    const licencia = $('pf-licencia').value.trim();

    let fotoURL          = App.profile?.fotoURL          || null;
    let licenciaAnverso  = App.profile?.licenciaAnverso  || null;
    let licenciaReverso  = App.profile?.licenciaReverso  || null;

    // Subir foto de perfil si se seleccionó
    if (window._perfilFotoFile) {
      toast('Subiendo foto...', 'info');
      if (fotoURL) await DB.deletePhoto(fotoURL).catch(() => {});
      fotoURL = await DB.uploadPhoto(
        window._perfilFotoFile,
        `perfiles/${App.user.uid}_${Date.now()}.jpg`
      );
      window._perfilFotoFile = null;
    }

    // Subir foto anverso licencia si se seleccionó
    if (window._perfilLicFiles?.anverso) {
      toast('Subiendo anverso licencia...', 'info');
      if (licenciaAnverso) await DB.deletePhoto(licenciaAnverso).catch(() => {});
      licenciaAnverso = await DB.uploadPhoto(
        window._perfilLicFiles.anverso,
        `licencias/${App.user.uid}_anverso_${Date.now()}.jpg`
      );
      window._perfilLicFiles.anverso = null;
    }

    // Subir foto reverso licencia si se seleccionó
    if (window._perfilLicFiles?.reverso) {
      toast('Subiendo reverso licencia...', 'info');
      if (licenciaReverso) await DB.deletePhoto(licenciaReverso).catch(() => {});
      licenciaReverso = await DB.uploadPhoto(
        window._perfilLicFiles.reverso,
        `licencias/${App.user.uid}_reverso_${Date.now()}.jpg`
      );
      window._perfilLicFiles.reverso = null;
    }

    await DB.updateUser(App.user.uid, { nombre, telefono, licencia, fotoURL, licenciaAnverso, licenciaReverso });
    App.profile = { ...App.profile, nombre, telefono, licencia, fotoURL, licenciaAnverso, licenciaReverso };
    await App.user.updateProfile({ displayName: nombre, photoURL: fotoURL });
    toast('Perfil guardado ✓', 'success');
    viewPerfil(); // Re-render para mostrar las fotos actualizadas
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  } finally {
    btn.classList.remove('btn-loading'); btn.disabled = false;
  }
};

window.perfilCambiarPass = function() {
  const email = App.user?.email;
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div style="font-size:2rem;margin-bottom:var(--sm)">🔑</div>
      <div class="modal-title">Cambiar contraseña</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">
        Te enviaremos un enlace a <strong>${email}</strong> para que puedas establecer una nueva contraseña.
      </p>
      <button class="btn btn-primary btn-block" onclick="perfilConfirmarCambiarPass()">Enviar enlace</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.perfilConfirmarCambiarPass = async function() {
  closeModal();
  try {
    await Auth.resetPassword(App.user.email);
    toast('Enlace enviado a tu email ✓', 'success');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

window.perfilSolicitarJefe = function() {
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div style="font-size:2rem;margin-bottom:var(--sm)">⭐</div>
      <div class="modal-title">Solicitar Jefe de Cuadrilla</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">
        Tu solicitud se enviará al administrador. Recibirás el nuevo rol en cuanto sea aprobada.
      </p>
      <button class="btn btn-primary btn-block" onclick="perfilConfirmarSolicitarJefe()">Enviar solicitud</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.perfilConfirmarSolicitarJefe = async function() {
  closeModal();
  try {
    await DB.createSolicitudJefe(
      App.user.uid,
      App.profile?.nombre || App.user.displayName || '',
      App.user.email
    );
    toast('Solicitud enviada. El admin la revisará pronto ✓', 'success');
    // Recargar el perfil para mostrar el estado pendiente
    navigate('perfil');
  } catch(e) {
    toast(e.message || 'Error al enviar la solicitud', 'danger');
  }
};

window.perfilAbrirSugerencia = function() {
  openModal(`
    <div>
      <div class="modal-title">💡 Enviar sugerencia</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--md)">
        Cuéntanos qué te gustaría mejorar en CazaAPP.
      </p>
      <div class="form-group">
        <label class="form-label">Asunto</label>
        <input id="sug-asunto" class="form-input" maxlength="120" placeholder="Ej: Mejorar mapa de puestos">
      </div>
      <div class="form-group">
        <label class="form-label">Tu sugerencia</label>
        <textarea id="sug-mensaje" class="form-textarea" rows="5" maxlength="2000" placeholder="Escribe aquí tu propuesta..."></textarea>
      </div>
      <div class="modal-actions mt-sm">
        <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
        <button class="btn btn-primary" id="btn-enviar-sugerencia" onclick="perfilEnviarSugerencia()">Enviar</button>
      </div>
    </div>`);
};

window.perfilEnviarSugerencia = async function() {
  const btn = $('btn-enviar-sugerencia');
  const asunto = $('sug-asunto')?.value.trim() || '';
  const mensaje = $('sug-mensaje')?.value.trim() || '';

  if (!mensaje || mensaje.length < 8) {
    toast('Escribe una sugerencia un poco mas detallada', 'warning');
    return;
  }

  if (btn) {
    btn.classList.add('btn-loading');
    btn.disabled = true;
  }

  try {
    await DB.createSugerencia({
      uid: App.user.uid,
      nombre: App.profile?.nombre || App.user.displayName || '',
      email: App.user.email || '',
      asunto,
      mensaje,
      estado: 'nueva'
    });
    closeModal();
    toast('Gracias. Tu sugerencia se ha enviado ✓', 'success');
  } catch (e) {
    toast('Error al enviar sugerencia: ' + e.message, 'danger');
    if (btn) {
      btn.classList.remove('btn-loading');
      btn.disabled = false;
    }
  }
};

/* ══════════════════════════════════════════════════════════════
   ╔════════════════════════════════╗
   ║  CUADRILLAS (Admin)            ║
   ╚════════════════════════════════╝
   ══════════════════════════════════════════════════════════════ */

async function viewAdminCuadrillas() {
  setTitle('Cuadrillas');
  setContent(`
    <div class="view-container">
      <div class="stats-grid" id="admin-cuadrillas-stats">
        <div class="stat-card"><span class="stat-num">—</span>&nbsp;<span class="stat-lbl">Total</span></div>
        <div class="stat-card"><span class="stat-num">—</span>&nbsp;<span class="stat-lbl">Con jefe</span></div>
        <div class="stat-card"><span class="stat-num">—</span>&nbsp;<span class="stat-lbl">Sin jefe</span></div>
      </div>
      <div class="form-group">
        <input id="admin-cuadrillas-search" class="form-input" type="search" placeholder="🔍 Buscar cuadrilla…" oninput="adminFiltrarCuadrillas()">
      </div>
      <div id="cuadrillas-list"><div class="empty-state"><div class="spinner"></div></div></div>
    </div>
    <button class="fab" onclick="navigate('admin_cuadrilla_editar',{cuadrillaId:'nueva'})" title="Nueva cuadrilla">+</button>`);

  const [cuadrillas, allUsers] = await Promise.all([
    DB.getAllCuadrillas(),
    DB.getAllUsers()
  ]);
  window._adminCuadrillas = cuadrillas;
  window._adminCuadrillasUsers = allUsers;

  const statsEl = $('admin-cuadrillas-stats');
  if (statsEl) {
    const total    = cuadrillas.length;
    const conJefe  = cuadrillas.filter(c => c.jefeId).length;
    const sinJefe  = total - conJefe;
    statsEl.innerHTML = `
      <div class="stat-card"><span class="stat-num">${total}</span>&nbsp;<span class="stat-lbl">Total</span></div>
      <div class="stat-card"><span class="stat-num">${conJefe}</span>&nbsp;<span class="stat-lbl">Con jefe</span></div>
      <div class="stat-card" style="${sinJefe ? 'border-color:var(--danger)' : ''}">
        <span class="stat-num" style="${sinJefe ? 'color:var(--danger)' : ''}">${sinJefe}</span>&nbsp;<span class="stat-lbl">Sin jefe</span>
      </div>`;
  }

  adminRenderCuadrillas(cuadrillas);
}

function adminRenderCuadrillas(cuadrillas) {
  const container = $('cuadrillas-list');
  if (!container) return;
  const allUsers = window._adminCuadrillasUsers || [];
  const q = ($('admin-cuadrillas-search')?.value || '').toLowerCase();
  const filtered = q
    ? cuadrillas.filter(c =>
        (c.nombre || '').toLowerCase().includes(q) ||
        (c.jefeNombre || '').toLowerCase().includes(q))
    : cuadrillas;

  if (!filtered.length) {
    container.innerHTML = `<div class="empty-state">
      <div class="empty-icon">👥</div>
      <div class="empty-title">${q ? 'Sin resultados' : 'Sin cuadrillas'}</div>
      <div class="empty-text">${q ? '' : 'Pulsa el + para crear la primera cuadrilla'}</div></div>`;
    return;
  }

  container.innerHTML = filtered.map(c => {
    const miembros = allUsers.filter(u => u.cuadrillaId === c.id && u.role === 'cazador');
    const joinUrl = `${location.origin}/login.html?join=${c.codigoInvitacion}`;
    return `
    <div class="card cq-row mb-sm">
      <div class="cq-row-main">
        <div class="cq-row-title">${c.nombre}</div>
        <div class="cq-row-meta">Jefe: ${c.jefeNombre || '—'} · ${miembros.length} miembro${miembros.length !== 1 ? 's' : ''} · Código: ${c.codigoInvitacion || '—'}</div>
      </div>
      <div class="cq-row-actions">
        <button class="btn btn-sm btn-outline" onclick="navigate('admin_cuadrilla_editar',{cuadrillaId:'${c.id}'})">Editar</button>
        <button class="btn btn-sm btn-outline" onclick="adminCompartirCuadrilla('${c.id}','${(c.nombre || '').replace(/'/g, "\\'")}','${c.codigoInvitacion || ''}','${joinUrl}')">Compartir</button>
      </div>
    </div>`;
  }).join('');
}

window.adminFiltrarCuadrillas = function() { adminRenderCuadrillas(window._adminCuadrillas || []); };

window.adminGestionarMiembrosCuadrilla = async function(cuadrillaId) {
  const cuadrilla = (window._adminCuadrillas || []).find(c => c.id === cuadrillaId);
  const allUsers = await DB.getAllUsers();
  window._adminCuadrillasUsers = allUsers;
  const cazadores = allUsers.filter(u => u.role === 'cazador');
  const miembrosActuales = allUsers.filter(u => u.cuadrillaId === cuadrillaId && u.role === 'cazador');

  openModal(`
    <div class="modal-title">👥 Miembros de ${cuadrilla?.nombre || 'la cuadrilla'}</div>
    <p style="font-size:.8rem;color:var(--text-muted);margin-bottom:var(--md)">Marca los cazadores que pertenecen a esta cuadrilla</p>
    <div id="admin-miembros-cuadrilla-list" style="display:flex;flex-direction:column;gap:6px;max-height:46vh;overflow-y:auto">
      ${cazadores.map(u => `
        <label style="display:flex;align-items:center;gap:10px;padding:8px;background:var(--surface-2);border-radius:var(--r-md);cursor:pointer">
          <input type="checkbox" value="${u.id}" ${miembrosActuales.some(m => m.id === u.id) ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--accent)">
          <div style="min-width:0;flex:1">
            <div style="font-size:.88rem;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${u.nombre || u.email}</div>
            ${u.telefono ? `<div style="font-size:.74rem;color:var(--text-muted)">${u.telefono}</div>` : ''}
          </div>
          ${u.cuadrillaId && u.cuadrillaId !== cuadrillaId ? '<span class="badge badge-warning" style="font-size:.64rem">Otra cuadrilla</span>' : ''}
        </label>`).join('')}
    </div>
    <div class="modal-actions mt-md">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-primary" id="btn-save-miembros-cuadrilla" onclick="adminGuardarMiembrosCuadrilla('${cuadrillaId}')">Guardar</button>
    </div>`);
};

window.adminGuardarMiembrosCuadrilla = async function(cuadrillaId) {
  const btn = $('btn-save-miembros-cuadrilla');
  if (btn) { btn.classList.add('btn-loading'); btn.disabled = true; }
  const checksEls = document.querySelectorAll('#admin-miembros-cuadrilla-list input[type=checkbox]');
  const seleccionados = [...checksEls].filter(c => c.checked).map(c => c.value);

  try {
    const allUsers = await DB.getAllUsers();
    const ops = [];
    allUsers
      .filter(u => u.role === 'cazador' && u.cuadrillaId === cuadrillaId && !seleccionados.includes(u.id))
      .forEach(u => ops.push(DB.setUserCuadrilla(u.id, null)));
    seleccionados.forEach(uid => ops.push(DB.setUserCuadrilla(uid, cuadrillaId)));
    await Promise.all(ops);

    window._adminCuadrillasUsers = await DB.getAllUsers();
    adminRenderCuadrillas(window._adminCuadrillas || []);
    closeModal();
    toast('Miembros actualizados ✓', 'success');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
    if (btn) { btn.classList.remove('btn-loading'); btn.disabled = false; }
  }
};

window.adminCompartirCuadrilla = function(cuadrillaId, nombre, codigo, joinUrl) {
  const waText = encodeURIComponent(`Únete a la cuadrilla "${nombre}" en CazaAPP. Código: ${codigo}. Enlace: ${joinUrl}`);
  openModal(`
    <div class="modal-title">🔗 Compartir cuadrilla</div>
    <p style="font-size:.9rem;color:var(--text-2);margin-bottom:var(--sm)">${nombre}</p>
    <div class="squad-code-box" style="margin-bottom:var(--md)">
      <div class="squad-code-label">Código</div>
      <div class="squad-code-value">${codigo || '—'}</div>
    </div>
    <div class="modal-actions">
      <button class="btn btn-outline" onclick="jefeCopiarEnlace('${joinUrl}')">Copiar enlace</button>
      <a class="btn btn-success" href="https://wa.me/?text=${waText}" target="_blank" rel="noopener" style="text-decoration:none">WhatsApp</a>
    </div>
    <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cerrar</button>`);
};

async function viewAdminCuadrillaEditar({ cuadrillaId }) {
  const isNew = cuadrillaId === 'nueva';
  setTitle(isNew ? 'Nueva Cuadrilla' : 'Editar Cuadrilla');

  const [cuadrilla, allUsers] = await Promise.all([
    isNew ? null : DB.getCuadrilla(cuadrillaId),
    DB.getAllUsers()
  ]);

  const jefes    = allUsers.filter(u => u.role === 'jefe_cuadrilla' || u.role === 'admin');
  const cazadores = allUsers.filter(u => u.role === 'cazador');

  // Miembros actuales
  const miembrosActuales = isNew ? [] : allUsers.filter(u => u.cuadrillaId === cuadrillaId);

  setContent(`
    <div class="view-container">
      <div class="form-group">
        <label class="form-label">Nombre de la cuadrilla *</label>
        <input id="cq-nombre" class="form-input" type="text" placeholder="Ej: Cuadrilla del Monte Pardo" value="${cuadrilla?.nombre || ''}">
      </div>

      <div class="form-group">
        <label class="form-label">Descripción</label>
        <textarea id="cq-desc" class="form-textarea" rows="2" placeholder="Zona de caza, temporadas...">${cuadrilla?.descripcion || ''}</textarea>
      </div>

      <div class="form-group">
        <label class="form-label">Jefe de cuadrilla *</label>
        <select id="cq-jefe" class="form-select">
          <option value="">— Sin jefe asignado —</option>
          ${jefes.map(u => `<option value="${u.id}" data-nombre="${u.nombre || u.email}" ${cuadrilla?.jefeId === u.id ? 'selected' : ''}>${u.nombre || u.email} (${u.role === 'admin' ? 'Admin' : 'Jefe'})</option>`).join('')}
        </select>
      </div>

      <div class="form-group">
        <label class="form-label">Cazadores de la cuadrilla</label>
        <div id="cazadores-cuadrilla" style="display:flex;flex-direction:column;gap:6px;max-height:300px;overflow-y:auto;margin-top:6px">
          ${cazadores.map(u => `
            <label style="display:flex;align-items:center;gap:10px;padding:8px;background:var(--surface-2);border-radius:var(--r-md);cursor:pointer">
              <input type="checkbox" value="${u.id}" ${miembrosActuales.some(m => m.id === u.id) ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--accent)">
              <span style="font-size:.9rem">${u.nombre || u.email}</span>
              ${u.cuadrillaId && u.cuadrillaId !== cuadrillaId ? '<span class="badge badge-warning" style="margin-left:auto;font-size:.68rem">Otra cuadrilla</span>' : ''}
            </label>`).join('')}
        </div>
      </div>

      <div class="modal-actions mt-lg">
        <button class="btn btn-ghost" onclick="goBack()">Cancelar</button>
        <button class="btn btn-primary" id="btn-save-cuadrilla" onclick="adminGuardarCuadrilla('${cuadrillaId}')">
          ${isNew ? 'Crear Cuadrilla' : 'Guardar cambios'}
        </button>
      </div>

      ${!isNew ? `
      <div class="divider mt-lg"></div>
      <button class="btn btn-danger btn-block btn-sm" onclick="adminEliminarCuadrilla('${cuadrillaId}')">🗑 Eliminar cuadrilla</button>` : ''}
    </div>`);
}

window.adminGuardarCuadrilla = async function(cuadrillaId) {
  const isNew  = cuadrillaId === 'nueva';
  const nombre = $('cq-nombre').value.trim();
  const jefeSelect = $('cq-jefe');
  const jefeId = jefeSelect.value;
  const jefeNombre = jefeSelect.selectedOptions[0]?.dataset.nombre || '';

  if (!nombre) { toast('Escribe un nombre para la cuadrilla', 'warning'); return; }

  const btn = $('btn-save-cuadrilla');
  btn.classList.add('btn-loading'); btn.disabled = true;

  // Ids seleccionados en los checkboxes
  const checksEls = document.querySelectorAll('#cazadores-cuadrilla input[type=checkbox]');
  const seleccionados = [...checksEls].filter(c => c.checked).map(c => c.value);

  const descripcion = $('cq-desc')?.value.trim() || '';
  try {
    let id = cuadrillaId;
    if (isNew) {
      id = await DB.createCuadrilla({ nombre, descripcion, jefeId: jefeId || null, jefeNombre });
    } else {
      await DB.updateCuadrilla(cuadrillaId, { nombre, descripcion, jefeId: jefeId || null, jefeNombre });
    }

    // Asignar jefe a la cuadrilla
    if (jefeId) await DB.setUserCuadrilla(jefeId, id);

    // Asignar/desasignar cazadores
    const allUsers = await DB.getAllUsers();
    const batch_ops = [];

    // Cazadores que se desmarcaron (tenían esta cuadrilla)
    allUsers.filter(u => u.cuadrillaId === id && !seleccionados.includes(u.id))
      .forEach(u => batch_ops.push(DB.setUserCuadrilla(u.id, null)));

    // Cazadores marcados → asignar
    seleccionados.forEach(uid => batch_ops.push(DB.setUserCuadrilla(uid, id)));

    await Promise.all(batch_ops);

    toast(isNew ? '¡Cuadrilla creada! 🎯' : 'Cuadrilla actualizada ✓', 'success');
    navigate('admin_cuadrillas');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
    btn.classList.remove('btn-loading'); btn.disabled = false;
  }
};

window.adminEliminarCuadrilla = function(cuadrillaId) {
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div style="font-size:2rem;margin-bottom:var(--sm)">⚠️</div>
      <div class="modal-title">¿Eliminar cuadrilla?</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">
        Los cazadores no se borran, solo quedarán sin cuadrilla asignada.
      </p>
      <button class="btn btn-danger btn-block" onclick="adminConfEliminarCuadrilla('${cuadrillaId}')">Eliminar</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.adminConfEliminarCuadrilla = async function(cuadrillaId) {
  closeModal();
  try {
    await DB.deleteCuadrilla(cuadrillaId);
    toast('Cuadrilla eliminada', 'info');
    navigate('admin_cuadrillas');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

/* ── Vista: Mi Cuadrilla (Jefe) ──────────────────────────────── */
async function viewJefeMiCuadrilla() {
  setTitle('Mi Cuadrilla');
  setContent(`<div class="view-container"><div class="empty-state"><div class="spinner"></div></div></div>`);

  const uid     = App.user.uid;
  const profile = App.profile;

  let cuadrillas;
  try {
    cuadrillas = await DB.getAllCuadrillas();
  } catch(e) {
    // Mostrar formulario de creación aunque falle la consulta (usuario nuevo sin cuadrilla)
    console.error('getAllCuadrillas error:', e);
    cuadrillas = [];
  }
  const miCuadrilla = cuadrillas.find(c => c.jefeId === uid);

  if (!miCuadrilla) {
    setContent(`
      <div class="view-container">
        <div class="empty-state">
          <div class="empty-icon">👥</div>
          <div class="empty-title">Sin cuadrilla</div>
          <div class="empty-text">Pulsa el + para crear tu cuadrilla de caza</div>
        </div>
      </div>
      <button class="fab" onclick="navigate('jefe_nueva_cuadrilla')" title="Nueva cuadrilla">＋</button>`);
    return;
  }

  // Cuadrilla existente → panel de gestión
  let miembros = [];
  try {
    miembros = await DB.getMiembrosCuadrilla(miCuadrilla.id);
  } catch(e) { console.error('getMiembrosCuadrilla error:', e); }
  const cazadores = miembros.filter(u => u.role === 'cazador');
  const joinUrl   = `${location.origin}/login.html?join=${miCuadrilla.codigoInvitacion}`;
  const waText    = encodeURIComponent(`¡Únete a mi cuadrilla "${miCuadrilla.nombre}" en CazaAPP! Usa este enlace: ${joinUrl}`);

  setContent(`
    <div class="view-container">
      <div class="card cq-row mb-sm">
        <div class="cq-row-main">
          <div class="cq-row-title">${miCuadrilla.nombre}</div>
          <div class="cq-row-meta">Jefe: ${profile.nombre || profile.email} · ${cazadores.length} miembro${cazadores.length !== 1 ? 's' : ''} · Código: ${miCuadrilla.codigoInvitacion || '—'}</div>
        </div>
        <div class="cq-row-actions">
          <button class="btn btn-sm btn-outline" onclick="navigate('jefe_cuadrilla_editar',{cuadrillaId:'${miCuadrilla.id}'})">Editar</button>
          <button class="btn btn-sm btn-outline" onclick="jefeCompartirCuadrilla('${(miCuadrilla.nombre || '').replace(/'/g, "\\'")}', '${miCuadrilla.codigoInvitacion || ''}', '${joinUrl}', '${waText}')">Compartir</button>
        </div>
      </div>
    </div>`);
}

async function viewJefeNuevaCuadrilla() {
  setTitle('Nueva Cuadrilla');
  setContent(`
    <div class="view-container">
      <div class="form-group">
        <label class="form-label">Nombre de la cuadrilla *</label>
        <input id="ncq-nombre" class="form-input" type="text" placeholder="Ej: Cuadrilla del Monte Pardo">
      </div>
      <div class="form-group">
        <label class="form-label">Descripción</label>
        <textarea id="ncq-desc" class="form-textarea" placeholder="Zona de caza, temporadas habituales..."></textarea>
      </div>
      <div class="modal-actions mt-lg">
        <button class="btn btn-ghost" onclick="goBack()">Cancelar</button>
        <button class="btn btn-primary" id="btn-crear-cq" onclick="jefeCrearCuadrilla()">Crear cuadrilla</button>
      </div>
    </div>`);
}

window.jefeCrearCuadrilla = async function() {
  const nombre     = $('ncq-nombre')?.value.trim();
  const descripcion = $('ncq-desc')?.value.trim() || '';
  if (!nombre) { toast('El nombre es obligatorio', 'warning'); return; }
  const btn = $('btn-crear-cq');
  btn.classList.add('btn-loading'); btn.disabled = true;
  try {
    const id = await DB.createCuadrilla({
      nombre,
      descripcion,
      jefeId:     App.user.uid,
      jefeNombre: App.profile?.nombre || App.user.email
    });
    await DB.setUserCuadrilla(App.user.uid, id);
    toast('¡Cuadrilla creada! 🎯', 'success');
    navigate('jefe_mi_cuadrilla');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
    btn.classList.remove('btn-loading'); btn.disabled = false;
  }
};

async function viewJefeCuadrillaEditar({ cuadrillaId }) {
  setTitle('Editar Cuadrilla');
  setContent(`<div class="view-container"><div class="empty-state"><div class="spinner"></div></div></div>`);

  const [cuadrilla, allUsers] = await Promise.all([
    DB.getCuadrilla(cuadrillaId),
    DB.getAllUsers()
  ]);

  if (!cuadrilla) {
    setContent(`<div class="view-container"><div class="empty-state"><div class="empty-icon">⚠️</div><div class="empty-title">Cuadrilla no encontrada</div></div></div>`);
    return;
  }

  const uid = App.user.uid;
  if (cuadrilla.jefeId !== uid) {
    toast('No tienes permisos para editar esta cuadrilla', 'danger');
    navigate('jefe_mi_cuadrilla');
    return;
  }

  const cazadores = allUsers.filter(u => u.role === 'cazador');
  const miembrosActuales = cazadores.filter(u => u.cuadrillaId === cuadrillaId);
  const miembrosIds = new Set(miembrosActuales.map(u => u.id));
  const elegibles = cazadores.filter(u => !u.cuadrillaId || u.cuadrillaId === cuadrillaId);
  const joinUrl = `${location.origin}/login.html?join=${cuadrilla.codigoInvitacion || ''}`;
  const waText = encodeURIComponent(`¡Únete a mi cuadrilla "${cuadrilla.nombre || 'Cuadrilla'}" en CazaAPP! Usa este enlace: ${joinUrl}`);

  setContent(`
    <div class="view-container">
      <div class="form-group">
        <label class="form-label">Nombre de la cuadrilla *</label>
        <input id="jcq-nombre" class="form-input" type="text" value="${cuadrilla.nombre || ''}" placeholder="Ej: Cuadrilla del Monte Pardo">
      </div>

      <div class="form-group">
        <label class="form-label">Descripción</label>
        <textarea id="jcq-desc" class="form-textarea" rows="2" placeholder="Zona de caza, temporadas...">${cuadrilla.descripcion || ''}</textarea>
      </div>

      <div class="form-group">
        <label class="form-label">Miembros de la cuadrilla</label>
        <div id="jcq-miembros" style="display:flex;flex-direction:column;gap:6px;max-height:44vh;overflow-y:auto;margin-top:6px">
          ${elegibles.map(u => `
            <label style="display:flex;align-items:center;gap:10px;padding:8px;background:var(--surface-2);border-radius:var(--r-md);cursor:pointer">
              <input type="checkbox" value="${u.id}" ${miembrosIds.has(u.id) ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--accent)">
              <span style="font-size:.9rem">${u.nombre || u.email}</span>
            </label>`).join('')}
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">Invitar nuevos miembros</label>
        <div class="squad-code-box" style="margin-bottom:8px">
          <div class="squad-code-label">Código de invitación</div>
          <div class="squad-code-value">${cuadrilla.codigoInvitacion || '—'}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-outline" onclick="jefeCopiarEnlace('${joinUrl}')">Copiar enlace invitación</button>
          <a class="btn btn-success" href="https://wa.me/?text=${waText}" target="_blank" rel="noopener" style="text-decoration:none">Enviar por WhatsApp</a>
        </div>
      </div>

      <div class="modal-actions mt-lg">
        <button class="btn btn-ghost" onclick="goBack()">Cancelar</button>
        <button class="btn btn-primary" id="btn-jefe-save-cq" onclick="jefeGuardarCuadrilla('${cuadrillaId}')">Guardar cambios</button>
      </div>
    </div>`);
}

window.jefeGuardarCuadrilla = async function(cuadrillaId) {
  const nombre = $('jcq-nombre')?.value.trim();
  const descripcion = $('jcq-desc')?.value.trim() || '';
  if (!nombre) { toast('Escribe un nombre para la cuadrilla', 'warning'); return; }

  const btn = $('btn-jefe-save-cq');
  if (btn) { btn.classList.add('btn-loading'); btn.disabled = true; }

  const checksEls = document.querySelectorAll('#jcq-miembros input[type=checkbox]');
  const seleccionados = [...checksEls].filter(c => c.checked).map(c => c.value);

  try {
    await DB.updateCuadrilla(cuadrillaId, {
      nombre,
      descripcion,
      jefeId: App.user.uid,
      jefeNombre: App.profile?.nombre || App.user.email
    });

    const allUsers = await DB.getAllUsers();
    const cazadoresCuadrilla = allUsers.filter(u => u.role === 'cazador' && u.cuadrillaId === cuadrillaId);
    const ops = [];

    cazadoresCuadrilla
      .filter(u => !seleccionados.includes(u.id))
      .forEach(u => ops.push(DB.setUserCuadrilla(u.id, null)));

    seleccionados.forEach(uid => ops.push(DB.setUserCuadrilla(uid, cuadrillaId)));
    await Promise.all(ops);

    toast('Cuadrilla actualizada ✓', 'success');
    navigate('jefe_mi_cuadrilla');
  } catch (e) {
    toast('Error: ' + e.message, 'danger');
    if (btn) { btn.classList.remove('btn-loading'); btn.disabled = false; }
  }
};

window.jefeRenombrarCuadrilla = async function(cuadrillaId) {
  const nombre = document.getElementById('cq-rename')?.value.trim();
  if (!nombre) { toast('El nombre no puede estar vacío', 'warning'); return; }
  try {
    await DB.updateCuadrilla(cuadrillaId, { nombre });
    toast('Nombre actualizado ✓', 'success');
    navigate('jefe_mi_cuadrilla');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

window.jefeToggleEditarCuadrilla = function(editando) {
  $('cq-name-edit')?.classList.toggle('hidden', !editando);
  const btn = $('btn-edit-cq-name');
  if (btn) btn.classList.toggle('hidden', editando);
  if (editando) $('cq-rename')?.focus();
};

window.jefeCopiarEnlace = function(url) {
  navigator.clipboard?.writeText(url).then(() => toast('Enlace copiado ✓', 'success'))
    .catch(() => {
      // fallback para iOS
      const inp = document.createElement('input');
      inp.value = url; document.body.appendChild(inp);
      inp.select(); document.execCommand('copy');
      document.body.removeChild(inp);
      toast('Enlace copiado ✓', 'success');
    });
};

window.jefeCompartirCuadrilla = function(nombre, codigo, joinUrl, waText) {
  openModal(`
    <div class="modal-title">🔗 Compartir cuadrilla</div>
    <p style="font-size:.9rem;color:var(--text-2);margin-bottom:var(--sm)">${nombre}</p>
    <div class="squad-code-box" style="margin-bottom:var(--md)">
      <div class="squad-code-label">Código</div>
      <div class="squad-code-value">${codigo || '—'}</div>
    </div>
    <div class="modal-actions">
      <button class="btn btn-outline" onclick="jefeCopiarEnlace('${joinUrl}')">Copiar enlace</button>
      <a class="btn btn-success" href="https://wa.me/?text=${waText}" target="_blank" rel="noopener" style="text-decoration:none">WhatsApp</a>
    </div>
    <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cerrar</button>`);
};

window.jefeExpulsarCazador = function(uid, nombre) {
  openModal(`
    <div style="text-align:center;padding:var(--md) 0">
      <div class="modal-title">¿Expulsar a ${nombre}?</div>
      <p style="color:var(--text-muted);margin:var(--sm) 0 var(--lg)">El cazador quedará sin cuadrilla asignada.</p>
      <button class="btn btn-danger btn-block" onclick="jefeConfExpulsar('${uid}')">Expulsar</button>
      <button class="btn btn-ghost btn-block mt-sm" onclick="closeModal()">Cancelar</button>
    </div>`);
};

window.jefeConfExpulsar = async function(uid) {
  closeModal();
  try {
    await DB.setUserCuadrilla(uid, null);
    toast('Cazador eliminado de la cuadrilla', 'info');
    navigate('jefe_mi_cuadrilla');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
  }
};

window.jefeAnadirCazador = async function(cuadrillaId) {
  let allUsers = [];
  try { allUsers = await DB.getAllUsers(); } catch(e) {}
  const disponibles = allUsers.filter(u => u.role === 'cazador' && !u.cuadrillaId);
  if (!disponibles.length) {
    toast('No hay cazadores sin cuadrilla disponibles', 'info');
    return;
  }
  openModal(`
    <div class="modal-title">➕ Añadir cazadores</div>
    <p style="font-size:.82rem;color:var(--text-muted);margin-bottom:var(--md)">Cazadores sin cuadrilla asignada</p>
    <div style="display:flex;flex-direction:column;gap:6px;max-height:45vh;overflow-y:auto" id="add-caz-list">
      ${disponibles.map(u => `
        <label style="display:flex;align-items:center;gap:10px;padding:8px 10px;background:var(--surface-2);border-radius:var(--r-md);cursor:pointer">
          <input type="checkbox" value="${u.id}" style="width:18px;height:18px;accent-color:var(--accent);flex-shrink:0">
          <div style="min-width:0">
            <div style="font-size:.9rem;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${u.nombre || u.email}</div>
            ${u.telefono ? `<div style="font-size:.75rem;color:var(--text-muted)">${u.telefono}</div>` : ''}
          </div>
        </label>`).join('')}
    </div>
    <div class="modal-actions mt-md">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn btn-primary" id="btn-confirm-add-caz" onclick="jefeConfirmarAnadir('${cuadrillaId}')">Añadir</button>
    </div>`);
};

window.jefeConfirmarAnadir = async function(cuadrillaId) {
  const checks = document.querySelectorAll('#add-caz-list input[type=checkbox]:checked');
  const uids = [...checks].map(c => c.value);
  if (!uids.length) { toast('Selecciona al menos un cazador', 'warning'); return; }
  const btn = $('btn-confirm-add-caz');
  btn.classList.add('btn-loading'); btn.disabled = true;
  try {
    await Promise.all(uids.map(u => DB.setUserCuadrilla(u, cuadrillaId)));
    closeModal();
    toast(`${uids.length} cazador${uids.length > 1 ? 'es añadidos' : ' añadido'} ✓`, 'success');
    navigate('jefe_mi_cuadrilla');
  } catch(e) {
    toast('Error: ' + e.message, 'danger');
    btn.classList.remove('btn-loading'); btn.disabled = false;
  }
};

/* ══════════════════════════════════════════════════════════════
   MAPA DE VISTAS (Router)
   ══════════════════════════════════════════════════════════════ */
const VIEWS = {
  // Cazador
  cazador_inicio:            viewCazadorInicio,
  cazador_jornada_detalle:   viewCazadorJornadaDetalle,
  cazador_mi_puesto:         viewCazadorMiPuesto,
  cazador_navegar:           viewCazadorNavegar,
  cazador_navegar_encuentro: viewCazadorNavegarEncuentro,

  // Jefe de cuadrilla
  jefe_jornadas:             viewJefeJornadas,
  jefe_nueva_jornada:        viewJefeNuevaJornada,
  jefe_jornada_detalle:      viewJefeJornadaDetalle,
  jefe_sorteo:               viewJefeSorteo,
  jefe_montes:               viewJefeMontes,
  jefe_nuevo_monte:          viewJefeNuevoMonte,
  jefe_monte_detalle:        viewJefeMonteDetalle,
  jefe_nuevo_puesto:         viewJefeNuevoPuesto,
  jefe_puesto_detalle:       viewJefePuestoDetalle,
  jefe_puestos_lista:        viewJefePuestosLista,
  jefe_puestos_de_monte:     viewJefePuestosDelMonte,

  // Admin
  admin_usuarios:            viewAdminUsuarios,
  admin_usuario_detalle:     viewAdminUsuarioDetalle,
  admin_montes:              viewAdminMontes,
  admin_editar_monte:        viewAdminEditarMonte,
  admin_puestos:             viewAdminPuestos,
  admin_editar_puesto:       viewAdminEditarPuesto,
  admin_cuadrillas:          viewAdminCuadrillas,
  admin_cuadrilla_editar:    viewAdminCuadrillaEditar,

  // Jefe
  jefe_nueva_cuadrilla:      viewJefeNuevaCuadrilla,
  jefe_mi_cuadrilla:         viewJefeMiCuadrilla,
  jefe_cuadrilla_editar:     viewJefeCuadrillaEditar,

  // Shared
  perfil:                    viewPerfil
};

/* ══════════════════════════════════════════════════════════════
   BOOT — Inicialización de la App
   ══════════════════════════════════════════════════════════════ */
async function boot() {
  // Escuchar estado de autenticación
  Auth.onStateChanged(async user => {
    if (!user) {
      // No autenticado → ir a login
      window.location.href = 'login.html';
      return;
    }

    App.user = user;

    // Cargar perfil de Firestore
    let profile = await DB.getUser(user.uid);

    // Si no existe el doc (primer login social, etc.) crearlo básico
    if (!profile) {
      await DB.setUser(user.uid, {
        uid:    user.uid,
        email:  user.email,
        nombre: user.displayName || user.email.split('@')[0],
        role:   'cazador',
        activo: true,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      profile = await DB.getUser(user.uid);
    }

    if (!profile.activo) {
      toast('Tu cuenta está desactivada. Contacta con el administrador.', 'danger');
      await Auth.logout();
      return;
    }

    App.profile = profile;

    // Mostrar nombre y rol en el header
    const userInfoEl = $('header-user-info');
    if (userInfoEl) {
      const rolTexto = { cazador: 'Cazador', jefe_cuadrilla: 'Jefe de Cuadrilla', admin: 'Administrador' };
      userInfoEl.textContent = `${profile.nombre || profile.email}  ·  ${rolTexto[profile.role] || profile.role}`;
    }
    $('app-loading').classList.add('hidden');
    $('app-header').classList.remove('hidden');
    $('tab-bar').classList.remove('hidden');
    $('app-main').classList.remove('hidden');

    // Botón logout del header
    $('app-header').querySelector('.btn-logout').onclick = () => Auth.logout();
    // Botón atrás
    $('app-header').querySelector('.btn-back').onclick   = () => goBack();

    // Navegar a la vista inicial según rol
    const homeViews = {
      cazador:        'cazador_inicio',
      jefe_cuadrilla: 'jefe_jornadas',
      admin:          'admin_usuarios'
    };
    navigate(homeViews[profile.role] || 'cazador_inicio', {}, false);

    // Toast de bienvenida si user acaba de unirse a una cuadrilla via  enlace
    const joinedCq = sessionStorage.getItem('joinedCuadrilla');
    if (joinedCq) {
      sessionStorage.removeItem('joinedCuadrilla');
      setTimeout(() => toast(`¡Te has unido a "${joinedCq}"! 🎯`, 'success'), 800);
    }
  });
}

document.addEventListener('DOMContentLoaded', boot);
