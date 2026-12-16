/**
 * Portal de Partners · Revisión automática de pedidos de factura
 * ----------------------------------------------------------------
 * Corre en Google Apps Script con TU cuenta de Gmail (la que manda los mails).
 * Cada hora:
 *   1. Busca en "Enviados" el mail de cada pedido de factura que abriste desde el portal
 *      y guarda cuándo lo mandaste.
 *   2. Mira si el partner respondió en ese hilo y guarda cuándo.
 *   3. Si en la respuesta vino un adjunto (PDF o imagen), lo sube como factura
 *      del partner en el portal (queda "Presentada" para que la revises). Del PDF lee
 *      número, CUIT e importe de la factura.
 *   4. Lee los avisos de pago de Comandarina (notifications@fu.do, "Aviso de pago N° XXXX"),
 *      asocia cada orden de pago a su factura (por número imputado y, si no, por CUIT),
 *      sube el PDF como comprobante y marca factura, pedido y cuotas como pagados.
 *      Si lo pagado no coincide con el premio, guarda la diferencia. El "Total Pagado" de la
 *      orden ya incluye las retenciones: se guardan aparte y no cuentan como diferencia.
 *
 * Configuración (una sola vez): ver README, sección "Revisión automática de mails".
 * Propiedades del script: SUPABASE_URL y SUPABASE_SERVICE_KEY.
 * Servicio avanzado: Drive API (v3), para leer el texto de los PDF.
 */

const ZONA = 'America/Argentina/Buenos_Aires';
const DIAS_BUSCAR_ENVIO = 14;     // si en 14 días no aparece el mail enviado, el pedido se descarta
const TIPOS_OK = ['application/pdf', 'image/jpeg', 'image/png', 'application/xml', 'text/xml'];
const TAMANO_MIN = 8 * 1024;      // ignora logos/firmas chicos

function revisarPedidos() {
  const cfg = config_();
  const yo = Session.getEffectiveUser().getEmail().toLowerCase();
  const pedidos = sb_(cfg, 'get',
    '/rest/v1/pedidos_factura?estado=in.(abierto,enviado,respondido)&select=*,partners(email,nombre)&order=creado_en');
  Logger.log('Pedidos a revisar: ' + pedidos.length);

  pedidos.forEach(function (p) {
    try {
      const cambios = { revisado_en: new Date().toISOString() };
      const email = (p.partners && p.partners.email || '').toLowerCase();
      const creado = new Date(p.creado_en);
      let hilo = p.gmail_thread_id ? GmailApp.getThreadById(p.gmail_thread_id) : null;

      // 1) ¿Ya lo mandó? Buscamos en Enviados el hilo con ese asunto y destinatario.
      if (!hilo) {
        const desde = Utilities.formatDate(new Date(creado.getTime() - 86400000), ZONA, 'yyyy/MM/dd');
        const q = 'in:sent to:' + email + ' subject:"Consolidado premios" after:' + desde;
        const hilos = GmailApp.search(q, 0, 20);
        hilo = hilos
          .filter(function (h) {
            const m = h.getMessages()[0];
            return m.getFrom().toLowerCase().indexOf(yo) >= 0 && m.getDate() >= new Date(creado.getTime() - 10 * 60000);
          })
          .sort(function (a, b) { return a.getMessages()[0].getDate() - b.getMessages()[0].getDate(); })[0] || null;
        if (hilo) {
          const existe = sb_(cfg, 'get', '/rest/v1/pedidos_factura?select=id&gmail_thread_id=eq.' + encodeURIComponent(hilo.getId()));
          if (existe.length && existe[0].id !== p.id) hilo = null;   // ese hilo ya es de otro pedido
        }
        if (hilo) {
          cambios.gmail_thread_id = hilo.getId();
          cambios.enviado_en = primerMioEn_(hilo, yo).toISOString();
          cambios.estado = 'enviado';
        } else if ((new Date() - creado) / 86400000 > DIAS_BUSCAR_ENVIO) {
          cambios.estado = 'descartado';
        }
      }

      // 2) ¿Respondió? 3) ¿Mandó la factura?
      if (hilo) {
        const enviado = new Date(cambios.enviado_en || p.enviado_en);
        const respuestas = hilo.getMessages().filter(function (m) {
          return m.getDate() > enviado && m.getFrom().toLowerCase().indexOf(yo) < 0 && !m.isDraft()
            && !/mailer-daemon|postmaster/i.test(m.getFrom());   // los rebotes no cuentan como respuesta
        });
        if (respuestas.length) {
          if (!p.respondido_en) cambios.respondido_en = respuestas[0].getDate().toISOString();
          cambios.estado = 'respondido';
          if (!p.factura_id) {
            const adj = buscarAdjunto_(respuestas);
            if (adj) {
              const facturaId = subirFactura_(cfg, p, adj.att, adj.msg);
              cambios.factura_id = facturaId;
              cambios.estado = 'factura';
            }
          } else {
            cambios.estado = 'factura';
          }
        }
      }
      sb_(cfg, 'patch', '/rest/v1/pedidos_factura?id=eq.' + p.id, cambios);
      Logger.log('Pedido ' + p.id + ' (' + (p.partners && p.partners.nombre) + '): ' + (cambios.estado || p.estado));
    } catch (e) {
      Logger.log('Error en pedido ' + p.id + ': ' + e);
    }
  });

  // Mismo disparador horario: después de los pedidos, los avisos de pago.
  try { revisarAvisosPago(); } catch (e) { Logger.log('Error revisando avisos de pago: ' + e); }
}

