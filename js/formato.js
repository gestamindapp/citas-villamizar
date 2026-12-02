// Formato sencillo para los textos que escribe el doctor, igual que en WhatsApp:
//   *negrita*   _cursiva_   líneas que empiezan con "- " forman una lista   línea en blanco = separación
// Se usa en la web (navegador), en el panel y en los correos (servidor). Siempre escapa el HTML primero,
// así nadie puede meter código en la página a través de estos textos.
(function (raiz) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function enLinea(t) {
    return esc(t)
      .replace(/\*(\S(?:[^*\n]*?\S)?)\*/g, '<strong>$1</strong>')
      .replace(/(^|[^\w])_(\S(?:[^_\n]*?\S)?)_(?=$|[^\w])/g, '$1<em>$2</em>');
  }

  // Texto con formato → HTML seguro. estiloLista: estilo en línea para <ul> (los correos no leen CSS externo).
  function html(texto, estiloLista) {
    const lineas = String(texto == null ? '' : texto).replace(/\r\n?/g, '\n').split('\n');
    const partes = [];
    let lista = null, parrafo = [];
    const cerrarParrafo = () => { if (parrafo.length) { partes.push(parrafo.map(enLinea).join('<br>')); parrafo = []; } };
    const cerrarLista = () => { if (lista) { partes.push(`<ul${estiloLista ? ` style="${estiloLista}"` : ''}>${lista.map((l) => `<li>${enLinea(l)}</li>`).join('')}</ul>`); lista = null; } };
    for (const l of lineas) {
      const m = /^\s*[-•]\s+(.*)$/.exec(l);
      if (m) { cerrarParrafo(); (lista = lista || []).push(m[1]); continue; }
      cerrarLista();
      if (!l.trim()) { cerrarParrafo(); if (partes.length && partes[partes.length - 1] !== '<span class="sep"></span>') partes.push('<span class="sep"></span>'); continue; }
      parrafo.push(l);
    }
    cerrarParrafo(); cerrarLista();
    while (partes[partes.length - 1] === '<span class="sep"></span>') partes.pop();
    return partes.map((p) => (p === '<span class="sep"></span>' ? '<span style="display:block;height:8px"></span>' : p)).join('');
  }

  // Sin marcas (para lugares que no muestran formato, p. ej. el calendario).
  const plano = (texto) => String(texto == null ? '' : texto).replace(/\*(\S(?:[^*\n]*?\S)?)\*/g, '$1').replace(/(^|[^\w])_(\S(?:[^_\n]*?\S)?)_(?=$|[^\w])/g, '$1$2').replace(/^\s*[-•]\s+/gm, '• ');

  const Formato = { html, plano, esc };
  if (typeof module !== 'undefined' && module.exports) module.exports = Formato;
  else raiz.Formato = Formato;
})(typeof window !== 'undefined' ? window : this);
