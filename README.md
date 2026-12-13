# Handle Service

Plataforma para contratar servicios comunes y poco comunes. API REST con Node.js, Express y MongoDB (Mongoose), mas una interfaz web sin frameworks.

## Requisitos

- Node.js 20 o superior
- MongoDB: instalado localmente (servicio de Windows "MongoDB"), en Docker o en MongoDB Atlas
- Redis (para bloquear franjas mientras el cliente confirma): en Docker, con Docker Desktop abierto.
  Sin Redis se puede usar `REDIS_URL=memoria` en el `.env` (solo un proceso; los bloqueos se pierden al reiniciar).

`docker-compose.yml` trae los dos servicios. Levanta solo los que no tengas instalados:

```
docker compose up -d redis          (si MongoDB ya está instalado en el equipo)
docker compose up -d                (MongoDB y Redis en Docker)
```

Si MongoDB está instalado localmente, no uses `docker compose up -d` a secas: el contenedor `mongo`
intenta usar el mismo puerto y no arranca.

## Puesta en marcha

```
npm install
copy .env.example .env      (ajustar MONGODB_URI si usan Atlas)
docker compose up -d redis  (o REDIS_URL=memoria en el .env)
npm run seed                (carga handleservice_colecciones.json; BORRA los datos que haya en la base)
npm run dev                 (servidor en http://localhost:3000)
npm test                    (pruebas con MongoDB y Redis en memoria; no tocan tu base)
```

El `seed` solo hace falta la primera vez: si la base ya tiene datos, sáltalo. Al arrancar, la consola
debe mostrar `[MongoDB] conectado a ...`. Redis se conecta la primera vez que se bloquea una franja; si
no está disponible, esa acción responde 503 y el resto de la aplicación sigue funcionando.

El `seed` lee **`handleservice_colecciones.json`** (formato extendido de MongoDB: `$oid`/`$date`) con las
colecciones `categorias`, `servicios`, `usuarios`, `disponibilidad`, `ordenes` y `liquidaciones`. Por defecto
lo busca en la raíz del repositorio (junto a `Handle-Service/`) y en la propia carpeta `Handle-Service/`; se
puede indicar otra ruta con `COLECCIONES_FILE=/ruta/al/archivo.json`. El formato nuevo de `disponibilidad`
agrupa las franjas por día (`franjas[]`) y se aplana a un documento por franja al cargar, conservando el `_id`
de cada franja para que `orden.franja` siga apuntando correctamente.

La interfaz web queda en http://localhost:3000 y la API en http://localhost:3000/api.

## Inicio de sesión y roles

Las contraseñas se guardan con `scrypt` (sal aleatoria por usuario) y nunca se devuelven en las
respuestas. El inicio de sesión entrega un JWT que se envía en cada petición protegida como
`Authorization: Bearer <token>`. El secreto se configura en `JWT_SECRET` (ver `.env.example`).

Cada usuario tiene `roles` (`cliente`, `prestador` y/o `administrador`). Una misma persona puede ser
cliente y prestador a la vez: el perfil de prestador vive en `perfilPrestador` dentro del usuario y
no existe la colección `prestadores`. Las rutas `/api/prestadores` son una vista sobre esos usuarios.
Se aceptan además los nombres anteriores (`usuario`, `admin`) y el campo `rol` singular.

| Rol (`roles`) | Alias | Permisos principales |
|---|---|---|
| `cliente` | `usuario` | Crea órdenes, edita su propio perfil, ve sus órdenes y puede aceptar/asignar, agendar, pagar, calificar, cancelar o abrir reclamos. |
| `prestador` | `prestador` | Publica servicios, edita su perfil, oferta servicios y certificaciones, cotiza órdenes solicitadas y gestiona las que tiene asignadas. |
| `administrador` | `admin` | Acceso total: categorías, servicios, usuarios, prestadores y órdenes. |

Cuentas del `seed` (del `handleservice_colecciones.json`). Si el JSON trae un `passwordHash` que no es
`scrypt`, el seed genera la clave `<nombre-del-correo>12345`:

- `carlos@example.com` / `carlos12345` (administrador)
- `maria@example.com` / `maria12345` (cliente y prestador)
- `laura@example.com` / `laura12345` (cliente)
- `andres@example.com` / `andres12345` (prestador)

También se puede crear una cuenta desde la interfaz (botón **Ingresar** → **Regístrate**) o con
`POST /api/auth/registro` indicando `roles: ["cliente"]` o `roles: ["prestador"]` (también se acepta
`rol: "usuario"` o `rol: "prestador"`). El campo `rol` singular se conserva como alias calculado.