function primerMioEn_(hilo, yo) {
  const m = hilo.getMessages().filter(function (x) { return x.getFrom().toLowerCase().indexOf(yo) >= 0; })[0];
  return m ? m.getDate() : hilo.getMessages()[0].getDate();
}

function buscarAdjunto_(mensajes) {
  for (let i = 0; i < mensajes.length; i++) {
    const atts = mensajes[i].getAttachments({ includeInlineImages: false })
      .filter(function (a) { return TIPOS_OK.indexOf(a.getContentType()) >= 0 && a.getSize() >= TAMANO_MIN; })
      .sort(function (a, b) { return (b.getContentType() === 'application/pdf') - (a.getContentType() === 'application/pdf'); });
    if (atts.length) return { att: atts[0], msg: mensajes[i] };
  }
  return null;
}

function subirFactura_(cfg, pedido, att, msg) {
  const limpio = att.getName().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_');
  const path = pedido.partner_id + '/mail-' + pedido.id + '-' + Date.now() + '-' + limpio;
  const r = UrlFetchApp.fetch(cfg.url + '/storage/v1/object/facturas/' + path, {
    method: 'post', contentType: att.getContentType(), payload: att.getBytes(),
    headers: headers_(cfg, { 'x-upsert': 'true' }), muteHttpExceptions: true,
  });
  if (r.getResponseCode() >= 300) throw new Error('Storage ' + r.getResponseCode() + ': ' + r.getContentText());
  // Número, CUIT e importe salen del PDF (si se puede leer); si no, queda el monto del pedido.
  let datos = {};
  if (att.getContentType() === 'application/pdf') {
    try { datos = leerFactura_(textoPdf_(att.copyBlob())); } catch (e) { Logger.log('No se pudo leer la factura: ' + e); }
  }
  const fila = sb_(cfg, 'post', '/rest/v1/facturas', {
    partner_id: pedido.partner_id,
    archivo_path: path,
    numero: datos.numero || null,
    cuit: datos.cuit || null,
    fecha_emision: datos.fecha || Utilities.formatDate(msg.getDate(), ZONA, 'yyyy-MM-dd'),
    importe: datos.importe != null ? datos.importe : pedido.monto,
    estado: 'presentada',
    origen: 'mail',
  }, { Prefer: 'return=representation' });
  return fila[0].id;
}

