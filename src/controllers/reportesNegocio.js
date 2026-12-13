const mongoose = require('mongoose');
const Usuario = require('../models/Usuario');
const Servicio = require('../models/Servicio');
const Orden = require('../models/Orden');
const Disponibilidad = require('../models/Disponibilidad');
const { ErrorHttp } = require('../middlewares/errores');

// Reportes de negocio (además del RP-02 de ranking de prestadores).
//
// Notas sobre los campos reales del proyecto:
// - La orden congela el catálogo en `snapshot` (categoria, modalidad, zona, nombreServicio...).
// - La factura usa `factura.valorTotal`, `factura.comision.valor` y `factura.valorNeto`.
// - Los reembolsos parciales viven en `factura.reembolsos[].monto`; el neto del reporte
//   resta esos reembolsos al `valorNeto` (igual que la liquidación del seed:
//   5400 - 1000 = 4400). Si `valorNeto` no existe, se calcula `valorTotal - comisión`.
// - Los servicios del prestador están embebidos en `perfilPrestador.servicios[]`, donde
//   el id del servicio es `_id` y su alias es `servicioId` (no existe `servicios.servicio`).

const ESTADOS_PAGADOS = ['pagada', 'calificada'];
const ESTADOS_COMPLETADOS = ['finalizada', 'pagada', 'calificada'];
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

// Fecha de "hoy" en Bogotá, a medianoche UTC, que es como se guarda `Disponibilidad.fecha`.
function hoyUTC() {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const valor = Object.fromEntries(partes.map((parte) => [parte.type, parte.value]));
  return new Date(`${valor.year}-${valor.month}-${valor.day}T00:00:00.000Z`);
}

function sumarDias(fecha, dias) {
  return new Date(fecha.getTime() + dias * 86400000);
}

// Lee una fecha AAAA-MM-DD (calendario de Bogotá) y rechaza fechas imposibles.
function leerFecha(texto, campo) {
  const valor = String(texto || '').slice(0, 10);
  if (!FECHA.test(valor)) {
    throw new ErrorHttp(400, `${campo} debe tener formato AAAA-MM-DD`);
  }
  const [anio, mes, dia] = valor.split('-').map(Number);
  const prueba = new Date(Date.UTC(anio, mes - 1, dia));
  if (
    prueba.getUTCFullYear() !== anio ||
    prueba.getUTCMonth() !== mes - 1 ||
    prueba.getUTCDate() !== dia
  ) {
    throw new ErrorHttp(400, `La fecha ${valor} no es valida`);
  }
  return valor;
}

// Colombia no cambia de horario: -05:00 todo el año.
function inicioDiaBogota(texto) {
  return new Date(`${leerFecha(texto, 'La fecha "desde"')}T00:00:00.000-05:00`);
}

function finDiaBogota(texto) {
  return new Date(`${leerFecha(texto, 'La fecha "hasta"')}T23:59:59.999-05:00`);
}

// Rango opcional (?desde=&hasta=). Si no llega ninguno devuelve null.
function rangoOpcional(query) {
  if (!query.desde && !query.hasta) return null;
  if (!query.desde || !query.hasta) {
    throw new ErrorHttp(400, 'Indica "desde" y "hasta" juntos (AAAA-MM-DD)');
  }
  const desde = inicioDiaBogota(query.desde);
  const hasta = finDiaBogota(query.hasta);
  if (hasta < desde) throw new ErrorHttp(400, 'La fecha "hasta" debe ser posterior a "desde"');
  return { $gte: desde, $lte: hasta };
}

// Rango obligatorio para reportes que no tienen sentido sin fechas.
function rangoObligatorio(query) {
  if (!query.desde || !query.hasta) {
    throw new ErrorHttp(400, 'Indica el rango de fechas con "desde" y "hasta" (AAAA-MM-DD)');
  }
  return rangoOpcional(query);
}

function filtros(req) {
  const { categoria, modalidad, zona } = req.query;
  return {
    ...(categoria && { 'snapshot.categoria': String(categoria) }),
    ...(modalidad && { 'snapshot.modalidad': String(modalidad) }),
    ...(zona && { 'snapshot.zona': String(zona) }),
  };
}

