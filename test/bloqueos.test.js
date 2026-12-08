const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = 'secreto-de-pruebas';
process.env.REDIS_URL = 'memoria';

const app = require('../src/app');
const Usuario = require('../src/models/Usuario');
const Servicio = require('../src/models/Servicio');
const Disponibilidad = require('../src/models/Disponibilidad');
const Orden = require('../src/models/Orden');
const { obtenerAlmacen } = require('../src/config/redis');
const expiracion = require('../src/services/expiracion');
const ciclo = require('../src/services/franjas');
const { hashearPassword } = require('../src/utils/password');

let mongo;
let servicio;
let franja;
let tokenJoao;
let tokenAna;
let tokenLuis;
let ana;

const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const diaMas = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const almacen = obtenerAlmacen();
const MINUTO = 60 * 1000;

async function login(email) {
  const res = await request(app).post('/api/auth/login').send({ email, password: 'clave12345' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.token;
}

const libres = (token) => {
  const r = request(app).get(`/api/disponibilidad/libres?servicio=${servicio._id}&desde=${diaMas(1)}&hasta=${diaMas(1)}`);
  return token ? r.set(bearer(token)) : r;
};

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await expiracion.suscribir(); // escucha los avisos "expired" del almacén
});

after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  almacen._vaciar();
  await Promise.all([Usuario.deleteMany({}), Servicio.deleteMany({}), Disponibilidad.deleteMany({}), Orden.deleteMany({})]);
  const passwordHash = await hashearPassword('clave12345');
  servicio = await Servicio.create({ nombre: 'Luces', descripcion: 'Instalación', modalidades: ['domicilio'] });
  let joao;
  [joao, ana] = await Usuario.create([
    {
      nombre: 'Joao',
      email: 'joao@example.com',
      passwordHash,
      roles: ['prestador'],
      perfilPrestador: { zonasCobertura: ['Chapinero'], servicios: [{ _id: servicio._id, tarifa: 50000 }] },
    },
    { nombre: 'Ana', email: 'ana@example.com', passwordHash },
    { nombre: 'Luis', email: 'luis@example.com', passwordHash },
  ]);
  [tokenJoao, tokenAna, tokenLuis] = await Promise.all(
    ['joao@example.com', 'ana@example.com', 'luis@example.com'].map(login)
  );
  const res = await request(app)
    .post('/api/disponibilidad')
    .set(bearer(tokenJoao))
    .send({ servicio: String(servicio._id), fecha: diaMas(1), modalidad: 'domicilio', zona: 'Chapinero', horaInicio: '08:00', horaFin: '10:00' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  franja = res.body[0];
  assert.ok(joao);
});

test('un cliente bloquea una franja por 10 minutos y otro no puede tomarla', async () => {
  const bloqueo = await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenAna));
  assert.equal(bloqueo.status, 201, JSON.stringify(bloqueo.body));
  assert.equal(bloqueo.body.segundosRestantes, 600);
  assert.equal(bloqueo.body.cliente, String(ana._id));

  const otro = await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenLuis));
  assert.equal(otro.status, 409);

  // Repetir el bloqueo no lo extiende: devuelve el tiempo que queda.
  await almacen._avanzar(3 * MINUTO);
  const repetido = await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenAna));
  assert.equal(repetido.status, 200);
  assert.equal(repetido.body.segundosRestantes, 420);

  // Otros clientes ya no la ven como libre; la dueña del bloqueo sí, marcada.
  assert.equal((await libres(tokenLuis)).body.length, 0);
  assert.equal((await libres()).body.length, 0);
  const propias = await libres(tokenAna);
  assert.equal(propias.body.length, 1);
  assert.equal(propias.body[0].bloqueadaPorMi, true);

  const estado = await request(app).get(`/api/disponibilidad/${franja._id}/bloqueo`);
  assert.equal(estado.body.bloqueada, true);
  assert.equal(estado.body.cliente, undefined, 'no revela quién bloqueó a terceros');
});