// =====================================================================
// Avisos de pago de Comandarina → comprobante de pago en el portal
// =====================================================================
const AVISOS_QUERY = 'from:notifications@fu.do subject:"Aviso de pago" has:attachment';
const AVISOS_DIAS = 30;                          // en la corrida horaria mira los últimos 30 días
const ETIQUETA_PAGO = 'Portal/Pago procesado';
const CUIT_COMANDARINA = '30717739236';
const MAX_MS = 4.5 * 60 * 1000;                  // Apps Script corta a los 6 minutos
// Respaldo: BBVA manda el PDF de cada minuta ("1234_0001503.pdf") con lo transferido NETO.
// Se usa solo si en BBVA_ESPERA_HS no llegó el aviso de Comandarina de esa minuta (que es más completo).
const BBVA_QUERY = 'from:avisos@bbva.com.ar subject:"Servicio de Pago a Proveedores" has:attachment';
const BBVA_ESPERA_HS = 48;

/** Corrida horaria (la llama revisarPedidos). */
function revisarAvisosPago(opciones) {
  opciones = opciones || {};
  const cfg = config_();
  const inicio = Date.now();
  const q = AVISOS_QUERY + (opciones.desde ? ' after:' + opciones.desde : ' newer_than:' + AVISOS_DIAS + 'd');
  const hilos = GmailApp.search(q, 0, 100);
  const ctx = { facturas: null, partners: null, completadas: false, seco: !!opciones.seco, inicio: inicio };
  const res = { nuevos: 0, asociados: 0, sinAsociar: 0, yaProcesados: 0, bbvaEsperando: 0, errores: 0 };
  let etiqueta = null;

  const bbva = GmailApp.search(BBVA_QUERY + (opciones.desde ? ' after:' + opciones.desde : ' newer_than:' + AVISOS_DIAS + 'd'), 0, 100);
  // Primero los de Comandarina: si hay de los dos para la misma minuta, gana el más completo.
  hilos.map(function (h) { return [h, procesarAviso_]; }).concat(bbva.map(function (h) { return [h, procesarAvisoBbva_]; })).forEach(function (par) {
    const hilo = par[0];
    hilo.getMessages().forEach(function (msg) {
      if (Date.now() - inicio > MAX_MS) return;            // lo que falte, en la próxima corrida
      try {
        const r = par[1](cfg, msg, ctx, opciones);
        if (r === 'ya') res.yaProcesados++;
        else if (r === 'esperando') res.bbvaEsperando++;
        else if (r === 'asociado') { res.nuevos++; res.asociados++; }
        else if (r === 'sin_asociar') { res.nuevos++; res.sinAsociar++; }
        if ((r === 'ya' || r === 'asociado' || r === 'sin_asociar') && !ctx.seco) {
          etiqueta = etiqueta || GmailApp.getUserLabelByName(ETIQUETA_PAGO) || GmailApp.createLabel(ETIQUETA_PAGO);
          hilo.addLabel(etiqueta);
        }
      } catch (e) {
        res.errores++;
        Logger.log('Error en el aviso "' + msg.getSubject() + '": ' + e);
      }
    });
  });
  Logger.log('Avisos de pago' + (ctx.seco ? ' (PRUEBA, no se guardó nada)' : '') + ': ' + JSON.stringify(res));
  return res;
}

/** Carga ya los PDFs de BBVA de los últimos días, sin esperar el aviso de Comandarina. */
function cargarBbvaYa() { return revisarAvisosPago({ desde: '2026/12/14', bbvaYa: true }); }
function probarBbvaYa() { return revisarAvisosPago({ desde: '2026/12/14', bbvaYa: true, seco: true }); }

/** Para cargar avisos viejos. Ej.: cargarAvisos15Dic() o cargarAvisosDesde('2026/12/14'). */
function cargarAvisosDesde(desde) { return revisarAvisosPago({ desde: desde }); }
function cargarAvisos15Dic() { return cargarAvisosDesde('2026/12/14'); }
/** Igual que la carga, pero solo muestra en el registro qué haría. No escribe nada. */
function probarAvisos15Dic() { return revisarAvisosPago({ desde: '2026/12/14', seco: true }); }

