# QA de regresión AutoCore (Agente 3)

Fecha: 2026-12-06. Histórico previo: `docs/QA-REPORT.md` (no modificado).

## 1. Veredicto global

**LISTO CON RESERVAS.**
Los 21 defectos originales quedan corregidos, salvo D-17 y D-19 (parciales, aceptados en CONTRACT 9.4); no hay defectos críticos ni altos abiertos.
Quedan 6 hallazgos nuevos, todos de severidad baja (D-22 a D-27); el más visible para el usuario es D-22 (panel colapsado a mano en escritorio ancho que se reabre solo).

`npm test`: 108 de 108 pruebas pasan (esperado 108).

## 2. Tabla de verificación (A)

Estados: VERIFICADO / NO CORREGIDO / PARCIAL / NO VERIFICADO. Todo lo marcado VERIFICADO se ejecutó por mí contra el servidor temporal (puerto 3100).

| Id | Estado | Evidencia |
|---|---|---|
| D-01 | VERIFICADO | Sin sesión, `GET /api/parts` y `/api/parts/:sku` no traen cost, margin, supplier, location, minStock, sold ni stockValue (ni en listado ni en detalle). Resumen, pedidos, quejas y requisa dan 401 sin sesión. `sort=cost/margin/stockValue/supplier` y `status=vendido` dan 400. `q=akebono` y `q=toyota` sin sesión no encuentran nada por proveedor; con sesión sí. SSE sin sesión no trae delta ni reason; con sesión llega completo. |
| D-02 | VERIFICADO | A 1280, 1024, 768 y 375 px las acciones de Inventario quedan visibles sin desplazar. |
| D-03 | VERIFICADO | A los mismos anchos, campo de precio, margen y Guardar visibles; un precio menor que el costo muestra su error dentro de la vista. |
| D-04 | VERIFICADO | PUT con `expectedStock` viejo da 409. En el navegador, con dos pestañas: pestaña A abre el diálogo de edición (stock 24), pestaña B registra una entrada, A guarda y el diálogo muestra "El stock cambió mientras editabas: ahora hay 26 y esperabas 24..." y sigue abierto. PUT sin `expectedStock` o con valor no numérico se valida. |
| D-05 | VERIFICADO | Tienda abierta en `#catalogo`; detuve el servidor, cambié stock (2 a 7) y precio (12,50 a 20,00) en el db.json temporal con el servidor caído, lo reinicié. La misma pestaña (sin recargar) repintó la tarjeta con 20,00 US$ y 7 en almacén. |
| D-06 | VERIFICADO | A 375 px el menú se cierra al pulsar un enlace y con Esc. Ver D-22 para el comportamiento en escritorio ancho. |
| D-07 | VERIFICADO | En Inventario y Precios todos los botones e inputs visibles tienen nombre accesible (aria-label con el nombre de la pieza; etiqueta "Precio de venta"; "Guardar precio de ..."). 0 elementos sin nombre en las vistas revisadas. |
| D-08 | VERIFICADO | Sin sesión, #inventario, #requisa y #quejas muestran "Inicia sesión como administrador para ver esta sección." con enlace a `/admin/login.html`. Con sesión las tres cargan sus datos (36 filas, 11 líneas, 5 quejas) y sin aviso. |
| D-09 | VERIFICADO | Los deltas llevan triángulo (`::before` "▲ " / "▼ " con texto alternativo vacío) además del color. Contraste medido: oscuro 9,06 (positivo) y 6,87 (negativo); claro 4,97 y 6,53. Todos superan 4,5. |
| D-10 | VERIFICADO | Dos sesiones abiertas; logout de la 1 deja la cookie vieja con 401 y la sesión 2 sigue en 200. Logout repetido o sin cookie es idempotente. Ver D-23. |
| D-11 | VERIFICADO | Pedido con línea nula, número, texto, sku no texto, sin cantidad, duplicada o vacía devuelve 400 con detalle. |
| D-12 | VERIFICADO | Una carga del panel hace 5 peticiones, sin recarga extra al arrancar. |
| D-13 | VERIFICADO | Consola sin InvalidStateError tras login y panel. Solo hay errores esperados de mis pruebas (400, 401, 409, caída del servidor); hay también dos 404 de recurso sin identificar (ver sección 6). |
| D-14 | VERIFICADO | Al borrar una pieza, el foco pasa al buscador visible de Inventario (`q`, "Buscar piezas"); no se pierde en body. |
| D-15 | VERIFICADO | Doble clic sintético inmediato en "Guardar precio" envía una sola petición PATCH (el valor pasó a 43,00). Es doble `click()` por script, no doble clic físico. |
| D-16 | VERIFICADO | Diálogo de movimiento abierto con "Stock actual: 26"; otra pestaña restó 3; el diálogo pasó a "Stock actual: 23" sin cerrarlo. |
| D-17 | PARCIAL | Quedan `||` en `authService.js` (línea 32-33) con comentario justificativo; aceptado en CONTRACT 9.4. El resto del servidor lo verifiqué leyendo, no con prueba dirigida. |
| D-18 | VERIFICADO | 429 por 5 fallos de login con cabecera Retry-After. `X-Content-Type-Options`, `X-Frame-Options` y `Referrer-Policy` presentes en `/api/parts`, `/`, `/admin/login.html` y en errores `/api/...`. |
| D-19 | PARCIAL | Medido en el navegador: 196 reglas del CSS del panel, sin selectores por id ni con `>`/`~`. Quedan 8 selectores con una relación (descendiente o hermano) de estado: `.form[aria-busy] .btn__spinner`, `.form[aria-busy] .form__body`, tres `.segmented__input:... + .segmented__text`, `.menu-toggle__input:focus-visible + .menu-toggle` y `.workspace__main:not(:has(.view:target)) .view--default`. Ninguno pasa de un nivel; es la excepción de CONTRACT 9.4. `!important` solo existe en `base.css` líneas 21 y 29 (tienda, ya existentes). |
| D-20 | VERIFICADO | A 375 px las tres vistas no desbordan horizontalmente el documento (scrollWidth igual al ancho). Ver D-27 para la tabla de movimientos. |
| D-21 | PARCIAL | Ver D-22: en escritorio ancho el panel colapsado a mano se reabre al pulsar un enlace o Esc. |

