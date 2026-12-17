# Contrato del panel administrativo

Documento de referencia para los tres agentes. Lo escribe y lo mantiene el arquitecto; **ningún agente lo edita**. Si algo del contrato es imposible, ambiguo o falta un dato, el agente se detiene y lo reporta; no lo resuelve por su cuenta.

- Raíz del proyecto: `C:\Users\TheRa\OneDrive\Documents\Claude works\Claude work\autocore`
- Reglas de código obligatorias: `C:\Users\TheRa\OneDrive\Documents\Claude works\Claude work\CLAUDE.md` (leerlo entero antes de escribir una línea).
- Decisiones del dueño: un solo administrador con credenciales propias; una sola tienda (AutoCore); **la tienda actual no cambia de diseño** (no se toca ningún estilo existente).
- Sin dependencias nuevas. Si una parece imprescindible, el agente se detiene y pregunta.

## 1. Zonas de archivos (un dueño por archivo)

| Zona | Dueño |
|---|---|
| `server/src/**`, `server/tests/**`, `server/data/seed.json` | Agente 1 |
| `client/js/live.js`, `client/js/admin/**` | Agente 1 |
| `client/js/components/ui.js`, `client/js/main.js`, `client/js/views/store.js`, `client/js/views/catalog.js` | Agente 1, solo para el enganche en vivo: atributos `data-*` y hooks de suscripción. Prohibido cambiar clases, estructura visual o estilos |
| `package.json` (solo `scripts`), `.gitignore`, `.env.example` | Agente 1 |
| `client/admin/*.html`, `client/css/admin/**` | Agente 2 |
| `docs/QA-REPORT.md` | Agente 3 |
| `client/css/tokens.css`, `base.css`, `layout.css`, `components.css`, `client/index.html`, resto de `client/js/**`, `docs/CONTRACT.md`, `docs/PLAN-ADMIN.md`, `README.md` | Nadie (solo lectura) |

Cualquier cambio fuera de la zona propia invalida la entrega.

## 2. Entorno de pruebas de cada agente

| Agente | Puerto | Datos |
|---|---|---|
| 1 | 3001 | `DATA_FILE` en una carpeta temporal fuera del proyecto |
| 3 | 3100 | `DATA_FILE` en otra carpeta temporal fuera del proyecto |

