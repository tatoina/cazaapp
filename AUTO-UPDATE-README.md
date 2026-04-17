# Sistema de Actualización Automática CazaAPP

## Cómo funciona

El sistema detecta automáticamente **cada cambio que despliegas** sin que tengas que hacer nada manual:

1. **Los clientes (PC y móviles) comprueban la versión cada 30 segundos**
2. Si hay un cambio, **aparece el banner automáticamente**
3. Al pulsar, **fuerza actualización garantizada** limpiando SW y caché

## Workflow para cada deploy

### Opción 1: Automático (recomendado)

```bash
# 1. Haz tus cambios en los archivos (JS, CSS, HTML, etc.)

# 2. Ejecuta el script que bumpeá el timestamp automáticamente
.\update-deploy-ts.ps1

# 3. Desplega
firebase deploy --only hosting

# ¡Listo! El banner aparecerá en PC y móviles en los próximos 30s
```

### Opción 2: Manual (si lo prefieres)

Si no quieres usar el script, simplemente edita `index.html` y `login.html`:
- En cada archivo, encuentra `<meta id="deploy-ts" content="..."`
- Cambia el número por otro cualquiera (p.ej. incrementa en 1)
- Saved y deploy

## Qué sucede tras el deploy

| Momento | Cliente (PC o móvil) | Acción |
|---------|----------------------|--------|
| **Justo después** | Continúa como normal | - |
| **En 30 segundos** | Check automático detecta nuevo timestamp | Banner aparece |
| **Usuario toca banner** | Desregistra SWs antiguos, limpia caché | Recarga total |
| **Después de recarga** | Carga de v37 pura con assets nuevos | ✅ Update completó |

## Si el banner NO aparece en 30s

**En PC:**
- Abre DevTools (F12)
- Ve a Application → Storage
- Limpia todo (Clear all)
- Recarga la página

**En móvil:**
- Cierra completamente la app/PWA
- Vuelve a abrirla
- Debería detectar el cambio en los próximos 30s

## Archivos importantes

- `index.html` — App principal
- `login.html` — Pantalla de login
- `update-deploy-ts.ps1` — Script que bumpeá timestamps (✅ usar antes de cada deploy)
- `service-worker.js` — Gestión de caché y actualizaciones

## Notas

- El timestamp es solo para detección. La versión real sigue siendo `v37` en las URLs de assets
- Si necesitas hacer otro bump de versión (v38, v39...), edita en:
  - `index.html`: `?v=38`
  - `login.html`: `?v=38`
  - `service-worker.js`: `CACHE_NAME` y `CACHE_URLS`
  - `js/app.js`: `APP_VERSION = '3.8'`

---

**Resumen:** Cada deploy es detectado automáticamente. El cliente ve el banner sin intervención. El update es garantizado. 🚀
