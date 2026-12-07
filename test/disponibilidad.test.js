const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = 'secreto-de-pruebas';

const app = require('../src/app');
const Usuario = require('../src/models/Usuario');
const Servicio = require('../src/models/Servicio');
const Disponibilidad = require('../src/models/Disponibilidad');
const { hashearPassword } = require('../src/utils/password');

let mongo;
let servicio;
let otroServicio;
let joao;
let marta;
let tokenJoao;
let tokenMarta;
let tokenCliente;

const manana = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function login(email) {
  const res = await request(app).post('/api/auth/login').send({ email, password: 'clave12345' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.token;
}

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Usuario.deleteMany({}), Servicio.deleteMany({}), Disponibilidad.deleteMany({})]);
  const passwordHash = await hashearPassword('clave12345');

  [servicio, otroServicio] = await Servicio.create([
    { nombre: 'Clases de portugués', descripcion: 'Conversación', modalidades: ['domicilio', 'remoto'] },
    { nombre: 'Luces navideñas', descripcion: 'Instalación', modalidades: ['domicilio'] },
  ]);

  [joao, marta] = await Usuario.create([
    {
      nombre: 'Joao',
      email: 'joao@example.com',
      passwordHash,
      roles: ['prestador'],
      perfilPrestador: {
        zonasCobertura: ['Chapinero', 'Usaquén'],
        servicios: [
          { _id: servicio._id, tarifa: 50000 },
          { _id: otroServicio._id, tarifa: 80000 },
        ],
      },
    },
    {
      nombre: 'Marta',
      email: 'marta@example.com',
      passwordHash,
      roles: ['prestador'],
      perfilPrestador: { zonasCobertura: ['Suba'], servicios: [{ _id: servicio._id, tarifa: 40000 }] },
    },
    { nombre: 'Ana', email: 'ana@example.com', passwordHash },
  ]);

  [tokenJoao, tokenMarta, tokenCliente] = await Promise.all([
    login('joao@example.com'),
    login('marta@example.com'),
    login('ana@example.com'),
  ]);
});

const base = () => ({
  servicio: String(servicio._id),
  fecha: manana(),
  modalidad: 'domicilio',
  zona: 'chapinero',
});

test('un prestador registra varias franjas por fecha, servicio, modalidad y zona', async () => {
  const res = await request(app)
    .post('/api/disponibilidad')
    .set(bearer(tokenJoao))
    .send({
      ...base(),
      franjas: [
        { horaInicio: '08:00', horaFin: '10:00' },
        { horaInicio: '14:00', horaFin: '16:30' },
      ],
    });

  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.length, 2);
  assert.equal(res.body[0].prestador, String(joao._id));
  assert.equal(res.body[0].zona, 'Chapinero'); // normalizada a la zona de cobertura
  assert.equal(res.body[0].modalidad, 'domicilio');
  assert.equal(res.body[0].estado, 'disponible');
  assert.equal(res.body[0].fecha.slice(0, 10), manana());
  assert.equal(res.body[0].snapshot.nombreServicio, 'Clases de portugués');

  const lista = await request(app).get(`/api/disponibilidad?prestador=${joao._id}&fecha=${manana()}`);
  assert.equal(lista.status, 200);
  assert.deepEqual(lista.body.map((f) => f.horaInicio), ['08:00', '14:00']);
});

