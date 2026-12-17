# AutoCore

Tienda de autopartes nuevas, usadas, reacondicionadas e importadas para cualquier marca, con panel administrativo de inventario, requisa diaria y quejas.

## Arrancar
```powershell
npm install
npm run admin:setup   # una sola vez, lo ejecuta el dueño: crea .env con el correo y la contraseña del administrador
npm run dev           # http://localhost:3000 (se reinicia al cambiar server/src)
npm test              # tests de dominio, servicios, autenticación y rutas
npm run seed          # reinicia los datos de ejemplo (borra server/data/db.json)
```
Requiere Node.js 20 o superior (se probó con Node.js 26).

`npm run admin:setup` pide el correo y la contraseña (mínimo 10 caracteres, sin eco en pantalla) y guarda en `.env` solo el hash de la contraseña. `.env` está en `.gitignore`; `.env.example` explica cada variable. Sin `.env`, el login responde que el administrador no está configurado. Si no defines `SESSION_SECRET`, las sesiones se pierden al reiniciar el servidor.

## Despliegue en Render
`render.yaml` describe el servicio (Node, `npm start`) y una base de datos PostgreSQL de Render, cuya URL se conecta sola como `DATABASE_URL`. En Render: **New → Blueprint**, elige este repositorio y rellena las tres variables secretas: `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH` y `SESSION_SECRET`. Para obtenerlas, ejecuta `npm run admin:setup` en tu equipo y copia esos tres valores desde el `.env` generado (nunca subas el `.env`). Con `TRUST_PROXY=1` el límite de intentos de login cuenta por cliente y no por IP del proxy. Revisa en Render los límites y la caducidad del plan de la base de datos antes de depender de ella.

## Base de datos (Etapa 3)
- **Con `DATABASE_URL`** los datos viven en PostgreSQL (tablas `documents`, `counters` y `meta`, creadas solas al arrancar). **Sin ella** se usa el archivo JSON, como en desarrollo local.
- **Primer arranque con una base vacía:** se copian los datos de `DATA_FILE` si ese archivo existe (tu `db.json` anterior) y, para lo que falte, del seed. Una colección ya inicializada no se vuelve a sembrar.
- **Una sola instancia escribe a la vez.** Los datos se mantienen en memoria y cada transacción se guarda en PostgreSQL de forma atómica. Un cerrojo de PostgreSQL hace que una segunda instancia espere (hasta 60 s) a que la primera se cierre, lo que cubre los despliegues con relevo. No escales a varias réplicas simultáneas.
- **Railway:** añade el servicio PostgreSQL y, en las variables de la aplicación, define `DATABASE_URL` como referencia a la del servicio de base de datos.
- Las sesiones cerradas (`revoked-sessions.json`) siguen en un archivo: sin disco persistente se pierden al redesplegar y una cookie cerrada vuelve a valer hasta que caduque (8 h).

## Dónde está cada cosa
| Ruta | Para quién | Qué hace |
|---|---|---|
| `/#tienda`, `/#catalogo`, `/#carrito` | Cliente | Buscador por vehículo, catálogo, carrito y compra. Stock y precio se actualizan en vivo |
| `/#usados` | Cliente | **Vehículos usados de segunda mano**: tarjetas con marca, modelo, año, millaje, precio, descripción y estado (disponible / reservado), con filtros por marca, año y precio. La página principal trae un bloque destacado que lleva aquí |
| `/login.html` | Todos | Acceso único (clientes y personal) y creación de cuenta. `/admin/login.html` redirige aquí |
| `/admin/` | Administrador | Panel lateral con **Inventario** (alta, edición, baja, entradas y salidas de stock), **Movimientos** (historial) y **Precios** (edición de precios con margen), **Vehículos** (`/admin/#vehiculos`: alta, edición, cambio de estado, búsqueda y baja de vehículos usados) y **Pedidos** (`/admin/#pedidos`: estados, registro de pago a mano y cancelación con devolución de stock) |
| `/admin/#quejas`, `/admin/#requisa`, `/admin/#usuarios` | Dueño y vendedor (Usuarios solo Dueño) | Quejas, Requisa y Usuarios dentro del panel (Etapa 5) |
| `/#inventario`, `/#requisa`, `/#quejas` | Personal | Vistas anteriores de la tienda. Sin sesión muestran un aviso con enlace al login; con sesión de vendedor muestran «—» donde el servidor redactó costos |