- No tocar `server/data/db.json` ni arrancar el servidor en el puerto 3000.
- **No existe `.env` real.** Nadie lo crea ni lo lee. Para probar, cada agente pasa credenciales de prueba inventadas por él, solo como variables de entorno del proceso temporal, sin escribirlas en ningún archivo del proyecto.
- Node.js está en `C:\Program Files\nodejs\` (si `node` no se reconoce, usar esa ruta o refrescar `PATH` en la sesión).

## 3. API

Formato de error existente: `{ "error": "mensaje", "details": [...] }`. Errores de dominio: 400 validación, 404 no existe, 409 conflicto.

### 3.1 Autenticación (nuevo)
| Método y ruta | Cuerpo | Respuesta |
|---|---|---|
| `POST /api/admin/login` | `{ email, password }` | 200 `{ email }` y cookie de sesión. 400 cuerpo inválido. 401 `"Credenciales incorrectas"` (mismo mensaje para email o contraseña erróneos). 429 tras 5 intentos fallidos por IP en 15 minutos. 503 `"Administrador no configurado: ejecuta npm run admin:setup"` si faltan variables |
| `POST /api/admin/logout` | — | 204 y cookie borrada (idempotente) |
| `GET /api/admin/me` | — | 200 `{ email }` o 401 |

- Variables de entorno: `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH` (scrypt con sal aleatoria; el formato lo define el Agente 1 y lo documenta en `.env.example`), `SESSION_SECRET` (opcional: si falta, secreto aleatorio por proceso), `PORT`, `DATA_FILE`.
- `.env` se carga con `process.loadEnvFile()` protegido (ignorar si no existe). `.gitignore` incluye `.env`.
- Sesión: cookie `autocore_admin`, firmada con HMAC-SHA256, `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` si la petición es HTTPS, caducidad de 8 horas (constante con nombre). Comparaciones en tiempo constante (`crypto.timingSafeEqual`). Sin librerías de cookies ni de hash.
- Defensa CSRF: si una petición que modifica datos trae `Origin` y su host difiere de `Host`, responder 403.
- Script `npm run admin:setup`: interactivo, para que lo ejecute **el dueño** en su terminal. Pide correo y contraseña (la contraseña sin eco ni impresión), escribe `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH` y `SESSION_SECRET` (generado, si falta) en `.env`. Los agentes lo escriben y lo prueban solo con valores de prueba en una carpeta temporal, nunca en la raíz del proyecto.
- Acceso a páginas: `/admin/login.html` es pública. `/admin/` y `/admin/index.html` exigen sesión; sin ella, redirección 302 a `/admin/login.html`. Los recursos `/css/admin/**` y `/js/admin/**` son públicos.

### 3.2 Rutas que ahora exigen sesión (401 `"Inicia sesión para continuar"`)
`POST /api/parts`, `PUT /api/parts/:sku`, `DELETE /api/parts/:sku`, `POST /api/parts/:sku/stock`, `PATCH /api/parts/:sku/price`, `GET /api/movements`.
Siguen públicas: todas las lecturas existentes, `POST /api/orders` (compra de clientes), `GET /api/events` y el resto (requisa, quejas, resumen), que no se modifican en esta fase.

### 3.3 Stock y precio (nuevo)
- `POST /api/parts/:sku/stock` con `{ delta, reason, note? }`. `delta` entero distinto de 0. `reason` ∈ `entrada` (delta > 0), `salida` (delta < 0), `ajuste` (cualquiera). `note` opcional, máximo 200 caracteres. Respuesta 200 `{ part, movement }`. 409 si el stock resultante sería menor que 0. 404 si el SKU no existe.
- `PATCH /api/parts/:sku/price` con `{ price }`. Número finito, ≥ costo. 200 con la pieza (`PartView`). 400 si no cumple.
- `GET /api/movements?sku=&reason=&limit=` → lista de movimientos, más recientes primero. `limit` por defecto 100, máximo 500.
- **Todo camino que cambie el stock debe registrar un movimiento y emitir evento**, sea cual sea su origen:

| Origen | Movimiento | `actor` |
|---|---|---|
| `POST /api/parts` con stock inicial > 0 | `alta`, delta = +stock | email del admin |
| `PUT /api/parts/:sku` cuyo stock cambió | `ajuste`, delta = diferencia | email del admin |
| `DELETE /api/parts/:sku` con stock > 0 | `baja`, delta = −stock | email del admin |
| `POST /api/parts/:sku/stock` | `entrada`, `salida` o `ajuste` | email del admin |
| `POST /api/orders` (por cada línea) | `venta`, delta = −cantidad, `note` = id del pedido | `cliente` |

- Cada cambio de stock es atómico (una sola transacción del `JsonStore`): actualizar la pieza y escribir el movimiento, o ninguno de los dos. Una venta multilínea mantiene su comportamiento actual de todo o nada.
- Solo `venta` incrementa el contador `sold`.
- Colección nueva `movements` en el store (añadirla al estado vacío), ids `MV-0001`… vía `nextId`.
- Movimiento: `{ id, sku, delta, stockAfter, reason, note, actor, at }` con `at` en ISO 8601.

### 3.4 Eventos en vivo (nuevo): `GET /api/events` (público, SSE)
- Cabeceras: `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`. Línea `retry: 3000` al conectar, comentario de latido cada 25 s, limpieza de la conexión al cerrar. Sin dependencias: bus de eventos en memoria dentro del proceso.
- Formato: `event: <tipo>\ndata: <json>\n\n`.

| Evento | Carga útil (nunca incluye costo ni margen) |
|---|---|
| `stock.changed` | `{ sku, stock, inTransit, belowMinimum, delta, reason, at }` |
| `price.changed` | `{ sku, price, previousPrice, at }` |
| `catalog.changed` | `{ reason: "created" \| "updated" \| "removed", sku, at }` |

- `stock.changed` y `price.changed` se emiten después de confirmar la escritura, nunca antes.
- `catalog.changed` (updated) cuando un `PUT` cambia datos distintos de stock y precio; (created) y (removed) con el alta y la baja de piezas.

## 4. Landing (tienda) en vivo: sin cambios de diseño

- `client/js/live.js` abre `EventSource('/api/events')`, se reconecta solo y expone una suscripción para que `main.js` la active una vez.
- Atributos que `productCard` (en `ui.js`) debe emitir **sin cambiar clases ni estructura**: `data-sku="<sku>"` en `article.product`, `data-live-price` en el elemento del precio, `data-live-stock` en la nota de stock.
- Al recibir `stock.changed`: actualizar el texto de `[data-live-stock]` con las mismas cadenas actuales (`N en almacén`, `Importando · llegan N`, `Agotado`), alternar la clase ya existente `stock-note--low`, y habilitar o deshabilitar el botón `[data-add]` (texto `Añadir` o `Sin stock`).
- Al recibir `price.changed`: actualizar `[data-live-price]` con `formatMoney`.
- Al recibir `catalog.changed`: volver a pintar la vista actual (catálogo, inicio) sin recargar la página.
- Prohibido añadir CSS o animaciones nuevas a la tienda.

## 5. DOM del panel (Agente 2 escribe el HTML; Agente 1 escribe el JS que lo usa)

Reglas comunes: HTML semántico; el JS solo busca por `data-*` y `name` (nunca por clases ni por ids de estilo); el CSS solo estiliza por clases BEM planas (se permiten selectores de atributo sobre una clase para estados, p. ej. `.indicador-vivo[data-state="offline"]`); sin `onclick`; sin texto inventado en datos reales, que se rellena desde la API.

Páginas y scripts (módulos ES, ruta relativa):
- `client/admin/login.html` → `<script type="module" src="../js/admin/login.js">`
- `client/admin/index.html` → `<script type="module" src="../js/admin/main.js">`
- Ambas enlazan `../css/tokens.css`, `../css/base.css` (solo lectura) y los CSS de `../css/admin/`.

### 5.1 `login.html`
| Elemento | Hook |
|---|---|
| `<form>` | `data-admin-login-form` |
| Correo | `<input type="email" name="email" id="login-email" required autocomplete="username">` con `<label for>` |
| Contraseña | `<input type="password" name="password" id="login-password" required autocomplete="current-password">` con `<label for>` |
| Error | contenedor `data-admin-login-error`, `role="alert"`, `hidden` por defecto |
| Enviar | `<button type="submit" data-admin-login-submit>` |

Al iniciar sesión, el JS redirige a `/admin/`.

### 5.2 `index.html` (shell)
- `<header>` con `data-admin-user` (correo del admin) y botón `data-action="logout"`.
- `<nav aria-label="Panel">` lateral con enlaces `<a href="#inventario" data-admin-nav="inventario">`, `#movimientos`, `#precios`, y enlaces normales (no `data-admin-nav`) a `/#requisa` y `/#quejas`.
- Colapsar o abrir el panel lateral en móvil: solo con HTML y CSS (casilla con su `<label>`, o `<details>`).
- `<main>` con tres `<section data-admin-view="inventario|movimientos|precios" id="inventario|movimientos|precios">`. La vista visible se elige solo con CSS (`:target`, con `inventario` por defecto). Cada sección tiene `<h2>`.
- El JS marca el enlace activo con `aria-current="page"` al cambiar el hash y al cargar.
- Indicador de conexión: `data-admin-live-status` con `data-state="online"` u `"offline"` (lo cambia el JS) y texto visible.
- Región de avisos: `data-admin-toasts` con `role="status"` y `aria-live="polite"`; plantilla `<template data-admin-toast>` con un hijo `data-field="message"`.
- Diálogo de confirmación: `<dialog data-admin-confirm-dialog>` con `data-admin-confirm-message` y botones `data-action="confirm-yes"` y `data-action="confirm-no"`.

### 5.3 Vista Inventario
- Buscador `<input type="search" data-admin-search name="q">` y selector `<select data-admin-filter-category name="category">` (el JS añade las opciones).
- Botón `data-action="part-new"`.
- `<table>` con `<tbody data-admin-inventory-body>` y `<template data-admin-inventory-row>` que contiene un `<tr>` con celdas `data-field="sku|name|brand|category|stock|minStock|price"` y botones `data-action="stock-adjust"`, `data-action="part-edit"`, `data-action="part-delete"`.
- Estado vacío `data-admin-empty="inventario"` con `hidden` por defecto.
- `<dialog data-admin-part-dialog>` con `<form data-admin-part-form>` y estos campos con `<label for>` y estos `name` exactos: `sku`, `oem`, `name`, `category` (select), `brand`, `models` (texto separado por comas), `yearFrom`, `yearTo`, `fitment`, `condition` (select), `origin`, `supplier`, `location`, `stock`, `inTransit`, `minStock`, `cost`, `price`. Título `data-admin-form-title`, error `data-admin-form-error` (`role="alert"`, `hidden`), botón `data-action="dialog-close"` y botón `type="submit"`.
- `<dialog data-admin-stock-dialog>` con `<form data-admin-stock-form>`: `data-admin-stock-title` (nombre de la pieza), `data-admin-stock-current` (stock actual), `<input type="hidden" name="sku">`, radios `name="direction"` con valores `in` y `out`, `<input type="number" name="quantity" min="1" required>`, `<select name="reason">` con las opciones `entrada`, `salida`, `ajuste`, `<input name="note" maxlength="200">`, error `data-admin-form-error`, botón `data-action="dialog-close"` y submit.

### 5.4 Vista Movimientos
`<tbody data-admin-movements-body>`, `<template data-admin-movement-row>` con celdas `data-field="at|sku|reason|delta|stockAfter|actor|note"`, filtros `<input name="sku" data-admin-movements-sku>` y `<select name="reason" data-admin-movements-reason>`, estado vacío `data-admin-empty="movimientos"`.

### 5.5 Vista Precios
`<tbody data-admin-prices-body>`, `<template data-admin-price-row>` con celdas `data-field="sku|name|cost|margin"`, un `<input type="number" name="price" step="0.01" min="0" data-admin-price-input>` con `<label>` (puede ser visualmente oculta), botón `data-action="price-save"` y `<output data-admin-price-status data-state="idle">` (el JS usa `idle|saving|saved|error`; es `aria-live="polite"`). Estado vacío `data-admin-empty="precios"`. El margen se recalcula mientras se escribe.

### 5.6 Clases de estado que añade el JS (Agente 2 debe darles estilo)
- `fila--actualizada` en una fila durante 1,5 s tras un cambio en vivo.
- `fila--stock-bajo` en filas con stock por debajo del mínimo.
- `aria-busy="true"` en un formulario mientras se envía; el botón de envío pasa a `disabled`.
- Los contenedores de error y de estado vacío se muestran o se ocultan con el atributo `hidden`.

## 6. Reglas de calidad (resumen de CLAUDE.md, aplican a todo el código nuevo)
- HTML: semántico, etiquetas enlazadas a sus campos, `alt` descriptivo, sin `onclick`.
- CSS: clases BEM planas, sin id, sin `!important`, sin cadenas de descendientes, unidades `rem` y `clamp()`, layout con Flexbox o Grid y `gap`. Respetar `prefers-reduced-motion`. Mismos tokens de color y tipografía que la tienda, en modo claro y oscuro.
- JS: `const`, constantes con nombre en `UPPER_SNAKE_CASE`, sin números mágicos, sin mutar argumentos, validación al inicio con errores claros, `async/await`, comprobar `response.ok`, `encodeURIComponent`, `Promise.all` para peticiones independientes, nunca tragar errores, `??` en vez de `||` para valores por defecto, `Set` y `Map` donde corresponda.
- Código existente que incumple estas reglas **no se reescribe**; se reporta.

## 7. Entrega de cada agente
Un informe corto con: archivos creados y modificados (rutas), cómo se verificó cada cosa, qué no se pudo verificar, cualquier incumplimiento del contrato y los problemas del código existente que notó. Si falta un dato, se detiene antes de inventarlo.

## 8. Aclaraciones tras la Fase 1 (vinculantes para el Agente 2)

El JS del panel ya está escrito y verificado por el arquitecto en `client/js/admin/` (solo lectura para el Agente 2: léelo para ver cómo usa cada hook). Si falta un hook obligatorio, la consola del navegador nombra cuál.

1. **Opciones de los selectores: las escribe el HTML.**
   - `category` del diálogo de pieza: `Frenos`, `Motor`, `Transmisión`, `Suspensión`, `Eléctrico`, `Carrocería`, `Refrigeración`, `Interior`, `Escape`, `Llantas` (el `value` es exactamente el mismo texto).
   - `condition`: `Nuevo`, `Usado`, `Reacondicionado`.
   - `[data-admin-filter-category]`: primera opción `value=""` con el texto «Todas las categorías». El JS añade las opciones de categoría al cargar.
   - `[data-admin-movements-reason]`: `value=""` «Todos los motivos» y los valores `entrada`, `salida`, `ajuste`, `venta`, `alta`, `baja`.
   - `name="reason"` del diálogo de stock: solo `entrada`, `salida`, `ajuste`. Radios `direction`: valores `in` y `out`.
2. **Indicador de conexión:** `[data-admin-live-status]` va **vacío, sin hijos**. El JS escribe «En vivo» o «Sin conexión» y cambia `data-state`. El punto o icono lo dibuja el CSS con `::before`.
3. **Avisos (toast):** el mensaje va en un descendiente `[data-field="message"]` de la plantilla. Los de error llevan además `data-state="error"`: dales estilo.
4. **Filas:** el JS pone `data-sku` en cada `<tr>`. La celda `oem` no se muestra ni se rellena.
5. **Estado de precio:** `<output data-admin-price-status>`; el JS escribe su texto y cambia `data-state` (`idle`, `saving`, `saved`, `error`).
6. **Vista por defecto sin JS:** como las vistas se eligen con `:target`, la vista Inventario debe mostrarse cuando no hay ningún `:target`. Se permite una única excepción a la regla de selectores planos para eso y para los estados `:checked`, y debe quedar comentada en el CSS.
7. **Rutas relativas:** las páginas se sirven en `/admin/...`; `../css/...` y `../js/...` resuelven bien tanto en `/admin/` como en `/admin/index.html`.
8. **Entorno del Agente 2:** puerto **3002**, `DATA_FILE` temporal fuera del proyecto, credenciales de prueba inventadas por el agente y pasadas solo como variables de entorno del proceso (el hash se genera con `hashPassword` de `server/src/services/passwordHasher.js`, sin escribirlo en ningún archivo del proyecto). `/admin/` exige sesión: se entra por `/admin/login.html`.
9. **Fuera de alcance del Agente 2:** `<script>` en línea, cualquier JS de lógica, cualquier archivo que no esté en `client/admin/` o `client/css/admin/`.

## 9. Ciclo de correcciones tras el QA (`docs/QA-REPORT.md`)

Decisiones del dueño: (1) proteger con sesión todos los datos internos; (2) las vistas antiguas Inventario, Requisa y Quejas **no cambian de menú ni de diseño**: sin sesión muestran un aviso con enlace al login. El orden sigue siendo secuencial: **Agente 1, después Agente 2**. Cada uno corrige solo los defectos que el informe le asigna, más lo que este apartado indica. No se arregla nada más, y los defectos no listados quedan pendientes.

### 9.1 Seguridad de lectura (sustituye lo dicho en 3.2 sobre «lecturas públicas»)
- `GET /api/parts` y `GET /api/parts/:sku`: **sin sesión devuelven la vista pública**, que NO incluye `cost`, `margin`, `supplier`, `location`, `minStock`, `sold` ni `stockValue`. Con sesión de administrador devuelven la vista completa de hoy. La vista pública conserva todo lo que usa `productCard`.
- Las consultas públicas no pueden inferir campos internos: el orden solo admite `sku`, `name`, `brand`, `category`, `condition`, `origin`, `stock`, `price` (con `cost`, `margin`, `stockValue` o `supplier` responde 400); el filtro `status` público solo admite `almacen` y `transito`; la búsqueda `q` pública no mira el proveedor.
- Ahora exigen sesión (401 `"Inicia sesión para continuar"`): `GET /api/inventory/summary`, `GET /api/orders`, `GET /api/orders/:id`, `GET /api/complaints`, `POST /api/complaints`, `PATCH /api/complaints/:id`, `GET /api/requisition/today`, `GET /api/requisition/requests`, `POST /api/requisition/requests`, `PATCH /api/requisition/requests/:id`. Siguen públicos: `GET /api/categories`, `/api/vehicles`, `/api/origins`, `GET /api/parts*` (vista pública), `POST /api/orders` (compra de clientes), `GET /api/events`, `GET /api/health`.
- `GET /api/events`: sin sesión, la carga útil de `stock.changed` es `{ sku, stock, inTransit, belowMinimum, at }` (sin `delta` ni `reason`); con sesión incluye todo lo definido en 3.4. `price.changed` y `catalog.changed` no cambian.
- Las vistas antiguas `client/js/views/{inventory,requisition,complaints}.js` y `client/js/components/ui.js`: cuando la API responde 401, la vista muestra un aviso con **las clases que ya existen** (por ejemplo `notice`) que dice «Inicia sesión como administrador para ver esta sección» y un enlace a `/admin/login.html`. Sin tocar CSS, menú ni marcado general.

### 9.2 Correcciones del Agente 1 (servidor y JS)
Defectos asignados: D-04, D-05, D-10, D-11, D-12, D-14, D-15, D-16, D-17 (comentar o sustituir por `??` donde un valor vacío válido deba respetarse), D-18; más lo de 9.1 y el `.catch(() => ({}))` de `client/js/admin/adminApi.js`.
- **D-04:** `PUT /api/parts/:sku` acepta `expectedStock` opcional. Si llega y no coincide con el stock actual, responde 409 con un mensaje claro y no escribe nada. El diálogo de pieza del panel lo envía siempre al editar. Sin `expectedStock` se mantiene el comportamiento actual (lo usa la vista antigua).
- **D-05:** al reconectar, la tienda repinta la vista actual (como hace el panel).
- **D-10:** `logout` invalida el token de esa sesión hasta su caducidad (lista de revocación en memoria que se purga sola).
- **D-11:** líneas de pedido nulas o de tipo incorrecto dan 400, no 500.
- **D-12:** el panel no recarga datos de más al arrancar.
- **D-14:** tras eliminar una pieza, el foco pasa al buscador.
- **D-15:** el botón Guardar de precios queda `disabled` mientras guarda.
- **D-16:** `[data-admin-stock-current]` se actualiza en vivo si el stock cambia con el diálogo abierto.
- **D-18:** `Retry-After` en el 429 y cabeceras `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` y `Referrer-Policy: same-origin` en todas las respuestas.
- Nombres accesibles (**D-07**), solo desde el JS: botones de fila con `aria-label` = texto visible + nombre de la pieza («Editar Pastillas…»); input de precio con `aria-label` «Precio de venta de <pieza>»; botón Guardar con «Guardar precio de <pieza>».
- Variación de movimientos (**D-09**, lado JS): añadir a `[data-field="delta"]` la clase `celda--positiva` si delta > 0 o `celda--negativa` si delta < 0.
- Menú móvil (**D-06**, lado JS): hook **opcional** `[data-admin-menu-toggle]` (la casilla del menú; si no existe, no es un error): se desmarca al pulsar un enlace del panel y con la tecla Esc.
- Tests: actualizar los existentes que llamaban sin sesión a rutas ahora protegidas, y añadir los nuevos (vista pública sin campos internos, 401 de cada ruta protegida, `expectedStock`, 400 de pedido nulo, `Retry-After`, revocación en logout, carga útil pública del SSE).

### 9.3 Correcciones del Agente 2 (HTML y CSS)
Defectos asignados: D-02, D-03, D-06 (lado HTML y CSS), D-09 (estilos), D-13, D-19, D-20, D-21 (en lo posible), y que el título de la barra superior no se recorte a 375 px.
- Añadir `data-admin-menu-toggle` a la casilla del menú (junto a lo que ya tiene).
- Estilos para `celda--positiva` y `celda--negativa` sobre `[data-field="delta"]`, sin depender solo del color (el signo ya aparece en el texto).
- **D-02 y D-03:** a anchos de 1024 px o menos, el panel lateral pasa a modo compacto de iconos y las tablas de Inventario y Precios deben dejar visibles las acciones, el campo de precio, el margen, el botón Guardar y el estado sin desplazar horizontalmente (por ejemplo, filas en formato de tarjeta con `data-label` en cada celda del `<template>`, escrito en el HTML). Nadie debe quedar sin ver un error de precio.
- Los hooks no cambian de nombre. Los nuevos atributos `data-label` los ignora el JS.

### 9.4 Fuera de este ciclo (quedan pendientes y se reportan)
D-17 parcial, el selector de `D-19` si exige romper la regla de estado por fila, comportamiento sin `@starting-style` en navegadores antiguos, `prefers-reduced-motion` no verificado en vivo, y todo lo marcado NO VERIFICADO en el informe.

## 10. Etapa 2: vehículos usados

- Prefijo `/api/used-vehicles` (`/api/vehicles` sigue siendo el buscador de compatibilidad de piezas). Colección `usedVehicles`, SKU `VH-0001` vía `nextId('VH')`.
- Registro: `{ sku, brand, model, year, mileage, price, description, status, createdAt, updatedAt }`. `status` ∈ `disponible` | `reservado` | `vendido`.
- Públicas: `GET /api/used-vehicles` y `GET /api/used-vehicles/:sku`. **Vista pública**: solo `disponible` y `reservado`, campos `{ sku, brand, model, year, mileage, price, description, status }` (sin fechas). Un vendido no se lista y su SKU da 404. Con sesión: todos los estados y todos los campos.
- Con sesión (401 `"Inicia sesión para continuar"` sin ella): `POST /api/used-vehicles`, `PUT /api/used-vehicles/:sku` (reemplazo; conserva SKU, estado si no viene y `createdAt`), `PATCH /api/used-vehicles/:sku/status` con `{ status }`, `DELETE /api/used-vehicles/:sku` (204).
- Validación (400): año entero entre 1950 y el año actual + 1; `mileage` entero ≥ 0; `price` número > 0; `brand` (≤ 40), `model` (≤ 60) y `description` (≤ 1000) no vacíos; estado permitido. Los números deben llegar como número JSON, no como texto.
- Filtros de lectura: `brand`, `minYear`, `maxYear`, `minPrice`, `maxPrice`, `q`, `status` (público: solo `disponible`/`reservado`). Número o estado inválido: 400.
- Evento SSE nuevo `usedVehicle.changed`: `{ reason: "created" | "updated" | "status" | "removed", sku, at }`, igual para público y administrador, sin datos internos.
- `JsonStore.load` completa desde el seed las colecciones (y contadores) que falten en un `db.json` existente, sin modificar las que ya están. Tests en `server/tests/usedVehicles.test.js`.
- Panel: vista `#vehiculos` (`data-admin-view="vehiculos"`) con ganchos `data-admin-vehicles-search`, `data-admin-vehicles-status-filter`, `data-admin-vehicles-body`, `template[data-admin-vehicle-row]`, `data-admin-vehicle-status` (selector de estado por fila), `data-action="vehicle-new|vehicle-edit|vehicle-delete"` y `dialog[data-admin-vehicle-dialog]` con `form[data-admin-vehicle-form]` (campos `brand`, `model`, `year`, `mileage`, `price`, `status`, `description`).

## 11. Etapa 4: pedidos con estados y pago registrado a mano

- Sin cobro en línea ni proveedor de pagos. El pago lo registra el administrador. Moneda: US$ (sin conversión).
- **Estados** (`status`): `pendiente`, `pagado`, `enviado`, `entregado`, `cancelado`. Transiciones: pendiente→pagado | cancelado, pagado→enviado | cancelado, enviado→entregado. Otra transición: 409 con mensaje claro. `entregado` y `cancelado` son finales.
- **Registro**: `{ id, date, customer, phone, delivery, address, notes, lines, total, status, history: [{ status, at, actor }], payment }`. `payment` es `null` hasta pagar; luego `{ method, reference, amount, paidAt, actor }` con `method` ∈ `efectivo|transferencia|tarjeta|otro`, `reference` texto ≤ 60 (puede ir vacío) y `amount` = `total` (sin pagos parciales). El primer elemento de `history` es `pendiente` con actor `cliente`.
- **Pedidos anteriores** (sin `status`): se leen como `entregado`, con `phone`, `delivery`, `address`, `notes` vacíos, `history` vacío y `payment` nulo (`normalizeOrder`, en el dominio). El almacén no se migra.

### 11.1 API
| Método y ruta | Acceso | Cuerpo y respuesta |
|---|---|---|
| `POST /api/orders` | público | `{ customer?, phone, delivery, address?, notes?, lines }`. 201 `{ id, status, total }` (nada más). 400 con la lista de campos; 409 sin stock; 429 + `Retry-After` por límite |
| `GET /api/orders` | admin | Lista (más reciente primero) con todos los campos. Filtros: `status` (400 si no existe) y `q` (id, cliente o teléfono) |
| `GET /api/orders/:id` | admin | El pedido, 404 si no existe |
| `POST /api/orders/:id/payment` | admin | `{ method, reference? }`. Solo pendiente→pagado. 200 con el pedido; 409 si ya tiene pago o no está pendiente |
| `PATCH /api/orders/:id/status` | admin | `{ status }` ∈ `enviado|entregado|cancelado` (otro valor, incluido `pagado`: 400). 200 con el pedido; 409 si la transición no está permitida |

- Validación del pedido (400): `phone` obligatorio, 7 a 20 caracteres, solo dígitos, espacios, `+`, `-` y paréntesis (sin formato nacional); `delivery` ∈ `recogida|envio`; `address` obligatoria y ≤ 200 solo con `envio` (con `recogida` se descarta); `notes` ≤ 300; `customer` ≤ 100 (vacío → «Cliente de mostrador»); al menos 1 y como máximo **30 líneas**; cantidad entera 1 a **50** por línea; sin SKU repetidos.
- **Abuso**: `OrderRateLimiter` (patrón de `LoginRateLimiter`, reloj inyectable) permite **10 pedidos por hora por IP** (`req.ip`; en Render con `TRUST_PROXY=1`). Se cuenta tras validar el cuerpo y antes de tocar el stock. En memoria.
- Rutas de gestión: 401 `"Inicia sesión para continuar"` sin sesión y 403 si `Origin` no coincide con `Host`.

### 11.2 Stock
- Crear el pedido descuenta el stock y deja un movimiento `venta` por línea (como hasta ahora).
- **Cancelar**, en una sola transacción: un movimiento `entrada` por línea con `note` «Cancelación del pedido PD-…» y `actor` = correo del administrador; `sold` de la pieza baja la cantidad (mínimo 0, `Math.max(0, …)` en `StockLedger.changeStock`); después de confirmar se emiten los `stock.changed` de siempre. Una línea cuya pieza ya no existe se omite. No se registra reembolso: si el pedido estaba pagado, se devuelve aparte.

### 11.3 Evento en vivo
`order.changed` → `{ reason: "created" | "paid" | "status", id, status, at }`. **Solo lo reciben conexiones con sesión de administrador**; las públicas no lo reciben. No lleva datos del cliente.

### 11.4 Panel y tienda
- Vista `#pedidos` (`data-admin-view="pedidos"`): `data-admin-orders-search`, `data-admin-orders-status-filter`, `data-admin-orders-body`, `template[data-admin-order-row]` (celdas `data-field="id|date|customer|phone|delivery|total|status"`, botón `data-action="order-view"`), `data-admin-empty="pedidos"`; contador opcional `[data-admin-orders-pending]` con `[data-admin-orders-pending-count]` en el enlace del menú.
- `dialog[data-admin-order-dialog]` (detalle y acciones `data-action="order-pay|order-ship|order-deliver|order-cancel"`, error en `data-admin-form-error`) y `dialog[data-admin-payment-dialog]` con `form[data-admin-payment-form]` (campos `method`, `reference`). Cancelar usa `confirmDialog`.
- Estilos nuevos: `client/css/admin/orders.css` (panel) y `client/css/orders.css` (carrito). No se tocan `tokens.css`, `base.css`, `layout.css` ni `components.css`.
- Carrito: campos `customer`, `phone` (`type="tel"`, `required`), `delivery` (radios), `address` (visible y obligatoria con envío) y `notes`; confirmación con número de pedido, estado «Pendiente» y aviso de contacto del negocio. `api.orders()` sigue devolviendo la lista que usa el selector de quejas.

## 12. Etapa 5: roles y usuarios

- Roles: `dueno` y `vendedor`. El administrador del `.env` es el **Dueño integrado** (sin registro en la base, no editable; su contraseña se cambia con `npm run admin:setup`).
- Colección `users` (clave `id`, `US-0001` con `nextId('US')`): `{ id, username, displayName, role, active, passwordHash, sessionVersion, createdAt, updatedAt, lastLoginAt? }`. `username` 3–40 en `[a-z0-9._-]`, minúsculas, único y distinto de ADMIN_EMAIL; `displayName` 1–60; contraseña 10–256 y distinta del usuario. Vista de API: sin `passwordHash` ni `sessionVersion`.
- Sesión: token `{ email (usuario), exp, jti, role, uid?, sv? }`. Cada petición revalida: sin `uid` es el Dueño integrado (también tokens anteriores sin rol); con `uid` el usuario debe existir, estar activo y coincidir en `sessionVersion`, rol y usuario.
- Políticas por ruta (`access.js`): `public`, `session` (cualquier sesión), `staff` (Dueño o vendedor), `owner`. 401 `"Inicia sesión para continuar"`; 403 `"Tu rol (Vendedor) no tiene permiso para esta acción"`.

| Ruta | Política |
|---|---|
| `GET /health`, `/events`, `/categories`, `/vehicles`, `/origins`, `GET /parts`, `/parts/:sku`, `GET /used-vehicles*`, `POST /orders`, `POST /admin/login`, `POST /admin/logout` | public (`/parts*` devuelve vista pública, de vendedor o completa según la sesión) |
| `GET /admin/me`, `POST /admin/password` | session |
| `GET /inventory/summary`, `/orders*` (gestión), `/requisition/*`, `/complaints*`, `POST|PUT|PATCH|DELETE /used-vehicles*`, `/vehicle-requests*` | staff (con redacción para el vendedor) |
| `POST|PUT|DELETE /parts*`, `POST /parts/:sku/stock`, `PATCH /parts/:sku/price`, `GET /movements`, `/users*` | owner |

### 12.1 API de usuarios (solo Dueño)
- `GET /api/users` → `{ total, items: [UserView], builtInOwner: { username, displayName, role, builtIn } | null }`.
- `POST /api/users { username, displayName, role, password }` → 201 `UserView`. 400 datos inválidos o campos desconocidos; 409 usuario repetido o reservado.
- `PATCH /api/users/:id { displayName?, role?, active?, password? }` → 200 `UserView`. 404, 400 (vacío, campo no editable, valores inválidos). Restablecer contraseña, desactivar o cambiar el rol suben `sessionVersion`. 409 si un Dueño guardado intenta desactivarse, degradarse o restablecer su propia contraseña.
- `POST /api/admin/password { currentPassword, newPassword }` → 204 y cookie nueva. 400 (actual incorrecta, nueva inválida o igual), 429 tras 5 fallos, 403 para el Dueño integrado.
- `POST /api/admin/login` y `GET /api/admin/me` → `{ id, email, username, displayName, role, builtIn }`.

### 12.2 Redacción para el vendedor
Ver README «Campos redactados para el vendedor». La lista es la del contrato; añadir un endpoint con datos de costo exige redactarlo en `domain/redaction.js` y probarlo en `roles.test.js`.

### 12.3 Panel
- Nuevas vistas `quejas`, `requisa` (Dueño y vendedor) y `usuarios` (solo Dueño), con los ganchos `data-admin-complaints-*`, `data-admin-requisition-*`, `data-admin-requests-*`, `data-admin-users-*`. Elementos por rol: `data-admin-role="dueno"` (varios roles separados por espacios), ocultos por defecto con `hidden` y mostrados por JS según `/api/admin/me`. Una vista no permitida por URL muestra `[data-admin-forbidden]`.
- Diálogos nuevos: `data-admin-complaint-dialog`, `data-admin-request-dialog`, `data-admin-user-dialog`, `data-admin-user-reset-dialog`, `data-admin-password-dialog`. Botón `data-action="password-change"` en la cabecera (solo cuentas guardadas).

## 13. Etapa 6: cuentas de cliente y acceso único

- Colección `customers` (`CL-0001`): `name`, `email` (minúsculas, único, distinto del Dueño y de cualquier usuario del panel), `phone`, `passwordHash` (scrypt, mínimo 10 caracteres), `sessionVersion`, `active`, `createdAt`, `updatedAt`, `lastLoginAt`. `passwordHash` y `sessionVersion` nunca salen por la API. Bases antiguas arrancan con la colección vacía.
- `POST /api/auth/login {identifier,password}` → `{kind:'admin'|'customer', redirect, profile}`; fija `autocore_admin` o `autocore_customer` y borra la otra. `POST /api/auth/register` (público; 400 con errores claros, 409 neutro, 5/hora/IP con 429 y `Retry-After`). `POST /api/auth/logout` limpia ambas. `GET /api/auth/me`. Las rutas `/api/admin/login|logout|me` siguen vigentes.
- Tokens con `aud` (`admin`|`customer`); el de cliente se firma con una clave derivada. Política de acceso `guard.customer`: 401 sin sesión de cliente, 403 si solo hay sesión de personal. Las rutas de personal responden 401 a un cliente.
- `POST /api/orders` requiere cliente y guarda `customerId`. `GET /api/my/orders`, `GET /api/my/orders/:id` (404 si es de otro; vista sin historial, actores ni referencias de pago), `GET|PATCH /api/my/profile {name?,phone?}`, `POST /api/my/password` (sube `sessionVersion`, mantiene la sesión actual con cookie nueva; 5 fallos → 429).
- Personal: `GET /api/customers` (Dueño y Vendedor), `PATCH /api/customers/:id {active?,password?}` (solo Dueño; sube `sessionVersion`).
- Interfaz: `/login.html` (`?next=` con lista blanca), vista `#cuenta` en la tienda, vista `#clientes` en el panel.

## 14. Solicitudes de compra de vehículos usados

- Colección `vehicleRequests` (ids `SV-0001`…, contador `SV`; JsonStore y PostgresStore). Campos: `sku`, `vehicle` (copia `{ brand, model, year }` del momento del envío), `customerId`, `message` (opcional, máx. 300), `status`, `createdAt`, `updatedAt`, `history` (`[{ status, at, actor }]`).
- Estados: `recibida` → `contactada` → `cerrada`, o `descartada`. Transiciones: recibida→contactada|cerrada|descartada, contactada→cerrada|descartada; `cerrada` y `descartada` son finales (409 con cualquier otra). «Abiertas»: recibida y contactada.
- `POST /api/used-vehicles/:sku/requests { message? }` (`guard.customer`: 401 sin sesión, 403 con sesión de personal) → 201 `{ id, sku, vehicle, message, status, createdAt, updatedAt }`. 400 con cualquier campo distinto de `message` o mensaje inválido; 404 si el vehículo no existe o está vendido; 409 si está reservado o si el cliente ya tiene una solicitud abierta por ese vehículo; 429 (con `Retry-After`) a la 11.ª solicitud por cliente en una hora (el cuerpo inválido no gasta cupo; los contadores viven en memoria).
- `GET /api/my/vehicle-requests` (`guard.customer`) → arreglo de las del cliente, recientes primero, con la vista del cliente (sin `history` ni datos internos).
- `GET /api/vehicle-requests[?status=]` (`guard.staff`) → `{ total, items }`; cada ítem trae la vista del cliente más `history` y `customer: { id, name, email, phone }` (nunca hash ni versión de sesión). `PATCH /api/vehicle-requests/:id { status }` (`guard.staff`) → la solicitud actualizada; 400 estado inválido, 404, 409 transición no permitida. El `actor` del historial es el usuario que actuó.
- Evento SSE `vehicleRequest.changed` → `{ reason: "created" | "status", id, status, at }`. Solo lo reciben conexiones con sesión de administrador; no lleva datos del cliente ni el mensaje.
- Tienda: botones `data-vehicle-action="buy|status"` + `data-vehicle-sku` en cada tarjeta; diálogos `data-vehicle-status-dialog` y `data-vehicle-buy-dialog` en `index.html` (lógica en `js/vehicleActions.js`). Con el vehículo reservado o vendido, «Quiero comprarlo» queda deshabilitado y la razón se escribe en la tarjeta. «Mi cuenta» lista las solicitudes (`data-account-requests`).
- Panel: sección «Solicitudes de compra» dentro de la vista Vehículos (ganchos `data-admin-vehicle-requests*`, `data-admin-vehicle-request-*`), con el contador de nuevas (`data-admin-vehicle-requests-pending`) en el enlace del menú.

### 14.1 Lotes de vehículos del seed en bases existentes
- `seed.json` declara los lotes en `meta.vehicleBatches` (`{ "2026-12-lote-2": ["VH-0007", …, "VH-0014"] }`). Cada almacén guarda en su `meta` los lotes ya aplicados (`seedVehicleBatches`: archivo JSON en `meta`, PostgreSQL en la tabla `meta`).
- Al arrancar, por cada lote sin aplicar se añaden los vehículos del seed cuyo sku **no exista** y se sube el contador `VH` si hace falta; después el lote queda marcado. Un vehículo que el Dueño borre más tarde no vuelve. Un sku que ya existe (p. ej. uno creado por el Dueño) se respeta y esa ficha del seed no se añade. Lógica pura en `repositories/seedBatches.js`.
- Una base sin marcador (anterior a esto) recibe el lote una vez, aunque tenga la colección vacía. Una base nueva nace con los 14 y ya marcada.
