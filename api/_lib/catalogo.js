// Catálogo editable desde el panel: categorías, servicios (cada uno con o sin consulta, como en Acuity) y grupos.
//   categorias/{id}  nombre, descripcion (línea corta), corto (/c/<palabra>), imagen, orden
//   servicios/{id}   + categoria (id de la categoría), sinConsulta, sugerir (id del servicio con consulta), orden dentro de su categoría
//   imagenes/{id}    data (data:image/…), de — fotos subidas desde el panel; se ven en /api/servicios?img=<id>
//   grupos/{id}      nombre, corto (/g/<palabra>), servicios [ids], orden — p. ej. "Paquetes", con servicios de varias categorías
// El campo antiguo servicios.consulta (el cuadrito "Agregar consulta") se deja tal cual solo para las citas ya tomadas con consulta;
// la web ya no lo ofrece.
const { admin } = require('./firebase');
const enlaces = require('./enlaces');
const v2 = require('../../data/catalogo-v2.json');

const RESERVADAS = ['api', 'panel', 'estado', 'img', 'js', 'prueba', 'privacidad'];
const ts = () => admin.firestore.FieldValue.serverTimestamp();
const porOrden = (a, b) => (a.orden || 0) - (b.orden || 0) || String(a.nombre).localeCompare(String(b.nombre), 'es');

class Aviso extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

// ---------- Paso al catálogo nuevo (una sola vez) ----------
// Separa los servicios que tenían el cuadrito en dos (con consulta / sin consulta), pone los textos de Acuity
// y crea las categorías y dos grupos de ejemplo. Respeta lo ya editado en el panel (indicaciones, enlace corto).
// Es seguro repetirlo: escribe siempre lo mismo.
async function asegurar(db) {
  const ref = db.doc('config/catalogo');
  const s = await ref.get();
  if (s.exists && (s.data().version || 0) >= v2.version) return false;
  const snap = await db.collection('servicios').get();
  const actuales = new Map(snap.docs.map((d) => [d.id, d.data()]));
  const lote = db.batch();
  for (const c of v2.categorias) {
    const { id, ...datos } = c;
    lote.set(db.doc(`categorias/${id}`), { ...datos, actualizadoEn: ts() }, { merge: true });
  }
  for (const x of v2.servicios) {
    const { id, copiaDe, corto, ...datos } = x;
    const nuevo = { ...datos, detalle: '', actualizadoEn: ts() };
    if (copiaDe) {
      if (actuales.has(id)) { lote.set(db.doc(`servicios/${id}`), nuevo, { merge: true }); continue; }
      const base = actuales.get(copiaDe) || {};
      lote.set(db.doc(`servicios/${id}`), {
        eg: base.eg || null, indicaciones: base.indicaciones || [], cierreDiaAnterior: base.cierreDiaAnterior || null,
        imagen: base.imagen || null, profesionales: base.profesionales || ['dr-villamizar'], activo: base.activo !== false,
        ...nuevo, consulta: null, corto: corto || null, creadoEn: ts(),
      });
    } else if (actuales.has(id)) {
      lote.set(db.doc(`servicios/${id}`), nuevo, { merge: true });
    }
  }
  for (const g of v2.grupos) {
    const { id, ...datos } = g;
    lote.set(db.doc(`grupos/${id}`), { ...datos, actualizadoEn: ts() }, { merge: true });
  }
  const nuevos = v2.servicios.filter((x) => x.copiaDe && !actuales.has(x.id)).map((x) => x.id);
  if (nuevos.length) lote.set(db.doc('profesionales/dr-villamizar'), { servicios: admin.firestore.FieldValue.arrayUnion(...nuevos) }, { merge: true });
  lote.set(ref, { version: v2.version, migradoEn: ts() });
  await lote.commit();
  return true;
}

async function leerTodo(db) {
  await asegurar(db);
  const [c, s, g] = await Promise.all([db.collection('categorias').get(), db.collection('servicios').get(), db.collection('grupos').get()]);
  return {
    categorias: c.docs.map((d) => ({ id: d.id, ...d.data() })).sort(porOrden),
    servicios: s.docs.map((d) => ({ id: d.id, ...d.data() })).sort(porOrden),
    grupos: g.docs.map((d) => ({ id: d.id, ...d.data() })).sort(porOrden),
  };
}

const cortoCat = (c) => c.corto || c.id;
const cortoGrupo = (g) => g.corto || g.id;

