const { obtenerAlmacen } = require('../config/redis');
const { ErrorHttp } = require('../middlewares/errores');

// Bloqueo temporal de una franja mientras el cliente confirma la orden.
// Clave: bloqueo:franja:<idFranja>  Valor: id del cliente  TTL: 10 minutos.
const clave = (idFranja) => `bloqueo:franja:${idFranja}`;
const ttlSegundos = () => Number(process.env.BLOQUEO_TTL_SEGUNDOS) || 600;

async function conAlmacen(operacion) {
  try {
    return await operacion(obtenerAlmacen());
  } catch (error) {
    if (error instanceof ErrorHttp) throw error;
    console.error('[Bloqueos]', error.message);
    throw new ErrorHttp(503, 'El servicio de bloqueos (Redis) no está disponible; intenta de nuevo');
  }
}

const vista = (idFranja, idCliente, ms) => ({
  franja: String(idFranja),
  cliente: String(idCliente),
  segundosRestantes: Math.max(0, Math.ceil(ms / 1000)),
  expiraEn: new Date(Date.now() + ms),
});

// Bloquea la franja para el cliente. Si ya es suya, devuelve el bloqueo vigente
// sin extenderlo (así nadie retiene una franja indefinidamente).
function bloquear(idFranja, idCliente) {
  return conAlmacen(async (almacen) => {
    const segundos = ttlSegundos();
    if (await almacen.adquirir(clave(idFranja), String(idCliente), segundos)) {
      return { ...vista(idFranja, idCliente, segundos * 1000), nuevo: true };
    }
    const actual = await almacen.leer(clave(idFranja));
    if (!actual) {
      // Expiró justo entre las dos operaciones: se intenta una vez más.
      if (await almacen.adquirir(clave(idFranja), String(idCliente), segundos)) {
        return { ...vista(idFranja, idCliente, segundos * 1000), nuevo: true };
      }
      throw new ErrorHttp(409, 'Otro cliente está confirmando esta franja; intenta en unos minutos');
    }
    if (actual.valor !== String(idCliente)) {
      const minutos = Math.ceil(actual.ms / 60000);
      throw new ErrorHttp(409, `Otro cliente está confirmando esta franja; se libera en máximo ${minutos} min`);
    }
    return { ...vista(idFranja, idCliente, actual.ms), nuevo: false };
  });
}

function consultar(idFranja) {
  return conAlmacen(async (almacen) => {
    const actual = await almacen.leer(clave(idFranja));
    return actual ? vista(idFranja, actual.valor, actual.ms) : null;
  });
}

function liberar(idFranja, idCliente) {
  return conAlmacen((almacen) => almacen.liberar(clave(idFranja), String(idCliente)));
}

// Devuelve Map idFranja -> idCliente de las franjas bloqueadas.
async function bloqueadas(idsFranjas) {
  const ids = idsFranjas.map(String);
  const valores = await conAlmacen((almacen) => almacen.leerVarios(ids.map(clave)));
  return new Map(ids.map((id, i) => [id, valores[i]]).filter(([, v]) => v));
}

module.exports = { bloquear, consultar, liberar, bloqueadas, ttlSegundos };