## 3. Resultados de B

**Recorrido de extremo a extremo (VERIFICADO).** Login por el formulario real, creación de pieza, entrada y salida, 409 por stock desactualizado, precio válido, precio menor que el costo (400 con error visible), movimientos en la vista Movimientos, baja por el diálogo de confirmación (movimiento `baja` registrado), logout. Todo respondió como se espera.

**Flujo en vivo con la tienda en otra pestaña (VERIFICADO).** Con la tarjeta RG-0011 abierta en la tienda:
- El precio cambió de 9,00 a 12,50 US$ sin recargar.
- Stock a 0: la tarjeta pasó a "Agotado" y el botón a "Sin stock" deshabilitado.
- Entrada de 3 unidades: volvió a "3 en almacén" con botón "Añadir".
- Compra desde la tienda (pedido PD-20882): en el panel apareció el movimiento `venta −1` con referencia `cliente PD-20882` y la fila de Inventario pasó a stock 2.
- La tienda no mostró costo, proveedor ni margen en ningún momento.

`npm test`: 108/108.

## 4. Hallazgos de C

- Tienda sin cambios: los 5 archivos congelados son idénticos a `backup-pre-admin`; `ui.js`, `main.js` y las tres vistas antiguas cambian solo lo indicado (aviso con enlace). `db.json` y `seed.json` sin cambios (marca de fecha del 30 de noviembre, anterior a mis pruebas; usé un DATA_FILE temporal). No se creó `.env`. Puerto 3000 no usado.
- Menú: el JS desmarca el checkbox al pulsar un enlace. En escritorio ancho "marcado = panel colapsado", y eso invierte la semántica (D-22).
- Botones solo icono en escritorio ancho (1280 px): aria-label ("Editar <pieza>") y texto oculto ("Editar", recortado a 1x1 px) no se duplican ni se contradicen; el aria-label prevalece. Cada botón tiene también `title`.
- Pared entre login y panel: no verifiqué visualmente que ya no hay fundido (NO VERIFICADO).
- Tarjetas con `data-label`: las celdas tienen el atributo y el CSS lo usa como contenido; no probé lectura con lector de pantalla ni teclado a fondo (NO VERIFICADO).
- Contraste de `celda--positiva` y `celda--negativa` en claro y oscuro: ver D-09.

## 5. Defectos nuevos o abiertos (D)

