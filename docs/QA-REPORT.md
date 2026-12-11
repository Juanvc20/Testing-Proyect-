# Informe de QA e integración: panel administrativo de AutoCore

Fecha de la auditoría: 2026-12-06. Auditor: Agente 3 (solo lectura, único archivo escrito: este informe).
Entorno: servidor temporal en el puerto 3100, `DATA_FILE` en la carpeta temporal de la sesión, credenciales de prueba inventadas y pasadas solo como variables de entorno del proceso. No existe `.env`. El servidor quedó detenido al terminar.

## 1. Resumen ejecutivo

**Veredicto global: LISTO CON RESERVAS.**
El servidor cumple el contrato (sesión, 401, CSRF, 429, stock atómico, movimientos, SSE sin costo) y las actualizaciones en vivo funcionan de punta a punta en el navegador real; `npm test` da 94 de 94 en verde y la tienda no cambió de aspecto (archivos congelados idénticos al respaldo).
Hay 0 defectos críticos y 2 altos: el costo, el margen y el proveedor siguen siendo públicos por la API de lectura (D-01), y en pantallas de 1024 px o menos el estado y los errores del guardado de precio quedan fuera de la vista (D-02).
Además hay 6 medios y 13 bajos (21 en total); los más relevantes: la tienda no se resincroniza tras una reconexión (D-05), el panel móvil no se cierra al elegir un enlace (D-06) y editar una pieza con datos viejos pisa ventas recientes (D-04).

## 2. Matriz de cobertura (sección A)