Una cuenta recién creada como cliente puede aplicar a prestador sin registrarse de nuevo:
`POST /api/prestadores` acepta el `Authorization: Bearer <token>` y añade `prestador` a los `roles`
**del mismo usuario**, con `perfilPrestador.estado = "pendiente"`. La respuesta incluye un `token`
y un `usuario` actualizados para refrescar la sesión; el usuario conserva `cliente`, así que puede
seguir solicitando servicios. Un usuario normal no puede indicar el correo de otra cuenta (409) y
solo puede aplicar una vez. Sin token sigue el alta pública de siempre; un administrador sí puede
crear prestadores con cuentas separadas enviando otro `email`.

Lo inverso también es posible: un prestador puede usar su cuenta **también como cliente** para
contratar servicios, con el botón **Usar también como cliente** (en el detalle de un servicio o en
su tarjeta de prestador, como **Ser cliente**) o con `POST /api/auth/ser-cliente` y su token. Se añade `cliente` a sus
`roles` sin quitarle el perfil de prestador; la respuesta trae `token` y `usuario` actualizados.
Si la cuenta ya es de cliente responde 409. Con los dos roles, el usuario gestiona sus propias
órdenes como cliente y no puede cotizarse a sí mismo.

## Colecciones

Los campos nuevos son canónicos; los alias anteriores siguen aceptándose en entradas y salidas para
no romper clientes existentes (`activa` ↔ `estado`, `esInusual` ↔ `inusual`, `categoriaId` ↔
`categoria`, `*Id` ↔ `cliente`/`servicio`/`prestador`, `serviciosOfrecidos` ↔ `perfilPrestador.servicios`).

| Colección | Campos |
|---|---|
| `categorias` | `_id`, `nombre` (único), `descripcion`, `estado` (`activo`/`inactivo`). RF-05: no se elimina si hay servicios que la referencian. |
| `servicios` | `_id`, `nombre`, `descripcion`, `categoria` (nombre; en el JSON puede llegar como `{_id, nombre}`), `etiquetas`, `modalidades` (`domicilio`/`remoto`/`local`), `inusual`, `estado` (`activo`/`retirado`), `requisitos` (`certificacionMinima`, `nivelVerificacion`). Búsqueda de texto sobre nombre, descripción, etiquetas y categoría (RF-03/RF-04). |
| `usuarios` | `_id`, `nombre`, `email` (único), `passwordHash`, `roles[]`, `estado` (`activo`/`suspendido`/`bloqueado`), `direcciones[]` (`alias`/`detalle`→`direccion`), `ciudad`, `zona`, `caracterizacion`, `idiomas[]`, `habilidades[]` y `perfilPrestador` opcional. |
| `perfilPrestador` (embebido) | `documento`, `zonasCobertura[]`, `modalidades[]`, `servicios[]` (`_id`, `nombre`, `categoria`, `tarifa`), `certificaciones[]` (`nombre`, `institucion`, `fechaEmision`, `fechaVencimiento`, `vigente` — RF-32), `calificacion` (`promedio`, `total`), `horarioBase`, `verificacion` (`nivel`, `antecedentes`, `fechaVencimiento`) y `estado` (`pendiente`/`verificado`/`suspendido`/`activo`). |
| `disponibilidades` | `_id`, `prestador`, `servicio`, `fecha` (día, a medianoche UTC), `horaInicio`/`horaFin` (`HH:mm`), `modalidad` (`domicilio`/`remoto`/`local`), `zona` (obligatoria salvo en remoto), `estado` (`disponible`/`bloqueada`/`confirmada`/`cancelada`), `bloqueo` (cliente, expiraEn), `orden`, `snapshot` (nombrePrestador, nombreServicio). El JSON agrupa las franjas por día (`franjas[]`); al sembrar se aplana a un documento por franja (se conserva su `_id`). |
| `ordenes` | `_id`, `cliente`, `servicio`, `prestador`, `franja` (opcional), `estado` (incluye `en_camino`), `snapshot`, `descripcionSolicitud`, `fechaSolicitud`, `cotizaciones[]` (`prestador`, `valor`, `mensaje`, `expiraEn`, `estado`), `factura` (`numero`, `valorBase`, `adicionales[]`, `comision`, `valorTotal`, `valorNeto`, `estado`, `pago`, `reembolsos[]`), `reclamos[]`, `verificacion` (`inicioConfirmadoEn`, `finConfirmadoEn`), `moderacion` (`estado`, `motivo`), `adicionales[]`, `cancelacion` (`quien`, `fecha`, `razon`, `penalizacion`), `calificacion` (puntaje, comentario, fecha). |
| `liquidaciones` | `_id`, `prestador`, `nombrePrestador`, `periodo` (`desde`, `hasta`), `lineas[]` (`orden`, `servicio`, `fechaPago`, `valorTotal`, `comision`, `reembolso`, `neto`), `totales` (`ordenes`, `bruto`, `comision`, `reembolsos`, `neto`), `estado` (`pendiente`/`pagada`/`cancelada`), `generadaEn`, `pagadaEn`. |

