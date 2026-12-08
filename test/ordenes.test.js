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
const Orden = require('../src/models/Orden');
const { hashearPassword } = require('../src/utils/password');

let mongo;
let servicio;
let joao;
let tokenDoble;
let tokenJoao;
let tokenAna;

const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const login = async (email) =>
  (await request(app).post('/api/auth/login').send({ email, password: 'clave12345' })).body.token;
const cambiar = (id, token, cuerpo) =>
  request(app).patch(`/api/ordenes/${id}/estado`).set(bearer(token)).send(cuerpo);
const crearOrden = async (token, descripcion = 'Orden') => {
  const res = await request(app).post('/api/ordenes').set(bearer(token)).send({ servicio: String(servicio._id), descripcion });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body._id;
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
  await Promise.all([Usuario.deleteMany({}), Servicio.deleteMany({}), Orden.deleteMany({}), require('../src/models/Disponibilidad').deleteMany({})]);
  const passwordHash = await hashearPassword('clave12345');
  servicio = await Servicio.create({ nombre: 'Luces', descripcion: 'Instalación', modalidades: ['domicilio'] });
  [joao] = await Usuario.create([
    {
      nombre: 'Joao',
      email: 'joao@example.com',
      passwordHash,
      roles: ['prestador'],
      perfilPrestador: { servicios: [{ _id: servicio._id, tarifa: 50000 }] },
    },
    // Cliente que además es prestador.
    {
      nombre: 'Doble',
      email: 'doble@example.com',
      passwordHash,
      roles: ['cliente', 'prestador'],
      perfilPrestador: { servicios: [{ _id: servicio._id, tarifa: 45000 }] },
    },
    { nombre: 'Ana', email: 'ana@example.com', passwordHash },
  ]);
  [tokenJoao, tokenDoble, tokenAna] = await Promise.all(
    ['joao@example.com', 'doble@example.com', 'ana@example.com'].map(login)
  );
});

test('un usuario cliente y prestador gestiona sus órdenes como cliente', async () => {
  const id = await crearOrden(tokenDoble, 'Mi orden');

  // No puede cotizarse a sí mismo.
  assert.equal((await cambiar(id, tokenDoble, { estado: 'cotizada', precioAcordado: 1 })).status, 403);

  // Sí puede aceptarla y asignarle un prestador como cliente.
  const aceptada = await cambiar(id, tokenDoble, { estado: 'aceptada', prestador: String(joao._id) });
  assert.equal(aceptada.status, 200, JSON.stringify(aceptada.body));
  assert.equal(aceptada.body.historialEstados.at(-1).actor.tipo, 'cliente');

  // La sigue viendo aunque ya no esté "solicitada".
  const lista = await request(app).get('/api/ordenes').set(bearer(tokenDoble));
  assert.ok(lista.body.some((o) => o._id === id));
  assert.equal((await request(app).get(`/api/ordenes/${id}`).set(bearer(tokenDoble))).status, 200);

  const cancelada = await cambiar(id, tokenDoble, { estado: 'cancelada', razon: 'Cambio de planes' });
  assert.equal(cancelada.status, 200);
  assert.equal(cancelada.body.cancelacion.quien, 'cliente');
  assert.equal(cancelada.body.cancelacion.razon, 'Cambio de planes');
});

test('el usuario de doble rol sigue cotizando órdenes de otros clientes', async () => {
  const id = await crearOrden(tokenAna, 'Orden de Ana');
  const cotizada = await cambiar(id, tokenDoble, { estado: 'cotizada', precioAcordado: 45000 });
  assert.equal(cotizada.status, 200);
  assert.equal(cotizada.body.historialEstados.at(-1).actor.tipo, 'prestador');
  // Pero no actúa como cliente sobre la orden de Ana.
  assert.equal((await cambiar(id, tokenDoble, { estado: 'cancelada' })).status, 403);
});

test('calificar exige un puntaje de 1 a 5 y actualiza al prestador', async () => {
  const id = await crearOrden(tokenAna);
  await cambiar(id, tokenAna, { estado: 'aceptada', prestador: String(joao._id) }).expect(200);
  await cambiar(id, tokenAna, { estado: 'agendada', fechaProgramada: '2030-01-01T10:00' }).expect(200);
  await cambiar(id, tokenJoao, { estado: 'en_ejecucion' }).expect(200);
  await cambiar(id, tokenJoao, { estado: 'finalizada' }).expect(200);
  await cambiar(id, tokenAna, { estado: 'pagada' }).expect(200);

  for (const puntaje of [undefined, 0, 6, 3.5, 'abc']) {
    const res = await cambiar(id, tokenAna, { estado: 'calificada', puntaje });
    assert.equal(res.status, 400, `puntaje ${puntaje}`);
  }
  const ok = await cambiar(id, tokenAna, { estado: 'calificada', puntaje: 4, comentario: 'Bien' });
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.body.calificacion.puntaje, ok.body.calificacion.comentario], [4, 'Bien']);
  const prestador = await Usuario.findById(joao._id);
  assert.deepEqual(
    [prestador.perfilPrestador.calificacion.promedio, prestador.perfilPrestador.calificacion.total],
    [4, 1]
  );
});

