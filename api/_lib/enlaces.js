// Enlaces cortos por servicio: citas.danielvillamizar.com/s/<palabra>
// La palabra se edita en Panel › Servicios (servicios/{id}.corto). Si no hay, se usa la de esta lista.
const PREDETERMINADOS = {
  'eco-endometriosis': 'endometriosis',
  'fertilidad-tv5d': 'fertilidad-5d',
  'fertilidad-chequeo': 'fertilidad',
  'seguimiento-folicular': 'folicular',
  'consulta-embarazo-eco': 'embarazo',
  'inicio-control-prenatal': 'prenatal-inicio',
  'control-prenatal-mensual': 'prenatal',
  'eco-tv-obstetrica-5d': 'obstetrica-5d',
  'eco-obstetrica-control': 'obstetrica',
  'eco-sexo-5d': 'sexo',
  'eco-caritas-5d': 'caritas',
  'consulta-ginecologica': 'ginecologia',
  'eco-tv-ginecologica': 'transvaginal',
  'paquete-gine-mamaria': 'paquete-mamaria',
  'paquete-ginecologico': 'paquete',
  'consulta-pap-ivaa-schiller': 'pap-schiller',
  'consulta-pap-ivaa': 'pap',
  'consulta-tv-mamaria': 'consulta-mamaria',
  'eco-mamaria': 'mamaria',
  'consulta-anticonceptivos': 'anticonceptivos',
  'eco-genetica-5d': 'genetica',
  'eco-morfologica-5d': 'morfologica',
  'eco-crecimiento': 'crecimiento',
  'hycosy': 'hycosy',
  'histerosonografia': 'histerosonografia',
};

const corto = (id, datos = {}) => datos.corto || PREDETERMINADOS[id] || id;

// "Ecografía Morfológica" → "ecografia-morfologica". Devuelve '' si no queda nada válido.
const limpiar = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

// docs: snapshots de la colección servicios. Devuelve el id del servicio con esa palabra (o con ese id), o null.
function buscar(docs, palabra) {
  const p = limpiar(palabra);
  if (!p) return null;
  const d = docs.find((x) => corto(x.id, x.data()) === p) || docs.find((x) => x.id === p);
  return d ? d.id : null;
}

module.exports = { PREDETERMINADOS, corto, limpiar, buscar };
