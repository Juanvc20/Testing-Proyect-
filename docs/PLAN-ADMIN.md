# Plan de trabajo: panel administrativo

Estado: **ejecutado** (fases 0 a 4, con un ciclo de correcciones y una re-auditoría). Decisiones del dueño: un solo administrador con credenciales propias; una sola tienda (AutoCore); la tienda actual no cambia de diseño; datos internos protegidos con sesión; vistas antiguas con aviso y enlace al login. Resultado de la auditoría final: ver `docs/QA-REPORT-REGRESION.md`.

## Punto de partida (ya existe)
- Backend Node + Express en capas (`server/src/domain`, `repositories`, `services`, `http`), datos en JSON, 19 tests.
- Tienda pública en `client/` (landing, catálogo, carrito) y vistas de operación (inventario, requisa, quejas) sin login.
- No hay autenticación, ni actualizaciones en vivo, ni historial de movimientos de stock.
- No es un repositorio git: el aislamiento entre agentes se logra con dueños de archivos y verificación por huellas (ver abajo).

## Reglas de coordinación
1. **Orden estricto y secuencial:** Fase 0 → Agente 1 → Agente 2 → Agente 3 → Fase 4. Un agente no arranca hasta que el anterior termine y yo verifique su entrega.
2. **Cada archivo tiene un solo dueño** (tabla siguiente). Un agente que necesite cambiar un archivo ajeno no lo toca: lo reporta y yo decido.
3. **Contrato primero:** yo escribo `docs/CONTRACT.md` (API, evento en vivo y atributos del DOM) antes de lanzar a nadie. Los agentes implementan contra el contrato, no entre sí.
4. **Verificación por huellas:** antes y después de cada agente calculo el hash de todos los archivos del proyecto; si cambió algo fuera de su zona, la entrega se rechaza y se revierte.
5. **Puertos y datos separados:** Agente 1 usa el puerto 3001 y Agente 3 el 3100, ambos con `DATA_FILE` temporal, para no pisar `server/data/db.json`.
6. **Sin inventar datos:** si un agente encuentra un dato faltante, se detiene y me lo devuelve; yo te lo pregunto.

## Mapa de dueños
| Zona | Dueño | Notas |
|---|---|---|
| `docs/CONTRACT.md`, `docs/PLAN-ADMIN.md` | Arquitecto (yo) | Sin código de aplicación |
| `server/src/**`, `server/tests/**` | Agente 1 | Auth, movimientos de stock, eventos en vivo |
| `client/js/live.js`, `client/js/admin/**` | Agente 1 | Solo lógica: sin HTML ni CSS |
| `client/js/components/ui.js`, `main.js`, `views/store.js`, `views/catalog.js` | Agente 1 | Solo para enganchar la suscripción en vivo: añadir atributos `data-*` y un hook, sin tocar clases ni estilos |
| `client/admin/*.html` | Agente 2 | Login y shell del panel |
| `client/css/admin/**` | Agente 2 | CSS nuevo; importa los tokens existentes |
| `client/css/tokens.css`, `base.css`, `layout.css`, `components.css` | Nadie (congelados) | Nota del dueño: "deja el diseño tal cual como está" |
| `docs/QA-REPORT.md` | Agente 3 | Único archivo que escribe; el resto, solo lectura |

## Fase 0 · Arquitecto: contratos (yo)
- Entregables: `docs/CONTRACT.md` con tres secciones.
  1. **API:** `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/me`, `POST /api/parts/:sku/stock` (`{ delta, reason }`), `GET /api/parts/:sku/movements`, `PATCH /api/parts/:sku/price`, `GET /api/events` (flujo en vivo).
  2. **Evento en vivo (SSE):** `stock.changed` y `price.changed` con `{ sku, stock, inTransit, price, at }`.
  3. **Atributos del DOM:** ids y `data-*` que el HTML del Agente 2 debe exponer y que el JS del Agente 1 busca (por ejemplo `data-admin-view`, `data-price-input`, `data-stock-delta`).
