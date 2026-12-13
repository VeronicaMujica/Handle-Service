const Orden = require('../models/Orden');
const Usuario = require('../models/Usuario');
const Servicio = require('../models/Servicio');
const Disponibilidad = require('../models/Disponibilidad');
const bloqueos = require('../services/bloqueos');
const ciclo = require('../services/franjas');
const { ErrorHttp } = require('../middlewares/errores');
const { tieneRol } = require('../middlewares/autenticacion');

const { TRANSICIONES, ESTADOS_ASIGNACION } = Orden;

const idDe = (valor) => String(valor?._id || valor || '');

function esAdmin(req) {
  return tieneRol(req, 'admin');
}

function puedeCrearOrden(req) {
  return esAdmin(req) || tieneRol(req, 'cliente');
}

// Una misma persona puede ser cliente y prestador: los permisos de ambos roles se suman.
function esClienteDe(req, orden) {
  return tieneRol(req, 'cliente') && idDe(orden.cliente || orden.clienteId) === req.auth.id;
}

async function esVisible(req, orden) {
  if (esAdmin(req)) return true;
  if (esClienteDe(req, orden)) return true;
  if (!tieneRol(req, 'prestador')) return false;
  if (orden.estado === 'solicitada') return true;
  const cotizo = orden.historialEstados.some(
    (h) => h.actor?.tipo === 'prestador' && idDe(h.actor.id) === req.auth.id
  );
  return idDe(orden.prestador || orden.prestadorId) === req.auth.id || cotizo;
}

function puedeCambiar(req, orden, estado) {
  if (esAdmin(req)) return true;
  const actual = orden.estado;
  // Como prestador (nunca sobre una orden propia como cliente: no puede cotizarse a sí mismo).
  if (tieneRol(req, 'prestador') && !esClienteDe(req, orden)) {
    if (actual === 'solicitada' && estado === 'cotizada') return true;
    if (
      idDe(orden.prestador || orden.prestadorId) === req.auth.id &&
      ['agendada', 'en_camino', 'en_ejecucion', 'finalizada'].includes(estado)
    ) {
      return true;
    }
  }
  if (esClienteDe(req, orden)) {
    return [
      'agendada',
      'asignada',
      'aceptada',
      'pagada',
      'calificada',
      'cancelada',
      'en_reclamo',
    ].includes(estado);
  }
  return false;
}

function calcularPenalizacion(orden) {
  const tarifa = orden.snapshot?.tarifa ?? orden.precioAcordado ?? 0;
  if (!orden.fechaProgramada || !tarifa) return 0;
  const horas = (new Date(orden.fechaProgramada).getTime() - Date.now()) / 3600000;
  if (horas >= 24) return 0;
  if (horas >= 2) return Math.round(tarifa * 0.2);
  return Math.round(tarifa * 0.5);
}

async function crear(req, res) {
  const {
    cliente,
    clienteId,
    servicio,
    servicioId,
    descripcion,
    descripcionSolicitud,
    modalidad,
    zona,
    direccion,
    fechaProgramada,
    franja: idFranja,
  } = req.body;

  let idCliente;
  if (esAdmin(req)) idCliente = cliente || clienteId;
  else if (puedeCrearOrden(req)) idCliente = req.auth.id;
  else throw new ErrorHttp(403, 'Los prestadores no pueden crear ordenes');

  const idServicio = servicio || servicioId;
  if (!idCliente) throw new ErrorHttp(400, 'Debe indicar el cliente de la orden');
  if (!idServicio) throw new ErrorHttp(400, 'Debe indicar el servicio de la orden');
  if (!(await Usuario.exists({ _id: idCliente }))) {
    throw new ErrorHttp(400, 'El cliente indicado no existe');
  }
  if (!(await Servicio.exists({ _id: idServicio }))) {
    throw new ErrorHttp(400, 'El servicio indicado no existe');
  }

  // Con franja: el cliente confirma un horario concreto, así que la orden nace "agendada"
  // con el prestador, la fecha y la tarifa de esa franja (no hay cotización).
  const { franja, dueno } = idFranja
    ? await confirmarFranja(req, idFranja, idCliente, idServicio)
    : { franja: null, dueno: null };

  let orden;
  try {
    const datos = franja ? await datosDeFranja(franja, idServicio) : { modalidad, zona, fechaProgramada };
    const actor = { tipo: 'cliente', id: idCliente };
    orden = await Orden.create({
      cliente: idCliente,
      clienteId: idCliente,
      servicio: idServicio,
      servicioId: idServicio,
      descripcion: descripcion || descripcionSolicitud,
      direccion,
      ...datos,
      franja: franja?._id || null,
      estado: franja ? 'agendada' : 'solicitada',
      snapshot: {
        descripcionSolicitud: descripcion || descripcionSolicitud,
        modalidad: datos.modalidad,
        zona: datos.zona,
        ...(franja ? { nombrePrestador: franja.snapshot?.nombrePrestador, tarifa: datos.precioAcordado } : {}),
      },
      historialEstados: franja
        ? [
            { estado: 'solicitada', actor, nota: 'Orden creada desde una franja de disponibilidad' },
            { estado: 'agendada', actor, nota: `Franja ${franja.horaInicio}-${franja.horaFin} confirmada` },
          ]
        : [{ estado: 'solicitada', actor, nota: 'Orden creada' }],
    });
  } catch (error) {
    // Si la orden no se pudo crear, la franja vuelve a quedar disponible.
    if (franja) await ciclo.devolver(franja._id);
    throw error;
  }

  if (franja) {
    await Disponibilidad.updateOne({ _id: franja._id }, { orden: orden._id });
    // El bloqueo ya cumplió su función: la franja quedó confirmada en MongoDB.
    await bloqueos.liberar(franja._id, dueno).catch(() => {});
  }
  res.status(201).json(orden);
}