// Neto de una factura descontando reembolsos parciales.
function netoFactura(expresionFactura) {
  const valorNeto = {
    $ifNull: [
      `${expresionFactura}.valorNeto`,
      {
        $subtract: [
          `${expresionFactura}.valorTotal`,
          { $ifNull: [`${expresionFactura}.comision.valor`, 0] },
        ],
      },
    ],
  };
  return {
    $subtract: [valorNeto, { $ifNull: [{ $sum: `${expresionFactura}.reembolsos.monto` }, 0] }],
  };
}

// 1) Cobertura: prestadores activos y cupos libres por servicio y zona,
//    junto con la demanda (órdenes "solicitada") que no tiene cupos disponibles.
async function cobertura(req, res) {
  const dias = req.query.dias === undefined ? 7 : Number(req.query.dias);
  if (!Number.isInteger(dias) || dias < 1 || dias > 90) {
    throw new ErrorHttp(400, 'El parámetro "dias" debe ser un entero entre 1 y 90');
  }

  const desde = hoyUTC();
  const hasta = sumarDias(desde, dias); // exclusivo: hoy + (dias - 1)
  const servicioDe = { $ifNull: ['$perfilPrestador.servicios.servicioId', '$perfilPrestador.servicios._id'] };

  const oferta = await Usuario.aggregate([
    {
      $match: {
        'perfilPrestador.estado': { $in: ['activo', 'verificado'] },
        'perfilPrestador.servicios.0': { $exists: true },
        'perfilPrestador.zonasCobertura.0': { $exists: true },
        estado: { $nin: ['suspendido', 'bloqueado'] },
        activo: { $ne: false },
      },
    },
    { $unwind: '$perfilPrestador.servicios' },
    { $unwind: '$perfilPrestador.zonasCobertura' },
    { $addFields: { servicioId: servicioDe } },
    {
      $lookup: {
        from: Disponibilidad.collection.name,
        let: {
          prestador: '$_id',
          servicio: '$servicioId',
          zona: '$perfilPrestador.zonasCobertura',
        },
        pipeline: [
          {
            $match: {
              estado: 'disponible',
              fecha: { $gte: desde, $lt: hasta },
              $expr: {
                $and: [
                  { $eq: ['$prestador', '$$prestador'] },
                  { $eq: ['$servicio', '$$servicio'] },
                  { $eq: ['$zona', '$$zona'] },
                ],
              },
            },
          },
          { $count: 'total' },
        ],
        as: 'libres',
      },
    },
    {
      $set: {
        cupos: { $ifNull: [{ $arrayElemAt: ['$libres.total', 0] }, 0] },
      },
    },
    {
      $group: {
        _id: {
          servicio: '$servicioId',
          zona: '$perfilPrestador.zonasCobertura',
        },
        servicioNombre: { $first: '$perfilPrestador.servicios.nombre' },
        prestadores: { $addToSet: '$_id' },
        cupos: { $sum: '$cupos' },
      },
    },
    {
      $lookup: {
        from: Servicio.collection.name,
        localField: '_id.servicio',
        foreignField: '_id',
        as: 'servicio',
      },
    },
    {
      $project: {
        _id: 0,
        servicio: '$_id.servicio',
        servicioNombre: {
          $ifNull: ['$servicioNombre', { $arrayElemAt: ['$servicio.nombre', 0] }],
        },
        zona: '$_id.zona',
        prestadores: { $size: '$prestadores' },
        cupos: 1,
      },
    },
    { $sort: { servicioNombre: 1, zona: 1 } },
  ]);

  const demanda = await Orden.aggregate([
    { $match: { estado: 'solicitada' } },
    {
      $group: {
        _id: { servicio: '$servicio', zona: '$snapshot.zona' },
        servicioNombre: { $first: '$snapshot.nombreServicio' },
        solicitudes: { $sum: 1 },
      },
    },
    {
      $project: {
        _id: 0,
        servicio: '$_id.servicio',
        servicioNombre: 1,
        zona: '$_id.zona',
        solicitudes: 1,
      },
    },
    { $sort: { solicitudes: -1, servicioNombre: 1 } },
  ]);

  const clave = (servicio, zona) =>
    `${String(servicio || '')}|${String(zona || '').trim().toLowerCase()}`;
  const conCupo = new Set(
    oferta.filter((fila) => fila.cupos > 0).map((fila) => clave(fila.servicio, fila.zona))
  );

  res.json({
    desde: desde.toISOString().slice(0, 10),
    hasta: sumarDias(hasta, -1).toISOString().slice(0, 10),
    dias,
    oferta,
    demandaSinOferta: demanda.filter((fila) => !conCupo.has(clave(fila.servicio, fila.zona))),
  });
}

