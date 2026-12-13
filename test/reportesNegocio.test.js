const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = 'secreto-de-pruebas';

const app = require('../src/app');
const Usuario = require('../src/models/Usuario');
const Servicio = require('../src/models/Servicio');
const Orden = require('../src/models/Orden');
const Disponibilidad = require('../src/models/Disponibilidad');
const { hashearPassword } = require('../src/utils/password');

let mongo;
let tokenAdmin;
let tokenCliente;
let servicioPc;
let servicioCocina;

const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const login = async (email) =>
  (await request(app).post('/api/auth/login').send({ email, password: 'clave12345' })).body.token;

// "Hoy" en Bogotá a medianoche UTC, igual que lo calculan los reportes.
function hoyUTC() {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const valor = Object.fromEntries(partes.map((parte) => [parte.type, parte.value]));
  return new Date(`${valor.year}-${valor.month}-${valor.day}T00:00:00.000Z`);
}
const dia = (n) => new Date(hoyUTC().getTime() + n * 86400000);
const evento = (estado, fecha) => ({ estado, fecha, actor: { tipo: 'sistema' } });

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([
    Usuario.deleteMany({}),
    Servicio.deleteMany({}),
    Orden.deleteMany({}),
    Disponibilidad.deleteMany({}),
  ]);

  const passwordHash = await hashearPassword('clave12345');

  servicioPc = await Servicio.create({
    nombre: 'Reparación de PC',
    descripcion: 'Reparación y mantenimiento',
    categoria: 'Electrónica',
    etiquetas: ['pc', 'portugués'],
    modalidades: ['domicilio', 'remoto'],
  });
  servicioCocina = await Servicio.create({
    nombre: 'Clase de cocina',
    descripcion: 'Clases de cocina casera',
    categoria: 'Hogar',
    etiquetas: ['cocina'],
    modalidades: ['domicilio'],
  });

  const admin = await Usuario.create({
    nombre: 'Admin',
    email: 'admin@example.com',
    roles: ['administrador'],
    passwordHash,
  });
  const ana = await Usuario.create({
    nombre: 'Ana',
    email: 'ana@example.com',
    passwordHash,
    ciudad: 'Cali',
    idiomas: ['portugués'],
    habilidades: ['cocina'],
  });
  const [joao, marta] = await Usuario.create([
    {
      nombre: 'Joao',
      email: 'joao@example.com',
      passwordHash,
      roles: ['prestador'],
      idiomas: ['portugués'],
      habilidades: ['pc'],
      perfilPrestador: {
        estado: 'activo',
        zonasCobertura: ['Chapinero'],
        modalidades: ['domicilio', 'remoto'],
        servicios: [{ _id: servicioPc._id, tarifa: 50000, unidad: 'servicio' }],
        calificacion: { promedio: 4.8, total: 5 },
      },
    },
    {
      nombre: 'Marta',
      email: 'marta@example.com',
      passwordHash,
      roles: ['prestador'],
      perfilPrestador: {
        estado: 'activo',
        zonasCobertura: ['Usaquén'],
        modalidades: ['domicilio'],
        servicios: [{ _id: servicioCocina._id, tarifa: 30000, unidad: 'hora' }],
        calificacion: { promedio: 4.5, total: 2 },
      },
    },
  ]);

  await Disponibilidad.create([
    {
      prestador: joao._id,
      servicio: servicioPc._id,
      fecha: dia(1),
      horaInicio: '09:00',
      horaFin: '12:00',
      modalidad: 'domicilio',
      zona: 'Chapinero',
    },
    {
      prestador: joao._id,
      servicio: servicioPc._id,
      fecha: dia(2),
      horaInicio: '14:00',
      horaFin: '17:00',
      modalidad: 'remoto',
    },
    {
      prestador: marta._id,
      servicio: servicioCocina._id,
      fecha: dia(1),
      horaInicio: '08:00',
      horaFin: '10:00',
      modalidad: 'domicilio',
      zona: 'Usaquén',
    },
  ]);

  const snapshotPc = {
    nombreCliente: 'Ana',
    nombrePrestador: 'Joao',
    nombreServicio: 'Reparación de PC',
    categoria: 'Electrónica',
    modalidad: 'domicilio',
    zona: 'Chapinero',
  };
  const snapshotCocina = {
    nombreCliente: 'Ana',
    nombrePrestador: 'Marta',
    nombreServicio: 'Clase de cocina',
    categoria: 'Hogar',
    modalidad: 'domicilio',
    zona: 'Usaquén',
  };

  await Orden.create([
    {
      cliente: ana._id,
      servicio: servicioPc._id,
      prestador: joao._id,
      descripcion: 'Orden pagada y calificada',
      estado: 'calificada',
      snapshot: snapshotPc,
      factura: {
        valorBase: 5000,
        valorTotal: 6000,
        comision: { porcentaje: 10, valor: 600 },
        valorNeto: 5400,
        pago: { fecha: new Date('2026-12-01T21:40:00Z') },
        reembolsos: [{ monto: 1000, fecha: new Date('2026-12-04T11:00:00Z') }],
      },
      historialEstados: [
        evento('finalizada', new Date('2026-12-01T21:20:00Z')),
        evento('pagada', new Date('2026-12-01T21:40:00Z')),
        evento('calificada', new Date('2026-12-02T09:00:00Z')),
      ],
    },
    {
      cliente: ana._id,
      servicio: servicioPc._id,
      prestador: joao._id,
      descripcion: 'Orden pagada',
      estado: 'pagada',
      snapshot: snapshotPc,
      factura: {
        valorBase: 3000,
        valorTotal: 3000,
        comision: { porcentaje: 10, valor: 300 },
        valorNeto: 2700,
        pago: { fecha: new Date('2026-12-05T16:00:00Z') },
        reembolsos: [],
      },
      historialEstados: [
        evento('finalizada', new Date('2026-12-05T15:50:00Z')),
        evento('pagada', new Date('2026-12-05T16:00:00Z')),
      ],
    },
    {
      cliente: ana._id,
      servicio: servicioCocina._id,
      prestador: marta._id,
      descripcion: 'Orden pagada de cocina',
      estado: 'pagada',
      snapshot: snapshotCocina,
      factura: {
        valorBase: 1000,
        valorTotal: 1000,
        comision: { porcentaje: 10, valor: 100 },
        valorNeto: 900,
        pago: { fecha: new Date('2026-12-06T16:00:00Z') },
        reembolsos: [],
      },
      historialEstados: [evento('finalizada', new Date('2026-12-06T15:50:00Z'))],
    },
    {
      // Demanda sin cupo: cocina en una zona que Marta no cubre.
      cliente: ana._id,
      servicio: servicioCocina._id,
      descripcion: 'Solicitud en Suba',
      estado: 'solicitada',
      snapshot: {
        nombreCliente: 'Ana',
        nombreServicio: 'Clase de cocina',
        categoria: 'Hogar',
        modalidad: 'domicilio',
        zona: 'Suba',
      },
    },
    {
      // Demanda con cupo: PC en Chapinero.
      cliente: ana._id,
      servicio: servicioPc._id,
      descripcion: 'Solicitud en Chapinero',
      estado: 'solicitada',
      snapshot: snapshotPc,
    },
  ]);

  tokenAdmin = await login(admin.email);
  tokenCliente = await login(ana.email);
});