function inicioDeFranja(franja) {
  const [a, m, d] = franja.fecha.toISOString().slice(0, 10).split('-').map(Number);
  const [h, min] = franja.horaInicio.split(':').map(Number);
  return new Date(a, m - 1, d, h, min); // hora local, como el formulario de la orden
}

async function datosDeFranja(franja, idServicio) {
  const prestador = await Usuario.findById(franja.prestador).select('perfilPrestador').lean();
  const oferta = prestador?.perfilPrestador?.servicios?.find((s) => String(s._id) === String(idServicio));
  return {
    prestador: franja.prestador,
    prestadorId: franja.prestador,
    modalidad: franja.modalidad,
    zona: franja.zona,
    fechaProgramada: inicioDeFranja(franja),
    precioAcordado: oferta?.tarifa ?? oferta?.tarifaBase,
  };
}

// Confirmar al agendar: el cliente debe tener el bloqueo vigente en Redis y la franja
// debe seguir "bloqueada" por él en MongoDB; pasa a "confirmada" de forma atómica.
async function confirmarFranja(req, idFranja, idCliente, idServicio) {
  const franja = await Disponibilidad.findById(idFranja);
  if (!franja) throw new ErrorHttp(404, 'La franja indicada no existe');
  if (String(franja.servicio) !== String(idServicio)) {
    throw new ErrorHttp(400, 'La franja no corresponde al servicio de la orden');
  }

  const bloqueo = await bloqueos.consultar(franja._id);
  const dueno = bloqueo?.cliente;
  const permitido = dueno === String(idCliente) || (esAdmin(req) && dueno === req.auth.id);
  if (!permitido) {
    if (!bloqueo) await ciclo.alExpirar(franja._id); // deja la franja libre si quedó bloqueada
    throw new ErrorHttp(
      409,
      bloqueo
        ? 'Otro cliente está confirmando esta franja'
        : 'El bloqueo de la franja no existe o expiró (10 minutos); vuelve a seleccionarla'
    );
  }

  const confirmada = await ciclo.confirmar(franja._id, dueno);
  if (!confirmada) throw new ErrorHttp(409, 'La franja ya no está disponible');
  return { franja: confirmada, dueno };
}

async function listar(req, res) {
  const filtro = {};
  if (esAdmin(req)) {
    const { cliente, clienteId, prestador, prestadorId, estado } = req.query;
    if (cliente || clienteId) filtro.cliente = cliente || clienteId;
    if (prestador || prestadorId) filtro.prestador = prestador || prestadorId;
    if (estado) filtro.estado = estado;
  } else {
    const condiciones = [];
    if (tieneRol(req, 'cliente')) condiciones.push({ cliente: req.auth.id });
    if (tieneRol(req, 'prestador')) {
      condiciones.push(
        { prestador: req.auth.id },
        { prestadorId: req.auth.id },
        { estado: 'solicitada' },
        {
          'historialEstados.actor.tipo': 'prestador',
          'historialEstados.actor.id': req.auth.id,
        }
      );
    }
    if (condiciones.length === 0) return res.json([]);
    filtro.$or = condiciones;
    if (req.query.estado) filtro.estado = req.query.estado;
  }

  const ordenes = await Orden.find(filtro).sort({ createdAt: -1 });
  res.json(ordenes);
}