// ---------- Lo que ve la paciente ----------
async function publico(db) {
  const t = await leerTodo(db);
  const activos = t.servicios.filter((s) => s.activo !== false);
  const ids = new Set(activos.map((s) => s.id));
  const catOrden = new Map(t.categorias.map((c, i) => [c.id, i]));
  const servicios = activos
    .filter((s) => catOrden.has(s.categoria))
    .sort((a, b) => catOrden.get(a.categoria) - catOrden.get(b.categoria) || porOrden(a, b))
    .map((s) => ({
      id: s.id, categoria: s.categoria, nombre: s.nombre, descripcion: s.descripcion || '', detalle: s.detalle || '',
      imagen: s.imagen || null, duracionMin: s.duracionMin, precio: s.precio == null ? null : s.precio,
      sinConsulta: !!s.sinConsulta, sugerir: s.sinConsulta && ids.has(s.sugerir) ? s.sugerir : null,
      consulta: null, eg: s.eg || null, indicaciones: s.indicaciones || [], cierreDiaAnterior: s.cierreDiaAnterior || null,
    }));
  const usadas = new Set(servicios.map((s) => s.categoria));
  const categorias = t.categorias.filter((c) => usadas.has(c.id)).map((c) => ({
    id: c.id, categoria: c.id, nombre: c.nombre, descripcion: c.descripcion || '', imagen: c.imagen || null,
    total: servicios.filter((s) => s.categoria === c.id).length,
  }));
  // Los servicios de un grupo salen en el mismo orden que en el catálogo.
  const grupos = t.grupos.map((g) => { const en = new Set(g.servicios || []); return { id: g.id, nombre: g.nombre, servicios: servicios.filter((s) => en.has(s.id)).map((s) => s.id) }; })
    .filter((g) => g.servicios.length);
  return { categorias, servicios, grupos };
}

// Enlaces /c/<palabra> y /g/<palabra>: devuelve {id, nombre} o null.
async function buscarEnlace(db, tipo, palabra) {
  const p = enlaces.limpiar(palabra);
  if (!p) return null;
  await asegurar(db);
  const snap = await db.collection(tipo === 'c' ? 'categorias' : 'grupos').get();
  const f = tipo === 'c' ? cortoCat : cortoGrupo;
  const d = snap.docs.find((x) => f({ id: x.id, ...x.data() }) === p) || snap.docs.find((x) => x.id === p);
  return d ? { id: d.id, nombre: d.data().nombre } : null;
}

// ---------- Panel ----------
async function vistaPanel(db) {
  const t = await leerTodo(db);
  return {
    categorias: t.categorias.map((c) => ({ id: c.id, nombre: c.nombre, descripcion: c.descripcion || '', corto: cortoCat(c), imagen: c.imagen || null })),
    servicios: t.servicios.map((s) => ({
      id: s.id, categoria: s.categoria, nombre: s.nombre, descripcion: s.descripcion || '', detalle: s.detalle || '',
      precio: s.precio == null ? null : s.precio, duracionMin: s.duracionMin, activo: s.activo !== false,
      sinConsulta: !!s.sinConsulta, sugerir: s.sugerir || null, eg: s.eg || null, cierreDiaAnterior: s.cierreDiaAnterior || null,
      indicaciones: s.indicaciones || [], corto: enlaces.corto(s.id, s), imagen: s.imagen || null, orden: s.orden || 0,
    })),
    grupos: t.grupos.map((g) => ({ id: g.id, nombre: g.nombre, corto: cortoGrupo(g), servicios: g.servicios || [] })),
  };
}

// "Ecografía 5D" → "ecografia-5d", sin repetir ids existentes.
function nuevoId(texto, usados) {
  const base = enlaces.limpiar(texto).slice(0, 50) || 'servicio';
  let id = base, n = 2;
  while (usados.has(id)) id = `${base}-${n++}`;
  return id;
}

function palabraLibre(palabra, lista, propioId, f) {
  const p = enlaces.limpiar(palabra);
  if (p.length < 3) throw new Aviso('La palabra del enlace debe tener al menos 3 letras (solo letras, números y guiones).');
  if (RESERVADAS.includes(p)) throw new Aviso('Esa palabra está reservada. Elige otra.');
  const otro = lista.find((x) => x.id !== propioId && (f(x) === p || x.id === p));
  if (otro) throw new Aviso(`"${p}" ya la usa ${otro.nombre}. Elige otra.`, 409);
  return p;
}