| # | Requisito | Evidencia (archivo:línea) | Prueba que yo ejecuté | Veredicto |
|---|---|---|---|---|
| 1a | Alta de piezas | `server/src/services/inventoryService.js:19-34`; `client/js/admin/partDialog.js:53-60` | Alta por el formulario real (nombre con fragmento HTML): fila creada, aviso, foco devuelto a "Nueva pieza". Por API: 201, 409 SKU duplicado, 400 precio menor que costo | CUBIERTO |
| 1b | Edición de piezas | `inventoryService.js:36-51`; `partDialog.js:42-51` | PUT por API (stock, nombre, inTransit, precio menor al costo, stock negativo, sku inexistente). El formulario de edición NO lo ejercité en el navegador (solo lectura de código) | CUBIERTO (edición probada por API; con reserva D-04) |
| 1c | Baja de piezas | `inventoryService.js:53-66`; `inventoryView.js:58-64` | Baja por la interfaz con diálogo de confirmación (Esc cancela y devuelve el foco; Confirmar elimina y genera movimiento `baja`) | CUBIERTO |
| 1d | Búsqueda y filtro | `inventoryView.js:12-18,49-56,87-88` | En el navegador: "freno" 5 filas, "toyota" 5, + categoría Frenos 2, "zzzz" 0 con estado vacío visible, limpiar vuelve a 37 | CUBIERTO |
| 2a | Entradas, salidas y ajustes; stock nunca negativo; cada cambio deja movimiento | `server/src/domain/stockMovement.js:30-61`; `services/stockLedger.js:33-38`; `stockService.js:16-26` | API: entrada +3, salida -4, ajuste -4, 409 al quedar negativo (también desde el diálogo de la interfaz), 400 con delta 0, 1.5, "3", motivo incoherente, nota de 201 caracteres, 404, SKU en minúsculas. 5 pedidos concurrentes por 1 unidad: 1 vendido y 4 con 409, stock final 0. 6 ajustes concurrentes: stock final = suma de movimientos | CUBIERTO |
| 2b | Ventas de clientes (`POST /api/orders`) generan `venta` con `note` = id de pedido, actor `cliente`, y suben `sold` | `orderService.js:20-57` | Venta multilínea buena (2 movimientos con nota PD-…); multilínea con una línea sin stock: 409 y ni stock ni movimientos cambiaron (todo o nada); venta real desde la tienda en el navegador: aparece `venta −1` en el panel | CUBIERTO |
| 2c | Alta con stock, PUT que cambia stock, DELETE con stock | `inventoryService.js:25-27,42-45,58-60` | `alta +5`, `ajuste` por diferencia, `baja −6`; alta con stock 0 y baja con stock 0 no generan movimiento | CUBIERTO |
| 2d | Evento tras confirmar la escritura | `stockLedger.js:40-45`, `inventoryService.js:31,49` | Flujo SSE crudo capturado: un `stock.changed` por movimiento, `price.changed` solo si el precio cambia, `catalog.changed` created/updated/removed | CUBIERTO |
| 3a | Stock y precio hechos por el admin se ven en la tienda sin recargar | `client/js/live.js:21-45`; `client/js/main.js:101-106`; `components/ui.js:55-83` | Dos pestañas: tienda en `/#catalogo` y panel. Salida a 0: "Agotado", clase `stock-note--low`, botón "Sin stock" deshabilitado. Entrada: vuelve a "Añadir". Precio: 20,00 pasa a 25,50 y a 33,00. Alta de pieza nueva: aparece la tarjeta (catalog.changed). Venta desde otra pestaña: 5 pasa a 4 | CUBIERTO |
| 3b | Reconexión de EventSource | `live.js:54-59`; admin `main.js:73-81` | Detuve y reinicié el servidor: indicador del panel pasó a "Sin conexión" y volvió a "En vivo" y el panel recargó los datos perdidos; la tienda se reconectó y siguió recibiendo eventos, pero NO recuperó los cambios ocurridos durante la caída (mostró 4 y 25,50 cuando lo real era 9 y 31,50) | PARCIAL (D-05) |
| 4a | Login moderno | `client/admin/login.html`; `css/admin/login.css` | Vista en claro, oscuro y 375 px; error en `role="alert"`, contraseña vaciada y con foco; botón con spinner; un solo `h1` | CUBIERTO |
| 4b | Transiciones fluidas solo con CSS | `admin-base.css:17-38`, `shell.css:292-296`, `tables.css:90-96` | Se observan fundidos de vista y de diálogo y el destello de fila. `prefers-reduced-motion`: bloques `@media` presentes en los 6 CSS (leídos); NO pude emularlo en el navegador (ver sección 5) | CUBIERTO (reduced-motion NO VERIFICADO en vivo) |
| 4c | Panel lateral intuitivo | `client/admin/index.html:22-86`; `shell.css` | Enlace activo con `aria-current`, vista por `:target`, inventario por defecto, panel oculto en móvil con `visibility:hidden` (no enfocable). Fallos: D-03 (≤768 px) y D-06 (no se cierra al elegir enlace) | PARCIAL |
| 4d | Edición de precios | `client/js/admin/pricesView.js`; `index.html:272-325` | Precio menor que el costo (5 con costo 10): margen −100 %, error del servidor correcto, pero el texto de error queda a 1063 px, fuera de la vista a 1024 px. Precio válido: guardado, toast, margen recalculado, tienda actualizada. Estados saving y saved verificados con respuesta retardada | PARCIAL (D-02) |
| 5 | Login de un solo admin con sesión | `authService.js`; `session.js`; `adminPages.js`; `sameOrigin.js`; `loginRateLimiter.js` | Cookie `autocore_admin; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800`; mismo mensaje y estado (401) con correo o contraseña malos; 400 con cuerpos inválidos; 429 en el 6.º intento fallido y también con la contraseña correcta; 503 si no está configurado; cookie manipulada o con firma falsa: 401; logout borra la cookie; 28 variantes de ruta (ver sección 6) | CUBIERTO (reservas D-10, D-18) |

## 3. Integración de hooks (CONTRACT.md apartados 5 y 8)

Método: leí HTML y JS, y arranqué el panel real: el JS usa `requireElement` y avisa por consola del hook que falta; no hubo ningún aviso de hook ausente en toda la sesión. Resultado por hook:

| Hook o regla | HTML | Uso en el JS | Resultado |
|---|---|---|---|
| Login: `data-admin-login-form`, `name=email/password`, `ids login-email/login-password`, `data-admin-login-error` (`role=alert`, `hidden`), `data-admin-login-submit` | `login.html:42-58` | `login.js:9-13` | OK. Redirección a `/admin/` verificada |
| Scripts y CSS relativos (`../css/...`, `../js/...`) | `index.html:11-17,547`; `login.html:11-14,63` | n/a | OK en `/admin/`, `/admin/index.html` y `/admin/login.html` (HTTP 200 de CSS y JS, panel sin errores 404) |
| `data-admin-user`, `data-action="logout"` | `index.html:101-107` | `main.js:20,33` | OK |
| `data-admin-nav` x3 con `aria-current`; enlaces `/#requisa` y `/#quejas` sin `data-admin-nav` | `index.html:36,45,53,68,77` | `navigation.js` | OK |
| `data-admin-view` + `id` (3 secciones con `h2`) y vista por `:target`, inventario por defecto | `index.html:113,208,273` | `inventoryView.js:22` y análogos | OK |
| `data-admin-live-status` vacío, `data-state` | `index.html:100` | `liveStatus.js` | OK ("En vivo" / "Sin conexión" verificados) |
| `data-admin-toasts` (`role=status`, `aria-live=polite`), `template[data-admin-toast]` con `data-field="message"`, `data-state="error"` | `index.html:540-545` | `toasts.js` | OK |
| `data-admin-confirm-dialog`, `-message`, `confirm-yes`, `confirm-no` | `index.html:524-537` | `confirmDialog.js` | OK |
| Inventario: `data-admin-search name=q`, `data-admin-filter-category name=category`, `part-new`, `data-admin-inventory-body`, `template[data-admin-inventory-row]` (celdas sku, name, brand, category, stock, minStock, price; botones `stock-adjust`, `part-edit`, `part-delete`), `data-admin-empty="inventario"` | `index.html:127-204` | `inventoryView.js:22-28,36-43,66-70` | OK |
| Diálogo de pieza: `data-admin-part-dialog/-form`, 18 campos con `name` exacto, `data-admin-form-title`, `data-admin-form-error`, `dialog-close`, submit | `index.html:332-461` | `partDialog.js:30-37` | OK. Opciones de categoría y condición escritas por el HTML, como pide 8.1 |
| Diálogo de stock: `data-admin-stock-dialog/-form/-title/-current`, hidden `sku`, radios `direction` in/out, `quantity min=1`, `reason` (entrada, salida, ajuste), `note maxlength=200` | `index.html:464-521` | `stockDialog.js:24-35` | OK. `data-admin-stock-current` no se actualiza en vivo (D-16) |
| Movimientos: body, template (at, sku, reason, delta, stockAfter, actor, note), filtros `data-admin-movements-sku/-reason` con los 6 motivos, `data-admin-empty="movimientos"` | `index.html:216-269` | `movementsView.js:12-17` | OK. La celda `delta` no tiene estilo por signo (D-09) |
| Precios: body, template (sku, name, cost, margin), `input name=price data-admin-price-input` con label, `price-save`, `<output data-admin-price-status data-state aria-live>`, `data-admin-empty="precios"` | `index.html:273-325` | `pricesView.js:13-20` | OK funcionalmente; label sin nombre de pieza (D-07); posición fuera de vista (D-02) |
| Clases de estado `fila--actualizada`, `fila--stock-bajo`, `aria-busy`, `hidden` | CSS `tables.css:77-107`; `admin-base.css:158-165` | `dom.js:38-60` | OK (destello y fila roja con stock bajo vistos) |
| Hooks que el JS busca y el HTML no tiene, o viceversa | n/a | n/a | Ninguno. Plantillas bien formadas (`<template>` con `<tr>` dentro de `<table>`, tras `<tbody>`) |
| Tienda: `data-sku`, `data-live-price`, `data-live-stock`, `data-add` | `ui.js:38,47,33-36,48` | `ui.js:62-83` | OK. Comparé `ui.js` y `main.js` con el respaldo: solo se añadieron atributos `data-*` y funciones nuevas; las clases y la estructura de `productCard` son idénticas. Las cadenas ("N en almacén", "Importando · llegan N", "Agotado", "Añadir", "Sin stock") son las mismas |
| Congelados: `tokens.css`, `base.css`, `layout.css`, `components.css`, `client/index.html` | n/a | n/a | Idénticos al respaldo por SHA-256 (los 5). También `seed.json` y `db.json` iguales al respaldo |

