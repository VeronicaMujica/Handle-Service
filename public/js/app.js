// ---------- Utilidades ----------
const $ = (sel) => document.querySelector(sel);
const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dinero = (n) => '$' + Number(n || 0).toLocaleString('es-CO');
const fecha = (d) => (d ? new Date(d).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const hoyISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Las franjas guardan la fecha a medianoche UTC: se muestra sin convertir a la zona local.
const dia = (d) => new Date(d).toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const lista = (texto) => String(texto || '').split(',').map((t) => t.trim()).filter(Boolean);

const sesion = {
  token: localStorage.getItem('handleToken') || null,
  usuario: (() => {
    try { return JSON.parse(localStorage.getItem('handleSesion') || 'null'); }
    catch { return null; }
  })(),
};

async function api(ruta, metodo = 'GET', cuerpo) {
  const headers = {};
  if (cuerpo !== undefined) headers['Content-Type'] = 'application/json';
  if (sesion.token) headers.Authorization = 'Bearer ' + sesion.token;
  const res = await fetch('/api' + ruta, {
    method: metodo,
    headers,
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  if (res.status === 204) return null;
  const datos = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && sesion.token && !ruta.startsWith('/auth/')) cerrarSesion(false);
    const detalle = datos.detalles ? ': ' + datos.detalles.join('; ') : '';
    throw new Error((datos.error || 'Error ' + res.status) + detalle);
  }
  return datos;
}

const ALIAS_ROLES = { usuario: 'cliente', admin: 'administrador' };
function rolesSesion() {
  const u = sesion.usuario;
  if (!u) return [];
  const base = Array.isArray(u.roles) && u.roles.length ? u.roles : [u.rol];
  return [...new Set(base.map((r) => ALIAS_ROLES[r] || r).filter(Boolean))];
}
const esAdmin = () => rolesSesion().includes('administrador');
const esPrestador = () => rolesSesion().includes('prestador');
const esCliente = () => rolesSesion().includes('cliente');
const rolVisible = () => esAdmin() ? 'admin' : esPrestador() ? 'prestador' : 'usuario';

function aplicarSesion() {
  document.body.dataset.sesion = sesion.usuario ? '1' : '0';
  document.body.dataset.rol = rolVisible();
  $('#sesion').textContent = sesion.usuario
    ? `${sesion.usuario.nombre} · ${{ usuario: 'cliente' }[rolVisible()] || rolVisible()}`
    : '';
  $('#sesionBoton').textContent = sesion.usuario ? 'Salir' : 'Ingresar';
  document.querySelectorAll('[data-rol-permitido]').forEach((el) => {
    const permitidos = el.dataset.rolPermitido.split(' ').map((r) => ALIAS_ROLES[r] || r);
    el.hidden = !sesion.usuario || !permitidos.some((r) => rolesSesion().includes(r));
  });
}

function guardarSesion(datos) {
  sesion.token = datos.token;
  sesion.usuario = datos.usuario;
  localStorage.setItem('handleToken', datos.token);
  localStorage.setItem('handleSesion', JSON.stringify(datos.usuario));
  aplicarSesion();
}

function cerrarSesion(avisar = true) {
  sesion.token = null;
  sesion.usuario = null;
  localStorage.removeItem('handleToken');
  localStorage.removeItem('handleSesion');
  aplicarSesion();
  pintar();
  if (avisar) aviso('Sesión cerrada');
}

function abrirSesion(modo = 'login') {
  const registro = modo === 'registro';
  $('#modal').innerHTML = `
    <button class="cerrar" data-cerrar type="button">×</button>
    <h2>${registro ? 'Crear cuenta' : 'Iniciar sesión'}</h2>
    <form id="formSesion" class="formulario" data-modo="${modo}">
      ${registro ? `<div class="campo ancho"><label>Rol</label><select name="rol">
        <option value="usuario">Cliente</option><option value="prestador">Prestador de servicio</option>
      </select></div><div class="campo ancho"><label>Nombre</label><input name="nombre" required></div>` : ''}
      <div class="campo ancho"><label>Email</label><input name="email" type="email" required></div>
      <div class="campo ancho"><label>Contraseña</label><input name="password" type="password" required minlength="8"></div>
      <div class="acciones"><button class="boton oscuro">${registro ? 'Registrarme' : 'Ingresar'}</button></div>
    </form>
    <p class="meta" style="margin-top:14px">${registro ? '¿Ya tienes cuenta?' : '¿No tienes cuenta?'}
      <button class="enlace" data-accion="${registro ? 'modo-login' : 'modo-registro'}">${registro ? 'Inicia sesión' : 'Regístrate'}</button></p>
    ${registro ? '' : '<p class="meta" style="margin-top:6px">Prueba: ana.gomez@example.com / ana12345</p>'}`;
  $('#modal').showModal();
}

async function enviarSesion(form) {
  const datos = Object.fromEntries(new FormData(form));
  const ruta = form.dataset.modo === 'registro' ? '/auth/registro' : '/auth/login';
  try {
    const res = await api(ruta, 'POST', datos);
    guardarSesion(res);
    $('#modal').close();
    aviso(`Bienvenido, ${res.usuario.nombre}`);
    await cargarTodo();
  } catch (error) {
    aviso(error.message, true);
  }
}

function aviso(texto, esError) {
  const el = document.createElement('div');
  el.className = 'aviso' + (esError ? ' error' : '');
  el.textContent = texto;
  $('#avisos').append(el);
  setTimeout(() => el.remove(), esError ? 6000 : 3000);
}

async function ejecutar(accion, mensajeOk) {
  try {
    await accion();
    if (mensajeOk) aviso(mensajeOk);
    await cargarTodo();
    return true;
  } catch (error) {
    aviso(error.message, true);
    return false;
  }
}

// ---------- Estado ----------
const estado = { categorias: [], servicios: [], prestadores: [], usuarios: [], ordenes: [], disponibilidad: [] };
const filtros = { q: '', inusual: false, modalidad: '', categoriaId: '' };
let resultados = []; // servicios que devuelve la busqueda

const TRANSICIONES = {
  solicitada: ['cotizada', 'asignada', 'aceptada', 'cancelada'],
  cotizada: ['asignada', 'aceptada', 'cancelada'],
  asignada: ['agendada', 'cancelada'],
  aceptada: ['agendada', 'cancelada'],
  agendada: ['en_ejecucion', 'cancelada'],
  en_ejecucion: ['finalizada', 'en_reclamo'],
  finalizada: ['pagada', 'en_reclamo'],
  pagada: ['calificada', 'en_reclamo'],
  calificada: [],
  cancelada: [],
  en_reclamo: ['finalizada', 'cancelada'],
};
const COLOR_ESTADO = {
  solicitada: 'ambar', cotizada: 'ambar', asignada: 'azul', aceptada: 'azul', agendada: 'azul', en_ejecucion: 'azul',
  finalizada: 'verde', pagada: 'verde', calificada: 'verde', cancelada: 'rojo', en_reclamo: 'rojo',
  verificado: 'verde', activo: 'verde', pendiente: 'ambar', suspendido: 'rojo', bloqueada: 'ambar', confirmada: 'verde',
};
const textoEstado = (e) => String(e).replace('_', ' ');
const ACCION = {
  cotizada: 'Enviar cotización', asignada: 'Aceptar y asignar prestador', aceptada: 'Aceptar y asignar prestador', agendada: 'Agendar fecha',
  en_ejecucion: 'Iniciar servicio', finalizada: 'Marcar como finalizado', pagada: 'Registrar pago',
  calificada: 'Marcar como calificada', cancelada: 'Cancelar', en_reclamo: 'Abrir reclamo',
};
const SIGUIENTE = {
  solicitada: 'un prestador envía su cotización.',
  cotizada: 'el cliente acepta la cotización y se asigna el prestador.',
  asignada: 'cliente y prestador acuerdan la fecha.',
  aceptada: 'cliente y prestador acuerdan la fecha.',
  agendada: 'el prestador inicia el servicio el día acordado.',
  en_ejecucion: 'el prestador marca el servicio como finalizado.',
  finalizada: 'el cliente paga el servicio.',
  pagada: 'el cliente califica al prestador.',
  en_reclamo: 'se resuelve el reclamo.',
};
const chipEstado = (e) => `<span class="estado ${COLOR_ESTADO[e] || ''}">${esc(textoEstado(e))}</span>`;

const porId = (coleccion, id) => estado[coleccion].find((x) => x._id === String(id?._id || id));
const nombreDe = (coleccion, id, respaldo) => porId(coleccion, id)?.nombre || respaldo || '(eliminado)';

function ofertasDe(servicioId) {
  return estado.prestadores
    .map((p) => ({ prestador: p, oferta: p.serviciosOfrecidos.find((s) => s.servicioId === servicioId) }))
    .filter((x) => x.oferta)
    .sort((a, b) => a.oferta.tarifaBase - b.oferta.tarifaBase);
}

async function cargarTodo() {
  const [categorias, servicios, prestadores, usuarios, ordenes, disponibilidad] = await Promise.all([
    api('/categorias'), api('/servicios'), api('/prestadores'), sesion.token ? api('/usuarios').catch(() => []) : [],
    sesion.token ? api('/ordenes').catch(() => []) : [],
    api('/disponibilidad?desde=' + hoyISO()).catch(() => []),
  ]);
  Object.assign(estado, { categorias, servicios, prestadores, usuarios, ordenes, disponibilidad });
  reportes.datos = {}; // los reportes se recalculan con los datos recién cargados
  await buscar(false);
  pintar();
}

async function buscar(repintar = true) {
  const p = new URLSearchParams();
  if (filtros.q) p.set('q', filtros.q);
  if (filtros.inusual) p.set('inusual', 'true');
  if (filtros.modalidad) p.set('modalidad', filtros.modalidad);
  if (filtros.categoriaId) p.set('categoriaId', filtros.categoriaId);
  resultados = await api('/servicios?' + p);
  if (repintar) pintar();
}

// ---------- Formularios ----------
function campoHTML(c) {
  const req = c.requerido ? 'required' : '';
  const v = c.valor ?? '';
  let control;
  if (c.tipo === 'textarea') {
    control = `<textarea name="${c.nombre}" ${req}>${esc(v)}</textarea>`;
  } else if (c.tipo === 'select') {
    control = `<select name="${c.nombre}" ${req}>${c.opciones
      .map(([valor, texto]) => `<option value="${esc(valor)}" ${String(valor) === String(v) ? 'selected' : ''}>${esc(texto)}</option>`)
      .join('')}</select>`;
  } else if (c.tipo === 'multiple') {
    control = `<div class="opciones">${c.opciones
      .map(([valor, texto]) => `<label><input type="checkbox" name="${c.nombre}" value="${esc(valor)}" ${(v || []).includes(valor) ? 'checked' : ''}>${esc(texto)}</label>`)
      .join('')}</div>`;
  } else if (c.tipo === 'imagen') {
    control = `<div class="subir-imagen">
      <img class="vista-previa" src="${esc(v)}" alt="" ${v ? '' : 'hidden'}>
      <div><input type="file" accept="image/*" data-subir aria-label="Elegir foto">
      <input type="text" name="${c.nombre}" value="${esc(v)}" placeholder="…o pega el enlace de una imagen"></div>
    </div>`;
  } else if (c.tipo === 'casilla') {
    control = `<div class="opciones"><label><input type="checkbox" name="${c.nombre}" ${v ? 'checked' : ''}>${esc(c.ayuda || 'Sí')}</label></div>`;
  } else {
    const sugerencias = c.sugerencias
      ? `<datalist id="lista-${c.nombre}">${c.sugerencias.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>`
      : '';
    control = `<input type="${c.tipo || 'text'}" name="${c.nombre}" value="${esc(v)}" ${req} ${c.tipo === 'number' ? 'min="0" step="any"' : ''} ${c.sugerencias ? `list="lista-${c.nombre}" autocomplete="off"` : ''} placeholder="${esc(c.ayuda || '')}">${sugerencias}`;
  }
  return `<label class="campo ${c.ancho ? 'ancho' : ''}"><span>${esc(c.etiqueta)}${c.requerido ? ' *' : ''}</span>${control}</label>`;
}

function leerFormulario(form, campos) {
  const datos = {};
  for (const c of campos) {
    if (c.tipo === 'multiple') datos[c.nombre] = [...form.querySelectorAll(`[name="${c.nombre}"]:checked`)].map((i) => i.value);
    else if (c.tipo === 'casilla') datos[c.nombre] = form.elements[c.nombre].checked;
    else if (c.tipo === 'number') datos[c.nombre] = form.elements[c.nombre].value === '' ? undefined : Number(form.elements[c.nombre].value);
    else datos[c.nombre] = form.elements[c.nombre].value.trim();
  }
  return datos;
}

function formularioHTML(campos, textoBoton, conCancelar) {
  return `<form class="formulario">${campos.map(campoHTML).join('')}
    <div class="acciones">
      ${conCancelar ? '<button type="button" class="boton" data-cerrar>Cancelar</button>' : ''}
      <button class="boton oscuro">${esc(textoBoton)}</button>
    </div></form>`;
}

function abrirFormulario(titulo, campos, textoBoton, alEnviar, htmlPrevio = '') {
  const modal = $('#modal');
  modal.innerHTML = `<button type="button" class="cerrar" data-cerrar aria-label="Cerrar">×</button><h2>${esc(titulo)}</h2>${htmlPrevio}${formularioHTML(campos, textoBoton, true)}`;
  modal.querySelector('form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const form = ev.target;
    // Evita enviar dos veces (doble clic o Enter + clic) mientras se procesa.
    if (form.dataset.enviando) return;
    form.dataset.enviando = '1';
    const boton = form.querySelector('.acciones .oscuro');
    if (boton) boton.disabled = true;
    try {
      if (await alEnviar(leerFormulario(form, campos))) modal.close();
    } finally {
      delete form.dataset.enviando;
      if (boton) boton.disabled = false;
    }
  });
  modal.showModal();
  modal.querySelector('form input, form select, form textarea')?.focus();
}