El flujo completo de la orden (cotizada, asignada/aceptada, agendada, en ejecución, finalizada,
pagada, calificada, cancelada, en reclamo) se conserva; `snapshot` congela los datos de la
contratación y no se reescribe cuando cambia el catálogo.

## Estructura

```
handle-service/
├── docs/
│   └── requests.http        peticiones de prueba de la API (REST Client o Postman)
├── public/                  interfaz web
│   ├── index.html
│   ├── css/styles.css
│   ├── js/app.js
│   ├── img/                 logo y banner
│   └── uploads/             fotos subidas por los usuarios
├── src/                     backend
│   ├── server.js            arranque: conecta a MongoDB y levanta Express
│   ├── app.js               configuracion de Express
│   ├── config/db.js         conexion a MongoDB
│   │   ├── auth.js          firma y verificacion del JWT
│   │   └── redis.js         conexion a Redis (o almacen en memoria con REDIS_URL=memoria)
│   ├── services/bloqueos.js bloqueo temporal de franjas con TTL
│   ├── models/              esquemas de Mongoose (prestadores = vista de usuarios)
│   ├── controllers/         logica de cada endpoint
│   ├── routes/              rutas por recurso; index.js las agrupa bajo /api
│   ├── middlewares/         autenticacion, autorizacion y manejo de errores
│   ├── utils/password.js    hash scrypt y verificacion de contraseñas
│   └── seed/seed.js         datos de ejemplo
├── test/                    pruebas de la API (auth, órdenes, bloqueos, disponibilidad, reportes)
├── .env.example
├── docker-compose.yml
└── package.json
```

## Endpoints

| Recurso | Rutas |
|---|---|
| Autenticación | `POST /api/auth/registro` · `POST /api/auth/login` · `GET /api/auth/yo` · `POST /api/auth/ser-cliente` (prestador que también quiere contratar) |
| Salud | `GET /api/health` |
| Categorias | `GET, POST /api/categorias` · `GET, PUT, DELETE /api/categorias/:id` · filtros `estado`, `activa` |
| Servicios | `GET, POST /api/servicios` · `GET, PUT, DELETE /api/servicios/:id` · filtros `q`, `categoria`, `categoriaId`, `inusual`, `modalidad`, `estado`. No se puede eliminar un servicio con órdenes en curso (409); al eliminarlo, sus horarios libres se cancelan |
| Prestadores (vista) | `GET, POST /api/prestadores` (el `POST` acepta token para aplicar desde la cuenta actual) · `GET, PUT, DELETE /api/prestadores/:id` · `POST /api/prestadores/:id/certificaciones` · filtros `servicio`, `servicioId`, `zona`, `estado` |
| Usuarios | `GET, POST /api/usuarios` · `GET, PUT, DELETE /api/usuarios/:id` · filtros `roles`, `ciudad`, `zona`, `estado`. Requieren sesión: el administrador ve a todos; los demás, solo su propia cuenta |
| Ordenes | `GET, POST /api/ordenes` · `GET /api/ordenes/:id` · `PATCH /api/ordenes/:id/estado` · acepta `cliente`/`servicio`/`prestador` y `snapshot`, `cancelacion`, `calificacion` |
| Disponibilidad | `GET, POST /api/disponibilidad` · `GET /api/disponibilidad/libres` (franjas libres) · `GET, POST, DELETE /api/disponibilidad/:id/bloqueo` (bloqueo de 10 min) · `GET, DELETE /api/disponibilidad/:id` · filtros `prestador`, `servicio`, `fecha`, `desde`, `hasta`, `modalidad`, `zona`, `estado` |
| Imagenes | `POST /api/imagenes` |
| Liquidaciones | `GET, POST /api/liquidaciones` · `GET /api/liquidaciones/:id` · filtros `prestador`, `estado`. El `POST` lo puede usar el propio prestador o un admin |
| Reportes | `GET /api/reportes/ranking-prestadores` · `GET /api/reportes/cobertura` · `GET /api/reportes/ingresos` · `GET /api/reportes/servicios-mas-contratados` · `GET /api/reportes/prestadores-tarifas` · `GET /api/reportes/disponibilidad/:servicioId` · `GET /api/reportes/caracterizacion` (todos solo admin) |