// 2) Ingresos y comisiones por mes, categoría, modalidad y zona.
async function ingresos(req, res) {
  const rango = rangoOpcional(req.query);
  const etapas = [
    { $match: { estado: { $in: ESTADOS_PAGADOS }, ...filtros(req) } },
    {
      $set: {
        fechaPago: {
          $ifNull: [
            {
              $ifNull: [
                '$factura.pago.fecha',
                {
                  $first: {
                    $filter: {
                      input: '$historialEstados',
                      cond: { $eq: ['$$this.estado', 'pagada'] },
                    },
                  },
                },
              ],
            },
            '$factura.fechaEmision',
          ],
        },
      },
    },
    { $match: { fechaPago: { $type: 'date' } } },
  ];

  if (rango) etapas.push({ $match: { fechaPago: rango } });

  etapas.push(
    {
      $group: {
        _id: {
          mes: {
            $dateToString: {
              format: '%Y-%m',
              date: '$fechaPago',
              timezone: 'America/Bogota',
            },
          },
          categoria: '$snapshot.categoria',
          modalidad: '$snapshot.modalidad',
          zona: '$snapshot.zona',
        },
        ordenes: { $sum: 1 },
        facturacion: { $sum: '$factura.valorTotal' },
        comision: { $sum: '$factura.comision.valor' },
        reembolsos: { $sum: { $sum: '$factura.reembolsos.monto' } },
        neto: { $sum: netoFactura('$factura') },
        ticketPromedio: { $avg: '$factura.valorTotal' },
      },
    },
    { $sort: { '_id.mes': 1, '_id.categoria': 1, '_id.modalidad': 1, '_id.zona': 1 } },
    {
      $project: {
        _id: 0,
        mes: '$_id.mes',
        categoria: '$_id.categoria',
        modalidad: '$_id.modalidad',
        zona: '$_id.zona',
        ordenes: 1,
        facturacion: 1,
        comision: 1,
        reembolsos: 1,
        neto: 1,
        ticketPromedio: 1,
      },
    }
  );

  res.json(await Orden.aggregate(etapas));
}

// 3) Servicios más contratados en un rango (por fecha del evento "finalizada").
async function masContratados(req, res) {
  const rango = rangoObligatorio(req.query);
  const filtro = {
    estado: { $in: ESTADOS_COMPLETADOS },
    ...filtros(req),
    historialEstados: { $elemMatch: { estado: 'finalizada', fecha: rango } },
  };

  const filas = await Orden.aggregate([
    { $match: filtro },
    {
      $group: {
        _id: '$servicio',
        nombre: { $first: '$snapshot.nombreServicio' },
        ordenes: { $sum: 1 },
        ingreso: { $sum: '$factura.valorTotal' },
        reembolsos: { $sum: { $sum: '$factura.reembolsos.monto' } },
        neto: { $sum: netoFactura('$factura') },
      },
    },
    {
      $lookup: {
        from: Servicio.collection.name,
        localField: '_id',
        foreignField: '_id',
        as: 'servicio',
      },
    },
    {
      $project: {
        _id: 0,
        servicio: '$_id',
        nombre: { $ifNull: ['$nombre', { $arrayElemAt: ['$servicio.nombre', 0] }] },
        ordenes: 1,
        ingreso: 1,
        reembolsos: 1,
        neto: 1,
      },
    },
    { $sort: { ordenes: -1, ingreso: -1, nombre: 1 } },
  ]);

  res.json(filas);
}