function procesarAviso_(cfg, msg, ctx) {
  const asunto = msg.getSubject() || '';
  const mNro = asunto.match(/Aviso de pago\s*N\s*[°º.]?\s*(\d+)/i);
  if (!mNro) return 'ignorado';
  const msgId = msg.getId();

  // No procesar dos veces: ni el mismo mail ni la misma orden de pago (minuta).
  const ya = sb_(cfg, 'get', '/rest/v1/pagos_partner?select=id&or=(gmail_message_id.eq.' + msgId + ',minuta.eq.' + mNro[1] + ')');
  if (ya.length) return 'ya';

  const pdfs = msg.getAttachments({ includeInlineImages: false }).filter(function (a) {
    return a.getContentType() === 'application/pdf' || /\.pdf$/i.test(a.getName());
  }).sort(function (a, b) { return /orden de pago/i.test(b.getName()) - /orden de pago/i.test(a.getName()); });
  const pdf = pdfs[0] || null;

  let d = { minuta: mNro[1] };
  let match = { motivo: 'El mail no trae el PDF de la orden de pago' };
  if (pdf) {
    d = leerOrdenPago_(textoPdf_(pdf.copyBlob()), asunto, nombreDestinatario_(msg));
    if (d.minuta !== mNro[1]) Logger.log('Ojo: el asunto dice N° ' + mNro[1] + ' y el PDF ' + d.minuta + '. Uso el del asunto.');
    d.minuta = mNro[1];
    match = buscarFactura_(cfg, d, ctx);
  }
  return registrarPago_(cfg, msg, ctx, d, pdf, match, 'comandarina');
}

/** PDF del banco ("2082_0001503.pdf"): minuta, fecha, destinatario, CUIT y total transferido (neto). */
function procesarAvisoBbva_(cfg, msg, ctx, opciones) {
  const pdf = msg.getAttachments({ includeInlineImages: false }).filter(function (a) { return /_0*\d+\.pdf$/i.test(a.getName()); })[0];
  if (!pdf) return 'ignorado';
  const minuta = String(+pdf.getName().match(/_0*(\d+)\.pdf$/i)[1]);
  const msgId = msg.getId();
  const ya = sb_(cfg, 'get', '/rest/v1/pagos_partner?select=id&or=(gmail_message_id.eq.' + msgId + ',minuta.eq.' + minuta + ')');
  if (ya.length) return 'ya';
  if (!(opciones && opciones.bbvaYa) && Date.now() - msg.getDate().getTime() < BBVA_ESPERA_HS * 3600 * 1000) return 'esperando';

  const d = leerOrdenBbva_(textoPdf_(pdf.copyBlob()));
  d.minuta = minuta;
  return registrarPago_(cfg, msg, ctx, d, pdf, buscarFactura_(cfg, d, ctx), 'bbva');
}

function registrarPago_(cfg, msg, ctx, d, pdf, match, fuente) {
  const msgId = msg.getId();
  const ret = d.retenciones || 0;
  const desc = (fuente === 'bbva' ? 'BBVA ' : 'OP ') + d.minuta + ' · ' + (d.proveedor || '?') + ' · CUIT ' + (d.cuit || '?') + ' · $' + d.total +
    (ret ? ' (incluye retenciones $' + ret + ')' : '') + ' · ' + (d.comprobante || 'sin comprobante');
  if (ctx.seco) {
    Logger.log(desc + ' → ' + (match.factura ? 'factura #' + match.factura.id + ' (' + match.factura.numero + ')' : 'SIN ASOCIAR: ' + match.motivo));
    return match.factura ? 'asociado' : 'sin_asociar';
  }

  let path = null;
  if (pdf) {
    path = (match.partner_id || 'pagos-sin-asociar') + '/comprobantes/orden-de-pago-' + d.minuta + '.pdf';
    subirArchivo_(cfg, path, pdf.copyBlob(), 'application/pdf');
  }
  let fila;
  try {
    fila = sb_(cfg, 'post', '/rest/v1/pagos_partner', {
      gmail_message_id: msgId,
      gmail_thread_id: msg.getThread().getId(),
      minuta: d.minuta,
      fecha: d.fecha || Utilities.formatDate(msg.getDate(), ZONA, 'yyyy-MM-dd'),
      proveedor: d.proveedor || null,
      cuit: d.cuit || null,
      total_pagado: d.total,
      total_imputado: d.imputado != null ? d.imputado : null,
      retenciones: d.retenciones || null,
      fuente: fuente,
      comprobante: d.comprobante || null,
      archivo_path: path,
      partner_id: match.partner_id || null,
      estado: 'sin_asociar',
      motivo: match.factura ? null : match.motivo,
    }, { Prefer: 'return=representation' })[0];
  } catch (e) {
    if (/23505|duplicate key/.test(String(e))) return 'ya';   // otra corrida lo cargó recién
    throw e;
  }

  if (!match.factura) { Logger.log(desc + ' → sin asociar: ' + match.motivo); return 'sin_asociar'; }
  const r = sb_(cfg, 'post', '/rest/v1/rpc/aplicar_pago_partner', { p_pago: fila.id, p_factura: match.factura.id });
  match.factura.estado = 'pagada';
  match.factura.pago_numero = d.minuta;
  const dif = r && r.diferencia;
  Logger.log(desc + ' → factura #' + match.factura.id + (dif ? ' · DIFERENCIA $' + dif : ' · coincide') + (r && r.retenciones ? ' · retenciones $' + r.retenciones : ''));
  return 'asociado';
}

