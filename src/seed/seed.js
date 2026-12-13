// Lee handleservice_colecciones.json (formato actual de colecciones) y lo siembra en MongoDB.
// Borra las colecciones antes de cargar.
require('dotenv').config({ quiet: true });
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const conectarDB = require('../config/db');
const Categoria = require('../models/Categoria');
const Servicio = require('../models/Servicio');
const Usuario = require('../models/Usuario');
const Disponibilidad = require('../models/Disponibilidad');
const Orden = require('../models/Orden');
const Liquidacion = require('../models/Liquidacion');
const { hashearPassword } = require('../utils/password');

// Ubicaciones posibles del archivo de colecciones (de la mas especifica a la generica):
//   1) variable de entorno COLECCIONES_FILE
//   2) raiz del repositorio (junto a la carpeta Handle-Service)
//   3) dentro de la carpeta Handle-Service
const CANDIDATOS_COLECCIONES = [
  process.env.COLECCIONES_FILE,
  path.resolve(__dirname, '../../../handleservice_colecciones.json'),
  path.resolve(__dirname, '../../handleservice_colecciones.json'),
].filter(Boolean);

function resolverArchivoColecciones() {
  return CANDIDATOS_COLECCIONES.find((ruta) => fs.existsSync(ruta)) || CANDIDATOS_COLECCIONES[0];
}

// Convierte el formato extendido de MongoDB ({$oid: "..."} y {$date: "..."})
// a ObjectId y Date de forma recursiva.
function deExtendedJson(valor) {
  if (Array.isArray(valor)) return valor.map(deExtendedJson);
  if (valor && typeof valor === 'object') {
    if (Object.prototype.hasOwnProperty.call(valor, '$oid')) return new mongoose.Types.ObjectId(String(valor.$oid));
    if (Object.prototype.hasOwnProperty.call(valor, '$date')) return new Date(valor.$date);
    const resultado = {};
    for (const [clave, valorHijo] of Object.entries(valor)) resultado[clave] = deExtendedJson(valorHijo);
    return resultado;
  }
  return valor;
}

function leerColecciones() {
  const archivo = resolverArchivoColecciones();
  if (!fs.existsSync(archivo)) {
    throw new Error(
      `No se encontro el archivo de colecciones. Buscado en:\n  ${CANDIDATOS_COLECCIONES.join('\n  ')}`
    );
  }
  const crudo = fs.readFileSync(archivo, 'utf8');
  return deExtendedJson(JSON.parse(crudo));
}

// Estado del formato anidado -> estado del esquema plano de Disponibilidad.
const ESTADO_FRANJA = { libre: 'disponible', ocupada: 'bloqueada', bloqueada_admin: 'bloqueada' };

