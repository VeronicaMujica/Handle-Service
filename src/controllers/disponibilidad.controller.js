const mongoose = require('mongoose');
const Disponibilidad = require('../models/Disponibilidad');
const Usuario = require('../models/Usuario');
const Servicio = require('../models/Servicio');
const Orden = require('../models/Orden');
const { ErrorHttp } = require('../middlewares/errores');
const { esPropioOAdmin, tieneRol } = require('../middlewares/autenticacion');
const bloqueos = require('../services/bloqueos');
const ciclo = require('../services/franjas');

const { aMinutos, HORA } = Disponibilidad;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

const igual = (a, b) =>
  String(a || '').trim().localeCompare(String(b || '').trim(), 'es', { sensitivity: 'base' }) === 0;

// "2026-12-10" -> Date a medianoche UTC. Rechaza fechas imposibles (2026-02-30).
function leerFecha(valor) {
  const texto = String(valor || '').slice(0, 10);
  if (!FECHA.test(texto)) throw new ErrorHttp(400, 'La fecha debe tener formato AAAA-MM-DD');
  const fecha = new Date(`${texto}T00:00:00.000Z`);
  if (Number.isNaN(fecha.getTime()) || fecha.toISOString().slice(0, 10) !== texto) {
    throw new ErrorHttp(400, `La fecha ${texto} no es valida`);
  }
  return fecha;
}

function hoyUTC() {
  const ahora = new Date();
  return new Date(Date.UTC(ahora.getFullYear(), ahora.getMonth(), ahora.getDate()));
}

const seCruzan = (a, b) =>
  aMinutos(a.horaInicio) < aMinutos(b.horaFin) && aMinutos(b.horaInicio) < aMinutos(a.horaFin);

// Acepta { franjas: [{ horaInicio, horaFin }] } o una sola franja en el cuerpo.
function leerFranjas(body) {
  const franjas = Array.isArray(body.franjas)
    ? body.franjas
    : [{ horaInicio: body.horaInicio, horaFin: body.horaFin }];
  if (franjas.length === 0) throw new ErrorHttp(400, 'Indica al menos una franja horaria');

  const limpias = franjas.map((f, i) => {
    const horaInicio = String(f?.horaInicio || '').trim();
    const horaFin = String(f?.horaFin || '').trim();
    const etiqueta = franjas.length > 1 ? ` (franja ${i + 1})` : '';
    if (!HORA.test(horaInicio) || !HORA.test(horaFin)) {
      throw new ErrorHttp(400, `Las horas deben tener formato HH:mm${etiqueta}`);
    }
    if (aMinutos(horaFin) <= aMinutos(horaInicio)) {
      throw new ErrorHttp(400, `La hora de fin debe ser posterior a la de inicio${etiqueta}`);
    }
    return { horaInicio, horaFin };
  });

  for (let i = 0; i < limpias.length; i++) {
    for (let j = i + 1; j < limpias.length; j++) {
      if (seCruzan(limpias[i], limpias[j])) {
        throw new ErrorHttp(400, `Las franjas ${i + 1} y ${j + 1} se cruzan entre si`);
      }
    }
  }
  return limpias;
}