/**
 * Busca la factura que paga la orden: 1) por el número de comprobante imputado;
 * 2) si no aparece, por CUIT (del partner o de sus facturas) y su factura pendiente.
 * Devuelve { factura, partner_id, motivo }. Si hay dudas, no adivina: sin factura y con motivo.
 */
function buscarFactura_(cfg, d, ctx) {
  cargarCtx_(cfg, ctx);
  if (d.comprobantes && d.comprobantes.length > 1)
    return { motivo: 'La orden imputa ' + d.comprobantes.length + ' facturas (' + d.comprobantes.join(', ') + '): asociala a mano' };

  const clave = claveFactura_(d.comprobante);
  if (clave) {
    let fs = ctx.facturas.filter(function (f) { return claveFactura_(f.numero) === clave; });
    if (!fs.length) { completarFacturasSinNumero_(cfg, ctx); fs = ctx.facturas.filter(function (f) { return claveFactura_(f.numero) === clave; }); }
    if (fs.length > 1) {
      const c = digitos_(d.cuit);
      const porCuit = fs.filter(function (f) { return c && (digitos_(f.cuit) === c || digitos_(cuitPartner_(ctx, f.partner_id)) === c); });
      if (porCuit.length === 1) fs = porCuit;
      else return { motivo: 'Hay ' + fs.length + ' facturas con el número ' + d.comprobante };
    }
    if (fs.length === 1) return chequearFactura_(fs[0], d);
  }

  const cuit = digitos_(d.cuit);
  if (!cuit) return { motivo: 'No se pudo leer del PDF ni el comprobante imputado ni el CUIT' };
  completarFacturasSinNumero_(cfg, ctx);
  const pids = {};
  ctx.partners.forEach(function (p) { if (digitos_(p.fact_cuit) === cuit) pids[p.id] = true; });
  ctx.facturas.forEach(function (f) { if (digitos_(f.cuit) === cuit) pids[f.partner_id] = true; });
  const ids = Object.keys(pids);
  const nro = d.comprobante ? 'la factura ' + d.comprobante : 'el comprobante';
  if (!ids.length) return { motivo: 'No encontré ' + nro + ' ni un partner con CUIT ' + d.cuit };
  if (ids.length > 1) return { motivo: 'No encontré ' + nro + ' y el CUIT ' + d.cuit + ' está en ' + ids.length + ' partners' };
  const pend = ctx.facturas.filter(function (f) { return f.partner_id === ids[0] && f.estado === 'presentada'; });
  let elegida = pend.length === 1 ? pend[0] : null;
  if (!elegida && pend.length > 1) {
    const bruto = d.total;
    let igual = pend.filter(function (f) { return f.importe != null && Math.abs(+f.importe - bruto) < 1; });
    // BBVA trae el neto: vale una factura que lo supere en hasta un 10% (retenciones).
    if (!igual.length && d.neto) igual = pend.filter(function (f) { return f.importe != null && +f.importe - bruto >= 0 && +f.importe - bruto <= +f.importe * 0.10; });
    if (igual.length === 1) elegida = igual[0];
  }
  if (elegida) return { factura: elegida, partner_id: ids[0] };
  return { partner_id: ids[0], motivo: 'No encontré ' + nro + (pend.length
    ? '; el partner tiene ' + pend.length + ' facturas pendientes y ninguna coincide en importe'
    : '; el partner no tiene facturas pendientes de pago') };
}

