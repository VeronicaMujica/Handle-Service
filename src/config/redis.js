const { createClient } = require('redis');

// Almacén clave-valor con expiración. En producción es Redis (REDIS_URL);
// con REDIS_URL=memoria se usa un sustituto en memoria para pruebas automáticas
// y para desarrollo sin Redis (no sirve con varias instancias del servidor).

// Borra la clave solo si su valor es el del dueño (evita liberar el bloqueo de otro).
const LIBERAR_SI_DUENO = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

function almacenRedis(url) {
  const cliente = createClient({
    url,
    socket: {
      connectTimeout: 2000,
      // Tras 3 intentos fallidos se rinde para que la petición responda 503 en lugar de quedarse colgada.
      reconnectStrategy: (intentos) => (intentos > 3 ? new Error('Redis no responde') : Math.min(intentos * 200, 1000)),
    },
  });
  cliente.on('error', (error) => console.error('[Redis]', error.message));
  let conexion = null;
  let suscriptor = null;

  async function conectado() {
    if (cliente.isReady) return cliente;
    if (!conexion) {
      conexion = cliente.connect().catch((error) => {
        conexion = null;
        throw error;
      });
    }
    await conexion;
    return cliente;
  }

  return {
    tipo: 'redis',
    async adquirir(clave, valor, segundos) {
      const r = await conectado();
      const ok = await r.set(clave, valor, { condition: 'NX', expiration: { type: 'EX', value: segundos } });
      return ok === 'OK';
    },
    async leer(clave) {
      const r = await conectado();
      const [valor, ms] = await r.multi().get(clave).pTTL(clave).exec();
      return valor === null ? null : { valor, ms: Number(ms) };
    },
    async leerVarios(claves) {
      if (claves.length === 0) return [];
      const r = await conectado();
      return r.mGet(claves);
    },
    async liberar(clave, valor) {
      const r = await conectado();
      const borradas = await r.eval(LIBERAR_SI_DUENO, { keys: [clave], arguments: [valor] });
      return Number(borradas) === 1;
    },
    // Avisos de Redis cuando vence una clave (keyspace notifications, evento "expired").
    // Requiere notify-keyspace-events con E y x; se activa aquí si hace falta.
    async alExpirar(prefijo, callback) {
      const r = await conectado();
      try {
        const actual = (await r.configGet('notify-keyspace-events'))['notify-keyspace-events'] || '';
        const tieneExpirados = actual.includes('E') && (actual.includes('x') || actual.includes('A'));
        if (!tieneExpirados) {
          await r.configSet('notify-keyspace-events', [...new Set(actual + 'Ex')].join(''));
        }
      } catch (error) {
        console.warn('[Redis] no se pudo activar notify-keyspace-events (queda el barrido periodico):', error.message);
      }
      if (!suscriptor) {
        suscriptor = r.duplicate();
        suscriptor.on('error', (error) => console.error('[Redis suscriptor]', error.message));
        await suscriptor.connect();
        await suscriptor.pSubscribe('__keyevent@*__:expired', (clave) => {
          if (clave.startsWith(prefijo)) callback(clave);
        });
      }
    },
    async cerrar() {
      if (suscriptor?.isOpen) await suscriptor.quit();
      if (cliente.isOpen) await cliente.quit();
    },
  };
}

function almacenMemoria() {
  const datos = new Map(); // clave -> { valor, vence }
  let desfase = 0; // permite simular el paso del tiempo en las pruebas
  const oyentes = []; // [prefijo, callback] como los avisos "expired" de Redis
  const ahora = () => Date.now() + desfase;
  const avisar = (clave) =>
    Promise.all(oyentes.filter(([prefijo]) => clave.startsWith(prefijo)).map(([, cb]) => cb(clave)));
  const vigente = (clave) => {
    const item = datos.get(clave);
    if (item && item.vence <= ahora()) {
      datos.delete(clave);
      avisar(clave);
    }
    return datos.get(clave) || null;
  };

  return {
    tipo: 'memoria',
    async adquirir(clave, valor, segundos) {
      if (vigente(clave)) return false;
      datos.set(clave, { valor: String(valor), vence: ahora() + segundos * 1000 });
      return true;
    },
    async leer(clave) {
      const item = vigente(clave);
      return item ? { valor: item.valor, ms: item.vence - ahora() } : null;
    },
    async leerVarios(claves) {
      return claves.map((clave) => vigente(clave)?.valor ?? null);
    },
    async liberar(clave, valor) {
      if (vigente(clave)?.valor !== String(valor)) return false;
      return datos.delete(clave);
    },
    async alExpirar(prefijo, callback) {
      oyentes.push([prefijo, callback]);
    },
    async cerrar() {},
    // Avanza el reloj simulado y, como Redis, avisa de las claves que vencieron.
    async _avanzar(ms) {
      desfase += ms;
      const vencidas = [...datos].filter(([, item]) => item.vence <= ahora()).map(([clave]) => clave);
      for (const clave of vencidas) datos.delete(clave);
      await Promise.all(vencidas.map(avisar));
    },
    _vaciar() {
      datos.clear();
      desfase = 0;
    },
  };
}

let almacen = null;

function obtenerAlmacen() {
  if (!almacen) {
    const url = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
    if (url === 'memoria') {
      if (process.env.NODE_ENV !== 'test') {
        console.warn('[Redis] REDIS_URL=memoria: los bloqueos viven en memoria de este proceso');
      }
      almacen = almacenMemoria();
    } else {
      almacen = almacenRedis(url);
    }
  }
  return almacen;
}

module.exports = { obtenerAlmacen };