async function registrar(req, res) {
  const prestadorId = req.body.prestador || req.body.prestadorId || req.auth.id;
  if (!mongoose.isValidObjectId(prestadorId)) throw new ErrorHttp(400, 'Prestador no valido');
  if (!esPropioOAdmin(req, prestadorId)) {
    throw new ErrorHttp(403, 'Solo puedes registrar disponibilidad en tu propio perfil');
  }

  const prestador = await Usuario.findById(prestadorId);
  const perfil = prestador?.perfilPrestador;
  if (!perfil) throw new ErrorHttp(404, 'Prestador no encontrado');
  if (perfil.estado === 'suspendido') {
    throw new ErrorHttp(403, 'Un prestador suspendido no puede registrar disponibilidad');
  }

  const servicioId = req.body.servicio || req.body.servicioId;
  if (!mongoose.isValidObjectId(servicioId)) throw new ErrorHttp(400, 'Indica un servicio valido');
  const servicio = await Servicio.findById(servicioId);
  if (!servicio || servicio.estado === 'retirado') {
    throw new ErrorHttp(404, 'El servicio no existe o fue retirado');
  }
  if (!(perfil.servicios || []).some((s) => String(s._id) === String(servicio._id))) {
    throw new ErrorHttp(400, 'El prestador no ofrece este servicio; agrégalo primero a su perfil');
  }

  const modalidad = String(req.body.modalidad || '').trim();
  if (!['domicilio', 'remoto', 'local'].includes(modalidad)) {
    throw new ErrorHttp(400, 'La modalidad debe ser domicilio, remoto o local');
  }
  if (!(servicio.modalidades || []).includes(modalidad)) {
    throw new ErrorHttp(400, `El servicio no se presta en modalidad "${modalidad}"`);
  }
  if (perfil.modalidades?.length && !perfil.modalidades.includes(modalidad)) {
    throw new ErrorHttp(400, `El prestador no atiende en modalidad "${modalidad}"`);
  }

  let zona = String(req.body.zona || '').trim();
  if (modalidad !== 'remoto') {
    if (!zona) throw new ErrorHttp(400, 'La zona es obligatoria para modalidades presenciales');
    const cobertura = perfil.zonasCobertura || [];
    const coincide = cobertura.find((z) => igual(z, zona));
    if (cobertura.length && !coincide) {
      throw new ErrorHttp(400, `La zona "${zona}" no está en las zonas de cobertura del prestador`);
    }
    if (coincide) zona = coincide;
  }

  const fecha = leerFecha(req.body.fecha);
  if (fecha < hoyUTC()) throw new ErrorHttp(400, 'No se puede registrar disponibilidad en fechas pasadas');

  const franjas = leerFranjas(req.body);

  // Un prestador no puede estar en dos lugares a la vez: se compara contra todas
  // sus franjas activas del mismo día, sin importar el servicio.
  const existentes = await Disponibilidad.find({
    prestador: prestador._id,
    fecha,
    estado: { $ne: 'cancelada' },
  });
  for (const nueva of franjas) {
    const choque = existentes.find((e) => seCruzan(nueva, e));
    if (choque) {
      throw new ErrorHttp(
        409,
        `La franja ${nueva.horaInicio}-${nueva.horaFin} se cruza con una ya registrada (${choque.horaInicio}-${choque.horaFin})`
      );
    }
  }

  const creadas = await Disponibilidad.create(
    franjas.map((f) => ({
      ...f,
      prestador: prestador._id,
      servicio: servicio._id,
      fecha,
      modalidad,
      zona: zona || undefined,
      snapshot: { nombrePrestador: prestador.nombre, nombreServicio: servicio.nombre },
    }))
  );
  res.status(201).json(creadas);
}

async function listar(req, res) {
  const { prestador, prestadorId, servicio, servicioId, fecha, desde, hasta, modalidad, zona, estado } =
    req.query;
  const filtro = {};
  if (prestador || prestadorId) filtro.prestador = prestador || prestadorId;
  if (servicio || servicioId) filtro.servicio = servicio || servicioId;
  if (modalidad) filtro.modalidad = modalidad;
  if (zona) filtro.zona = zona;
  filtro.estado = estado || { $ne: 'cancelada' };

  if (fecha) filtro.fecha = leerFecha(fecha);
  else if (desde || hasta) {
    filtro.fecha = {};
    if (desde) filtro.fecha.$gte = leerFecha(desde);
    if (hasta) filtro.fecha.$lte = leerFecha(hasta);
  }

  const franjas = await Disponibilidad.find(filtro)
    .collation({ locale: 'es', strength: 1 })
    .sort({ fecha: 1, horaInicio: 1 });
  res.json(franjas.map((f) => vistaFranja(f, req)));
}