## Reporte RP-02

Ranking de prestadores por `perfilPrestador.calificacion.promedio` y número de órdenes completadas
(`finalizada`, `pagada` y `calificada`). La agregación parte de `usuarios`, filtra los que tienen
`perfilPrestador` y hace `$lookup` a `ordenes` por `prestador`/`prestadorId`. La respuesta mantiene
`calificacionPromedio`, `totalCalificaciones`, `zonas` y `serviciosOfrecidos` como alias.

Filtros disponibles: `?zona=Chapinero&estado=verificado&minCalificacion=4&limite=10`.

## Reportes de negocio

Todos requieren token de **administrador** (`Authorization: Bearer <token>`) y están en
`src/controllers/reportesNegocio.js`:

| Reporte | Ruta | Qué devuelve |
|---|---|---|
| Cobertura | `GET /api/reportes/cobertura?dias=7` | Prestadores activos/verificados con cupos libres por servicio y zona, más la demanda (`solicitada`) sin cupos. `dias` va de 1 a 90. |
| Ingresos y comisiones | `GET /api/reportes/ingresos` | Facturación, comisión, reembolsos, neto y ticket promedio por mes, categoría, modalidad y zona. Filtros: `categoria`, `modalidad`, `zona`, `desde`, `hasta` (fecha de pago). |
| Servicios más contratados | `GET /api/reportes/servicios-mas-contratados?desde=2026-12-01&hasta=2026-12-31` | Órdenes e ingresos por servicio, contando las que tienen el evento `finalizada` en el rango. `desde` y `hasta` son obligatorios. |
| Prestadores y tarifas | `GET /api/reportes/prestadores-tarifas` | Prestadores con sus servicios, tarifas, unidad, calificación y zonas. Filtros opcionales: `estado`, `zona`. |
| Disponibilidad por zona | `GET /api/reportes/disponibilidad/:servicioId` | Franjas libres futuras del servicio agrupadas por zona; las remotas quedan en la clave `remoto`. |
| Caracterización | `GET /api/reportes/caracterizacion` | Usuarios filtrados por `idioma`, `habilidad` y `ciudad`, con los servicios del catálogo que coinciden con sus habilidades (etiquetas). |

Notas de cálculo:

- Los ingresos usan `factura.valorTotal` y `factura.comision.valor`; el **neto resta los
  reembolsos parciales** de `factura.reembolsos[].monto` al `factura.valorNeto` (si no existe,
  se calcula `valorTotal - comisión`). Así el reporte coincide con la liquidación del seed:
  `5400 - 1000 = 4400`.
- La fecha de pago se toma de `factura.pago.fecha`; si falta, del evento `pagada` del historial
  y, en último caso, de `factura.fechaEmision`.
- Los reportes que agrupan por `snapshot.*` usan los datos congelados de la orden, no el
  catálogo actual.
- Las fechas de consulta se interpretan como días calendario de Bogotá (`America/Bogota`,
  UTC-5).

En la interfaz web, el administrador los encuentra en **Gestión → Reportes**: seis pestañas con
sus filtros, tablas y totales. Los reportes se cargan bajo demanda y se guardan en caché mientras
no cambien los filtros.

## Disponibilidad del prestador

Un prestador (o un administrador) registra franjas horarias por **fecha, servicio, modalidad y zona**
con `POST /api/disponibilidad`. Se pueden enviar varias franjas del mismo día en una sola petición:

```json
{
  "servicio": "<id del servicio>",
  "fecha": "2026-12-10",
  "modalidad": "domicilio",
  "zona": "Chapinero",
  "franjas": [{ "horaInicio": "08:00", "horaFin": "12:00" }, { "horaInicio": "14:00", "horaFin": "17:30" }]
}
```

Reglas: el prestador debe ofrecer el servicio en su perfil; la modalidad debe estar entre las del
servicio (y las del prestador, si las tiene); en modalidades presenciales la zona es obligatoria y
debe estar en `zonasCobertura`; no se aceptan fechas pasadas ni franjas que se crucen con otras
activas del mismo prestador ese día (de cualquier servicio). `DELETE` marca la franja como
`cancelada` y libera el horario. En la interfaz: **Prestadores → + Disponibilidad**.