async function obtener(req, res) {
  const orden = await Orden.findById(req.params.id)
    .populate('cliente', 'nombre email')
    .populate('clienteId', 'nombre email')
    .populate('prestador', 'nombre')
    .populate('prestadorId', 'nombre')
    .populate('servicio', 'nombre')
    .populate('servicioId', 'nombre');
  if (!orden) throw new ErrorHttp(404, 'Orden no encontrada');
  if (!(await esVisible(req, orden))) {
    throw new ErrorHttp(403, 'No tiene permisos para ver esta orden');
  }
  res.json(orden);
}

async function registrarCalificacion(orden, puntaje, comentario) {
  if (puntaje === undefined) return;
  orden.calificacion = { puntaje, comentario, fecha: new Date() };

  const idPrestador = idDe(orden.prestador || orden.prestadorId);
  if (!idPrestador) return;
  const prestador = await Usuario.findById(idPrestador);
  if (!prestador?.perfilPrestador) return;

  const calificacion = prestador.perfilPrestador.calificacion || { promedio: 0, total: 0 };
  const total = (calificacion.total || 0) + 1;
  const promedio = ((calificacion.promedio || 0) * (total - 1) + Number(puntaje)) / total;
  prestador.perfilPrestador.calificacion = { promedio, total };
  await prestador.save();
}

async function cambiarEstado(req, res) {
  const {
    estado,
    nota,
    prestador,
    prestadorId,
    precioAcordado,
    fechaProgramada,
    razon,
    penalizacion,
    puntaje,
    comentario,
  } = req.body;
  if (!estado) throw new ErrorHttp(400, 'Debe indicar el nuevo estado');

  const orden = await Orden.findById(req.params.id);
  if (!orden) throw new ErrorHttp(404, 'Orden no encontrada');
  if (!(await esVisible(req, orden)) || !puedeCambiar(req, orden, estado)) {
    throw new ErrorHttp(403, `No tiene permisos para llevar la orden a "${estado}"`);
  }

  const permitidos = TRANSICIONES[orden.estado] || [];
  if (!permitidos.includes(estado)) {
    throw new ErrorHttp(
      409,
      `No se puede pasar de "${orden.estado}" a "${estado}". Permitidos: ${
        permitidos.join(', ') || 'ninguno'
      }`
    );
  }

  if (ESTADOS_ASIGNACION.includes(estado)) {
    const idPrestador = prestador || prestadorId;
    if (!idPrestador) throw new ErrorHttp(400, 'Para asignar la orden se requiere prestador');
    const candidato = await Usuario.findById(idPrestador);
    if (!candidato?.perfilPrestador) {
      throw new ErrorHttp(400, 'El prestador indicado no existe');
    }
    orden.prestador = candidato._id;
    orden.prestadorId = candidato._id;
    orden.snapshot.nombrePrestador = candidato.nombre;
    const oferta = candidato.perfilPrestador.servicios.find(
      (s) => String(s._id) === String(orden.servicio || orden.servicioId)
    );
    orden.snapshot.tarifa =
      oferta?.tarifa ?? oferta?.tarifaBase ?? precioAcordado ?? orden.precioAcordado;
  }
  if (precioAcordado !== undefined) {
    orden.precioAcordado = precioAcordado;
    if (orden.snapshot.tarifa === undefined) orden.snapshot.tarifa = precioAcordado;
  }
  if (fechaProgramada !== undefined) orden.fechaProgramada = fechaProgramada;

  if (estado === 'cancelada') {
    orden.cancelacion = {
      quien: esAdmin(req) ? 'sistema' : esClienteDe(req, orden) ? 'cliente' : 'prestador',
      fecha: new Date(),
      razon,
      penalizacion: penalizacion ?? calcularPenalizacion(orden),
    };
  }
  // Al cancelar, la franja confirmada vuelve a ofrecerse.
  if (estado === 'cancelada' && orden.franja) await ciclo.devolver(orden.franja);
  if (estado === 'calificada') {
    const valor = Number(puntaje);
    if (!Number.isInteger(valor) || valor < 1 || valor > 5) {
      throw new ErrorHttp(400, 'Para calificar indica un puntaje entero de 1 a 5');
    }
    await registrarCalificacion(orden, valor, comentario);
  }

  const tipoActor = esClienteDe(req, orden) ? 'cliente' : tieneRol(req, 'prestador') ? 'prestador' : 'cliente';
  const actor = esAdmin(req) ? { tipo: 'sistema' } : { tipo: tipoActor, id: req.auth.id };
  orden.estado = estado;
  orden.historialEstados.push({ estado, actor, nota });
  await orden.save();
  res.json(orden);
}

module.exports = { crear, listar, obtener, cambiarEstado };