// Órdenes que ya comprometen el tiempo del prestador en la hora programada.
const ESTADOS_OCUPAN = ['asignada', 'aceptada', 'agendada', 'en_ejecucion'];
const MAX_DIAS_RANGO = 90;

// La hora de una orden se lee en la hora local del servidor, igual que se recibe
// desde el formulario (datetime-local sin zona horaria).
function claveLocal(fecha) {
  const d = new Date(fecha);
  const dia = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { dia, minutos: d.getHours() * 60 + d.getMinutes() };
}

// Franjas libres: disponibles, aún no vencidas, de prestadores no suspendidos y sin
// una orden activa programada dentro de la franja.
async function libres(req, res) {
  const { modalidad } = req.query;
  const servicioId = req.query.servicio || req.query.servicioId;
  const zona = String(req.query.zona || '').trim();

  if (!mongoose.isValidObjectId(servicioId)) throw new ErrorHttp(400, 'Indica un servicio valido');
  if (!req.query.desde || !req.query.hasta) {
    throw new ErrorHttp(400, 'Indica el rango de fechas con "desde" y "hasta" (AAAA-MM-DD)');
  }
  const desde = leerFecha(req.query.desde);
  const hasta = leerFecha(req.query.hasta);
  if (hasta < desde) throw new ErrorHttp(400, 'La fecha "hasta" debe ser igual o posterior a "desde"');
  if ((hasta - desde) / 86400000 + 1 > MAX_DIAS_RANGO) {
    throw new ErrorHttp(400, `El rango de fechas no puede superar ${MAX_DIAS_RANGO} días`);
  }
  if (modalidad && !['domicilio', 'remoto', 'local'].includes(modalidad)) {
    throw new ErrorHttp(400, 'La modalidad debe ser domicilio, remoto o local');
  }

  const servicio = await Servicio.findById(servicioId);
  if (!servicio || servicio.estado === 'retirado') {
    throw new ErrorHttp(404, 'El servicio no existe o fue retirado');
  }

  const ahora = new Date();
  const hoy = claveLocal(ahora);
  const inicio = new Date(Math.max(desde.getTime(), hoyUTC().getTime()));

  const filtro = {
    servicio: servicio._id,
    // Las "bloqueadas" se revisan abajo: pueden tener el bloqueo vencido o ser del propio cliente.
    estado: { $in: ['disponible', 'bloqueada'] },
    fecha: { $gte: inicio, $lte: hasta },
  };
  if (modalidad) filtro.modalidad = modalidad;
  // Las franjas remotas no dependen de la zona, así que también sirven a quien busca por zona.
  if (zona) {
    filtro.$or = modalidad === 'remoto' ? [{ modalidad: 'remoto' }] : [{ zona }, { modalidad: 'remoto' }];
  }

  const franjas = await Disponibilidad.find(filtro)
    .collation({ locale: 'es', strength: 1 })
    .sort({ fecha: 1, horaInicio: 1 })
    .lean();
  if (franjas.length === 0) return res.json([]);

  const idsPrestadores = [...new Set(franjas.map((f) => String(f.prestador)))];
  const [prestadores, ordenes] = await Promise.all([
    Usuario.find({ _id: { $in: idsPrestadores }, perfilPrestador: { $exists: true } }).lean(),
    Orden.find({
      $or: [{ prestador: { $in: idsPrestadores } }, { prestadorId: { $in: idsPrestadores } }],
      estado: { $in: ESTADOS_OCUPAN },
      fechaProgramada: {
        $gte: new Date(inicio.getTime() - 86400000),
        $lt: new Date(hasta.getTime() + 2 * 86400000),
      },
    }).lean(),
  ]);

  const porPrestador = new Map(prestadores.map((p) => [String(p._id), p]));
  const ocupado = new Map(); // "prestador|AAAA-MM-DD" -> [minutos]
  for (const orden of ordenes) {
    const { dia, minutos } = claveLocal(orden.fechaProgramada);
    const clave = `${orden.prestador || orden.prestadorId}|${dia}`;
    ocupado.set(clave, [...(ocupado.get(clave) || []), minutos]);
  }

  const resultado = [];
  for (const franja of franjas) {
    const prestador = porPrestador.get(String(franja.prestador));
    const perfil = prestador?.perfilPrestador;
    if (!perfil || perfil.estado === 'suspendido' || ['suspendido', 'bloqueado'].includes(prestador.estado)) continue;

    const dia = franja.fecha.toISOString().slice(0, 10);
    const inicioMin = aMinutos(franja.horaInicio);
    const finMin = aMinutos(franja.horaFin);
    if (dia === hoy.dia && finMin <= hoy.minutos) continue; // ya pasó

    const tomadas = ocupado.get(`${franja.prestador}|${dia}`) || [];
    if (tomadas.some((m) => m >= inicioMin && m < finMin)) continue;

    const oferta = (perfil.servicios || []).find((s) => String(s._id) === String(servicio._id));
    resultado.push({
      ...franja,
      dia,
      prestador: {
        _id: prestador._id,
        nombre: prestador.nombre,
        estado: perfil.estado,
        calificacion: perfil.calificacion || { promedio: 0, total: 0 },
      },
      servicio: { _id: servicio._id, nombre: servicio.nombre },
      tarifa: oferta?.tarifa ?? oferta?.tarifaBase ?? null,
      unidad: oferta?.unidad,
    });
  }

  // Se ocultan las franjas que otro cliente tiene bloqueadas mientras confirma; las que tienen
  // el bloqueo vencido se liberan aquí mismo. Si Redis no responde, se decide por la fecha de
  // vencimiento guardada en MongoDB (la confirmación vuelve a validar el bloqueo en Redis).
  const yo = req.auth?.id;
  let duenos = null;
  try {
    const liberadas = await ciclo.liberarVencidas(resultado);
    for (const f of resultado) {
      if (liberadas.has(String(f._id))) {
        f.estado = 'disponible';
        delete f.bloqueo;
      }
    }
    duenos = await bloqueos.bloqueadas(resultado.map((f) => f._id));
  } catch (error) {
    console.warn('[Disponibilidad] no se pudieron revisar los bloqueos:', error.message);
  }
  const duenoDe = (f) => {
    if (duenos) return duenos.get(String(f._id));
    const vigente = f.estado === 'bloqueada' && new Date(f.bloqueo?.expiraEn) > ahora;
    return vigente ? String(f.bloqueo.cliente) : undefined;
  };

  const visibles = [];
  for (const { bloqueo, ...f } of resultado) {
    const dueno = duenoDe({ ...f, bloqueo });
    if (dueno && dueno !== yo) continue;
    visibles.push({ ...f, bloqueadaPorMi: Boolean(yo) && dueno === yo });
  }
  res.json(visibles);
}