- Salida: contrato revisado y huellas iniciales guardadas.

## Fase 1 · Agente 1, arquitecto web (código)
Funciones pedidas:
1. **Panel de inventario:** alta, edición y baja de piezas, protegido por login (reutiliza `InventoryService`).
2. **Stock automático:** operación de entrada y salida de unidades; el stock se recalcula en el servidor, nunca puede quedar negativo, y cada cambio deja un movimiento (fecha, cantidad, motivo, quién). Alta de pieza con stock inicial y eliminación generan sus movimientos.
3. **Actualización en vivo:** el servidor emite eventos SSE (sin dependencias nuevas); la landing y el catálogo se suscriben con `EventSource`, actualizan stock y precio de las tarjetas sin recargar y se reconectan solos si se corta la conexión.
4. **Cambio de precio por el administrador:** servicio y endpoint con validación (precio ≥ costo) y evento en vivo. La interfaz la pone el Agente 2.

Tareas internas:
- Dominio: `domain/stockMovement.js`, reglas de entrada y salida.
- Repositorio y servicio: `stockService.js`, `authService.js`, `eventBus.js`.
- HTTP: rutas y controladores nuevos; middleware de sesión para `/api/admin/*` y para las operaciones que modifican datos.
- Cliente: `client/js/live.js` (suscripción) y `client/js/admin/*` (lógica del panel, enlazada a los atributos del contrato).
- Tests: dominio, servicios, autenticación y emisión de eventos.
- Criterio de salida: `npm test` en verde, API probada con peticiones reales, informe de qué atributos del DOM espera del Agente 2.

## Fase 2 · Agente 2, desarrollador de interfaz (HTML + CSS)
Funciones pedidas:
1. **Login moderno para administradores:** `client/admin/login.html`, accesible, con estados de error y de carga.
2. **Transiciones fluidas:** solo CSS (transiciones, animaciones y `@view-transition`), respetando `prefers-reduced-motion`.
3. **Panel lateral intuitivo:** `client/admin/index.html` con barra lateral (Inventario, Movimientos, Precios, Requisa, Quejas), colapsable, con estado activo visible y adaptación a móvil.
4. **Edición de precios:** tabla o lista con campo de precio por pieza, margen visible y confirmación visual, marcada con los atributos del contrato.

Restricciones: sin JavaScript de lógica; no toca los 4 CSS congelados, solo los importa; mismo lenguaje visual que la tienda (tokens actuales, modo claro y oscuro).
- Criterio de salida: ambas páginas se abren sin errores y exponen todos los atributos del contrato.

## Fase 3 · Agente 3, QA e integrador
Recibe el HTML/CSS del Agente 2 y el código del Agente 1.
1. **Cobertura:** matriz funcionalidad → evidencia (archivo y línea) para cada punto pedido al Agente 1.
2. **Integración:** cada atributo del contrato existe en el HTML y lo usa el JS; flujos probados de punta a punta (login, entrada y salida de stock, cambio de precio, evento en vivo visible en la landing).
3. **Defectos:** lista priorizada con el agente dueño de cada uno, pasos para reproducir y resultado esperado.
- Salida: `docs/QA-REPORT.md`. No corrige nada; solo informa.

## Fase 4 · Arquitecto: cierre
- Reenvío de defectos a su dueño (un ciclo de corrección), nueva verificación por huellas y repetición de la prueba fallida.
- Entrega al dueño con lo hecho, lo no verificado y lo que queda fuera.

## Datos pendientes (bloquean el arranque)
1. **Cómo entran los administradores.** No inventaré credenciales.
2. **Alcance de "deja el diseño tal cual".** Choca con pedir un login y un panel lateral nuevos.
3. **Una tienda o varios negocios.** La idea de producto habla de crear sitios para pequeñas empresas; el código actual es una sola tienda.