**D-22. Panel colapsado a mano en escritorio ancho se reabre solo.** Severidad: Baja. Agente: 2 (CSS y JS de navegación). Archivos: `client/js/admin/navigation.js`, `client/css/admin/shell.css`.
- Pasos: a 1280 px, pulsar el botón de menú (riel de 68 px), luego pulsar un enlace del panel o Esc.
- Obtenido: el checkbox pasa a desmarcado y el panel vuelve a 240 px.
- Esperado: el colapso hecho por el usuario se mantiene hasta que él lo cambie; el cierre automático solo aplica en móvil. A 1024 px el botón alterna bien.

**D-23. La lista de sesiones revocadas se pierde al reiniciar el servidor.** Severidad: Baja. Agente: 1. Archivo: `server/src/services/authService.js` (`#revoked`). Pasos: logout, reiniciar servidor, reusar la cookie vieja. Obtenido: la cookie vuelve a valer hasta su caducidad (8 h). Esperado: documentarlo o persistir revocaciones. Es consecuencia del diseño en memoria del contrato.

**D-24. La vista pública sigue revelando "vendido" en `statuses`.** Severidad: Baja. Agente: 1. Archivo: `server/src/domain/part.js`, líneas 82-88 y 113-121. Pasos: `GET /api/parts/RG-0011` sin sesión tras una venta. Obtenido: `"statuses":["almacen","vendido"]`, lo que expone que `sold > 0` aunque `sold` esté oculto y `status=vendido` bloqueado. Esperado: filtrar "vendido" de `statuses` en la vista pública.

**D-25. Margen absurdo con precio muy bajo.** Severidad: Baja (cosmética). Agente: 2. Pasos: en Precios, escribir un precio mucho menor que el costo antes de guardar. Obtenido: el margen en vivo muestra cifras como -184900 %. Esperado: acotar o mostrar "—" cuando el precio es menor que el costo.

**D-26. El nivel del SSE (público o admin) se decide al conectar.** Severidad: Baja. Agente: 1. Archivo: `server/src/http/sse.js`, línea 30. Una conexión abierta antes del logout sigue recibiendo cargas de administrador hasta que se cierre. Lo vi leyendo el código; no lo probé en ejecución (NO VERIFICADO en ejecución).

**D-27. La tabla de Movimientos mantiene desplazamiento horizontal a 1024 px o menos.** Severidad: Baja. Agente: 2. Obtenido: ancho propio de unos 896 px dentro de su contenedor con scroll horizontal. El documento no desborda, pero contradice la intención de tarjetas en móvil para esa tabla. Revisar si es deliberado.

Abiertos de la ronda anterior: D-17 y D-19 (PARCIAL, aceptados por CONTRACT 9.4).

## 6. Lo que NO se pudo verificar

- Fundido eliminado entre login y panel (solo revisión de código, sin comprobación visual).
- Lectura con lector de pantalla o teclado de las tarjetas con `data-label`.
- Comportamiento sin `@starting-style` y con `prefers-reduced-motion` en vivo (CONTRACT 9.4).
- Doble clic físico en Guardar precio (solo doble `click()` por script).
- Origen de dos respuestas 404 en la consola del panel (no identifiqué la URL).
- D-26 en ejecución.
- Revisión de Retry-After más allá de su presencia.
- Pestañas en segundo plano: las transiciones CSS se midieron con la pestaña al frente; el resto de comprobaciones pueden haberse hecho con la pestaña en segundo plano.

## 7. Cómo se probó

- Servidor temporal en el puerto 3100 con `DATA_FILE` fuera del proyecto; credenciales inventadas pasadas solo como variables de entorno del proceso; hash con `hashPassword`; sin `.env`; nunca el puerto 3000 ni el `db.json` del proyecto.
- Scripts de Node (`http`) para la batería de API y SSE; navegador integrado con emulación de ancho (1280, 1024, 768, 375), `elementFromPoint`, lectura de peticiones y de consola; dos pestañas para D-04, D-16 y el flujo en vivo; contraste calculado con la fórmula WCAG sobre los colores calculados por el navegador, en claro y en oscuro.
- Al terminar: servidor detenido (puerto 3100 libre), pestañas cerradas, viewport restaurado, sin git. Archivos del proyecto cambiados por mí: solo `docs/QA-REPORT-REGRESION.md`.
