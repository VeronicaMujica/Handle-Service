const mongoose = require('mongoose');
const Disponibilidad = require('../models/Disponibilidad');
const Usuario = require('../models/Usuario');
const Servicio = require('../models/Servicio');
const { ErrorHttp } = require('../middlewares/errores');
const { esPropioOAdmin } = require('../middlewares/autenticacion');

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
  res.json(franjas);
}

async function obtener(req, res) {
  const franja = await Disponibilidad.findById(req.params.id);
  if (!franja) throw new ErrorHttp(404, 'Franja no encontrada');
  res.json(franja);
}

// Se marca como cancelada en lugar de borrarse, para conservar el historial.
async function cancelar(req, res) {
  const franja = await Disponibilidad.findById(req.params.id);
  if (!franja) throw new ErrorHttp(404, 'Franja no encontrada');
  if (!esPropioOAdmin(req, franja.prestador)) {
    throw new ErrorHttp(403, 'Solo puedes cancelar tus propias franjas');
  }
  if (franja.estado === 'reservada') {
    throw new ErrorHttp(409, 'La franja ya está reservada; cancela primero la orden');
  }
  franja.estado = 'cancelada';
  await franja.save();
  res.json(franja);
}

module.exports = { registrar, listar, obtener, cancelar };