## Qué hace el stock
Todo cambio de stock deja un movimiento (`entrada`, `salida`, `ajuste`, `venta`, `alta`, `baja`) con fecha, cantidad, stock resultante y quién lo hizo. El stock nunca queda negativo. Las ventas de clientes también generan su movimiento y cancelar un pedido devuelve el stock con una `entrada`. Cada cambio de stock o precio se emite en vivo por `GET /api/events` (SSE) y la tienda lo refleja sin recargar.

## Arquitectura
```
server/src/
  domain/        reglas de negocio puras (pieza, movimiento de stock, requisa, queja, pedido) — sin Express ni disco
  repositories/  JsonStore (archivo JSON, escritura atómica, transacciones) + repositorio genérico
  services/      casos de uso: catálogo, inventario, stock, ventas, requisa, quejas, autenticación, bus de eventos
  http/          rutas, controladores delgados, sesión, guardia de /admin/, SSE y manejo central de errores
  app.js         raíz de composición: conecta repositorios → servicios → rutas
client/
  index.html, css/   tienda (diseño congelado: tokens, base, layout, componentes)
  js/                router por hash, cliente de API, carrito, vistas y live.js (actualización en vivo)
  admin/             HTML del login y del panel
  css/admin/         estilos del panel
  js/admin/          lógica del panel, enlazada al HTML por atributos data-*
docs/
  CONTRACT.md        contrato entre servidor, JS y HTML del panel
  PLAN-ADMIN.md      plan por fases del panel administrativo
  QA-REPORT.md, QA-REPORT-REGRESION.md   informes de auditoría
```
Las dependencias apuntan hacia adentro: `http → services → domain`. Para pasar a SQLite o PostgreSQL basta con escribir repositorios con los mismos métodos y cambiarlos en `repositories/index.js`.

## API
Públicas: `GET /api/used-vehicles` y `GET /api/used-vehicles/:sku` (solo `disponible` y `reservado`; un vendido responde 404) · `GET /api/categories` · `GET /api/vehicles` · `GET /api/origins` · `GET /api/parts` y `GET /api/parts/:sku` (vista pública, sin costo, margen ni proveedor) · `POST /api/orders` (compra; limitada a 10 por hora y por IP) · `GET /api/events` (SSE) · `GET /api/health`

Con sesión del panel (401 sin ella; algunas rutas solo del Dueño, ver Etapa 5): `POST /api/parts` · `PUT|DELETE /api/parts/:sku` · `POST /api/parts/:sku/stock` · `PATCH /api/parts/:sku/price` · `GET /api/movements` · `GET /api/inventory/summary` · `GET /api/orders` · `GET /api/orders/:id` · `POST /api/orders/:id/payment` · `PATCH /api/orders/:id/status` · `GET|POST /api/complaints` · `PATCH /api/complaints/:id` · `GET /api/requisition/today` · `GET|POST /api/requisition/requests` · `PATCH /api/requisition/requests/:id` · `GET /api/admin/me`. Con sesión, `GET /api/parts*` devuelve la vista completa.

Con sesión, además: `POST /api/used-vehicles` · `PUT|DELETE /api/used-vehicles/:sku` · `PATCH /api/used-vehicles/:sku/status`. Con sesión, `GET /api/used-vehicles*` devuelve también los vendidos y las fechas de alta y actualización.

Solicitudes de compra de vehículos (cliente con sesión): `POST /api/used-vehicles/:sku/requests` · `GET /api/my/vehicle-requests`; personal: `GET /api/vehicle-requests` · `PATCH /api/vehicle-requests/:id`.

Sesión única (Etapa 6): `POST /api/auth/login` · `POST /api/auth/register` · `POST /api/auth/logout` · `GET /api/auth/me`; cliente: `GET /api/my/orders[/:id]` · `GET|PATCH /api/my/profile` · `POST /api/my/password`; personal: `GET /api/customers` · `PATCH /api/customers/:id` (Dueño). Antiguas: `POST /api/admin/login` · `POST /api/admin/logout` · `POST /api/admin/password` · `GET /api/admin/me` (`{ username, displayName, role }`). Usuarios (solo Dueño): `GET /api/users` · `POST /api/users` · `PATCH /api/users/:id`.