test('los reportes de negocio exigen rol admin', async () => {
  const rutas = [
    '/api/reportes/cobertura',
    '/api/reportes/ingresos',
    '/api/reportes/servicios-mas-contratados?desde=2026-12-01&hasta=2026-12-31',
    '/api/reportes/prestadores-tarifas',
    `/api/reportes/disponibilidad/${servicioPc._id}`,
    '/api/reportes/caracterizacion',
  ];

  for (const ruta of rutas) {
    const sinToken = await request(app).get(ruta);
    assert.equal(sinToken.status, 401, `${ruta} sin token`);

    const comoCliente = await request(app).get(ruta).set(bearer(tokenCliente));
    assert.equal(comoCliente.status, 403, `${ruta} como cliente`);
  }
});

test('cobertura: cupos por servicio/zona y demanda sin oferta', async () => {
  const res = await request(app)
    .get('/api/reportes/cobertura?dias=7')
    .set(bearer(tokenAdmin));

  assert.equal(res.status, 200, JSON.stringify(res.body));
  const pc = res.body.oferta.find((fila) => String(fila.servicio) === String(servicioPc._id));
  assert.ok(pc, 'debe aparecer la oferta de PC');
  assert.equal(pc.servicioNombre, 'Reparación de PC');
  assert.equal(pc.zona, 'Chapinero');
  assert.equal(pc.prestadores, 1);
  assert.equal(pc.cupos, 1);

  const cocina = res.body.oferta.find((fila) => String(fila.servicio) === String(servicioCocina._id));
  assert.equal(cocina.zona, 'Usaquén');
  assert.equal(cocina.cupos, 1);

  const sinOferta = res.body.demandaSinOferta;
  assert.ok(sinOferta.some((fila) => fila.zona === 'Suba' && fila.solicitudes === 1));
  assert.ok(!sinOferta.some((fila) => fila.zona === 'Chapinero'));

  const invalido = await request(app)
    .get('/api/reportes/cobertura?dias=0')
    .set(bearer(tokenAdmin));
  assert.equal(invalido.status, 400);
});