## 4. Defectos (ordenados por gravedad)

Cifras: Crítico 0, Alto 2, Medio 6, Bajo 13. Total 21.

### Altos

**D-01 · Alto · Arquitecto (contrato) · Costo, margen y proveedor son públicos**
- Archivos: `server/src/http/controllers.js:26,27,34`; `server/src/domain/part.js:103-111` (`toPartView` incluye `cost`, `margin`, `supplier`); `inventoryService.js:68-82` (resumen con `valueAtCost`).
- Pasos: sin sesión, `GET /api/parts`, `GET /api/parts/AC-BRK-0142` y `GET /api/inventory/summary`. También `GET /api/orders` y `/api/complaints` listan clientes.
- Obtenido: 200 con `cost: 18.5`, `margin: 56`, `supplier: "Akebono"` y `valueAtCost`/`transitValueAtCost` agregados, para cualquier visitante.
- Esperado: el contrato exige que el flujo SSE nunca incluya costo ni margen (se cumple y verifiqué que no filtra), pero esa protección pierde sentido si la API pública los entrega. Debe haber una vista pública sin costo, margen ni proveedor y una vista de administrador (por ejemplo `GET /api/admin/parts`) protegida. Nota: 3.2 dice que "las lecturas existentes siguen públicas"; es un conflicto de diseño, no un incumplimiento del Agente 1.

**D-02 · Alto · Agente 2 (HTML y CSS) · En 1024 px o menos, el botón Guardar y el estado/error de precio quedan fuera de la vista**
- Archivos: `client/admin/index.html:299-311`; `client/css/admin/tables.css:110-113`, `tables.css` (anchos de `.data-table`); `shell.css:29,69` (barra lateral fija).
- Pasos: iniciar sesión a 1024x768, ir a `#precios`, escribir 5 en el precio de una pieza con costo 10 y pulsar Enter.
- Obtenido: no se ve nada. El `<output data-admin-price-status>` con "El precio no es válido: el precio de venta no puede ser menor que el costo" está en x=1063 (la ventana mide 1024) dentro del scroll horizontal de la tabla (contenido 912 px, visible 706 px). Tampoco se ve el botón "Guardar" (x=1010). Con 768 px solo se ven SKU, pieza y costo; con 375 px solo SKU y pieza. El error no se muestra tampoco en un aviso.
- Esperado: el campo de precio, el margen y el estado del guardado deben estar visibles sin desplazarse (columnas más compactas, tarjetas por fila en pantallas estrechas, o error mostrado también con aviso).

### Medios

**D-03 · Medio · Agente 2 · Barra lateral fija de 15 rem hasta 768 px y acciones de inventario fuera de vista**
- Archivos: `shell.css:29,69,175` (el panel solo se oculta con `max-width: 47.99rem`); `index.html:157,170-191`.
- Pasos: abrir `/admin/` a 1024 y a 768 px.
- Obtenido: a 1024 la tabla de inventario mide 1179 px y su zona visible 706; los botones Stock, Editar y Eliminar están en la última columna, tras el scroll. A 768 px el contenido queda en 465 px, el título del encabezado se corta a "P…" y el nombre del panel desaparece.
- Esperado: acciones alcanzables sin scroll horizontal, o colapsar la barra lateral en tablet.

**D-04 · Medio · Agente 1 (JS) · Editar una pieza con datos viejos pisa ventas o entradas recientes**
- Archivos: `client/js/admin/partDialog.js:53-55` (el PUT envía `stock` e `inTransit` leídos al abrir el diálogo); `server/src/services/inventoryService.js:36-51`.
- Pasos: pieza con stock 23; el panel obtiene su estado; llega una venta de 1 (real: 22); guardar el PUT con el objeto anterior (probado por API con el cuerpo viejo, resultado equivalente al del formulario).
- Obtenido: stock 23 y movimiento `ajuste +1`; la venta queda "deshecha" sin avisar.
- Esperado: el PUT no debería tocar stock (usar solo el endpoint de stock), o enviar el stock esperado y responder 409 si cambió.