// "28-32, 35-37" → [[28,32],[35,37]]
function leerSemanas(txt) {
  const t = String(txt || '').trim();
  if (!t) return null;
  const rangos = t.split(/[,;y]+/).map((p) => p.trim()).filter(Boolean).map((p) => {
    const m = /^(\d{1,2})\s*(?:-|a|al|–)\s*(\d{1,2})$/.exec(p) || /^(\d{1,2})$/.exec(p);
    if (!m) throw new Aviso(`No entiendo las semanas "${p}". Escribe por ejemplo: 20-24 o 28-32, 35-37.`);
    const a = Number(m[1]), b = Number(m[2] || 42);
    if (a < 3 || b > 42 || a > b) throw new Aviso(`Revisa las semanas "${p}" (entre 3 y 42).`);
    return [a, b];
  });
  return rangos.length ? rangos : null;
}

function datosServicio(d, t, id) {
  const nombre = String(d.nombre || '').replace(/\s+/g, ' ').trim();
  if (nombre.length < 3 || nombre.length > 140) throw new Aviso('Escribe el nombre del servicio (de 3 a 140 letras).');
  const cat = t.categorias.find((c) => c.id === d.categoria);
  if (!cat) throw new Aviso('Elige la categoría.');
  let precio = null;
  if (d.precio !== '' && d.precio != null) {
    precio = Number(d.precio);
    if (!Number.isFinite(precio) || precio < 0 || precio > 20000) throw new Aviso('Revisa el precio.');
    precio = Math.round(precio * 100) / 100;
  }
  const duracionMin = Number(d.duracionMin);
  if (!Number.isInteger(duracionMin) || duracionMin < 5 || duracionMin > 480) throw new Aviso('La duración debe ser de 5 a 480 minutos.');
  const descripcion = String(d.descripcion || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (descripcion.length > 2500) throw new Aviso('La descripción es muy larga (máximo 2500 letras).');
  const sinConsulta = !!d.sinConsulta;
  let sugerir = null;
  if (sinConsulta && d.sugerir) {
    const s = t.servicios.find((x) => x.id === d.sugerir);
    if (!s || s.id === id) throw new Aviso('Elige otro servicio para sugerir.');
    sugerir = s.id;
  }
  const rangos = d.gestante ? leerSemanas(d.semanas) : null;
  const eg = d.gestante ? { requiereFUM: true, rangos } : null;
  const cierreDiaAnterior = d.cierreDiaAnterior ? '17:00' : null;
  const corto = palabraLibre(d.corto || id, t.servicios, id, (x) => enlaces.corto(x.id, x));
  return { nombre, categoria: cat.id, precio, duracionMin, descripcion, sinConsulta, sugerir, eg, cierreDiaAnterior, corto };
}

// Vuelve a numerar 1, 2, 3… los servicios de una categoría en el orden dado.
function numerar(lote, db, ids, coleccion = 'servicios') {
  ids.forEach((id, i) => lote.update(db.doc(`${coleccion}/${id}`), { orden: i + 1 }));
}

async function accion(db, b) {
  const t = await leerTodo(db);
  const serv = (id) => { const s = t.servicios.find((x) => x.id === id); if (!s) throw new Aviso('Ese servicio no existe.', 404); return s; };
  const deCat = (cat) => t.servicios.filter((s) => s.categoria === cat).sort(porOrden).map((s) => s.id);
  const lote = db.batch();
  // Borra la foto subida de x (si la tenía y nadie más la usa, p. ej. una copia hecha con Duplicar).
  const soltarImagen = (x) => {
    const m = /[?&]img=([\w-]+)/.exec(x.imagen || '');
    if (m && ![...t.servicios, ...t.categorias].some((o) => o !== x && o.imagen === x.imagen)) lote.delete(db.doc(`imagenes/${m[1]}`));
  };

  switch (b.op) {
    case 'guardar-servicio': {
      const s = serv(b.id);
      const datos = datosServicio(b.datos || {}, t, s.id);
      lote.update(db.doc(`servicios/${s.id}`), { ...datos, detalle: datos.descripcion === (s.descripcion || '') ? (s.detalle || '') : '', actualizadoEn: ts() });
      if (datos.categoria !== s.categoria) { // pasa al final de la nueva categoría
        lote.update(db.doc(`servicios/${s.id}`), { orden: deCat(datos.categoria).length + 1 });
        numerar(lote, db, deCat(s.categoria).filter((x) => x !== s.id));
      }
      if (b.posicion) { // posición dentro de su categoría (1 = primero)
        const lista = deCat(datos.categoria).filter((x) => x !== s.id);
        lista.splice(Math.max(0, Math.min(lista.length, Number(b.posicion) - 1)), 0, s.id);
        numerar(lote, db, lista);
      }
      await lote.commit();
      return { id: s.id };
    }
    case 'nuevo-servicio': case 'duplicar': {
      const usados = new Set(t.servicios.map((s) => s.id));
      const orig = b.op === 'duplicar' ? serv(b.id) : null;
      const categoria = orig ? orig.categoria : (t.categorias.find((c) => c.id === b.categoria) || t.categorias[0] || {}).id;
      if (!categoria) throw new Aviso('Primero crea una categoría.');
      const nombre = orig ? `${orig.nombre} (copia)` : String(b.nombre || '').trim() || 'Servicio nuevo';
      const id = nuevoId(orig ? orig.id : nombre, usados);
      const { id: _x, orden: _o, corto: _c, creadoEn: _cr, actualizadoEn: _a, ...copia } = orig || {};
      const nuevo = {
        ...(orig ? copia : { descripcion: '', detalle: '', imagen: null, eg: null, indicaciones: [], cierreDiaAnterior: null, precio: null, duracionMin: 30, consulta: null, sinConsulta: false, sugerir: null, profesionales: ['dr-villamizar'] }),
        nombre, categoria, consulta: null, corto: null, activo: false, creadoEn: ts(), actualizadoEn: ts(),
      };
      lote.set(db.doc(`servicios/${id}`), nuevo);
      const lista = deCat(categoria);
      lista.splice(orig ? lista.indexOf(orig.id) + 1 : lista.length, 0, id);
      numerar(lote, db, lista);
      lote.set(db.doc('profesionales/dr-villamizar'), { servicios: admin.firestore.FieldValue.arrayUnion(id) }, { merge: true });
      await lote.commit();
      return { id };
    }
    case 'estado-servicio': {
      const s = serv(b.id);
      await db.doc(`servicios/${s.id}`).update({ activo: !!b.activo, actualizadoEn: ts() });
      return { id: s.id };
    }
    case 'borrar-servicio': {
      const s = serv(b.id);
      const citas = await db.collection('citas').where('servicioId', '==', s.id).limit(1).get();
      if (!citas.empty) throw new Aviso('Este servicio ya tiene citas, así que no se puede borrar. Puedes pausarlo: deja de verse y las citas quedan como están.', 409);
      lote.delete(db.doc(`servicios/${s.id}`));
      soltarImagen(s);
      for (const g of t.grupos) if ((g.servicios || []).includes(s.id)) lote.update(db.doc(`grupos/${g.id}`), { servicios: g.servicios.filter((x) => x !== s.id) });
      for (const o of t.servicios) if (o.sugerir === s.id) lote.update(db.doc(`servicios/${o.id}`), { sugerir: null });
      numerar(lote, db, deCat(s.categoria).filter((x) => x !== s.id));
      await lote.commit();
      return {};
    }
    case 'ordenar-servicios': {
      const cat = String(b.categoria || '');
      const actuales = deCat(cat);
      const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
      if (ids.length !== actuales.length || !actuales.every((x) => ids.includes(x))) throw new Aviso('La lista cambió. Vuelve a abrir la pestaña e inténtalo otra vez.', 409);
      numerar(lote, db, ids);
      await lote.commit();
      return {};
    }
    case 'guardar-categoria': {
      const nuevo = !b.id;
      const c = nuevo ? null : t.categorias.find((x) => x.id === b.id);
      if (!nuevo && !c) throw new Aviso('Esa categoría no existe.', 404);
      const nombre = String(b.nombre || '').replace(/\s+/g, ' ').trim();
      if (nombre.length < 3 || nombre.length > 80) throw new Aviso('Escribe el nombre de la categoría (de 3 a 80 letras).');
      const descripcion = String(b.descripcion || '').replace(/\s+/g, ' ').trim().slice(0, 90);
      const id = nuevo ? nuevoId(nombre, new Set(t.categorias.map((x) => x.id))) : c.id;
      const corto = palabraLibre(b.corto || nombre, t.categorias, id, cortoCat);
      if (nuevo) lote.set(db.doc(`categorias/${id}`), { nombre, descripcion, corto, imagen: null, orden: t.categorias.length + 1, creadoEn: ts(), actualizadoEn: ts() });
      else lote.update(db.doc(`categorias/${id}`), { nombre, descripcion, corto, actualizadoEn: ts() });
      await lote.commit();
      return { id };
    }
    case 'ordenar-categorias': {
      const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
      if (ids.length !== t.categorias.length || !t.categorias.every((c) => ids.includes(c.id))) throw new Aviso('La lista cambió. Vuelve a abrir la pestaña e inténtalo otra vez.', 409);
      numerar(lote, db, ids, 'categorias');
      await lote.commit();
      return {};
    }
    case 'borrar-categoria': {
      const c = t.categorias.find((x) => x.id === b.id);
      if (!c) throw new Aviso('Esa categoría no existe.', 404);
      if (t.servicios.some((s) => s.categoria === c.id)) throw new Aviso('Esta categoría todavía tiene servicios. Muévelos a otra categoría (o bórralos) antes de borrarla.', 409);
      lote.delete(db.doc(`categorias/${c.id}`));
      soltarImagen(c);
      numerar(lote, db, t.categorias.filter((x) => x.id !== c.id).map((x) => x.id), 'categorias');
      await lote.commit();
      return {};
    }
    case 'guardar-grupo': {
      const nuevo = !b.id;
      const g = nuevo ? null : t.grupos.find((x) => x.id === b.id);
      if (!nuevo && !g) throw new Aviso('Ese grupo no existe.', 404);
      const nombre = String(b.nombre || '').replace(/\s+/g, ' ').trim();
      if (nombre.length < 3 || nombre.length > 80) throw new Aviso('Escribe el nombre del grupo (de 3 a 80 letras).');
      const servicios = [...new Set((Array.isArray(b.servicios) ? b.servicios : []).map(String))].filter((id) => t.servicios.some((s) => s.id === id));
      if (!servicios.length) throw new Aviso('Marca al menos un servicio para el grupo.');
      if (servicios.length > 40) throw new Aviso('Máximo 40 servicios por grupo.');
      const id = nuevo ? nuevoId(nombre, new Set(t.grupos.map((x) => x.id))) : g.id;
      const corto = palabraLibre(b.corto || nombre, t.grupos, id, cortoGrupo);
      if (nuevo) lote.set(db.doc(`grupos/${id}`), { nombre, corto, servicios, orden: t.grupos.length + 1, creadoEn: ts(), actualizadoEn: ts() });
      else lote.update(db.doc(`grupos/${id}`), { nombre, corto, servicios, actualizadoEn: ts() });
      await lote.commit();
      return { id };
    }
    case 'borrar-grupo': {
      const g = t.grupos.find((x) => x.id === b.id);
      if (!g) throw new Aviso('Ese grupo no existe.', 404);
      await db.doc(`grupos/${g.id}`).delete();
      return {};
    }
    case 'imagen': { // foto de un servicio o de una categoría (cuadrada, ya recortada y achicada en el panel)
      const col = b.tipo === 'categoria' ? 'categorias' : 'servicios';
      const lista = col === 'categorias' ? t.categorias : t.servicios;
      const x = lista.find((y) => y.id === b.id);
      if (!x) throw new Aviso('No se encontró a quién poner la imagen.', 404);
      let imagen = null;
      if (b.data != null) {
        if (typeof b.data !== 'string' || !/^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/.test(b.data)) throw new Aviso('Esa imagen no se pudo leer. Prueba con otra foto.');
        if (b.data.length > 400000) throw new Aviso('La imagen es muy pesada. Prueba con otra foto.');
        const idImg = `${col === 'categorias' ? 'cat' : 'srv'}-${x.id}-${Date.now().toString(36)}`;
        lote.set(db.doc(`imagenes/${idImg}`), { data: b.data, de: `${col}/${x.id}`, creadoEn: ts() });
        imagen = `/api/servicios?img=${idImg}`;
      }
      soltarImagen(x);
      lote.update(db.doc(`${col}/${x.id}`), { imagen, actualizadoEn: ts() });
      await lote.commit();
      return { imagen };
    }
    default:
      throw new Aviso('Acción no reconocida.');
  }
}

module.exports = { asegurar, publico, vistaPanel, accion, buscarEnlace, leerSemanas, Aviso };