async function sembrar() {
  await conectarDB();
  const datos = leerColecciones();

  await Promise.all([
    Categoria.deleteMany({}),
    Servicio.deleteMany({}),
    Usuario.deleteMany({}),
    Disponibilidad.deleteMany({}),
    Orden.deleteMany({}),
    Liquidacion.deleteMany({}),
  ]);

  // 1) Categorias
  const categorias = datos.categorias || [];
  for (const cat of categorias) {
    await Categoria.create(cat);
  }

  // 2) Servicios (aplana categoria {_id, nombre} a categoria + categoriaId antes de crear)
  const servicios = datos.servicios || [];
  for (const svc of servicios) {
    if (svc.categoria && typeof svc.categoria === 'object' && !(svc.categoria instanceof String)) {
      if (!svc.categoriaId) svc.categoriaId = svc.categoria._id;
      svc.categoria = svc.categoria.nombre;
    }
    await Servicio.create(svc);
  }

  // 3) Usuarios (incluye passwordHash ya hasheado, direcciones, caracterizacion y perfilPrestador)
  const usuarios = datos.usuarios || [];
  const cuentas = [];
  for (const usuario of usuarios) {
    // El JSON nuevo usa "detalle"; el esquema espera "direccion".
    if (Array.isArray(usuario.direcciones)) {
      for (const d of usuario.direcciones) {
        if (!d.direccion && d.detalle) d.direccion = d.detalle;
      }
    }
    // La app valida contrasenas con scrypt. Si el JSON trae un hash marcador o de otro
    // algoritmo (ej. "$2b$10$hashed_password_1"), se genera uno scrypt con la convencion
    // <nombre-del-correo>12345 para que la cuenta se pueda usar.
    if (!usuario.passwordHash || !String(usuario.passwordHash).startsWith('scrypt$')) {
      const clave = `${String(usuario.email || '').split('@')[0]}12345`;
      usuario.passwordHash = await hashearPassword(clave);
      cuentas.push({ email: usuario.email, clave });
    }
    await Usuario.create(usuario);
  }

  // 4) Disponibilidad: el formato nuevo agrupa franjas por dia; se aplanan a documentos planos
  //    usando el _id de cada franja como _id del documento (coincide con orden.franja.franjaId).
  const disponibilidad = datos.disponibilidad || [];
  for (const dia of disponibilidad) {
    const creadoEn = dia.creadoEn;
    const actualizadoEn = dia.actualizadoEn;
    const expiraEn = dia.expiraEn;
    const diaPadre = dia._id;
    for (const franja of dia.franjas || []) {
      await Disponibilidad.create({
        _id: franja._id,
        prestador: dia.prestador,
        servicio: dia.servicio,
        fecha: dia.fecha,
        horaInicio: franja.horaInicio,
        horaFin: franja.horaFin,
        modalidad: dia.modalidad,
        zona: dia.zona,
        estado: ESTADO_FRANJA[franja.estado] || 'disponible',
        orden: franja.orden || null,
        snapshot: {
          nombrePrestador: dia.snapshot?.nombrePrestador,
          nombreServicio: dia.nombreServicio,
        },
        diaPadre,
        creadoEn,
        actualizadoEn,
        expiraEn,
      });
    }
  }

  // 5) Ordenes (incluye cotizaciones, factura, reclamos, verificacion, moderacion, adicionales)
  const ordenes = datos.ordenes || [];
  for (const orden of ordenes) {
    if (!orden.descripcion && orden.descripcionSolicitud) orden.descripcion = orden.descripcionSolicitud;
    // El formato nuevo trae franja como { disponibilidad, franjaId }; se guarda el franjaId.
    if (orden.franja && orden.franja.franjaId) orden.franja = orden.franja.franjaId;
    // Normaliza historialEstados.actor al formato { tipo, id } del esquema.
    const idCliente = orden.cliente;
    if (Array.isArray(orden.historialEstados)) {
      for (const h of orden.historialEstados) {
        const actor = h.actor;
        if (!actor) continue;
        if (typeof actor === 'string') {
          h.actor = { tipo: 'sistema', nota: h.nota };
        } else if (actor && typeof actor === 'object' && !actor.tipo) {
          const actorId = actor._id || actor;
          h.actor = {
            tipo: idCliente && String(actorId) === String(idCliente) ? 'cliente' : 'prestador',
            id: actorId,
            nota: h.nota,
          };
        }
      }
    }
    // cancelacion.quien puede venir como ObjectId crudo; el esquema espera String.
    if (orden.cancelacion && orden.cancelacion.quien && typeof orden.cancelacion.quien === 'object') {
      orden.cancelacion.quien = String(orden.cancelacion.quien);
    }
    await Orden.create(orden);
  }

  // 6) Liquidaciones (coleccion nueva)
  const liquidaciones = datos.liquidaciones || [];
  for (const liq of liquidaciones) {
    await Liquidacion.create(liq);
  }

  console.log('[Seed] Datos cargados desde handleservice_colecciones.json:', {
    categorias: await Categoria.countDocuments(),
    servicios: await Servicio.countDocuments(),
    usuarios: await Usuario.countDocuments(),
    disponibilidad: await Disponibilidad.countDocuments(),
    ordenes: await Orden.countDocuments(),
    liquidaciones: await Liquidacion.countDocuments(),
  });
  if (cuentas.length) {
    console.log('[Seed] Cuentas con clave generada (el JSON traia hashes no scrypt):');
    for (const { email, clave } of cuentas) console.log(`  - ${email} / ${clave}`);
  }
  await mongoose.disconnect();
}

const ejecucion = sembrar().catch((error) => {
  console.error('[Seed] Error:', error.message);
  process.exit(1);
});

module.exports = ejecucion;