function chequearFactura_(f, d) {
  if (f.estado === 'pagada' && f.pago_numero && f.pago_numero !== d.minuta)
    return { partner_id: f.partner_id, motivo: 'La factura ' + (f.numero || '#' + f.id) + ' ya figura pagada con la orden ' + f.pago_numero };
  return { factura: f, partner_id: f.partner_id };
}

function cargarCtx_(cfg, ctx) {
  if (ctx.facturas) return;
  ctx.facturas = sb_(cfg, 'get', '/rest/v1/facturas?select=id,partner_id,numero,cuit,importe,estado,archivo_path,pago_numero,creado_en&estado=neq.rechazada&order=creado_en.desc&limit=5000');
  ctx.partners = sb_(cfg, 'get', '/rest/v1/partners?select=id,nombre,fact_cuit&limit=5000');
}
function cuitPartner_(ctx, id) { const p = ctx.partners.filter(function (x) { return x.id === id; })[0]; return p ? p.fact_cuit : null; }

/** Facturas cargadas sin número (por ej. las que llegaron por mail antes de este cambio): lee su PDF una vez. */
function completarFacturasSinNumero_(cfg, ctx) {
  if (ctx.completadas) return;
  ctx.completadas = true;
  const hace = Date.now() - 200 * 86400000;
  ctx.facturas.filter(function (f) {
    return !f.numero && /\.pdf$/i.test(f.archivo_path || '') && new Date(f.creado_en).getTime() > hace;
  }).forEach(function (f) {
    if (Date.now() - ctx.inicio > MAX_MS - 60000) return;
    try {
      const datos = leerFactura_(textoPdf_(bajarArchivo_(cfg, f.archivo_path)));
      const cambios = {};
      if (datos.numero) cambios.numero = f.numero = datos.numero;
      if (datos.cuit) cambios.cuit = f.cuit = datos.cuit;
      if (datos.importe != null) cambios.importe = f.importe = datos.importe;
      if (datos.fecha) cambios.fecha_emision = datos.fecha;
      if (Object.keys(cambios).length && !ctx.seco) sb_(cfg, 'patch', '/rest/v1/facturas?id=eq.' + f.id, cambios);
      Logger.log('Factura #' + f.id + ' leída del PDF: ' + JSON.stringify(cambios));
    } catch (e) {
      Logger.log('No se pudo leer la factura #' + f.id + ': ' + e);
    }
  });
}

// ---------- Lectura de PDFs (funciones puras: se prueban fuera de Apps Script) ----------

/** Texto de un PDF: Drive lo convierte a Google Doc (temporal) y se borra enseguida. */
function textoPdf_(blob) {
  const f = Drive.Files.create({ name: 'portal-partners-tmp-' + Date.now(), mimeType: 'application/vnd.google-apps.document' },
    blob, { ocrLanguage: 'es', fields: 'id' });
  try { return DocumentApp.openById(f.id).getBody().getText(); }
  finally { try { Drive.Files.remove(f.id); } catch (e) { Logger.log('No se pudo borrar el temporal ' + f.id + ': ' + e); } }
}