test('ingresos: agrupa y descuenta reembolsos parciales', async () => {
  const res = await request(app).get('/api/reportes/ingresos').set(bearer(tokenAdmin));
  assert.equal(res.status, 200, JSON.stringify(res.body));

  const pc = res.body.find((fila) => fila.categoria === 'Electrónica');
  assert.ok(pc);
  assert.equal(pc.mes, '2026-12');
  assert.equal(pc.ordenes, 2);
  assert.equal(pc.facturacion, 9000);
  assert.equal(pc.comision, 900);
  assert.equal(pc.reembolsos, 1000);
  assert.equal(pc.neto, 7100); // (5400 - 1000) + 2700
  assert.equal(pc.ticketPromedio, 4500);

  const cocina = res.body.find((fila) => fila.categoria === 'Hogar');
  assert.equal(cocina.neto, 900);

  const filtrado = await request(app)
    .get('/api/reportes/ingresos?categoria=Electrónica&desde=2026-12-05&hasta=2026-12-05')
    .set(bearer(tokenAdmin));
  assert.equal(filtrado.status, 200);
  assert.equal(filtrado.body.length, 1);
  assert.equal(filtrado.body[0].ordenes, 1);
  assert.equal(filtrado.body[0].facturacion, 3000);
});

test('servicios-mas-contratados: exige fechas y ordena por número de órdenes', async () => {
  const res = await request(app)
    .get('/api/reportes/servicios-mas-contratados?desde=2026-12-01&hasta=2026-12-31')
    .set(bearer(tokenAdmin));

  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.length, 2);
  assert.equal(String(res.body[0].servicio), String(servicioPc._id));
  assert.equal(res.body[0].ordenes, 2);
  assert.equal(res.body[0].ingreso, 9000);
  assert.equal(String(res.body[1].servicio), String(servicioCocina._id));
  assert.equal(res.body[1].ordenes, 1);

  const sinFechas = await request(app)
    .get('/api/reportes/servicios-mas-contratados')
    .set(bearer(tokenAdmin));
  assert.equal(sinFechas.status, 400);

  const rangoInvalido = await request(app)
    .get('/api/reportes/servicios-mas-contratados?desde=2026-12-31&hasta=2026-12-01')
    .set(bearer(tokenAdmin));
  assert.equal(rangoInvalido.status, 400);
});

test('prestadores-tarifas: devuelve servicios, tarifas y zonas', async () => {
  const res = await request(app)
    .get('/api/reportes/prestadores-tarifas')
    .set(bearer(tokenAdmin));

  assert.equal(res.status, 200, JSON.stringify(res.body));
  const joao = res.body.find((prestador) => prestador.nombre === 'Joao');
  assert.ok(joao);
  assert.deepEqual(joao.zonas, ['Chapinero']);
  assert.equal(joao.servicios.length, 1);
  assert.equal(joao.servicios[0].nombre, 'Reparación de PC');
  assert.equal(joao.servicios[0].tarifa, 50000);
  assert.equal(joao.servicios[0].unidad, 'servicio');
});

test('disponibilidad por zona: agrupa presenciales y remotas', async () => {
  const res = await request(app)
    .get(`/api/reportes/disponibilidad/${servicioPc._id}`)
    .set(bearer(tokenAdmin));

  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.servicio.nombre, 'Reparación de PC');
  assert.equal(res.body.zonas.Chapinero.length, 1);
  assert.equal(res.body.zonas.Chapinero[0].desde, '09:00');
  assert.equal(res.body.zonas.remoto.length, 1);
  assert.equal(res.body.zonas.remoto[0].desde, '14:00');

  const invalido = await request(app)
    .get('/api/reportes/disponibilidad/no-es-un-id')
    .set(bearer(tokenAdmin));
  assert.equal(invalido.status, 400);

  const inexistente = await request(app)
    .get(`/api/reportes/disponibilidad/${new mongoose.Types.ObjectId()}`)
    .set(bearer(tokenAdmin));
  assert.equal(inexistente.status, 404);
});

test('caracterizacion: filtra por idioma, habilidad y ciudad y cruza etiquetas', async () => {
  const query = new URLSearchParams({ idioma: 'portugués', habilidad: 'cocina', ciudad: 'Cali' });
  const res = await request(app)
    .get('/api/reportes/caracterizacion?' + query)
    .set(bearer(tokenAdmin));

  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.total, 1);
  assert.equal(res.body.usuarios[0].nombre, 'Ana');
  assert.ok(res.body.usuarios[0].posibles.some((servicio) => servicio.nombre === 'Clase de cocina'));

  const porHabilidad = await request(app)
    .get('/api/reportes/caracterizacion?habilidad=pc')
    .set(bearer(tokenAdmin));
  assert.equal(porHabilidad.body.total, 1);
  assert.equal(porHabilidad.body.usuarios[0].nombre, 'Joao');
  assert.ok(porHabilidad.body.usuarios[0].posibles.some((servicio) => servicio.nombre === 'Reparación de PC'));
});
