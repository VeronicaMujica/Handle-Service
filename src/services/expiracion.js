const { obtenerAlmacen } = require('../config/redis');
const ciclo = require('./franjas');

// Devuelve a "disponible" las franjas cuyo bloqueo de 10 minutos venció sin confirmarse.
// 1) Aviso inmediato: Redis publica el evento "expired" de la clave bloqueo:franja:<id>.
// 2) Respaldo: un barrido periódico, por si un aviso se perdió (Redis no guarda los eventos
//    si nadie escucha, p. ej. con el servidor apagado).
const PREFIJO = 'bloqueo:franja:';
let temporizador = null;
let suscrito = false;

async function suscribir() {
  if (suscrito) return;
  await obtenerAlmacen().alExpirar(PREFIJO, async (clave) => {
    try {
      if (await ciclo.alExpirar(clave.slice(PREFIJO.length))) {
        console.log(`[Bloqueos] franja ${clave.slice(PREFIJO.length)} liberada: el bloqueo expiró`);
      }
    } catch (error) {
      console.warn('[Bloqueos] no se pudo liberar la franja vencida:', error.message);
    }
  });
  suscrito = true;
}

async function revisar() {
  try {
    await suscribir();
  } catch (error) {
    console.warn('[Bloqueos] sin avisos de Redis por ahora:', error.message);
  }
  try {
    const liberadas = await ciclo.barrer();
    if (liberadas.size) console.log(`[Bloqueos] barrido: ${liberadas.size} franja(s) liberada(s)`);
  } catch (error) {
    console.warn('[Bloqueos] barrido fallido:', error.message);
  }
}

function iniciar({ intervaloMs = Number(process.env.BARRIDO_BLOQUEOS_MS) || 60000 } = {}) {
  if (temporizador) return;
  revisar();
  temporizador = setInterval(revisar, intervaloMs);
  temporizador.unref();
}

function detener() {
  clearInterval(temporizador);
  temporizador = null;
}

module.exports = { iniciar, detener, revisar, suscribir };