const RE_MONTO = /(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})/;
function monto_(s) { return s == null ? null : Math.round(parseFloat(String(s).replace(/\./g, '').replace(',', '.')) * 100) / 100; }
function digitos_(s) { return String(s || '').replace(/\D/g, '') || null; }
function fmtCuit_(s) { const d = digitos_(s); return d && d.length === 11 ? d.slice(0, 2) + '-' + d.slice(2, 10) + '-' + d.slice(10) : s; }
function fechaIso_(m) { return m ? m[3] + '-' + m[2] + '-' + m[1] : null; }
function cuitsDe_(t) {
  const out = [];
  const re = /\b(\d{2})-?(\d{8})-?(\d)\b/g;
  let m;
  while ((m = re.exec(t))) { const c = m[1] + m[2] + m[3]; if (c !== CUIT_COMANDARINA && out.indexOf(c) < 0) out.push(c); }
  return out;
}
/** "FA-C 00001-00003932", "0001-00003932", "PV 1 Nro 3932" → "1-3932" (para comparar). */
function claveFactura_(s) {
  const m = String(s || '').match(/(\d{1,5})\s*-\s*(\d{1,8})(?!\d)/);
  return m ? (+m[1]) + '-' + (+m[2]) : null;
}

/** Orden de pago de Comandarina (PDF del "Aviso de pago"). */
function leerOrdenPago_(t, asunto, nombreMail) {
  t = String(t || '');
  const comp = [];
  const reC = /\b([A-Z]{1,3}-[A-Z])\s+(\d{4,5})-(\d{8})\b/g;
  let m;
  while ((m = reC.exec(t))) { const c = m[1] + ' ' + m[2] + '-' + m[3]; if (comp.indexOf(c) < 0) comp.push(c); }
  const prov = t.match(/Proveedor:[ \t]*([^\n]*\S)/);
  const nro = t.match(/N[úu]mero:\s*(\d+)/) || String(asunto || '').match(/N\s*[°º.]?\s*(\d+)/);
  const pag = t.match(new RegExp('Total Pagado[\\s\\S]{0,160}?' + RE_MONTO.source));
  const imp = t.match(new RegExp('Total Imputado[\\s\\S]{0,160}?' + RE_MONTO.source));
  const tot = pag || imp;
  const cuits = cuitsDe_(t);
  return {
    minuta: nro ? nro[1] : null,
    fecha: fechaIso_(t.match(/Fecha:\s*(\d{2})\/(\d{2})\/(\d{4})/)),
    // El nombre del destinatario del mail es el proveedor limpio; en el PDF convertido
    // a veces viene pegado a la dirección.
    proveedor: nombreMail || (prov ? prov[1].trim() : null),
    cuit: cuits.length ? fmtCuit_(cuits[0]) : null,
    total: tot ? monto_(tot[1]) : null,               // "Total Pagado": bruto, incluye retenciones
    imputado: imp ? monto_(imp[1]) : null,
    retenciones: retencionesDe_(t),                   // líneas "Retención ..." (no van al banco)
    comprobante: comp[0] || null,
    comprobantes: comp,
  };
}

/** Minuta de BBVA Pago a Proveedores (PDF del banco). TOTAL es lo transferido, neto de retenciones. */
function leerOrdenBbva_(t) {
  t = String(t || '').replace(/\r/g, '');
  const min = t.match(/MINUTA DE PAGO:\s*0*(\d+)\s+FECHA:\s*(\d{2})\/(\d{2})\/(\d{4})/i);
  // La segunda "RAZON SOCIAL" es el destinatario (la primera es Comandarina).
  const rs = []; const re = /RAZON SOCIAL:\s*(.+?)\s+CUIT\s*(\d{11})/gi; let m;
  while ((m = re.exec(t))) if (m[2] !== CUIT_COMANDARINA) rs.push(m);
  const tot = t.match(new RegExp('TOTAL\\s*\\$?\\s*' + RE_MONTO.source));
  return {
    minuta: min ? String(+min[1]) : null,
    fecha: min ? min[4] + '-' + min[3] + '-' + min[2] : null,
    proveedor: rs[0] ? rs[0][1].trim() : null,
    cuit: rs[0] ? fmtCuit_(rs[0][2]) : null,
    total: tot ? monto_(tot[1]) : null,
    neto: true,
    comprobante: null,
    comprobantes: [],
  };
}

/** Factura electrónica que manda el partner. */
// Suma las líneas "Retención Ganancias $ 38.656,60" (y similares) de la sección PAGOS.
function retencionesDe_(t) {
  const re = /Retenci[oó]n[^\n$]*\$\s*([\d.]+,\d{2})/gi;
  let m, s = 0;
  while ((m = re.exec(t))) s += monto_(m[1]) || 0;
  return Math.round(s * 100) / 100;
}