// Quién bloqueó la franja solo lo ven ese cliente, el prestador dueño o un admin.
function vistaFranja(franja, req) {
  const datos = typeof franja.toJSON === 'function' ? franja.toJSON() : { ...franja };
  if (datos.bloqueo) {
    const id = req.auth?.id;
    const puedeVer = id && (id === String(datos.bloqueo.cliente) || id === String(datos.prestador) || tieneRol(req, 'admin'));
    datos.bloqueo = puedeVer ? datos.bloqueo : { expiraEn: datos.bloqueo.expiraEn };
  }
  return datos;
}

// ---------- Bloqueo temporal (Redis con TTL) ----------
const finDeFranja = (franja) => {
  const [h, m] = franja.horaFin.split(':').map(Number);
  const dia = franja.fecha.toISOString().slice(0, 10);
  const [a, mes, d] = dia.split('-').map(Number);
  return new Date(a, mes - 1, d, h, m); // hora local, como las órdenes
};

async function bloquear(req, res) {
  const franja = await Disponibilidad.findById(req.params.id);
  if (!franja) throw new ErrorHttp(404, 'Franja no encontrada');
  if (!['disponible', 'bloqueada'].includes(franja.estado)) {
    throw new ErrorHttp(409, `La franja no está disponible (estado: ${franja.estado})`);
  }
  if (finDeFranja(franja) <= new Date()) throw new ErrorHttp(409, 'La franja ya pasó');
  if (String(franja.prestador) === req.auth.id) {
    throw new ErrorHttp(400, 'No puedes bloquear una franja propia');
  }

  // 1) Redis decide quién se queda con la franja (SET NX EX 600).
  const bloqueo = await bloqueos.bloquear(franja._id, req.auth.id);
  const { nuevo, ...datos } = bloqueo;

  // 2) MongoDB refleja el bloqueo. Si la franja cambió mientras tanto, se suelta la clave.
  if (nuevo && !(await ciclo.marcarBloqueada(franja._id, req.auth.id, datos.expiraEn))) {
    await bloqueos.liberar(franja._id, req.auth.id).catch(() => {});
    throw new ErrorHttp(409, 'La franja ya no está disponible');
  }
  res.status(nuevo ? 201 : 200).json(datos);
}

