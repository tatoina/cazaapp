/* ============================================================
   CAZAAPP — Maps & GPS Module
   Usa Leaflet.js con OpenTopoMap (topográfico, ideal para monte)
   Fallback: OpenStreetMap estándar
   ============================================================ */

'use strict';

const Maps = {

  _instances: {},     // map instances por containerId
  _watchIds:  {},     // GPS watch IDs
  _userMarkers: {},   // Marcadores de posición del usuario

  /* ─── Tiles disponibles ─────────────────────────────────── */
  TILES: {
    topo: {
      url:   'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
      attr:  '© <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
      maxZ:  17,
      label: '🗺 Topográfico'
    },
    osm: {
      url:   'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      attr:  '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZ:  19,
      label: '📍 Estándar'
    },
    satellite: {
      url:   'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attr:  '© Esri — Satellite imagery',
      maxZ:  18,
      label: '🛰 Satélite'
    }
  },

  /* ─── Inicializar mapa ──────────────────────────────────── */
  init(containerId, options = {}) {
    const {
      lat         = 40.4168,
      lng         = -3.7038,
      zoom        = 14,
      tile        = 'topo',
      interactive = true,
      layerControl = true
    } = options;

    // Destruir instancia anterior si existe
    this.destroy(containerId);

    const map = L.map(containerId, {
      center:          [lat, lng],
      zoom,
      zoomControl:     true,
      attributionControl: true,
      tap:             true,   // gestos iOS
      dragging:        interactive,
      scrollWheelZoom: interactive,
      doubleClickZoom: interactive
    });

    // Tile por defecto
    const defaultTile = this.TILES[tile] || this.TILES.topo;
    const baseLayer   = L.tileLayer(defaultTile.url, {
      attribution: defaultTile.attr,
      maxZoom:     defaultTile.maxZ
    }).addTo(map);

    // Control de capas si se pide
    if (layerControl && interactive) {
      const baseLayers = {};
      Object.values(this.TILES).forEach(t => {
        baseLayers[t.label] = L.tileLayer(t.url, { attribution: t.attr, maxZoom: t.maxZ });
      });
      baseLayers[defaultTile.label] = baseLayer;
      L.control.layers(baseLayers, {}, { position: 'topright' }).addTo(map);
    }

    this._instances[containerId] = map;
    return map;
  },

  /* ─── Obtener instancia ─────────────────────────────────── */
  get(containerId) {
    return this._instances[containerId] || null;
  },

  /* ─── Destruir instancia ────────────────────────────────── */
  destroy(containerId) {
    if (this._instances[containerId]) {
      this._instances[containerId].remove();
      delete this._instances[containerId];
    }
    this.stopWatch(containerId);
  },

  /* ─── Invalidate size (cuando el container cambia visibilidad) ── */
  invalidate(containerId) {
    const map = this._instances[containerId];
    if (map) {
      setTimeout(() => map.invalidateSize(), 100);
    }
  },

  /* ══════════════════════════════════════════════════════════
     GPS — Posicionamiento
     ══════════════════════════════════════════════════════════ */

  /* Obtener posición actual una vez */
  getCurrentPosition(highAccuracy = true) {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('Tu dispositivo no soporta GPS'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        pos => resolve({
          lat:      pos.coords.latitude,
          lng:      pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy),
          altitude: pos.coords.altitude
        }),
        err => {
          const msgs = {
            1: 'Debes permitir el acceso al GPS en tu navegador',
            2: 'No se pudo obtener la posición GPS. Comprueba la señal',
            3: 'Tiempo agotado obteniendo el GPS. Inténtalo de nuevo'
          };
          reject(new Error(msgs[err.code] || `Error de GPS: ${err.message}`));
        },
        {
          enableHighAccuracy: highAccuracy,
          timeout:            20000,
          maximumAge:         0
        }
      );
    });
  },

  /* Seguimiento continuo de posición */
  startWatch(containerId, callback) {
    if (!navigator.geolocation) return;
    this.stopWatch(containerId);

    const id = navigator.geolocation.watchPosition(
      pos => callback({
        lat:      pos.coords.latitude,
        lng:      pos.coords.longitude,
        accuracy: Math.round(pos.coords.accuracy)
      }),
      err => console.warn('GPS watch error:', err.message),
      { enableHighAccuracy: true, maximumAge: 5000 }
    );
    this._watchIds[containerId] = id;
    return id;
  },

  stopWatch(containerId) {
    if (this._watchIds[containerId] != null) {
      navigator.geolocation.clearWatch(this._watchIds[containerId]);
      delete this._watchIds[containerId];
    }
  },

  /* ══════════════════════════════════════════════════════════
     MARCADORES
     ══════════════════════════════════════════════════════════ */

  /* Marcador numerado para puesto */
  createPuestoMarker(lat, lng, numero, nombre, color = '#c9a227') {
    const icon = L.divIcon({
      className: '',
      html: `<div style="
        width:38px;height:38px;
        border-radius:50% 50% 50% 0;
        transform:rotate(-45deg);
        background:${color};
        border:2.5px solid white;
        box-shadow:0 3px 10px rgba(0,0,0,.55);
        display:flex;align-items:center;justify-content:center;">
        <span style="transform:rotate(45deg);color:white;font-weight:700;font-size:13px;line-height:1">${numero}</span>
      </div>`,
      iconSize:    [38, 38],
      iconAnchor:  [19, 38],
      popupAnchor: [0, -40]
    });
    return L.marker([lat, lng], { icon })
      .bindPopup(`<b>Puesto ${numero}</b><br>${nombre}`, { className: 'cazaapp-popup' });
  },

  /* Marcador de posición del usuario (punto azul pulsante) */
  createUserMarker(lat, lng, accuracy) {
    const icon = L.divIcon({
      className: '',
      html: `<div style="position:relative;width:24px;height:24px;">
        <div style="
          position:absolute;inset:0;
          border-radius:50%;
          background:rgba(66,133,244,.25);
          animation:gps-ring 2s ease-out infinite;">
        </div>
        <div style="
          position:absolute;
          top:4px;left:4px;
          width:16px;height:16px;
          border-radius:50%;
          background:#4285f4;
          border:2.5px solid white;
          box-shadow:0 2px 6px rgba(0,0,0,.4);">
        </div>
      </div>`,
      iconSize:   [24, 24],
      iconAnchor: [12, 12]
    });
    const marker  = L.marker([lat, lng], { icon, zIndexOffset: 1000 });
    if (accuracy) {
      const circle = L.circle([lat, lng], {
        radius:      accuracy,
        color:       '#4285f4',
        fillColor:   '#4285f4',
        fillOpacity: 0.06,
        weight:      1
      });
      marker._accuracyCircle = circle;
    }
    return marker;
  },

  /* Actualizar posición del marcador de usuario */
  updateUserPosition(containerId, lat, lng, accuracy) {
    const map = this._instances[containerId];
    if (!map) return;

    // Eliminar marcador anterior
    if (this._userMarkers[containerId]) {
      const old = this._userMarkers[containerId];
      map.removeLayer(old);
      if (old._accuracyCircle) map.removeLayer(old._accuracyCircle);
    }

    // Crear nuevo marcador
    const marker = this.createUserMarker(lat, lng, accuracy);
    marker.addTo(map);
    if (marker._accuracyCircle) marker._accuracyCircle.addTo(map);
    this._userMarkers[containerId] = marker;

    return marker;
  },

  /* Marcador seleccionable (para picker) */
  createPickerMarker(lat, lng) {
    const icon = L.divIcon({
      className: '',
      html: `<div style="
        width:36px;height:36px;
        border-radius:50%;
        background:linear-gradient(135deg,#c9a227,#9a7a1a);
        border:3px solid white;
        box-shadow:0 3px 12px rgba(0,0,0,.5);
        display:flex;align-items:center;justify-content:center;
        font-size:16px;cursor:grab;">
        📍
      </div>`,
      iconSize:   [36, 36],
      iconAnchor: [18, 18]
    });
    return L.marker([lat, lng], { icon, draggable: true });
  },

  /* ══════════════════════════════════════════════════════════
     PICKER — Seleccionar ubicación en el mapa
     ══════════════════════════════════════════════════════════ */

  setupPicker(containerId, initialLat, initialLng, onPick) {
    const map = this._instances[containerId];
    if (!map) return null;

    const startLat = initialLat || 40.4168;
    const startLng = initialLng || -3.7038;

    const marker = this.createPickerMarker(startLat, startLng).addTo(map);

    // Arrastrar el marcador
    marker.on('dragend', () => {
      const ll = marker.getLatLng();
      if (onPick) onPick({ lat: ll.lat, lng: ll.lng });
    });

    // Clic en el mapa mueve el marcador
    map.on('click', e => {
      marker.setLatLng(e.latlng);
      if (onPick) onPick({ lat: e.latlng.lat, lng: e.latlng.lng });
    });

    // Si hay posición inicial válida, centrar el mapa
    if (initialLat && initialLng) map.setView([initialLat, initialLng], 16);

    return marker;
  },

  /* ══════════════════════════════════════════════════════════
     NAVEGACIÓN
     ══════════════════════════════════════════════════════════ */

  /* Dibujar línea de ruta (usuario → puesto) */
  drawRoute(containerId, fromLat, fromLng, toLat, toLng) {
    const map = this._instances[containerId];
    if (!map) return null;

    const line = L.polyline(
      [[fromLat, fromLng], [toLat, toLng]],
      { color: '#c9a227', weight: 3, opacity: .85, dashArray: '10, 8' }
    ).addTo(map);

    // Fitbounds mostrando ambos puntos con padding
    map.fitBounds([[fromLat, fromLng], [toLat, toLng]], { padding: [48, 48] });

    return line;
  },

  /* Calcular distancia en metros entre dos coords */
  distance(lat1, lng1, lat2, lng2) {
    const R   = 6371000; // metros
    const φ1  = lat1 * Math.PI / 180;
    const φ2  = lat2 * Math.PI / 180;
    const Δφ  = (lat2 - lat1) * Math.PI / 180;
    const Δλ  = (lng2 - lng1) * Math.PI / 180;
    const a   = Math.sin(Δφ/2)**2 + Math.cos(φ1)*Math.cos(φ2)*Math.sin(Δλ/2)**2;
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)));
  },

  /* Formatear distancia legible */
  formatDistance(meters) {
    return meters < 1000
      ? `${meters} m`
      : `${(meters / 1000).toFixed(2)} km`;
  },

  /* Abrir navegación nativa (Google Maps / Apple Maps) */
  openNativeNav(lat, lng, nombre) {
    // En iOS abre Apple Maps, en Android Google Maps
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
    const url   = isIOS
      ? `maps://maps.apple.com/?daddr=${lat},${lng}&dirflg=w`
      : `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=walking`;
    window.open(url, '_blank');
  },

  /* ── Añadir CSS para animación GPS ring al <head> ── */
  injectStyles() {
    if (document.getElementById('maps-css')) return;
    const s  = document.createElement('style');
    s.id     = 'maps-css';
    s.textContent = `
      @keyframes gps-ring {
        0%   { transform:scale(1);   opacity:.6; }
        100% { transform:scale(2.5); opacity:0;  }
      }
      .cazaapp-popup .leaflet-popup-content-wrapper {
        background:#152815; color:#f0ede0; border:1px solid rgba(201,162,39,.3);
        border-radius:10px; box-shadow:0 4px 16px rgba(0,0,0,.6);
      }
      .cazaapp-popup .leaflet-popup-tip { background:#152815; }
    `;
    document.head.appendChild(s);
  }
};

// Inyectar estilos al cargar
document.addEventListener('DOMContentLoaded', () => Maps.injectStyles());