**D-05 · Medio · Agente 1 (JS) · La tienda no se resincroniza al reconectarse**
- Archivos: `client/js/live.js:39-59`; `client/js/main.js:101-106` (no hay recarga al volver `online`). El panel sí lo hace en `client/js/admin/main.js:73-81`.
- Pasos: tienda abierta en `/#catalogo?q=Pieza UI`; detener el servidor; con el servidor detenido, cambiar stock y precio de esa pieza en los datos; reiniciar.
- Obtenido: la tienda se reconecta (el siguiente evento sí llega), pero hasta ese evento muestra "4 en almacén" y "25,50 US$" cuando lo real es 9 y 31,50. El precio de venta real lo manda el servidor, pero el cliente ve una cifra equivocada.
- Esperado: al volver la conexión, repintar la vista actual (como hace el panel).

**D-06 · Medio · Agente 2 · El panel lateral móvil no se cierra al elegir un enlace**
- Archivos: `client/admin/index.html:88-98`; `shell.css:24-45` (solo la casilla controla el panel).
- Pasos: a 375 px, abrir el menú y pulsar "Movimientos".
- Obtenido: cambia el hash y la vista, pero `#menu-toggle` sigue marcado y el panel sigue abierto tapando el contenido.
- Esperado: el panel se cierra al navegar. Con solo HTML y CSS es difícil; es probable que requiera una decisión del arquitecto (cierre con una línea de JS o un `<details>`/`:target`). Además el panel no se cierra con Esc ni se anuncia con `aria-expanded`.

**D-07 · Medio · Arquitecto (cruce HTML y JS) · Botones de fila e inputs sin nombre accesible de la pieza**
- Archivos: `index.html:172-189` (Stock/Editar/Eliminar), `index.html:300-303` (label "Precio de venta"), `index.html:308` (Guardar); `inventoryView.js:36-43`, `pricesView.js:32-41` (no escriben `aria-label`).
- Pasos: abrir el panel y listar botones con un lector o con el árbol de accesibilidad.
- Obtenido: 37 botones llamados "Stock", 37 "Editar", 37 "Eliminar", 37 labels "Precio de venta", sin la pieza.
- Esperado: nombre accesible con la pieza ("Editar Pastillas de freno…"). El contrato no define ese hook; hay que acordarlo entre ambos.

**D-08 · Medio · Arquitecto · Vista antigua de inventario sigue en la tienda y falla sin explicación**
- Archivos: `client/index.html` (enlace "Inventario" en la navegación pública); `client/js/views/inventory.js:132-143` (solo un toast con el mensaje de error).
- Pasos: sin sesión, abrir `/#inventario`, pulsar Editar y Guardar.
- Obtenido: la vista se muestra completa (con costos y márgenes, por D-01) y al guardar aparece solo el aviso "Inicia sesión para continuar", sin ruta al login. Con sesión de administrador en el mismo navegador sí funciona, lo que duplica el panel nuevo.
- Esperado: decidir si se retira el enlace, se redirige a `/admin/` o se explica al usuario cómo entrar.

### Bajos

**D-09 · Bajo · Agente 2** · La celda `delta` de movimientos no tiene color por signo. `index.html:254`; `tables.css` sin regla para `data-field="delta"`. Verificado: color idéntico (`rgb(24, 32, 43)`) para +5 y −1. Esperado: distinguir entradas y salidas, sin depender solo del color (el signo ya ayuda). Para estilarlo, el JS necesitaría marcar el signo (cruce con Agente 1).

**D-10 · Bajo · Agente 1** · Cerrar sesión no invalida el token. `sessionToken.js` (sin estado). Tras `POST /api/admin/logout`, la cookie anterior sigue dando 200 en `/api/admin/me` hasta las 8 h. Esperado: lista de revocación en memoria o aviso en el contrato.

**D-11 · Bajo · Agente 1 (código heredado: `domain/order.js:12`)** · `POST /api/orders` con `{"lines":[null]}` responde 500 "Error interno del servidor". `String(l.sku)` se ejecuta antes de comprobar `l`. Esperado: 400 con detalle.