## Etapa 2: vehículos usados
Sección de vehículos de segunda mano, en la misma aplicación, con la misma base y el mismo panel (el diseño existente no cambia; los estilos nuevos están en `client/css/vehicles.css` y `client/css/admin/vehicles.css`).

- **Datos de un vehículo**: `sku` propio (`VH-0001`…), `brand` (marca), `model`, `year` (entero entre 1950 y el año actual + 1), `mileage` (millas, entero ≥ 0), `price` (US$, > 0), `description`, `status` (`disponible`, `reservado`, `vendido`), `createdAt` y `updatedAt`. Marca (máx. 40), modelo (máx. 60) y descripción (máx. 1000) son obligatorios. No hay fotos todavía.
- **Rutas**: `/api/used-vehicles` (no confundir con `/api/vehicles`, el buscador marca → modelo → año de las piezas). Filtros de lectura: `brand`, `minYear`, `maxYear`, `minPrice`, `maxPrice`, `q` y (con sesión) `status`. Los errores de validación responden 400 con la lista de campos.
- **Visibilidad**: sin sesión solo se ven `disponible` y `reservado`, sin fechas internas; los vendidos no se listan y su SKU da 404. Con sesión se ve todo.
- **Panel** (`/admin/#vehiculos`): tabla con búsqueda y filtro de estado, alta y edición en un diálogo, estado cambiable desde la propia fila, y baja con confirmación. En pantallas de 64 rem o menos, las filas pasan a tarjetas.
- **Tienda**: enlace «Vehículos usados» en la navegación (`#usados`) y bloque destacado en `#tienda`.
- **En vivo**: cada alta, edición, cambio de estado o baja emite `usedVehicle.changed` (`{ reason, sku, at }`) por `/api/events`; la tienda y el panel se actualizan solos.
- **Bases de datos existentes**: al arrancar, si `db.json` no tiene la colección `usedVehicles`, se completa desde `seed.json` (los vehículos de ejemplo y su contador `VH`; los lotes nuevos del seed se añaden una sola vez, ver «Solicitudes de compra de vehículos usados») sin tocar ninguna colección que ya exista. Si prefieres empezar sin ejemplos, elimina los vehículos desde el panel.

Los datos de `server/data/seed.json`, incluidos los 14 vehículos usados (Toyota Corolla, Honda CR-V, Ford F-150, Nissan Sentra, BMW Serie 3 y Chevrolet Silverado —este último «vendido» para demostrar que no se lista—, más Hyundai Elantra, Kia Sportage, Mazda CX-5, Mercedes-Benz Clase C, Volkswagen Jetta, Jeep Wrangler —reservado—, Dodge Ram 1500 y Mitsubishi Outlander), son de ejemplo.

## Etapa 4: pedidos con estados y pago registrado a mano
No hay cobro en línea ni proveedor de pagos: el cliente hace el pedido en la web, el negocio lo gestiona y el pago **se registra a mano** en el panel. La moneda sigue siendo US$.