function abrirModal(html) {
  const modal = $('#modal');
  modal.innerHTML = '<button type="button" class="cerrar" data-cerrar aria-label="Cerrar">×</button>' + html;
  modal.showModal();
}

// ---------- Fotos ----------
function reducirImagen(archivo, maximo = 900) {
  return new Promise((resolver, rechazar) => {
    const img = new Image();
    img.onload = () => {
      const escala = Math.min(1, maximo / Math.max(img.width, img.height));
      const lienzo = document.createElement('canvas');
      lienzo.width = Math.round(img.width * escala);
      lienzo.height = Math.round(img.height * escala);
      lienzo.getContext('2d').drawImage(img, 0, 0, lienzo.width, lienzo.height);
      URL.revokeObjectURL(img.src);
      resolver(lienzo.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => rechazar(new Error('el archivo no es una imagen válida'));
    img.src = URL.createObjectURL(archivo);
  });
}

function mostrarVistaPrevia(caja, url) {
  const img = caja.querySelector('.vista-previa');
  img.hidden = !url;
  if (url) img.src = url;
}

async function subirImagen(input) {
  const archivo = input.files[0];
  if (!archivo) return;
  const caja = input.closest('.subir-imagen');
  try {
    const { url } = await api('/imagenes', 'POST', { dataUrl: await reducirImagen(archivo) });
    caja.querySelector('input[type=text]').value = url;
    mostrarVistaPrevia(caja, url);
  } catch (error) {
    input.value = '';
    aviso('No se pudo subir la foto: ' + error.message, true);
  }
}

// ---------- Campos reutilizables ----------
const MODALIDADES = [['domicilio', 'A domicilio'], ['remoto', 'Remoto'], ['local', 'En un lugar']];
const opcionesServicio = () => estado.servicios.map((s) => [s._id, s.nombre]);

const camposServicio = (s = {}) => [
  { nombre: 'nombre', etiqueta: 'Título del servicio', requerido: true, ancho: true, valor: s.nombre, ayuda: 'Ej: Paseo iguanas los fines de semana' },
  { nombre: 'descripcion', etiqueta: 'Descripción', tipo: 'textarea', requerido: true, ancho: true, valor: s.descripcion },
  { nombre: 'imagen', etiqueta: 'Foto (opcional)', tipo: 'imagen', ancho: true, valor: s.imagen },
  { nombre: 'categoria', etiqueta: 'Categoría (elige una o escribe una nueva)', requerido: true, sugerencias: estado.categorias.map((c) => c.nombre), valor: s.categoria || s.categoriaId?.nombre, ayuda: 'Ej: Mascotas' },
  { nombre: 'etiquetas', etiqueta: 'Etiquetas (separadas por coma)', valor: (s.etiquetas || []).join(', '), ayuda: 'funeral, llorar, velorio' },
  { nombre: 'modalidades', etiqueta: 'Modalidad', tipo: 'multiple', opciones: MODALIDADES, valor: s.modalidades || ['domicilio'], ancho: true },
  { nombre: 'inusual', etiqueta: 'Tipo de servicio', tipo: 'casilla', valor: s.inusual ?? s.esInusual, ayuda: 'Es un servicio poco común', ancho: true },
];
const datosServicio = (d) => ({ ...d, etiquetas: lista(d.etiquetas) });

const camposPrestador = (p = {}) => {
  // Un cliente aplica con su propia cuenta (datos precargados); el admin registra a otra persona.
  const datos = { ...(sesion.usuario && !esAdmin() ? sesion.usuario : {}), ...p };
  return [
    { nombre: 'nombre', etiqueta: 'Nombre', requerido: true, valor: datos.nombre },
    { nombre: 'email', etiqueta: 'Correo', tipo: 'email', requerido: true, valor: datos.email },
    { nombre: 'telefono', etiqueta: 'Teléfono', valor: datos.telefono },
    { nombre: 'ciudad', etiqueta: 'Ciudad', valor: datos.ciudad },
    { nombre: 'zonas', etiqueta: 'Zonas que cubre (separadas por coma)', valor: (datos.zonas || []).join(', '), ancho: true, ayuda: 'Chapinero, Usaquén' },
    { nombre: 'descripcion', etiqueta: 'Presentación', tipo: 'textarea', valor: datos.descripcion, ancho: true },
  ];
};

const camposUsuario = (u = {}) => [
  { nombre: 'nombre', etiqueta: 'Nombre', requerido: true, valor: u.nombre },
  { nombre: 'email', etiqueta: 'Correo', tipo: 'email', requerido: true, valor: u.email },
  { nombre: 'telefono', etiqueta: 'Teléfono', valor: u.telefono },
  { nombre: 'ciudad', etiqueta: 'Ciudad', valor: u.ciudad },
];

const camposCategoria = (c = {}) => [
  { nombre: 'nombre', etiqueta: 'Nombre', requerido: true, valor: c.nombre },
  { nombre: 'descripcion', etiqueta: 'Descripción', valor: c.descripcion },
];

// ---------- Vista: Explorar ----------
function tarjetaServicio(s) {
  const mejor = ofertasDe(s._id)[0]?.oferta;
  return `<article class="tarjeta">
    <div class="tarjeta-foto">
      ${s.imagen ? `<img src="${esc(s.imagen)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
      ${(s.inusual ?? s.esInusual) ? '<span class="sello-foto">Poco común</span>' : ''}
    </div>
    <div class="tarjeta-cuerpo">
    <div class="sobretitulo"><span>${esc(s.categoria || s.categoriaId?.nombre || 'Sin categoría')}</span></div>
    <h3>${esc(s.nombre)}</h3>
    <p class="resumen">${esc(s.descripcion)}</p>
    <div class="etiquetas">${s.etiquetas.slice(0, 3).map((e) => `<span>${esc(e)}</span>`).join('')}</div>
    <div class="tarjeta-pie">
      <span class="precio">${mejor ? `${dinero(mejor.tarifaBase)} <small>/ ${esc(mejor.unidad)}</small>` : '<small>Sin ofertas aún</small>'}</span>
      <button class="boton mini" data-accion="ver-servicio" data-id="${s._id}">Ver</button>
    </div>
  </div></article>`;
}

function vistaExplorar() {
  const chip = (texto, activo, accion, valor = '') =>
    `<button class="chip ${activo ? 'activo' : ''}" data-accion="${accion}" data-valor="${valor}">${texto}</button>`;
  const sinFiltros = !filtros.inusual && !filtros.modalidad && !filtros.categoriaId && !filtros.q;
  const conServicios = estado.categorias.filter((c) => estado.servicios.some((s) => s.categoriaId?._id === c._id));
  return `
  <section class="portada">
    <h1>¿Necesitas algo raro?<br>Alguien sabe hacerlo.</h1>
    <p>Escribe lo que necesitas, abre un servicio y solicítalo.</p>
    <form class="buscador" id="formBuscar">
      <input name="q" value="${esc(filtros.q)}" placeholder="funeral, portugués, luces…" aria-label="Qué necesitas">
      <button class="boton naranja">Buscar</button>
    </form>
  </section>

  <div class="barra-filtros">
    <div class="filtros">
      ${chip('Todos', sinFiltros, 'limpiar-filtros')}
      ${chip('Poco comunes', filtros.inusual, 'filtro-inusual')}
      ${conServicios.map((c) => chip(esc(c.nombre), filtros.categoriaId === c._id, 'filtro-categoria', c._id)).join('')}
      <select id="filtroModalidad" aria-label="Modalidad">
        <option value="">Cualquier modalidad</option>
        ${MODALIDADES.map(([v, t]) => `<option value="${v}" ${filtros.modalidad === v ? 'selected' : ''}>${t}</option>`).join('')}
      </select>
    </div>
    <span class="conteo">${resultados.length} servicio${resultados.length === 1 ? '' : 's'}${filtros.q ? ` para “${esc(filtros.q)}”` : ''}</span>
  </div>
  ${resultados.length
    ? `<div class="rejilla">${resultados.map(tarjetaServicio).join('')}</div>`
    : estado.servicios.length
      ? '<div class="vacio">No hay servicios que coincidan. La búsqueda usa palabras completas: prueba con otra palabra o quita filtros.</div>'
      : '<div class="vacio">Todavía no hay servicios publicados.<br><a class="boton oscuro" href="#publicar">Publicar el primero</a></div>'}`;
}

function verServicio(id) {
  const s = estado.servicios.find((x) => x._id === id);
  const ofertas = ofertasDe(id);
  const propio = sesion.usuario && (esAdmin() ||
    (esPrestador() && String(s.creadoPor || '') === sesion.usuario.id));
  const puedeSolicitar = sesion.usuario && (esCliente() || esAdmin());
  abrirModal(`
    <h2>${esc(s.nombre)}</h2>
    <p class="meta">${esc(s.categoria || s.categoriaId?.nombre || '')} · ${s.modalidades.map((m) => MODALIDADES.find(([v]) => v === m)?.[1]).join(', ')}</p>
    ${s.imagen ? `<img class="foto-detalle" src="${esc(s.imagen)}" alt="" onerror="this.remove()">` : ''}
    <p>${esc(s.descripcion)}</p>
    <div class="etiquetas">${s.etiquetas.map((e) => `<span>${esc(e)}</span>`).join('')}</div>
    <h3>Quién lo ofrece</h3>
    ${ofertas.length
      ? `<table>${ofertas.map(({ prestador: p, oferta: o }) => `<tr>
          <td><b>${esc(p.nombre)}</b><div class="meta">${esc(p.zonas.join(', '))}</div></td>
          <td class="derecha"><b>${dinero(o.tarifaBase)}</b> <span class="meta">/ ${esc(o.unidad)}</span></td></tr>`).join('')}</table>`
      : '<p class="meta">Todavía ningún prestador ofrece este servicio.</p>'}
    <div class="acciones" style="display:flex;align-items:center;margin-top:24px">
      ${propio ? `<button class="enlace peligro" data-accion="eliminar-servicio" data-id="${id}" style="margin-right:auto">Eliminar</button>
      <button class="boton" data-accion="editar-servicio" data-id="${id}">Editar</button>` : '<span style="margin-right:auto"></span>'}
      <button class="boton" data-accion="horarios-libres" data-id="${id}">Ver horarios libres</button>
      ${puedeSolicitar
        ? `<button class="boton oscuro" autofocus data-accion="solicitar" data-id="${id}">Solicitar</button>`
        : sesion.usuario
          ? (esPrestador()
            ? `<button class="boton oscuro" data-accion="ser-cliente" data-id="${id}" title="Tu cuenta podrá contratar servicios sin dejar de ser prestador">Usar también como cliente</button>`
            : '<span class="meta">Solo las cuentas de cliente pueden solicitar servicios</span>')
          : '<button class="boton oscuro" autofocus data-accion="abrir-sesion">Ingresar para solicitar</button>'}
    </div>`);
}

// Un prestador suma el rol de cliente a su cuenta (sin dejar de ser prestador).
async function usarComoCliente(idServicio) {
  const ok = await ejecutar(async () => guardarSesion(await api('/auth/ser-cliente', 'POST')), 'Listo: ahora también puedes contratar servicios');
  if (ok && idServicio) verServicio(idServicio);
}

function solicitarServicio(id) {
  if (!sesion.usuario || !(esCliente() || esAdmin())) {
    return aviso('Ingresa como cliente para solicitar servicios', true);
  }
  const clienteId = sesion.usuario.id;
  if (!clienteId) return aviso('No se pudo identificar al cliente de la sesión', true);
  const s = estado.servicios.find((x) => x._id === id);
  const campos = [
    { nombre: 'descripcion', etiqueta: '¿Qué necesitas exactamente?', tipo: 'textarea', requerido: true, ancho: true },
    { nombre: 'modalidad', etiqueta: 'Modalidad', tipo: 'select', opciones: MODALIDADES.filter(([v]) => s.modalidades.includes(v)) },
    { nombre: 'zona', etiqueta: 'Zona o barrio' },
    { nombre: 'direccion', etiqueta: 'Dirección' },
    { nombre: 'fechaProgramada', etiqueta: 'Fecha deseada', tipo: 'datetime-local' },
  ];
  abrirFormulario(`Solicitar: ${s.nombre}`, campos, 'Crear orden', async (d) => {
    const ok = await ejecutar(
      () => api('/ordenes', 'POST', { ...d, fechaProgramada: d.fechaProgramada || undefined, clienteId, servicioId: id }),
      'Orden creada'
    );
    if (ok) location.hash = '#ordenes';
    return ok;
  }, `<p class="meta">Cliente: ${esc(nombreDe('usuarios', clienteId))}</p>`);
}

// ---------- Horarios libres de un servicio ----------
const consultaLibres = { zona: '', modalidad: '', desde: '', hasta: '' };
let franjasLibres = [];

function sumarDias(iso, n) {
  const d = new Date(iso + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function resultadosLibresHTML() {
  if (!franjasLibres.length) return '<p class="vacio">No hay franjas libres con esos filtros. Prueba con otra zona o amplía las fechas.</p>';
  const porDia = new Map();
  for (const f of franjasLibres) porDia.set(f.dia, [...(porDia.get(f.dia) || []), f]);
  return [...porDia].map(([d, franjas]) => `
    <h4 class="subtitulo">${esc(dia(d))}</h4>
    <table class="lista-simple franjas">${franjas.map((f) => `<tr>
      <td><b>${esc(f.horaInicio)}–${esc(f.horaFin)}</b> · ${esc(f.prestador.nombre)}${f.prestador.calificacion?.total ? ` <span class="meta">★ ${Number(f.prestador.calificacion.promedio).toFixed(1)}</span>` : ''}
        <div class="meta">${esc(nombreModalidad(f.modalidad))}${f.zona ? ' · ' + esc(f.zona) : ''}${f.tarifa != null ? ` · ${dinero(f.tarifa)}${f.unidad ? ' / ' + esc(f.unidad) : ''}` : ''}</div></td>
      <td class="derecha"><button class="boton mini oscuro" data-accion="solicitar-franja" data-id="${f._id}">${f.bloqueadaPorMi ? "Continuar" : "Solicitar"}</button></td>
    </tr>`).join('')}</table>`).join('');
}

async function horariosLibres(servicioId) {
  const s = estado.servicios.find((x) => x._id === servicioId);
  if (!consultaLibres.desde || consultaLibres.desde < hoyISO()) {
    consultaLibres.desde = hoyISO();
    consultaLibres.hasta = sumarDias(hoyISO(), 6);
  }
  const zonas = [...new Set(ofertasDe(servicioId).flatMap(({ prestador }) => prestador.zonas || []))].sort();
  const modalidades = MODALIDADES.filter(([v]) => s.modalidades.includes(v));
  abrirModal(`
    <h2>Horarios libres: ${esc(s.nombre)}</h2>
    <form class="formulario" id="formLibres" data-servicio="${servicioId}">
      <label class="campo"><span>Zona</span>
        <input name="zona" list="zonasLibres" value="${esc(consultaLibres.zona)}" placeholder="Todas las zonas" autocomplete="off">
        <datalist id="zonasLibres">${zonas.map((z) => `<option value="${esc(z)}">`).join('')}</datalist></label>
      <label class="campo"><span>Modalidad</span><select name="modalidad">
        <option value="">Cualquiera</option>${modalidades.map(([v, t]) => `<option value="${v}" ${consultaLibres.modalidad === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="campo"><span>Desde *</span><input type="date" name="desde" min="${hoyISO()}" value="${consultaLibres.desde}" required></label>
      <label class="campo"><span>Hasta *</span><input type="date" name="hasta" min="${hoyISO()}" value="${consultaLibres.hasta}" required></label>
      <div class="acciones"><button class="boton oscuro">Buscar horarios</button></div>
    </form>
    <p class="meta">Las franjas remotas aparecen en cualquier zona.</p>
    <div id="resultadosLibres"><p class="meta">Buscando…</p></div>`);

  const form = $('#formLibres');
  const buscarLibres = async () => {
    Object.assign(consultaLibres, {
      zona: form.elements.zona.value.trim(),
      modalidad: form.elements.modalidad.value,
      desde: form.elements.desde.value,
      hasta: form.elements.hasta.value,
    });
    const p = new URLSearchParams({ servicio: servicioId, desde: consultaLibres.desde, hasta: consultaLibres.hasta });
    if (consultaLibres.zona) p.set('zona', consultaLibres.zona);
    if (consultaLibres.modalidad) p.set('modalidad', consultaLibres.modalidad);
    const caja = $('#resultadosLibres');
    try {
      franjasLibres = await api('/disponibilidad/libres?' + p);
      caja.innerHTML = `<p class="meta">${franjasLibres.length} franja${franjasLibres.length === 1 ? '' : 's'} libre${franjasLibres.length === 1 ? '' : 's'}</p>${resultadosLibresHTML()}`;
    } catch (error) {
      franjasLibres = [];
      caja.innerHTML = `<p class="vacio">${esc(error.message)}</p>`;
    }
  };
  form.addEventListener('submit', (ev) => { ev.preventDefault(); buscarLibres(); });
  form.elements.desde.addEventListener('change', () => {
    if (form.elements.hasta.value < form.elements.desde.value) form.elements.hasta.value = form.elements.desde.value;
  });
  await buscarLibres();
}

const reloj = (seg) => `${Math.floor(seg / 60)}:${String(seg % 60).padStart(2, '0')}`;

// Al elegir una franja se bloquea 10 minutos en Redis; la orden se confirma dentro de ese tiempo.
async function solicitarFranja(franjaId) {
  const f = franjasLibres.find((x) => x._id === franjaId);
  if (!f) return;
  if (!sesion.usuario) return abrirSesion();
  if (!(esCliente() || esAdmin())) return aviso('Ingresa como cliente para solicitar servicios', true);

  let bloqueo;
  try {
    bloqueo = await api(`/disponibilidad/${f._id}/bloqueo`, 'POST');
  } catch (error) {
    aviso(error.message, true);
    return horariosLibres(f.servicio._id); // refresca: la franja pudo ser tomada
  }

  const vence = Date.now() + bloqueo.segundosRestantes * 1000;
  let confirmada = false;
  const campos = [
    { nombre: 'descripcion', etiqueta: '¿Qué necesitas exactamente?', tipo: 'textarea', requerido: true, ancho: true },
    { nombre: 'direccion', etiqueta: f.modalidad === 'remoto' ? 'Enlace o datos de contacto' : 'Dirección', ancho: true },
  ];
  const resumen = `
    <div class="franja-apartada">
      <div><b>${esc(dia(f.dia))} · ${esc(f.horaInicio)}–${esc(f.horaFin)}</b>
        <div class="meta">${esc(f.prestador.nombre)} · ${esc(nombreModalidad(f.modalidad))}${f.zona ? ' · ' + esc(f.zona) : ''}${f.tarifa != null ? ' · ' + dinero(f.tarifa) : ''}</div></div>
      <div class="cuenta" id="cuentaRegresiva" aria-live="polite"></div>
    </div>
    <p class="meta">Apartamos este horario para ti mientras confirmas. Al confirmar, la orden queda <b>agendada</b> con este prestador y tarifa. Si no confirmas a tiempo, el horario se libera.</p>`;

  abrirFormulario(`Confirmar: ${f.servicio.nombre}`, campos, 'Confirmar y agendar', async (d) => {
    const ok = await ejecutar(
      () => api('/ordenes', 'POST', { ...d, servicio: f.servicio._id, franja: f._id, clienteId: sesion.usuario.id }),
      'Orden agendada'
    );
    if (ok) {
      confirmada = true;
      location.hash = '#ordenes';
    }
    return ok;
  }, resumen);

  const modal = $('#modal');
  const boton = modal.querySelector('form button:not([type=button])');
  const pintarCuenta = () => {
    const seg = Math.max(0, Math.round((vence - Date.now()) / 1000));
    const caja = $('#cuentaRegresiva');
    if (!caja) return;
    caja.textContent = seg > 0 ? reloj(seg) : 'Expirado';
    caja.classList.toggle('urgente', seg <= 60);
    if (seg === 0 && !boton.disabled) {
      boton.disabled = true;
      caja.title = 'El bloqueo expiró: vuelve a elegir la franja';
      modal.querySelector('.franja-apartada').insertAdjacentHTML('afterend',
        '<p class="pista">Se acabaron los 10 minutos y el horario se liberó. Cierra y vuelve a elegirlo si sigue libre.</p>');
    }
  };
  pintarCuenta();
  const intervalo = setInterval(pintarCuenta, 1000);
  modal.addEventListener('close', () => {
    clearInterval(intervalo);
    // Si el cliente se arrepiente, se suelta el bloqueo para que otros puedan tomar la franja.
    if (!confirmada && Date.now() < vence) api(`/disponibilidad/${f._id}/bloqueo`, 'DELETE').catch(() => {});
  }, { once: true });
}

// ---------- Vista: Publicar ----------
const UNIDADES = [['servicio', 'Servicio completo'], ['hora', 'Hora'], ['dia', 'Día']];
const campoPrestador = () => ({
  nombre: 'prestadorId', etiqueta: 'Prestador', tipo: 'select', requerido: true,
  opciones: (esAdmin()
    ? estado.prestadores
    : estado.prestadores.filter((p) => p._id === sesion.usuario?.id)
  ).map((p) => [p._id, p.nombre]),
  valor: esPrestador() ? sesion.usuario.id : localStorage.getItem('prestadorActual'),
});
const camposOferta = () => [
  { nombre: 'tarifaBase', etiqueta: 'Precio', tipo: 'number', requerido: true },
  { nombre: 'unidad', etiqueta: 'Se cobra por', tipo: 'select', opciones: UNIDADES },
  { nombre: 'experienciaAnios', etiqueta: 'Años de experiencia', tipo: 'number', valor: 0 },
];

function vistaPublicar() {
  const cabecera = `<div class="encabezado"><div><h1>Publicar servicio</h1>
    <p>Tres pasos: quién lo ofrece, qué es y cuánto cuesta.</p></div></div>`;
  if (!sesion.usuario || !(esAdmin() || esPrestador())) {
    return `<section class="pagina estrecha">${cabecera}<div class="vacio">Ingresa como prestador o administrador para publicar.<br>
      <button class="boton oscuro" data-accion="abrir-sesion">Iniciar sesión</button></div></section>`;
  }
  if (!estado.prestadores.length) {
    return `<section class="pagina estrecha">${cabecera}<div class="vacio">Para publicar, primero regístrate como prestador.<br>
      <button class="boton oscuro" data-accion="nuevo-prestador">Registrarme como prestador</button></div></section>`;
  }
  const paso = (n, texto) => `<h2 class="paso-titulo"><span>${n}</span>${texto}</h2>`;
  return `<section class="pagina estrecha">${cabecera}
    <div class="panel" id="panelPublicar"><form class="formulario">
      ${paso(1, '¿Quién lo ofrece?')}
      ${campoHTML(campoPrestador())}
      ${esAdmin() ? '<div class="campo"><span>¿No está en la lista?</span><button type="button" class="boton" data-accion="nuevo-prestador">Registrar nuevo prestador</button></div>' : ''}
      ${paso(2, '¿Qué ofreces?')}
      ${camposServicio().map(campoHTML).join('')}
      ${paso(3, '¿Cuánto cobras?')}
      ${camposOferta().map(campoHTML).join('')}
      <div class="acciones"><button class="boton oscuro">Publicar servicio</button></div>
    </form></div>
  </section>`;
}

async function publicar(form) {
  const campos = [campoPrestador(), ...camposServicio(), ...camposOferta()];
  const { prestadorId, tarifaBase, unidad, experienciaAnios, ...servicio } = leerFormulario(form, campos);
  localStorage.setItem('prestadorActual', prestadorId);
  const ok = await ejecutar(async () => {
    const creado = await api('/servicios', 'POST', datosServicio(servicio));
    const prestador = porId('prestadores', prestadorId);
    await api('/prestadores/' + prestadorId, 'PUT', {
      serviciosOfrecidos: [...prestador.serviciosOfrecidos, { servicioId: creado._id, tarifaBase, unidad, experienciaAnios }],
    });
  }, 'Servicio publicado');
  if (ok) location.hash = '#explorar';
}

// ---------- Vista: Prestadores ----------
// Botón para sumar un prestador, según quién mira: sin sesión se registra, un cliente aplica
// con su propia cuenta y el administrador registra a otros. Un prestador ya lo es: no se muestra.
function botonNuevoPrestador(clase = 'boton oscuro') {
  if (sesion.usuario && esPrestador() && !esAdmin()) return '';
  const texto = !sesion.usuario ? 'Registrarme como prestador' : esAdmin() ? 'Registrar prestador' : 'Aplicar como prestador';
  return `<button type="button" class="${clase}" data-accion="nuevo-prestador">${texto}</button>`;
}

const puedeEditarPrestador = (p) => Boolean(sesion.usuario && (
  esAdmin() || (esPrestador() && sesion.usuario.id === p._id)
));

function vistaPrestadores() {
  const filas = estado.prestadores.map((p) => { const editable = puedeEditarPrestador(p); return `
    <article class="tarjeta"><div class="tarjeta-cuerpo">
      <div class="panel-cabecera" style="margin-bottom:0">
        <div><h3>${esc(p.nombre)}</h3><div class="meta">${esc([p.ciudad, ...p.zonas].filter(Boolean).join(' · '))}</div></div>
        ${chipEstado(p.estado)}
      </div>
      ${p.descripcion ? `<p class="resumen">${esc(p.descripcion)}</p>` : ''}
      ${p.serviciosOfrecidos.length ? `<table class="lista-simple">${p.serviciosOfrecidos.map((o) => `<tr><td>${esc(nombreDe('servicios', o.servicioId, (p.servicios || []).find((x) => x._id === o.servicioId)?.nombre))}${porId('servicios', o.servicioId) ? '' : ' <span class="meta">(retirado)</span>'}</td>
        <td class="derecha"><b>${dinero(o.tarifaBase)}</b> <span class="meta">/ ${esc(o.unidad)}</span></td></tr>`).join('')}</table>` : '<p class="meta">Aún no ofrece servicios.</p>'}
      ${p.certificaciones.length ? `<div class="etiquetas">${p.certificaciones.map((c) => `<span>${esc(c.nombre || c.titulo)}${(c.vigente ?? c.verificada) ? ' ✓' : ''}</span>`).join('')}</div>` : ''}
      ${franjasPrestadorHTML(p, editable)}
      <div class="tarjeta-pie"><div class="fila-botones">
        ${editable ? `<button class="enlace" data-accion="ofrecer" data-id="${p._id}">+ Servicio</button>
        <button class="enlace" data-accion="disponibilidad" data-id="${p._id}">+ Disponibilidad</button>
        <button class="enlace" data-accion="certificar" data-id="${p._id}">+ Certificación</button>
        <button class="enlace" data-accion="editar-prestador" data-id="${p._id}">Editar</button>
        ${sesion.usuario?.id === p._id && !esCliente() ? '<button class="enlace" data-accion="ser-cliente" title="Usar tu cuenta también como cliente para contratar servicios">Ser cliente</button>' : ''}
      </div><button class="enlace peligro" data-accion="eliminar-prestador" data-id="${p._id}">Eliminar</button>` : ''}</div>
    </div></article>`; });
  return `<section class="pagina">
    <div class="encabezado"><div><h1>Prestadores</h1><p>Personas que ofrecen servicios, con sus zonas, tarifas y certificaciones.</p></div>
      ${botonNuevoPrestador()}</div>
    ${filas.length ? `<div class="rejilla ancha">${filas.join('')}</div>` : '<div class="vacio">Aún no hay prestadores.</div>'}
  </section>`;
}

function editarPrestador(id) {
  const p = id ? porId('prestadores', id) : {};
  const campos = camposPrestador(p);
  if (esAdmin()) campos.push({ nombre: 'estado', etiqueta: 'Estado', tipo: 'select', valor: p.estado, opciones: [['pendiente', 'Pendiente'], ['verificado', 'Verificado'], ['suspendido', 'Suspendido']] });
  const titulo = id ? 'Editar prestador' : (sesion.usuario && !esAdmin() ? 'Aplicar como prestador' : 'Registrar prestador');
  abrirFormulario(titulo, campos, 'Guardar', async (d) => {
    try {
      const respuesta = await api('/prestadores' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', {
        ...d,
        zonas: lista(d.zonas),
      });
      if (respuesta?.token && respuesta?.usuario) guardarSesion(respuesta);
      aviso('Prestador guardado');
      await cargarTodo();
      return true;
    } catch (error) {
      aviso(error.message, true);
      return false;
    }
  });
}

function ofrecerServicio(id) {
  const p = porId('prestadores', id);
  if (!estado.servicios.length) return aviso('Primero publica un servicio', true);
  abrirFormulario(`Nuevo servicio de ${p.nombre}`, [
    { nombre: 'servicioId', etiqueta: 'Servicio', tipo: 'select', opciones: opcionesServicio(), ancho: true },
    { nombre: 'tarifaBase', etiqueta: 'Tarifa', tipo: 'number', requerido: true },
    { nombre: 'unidad', etiqueta: 'Se cobra por', tipo: 'select', opciones: UNIDADES },
    { nombre: 'experienciaAnios', etiqueta: 'Años de experiencia', tipo: 'number', valor: 0 },
  ], 'Agregar', (d) => {
    const otros = p.serviciosOfrecidos.filter((o) => o.servicioId !== d.servicioId);
    return ejecutar(() => api('/prestadores/' + id, 'PUT', { serviciosOfrecidos: [...otros, d] }), 'Servicio agregado');
  });
}

function certificar(id) {
  abrirFormulario('Agregar certificación', [
    { nombre: 'nombre', etiqueta: 'Nombre', requerido: true, ancho: true },
    { nombre: 'institucion', etiqueta: 'Institución' },
    { nombre: 'fechaVencimiento', etiqueta: 'Vence', tipo: 'date' },
  ], 'Agregar', (d) =>
    ejecutar(() => api(`/prestadores/${id}/certificaciones`, 'POST', { ...d, fechaVencimiento: d.fechaVencimiento || undefined }), 'Certificación agregada'));
}

// ---------- Disponibilidad (franjas horarias) ----------
const nombreModalidad = (m) => MODALIDADES.find(([v]) => v === m)?.[1] || m;

function franjasPrestadorHTML(p, editable) {
  const franjas = estado.disponibilidad.filter((f) => String(f.prestador) === p._id);
  if (!franjas.length) return '';
  const visibles = franjas.slice(0, 6);
  return `<h4 class="subtitulo">Próximas franjas</h4>
    <table class="lista-simple franjas">${visibles.map((f) => `<tr>
      <td><b>${esc(dia(f.fecha))}</b> ${esc(f.horaInicio)}–${esc(f.horaFin)}
        <div class="meta">${esc(f.snapshot?.nombreServicio || nombreDe('servicios', f.servicio))} · ${esc(nombreModalidad(f.modalidad))}${f.zona ? ' · ' + esc(f.zona) : ''}</div></td>
      <td class="derecha">${['bloqueada', 'confirmada'].includes(f.estado) ? chipEstado(f.estado) : editable
        ? `<button class="enlace peligro" data-accion="cancelar-franja" data-id="${f._id}">Quitar</button>` : ''}</td>
    </tr>`).join('')}</table>
    ${franjas.length > visibles.length ? `<p class="meta">y ${franjas.length - visibles.length} más…</p>` : ''}`;
}

function filaFranja(inicio = '', fin = '') {
  return `<div class="fila-franja">
    <input type="time" name="horaInicio" value="${esc(inicio)}" required aria-label="Desde">
    <span>a</span>
    <input type="time" name="horaFin" value="${esc(fin)}" required aria-label="Hasta">
    <button type="button" class="enlace peligro" data-quitar-franja aria-label="Quitar franja">×</button>
  </div>`;
}

function registrarDisponibilidad(id) {
  const p = porId('prestadores', id);
  const servicios = p.serviciosOfrecidos
    .map((o) => estado.servicios.find((s) => s._id === String(o.servicioId)))
    .filter(Boolean);
  if (!servicios.length) return aviso('Primero agrega un servicio al prestador (+ Servicio)', true);

  const opcionesModalidad = (servicioId) => {
    const s = servicios.find((x) => x._id === servicioId) || servicios[0];
    return MODALIDADES.filter(([v]) => s.modalidades.includes(v) && (!p.modalidades?.length || p.modalidades.includes(v)));
  };
  const zonas = p.zonas || [];
  const campoZona = zonas.length
    ? `<select name="zona">${zonas.map((z) => `<option value="${esc(z)}">${esc(z)}</option>`).join('')}</select>`
    : '<input name="zona" placeholder="Ej: Chapinero">';

  abrirModal(`
    <h2>Disponibilidad de ${esc(p.nombre)}</h2>
    <p class="meta">Registra las franjas en las que puedes atender un servicio en una fecha, modalidad y zona.</p>
    <form class="formulario" id="formDisponibilidad">
      <label class="campo ancho"><span>Servicio *</span><select name="servicio" required>
        ${servicios.map((s) => `<option value="${s._id}">${esc(s.nombre)}</option>`).join('')}</select></label>
      <label class="campo"><span>Fecha *</span><input type="date" name="fecha" min="${hoyISO()}" value="${hoyISO()}" required></label>
      <label class="campo"><span>Modalidad *</span><select name="modalidad" required></select></label>
      <label class="campo ancho" data-campo-zona><span>Zona *</span>${campoZona}</label>
      <div class="campo ancho"><span>Franjas horarias *</span>
        <div id="listaFranjas">${filaFranja('08:00', '12:00')}</div>
        <button type="button" class="enlace" data-agregar-franja style="align-self:flex-start">+ Agregar otra franja</button>
      </div>
      <div class="acciones"><button type="button" class="boton" data-cerrar>Cancelar</button>
        <button class="boton oscuro">Registrar</button></div>
    </form>`);

  const form = $('#formDisponibilidad');
  const actualizarModalidades = () => {
    const actual = form.elements.modalidad.value;
    const opciones = opcionesModalidad(form.elements.servicio.value);
    form.elements.modalidad.innerHTML = opciones.map(([v, t]) => `<option value="${v}" ${v === actual ? 'selected' : ''}>${t}</option>`).join('');
    actualizarZona();
  };
  const actualizarZona = () => {
    const remoto = form.elements.modalidad.value === 'remoto';
    const caja = form.querySelector('[data-campo-zona]');
    caja.hidden = remoto;
    caja.querySelector('[name=zona]').required = !remoto;
  };
  form.elements.servicio.addEventListener('change', actualizarModalidades);
  form.elements.modalidad.addEventListener('change', actualizarZona);
  actualizarModalidades();

  form.addEventListener('click', (ev) => {
    if (ev.target.matches('[data-agregar-franja]')) {
      $('#listaFranjas').insertAdjacentHTML('beforeend', filaFranja());
    } else if (ev.target.matches('[data-quitar-franja]') && form.querySelectorAll('.fila-franja').length > 1) {
      ev.target.closest('.fila-franja').remove();
    }
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const franjas = [...form.querySelectorAll('.fila-franja')].map((fila) => ({
      horaInicio: fila.querySelector('[name=horaInicio]').value,
      horaFin: fila.querySelector('[name=horaFin]').value,
    }));
    const modalidad = form.elements.modalidad.value;
    const cuerpo = {
      prestador: id,
      servicio: form.elements.servicio.value,
      fecha: form.elements.fecha.value,
      modalidad,
      zona: modalidad === 'remoto' ? undefined : form.elements.zona.value.trim(),
      franjas,
    };
    const ok = await ejecutar(() => api('/disponibilidad', 'POST', cuerpo),
      franjas.length === 1 ? 'Franja registrada' : `${franjas.length} franjas registradas`);
    if (ok) $('#modal').close();
  });
}

function cancelarFranja(id) {
  if (!confirm('¿Quitar esta franja de disponibilidad?')) return;
  ejecutar(() => api('/disponibilidad/' + id, 'DELETE'), 'Franja eliminada');
}

// ---------- Vista: Ordenes ----------
function puedeCambiarEstadoUI(o, estado) {
  const u = sesion.usuario;
  if (!u) return false;
  if (esAdmin()) return true;
  const permisos = [];
  const esMia = String(o.cliente || o.clienteId) === u.id;
  if (esPrestador() && !esMia) {
    permisos.push((o.estado === 'solicitada' && estado === 'cotizada') ||
      (String(o.prestador || o.prestadorId || '') === u.id && ['agendada', 'en_ejecucion', 'finalizada'].includes(estado)));
  }
  if (esCliente() && esMia) {
    permisos.push(['agendada', 'asignada', 'aceptada', 'pagada', 'calificada', 'cancelada', 'en_reclamo'].includes(estado));
  }
  return permisos.some(Boolean);
}

function vistaOrdenes() {
  const clienteId = sesion.usuario?.id;
  const soloMias = localStorage.getItem('soloMias') === '1';
  const ordenes = estado.ordenes.filter((o) => !soloMias || String(o.cliente || o.clienteId) === clienteId);
  const filas = ordenes.map((o) => {
    const datos = [o.zona, o.direccion, o.fechaProgramada && fecha(o.fechaProgramada), o.precioAcordado != null && dinero(o.precioAcordado)].filter(Boolean);
    const permitidas = TRANSICIONES[o.estado]
      .filter((e) => puedeCambiarEstadoUI(o, e))
      // "asignada" y "aceptada" son la misma acción para el usuario: se muestra una sola.
      .filter((e, _, todas) => !(e === 'asignada' && todas.includes('aceptada')));
    return `
    <div class="panel">
      <div class="panel-cabecera">
        <div>
          <h2>${esc(nombreDe('servicios', o.servicio || o.servicioId, o.snapshot?.nombreServicio))}</h2>
          <div class="meta">${esc(nombreDe('usuarios', o.cliente || o.clienteId, o.snapshot?.nombreCliente))} → ${(o.prestador || o.prestadorId) ? esc(nombreDe('prestadores', o.prestador || o.prestadorId, o.snapshot?.nombrePrestador)) : 'sin prestador asignado'}</div>
        </div>
        ${chipEstado(o.estado)}
      </div>
      <p>${esc(o.descripcion)}</p>
      ${o.snapshot ? `<p class="meta">Snapshot: ${esc(o.snapshot.nombreCliente || '')} · ${esc(o.snapshot.nombreServicio || '')} · ${esc(o.snapshot.categoria || '')}${o.snapshot.tarifa != null ? ' · ' + dinero(o.snapshot.tarifa) : ''}</p>` : ''}
      ${o.cancelacion ? `<p class="meta">Cancelación: ${esc(o.cancelacion.quien)} · ${esc(o.cancelacion.razon || '')}${o.cancelacion.penalizacion ? ' · penalización ' + dinero(o.cancelacion.penalizacion) : ''}</p>` : ''}
      ${o.calificacion ? `<p class="meta">Calificación: ${esc(o.calificacion.puntaje)}/5 ${esc(o.calificacion.comentario || '')}</p>` : ''}
      ${datos.length ? `<p class="meta">${datos.map(esc).join(' · ')}</p>` : ''}
      <ul class="historial">${o.historialEstados.map((h) => `<li><b>${esc(textoEstado(h.estado))}</b> · ${fecha(h.fecha)} · ${esc(h.actor.tipo)}${h.nota ? ' · ' + esc(h.nota) : ''}</li>`).join('')}</ul>
      ${SIGUIENTE[o.estado] ? `<p class="pista"><b>Siguiente paso:</b> ${SIGUIENTE[o.estado]}</p>` : ''}
      ${permitidas.length ? `<div class="fila-botones" style="margin-top:14px">
        ${permitidas.map((e) => e === 'cancelada' || e === 'en_reclamo'
          ? `<button class="enlace peligro" data-accion="cambiar-estado" data-id="${o._id}" data-valor="${e}">${ACCION[e]}</button>`
          : `<button class="boton mini oscuro" data-accion="cambiar-estado" data-id="${o._id}" data-valor="${e}">${ACCION[e]}</button>`).join('')}
      </div>` : ''}
    </div>`;
  });
  return `<section class="pagina">
    <div class="encabezado"><div><h1>Órdenes</h1><p>Cada cambio de estado queda en el historial con fecha y actor.</p></div>
      <button class="chip ${soloMias ? 'activo' : ''}" data-accion="solo-mias">Solo las mías</button></div>
    ${filas.length ? filas.join('') : '<div class="vacio">No hay órdenes. Crea una desde <a href="#explorar"><u>Explorar</u></a>: abre un servicio y pulsa Solicitar.</div>'}
  </section>`;
}

function cambiarEstado(id, nuevo) {
  const o = porId('ordenes', id);
  const campos = [];
  if (nuevo === 'cotizada') campos.push({ nombre: 'precioAcordado', etiqueta: 'Precio cotizado', tipo: 'number', requerido: true });
  if (nuevo === 'asignada' || nuevo === 'aceptada') {
    const candidatos = ofertasDe(o.servicioId).map((x) => x.prestador);
    const opciones = (candidatos.length ? candidatos : estado.prestadores).map((p) => [p._id, p.nombre]);
    campos.push({ nombre: 'prestador', etiqueta: 'Prestador asignado', tipo: 'select', requerido: true, opciones });
  }
  if (nuevo === 'calificada') {
    campos.push({ nombre: 'puntaje', etiqueta: 'Puntaje', tipo: 'select', requerido: true, valor: '5',
      opciones: [['5', '5 · Excelente'], ['4', '4 · Bueno'], ['3', '3 · Regular'], ['2', '2 · Malo'], ['1', '1 · Muy malo']] });
    campos.push({ nombre: 'comentario', etiqueta: 'Comentario', ancho: true });
  }
  if (nuevo === 'cancelada') campos.push({ nombre: 'razon', etiqueta: 'Motivo de la cancelación', requerido: true, ancho: true });
  if (nuevo === 'agendada') campos.push({ nombre: 'fechaProgramada', etiqueta: 'Fecha acordada', tipo: 'datetime-local', valor: o.fechaProgramada ? o.fechaProgramada.slice(0, 16) : '' });
  campos.push({ nombre: 'nota', etiqueta: 'Nota (opcional)', ancho: true });

  abrirFormulario(ACCION[nuevo], campos, 'Confirmar', ({ nota, ...resto }) => {
    const cuerpo = { estado: nuevo, nota: nota || undefined, ...resto };
    if (!cuerpo.fechaProgramada) delete cuerpo.fechaProgramada;
    if (cuerpo.puntaje) cuerpo.puntaje = Number(cuerpo.puntaje);
    if (!cuerpo.comentario) delete cuerpo.comentario;
    return ejecutar(() => api(`/ordenes/${id}/estado`, 'PATCH', cuerpo), 'Estado actualizado');
  });
}

// ---------- Reportes de negocio (solo admin) ----------
const REPORTES = [
  ['cobertura', 'Cobertura', 'Prestadores activos y cupos libres por servicio y zona, frente a la demanda sin oferta.'],
  ['ingresos', 'Ingresos y comisiones', 'Facturación, comisión, reembolsos y neto por mes, categoría, modalidad y zona.'],
  ['masContratados', 'Más contratados', 'Servicios con más órdenes finalizadas dentro de un rango de fechas.'],
  ['tarifas', 'Prestadores y tarifas', 'Servicios ofrecidos, tarifas, calificación y zonas de cada prestador.'],
  ['porZona', 'Disponibilidad por zona', 'Franjas libres futuras de un servicio, agrupadas por zona (las remotas aparte).'],
  ['caracterizacion', 'Caracterización', 'Usuarios por idioma, habilidad y ciudad, con los servicios que podrían ofrecer.'],
];

const primerDiaMesISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

function filtrosInicialesReportes() {
  return {
    cobertura: { dias: '7' },
    ingresos: { desde: '', hasta: '', categoria: '', modalidad: '', zona: '' },
    masContratados: { desde: primerDiaMesISO(), hasta: hoyISO(), categoria: '', modalidad: '', zona: '' },
    tarifas: { estado: '', zona: '' },
    porZona: { servicio: estado.servicios[0]?._id || '' },
    caracterizacion: { idioma: '', habilidad: '', ciudad: '' },
  };
}

const reportes = {
  activo: 'cobertura',
  datos: {},
  filtros: filtrosInicialesReportes(),
};

const metaReporte = (nombre) => REPORTES.find(([id]) => id === nombre) || REPORTES[0];

function zonasConocidas() {
  const zonas = estado.prestadores.flatMap((p) => p.zonas || p.zonasCobertura || []);
  return [...new Set(zonas)].sort((a, b) => a.localeCompare(b, 'es'));
}

const opcionesCategorias = () => [['', 'Todas'], ...estado.categorias.map((c) => [c.nombre, c.nombre])];

function camposReporte(nombre) {
  const f = reportes.filtros[nombre] || {};
  const fechas = [
    { nombre: 'desde', etiqueta: 'Desde', tipo: 'date', valor: f.desde },
    { nombre: 'hasta', etiqueta: 'Hasta', tipo: 'date', valor: f.hasta },
  ];
  const filtrosCatalogo = [
    { nombre: 'categoria', etiqueta: 'Categoría', tipo: 'select', valor: f.categoria, opciones: opcionesCategorias() },
    { nombre: 'modalidad', etiqueta: 'Modalidad', tipo: 'select', valor: f.modalidad, opciones: [['', 'Todas'], ...MODALIDADES] },
    { nombre: 'zona', etiqueta: 'Zona', valor: f.zona, sugerencias: zonasConocidas(), ayuda: 'Todas' },
  ];
  if (nombre === 'cobertura') {
    return [{ nombre: 'dias', etiqueta: 'Periodo', tipo: 'select', valor: f.dias, opciones: [['7', 'Próximos 7 días'], ['15', 'Próximos 15 días'], ['30', 'Próximos 30 días']] }];
  }
  if (nombre === 'ingresos' || nombre === 'masContratados') return [...fechas, ...filtrosCatalogo];
  if (nombre === 'tarifas') {
    return [
      { nombre: 'estado', etiqueta: 'Estado del prestador', tipo: 'select', valor: f.estado, opciones: [['', 'Todos'], ['activo', 'Activo'], ['verificado', 'Verificado'], ['pendiente', 'Pendiente'], ['suspendido', 'Suspendido']] },
      { nombre: 'zona', etiqueta: 'Zona', valor: f.zona, sugerencias: zonasConocidas(), ayuda: 'Todas' },
    ];
  }
  if (nombre === 'porZona') {
    return [{ nombre: 'servicio', etiqueta: 'Servicio', tipo: 'select', valor: f.servicio, opciones: estado.servicios.map((s) => [s._id, s.nombre]) }];
  }
  if (nombre === 'caracterizacion') {
    return [
      { nombre: 'idioma', etiqueta: 'Idioma', valor: f.idioma, ayuda: 'Ej: portugués' },
      { nombre: 'habilidad', etiqueta: 'Habilidad', valor: f.habilidad, ayuda: 'Ej: cocina' },
      { nombre: 'ciudad', etiqueta: 'Ciudad', valor: f.ciudad, ayuda: 'Ej: Cali' },
    ];
  }
  return [];
}

function consultaReporte(nombre) {
  const f = reportes.filtros[nombre] || {};
  if (nombre === 'porZona') {
    return f.servicio ? '/reportes/disponibilidad/' + encodeURIComponent(f.servicio) : '';
  }
  const p = new URLSearchParams();
  if (nombre === 'cobertura') p.set('dias', f.dias || '7');
  else if (nombre === 'tarifas') {
    if (f.estado) p.set('estado', f.estado);
    if (f.zona) p.set('zona', f.zona);
  } else if (nombre === 'caracterizacion') {
    for (const campo of ['idioma', 'habilidad', 'ciudad']) if (f[campo]) p.set(campo, f[campo]);
  } else {
    for (const campo of ['desde', 'hasta', 'categoria', 'modalidad', 'zona']) if (f[campo]) p.set(campo, f[campo]);
  }
  const rutas = {
    ingresos: '/reportes/ingresos',
    masContratados: '/reportes/servicios-mas-contratados',
    tarifas: '/reportes/prestadores-tarifas',
    caracterizacion: '/reportes/caracterizacion',
  };
  const ruta = nombre === 'cobertura' ? '/reportes/cobertura' : rutas[nombre];
  const cadena = p.toString();
  return ruta + (cadena ? '?' + cadena : '');
}

const sinDatos = (mensaje = 'Sin datos para estos filtros.') => `<p class="meta">${esc(mensaje)}</p>`;

function tablaReporte(columnas, filas, { derecha = [], totales } = {}) {
  if (!filas.length) return sinDatos();
  const fila = (celdas, clase = '') => `<tr${clase ? ` class="${clase}"` : ''}>${celdas
    .map((celda, i) => `<td${derecha.includes(i) ? ' class="num"' : ''}>${celda}</td>`)
    .join('')}</tr>`;
  return `<div class="tabla-scroll"><table>
    <tr>${columnas.map((c, i) => `<th${derecha.includes(i) ? ' class="num"' : ''}>${esc(c)}</th>`).join('')}</tr>
    ${filas.map((f) => fila(f)).join('')}
    ${totales ? fila(totales, 'totales') : ''}
  </table></div>`;
}

const mesLegible = (mes) => {
  if (!/^\d{4}-\d{2}$/.test(mes || '')) return mes || '—';
  const [anio, numero] = mes.split('-').map(Number);
  return new Date(Date.UTC(anio, numero - 1, 1))
    .toLocaleDateString('es-CO', { month: 'short', year: 'numeric', timeZone: 'UTC' });
};

function cuerpoReporte(nombre, datos) {
  if (nombre === 'cobertura') {
    const oferta = datos.oferta || [];
    const demanda = datos.demandaSinOferta || [];
    return `<p class="meta">Cupos libres del ${esc(dia(datos.desde))} al ${esc(dia(datos.hasta))}.</p>
      <h3 class="subtitulo">Oferta por servicio y zona</h3>
      ${tablaReporte(['Servicio', 'Zona', 'Prestadores', 'Cupos libres'], oferta.map((f) => [
        `<b>${esc(f.servicioNombre || 'Servicio')}</b>`,
        esc(f.zona || '—'),
        String(f.prestadores),
        String(f.cupos),
      ]), { derecha: [2, 3] })}
      <h3 class="subtitulo">Demanda sin oferta</h3>
      ${demanda.length
        ? tablaReporte(['Servicio', 'Zona', 'Solicitudes pendientes'], demanda.map((d) => [
          `<b>${esc(d.servicioNombre || 'Servicio')}</b>`,
          esc(d.zona || '—'),
          String(d.solicitudes),
        ]), { derecha: [2] })
        : '<p class="meta">No hay solicitudes pendientes sin cupo.</p>'}`;
  }

  if (nombre === 'ingresos') {
    const filas = datos.map((f) => [
      esc(mesLegible(f.mes)),
      esc(f.categoria || '—'),
      esc(nombreModalidad(f.modalidad)),
      esc(f.zona || '—'),
      String(f.ordenes || 0),
      dinero(f.facturacion),
      dinero(f.comision),
      dinero(f.reembolsos),
      `<b>${dinero(f.neto)}</b>`,
      dinero(f.ticketPromedio),
    ]);
    const suma = (campo) => datos.reduce((total, f) => total + Number(f[campo] || 0), 0);
    const totales = datos.length ? [
      '<b>Totales</b>', '', '', '',
      String(suma('ordenes')),
      dinero(suma('facturacion')),
      dinero(suma('comision')),
      dinero(suma('reembolsos')),
      `<b>${dinero(suma('neto'))}</b>`,
      dinero(suma('facturacion') / (suma('ordenes') || 1)),
    ] : null;
    return tablaReporte(
      ['Mes', 'Categoría', 'Modalidad', 'Zona', 'Órdenes', 'Facturación', 'Comisión', 'Reembolsos', 'Neto', 'Ticket prom.'],
      filas,
      { derecha: [4, 5, 6, 7, 8, 9], totales }
    );
  }

  if (nombre === 'masContratados') {
    const filas = datos.map((f) => [
      `<b>${esc(f.nombre || 'Servicio')}</b>`,
      String(f.ordenes || 0),
      dinero(f.ingreso),
      dinero(f.reembolsos),
      `<b>${dinero(f.neto)}</b>`,
    ]);
    const suma = (campo) => datos.reduce((total, f) => total + Number(f[campo] || 0), 0);
    const totales = datos.length ? [
      '<b>Totales</b>', String(suma('ordenes')), dinero(suma('ingreso')), dinero(suma('reembolsos')), `<b>${dinero(suma('neto'))}</b>`,
    ] : null;
    return tablaReporte(['Servicio', 'Órdenes', 'Ingreso', 'Reembolsos', 'Neto'], filas, { derecha: [1, 2, 3, 4], totales });
  }

  if (nombre === 'tarifas') {
    const filas = datos.map((p) => [
      `<b>${esc(p.nombre)}</b>`,
      chipEstado(p.estado),
      esc((p.zonas || []).join(', ') || '—'),
      p.calificacion?.total
        ? `${Number(p.calificacion.promedio || 0).toFixed(1)} <span class="meta">(${p.calificacion.total})</span>`
        : '<span class="meta">Sin calificar</span>',
      (p.servicios || []).length
        ? `<div class="lista-servicios">${p.servicios.map((s) => `<div><b>${esc(s.nombre || 'Servicio')}</b>
            <span class="meta">${dinero(s.tarifa)}${s.unidad ? ' / ' + esc(s.unidad) : ''}${s.categoria ? ' · ' + esc(s.categoria) : ''}</span></div>`).join('')}</div>`
        : '<span class="meta">Sin servicios</span>',
    ]);
    return tablaReporte(['Prestador', 'Estado', 'Zonas', 'Calificación', 'Servicios (tarifa)'], filas);
  }

  if (nombre === 'porZona') {
    const zonas = datos.zonas || {};
    const claves = Object.keys(zonas).sort((a, b) => {
      if (a === 'remoto') return 1;
      if (b === 'remoto') return -1;
      return a.localeCompare(b, 'es');
    });
    if (!claves.length) return sinDatos('No hay franjas libres futuras para este servicio.');
    return `<p class="meta">Servicio: <b>${esc(datos.servicio?.nombre || '—')}</b></p>` + claves.map((zona) => `
      <h3 class="subtitulo">${zona === 'remoto' ? 'Remoto' : esc(zona)}</h3>
      ${tablaReporte(['Prestador', 'Día', 'Horario', 'Modalidad'], (zonas[zona] || []).map((f) => [
        `<b>${esc(f.prestador)}</b>`,
        esc(dia(f.fecha)),
        `${esc(f.desde)}–${esc(f.hasta)}`,
        esc(nombreModalidad(f.modalidad)),
      ]))}`).join('');
  }

  if (nombre === 'caracterizacion') {
    if (!datos.total) return sinDatos('Ningún usuario coincide con esos filtros.');
    const filas = datos.usuarios.map((u) => [
      `<b>${esc(u.nombre)}</b><div class="meta">${esc(u.email || '')}</div>`,
      esc(u.ciudad || u.zona || '—'),
      (u.idiomas || []).map((x) => esc(x)).join(', ') || '—',
      (u.habilidades || []).map((x) => esc(x)).join(', ') || '—',
      (u.posibles || []).length
        ? `<div class="etiquetas">${u.posibles.map((s) => `<span>${esc(s.nombre)}</span>`).join('')}</div>`
        : '—',
    ]);
    return `<p class="meta">${datos.total} usuario(s) encontrados.</p>
      ${tablaReporte(['Usuario', 'Ciudad', 'Idiomas', 'Habilidades', 'Servicios posibles'], filas)}`;
  }

  return sinDatos();
}

function seccionReportes() {
  if (!reportes.filtros.porZona.servicio && estado.servicios.length) {
    reportes.filtros.porZona.servicio = estado.servicios[0]._id;
  }
  const [id, , descripcion] = metaReporte(reportes.activo);
  const campos = camposReporte(id);
  const cache = reportes.datos[id];
  return `<div class="panel" id="panelReportes">
    <div class="panel-cabecera">
      <div><h2>Reportes</h2><p class="meta">${esc(descripcion)}</p></div>
    </div>
    <div class="filtros" id="reportesTabs">
      ${REPORTES.map(([rid, nombre]) => `<button type="button" class="chip ${rid === id ? 'activo' : ''}" data-accion="reporte" data-valor="${rid}">${esc(nombre)}</button>`).join('')}
    </div>
    ${campos.length ? `<form class="formulario formulario-reporte" id="formReporte">
      ${campos.map(campoHTML).join('')}
      <div class="acciones">
        <button type="button" class="boton mini" data-accion="limpiar-reporte">Limpiar</button>
        <button class="boton oscuro mini">Actualizar</button>
      </div>
    </form>` : ''}
    <div id="reporteResultado">${cache === undefined ? '<p class="meta">Cargando reporte…</p>' : cuerpoReporte(id, cache)}</div>
  </div>`;
}

async function cargarReporte(forzar = false) {
  const nombre = reportes.activo;
  const cont = $('#reporteResultado');
  if (!cont) return;
  if (!forzar && reportes.datos[nombre] !== undefined) {
    cont.innerHTML = cuerpoReporte(nombre, reportes.datos[nombre]);
    return;
  }
  const ruta = consultaReporte(nombre);
  if (!ruta) {
    cont.innerHTML = '<p class="meta">No hay servicios para consultar.</p>';
    return;
  }
  cont.innerHTML = '<p class="meta">Cargando reporte…</p>';
  try {
    const datos = await api(ruta);
    if (reportes.activo !== nombre || !$('#reporteResultado')) return;
    reportes.datos[nombre] = datos;
    $('#reporteResultado').innerHTML = cuerpoReporte(nombre, datos);
  } catch (error) {
    if (reportes.activo !== nombre || !$('#reporteResultado')) return;
    $('#reporteResultado').innerHTML = `<p class="error-reporte">${esc(error.message)}</p>`;
  }
}

// ---------- Vista: Gestion ----------
function vistaGestion() {
  if (!esAdmin()) {
    return '<section class="pagina"><div class="vacio">Esta sección es solo para administradores.</div></section>';
  }
  const tabla = (titulo, tipo, columnas, filas) => `
    <div class="panel">
      <div class="panel-cabecera"><h2>${titulo}</h2>
        ${tipo === 'usuario' ? '<button class="boton mini" data-accion="nuevo-usuario">Nuevo</button>' : '<span class="meta">Se crean al publicar un servicio</span>'}</div>
      ${filas.length ? `<table><tr>${columnas.map((c) => `<th>${c}</th>`).join('')}<th></th></tr>${filas.join('')}</table>` : '<p class="meta">Sin registros.</p>'}
    </div>`;
  const botones = (tipo, id) => `<td class="derecha">
    <button class="enlace" data-accion="editar-${tipo}" data-id="${id}">Editar</button>
    <button class="enlace peligro" data-accion="eliminar-${tipo}" data-id="${id}">Eliminar</button></td>`;
  return `<section class="pagina">
    <div class="encabezado"><div><h1>Gestión</h1><p>Clientes, categorías y reportes de la plataforma.</p></div></div>
    <div class="dos-columnas">
      ${tabla('Clientes', 'usuario', ['Nombre', 'Ciudad'], estado.usuarios.map((u) =>
        `<tr><td><b>${esc(u.nombre)}</b><div class="meta">${esc(u.email)}</div></td><td>${esc(u.ciudad || '')}</td>${botones('usuario', u._id)}</tr>`))}
      ${tabla('Categorías', 'categoria', ['Nombre', 'Servicios'], estado.categorias.map((c) =>
        `<tr><td><b>${esc(c.nombre)}</b><div class="meta">${esc(c.descripcion || '')}</div></td>
         <td>${estado.servicios.filter((s) => s.categoriaId?._id === c._id).length}</td>${botones('categoria', c._id)}</tr>`))}
    </div>
    ${seccionReportes()}
  </section>`;
}

const RECURSOS = {
  usuario: { ruta: '/usuarios', coleccion: 'usuarios', campos: camposUsuario, nombre: 'Cliente', guardado: 'Cliente guardado' },
  categoria: { ruta: '/categorias', coleccion: 'categorias', campos: camposCategoria, nombre: 'Categoría', guardado: 'Categoría guardada' },
};
function editarRecurso(tipo, id) {
  const r = RECURSOS[tipo];
  abrirFormulario((id ? 'Editar ' : 'Nuevo: ') + r.nombre.toLowerCase(), r.campos(id ? porId(r.coleccion, id) : {}), 'Guardar', (d) =>
    ejecutar(() => api(r.ruta + (id ? '/' + id : ''), id ? 'PUT' : 'POST', d), r.guardado));
}
function eliminar(ruta, id, nombre) {
  if (!confirm(`¿Eliminar “${nombre}”?`)) return;
  $('#modal').close();
  ejecutar(() => api(`${ruta}/${id}`, 'DELETE'), 'Eliminado');
}

// ---------- Navegacion y eventos ----------
const VISTAS = { explorar: vistaExplorar, publicar: vistaPublicar, prestadores: vistaPrestadores, ordenes: vistaOrdenes, gestion: vistaGestion };

function pintar() {
  const nombre = VISTAS[location.hash.slice(1)] ? location.hash.slice(1) : 'explorar';
  $('#vista').innerHTML = VISTAS[nombre]();
  aplicarSesion();
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('activa', a.getAttribute('href') === '#' + nombre));

  if (nombre === 'publicar' && $('#panelPublicar form')) {
    $('#panelPublicar form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      publicar(ev.target);
    });
  }
  if (nombre === 'gestion' && esAdmin() && $('#reporteResultado')) cargarReporte();
}