**D-12 · Bajo · Agente 1** · Recarga innecesaria al iniciar el panel: `client/js/admin/main.js:72-81`. `onLiveStatus` llama al oyente al instante con "offline", se marca `hasBeenOffline` y, al llegar el primer "online", se recargan catálogo y movimientos otra vez (dos peticiones de más en cada carga).

**D-13 · Bajo · Agente 2** · Error de consola `Uncaught (in promise) InvalidStateError: Transition was aborted because of invalid state. Page already revealed` al navegar entre login y panel con `@view-transition { navigation: auto }` (`admin-base.css:17-20`). Es inocuo para el usuario, pero ensucia la consola.

**D-14 · Bajo · Agente 1** · Tras eliminar una pieza el foco se pierde (`document.activeElement` pasa a `BODY`): `inventoryView.js:58-64`. Esperado: mover el foco al buscador o a la fila siguiente. (Los diálogos de pieza, stock y confirmación sí devuelven el foco.)

**D-15 · Bajo · Agente 1** · No se bloquea el botón "Guardar" de precios mientras guarda (`pricesView.js:50-72`); dos clics seguidos mandan dos PATCH. Es idempotente, pero no sigue la regla de botón `disabled` mientras se envía de 5.6 para este flujo.

**D-16 · Bajo · Agente 1** · "Stock actual" del diálogo de stock queda fijo mientras está abierto (`stockDialog.js:73`) aunque llegue una venta; el 409 posterior lo corrige.

**D-17 · Bajo · Agente 1** · Incumplen "usar `??` en vez de `||` para valores por defecto" (CLAUDE.md), en código nuevo: `services/authService.js:29`, `config.js:9,13,14`, `scripts/adminSetup.js:24`. Son defendibles (cadena vacía debe contar como ausente), pero conviene comentarlo.

**D-18 · Bajo · Agente 1** · 429 sin cabecera `Retry-After`; la API no envía cabeceras de seguridad (`X-Content-Type-Options`, `X-Frame-Options`/CSP). El riesgo de incrustación en marcos se reduce por `SameSite=Strict`.

**D-19 · Bajo · Agente 2** · CSS: `.fila--stock-bajo .data-table__cell--stock` y `.fila--stock-bajo .data-table__cell--first` (`tables.css:81,86`) son selectores descendientes (CLAUDE.md pide clases planas); además `calc(var(--radius) - 2px)` y `1px` en `shell.css:233-245` (aceptables como bordes/utilidad). El resto de excepciones (`:has`, `:target`, `[aria-busy]`) están comentadas como pide 8.6.

**D-20 · Bajo · Agente 2** · A 375 px, `#precios` tiene `documentElement.scrollWidth = 479`: el `.visually-hidden` (posición absoluta) del label de precio no tiene antecesor posicionado (`tables.css:110-113`) y se sale del contenedor con scroll. No se pudo hacer scroll horizontal real en el emulador (`scrollX` quedó en 0), así que el efecto en un móvil real es NO VERIFICADO.

**D-21 · Bajo · Agente 2** · La casilla del menú no expone estado (`aria-expanded`) ni se cierra con Esc (`index.html:92-98`). Relacionado con D-06.

## 5. Lo que NO se pudo verificar