- **Estados**: `pendiente` → `pagado` → `enviado` → `entregado`, y `cancelado`. Transiciones permitidas: pendiente→pagado, pendiente→cancelado, pagado→enviado, pagado→cancelado, enviado→entregado. Cualquier otra responde 409 con el motivo. `entregado` y `cancelado` son finales. Cada pedido guarda `status`, `history` (`[{ status, at, actor }]`) y, una vez pagado, `payment` (`{ method, reference, amount, paidAt, actor }`, con `method` ∈ `efectivo | transferencia | tarjeta | otro`, `reference` opcional de hasta 60 caracteres y `amount` igual al total del pedido: no hay pagos parciales).
- **Pedido desde la tienda** (`POST /api/orders`, público): descuenta el stock al crearlo y nace `pendiente`. Datos: `customer` (opcional), `phone` (obligatorio, 7 a 20 caracteres: dígitos, espacios, `+`, `-` y paréntesis), `delivery` (`recogida` | `envio`, obligatorio), `address` (obligatoria y de hasta 200 caracteres solo con `envio`), `notes` (opcional, hasta 300) y `lines`. Responde `201` con solo `{ id, status, total }`.
- **Cancelar devuelve el stock**: un movimiento `entrada` por línea con la nota «Cancelación del pedido PD-…» (actor: el administrador), las vendidas de la pieza bajan lo que había sumado esa venta (nunca quedan negativas) y se emite el `stock.changed` de siempre. Todo ocurre en una sola transacción: si algo falla, el pedido sigue como estaba. Si una pieza ya no existe en el catálogo, se omite esa línea. Cancelar un pedido ya pagado **no registra ningún reembolso**: se hace aparte.
- **API** (admin, 401 sin sesión, CSRF por `Origin` como el resto): `GET /api/orders` (filtros `status` y `q` por número, cliente o teléfono; sigue devolviendo una lista), `GET /api/orders/:id`, `POST /api/orders/:id/payment` con `{ method, reference? }` (solo pendiente→pagado) y `PATCH /api/orders/:id/status` con `{ status }` para `enviado`, `entregado` o `cancelado` (`pagado` solo se alcanza con `/payment`). Pagar dos veces o cancelar dos veces da 409.
- **Panel** (`/admin/#pedidos`): tabla con búsqueda y filtro de estado, estado como etiqueta (color + texto), detalle en un diálogo (piezas, total, cliente con teléfono como enlace `tel:`, entrega, notas, pago e historial) y las acciones válidas según el estado: Registrar pago (método y referencia), Marcar enviado, Marcar entregado y Cancelar (con confirmación que avisa de la devolución de stock y, si ya estaba pagado, de que el reembolso se hace aparte). El menú lateral muestra el número de pedidos pendientes. Se actualiza en vivo con el evento `order.changed`, que solo reciben los administradores y no lleva datos del cliente.
- **Tienda**: el carrito pide teléfono, entrega (recogida o envío, con dirección si es envío) y notas, con validación nativa. Al confirmar muestra el número de pedido, el estado «Pendiente» y que el negocio se pondrá en contacto para coordinar el pago y la entrega. No hay consulta pública de pedidos.
- **Límites contra abuso** del `POST /api/orders` público: **10 pedidos por hora por IP** (a partir del 11.º, `429` con `Retry-After`; solo cuentan los pedidos con el cuerpo válido, también los que luego fallan por falta de stock), **30 líneas por pedido** y **50 unidades por línea**. En Render, con `TRUST_PROXY=1` el límite cuenta por cliente y no por IP del proxy. Los contadores viven en memoria: se reinician al reiniciar el servidor.
- **Pedidos anteriores a la Etapa 4** (los de `db.json` o del seed que no tienen `status`): al leerlos se tratan como `entregado`, con `phone`, `delivery`, `address` y `notes` vacíos, sin historial ni pago. El archivo no se migra ni se modifica; son estados finales, así que no se pueden cancelar ni cambiar.

## Etapa 5: roles y usuarios en el panel
Dos roles, mismo panel y mismo diseño. Los estilos nuevos están en `client/css/admin/staff.css`.