function leerFactura_(t) {
  t = String(t || '');
  const n = t.match(/\bPV\s*:?\s*(\d{1,5})\s*Nro\.?\s*:?\s*(\d{1,8})/i) ||
            t.match(/Punto de Venta:?\s*(\d{1,5})[\s\S]{0,60}?Comp\.?\s*Nro\.?:?\s*(\d{1,8})/i) ||
            t.match(/\b(\d{4,5})-(\d{8})\b/);
  const imp = t.match(new RegExp('Importe Total:?[\\s\\S]{0,160}?' + RE_MONTO.source, 'i'));
  const cuits = cuitsDe_(t);
  const pad = function (s, k) { s = String(+s); while (s.length < k) s = '0' + s; return s; };
  return {
    numero: n ? pad(n[1], 5) + '-' + pad(n[2], 8) : null,
    cuit: cuits.length ? fmtCuit_(cuits[0]) : null,
    importe: imp ? monto_(imp[1]) : null,
    fecha: fechaIso_(t.match(/Fecha de Emisi[óo]n:?\s*(\d{2})\/(\d{2})\/(\d{4})/i)),
  };
}

function nombreDestinatario_(msg) {
  const m = String(msg.getTo() || '').match(/^\s*"?([^"<]+?)"?\s*</);
  return m ? m[1].trim() : null;
}

// ---------- Storage ----------
function subirArchivo_(cfg, path, blob, tipo) {
  const r = UrlFetchApp.fetch(cfg.url + '/storage/v1/object/facturas/' + path, {
    method: 'post', contentType: tipo, payload: blob.getBytes(),
    headers: headers_(cfg, { 'x-upsert': 'true' }), muteHttpExceptions: true,
  });
  if (r.getResponseCode() >= 300) throw new Error('Storage ' + r.getResponseCode() + ': ' + r.getContentText());
}
function bajarArchivo_(cfg, path) {
  const r = UrlFetchApp.fetch(cfg.url + '/storage/v1/object/facturas/' + path, { headers: headers_(cfg), muteHttpExceptions: true });
  if (r.getResponseCode() >= 300) throw new Error('Storage ' + r.getResponseCode() + ' al bajar ' + path);
  return r.getBlob().setContentType('application/pdf');
}

// ---------- Supabase ----------
function config_() {
  const pr = PropertiesService.getScriptProperties();
  const url = (pr.getProperty('SUPABASE_URL') || '').replace(/\/$/, '');
  const key = pr.getProperty('SUPABASE_SERVICE_KEY') || '';
  if (!url || !key) throw new Error('Faltan SUPABASE_URL o SUPABASE_SERVICE_KEY en Propiedades del script.');
  return { url: url, key: key };
}
function headers_(cfg, extra) {
  const h = { apikey: cfg.key };
  if (cfg.key.indexOf('eyJ') === 0) h.Authorization = 'Bearer ' + cfg.key;
  Object.keys(extra || {}).forEach(function (k) { h[k] = extra[k]; });
  return h;
}
function sb_(cfg, metodo, ruta, cuerpo, extra) {
  const opts = { method: metodo, headers: headers_(cfg, extra), muteHttpExceptions: true };
  if (cuerpo !== undefined) { opts.contentType = 'application/json'; opts.payload = JSON.stringify(cuerpo); }
  const r = UrlFetchApp.fetch(cfg.url + ruta, opts);
  if (r.getResponseCode() >= 300) throw new Error(metodo.toUpperCase() + ' ' + ruta + ' → ' + r.getResponseCode() + ': ' + r.getContentText());
  const t = r.getContentText();
  return t ? JSON.parse(t) : null;
}

// ---------- Configuración ----------
/** Correr UNA vez: autoriza el script y lo deja programado cada hora. */
function instalar() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'revisarPedidos') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('revisarPedidos').timeBased().everyHours(1).create();
  revisarPedidos();
  Logger.log('Listo: se va a revisar cada hora.');
}
