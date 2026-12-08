/**
 * Portal de Partners · Revisión automática de pedidos de factura
 * ----------------------------------------------------------------
 * Corre en Google Apps Script con TU cuenta de Gmail (la que manda los mails).
 * Cada hora:
 *   1. Busca en "Enviados" el mail de cada pedido de factura que abriste desde el portal
 *      y guarda cuándo lo mandaste.
 *   2. Mira si el partner respondió en ese hilo y guarda cuándo.
 *   3. Si en la respuesta vino un adjunto (PDF o imagen), lo sube como factura
 *      del partner en el portal (queda "Presentada" para que la revises).
 *
 * Configuración (una sola vez): ver README, sección "Revisión automática de mails".
 * Propiedades del script: SUPABASE_URL y SUPABASE_SERVICE_KEY.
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
  const fila = sb_(cfg, 'post', '/rest/v1/facturas', {
    partner_id: pedido.partner_id,
    archivo_path: path,
    fecha_emision: Utilities.formatDate(msg.getDate(), ZONA, 'yyyy-MM-dd'),
    importe: pedido.monto,
    estado: 'presentada',
    origen: 'mail',
  }, { Prefer: 'return=representation' });
  return fila[0].id;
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