async function consultarBloqueo(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ErrorHttp(400, 'Franja no valida');
  const bloqueo = await bloqueos.consultar(req.params.id);
  if (!bloqueo) return res.json({ franja: req.params.id, bloqueada: false });
  const visible = req.auth && (req.auth.id === bloqueo.cliente || tieneRol(req, 'admin'));
  res.json({
    franja: bloqueo.franja,
    bloqueada: true,
    propia: Boolean(req.auth) && req.auth.id === bloqueo.cliente,
    segundosRestantes: bloqueo.segundosRestantes,
    expiraEn: bloqueo.expiraEn,
    ...(visible ? { cliente: bloqueo.cliente } : {}),
  });
}

async function liberarBloqueo(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ErrorHttp(400, 'Franja no valida');
  const liberado = await bloqueos.liberar(req.params.id, req.auth.id);
  if (!liberado) {
    await ciclo.alExpirar(req.params.id); // por si el bloqueo ya había vencido
    throw new ErrorHttp(404, 'No tienes un bloqueo vigente sobre esta franja');
  }
  await ciclo.soltar(req.params.id, req.auth.id);
  res.status(204).end();
}

async function obtener(req, res) {
  const franja = await Disponibilidad.findById(req.params.id);
  if (!franja) throw new ErrorHttp(404, 'Franja no encontrada');
  res.json(vistaFranja(franja, req));
}

// Se marca como cancelada en lugar de borrarse, para conservar el historial.
async function cancelar(req, res) {
  const franja = await Disponibilidad.findById(req.params.id);
  if (!franja) throw new ErrorHttp(404, 'Franja no encontrada');
  if (!esPropioOAdmin(req, franja.prestador)) {
    throw new ErrorHttp(403, 'Solo puedes cancelar tus propias franjas');
  }
  if (franja.estado === 'confirmada') {
    throw new ErrorHttp(409, 'La franja ya está confirmada en una orden agendada; cancela primero la orden');
  }
  // Sin Redis nadie puede confirmar (confirmar exige el bloqueo), así que cancelar es seguro.
  const bloqueo = await bloqueos.consultar(franja._id).catch(() => null);
  if (bloqueo) {
    throw new ErrorHttp(409, 'Un cliente está confirmando esta franja; intenta cuando termine el bloqueo');
  }
  const cancelada = await Disponibilidad.findOneAndUpdate(
    { _id: franja._id, estado: { $in: ['disponible', 'bloqueada'] } },
    { $set: { estado: 'cancelada' }, $unset: { bloqueo: '' } },
    { returnDocument: 'after' }
  );
  if (!cancelada) throw new ErrorHttp(409, 'La franja cambió de estado; vuelve a intentarlo');
  res.json(vistaFranja(cancelada, req));
}

module.exports = { registrar, listar, libres, obtener, cancelar, bloquear, consultarBloqueo, liberarBloqueo, finDeFranja };