// 4) Prestadores con sus servicios, tarifas, calificación y zonas.
async function tarifas(req, res) {
  const filtro = { 'perfilPrestador.servicios.0': { $exists: true } };
  if (req.query.estado) filtro['perfilPrestador.estado'] = String(req.query.estado);
  if (req.query.zona) filtro['perfilPrestador.zonasCobertura'] = String(req.query.zona);

  const usuarios = await Usuario.find(filtro)
    .select(
      'nombre perfilPrestador.servicios perfilPrestador.zonasCobertura perfilPrestador.calificacion perfilPrestador.estado'
    )
    .populate('perfilPrestador.servicios.servicioId', 'nombre categoria')
    .sort({ 'perfilPrestador.calificacion.promedio': -1, nombre: 1 })
    .lean();

  res.json(
    usuarios.map((usuario) => {
      const perfil = usuario.perfilPrestador || {};
      return {
        id: String(usuario._id),
        nombre: usuario.nombre,
        estado: perfil.estado || 'pendiente',
        zonas: perfil.zonasCobertura || [],
        calificacion: perfil.calificacion || { promedio: 0, total: 0 },
        servicios: (perfil.servicios || []).map((oferta) => {
          const servicio = oferta.servicioId && typeof oferta.servicioId === 'object'
            ? oferta.servicioId
            : null;
          return {
            servicio: String(servicio?._id || oferta.servicioId || oferta._id),
            nombre: servicio?.nombre || oferta.nombre,
            categoria: servicio?.categoria || oferta.categoria,
            tarifa: oferta.tarifa ?? oferta.tarifaBase ?? null,
            unidad: oferta.unidad || 'servicio',
            experienciaAnios: oferta.experienciaAnios || 0,
          };
        }),
      };
    })
  );
}

// Fin de una franja en hora local del servidor (igual que disponibilidad.controller).
function finDeFranja(franja) {
  const [hora, minuto] = franja.horaFin.split(':').map(Number);
  const [anio, mes, dia] = franja.fecha.toISOString().slice(0, 10).split('-').map(Number);
  return new Date(anio, mes - 1, dia, hora, minuto);
}

// 5) Disponibilidad de un servicio agrupada por zona (las remotas van a "remoto").
async function porZona(req, res) {
  if (!mongoose.isValidObjectId(req.params.servicioId)) {
    throw new ErrorHttp(400, 'Servicio no valido');
  }
  const servicio = await Servicio.findById(req.params.servicioId).select('nombre').lean();
  if (!servicio) throw new ErrorHttp(404, 'Servicio no encontrado');

  const franjas = await Disponibilidad.find({
    servicio: servicio._id,
    estado: 'disponible',
    fecha: { $gte: hoyUTC() },
  })
    .populate('prestador', 'nombre estado perfilPrestador.estado')
    .sort({ fecha: 1, horaInicio: 1 })
    .lean();

  const ahora = new Date();
  const zonas = {};
  for (const franja of franjas) {
    const perfil = franja.prestador?.perfilPrestador;
    if (!['activo', 'verificado'].includes(perfil?.estado)) continue;
    if (['suspendido', 'bloqueado'].includes(franja.prestador.estado)) continue;
    if (finDeFranja(franja) <= ahora) continue;

    const zona = franja.modalidad === 'remoto' ? 'remoto' : franja.zona || 'sin zona';
    (zonas[zona] ??= []).push({
      prestadorId: String(franja.prestador._id),
      prestador: franja.prestador.nombre,
      fecha: franja.fecha,
      dia: franja.fecha.toISOString().slice(0, 10),
      desde: franja.horaInicio,
      hasta: franja.horaFin,
      modalidad: franja.modalidad,
    });
  }

  res.json({
    servicio: { _id: servicio._id, nombre: servicio.nombre },
    zonas,
  });
}

// 6) Caracterización de usuarios por idioma, habilidad y ciudad, con los servicios
//    del catálogo que coinciden con sus habilidades (etiquetas).
async function caracterizacion(req, res) {
  const { idioma, habilidad, ciudad } = req.query;
  const filtro = {
    ...(idioma && { idiomas: String(idioma) }),
    ...(habilidad && { habilidades: String(habilidad) }),
    ...(ciudad && { ciudad: String(ciudad) }),
  };

  const usuarios = await Usuario.aggregate([
    { $match: filtro },
    {
      $lookup: {
        from: Servicio.collection.name,
        localField: 'habilidades',
        foreignField: 'etiquetas',
        as: 'posibles',
      },
    },
    {
      $project: {
        nombre: 1,
        email: 1,
        ciudad: 1,
        zona: 1,
        roles: 1,
        idiomas: 1,
        habilidades: 1,
        'posibles._id': 1,
        'posibles.nombre': 1,
        'posibles.categoria': 1,
      },
    },
    { $sort: { nombre: 1 } },
  ]).collation({ locale: 'es', strength: 1 });

  res.json({ total: usuarios.length, usuarios });
}

module.exports = {
  cobertura,
  ingresos,
  masContratados,
  tarifas,
  porZona,
  caracterizacion,
};
