const Disponibilidad = require('../models/Disponibilidad');
const bloqueos = require('./bloqueos');

// Ciclo de vida de una franja en MongoDB, sincronizado con el bloqueo de Redis:
//
//   disponible --bloquear--> bloqueada --confirmar (orden agendada)--> confirmada
//        ^                       |                                       |
//        +-- expira / se suelta -+            cancelar la orden ---------+
//
// Redis es la fuente de verdad del bloqueo (su TTL decide cuándo vence); MongoDB guarda
// una copia para mostrar el estado y para confirmar de forma atómica.

const liberar = { $set: { estado: 'disponible' }, $unset: { bloqueo: '' } };

// disponible -> bloqueada. También acepta una "bloqueada" vieja: quien llama ya
// tiene la clave en Redis (SET NX), así que cualquier bloqueo anterior ya venció.
async function marcarBloqueada(idFranja, idCliente, expiraEn) {
  const franja = await Disponibilidad.findOneAndUpdate(
    { _id: idFranja, estado: { $in: ['disponible', 'bloqueada'] } },
    { estado: 'bloqueada', bloqueo: { cliente: idCliente, expiraEn } },
    { returnDocument: 'after' }
  );
  return Boolean(franja);
}

// El dueño suelta su bloqueo antes de tiempo.
async function soltar(idFranja, idCliente) {
  await Disponibilidad.updateOne({ _id: idFranja, estado: 'bloqueada', 'bloqueo.cliente': idCliente }, liberar);
}

// bloqueada (por este cliente) -> confirmada. Atómico: si dos peticiones llegan a la vez, solo una gana.
function confirmar(idFranja, idCliente) {
  return Disponibilidad.findOneAndUpdate(
    { _id: idFranja, estado: 'bloqueada', 'bloqueo.cliente': idCliente },
    { $set: { estado: 'confirmada' }, $unset: { bloqueo: '' } },
    { returnDocument: 'after' }
  );
}

// confirmada -> disponible (se canceló la orden o falló su creación).
async function devolver(idFranja) {
  await Disponibilidad.updateOne({ _id: idFranja, estado: 'confirmada' }, { $set: { estado: 'disponible', orden: null } });
}

// Libera en MongoDB las franjas "bloqueadas" cuyo bloqueo ya no existe en Redis (expiró).
// La condición incluye cliente y vencimiento leídos antes, para no pisar un bloqueo nuevo
// que otro cliente haya tomado mientras tanto. Devuelve los ids liberados.
async function liberarVencidas(franjas) {
  const candidatas = franjas.filter((f) => f.estado === 'bloqueada' && f.bloqueo);
  if (candidatas.length === 0) return new Set();

  const vigentes = await bloqueos.bloqueadas(candidatas.map((f) => f._id));
  const liberadas = new Set();
  for (const f of candidatas) {
    const dueno = vigentes.get(String(f._id));
    if (dueno && dueno === String(f.bloqueo.cliente)) continue; // sigue vigente
    const r = await Disponibilidad.updateOne(
      {
        _id: f._id,
        estado: 'bloqueada',
        'bloqueo.cliente': f.bloqueo.cliente,
        'bloqueo.expiraEn': f.bloqueo.expiraEn,
      },
      liberar
    );
    if (r.modifiedCount === 1) liberadas.add(String(f._id));
  }
  return liberadas;
}

// Aviso de Redis: venció la clave de una franja.
async function alExpirar(idFranja) {
  const franja = await Disponibilidad.findById(idFranja).lean();
  if (!franja) return false;
  return (await liberarVencidas([franja])).has(String(idFranja));
}

// Barrido periódico de respaldo (avisos perdidos, servidor apagado cuando venció, etc.).
async function barrer(limite = 500) {
  const bloqueadas = await Disponibilidad.find({ estado: 'bloqueada' }).limit(limite).lean();
  return liberarVencidas(bloqueadas);
}

module.exports = { marcarBloqueada, soltar, confirmar, devolver, liberarVencidas, alExpirar, barrer };