test('la modalidad remota no exige zona', async () => {
  const res = await request(app)
    .post('/api/disponibilidad')
    .set(bearer(tokenJoao))
    .send({ ...base(), modalidad: 'remoto', zona: '', horaInicio: '18:00', horaFin: '19:00' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
});

test('rechaza franjas que se cruzan con otras del mismo prestador ese día', async () => {
  await request(app)
    .post('/api/disponibilidad')
    .set(bearer(tokenJoao))
    .send({ ...base(), horaInicio: '08:00', horaFin: '10:00' })
    .expect(201);

  const res = await request(app)
    .post('/api/disponibilidad')
    .set(bearer(tokenJoao))
    .send({ ...base(), servicio: String(otroServicio._id), horaInicio: '09:30', horaFin: '11:00' });
  assert.equal(res.status, 409);

  const contiguas = await request(app)
    .post('/api/disponibilidad')
    .set(bearer(tokenJoao))
    .send({ ...base(), horaInicio: '10:00', horaFin: '11:00' });
  assert.equal(contiguas.status, 201, 'una franja que empieza cuando termina otra es válida');
});

test('valida horas, fecha, servicio, modalidad y zona', async () => {
  const casos = [
    [{ horaInicio: '10:00', horaFin: '09:00' }, 400],
    [{ horaInicio: '8:00', horaFin: '09:00' }, 400],
    [{ franjas: [{ horaInicio: '08:00', horaFin: '10:00' }, { horaInicio: '09:00', horaFin: '11:00' }] }, 400],
    [{ fecha: '2020-01-01', horaInicio: '08:00', horaFin: '09:00' }, 400],
    [{ fecha: '2026-02-30', horaInicio: '08:00', horaFin: '09:00' }, 400],
    [{ modalidad: 'local', horaInicio: '08:00', horaFin: '09:00' }, 400], // el servicio no es "local"
    [{ zona: 'Suba', horaInicio: '08:00', horaFin: '09:00' }, 400], // fuera de cobertura
    [{ zona: '', horaInicio: '08:00', horaFin: '09:00' }, 400], // presencial sin zona
    [{ servicio: String(new mongoose.Types.ObjectId()), horaInicio: '08:00', horaFin: '09:00' }, 404],
  ];
  for (const [cambio, esperado] of casos) {
    const res = await request(app)
      .post('/api/disponibilidad')
      .set(bearer(tokenJoao))
      .send({ ...base(), ...cambio });
    assert.equal(res.status, esperado, `${JSON.stringify(cambio)} -> ${JSON.stringify(res.body)}`);
  }
});

test('el prestador debe ofrecer el servicio', async () => {
  const res = await request(app)
    .post('/api/disponibilidad')
    .set(bearer(tokenMarta))
    .send({ ...base(), servicio: String(otroServicio._id), zona: 'Suba', horaInicio: '08:00', horaFin: '09:00' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /no ofrece/);
});

test('solo el propio prestador o un admin registran y cancelan franjas', async () => {
  const ajeno = await request(app)
    .post('/api/disponibilidad')
    .set(bearer(tokenMarta))
    .send({ ...base(), prestador: String(joao._id), horaInicio: '08:00', horaFin: '09:00' });
  assert.equal(ajeno.status, 403);

  const cliente = await request(app)
    .post('/api/disponibilidad')
    .set(bearer(tokenCliente))
    .send({ ...base(), horaInicio: '08:00', horaFin: '09:00' });
  assert.equal(cliente.status, 403);

  const sinSesion = await request(app)
    .post('/api/disponibilidad')
    .send({ ...base(), horaInicio: '08:00', horaFin: '09:00' });
  assert.equal(sinSesion.status, 401);

  const creada = await request(app)
    .post('/api/disponibilidad')
    .set(bearer(tokenJoao))
    .send({ ...base(), horaInicio: '08:00', horaFin: '09:00' })
    .expect(201);
  const id = creada.body[0]._id;

  await request(app).delete(`/api/disponibilidad/${id}`).set(bearer(tokenMarta)).expect(403);
  const cancelada = await request(app).delete(`/api/disponibilidad/${id}`).set(bearer(tokenJoao));
  assert.equal(cancelada.status, 200);
  assert.equal(cancelada.body.estado, 'cancelada');

  // Una vez cancelada, el horario queda libre otra vez.
  await request(app)
    .post('/api/disponibilidad')
    .set(bearer(tokenJoao))
    .send({ ...base(), horaInicio: '08:00', horaFin: '09:00' })
    .expect(201);
});