window.addEventListener('hashchange', () => { pintar(); window.scrollTo(0, 0); });

document.addEventListener('submit', (ev) => {
  if (ev.target.id === 'formSesion') {
    ev.preventDefault();
    enviarSesion(ev.target);
    return;
  }
  if (ev.target.id === 'formReporte') {
    ev.preventDefault();
    reportes.filtros[reportes.activo] = Object.fromEntries(new FormData(ev.target));
    delete reportes.datos[reportes.activo];
    cargarReporte(true);
    return;
  }
  if (ev.target.id !== 'formBuscar') return;
  ev.preventDefault();
  filtros.q = ev.target.elements.q.value.trim();
  buscar().catch((e) => aviso(e.message, true));
});

document.addEventListener('change', (ev) => {
  if (ev.target.name === 'prestadorId') localStorage.setItem('prestadorActual', ev.target.value);
  if (ev.target.matches('[data-subir]')) subirImagen(ev.target);
  if (ev.target.name === 'imagen') mostrarVistaPrevia(ev.target.closest('.subir-imagen'), ev.target.value.trim());
  if (ev.target.id === 'filtroModalidad') {
    filtros.modalidad = ev.target.value;
    buscar().catch((e) => aviso(e.message, true));
  }
});

document.addEventListener('click', (ev) => {
  if (ev.target.closest('[data-cerrar]') || ev.target.id === 'modal') return $('#modal').close();
  const boton = ev.target.closest('[data-accion]');
  if (!boton) return;
  const { accion, id, valor } = boton.dataset;
  const servicio = () => estado.servicios.find((s) => s._id === id);

  const acciones = {
    'limpiar-filtros': () => { Object.assign(filtros, { q: '', inusual: false, modalidad: '', categoriaId: '' }); buscar(); },
    'filtro-inusual': () => { filtros.inusual = !filtros.inusual; buscar(); },
    'filtro-categoria': () => { filtros.categoriaId = filtros.categoriaId === valor ? '' : valor; buscar(); },
    'ver-servicio': () => verServicio(id),
    solicitar: () => solicitarServicio(id),
    'ser-cliente': () => usarComoCliente(id),
    sesion: () => (sesion.usuario ? cerrarSesion() : abrirSesion()),
    'abrir-sesion': () => abrirSesion(),
    'modo-login': () => abrirSesion('login'),
    'modo-registro': () => abrirSesion('registro'),
    'editar-servicio': () => abrirFormulario('Editar servicio', camposServicio(servicio()), 'Guardar', (d) =>
      ejecutar(() => api('/servicios/' + id, 'PUT', datosServicio(d)), 'Servicio actualizado')),
    'eliminar-servicio': () => eliminar('/servicios', id, servicio().nombre),
    'nuevo-prestador': () => (sesion.usuario ? editarPrestador() : abrirSesion('registro')),
    'editar-prestador': () => editarPrestador(id),
    'eliminar-prestador': () => eliminar('/prestadores', id, nombreDe('prestadores', id)),
    ofrecer: () => ofrecerServicio(id),
    certificar: () => certificar(id),
    disponibilidad: () => registrarDisponibilidad(id),
    'horarios-libres': () => horariosLibres(id),
    'solicitar-franja': () => solicitarFranja(id),
    'cancelar-franja': () => cancelarFranja(id),
    'cambiar-estado': () => cambiarEstado(id, valor),
    'solo-mias': () => { localStorage.setItem('soloMias', localStorage.getItem('soloMias') === '1' ? '0' : '1'); pintar(); },
    'nuevo-usuario': () => editarRecurso('usuario'),
    'editar-usuario': () => editarRecurso('usuario', id),
    'eliminar-usuario': () => eliminar('/usuarios', id, nombreDe('usuarios', id)),
    'nuevo-categoria': () => editarRecurso('categoria'),
    'editar-categoria': () => editarRecurso('categoria', id),
    'eliminar-categoria': () => eliminar('/categorias', id, nombreDe('categorias', id)),
    reporte: () => { reportes.activo = valor; pintar(); },
    'limpiar-reporte': () => {
      reportes.filtros[reportes.activo] = filtrosInicialesReportes()[reportes.activo];
      delete reportes.datos[reportes.activo];
      pintar();
    },
  };
  acciones[accion]?.();
});

// ---------- Inicio ----------
(async () => {
  try {
    aplicarSesion();
    await api('/health');
    await cargarTodo();
  } catch (error) {
    $('#vista').innerHTML = `<div class="vacio" style="margin:40px 0">No se pudo cargar la información: ${esc(error.message)}</div>`;
  }
})();