const Disponibilidad = require('../src/models/Disponibilidad');

async function tokenAdmin() {
  await Usuario.create({
    nombre: 'Admin',
    email: 'admin@example.com',
    passwordHash: await hashearPassword('clave12345'),
    roles: ['administrador'],
  });
  return login('admin@example.com');
}

test('los datos de los usuarios solo se ven con sesión y cada uno ve los suyos', async () => {
  assert.equal((await request(app).get('/api/usuarios')).status, 401);
  const ana = await Usuario.findOne({ email: 'ana@example.com' });
  assert.equal((await request(app).get(`/api/usuarios/${ana._id}`)).status, 401);

  const propia = await request(app).get('/api/usuarios').set(bearer(tokenAna));
  assert.equal(propia.status, 200);
  assert.deepEqual(propia.body.map((u) => u.email), ['ana@example.com']);
  assert.equal((await request(app).get(`/api/usuarios/${ana._id}`).set(bearer(tokenAna))).status, 200);
  assert.equal((await request(app).get(`/api/usuarios/${joao._id}`).set(bearer(tokenAna))).status, 403);

  const admin = await tokenAdmin();
  const todos = await request(app).get('/api/usuarios').set(bearer(admin));
  assert.equal(todos.body.length, 4);
  assert.ok(todos.body.every((u) => u.passwordHash === undefined));
  assert.equal((await request(app).get(`/api/usuarios/${ana._id}`).set(bearer(admin))).status, 200);
});

test('no se puede borrar un servicio con órdenes en curso', async () => {
  const admin = await tokenAdmin();
  const id = await crearOrden(tokenAna);
  const franja = await Disponibilidad.create({
    prestador: joao._id,
    servicio: servicio._id,
    fecha: new Date('2030-01-01T00:00:00Z'),
    horaInicio: '10:00',
    horaFin: '11:00',
    modalidad: 'domicilio',
    zona: 'Chapinero',
  });

  const bloqueado = await request(app).delete(`/api/servicios/${servicio._id}`).set(bearer(admin));
  assert.equal(bloqueado.status, 409);
  assert.match(bloqueado.body.error || bloqueado.body.mensaje || JSON.stringify(bloqueado.body), /1 orden en curso/);
  assert.ok(await Servicio.exists({ _id: servicio._id }));

  // Con un horario apartado por un cliente tampoco se puede.
  await cambiar(id, tokenAna, { estado: 'cancelada', razon: 'Ya no' }).expect(200);
  await Disponibilidad.updateOne({ _id: franja._id }, { estado: 'bloqueada' });
  assert.equal((await request(app).delete(`/api/servicios/${servicio._id}`).set(bearer(admin))).status, 409);

  // Sin órdenes en curso ni horarios apartados, se borra y sus horarios libres se cancelan.
  await Disponibilidad.updateOne({ _id: franja._id }, { estado: 'disponible' });
  assert.equal((await request(app).delete(`/api/servicios/${servicio._id}`).set(bearer(admin))).status, 204);
  assert.equal((await Disponibilidad.findById(franja._id)).estado, 'cancelada');
});

test('un prestador puede usar su cuenta también como cliente', async () => {
  // Antes no puede solicitar servicios.
  const antes = await request(app).post('/api/ordenes').set(bearer(tokenJoao)).send({ servicio: String(servicio._id), descripcion: 'x' });
  assert.equal(antes.status, 403);

  const res = await request(app).post('/api/auth/ser-cliente').set(bearer(tokenJoao));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual([...res.body.usuario.roles].sort(), ['cliente', 'prestador']);
  assert.ok(res.body.token);

  // Sigue siendo prestador y ahora puede contratar (con el token anterior y con el nuevo).
  const prestador = await Usuario.findById(joao._id);
  assert.ok(prestador.perfilPrestador);
  await crearOrden(tokenJoao, 'Con el token anterior');
  await crearOrden(res.body.token, 'Con el token nuevo');

  // Pedirlo otra vez no duplica el rol.
  assert.equal((await request(app).post('/api/auth/ser-cliente').set(bearer(tokenJoao))).status, 409);
  // Solo aplica a prestadores con sesión.
  assert.equal((await request(app).post('/api/auth/ser-cliente')).status, 401);
  assert.equal((await request(app).post('/api/auth/ser-cliente').set(bearer(tokenAna))).status, 403);
});

test('un cliente que aplica dos veces a la vez como prestador recibe 409, no un error interno', async () => {
  const aplicar = () =>
    request(app).post('/api/prestadores').set(bearer(tokenAna)).send({ nombre: 'Ana', email: 'ana@example.com' });
  const respuestas = await Promise.all([aplicar(), aplicar(), aplicar()]);
  const estados = respuestas.map((r) => r.status).sort();
  assert.deepEqual(estados, [201, 409, 409], JSON.stringify(respuestas.map((r) => r.body)));
  const ana = await Usuario.findOne({ email: 'ana@example.com' });
  assert.equal(ana.perfilPrestador.estado, 'pendiente');
  assert.deepEqual([...ana.roles].sort(), ['cliente', 'prestador']);
});