- `prefers-reduced-motion` en vivo: las herramientas del navegador solo permiten emular esquema de color; revisé en código que cada animación o transición de los 6 CSS tiene su bloque `@media (prefers-reduced-motion: reduce)`.
- Latido SSE de 25 s: no lo esperé en ejecución (solo lectura de `sse.js:24` y prueba unitaria existente). El `retry: 3000` y las cabeceras sí aparecieron en el flujo capturado.
- Formulario de edición de pieza y mensajes de error del formulario de pieza en el navegador (solo lectura; el PUT sí se probó por API y el error del diálogo de stock sí en el navegador). El diálogo de confirmación con un nombre que sea HTML se verificó solo por lectura (`textContent`).
- XSS en el resto de campos (marca, ajuste, OEM) dentro del navegador: creé `XSS-1` con HTML en nombre, marca, ajuste, proveedor, origen, OEM y nota de movimiento y comprobé por API que se guardan tal cual; en el navegador verifiqué nombre (tienda, inventario, precios, diálogo de stock, aviso) y nota de movimiento. Las plantillas usan `textContent` o `html` con escape (`format.js:8-27`).
- Navegación real en un teléfono: solo emulación a 375 px con agente de usuario móvil (D-20).
- Incidente "recarga de /admin/ en móvil que acabó en login.html": NO REPRODUCIDO. Hice 13 cargas y recargas de `/admin/`, `/admin/index.html` y con hash, a 375 px y escritorio, sin redirección. La hipótesis más probable es un reinicio del servidor sin `SESSION_SECRET` (el secreto aleatorio por proceso invalida la cookie), lo cual es el comportamiento documentado en `.env.example`.
- Caducidad real de 8 horas de la sesión: no esperada (solo `Max-Age=28800`; hay pruebas unitarias en `auth.test.js`).
- Contraste en vistas distintas del inventario: medí el inventario (claro y oscuro: todos los pares de texto de 4,95 a 14,72, ningún par bajo 4,5); no medí cada vista ni diálogo.
- `npm run admin:setup` (interactivo, para el dueño): no lo ejecuté.

## 6. Qué probé y cómo

- `npm test`: **94 pruebas, 94 correctas, 0 fallos** (Node v26.13.1).
- Servidor temporal en el puerto 3100 con `DATA_FILE` en la carpeta temporal de la sesión; el hash se generó al vuelo con `hashPassword`; sin `.env`. Reinicié el servidor varias veces (restablecer el límite de intentos, probar la reconexión, y una vez sin administrador: login 503 con "Administrador no configurado: ejecuta npm run admin:setup", `/admin/` sigue redirigiendo). Comprobé al final que `server/data/db.json` y `seed.json` siguen idénticos al respaldo y que ningún archivo del proyecto cambió durante mi sesión.
- HTTP (script propio, fuera del proyecto): 7 rutas protegidas sin sesión: todas 401. 28 variantes de ruta de `/admin/` sin sesión (mayúsculas, `%69ndex.html`, `//admin`, `/admin//index.html`, `..`, `%2e%2e`, `..%2f`, `\`, `%2569`, `%00`, `/admin/login.html/../index.html`, punto final, HEAD): todas 302 a `/admin/login.html`, y con sesión sí cargan; `login.html` pública; CSS y JS de `/css/admin` y `/js/admin` públicos. Cabecera `Origin` ajena (y `null`) en login, pedidos, quejas y PATCH de precio: 403; `Origin` propio: pasa. Cookie con firma falsa o alterada: 401. Límite: fallos 1 a 5 devuelven 401, el 6.º y los siguientes 429, incluida la contraseña correcta. Flujo SSE capturado: cabeceras `text/event-stream`, `no-cache`, `keep-alive`; sin los términos cost, margin, supplier ni actor. Pruebas de stock, precio, movimientos, ventas, carreras y atomicidad descritas en la matriz.
- Navegador integrado (pestañas separadas para panel y tienda): login con error y con éxito, alta de pieza, salida con 409, salida a 0 con "Agotado" en la tienda, entrada, precio menor que el costo y precio válido con actualización en la tienda, venta real desde la tienda (carrito, confirmar) y movimiento `venta` en el panel, baja con confirmación, cierre de sesión y redirección de `/admin/`, reconexión con servidor reiniciado, estados saving/saved con respuesta retardada, foco devuelto por los diálogos, orden de tabulación del login con anillo de foco visible, contraste en claro y oscuro, 375 px, 768 px y 1024 px, consola y vista antigua de inventario sin sesión.
- Lectura de código: servidor completo, `live.js`, `main.js`, `ui.js`, todo `client/js/admin`, ambos HTML y los 6 CSS; búsqueda de `var`, `||`, `.then`, `innerHTML`, `!important`, ids y `px`. En el JS del panel no hay `var`, `onclick`, `innerHTML`, errores tragados ni `||` para valores por defecto; todos los `fetch` comprueban `response.ok` y usan `encodeURIComponent`. En el CSS no hay `!important` ni ids.