- **Dueño integrado**: el administrador del `.env` (`ADMIN_EMAIL` / `ADMIN_PASSWORD_HASH`) sigue entrando igual. No vive en la base de datos, no aparece en la lista de usuarios y no se edita ni se desactiva desde el panel. **Su contraseña se cambia con `npm run admin:setup`** (y reiniciando el servidor).
- **Cuentas guardadas** (colección `users`, ids `US-0001`…): las crea el Dueño en el panel (**Usuarios**, solo Dueño). Campos: `username` (3–40, minúsculas, `[a-z0-9._-]`, único y distinto del ADMIN_EMAIL), `displayName` (1–60), `role` (`dueno` | `vendedor`), `active`, contraseña (scrypt, mínimo 10 caracteres y distinta del usuario) y fechas. La API nunca devuelve el hash ni la versión de sesión.
- **Login**: el campo «Usuario» acepta el correo del Dueño integrado o el usuario de una cuenta guardada activa. Mismo mensaje y mismo coste de verificación si el usuario no existe o está inactivo (se verifica un hash señuelo), y se mantiene el límite de 5 intentos fallidos por IP.
- **Sesiones**: el token firmado lleva usuario y rol, y **en cada petición** se revalida contra la base (usuario existente, activo, `sessionVersion` y rol iguales). Desactivar, restablecer la contraseña o cambiar el rol suben `sessionVersion` y cortan las sesiones abiertas (también las conexiones en vivo). Un Dueño guardado puede crear usuarios pero no desactivarse, degradarse ni restablecer su propia contraseña desde la tabla (409); para esto último usa «Cambiar contraseña».
- **Cambiar contraseña** (cuentas guardadas): botón en la cabecera → `POST /api/admin/password { currentPassword, newPassword }`; la sesión actual sigue viva con una cookie nueva y las demás se cierran. Tras 5 intentos fallidos con la actual, 429. El Dueño integrado recibe 403 con la instrucción de `admin:setup`.
- **Auditoría**: movimientos de stock, pagos e historial de pedidos guardan como `actor` el usuario de quien actuó (o el correo del Dueño integrado).

### Matriz de permisos
| Área | Dueño | Vendedor |
|---|---|---|
| Pedidos (ver, registrar pago, enviado, entregado, cancelar) | Sí | Sí |
| Quejas (ver, crear, cambiar estado) | Sí, con costo de la solución | Sí, sin costo de la solución |
| Requisa (ver, solicitudes de clientes, marcar pedida) | Sí, con costos y proveedor | Sí, sin costos ni proveedor |
| Vehículos usados (alta, edición, estado, baja) | Sí | Sí |
| Solicitudes de compra de vehículos (ver con datos de contacto y cambiar estado) | Sí | Sí |
| Inventario | Lectura y escritura | Solo lectura, sin costo, margen ni proveedor |
| Entradas y salidas de stock, precios, alta, edición y baja de piezas | Sí | No (403) |
| Movimientos | Sí | No (403) |
| Resumen de inventario | Completo | Sin valor a costo |
| Usuarios | Sí | No (403) |

La autorización se aplica en el **servidor**: cada ruta de `/api` declara una política (`guard.public | session | staff | owner`, en `server/src/http/middleware/access.js`); 401 sin sesión y 403 con mensaje claro si el rol no alcanza. Ocultar menús en el panel es solo comodidad. `server/tests/roles.test.js` recorre el enrutador y falla si una ruta no declara política o no está en la matriz ruta × rol (anónimo, vendedor, Dueño integrado, Dueño guardado).

### Campos redactados para el vendedor
- `GET /api/parts`, `GET /api/parts/:sku`: sin `cost`, `margin` ni `supplier`. No puede ordenar por esos campos (400) y la búsqueda `q` no mira el proveedor.
- `GET /api/inventory/summary`: sin `valueAtCost` ni `transitValueAtCost`.
- `GET /api/requisition/today`: líneas sin `unitCost` ni `supplier`; totales sin `purchaseTotal`.
- `GET|POST /api/requisition/requests`, `PATCH /api/requisition/requests/:id`: sin `estimatedCost` ni `supplier`. Si el vendedor intenta fijarlos al crear, 403.
- `GET|POST /api/complaints`, `PATCH /api/complaints/:id`: sin `resolutionCost` (es un gasto del negocio) y sin `resolutionCostTotal`. Si intenta fijar un costo al crear, 403.
- SSE (`/api/events`), pedidos, vehículos usados: no llevan datos de costo, no necesitan redacción.
- Quedan visibles para el vendedor: precio, stock, stock mínimo, ubicación, unidades vendidas, valor del stock a precio de venta, ingresos por ventas y venta potencial de la requisa.

### Límites
- El Dueño integrado no se gestiona desde el panel. No hay recuperación de contraseña por correo: la restablece el Dueño. No hay eliminación de usuarios (solo desactivar). No hay SSE de usuarios ni de quejas: esas vistas se refrescan al abrirlas.
- Las sesiones cerradas siguen en `revoked-sessions.json`; las de usuarios desactivados no lo necesitan porque se revalidan contra la base.
- Bases existentes: `db.json` sin `users` arranca con la colección vacía; en PostgreSQL la colección nueva se inicializa vacía.

