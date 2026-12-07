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
  almacen._avanzar(3 * MINUTO);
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
  almacen._avanzar(10 * MINUTO - 1000);
  await request(app).post(`/api/disponibilidad/${franja._id}/bloqueo`).set(bearer(tokenLuis)).expect(409);

  almacen._avanzar(1000);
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

test('confirmar la orden reserva la franja y libera el bloqueo', async () => {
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

  assert.equal((await Disponibilidad.findById(franja._id)).estado, 'reservada');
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
