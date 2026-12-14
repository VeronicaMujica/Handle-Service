const Liquidacion = require('../models/Liquidacion');
const Usuario = require('../models/Usuario');
const { ErrorHttp } = require('../middlewares/errores');
const { tieneRol } = require('../middlewares/autenticacion');

async function listar(req, res) {
  const filtro = {};
  if (req.query.prestador) filtro.prestador = req.query.prestador;
  if (req.query.estado) filtro.estado = req.query.estado;
  const liquidaciones = await Liquidacion.find(filtro)
    .sort({ 'periodo.hasta': -1, generadaEn: -1, creadoEn: -1 })
    .lean();
  res.json(liquidaciones);
}

async function crear(req, res) {
  const { prestador, nombrePrestador, periodo, lineas, totales, estado, generadaEn } = req.body;
  if (!prestador) throw new ErrorHttp(400, 'Debe indicar el prestador');

  // Un prestador solo puede generar sus propias liquidaciones; un admin, cualquiera.
  if (!tieneRol(req, 'admin') && String(req.auth.id) !== String(prestador)) {
    throw new ErrorHttp(403, 'Solo puedes crear liquidaciones para tu propio perfil de prestador');
  }

  const prestadorUsuario = await Usuario.findById(prestador);
  if (!prestadorUsuario) throw new ErrorHttp(404, 'Prestador no encontrado');

  const liquidacion = await Liquidacion.create({
    prestador,
    nombrePrestador: nombrePrestador || prestadorUsuario.nombre,
    periodo,
    lineas: Array.isArray(lineas) ? lineas : [],
    totales: totales || {},
    estado: estado || 'pendiente',
    generadaEn: generadaEn ? new Date(generadaEn) : new Date(),
  });
  res.status(201).json(liquidacion);
}

async function obtener(req, res) {
  const liquidacion = await Liquidacion.findById(req.params.id);
  if (!liquidacion) throw new ErrorHttp(404, 'Liquidacion no encontrada');
  res.json(liquidacion);
}

module.exports = { listar, crear, obtener };