test('el bloqueo expira solo a los 10 minutos y la franja vuelve a estar libre', async () => {
  await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenAna)).expect(201);
  await almacen._avanzar(10 * MINUTO - 1000);
  await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenLuis)).expect(409);

  await almacen._avanzar(1000);
  assert.equal((await libres(tokenLuis)).body.length, 1);
  const luis = await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenLuis));
  assert.equal(luis.status, 201);

  // Ana ya no puede confirmar con su bloqueo vencido.
  const orden = await request(app)
    .post('/api/ordenes')
    .set(bearer(tokenAna))
    .send({ servicio: String(servicio._id), franja: franja._id, descripcion: 'Tarde' });
  assert.equal(orden.status, 409);
});

test('confirmar la orden confirma la franja y libera el bloqueo', async () => {
  const sinBloqueo = await request(app)
    .post('/api/ordenes')
    .set(bearer(tokenAna))
    .send({ servicio: String(servicio._id), franja: franja._id, descripcion: 'Sin bloquear' });
  assert.equal(sinBloqueo.status, 409);

  await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenAna)).expect(201);
  const orden = await request(app)
    .post('/api/ordenes')
    .set(bearer(tokenAna))
    .send({ servicio: String(servicio._id), franja: franja._id, descripcion: 'Instalar luces' });
  assert.equal(orden.status, 201, JSON.stringify(orden.body));
  assert.equal(orden.body.franja, franja._id);
  assert.equal(String(orden.body.prestador), String(franja.prestador));
  assert.equal(orden.body.zona, 'Chapinero');
  const programada = new Date(orden.body.fechaProgramada);
  assert.equal(programada.getHours(), 8);

  assert.equal((await Disponibilidad.findById(franja._id)).estado, 'confirmada');
  const estado = await request(app).get(`/api/disponibilidad/${franja._id}/bloqueo`);
  assert.equal(estado.body.bloqueada, false);
  await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenLuis)).expect(409);

  // Cancelar la orden devuelve la franja a disponible.
  await request(app)
    .patch(`/api/ordenes/${orden.body._id}/estado`)
    .set(bearer(tokenAna))
    .send({ estado: 'cancelada', razon: 'Cambio de planes' })
    .expect(200);
  assert.equal((await Disponibilidad.findById(franja._id)).estado, 'disponible');
});

test('el cliente puede soltar su bloqueo, pero no el de otro', async () => {
  await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenAna)).expect(201);
  await request(app).delete(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenLuis)).expect(404);
  // El prestador no puede quitar la franja mientras un cliente confirma.
  await request(app).delete(`/api/disponibilidad/${franja._id}`).set(bearer(tokenJoao)).expect(409);

  await request(app).delete(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenAna)).expect(204);
  await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenLuis)).expect(201);
});

test('reglas de quién puede bloquear', async () => {
  await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).expect(401);
  await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenJoao)).expect(403);
  await request(app).post(`/api/disponibilidad/${new mongoose.Types.ObjectId()}/bloqueo`).set(bearer(tokenAna)).expect(404);

  await Disponibilidad.updateOne({ _id: franja._id }, { estado: 'cancelada' });
  await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenAna)).expect(409);
});

// ---------- Confirmar al agendar / liberar al expirar ----------
const estadoFranja = async () => (await Disponibilidad.findById(franja._id).lean());
const bloquearComo = (token) => request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(token));

test('al bloquear, la franja queda "bloqueada" también en MongoDB', async () => {
  await bloquearComo(tokenAna).expect(201);
  const f = await estadoFranja();
  assert.equal(f.estado, 'bloqueada');
  assert.equal(String(f.bloqueo.cliente), String(ana._id));
  assert.ok(new Date(f.bloqueo.expiraEn) > new Date());

  // Quién bloqueó no se revela a terceros.
  const publica = await request(app).get(`/api/disponibilidad/${franja._id}`);
  assert.equal(publica.body.estado, 'bloqueada');
  assert.equal(publica.body.bloqueo.cliente, undefined);
  const propia = await request(app).get(`/api/disponibilidad/${franja._id}`).set(bearer(tokenAna));
  assert.equal(propia.body.bloqueo.cliente, String(ana._id));
});

test('si el bloqueo expira, la franja vuelve sola a "disponible" (aviso de Redis)', async () => {
  await bloquearComo(tokenAna).expect(201);
  await almacen._avanzar(10 * MINUTO); // Redis borra la clave y publica "expired"
  const f = await estadoFranja();
  assert.equal(f.estado, 'disponible');
  assert.equal(f.bloqueo, undefined);
  await bloquearComo(tokenLuis).expect(201);
});