### Consultar franjas libres

`GET /api/disponibilidad/libres?servicio=<id>&zona=Chapinero&desde=2026-12-10&hasta=2026-12-16`
(público). `servicio`, `desde` y `hasta` son obligatorios (rango máximo de 90 días); `zona` y
`modalidad` son opcionales. Una franja se considera libre cuando:

- está en estado `disponible` y no ha terminado (no se devuelven días ni horas ya pasados);
- su prestador no está suspendido;
- el prestador no tiene una orden `asignada`, `aceptada`, `agendada` o `en_ejecucion` con
  `fechaProgramada` dentro de la franja.

Las franjas remotas se incluyen al buscar por zona, porque no dependen de ella (para excluirlas, filtra
con `modalidad=domicilio` o `modalidad=local`). Cada resultado trae `dia`, el prestador (`nombre`,
`calificacion`), el servicio y la `tarifa`/`unidad` de su oferta, ordenados por fecha y hora.
En la interfaz: abre un servicio → **Ver horarios libres**; **Solicitar** crea la orden con la
fecha, modalidad y zona de la franja ya llenas.

### Bloqueo temporal mientras el cliente confirma (Redis con TTL)

Cuando un cliente elige una franja libre, se aparta para él durante **10 minutos** con una clave en
Redis: `SET bloqueo:franja:<idFranja> <idCliente> NX EX 600`. `NX` garantiza que solo un cliente la
obtiene; el `EX` hace que Redis la borre sola si el cliente no confirma.

| Ruta | Quién | Qué hace |
|---|---|---|
| `POST /api/disponibilidad/:id/bloqueo` | cliente o admin | Bloquea la franja (201). Si ya es suya devuelve el tiempo restante sin extenderlo (200). Si la tiene otro cliente: 409. |
| `GET /api/disponibilidad/:id/bloqueo` | público | `{ bloqueada, segundosRestantes, expiraEn, propia }`; el id del cliente solo se muestra a él o a un admin. |
| `DELETE /api/disponibilidad/:id/bloqueo` | dueño del bloqueo | Lo suelta antes de tiempo (borrado atómico con un script Lua que compara el dueño). |
| `POST /api/ordenes` con `franja` | cliente | **Confirma y agenda**: exige un bloqueo vigente del mismo cliente; la orden nace `agendada` con el prestador, fecha/hora, modalidad, zona y tarifa de la franja (sin cotización), la franja pasa a `confirmada` y se libera la clave de Redis. |

- Mientras está bloqueada, la franja no aparece en `/libres` para otros (el dueño la ve con
  `bloqueadaPorMi: true`) y el prestador no puede quitarla.
- Cancelar una orden con franja la devuelve a `disponible`. Las órdenes sin franja siguen el flujo
  de siempre (nacen `solicitada` y pasan por cotización).
- Si Redis no responde, bloquear y confirmar responden 503; la consulta de franjas libres sigue
  funcionando sin ocultar bloqueos.
- En la interfaz: **Ver horarios libres → Solicitar** bloquea la franja y muestra una cuenta regresiva;
  al cerrar el formulario sin confirmar se libera el bloqueo.

### Ciclo de vida de la franja

```
disponible --bloquear (10 min)--> bloqueada --confirmar: orden agendada--> confirmada
     ^                                |                                          |
     +---- expira o el cliente lo suelta                cancelar la orden -------+
```

El estado vive en MongoDB y el bloqueo en Redis, que decide cuándo vence. Si el cliente no confirma
en 10 minutos, la franja vuelve sola a `disponible`:

1. **Aviso de Redis**: el servidor se suscribe al evento `expired` (keyspace notifications) y, cuando
   vence `bloqueo:franja:<id>`, libera la franja. Al arrancar activa `notify-keyspace-events Ex` si
   hace falta; `docker-compose.yml` ya arranca Redis con esa opción.
2. **Barrido de respaldo** cada minuto (`BARRIDO_BLOQUEOS_MS`): libera las franjas `bloqueadas` que
   ya no tienen clave en Redis, por si algún aviso se perdió (por ejemplo, con el servidor apagado).
3. **Al consultar**: `/libres`, bloquear y confirmar también revisan la clave, así que un bloqueo
   vencido nunca impide tomar la franja aunque el barrido aún no haya pasado.

La liberación solo ocurre si el bloqueo sigue siendo el mismo que venció (mismo cliente y
vencimiento), para no pisar un bloqueo nuevo de otro cliente.