## Etapa 6: cuentas de cliente y acceso único

- **Cuenta obligatoria para comprar.** `POST /api/orders` exige sesión de cliente (401 sin ella; 403 con sesión de personal). El pedido queda ligado por `customerId`; nombre y teléfono salen de la cuenta. Los pedidos anteriores sin `customerId` siguen siendo válidos.
- **Un solo login** en `/login.html` (iniciar sesión / crear cuenta). `POST /api/auth/login` resuelve el identificador en este orden: Dueño del `.env`, usuarios del panel, clientes. Cliente va a la tienda (`/`, o a `?next=` si es una de `carrito`, `cuenta`, `catalogo`, `usados`, `tienda`); Dueño y Vendedor van a `/admin/`. `/admin/login.html` redirige con 302 a `/login.html`.
- **Privilegios separados.** Cookies distintas (`autocore_admin`, `autocore_customer`; HttpOnly, SameSite=Strict, Secure en HTTPS, 8 h) y tokens con audiencia: un token de cliente no sirve como administrador ni al revés; cada petición revalida la cuenta (activa, versión de sesión). Los eventos SSE del panel solo van a sesiones de personal. Los tokens de administrador anteriores siguen valiendo.
- **Límites.** 5 registros por hora y por IP (429 con `Retry-After`), 10 pedidos por hora, 30 líneas y 50 unidades por pedido, 5 fallos de contraseña actual al cambiarla, y el limitador de intentos de login existente.
- **Recuperación de contraseña por el negocio.** No hay verificación de correo ni correos de recuperación: el Dueño restablece la contraseña en el panel (**Clientes**), lo que cierra las sesiones del cliente. El Dueño también activa o desactiva cuentas; el Vendedor solo consulta la lista.
- **Datos personales guardados:** nombre, correo, teléfono, hash scrypt de la contraseña (nunca se devuelve), fecha de alta y último acceso, y el vínculo con sus pedidos.

## Solicitudes de compra de vehículos usados

- **Tienda (`/#usados`)**: cada tarjeta tiene **«Quiero comprarlo»** y **«Ver estado»**. «Ver estado» abre un diálogo con marca, modelo, año, millaje, precio, descripción, el estado del vehículo (disponible / reservado / vendido) y, si el cliente tiene sesión y ya pidió ese vehículo, el estado de su solicitud; consulta datos frescos al abrirlo. «Quiero comprarlo» exige cuenta de cliente: sin sesión muestra un aviso con enlace a `/login.html?next=usados`; una sesión de administración recibe un aviso (no puede solicitar, igual que en el carrito); un vehículo reservado o vendido deja el botón deshabilitado con la razón escrita. Con sesión de cliente abre una confirmación con mensaje opcional (hasta 300 caracteres). No hay pago en línea ni la solicitud reserva el vehículo: el negocio contacta al cliente.
- **Mi cuenta** muestra «Mis solicitudes de vehículos» con vehículo, fecha, estado y mensaje.
- **Estados**: `recibida` → `contactada` → `cerrada` (o `descartada`); cerrada y descartada son finales. **Una sola solicitud abierta por cliente y vehículo** (409) y **10 solicitudes por hora y cliente** (429; contador en memoria). El cliente no puede enviar más campos que `message`.
- **Panel** (`/admin/#vehiculos`, sección «Solicitudes de compra»): tabla con vehículo, cliente, contacto (correo y teléfono como enlaces), fecha, mensaje y un selector que solo ofrece las transiciones válidas; el menú lateral muestra cuántas solicitudes están en «recibida». Lo ven y gestionan Dueño y Vendedor. Evento en vivo `vehicleRequest.changed` solo para administradores.
- **Vehículos de ejemplo nuevos en bases existentes**: al arrancar, cada base (archivo JSON o PostgreSQL) recibe **una sola vez** los vehículos del lote del seed cuyo sku no exista (el marcador `seedVehicleBatches` vive en `meta`). Un vehículo que el Dueño borre después no vuelve a aparecer. Si ya habías creado un vehículo propio con un sku del lote (`VH-0007` en adelante), se conserva el tuyo y esa ficha del seed no se añade.