test('el barrido libera bloqueos vencidos cuyo aviso se perdió', async () => {
  // Simula una franja que quedó "bloqueada" en MongoDB sin clave en Redis (servidor apagado al vencer).
  await Disponibilidad.updateOne(
    { _id: franja._id },
    { estado: 'bloqueada', bloqueo: { cliente: ana._id, expiraEn: new Date(Date.now() - MINUTO) } }
  );
  const liberadas = await ciclo.barrer();
  assert.ok(liberadas.has(String(franja._id)));
  assert.equal((await estadoFranja()).estado, 'disponible');

  // Un bloqueo vigente no se toca.
  await bloquearComo(tokenAna).expect(201);
  assert.equal((await ciclo.barrer()).size, 0);
  assert.equal((await estadoFranja()).estado, 'bloqueada');
});

test('una franja bloqueada con el bloqueo vencido aparece libre y se puede tomar aunque no haya pasado el barrido', async () => {
  await Disponibilidad.updateOne(
    { _id: franja._id },
    { estado: 'bloqueada', bloqueo: { cliente: ana._id, expiraEn: new Date(Date.now() - MINUTO) } }
  );
  const lista = await libres(tokenLuis);
  assert.equal(lista.body.length, 1);
  assert.equal(lista.body[0].estado, 'disponible');
  assert.equal(lista.body[0].bloqueo, undefined);

  await Disponibilidad.updateOne(
    { _id: franja._id },
    { estado: 'bloqueada', bloqueo: { cliente: ana._id, expiraEn: new Date(Date.now() - MINUTO) } }
  );
  await bloquearComo(tokenLuis).expect(201);
  assert.equal(String((await estadoFranja()).bloqueo.cliente), String((await Usuario.findOne({ email: 'luis@example.com' }))._id));
});

test('confirmar agenda la orden y deja la franja "confirmada"', async () => {
  await bloquearComo(tokenAna).expect(201);
  const orden = await request(app)
    .post('/api/ordenes')
    .set(bearer(tokenAna))
    .send({ servicio: String(servicio._id), franja: franja._id, descripcion: 'Instalar luces' });
  assert.equal(orden.status, 201, JSON.stringify(orden.body));
  assert.equal(orden.body.estado, 'agendada');
  assert.equal(orden.body.precioAcordado, 50000);
  assert.equal(orden.body.snapshot.tarifa, 50000);
  assert.deepEqual(orden.body.historialEstados.map((h) => h.estado), ['solicitada', 'agendada']);

  const f = await estadoFranja();
  assert.equal(f.estado, 'confirmada');
  assert.equal(String(f.orden), orden.body._id);
  assert.equal(f.bloqueo, undefined);

  // Ni expira ni se puede volver a bloquear.
  await almacen._avanzar(10 * MINUTO);
  assert.equal((await estadoFranja()).estado, 'confirmada');
  await bloquearComo(tokenLuis).expect(409);
  await request(app).delete(`/api/disponibilidad/${franja._id}`).set(bearer(tokenJoao)).expect(409);

  // La orden sigue su flujo normal desde "agendada".
  await request(app)
    .patch(`/api/ordenes/${orden.body._id}/estado`)
    .set(bearer(tokenAna))
    .send({ estado: 'cancelada' })
    .expect(200);
  const liberada = await estadoFranja();
  assert.equal(liberada.estado, 'disponible');
  assert.equal(liberada.orden, null);
});

test('soltar el bloqueo devuelve la franja a "disponible"', async () => {
  await bloquearComo(tokenAna).expect(201);
  await request(app).delete(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenAna)).expect(204);
  assert.equal((await estadoFranja()).estado, 'disponible');
});

test('las órdenes sin franja siguen naciendo "solicitada"', async () => {
  const orden = await request(app)
    .post('/api/ordenes')
    .set(bearer(tokenAna))
    .send({ servicio: String(servicio._id), descripcion: 'Sin franja' });
  assert.equal(orden.status, 201);
  assert.equal(orden.body.estado, 'solicitada');
});
