/* Fudo Partners — portal de partners (vanilla JS + Supabase) */
(() => {
  "use strict";

  const CFG = window.PORTAL_CONFIG || {};
  const HASH_INICIAL = location.hash || "";
  const FLUJO_PASSWORD = /type=(invite|recovery)/.test(HASH_INICIAL);
  const ES_INVITACION = /type=invite/.test(HASH_INICIAL);
  const app = document.getElementById("app");

  if (!window.supabase || !CFG.SUPABASE_URL || CFG.SUPABASE_URL.includes("TU-PROYECTO")) {
    app.replaceChildren(el("div", { class: "center-screen" },
      el("div", { class: "auth-card" },
        el("h1", { text: "Falta configurar el portal" }),
        el("p", { class: "sub", text: "Completá SUPABASE_URL y SUPABASE_ANON_KEY en web/config.js." }))));
    return;
  }

  const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, detectSessionInUrl: true, flowType: "implicit" },
  });

  // ===================================================================
  // Helpers
  // ===================================================================
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
      else if (k === "value") n.value = v;
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat(Infinity)) {
      if (c == null || c === false) continue;
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return n;
  }

  const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const fecha = (d) => { if (!d) return "—"; const [y, m, dd] = String(d).slice(0, 10).split("-"); return `${dd}/${m}/${y}`; };
  const mes = (d) => { if (!d) return "—"; const [y, m] = String(d).split("-"); return `${MESES[+m - 1]} ${y}`; };
  const fmtNum = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 });
  const plata = (n) => (n == null || n === "" ? "—" : "$ " + fmtNum.format(+n));
  const FMT_FECHA_HORA = { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short", hourCycle: "h23" };
  const hoyISO = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
  const mesActual = () => hoyISO().slice(0, 7) + "-01";
  const pl = (n, uno, varios) => `${fmtNum.format(n)} ${n === 1 ? uno : varios}`;
  const norm = (s) => (s || "").toString().normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  // Misma regla que el sync: con "partner" → lo que sigue ("FUDO.PARTNER-GIUPPONE" → "giuppone");
  // sin "partner" → el código completo sin signos ("AFILIADO.AZZI" → "afiliadoazzi").
  function claveCodigo(c) {
    c = (c || "").trim().toLowerCase();
    const m = c.match(/partner(.*)$/);
    const r = (m ? m[1] : c).replace(/[^a-z0-9]/g, "");
    return r || null;
  }
  const CUOTAS_TIPO = { partner: 5, afiliado: 3, seguimiento: 0 };
  const TIPO_LBL = { partner: "Partner · 5 meses", afiliado: "Afiliado · 3 meses", seguimiento: "Solo seguimiento" };
  const cuotasDe = (p) => CUOTAS_TIPO[p?.tipo || "partner"] ?? 5;
  const limpiarCodigo = (c) => (c || "").trim().toUpperCase().replace(/\s+/g, "");

  function toast(msg, ms = 2800) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), ms);
  }

  async function traerTodo(query) {
    // Supabase devuelve hasta 1000 filas por pedido: paginamos.
    const out = []; const paso = 1000;
    for (let desde = 0; ; desde += paso) {
      const { data, error } = await query().range(desde, desde + paso - 1);
      if (error) throw error;
      out.push(...data);
      if (data.length < paso) return out;
    }
  }

  const ESTADO_CUENTA = {
    cliente: ["Cliente", "b-verde"], en_proceso: ["En proceso", "b-azul"],
    baja: ["Baja", "b-gris"], perdida: ["Perdida", "b-rojo"],
  };
  const infoCuenta = (c) => c ? el("span", { class: "info-cta" }, badgeCuenta(c.estado),
    el("span", { class: "muted num", text: c.fecha_alta ? " Cliente ganado el " + fecha(c.fecha_alta) : " Sin fecha de alta" }),
    c.premio_saldado ? [" ", badgeSaldado()] : null) : null;
  const badgeSaldado = () => el("span", { class: "badge b-verde", text: "Premio pagado completo" });
  const badgeCuenta = (e) => { const [t, c] = ESTADO_CUENTA[e] || [e, "b-gris"]; return el("span", { class: "badge " + c, text: t }); };

  function estadoPremio(p) {
    if (p.estado === "pagado") return "pagado";
    if (p.estado === "cancelado") return "cancelado";
    return p.periodo <= mesActual() ? "a_cobrar" : "proximo";
  }
  const ESTADO_PREMIO = {
    pagado: ["Pagado", "b-verde"], a_cobrar: ["A cobrar", "b-ambar"],
    proximo: ["Próximo", "b-azul"], cancelado: ["Cancelado", "b-gris"],
  };
  const badgePremio = (p) => { const [t, c] = ESTADO_PREMIO[estadoPremio(p)]; return el("span", { class: "badge " + c, text: t }); };

  const ESTADO_FACTURA = { presentada: ["Presentada", "b-azul"], pagada: ["Pagada", "b-verde"], rechazada: ["Rechazada", "b-rojo"] };
  const badgeFactura = (e) => { const [t, c] = ESTADO_FACTURA[e] || [e, "b-gris"]; return el("span", { class: "badge " + c, text: t }); };
  // Pago de la factura (orden de pago de Comandarina): la diferencia con el premio se muestra, no se esconde.
  const difTxt = (n) => (n > 0 ? "+" : "−") + plata(Math.abs(n));
  const badgePagoFactura = (f) => f.estado === "pagada" && f.pago_diferencia
    ? el("span", { class: "badge b-rojo", title: `Pagado ${plata(f.pago_importe)} · premio ${plata(f.pago_esperado)}`, text: "Pagada · diferencia " + difTxt(+f.pago_diferencia) })
    : badgeFactura(f.estado);
  const detallePago = (f) => f?.pago_numero ? el("div", { class: "muted small", text: `Orden de pago N° ${f.pago_numero} · ${fecha(f.pago_fecha)} · pagado ${plata(f.pago_importe)}` +
    (f.pago_retenciones ? ` (retenciones ${plata(f.pago_retenciones)} · transferido ${plata(f.pago_importe - f.pago_retenciones)})` : "") +
    (f.pago_diferencia ? ` · premio ${plata(f.pago_esperado)}` : "") }) : null;
  const btnComprobante = (f, cls = "btn-link") => f?.comprobante_path ? el("button", { class: cls, onclick: () => abrirArchivo(f.comprobante_path) }, "Ver comprobante") : null;

  async function abrirArchivo(path) {
    const w = window.open("", "_blank");
    const { data, error } = await sb.storage.from("facturas").createSignedUrl(path, 300);
    if (error || !data) { if (w) w.close(); return toast("No se pudo abrir el archivo"); }
    if (w) w.location = data.signedUrl; else location.href = data.signedUrl;
  }

  const slugArchivo = (n) => norm(n).replace(/[^a-z0-9.\-_]/g, "-").replace(/-+/g, "-").slice(-80);

  // CSV de pagos: columnas account_id, mes (AAAA-MM-DD), dia_inicio, monto. Acepta "," o ";".
  function parsearCsvPagos(texto) {
    const lineas = texto.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
    if (lineas.length < 2) throw new Error("El archivo está vacío.");
    const sep = (lineas[0].match(/;/g) || []).length > (lineas[0].match(/,/g) || []).length ? ";" : ",";
    const partir = (l) => { const out = []; let cur = "", q = false;
      for (const ch of l) { if (ch === '"') q = !q; else if (ch === sep && !q) { out.push(cur); cur = ""; } else cur += ch; }
      out.push(cur); return out.map((x) => x.trim()); };
    const cab = partir(lineas[0]).map((h) => norm(h).trim().replace(/[\s-]+/g, "_").replace(/[^a-z_]/g, ""));
    const col = (n) => { const i = cab.indexOf(n); if (i < 0) throw new Error(`Falta la columna "${n}" en el archivo.`); return i; };
    const [iA, iM, iD, iMo] = [col("account_id"), col("mes"), col("dia_inicio"), col("monto")];
    const numero = (v) => { v = String(v).replace(/[^\d.,-]/g, "");
      if (v.includes(",") && v.includes(".")) v = v.lastIndexOf(",") > v.lastIndexOf(".") ? v.replace(/\./g, "").replace(",", ".") : v.replace(/,/g, "");
      else if (v.includes(",")) v = v.replace(",", ".");
      return Number(v); };
    return lineas.slice(1).map((l, n) => {
      const c = partir(l);
      const r = { account_id: parseInt(numero(c[iA]), 10), mes: String(c[iM]).slice(0, 10), dia_inicio: parseInt(numero(c[iD]), 10), monto: numero(c[iMo]) };
      if (!r.account_id || !/^\d{4}-\d{2}-\d{2}$/.test(r.mes) || !(r.dia_inicio >= 1 && r.dia_inicio <= 31) || !isFinite(r.monto))
        throw new Error(`Fila ${n + 2} con datos inválidos: ${l.slice(0, 80)}`);
      return r;
    });
  }

  function validarArchivo(f) {
    if (!f) return "Elegí un archivo.";
    if (f.size > 10 * 1024 * 1024) return "El archivo supera los 10 MB.";
    if (!/^(application\/pdf|image\/(png|jpeg))$/.test(f.type)) return "Subí un PDF, JPG o PNG.";
    return null;
  }

  function tabla(cols, filas, vacio) {
    if (!filas.length) return el("div", { class: "empty", text: vacio });
    return el("div", { class: "table-wrap" }, el("table", {},
      el("thead", {}, el("tr", {}, cols.map((c) => el("th", { class: c.r ? "r" : null, text: c.t })))),
      el("tbody", {}, filas)));
  }

  // Grilla estilo "Pago 1 … Pago N" por negocio (la usan el partner y el admin).
  // acciones (solo admin): { pagarCuota(p), pagarCuenta(ps), saldar(c, bool) }
  function grillaPremios(cuentasP, premiosP, N, acciones) {
    const porCuenta = new Map();
    premiosP.forEach((p) => { if (!porCuenta.has(p.cuenta_id)) porCuenta.set(p.cuenta_id, []); porCuenta.get(p.cuenta_id).push(p); });
    const lista = cuentasP
      .filter((c) => porCuenta.has(c.hubspot_deal_id) || c.premio_saldado || c.estado === "cliente" || c.estado === "baja")
      .sort((a, b) => String(b.fecha_alta || b.fecha_creacion || "").localeCompare(String(a.fecha_alta || a.fecha_creacion || "")));
    if (!lista.length) return el("div", { class: "empty", text: "Todavía no hay negocios con premios." });
    const cols = Array.from({ length: N }, (_, i) => i + 1);
    const info = (c) => { const ps = porCuenta.get(c.hubspot_deal_id) || [];
      return { pag: ps.filter((p) => p.estado === "pagado").length, cobrar: ps.filter((p) => estadoPremio(p) === "a_cobrar").length }; };
    const esCompleto = (c) => c.premio_saldado || (N > 0 && info(c).pag >= N);
    const enCurso = lista.filter((c) => !esCompleto(c)).sort((a, b) => (info(b).cobrar > 0) - (info(a).cobrar > 0));
    const completos = lista.filter(esCompleto);
    const fila = (c) => {
      const ps = porCuenta.get(c.hubspot_deal_id) || [];
      const porCuota = {}; ps.forEach((p) => { porCuota[p.cuota] = p; });
      const pagadas = ps.filter((p) => p.estado === "pagado").length;
      const aCobrar = ps.filter((p) => estadoPremio(p) === "a_cobrar");
      const completo = c.premio_saldado || (N > 0 && pagadas >= N);
      const celdas = cols.map((k) => {
        const p = porCuota[k];
        if (!p) return el("td", { class: "celda vacia" + (c.premio_saldado ? " saldada" : ""), text: c.premio_saldado ? "✓" : "—" });
        const e = estadoPremio(p);
        return el("td", { class: "celda " + e },
          el("div", { class: "c-monto num", text: plata(p.monto) }),
          el("div", { class: "c-mes", text: mes(p.periodo) }),
          e === "pagado" ? el("div", { class: "c-est", text: "Pagado " + (p.fecha_pago ? fecha(p.fecha_pago) : "") })
          : e === "a_cobrar" ? (acciones ? el("button", { class: "c-btn", title: "Marcar esta cuota como pagada hoy", onclick: () => acciones.pagarCuota(p) }, "Marcar pagada") : el("div", { class: "c-est", text: "A cobrar" }))
          : e === "proximo" ? el("div", { class: "c-est", text: "Próximo" })
          : el("div", { class: "c-est", text: "Cancelada" }));
      });
      const estado = completo
        ? [el("span", { class: "badge b-verde", text: "Completo" }), c.premio_saldado ? el("div", { class: "muted c-nota", text: "marcado como entregado" }) : null]
        : el("span", { class: "num estado-n", text: `${pagadas}/${N}` });
      return el("tr", {},
        el("td", { class: "negocio" },
          el("div", { class: "n-nombre", text: c.nombre }),
          el("div", { class: "muted n-sub" }, badgeCuenta(c.estado), " ", c.fecha_alta ? "Cliente ganado el " + fecha(c.fecha_alta) : "Sin fecha de alta")),
        celdas,
        el("td", { class: "c-estado" }, estado),
        acciones ? el("td", { class: "c-accion" },
          aCobrar.length ? el("button", { class: "btn btn-sm", onclick: () => acciones.pagarCuenta(aCobrar) }, `Pagar ${aCobrar.length === 1 ? "la pendiente" : "las " + aCobrar.length + " pendientes"}`) : null,
          c.premio_saldado
            ? el("button", { class: "btn-link", onclick: () => acciones.saldar(c, false) }, "Deshacer pagado completo")
            : !completo ? el("button", { class: "btn-link", onclick: () => acciones.saldar(c, true) }, "Ya está pagado completo") : null) : null);
    };
    const nCols = N + 2 + (acciones ? 1 : 0);
    const cuerpoCompletos = el("tbody", { class: "completos", hidden: true }, completos.map(fila));
    const filas = [
      el("tbody", {}, enCurso.length ? enCurso.map(fila)
        : el("tr", {}, el("td", { colspan: String(nCols), class: "empty", text: "No hay negocios con pagos en curso." }))),
      completos.length ? el("tbody", {}, el("tr", { class: "fila-grupo" }, el("td", { colspan: String(nCols) },
        el("button", { class: "grupo-toggle", onclick: (e) => {
          cuerpoCompletos.hidden = !cuerpoCompletos.hidden;
          e.currentTarget.querySelector(".chev").textContent = cuerpoCompletos.hidden ? "▸" : "▾";
        } }, el("span", { class: "chev", text: "▸" }), el("span", { class: "badge b-verde", text: "Completo" }),
          ` ${pl(completos.length, "negocio con el premio entregado", "negocios con el premio entregado")} por completo`,
          el("span", { class: "muted", text: " · ver / ocultar" }))))) : null,
      completos.length ? cuerpoCompletos : null,
    ];
    return el("div", { class: "table-wrap" }, el("table", { class: "grilla" },
      el("thead", {}, el("tr", {}, el("th", { text: "Negocio" }), cols.map((k) => el("th", { class: "c", text: "Pago " + k })),
        el("th", { class: "c", text: "Estado" }), acciones ? el("th", { text: "Acción" }) : null)),
      filas));
  }

  const leyenda = () => el("div", { class: "leyenda" },
    el("span", {}, el("i", { class: "sw pagado" }), "Pagado"), el("span", {}, el("i", { class: "sw a_cobrar" }), "A cobrar"),
    el("span", {}, el("i", { class: "sw proximo" }), "Próximo (el cliente pagó por adelantado)"), el("span", {}, "— sin pago del cliente todavía"));

  function tabs(defs, activa, onCambio) {
    return el("div", { class: "tabs", role: "tablist" }, defs.map((d) =>
      el("button", { class: "tab", role: "tab", "aria-selected": String(d.id === activa), onclick: () => onCambio(d.id) },
        d.t, d.n != null ? el("span", { class: "count", text: d.n }) : null)));
  }

  function kpi(lbl, val, hint) {
    return el("div", { class: "kpi" }, el("div", { class: "lbl", text: lbl }),
      el("div", { class: "val num", text: val }), hint ? el("div", { class: "hint", text: hint }) : null);
  }

  function topbar(subtitulo, email) {
    return el("header", { class: "topbar" }, el("div", { class: "topbar-in" },
      el("div", { class: "logo", text: "F" }),
      el("div", { class: "brand" }, "Fudo Partners", subtitulo ? el("small", { text: subtitulo }) : null),
      el("div", { class: "spacer" }),
      el("div", { class: "who" }, el("span", { class: "email", text: email })),
      el("button", { class: "btn btn-sm", onclick: async () => { await sb.auth.signOut(); vistaLogin(); } }, "Salir")));
  }

  function dialogo(titulo, cuerpo, botones) {
    const d = el("dialog", {},
      el("div", { class: "d-head", text: titulo }),
      el("div", { class: "d-body" }, cuerpo),
      el("div", { class: "d-foot" }, botones));
    d.addEventListener("close", () => d.remove());
    document.body.append(d); d.showModal();
    return d;
  }

  const pantallaCarga = () => app.replaceChildren(el("div", { class: "center-screen" }, el("div", { class: "spinner" })));

  // ===================================================================
  // Login, recupero y contraseña nueva
  // ===================================================================
  function tarjetaAuth(titulo, sub, ...contenido) {
    app.replaceChildren(el("main", { class: "center-screen" }, el("div", { class: "auth-card" },
      el("div", { class: "logo", text: "F" }), el("h1", { text: titulo }), el("p", { class: "sub", text: sub }), contenido)));
  }

  function vistaLogin(aviso) {
    const msg = el("div");
    if (aviso) msg.replaceChildren(el("div", { class: "msg msg-ok", text: aviso }));
    const email = el("input", { class: "input", type: "email", id: "email", autocomplete: "email", required: true, placeholder: "tu@email.com" });
    const pass = el("input", { class: "input", type: "password", id: "pass", autocomplete: "current-password", required: true });
    const btn = el("button", { class: "btn btn-primary btn-block", type: "submit" }, "Ingresar");
    const form = el("form", {
      onsubmit: async (e) => {
        e.preventDefault(); btn.disabled = true; msg.replaceChildren();
        const { data, error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
        btn.disabled = false;
        if (error) return msg.replaceChildren(el("div", { class: "msg msg-error", text: "Email o contraseña incorrectos." }));
        vistaInicio(data.session);
      },
    },
      msg,
      el("div", { class: "field" }, el("label", { for: "email", text: "Email" }), email),
      el("div", { class: "field" }, el("label", { for: "pass", text: "Contraseña" }), pass),
      btn);
    tarjetaAuth("Portal de Partners", "Ingresá para ver tus cuentas y premios", form,
      el("div", { class: "auth-foot" }, el("button", { class: "btn-link", type: "button", onclick: vistaOlvide }, "¿Olvidaste tu contraseña?")));
    email.focus();
  }

  function vistaOlvide() {
    const msg = el("div");
    const email = el("input", { class: "input", type: "email", id: "email", required: true, placeholder: "tu@email.com" });
    const btn = el("button", { class: "btn btn-primary btn-block", type: "submit" }, "Enviarme el link");
    tarjetaAuth("Recuperar contraseña", "Te mandamos un link para elegir una nueva",
      el("form", {
        onsubmit: async (e) => {
          e.preventDefault(); btn.disabled = true;
          await sb.auth.resetPasswordForEmail(email.value.trim(), { redirectTo: location.origin + location.pathname });
          btn.disabled = false;
          // Mismo mensaje exista o no la cuenta, para no revelar qué mails están registrados.
          msg.replaceChildren(el("div", { class: "msg msg-ok", text: "Si el mail está registrado, te llega un link en unos minutos. Revisá también spam." }));
        },
      }, msg, el("div", { class: "field" }, el("label", { for: "email", text: "Email" }), email), btn),
      el("div", { class: "auth-foot" }, el("button", { class: "btn-link", type: "button", onclick: () => vistaLogin() }, "Volver al login")));
  }

  function vistaNuevaPassword(esInvitacion) {
    const msg = el("div");
    const p1 = el("input", { class: "input", type: "password", id: "p1", autocomplete: "new-password", required: true, minlength: "8" });
    const p2 = el("input", { class: "input", type: "password", id: "p2", autocomplete: "new-password", required: true, minlength: "8" });
    const btn = el("button", { class: "btn btn-primary btn-block", type: "submit" }, esInvitacion ? "Crear contraseña y entrar" : "Guardar contraseña");
    tarjetaAuth(esInvitacion ? "¡Bienvenido/a!" : "Nueva contraseña",
      esInvitacion ? "Elegí una contraseña para tu cuenta de partner" : "Elegí tu nueva contraseña",
      el("form", {
        onsubmit: async (e) => {
          e.preventDefault(); msg.replaceChildren();
          if (p1.value.length < 8) return msg.replaceChildren(el("div", { class: "msg msg-error", text: "Usá al menos 8 caracteres." }));
          if (p1.value !== p2.value) return msg.replaceChildren(el("div", { class: "msg msg-error", text: "Las contraseñas no coinciden." }));
          btn.disabled = true;
          const { error } = await sb.auth.updateUser({ password: p1.value });
          btn.disabled = false;
          if (error) return msg.replaceChildren(el("div", { class: "msg msg-error", text: "No se pudo guardar. El link puede haber vencido: pedí uno nuevo." }));
          history.replaceState(null, "", location.pathname);
          const { data } = await sb.auth.getSession();
          toast("Contraseña guardada");
          vistaInicio(data.session);
        },
      }, msg,
        el("div", { class: "field" }, el("label", { for: "p1", text: "Contraseña (mínimo 8 caracteres)" }), p1),
        el("div", { class: "field" }, el("label", { for: "p2", text: "Repetila" }), p2), btn));
    p1.focus();
  }

  async function vistaInicio(session) {
    if (!session) return vistaLogin();
    pantallaCarga();
    const [adm, par, staff] = await Promise.all([
      sb.rpc("es_admin"),
      sb.from("partners").select("*").eq("user_id", session.user.id).maybeSingle(),
      sb.rpc("es_staff"),
    ]);
    if (adm.data === true) return vistaAdmin(session);
    if (par.data) return vistaPartner(session, par.data);
    if (staff.data === true) return vistaAdministracion(session);
    tarjetaAuth("Tu usuario no tiene acceso", "Escribinos a " + (CFG.CONTACTO_EMAIL || "tu contacto en Fudo") + " para habilitarlo.",
      el("button", { class: "btn btn-block", onclick: async () => { await sb.auth.signOut(); vistaLogin(); } }, "Salir"));
  }

  // ===================================================================
  // Sección ADMINISTRACIÓN (equipo de Finanzas + admin)
  // ===================================================================
  function panelAdministracion({ esAdmin, email }) {
    const caja = el("div", {}, el("div", { class: "center-pad" }, el("div", { class: "spinner" })));
    const st = { mes: null, filtro: "todas" };
    let partners = [], pedidos = [], facturas = [], equipo = [];
    const mesDe = (d) => (d ? String(d).slice(0, 7) + "-01" : null);
    const MESES_L = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
    const mesLargo = (d) => { const [y, m] = String(d).split("-"); return `${MESES_L[+m - 1]} ${y}`; };
    const fh = (d) => (d ? new Date(d).toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit" }) : "");

    async function cargar() {
      [partners, pedidos, facturas, equipo] = await Promise.all([
        traerTodo(() => sb.from("partners").select("id,nombre,email,ciudad,fact_razon_social,fact_cuit,fact_condicion_iva,fact_domicilio,pago_titular,pago_banco,pago_cbu,pago_alias,pago_nota").order("nombre")),
        traerTodo(() => sb.from("pedidos_factura").select("*").neq("estado", "descartado").order("creado_en", { ascending: false })),
        traerTodo(() => sb.from("facturas").select("*").order("creado_en", { ascending: false })),
        sb.from("equipo").select("*").order("nombre").then((r) => r.data || []),
      ]);
    }

    function filasDelMes() {
      const P = (id) => partners.find((x) => x.id === id) || { nombre: "—" };
      const usadas = new Set();
      const filas = pedidos.filter((x) => mesDe(x.enviado_en || x.creado_en) === st.mes).map((x) => {
        const f = x.factura_id ? facturas.find((y) => y.id === x.factura_id) : null;
        if (f) usadas.add(f.id);
        return { p: P(x.partner_id), pedido: x, factura: f };
      });
      // Facturas que llegaron ese mes sin pedido (subidas por el partner en el portal)
      facturas.filter((f) => !usadas.has(f.id) && mesDe(f.creado_en) === st.mes && !pedidos.some((x) => x.factura_id === f.id))
        .forEach((f) => filas.push({ p: P(f.partner_id), pedido: null, factura: f }));
      return filas.map((r) => {
        const llego = !!r.factura;
        const pagada = r.factura?.estado === "pagada" || r.pedido?.estado === "pagado";
        const monto = r.factura?.importe != null ? +r.factura.importe : +(r.pedido?.monto || 0);
        return { ...r, llego, pagada, monto };
      }).sort((a, b) => (a.llego - b.llego) || a.p.nombre.localeCompare(b.p.nombre));
    }

    const copiar = (txt, que) => el("button", { class: "btn-link", onclick: async () => { try { await navigator.clipboard.writeText(txt); toast(que + " copiado"); } catch { toast(txt); } } }, "copiar");

    function datosFact(p) {
      if (!p.fact_cuit && !p.fact_razon_social) return el("span", { class: "falta-txt", text: "Sin datos de facturación" });
      return [el("div", { class: "rs", text: p.fact_razon_social || "—" }),
        el("div", { class: "muted", text: [p.fact_cuit ? "CUIT " + p.fact_cuit : null, p.fact_condicion_iva].filter(Boolean).join(" · ") })];
    }
    function datosBanco(p) {
      if (!p.pago_cbu && !p.pago_alias) return el("span", { class: "falta-txt", text: "Sin datos bancarios" });
      return [p.pago_titular ? el("div", { class: "rs", text: p.pago_titular }) : null,
        p.pago_banco ? el("div", { class: "muted", text: p.pago_banco }) : null,
        p.pago_cbu ? el("div", { class: "nowrap" }, el("code", { text: p.pago_cbu }), " ", copiar(p.pago_cbu, "CBU")) : null,
        p.pago_alias ? el("div", { class: "nowrap" }, "Alias ", el("code", { text: p.pago_alias }), " ", copiar(p.pago_alias, "Alias")) : null,
        p.pago_nota ? el("div", { class: "muted small", text: p.pago_nota }) : null];
    }

    function resumenMail(filas) {
      const aPagar = filas.filter((r) => r.llego && !r.pagada);
      const faltan = filas.filter((r) => !r.llego);
      const total = aPagar.reduce((a, r) => a + r.monto, 0);
      const bloques = aPagar.map((r) => [
        `${(r.p.fact_razon_social || r.p.nombre).toUpperCase()} — Partner ${r.p.nombre}`,
        [r.p.fact_cuit ? "CUIT " + r.p.fact_cuit : null, r.p.fact_condicion_iva].filter(Boolean).join(" · "),
        `Factura ${r.factura.numero || "s/n"} · emitida ${fecha(r.factura.fecha_emision)} · ${plata(r.monto)}`,
        r.p.pago_cbu || r.p.pago_alias
          ? "Datos para el pago: " + [r.p.pago_titular, r.p.pago_banco, r.p.pago_cbu ? "CBU/CVU " + r.p.pago_cbu : null, r.p.pago_alias ? "Alias " + r.p.pago_alias : null].filter(Boolean).join(" · ")
          : "Datos para el pago: no los tenemos cargados, los pido.",
      ].filter(Boolean).join("\n"));
      const url = location.origin + location.pathname;
      return [
        "Hola equipo,", "",
        `Les paso el resumen de facturas de Partners de ${mesLargo(st.mes).toLowerCase()}.`, "",
        aPagar.length ? "FACTURAS RECIBIDAS PARA PAGAR" : "Todavía no llegó ninguna factura para pagar.", "",
        bloques.join("\n\n"), "",
        aPagar.length ? `Total a pagar: ${plata(total)} (${pl(aPagar.length, "factura", "facturas")})` : null, "",
        faltan.length ? "FACTURAS PENDIENTES DE LLEGAR" : null,
        ...faltan.map((r) => `• ${r.p.nombre} — ${plata(r.monto)}${r.pedido?.enviado_en ? " (pedida el " + fh(r.pedido.enviado_en) + ")" : ""}`),
        faltan.length ? "" : null,
        `Las facturas se pueden ver y descargar en el portal (sección Administración): ${url}`, "",
        "Gracias!", "Paula",
      ].filter((x) => x !== null).join("\n").replace(/\n{3,}/g, "\n\n");
    }

    function enviarResumen(filas) {
      const para = equipo.map((x) => x.email).join(",");
      const asunto = `Pago Partners ${mesLargo(st.mes)} — Resumen de facturas`;
      const cuerpo = resumenMail(filas);
      const base = `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}&view=cm&fs=1&to=${encodeURIComponent(para)}&su=${encodeURIComponent(asunto)}`;
      const url = base + "&body=" + encodeURIComponent(cuerpo);
      if (url.length > 7500) {
        navigator.clipboard.writeText(cuerpo).catch(() => {});
        window.open(base, "_blank", "noopener");
        toast("El resumen es largo: lo copié, pegalo en el mail con Cmd+V", 6000);
      } else {
        window.open(url, "_blank", "noopener");
      }
    }

    function descargarCSV(filas) {
      const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const head = ["Partner", "Razón social", "CUIT", "Condición IVA", "Monto", "Estado factura", "N° factura", "Emisión", "Pagada", "Titular", "Banco", "CBU/CVU", "Alias"];
      const lines = filas.map((r) => [r.p.nombre, r.p.fact_razon_social, r.p.fact_cuit, r.p.fact_condicion_iva, Math.round(r.monto),
        r.llego ? "Llegó" : "Pendiente", r.factura?.numero, r.factura?.fecha_emision, r.pagada ? "Sí" : "No",
        r.p.pago_titular, r.p.pago_banco, r.p.pago_cbu ? "'" + r.p.pago_cbu : "", r.p.pago_alias].map(q).join(";"));
      const blob = new Blob(["﻿" + [head.map(q).join(";"), ...lines].join("\n")], { type: "text/csv;charset=utf-8" });
      const a = el("a", { href: URL.createObjectURL(blob), download: `facturas-partners-${st.mes.slice(0, 7)}.csv` }); a.click();
    }

    function panelEquipo() {
      const filas = equipo.map((x) => el("tr", {},
        el("td", {}, el("div", { text: x.nombre }), el("div", { class: "muted", text: x.email })),
        el("td", {}, el("span", { class: "badge " + (!x.activo ? "b-gris" : x.user_id ? "b-verde" : "b-ambar"), text: !x.activo ? "Sin acceso" : x.user_id ? "Con acceso" : "Invitación pendiente" })),
        el("td", {}, el("button", { class: "btn btn-sm" + (x.activo ? "" : " btn-primary"), onclick: async () => {
          if (!x.activo && !confirm(`¿Darle acceso a ${x.nombre}? En la próxima sincronización le llega un mail para elegir su contraseña.`)) return;
          const { error } = await sb.from("equipo").update({ activo: !x.activo }).eq("email", x.email);
          if (error) return toast("No se pudo cambiar: " + error.message);
          x.activo = !x.activo; toast(x.activo ? `Acceso habilitado para ${x.nombre}` : `Acceso quitado a ${x.nombre}`); pintar();
        } }, x.activo ? "Quitar acceso" : "Dar acceso"))));
      return el("section", { class: "panel" },
        el("div", { class: "panel-head" }, el("h3", { text: "Equipo de Administración" }), el("div", { class: "spacer" }),
          el("span", { class: "muted", text: "Ven solo esta sección, sin poder modificar nada" })),
        tabla([{ t: "Persona" }, { t: "Acceso" }, { t: "" }], filas, "Sin personas cargadas."));
    }

    function pintar() {
      const meses = [...new Set([mesActual(), ...pedidos.map((x) => mesDe(x.enviado_en || x.creado_en)), ...facturas.map((f) => mesDe(f.creado_en))])].filter(Boolean).sort().reverse();
      if (!st.mes) st.mes = meses.find((m) => pedidos.some((x) => mesDe(x.enviado_en || x.creado_en) === m)) || meses[0];
      const todas = filasDelMes();
      const llegaron = todas.filter((r) => r.llego), faltan = todas.filter((r) => !r.llego), pagadas = todas.filter((r) => r.pagada);
      const suma = (arr) => arr.reduce((a, r) => a + r.monto, 0);
      const filas = todas.filter((r) => st.filtro === "todas" || (st.filtro === "faltan" ? !r.llego : st.filtro === "llegaron" ? r.llego && !r.pagada : r.pagada));

      const trs = filas.map((r) => {
        const f = r.factura, x = r.pedido;
        const dif = f && x && f.importe != null && x.monto != null && Math.abs(+f.importe - +x.monto) > 1;
        return el("tr", { class: r.llego ? "" : "fila-falta" },
          el("td", {}, el("div", { class: "rs", text: r.p.nombre }), el("div", { class: "muted", text: r.p.ciudad || "" })),
          el("td", {}, datosFact(r.p)),
          el("td", { class: "r num" }, el("div", { text: plata(r.monto) }), dif ? el("div", { class: "muted small", text: "pedido " + plata(x.monto) }) : null),
          el("td", {},
            r.llego
              ? [el("span", { class: "badge b-verde", text: "Llegó " + fh(f.creado_en) }),
                 el("div", { class: "muted small", text: [f.numero, f.fecha_emision ? "emitida " + fecha(f.fecha_emision) : null].filter(Boolean).join(" · ") }),
                 el("div", { class: "actions" },
                   el("button", { class: "btn-link", onclick: () => abrirArchivo(f.archivo_path) }, "Ver factura"),
                   btnComprobante(f))]
              : [el("span", { class: "badge b-ambar", text: "Pendiente" }),
                 el("div", { class: "muted small", text: x?.enviado_en ? `Pedida el ${fh(x.enviado_en)}${x.estado === "respondido" ? " · respondió sin factura" : ""}` : "Mail todavía no enviado" })]),
          el("td", {}, r.pagada ? (f ? badgePagoFactura({ ...f, estado: "pagada" }) : el("span", { class: "badge b-verde", text: "Pagada" })) : r.llego ? el("span", { class: "badge b-azul", text: "A pagar" }) : el("span", { class: "muted", text: "—" }),
            detallePago(f)),
          el("td", { class: "banco" }, datosBanco(r.p)));
      });

      const selMes = el("select", { class: "input", "aria-label": "Mes", onchange: (e) => { st.mes = e.target.value; pintar(); } },
        meses.map((m) => el("option", { value: m, selected: m === st.mes, text: mesLargo(m) })));
      const selFil = el("select", { class: "input", "aria-label": "Mostrar", onchange: (e) => { st.filtro = e.target.value; pintar(); } },
        [["todas", `Todas (${todas.length})`], ["faltan", `Pendientes de llegar (${faltan.length})`], ["llegaron", `Llegaron, a pagar (${llegaron.length - pagadas.filter((r) => r.llego).length})`], ["pagadas", `Pagadas (${pagadas.length})`]]
          .map(([v, t]) => el("option", { value: v, selected: st.filtro === v, text: t })));

      caja.replaceChildren(
        el("div", { class: "kpis" },
          kpi("Facturas esperadas", fmtNum.format(todas.length), plata(suma(todas))),
          kpi("Llegaron", fmtNum.format(llegaron.length), plata(suma(llegaron))),
          kpi("Pendientes de llegar", fmtNum.format(faltan.length), plata(suma(faltan))),
          kpi("Pagadas", fmtNum.format(pagadas.length), plata(suma(pagadas)))),
        el("section", { class: "panel" },
          el("div", { class: "panel-head" }, el("h3", { text: "Facturas de Partners" }), selMes, el("div", { class: "spacer" }), selFil,
            el("button", { class: "btn btn-sm", onclick: () => descargarCSV(filas) }, "Descargar CSV"),
            esAdmin ? el("button", { class: "btn btn-sm btn-primary", title: "Abre un mail en tu Gmail para que lo revises y envíes", onclick: () => enviarResumen(todas) }, "Enviar resumen a Administración") : null),
          el("div", { class: "table-wrap" }, el("table", { class: "tabla-adm" },
            el("thead", {}, el("tr", {}, ["Partner", "Razón social / CUIT", "Monto", "Factura", "Pago", "Datos para transferir"].map((t, i) => el("th", { class: i === 2 ? "r" : "", text: t })))),
            el("tbody", {}, trs.length ? trs : el("tr", {}, el("td", { colspan: "6", class: "empty", text: "No hay facturas para este filtro." }))))),
          el("div", { class: "panel-body" }, el("p", { class: "help", style: "margin:0",
            text: "Cada fila es un pedido de factura que se le mandó al partner ese mes. Cuando el partner responde el mail con la factura, aparece como “Llegó” (se revisa sola cada hora). “Pagada” es cuando se registró el pago en el portal." }))),
        ...(esAdmin ? [panelEquipo()] : []));
    }

    cargar().then(pintar).catch((e) => { console.error(e); caja.replaceChildren(el("div", { class: "empty", text: "No se pudieron cargar los datos." })); });
    return caja;
  }

  async function vistaAdministracion(session) {
    app.replaceChildren(
      topbar("Administración", session.user.email),
      el("main", { class: "wrap" },
        el("div", { class: "hello" }, el("h2", { text: "Facturas de Partners" }),
          el("p", { text: "Qué facturas tienen que llegar este mes, cuáles ya llegaron y a quién hay que pagarle." })),
        panelAdministracion({ esAdmin: false, email: session.user.email })));
  }

  // ===================================================================
  // Vista PARTNER
  // ===================================================================
  async function vistaPartner(session, partner) {
    pantallaCarga();
    let cuentas, premios, facturas;
    try {
      [cuentas, premios, facturas] = await Promise.all([
        traerTodo(() => sb.from("cuentas").select("*").order("fecha_creacion", { ascending: false })),
        traerTodo(() => sb.from("premios").select("*, cuentas(nombre,estado,fecha_alta,premio_saldado)").order("periodo", { ascending: true })),
        traerTodo(() => sb.from("facturas").select("*").order("creado_en", { ascending: false })),
      ]);
    } catch (e) { console.error(e); return toast("No se pudieron cargar tus datos. Probá recargar la página."); }

    const st = { tab: "cuentas", filtroCuenta: "todas", busqueda: "", filtroPremio: "todos" };

    // Códigos reales que usan sus clientes (el más frecuente primero)
    const freq = {};
    cuentas.forEach((c) => { const k = (c.codigo || "").toUpperCase().trim(); if (k) freq[k] = (freq[k] || 0) + 1; });
    let codigos = Object.entries(freq).sort((a, b) => b[1] - a[1]).map(([k]) => k).slice(0, 3);
    if (!codigos.length) codigos = (partner.codigos || []).map((k) => k.toUpperCase());

    const suma = (arr) => arr.reduce((s, p) => s + (+p.monto || 0), 0);
    const pagados = premios.filter((p) => estadoPremio(p) === "pagado");
    const aCobrar = premios.filter((p) => estadoPremio(p) === "a_cobrar");
    const proximos = premios.filter((p) => estadoPremio(p) === "proximo");
    const clientes = cuentas.filter((c) => c.estado === "cliente");
    const montosFaltantes = premios.some((p) => p.estado !== "cancelado" && p.monto == null);

    const contenido = el("div");
    function pintar() {
      contenido.replaceChildren(
        tabs([
          { id: "cuentas", t: "Mis cuentas", n: cuentas.length },
          { id: "premios", t: "Premios", n: premios.filter((p) => p.estado !== "cancelado").length },
          { id: "facturas", t: "Facturas", n: facturas.length },
        ], st.tab, (t) => { st.tab = t; pintar(); }),
        st.tab === "cuentas" ? panelCuentas() : st.tab === "premios" ? panelPremios() : panelFacturas());
    }

    function panelCuentas() {
      const q = norm(st.busqueda);
      const filas = cuentas
        .filter((c) => st.filtroCuenta === "todas" || c.estado === st.filtroCuenta)
        .filter((c) => !q || norm(c.nombre).includes(q))
        .map((c) => el("tr", {},
          el("td", {}, el("div", { text: c.nombre }), c.fudo_account_id ? el("div", { class: "muted", text: "ID " + c.fudo_account_id }) : null),
          el("td", {}, badgeCuenta(c.estado), c.premio_saldado ? [" ", badgeSaldado()] : null),
          el("td", { class: "num", text: fecha(c.fecha_creacion) }),
          el("td", { class: "num", text: fecha(c.fecha_alta) }),
          el("td", { text: c.plan || "—" }),
          el("td", { text: c.pais || "—" })));
      const busq = el("input", { class: "input", type: "search", placeholder: "Buscar cuenta…", value: st.busqueda, "aria-label": "Buscar cuenta",
        oninput: (e) => { st.busqueda = e.target.value; const pos = e.target.selectionStart; pintar(); const n = contenido.querySelector('input[type="search"]'); n.focus(); n.setSelectionRange(pos, pos); } });
      const sel = el("select", { class: "input", "aria-label": "Filtrar por estado", onchange: (e) => { st.filtroCuenta = e.target.value; pintar(); } },
        [["todas", "Todos los estados"], ["cliente", "Clientes"], ["en_proceso", "En proceso"], ["baja", "Bajas"], ["perdida", "Perdidas"]]
          .map(([v, t]) => el("option", { value: v, selected: st.filtroCuenta === v, text: t })));
      return el("section", { class: "panel" },
        el("div", { class: "panel-head" }, el("h3", { text: "Cuentas con tu código" }), el("div", { class: "spacer" }), sel, busq),
        tabla([{ t: "Cuenta" }, { t: "Estado" }, { t: "Creada" }, { t: "Cliente ganado" }, { t: "Plan" }, { t: "País" }],
          filas, cuentas.length ? "No hay cuentas con ese filtro." : "Todavía no hay cuentas con tu código. Cuando un negocio se registre con él, va a aparecer acá."));
    }

    function panelPremios() {
      const N = cuotasDe(partner);
      const cobrables = premios.filter((p) => p.estado !== "cancelado");
      const completas = cuentas.filter((c) => c.premio_saldado || (N && premios.filter((p) => p.cuenta_id === c.hubspot_deal_id && p.estado === "pagado").length >= N)).length;
      return el("section", { class: "panel" },
        el("div", { class: "panel-head" }, el("h3", { text: "Premios por negocio" }), el("div", { class: "spacer" }),
          el("span", { class: "muted", text: `${pl(completas, "negocio completo", "negocios completos")} · ${N} pagos por negocio` })),
        cobrables.length || cuentas.some((c) => c.premio_saldado) ? grillaPremios(cuentas, premios, N, null)
          : el("div", { class: "empty", text: `Todavía no hay premios. Cada cliente con tu código suma un pago por cada uno de sus primeros ${N} meses pagados.` }),
        leyenda(),
        el("div", { class: "totales" },
          el("span", {}, "Cobrado: ", el("b", { text: plata(suma(pagados)) })),
          el("span", {}, "A cobrar: ", el("b", { text: plata(suma(aCobrar)) })),
          el("span", {}, "Próximos: ", el("b", { text: plata(suma(proximos)) }))),
        el("div", { class: "panel-body" }, el("p", { class: "help", style: "margin:0",
          text: "Cada pago es lo que tu cliente pagó ese mes (con IVA). Si el cliente empezó después del día 15, ese primer pago proporcional se suma al pago 1. " +
            "Los pagos aparecen a medida que el cliente paga; si no paga un mes, no cuenta. Para cobrar los pagos “A cobrar”, subí tu factura en la pestaña Facturas." +
            (montosFaltantes ? " Los montos en “—” todavía están a definir." : "") })));
    }

    function panelFacturas() {
      const msg = el("div");
      const archivo = el("input", { class: "input", type: "file", id: "f-arch", accept: "application/pdf,image/png,image/jpeg", required: true });
      const numero = el("input", { class: "input", id: "f-num", placeholder: "Ej: 0001-00000123" });
      const fEmision = el("input", { class: "input", type: "date", id: "f-fecha", value: hoyISO() });
      const importe = el("input", { class: "input", type: "number", id: "f-imp", min: "0", step: "0.01", placeholder: "0" });
      const btn = el("button", { class: "btn btn-primary", type: "submit" }, "Subir factura");
      const form = el("form", {
        onsubmit: async (e) => {
          e.preventDefault(); msg.replaceChildren();
          const f = archivo.files[0]; const err = validarArchivo(f);
          if (err) return msg.replaceChildren(el("div", { class: "msg msg-error", text: err }));
          btn.disabled = true; btn.textContent = "Subiendo…";
          const path = `${partner.id}/${Date.now()}-${slugArchivo(f.name)}`;
          const up = await sb.storage.from("facturas").upload(path, f, { contentType: f.type, upsert: false });
          if (up.error) { btn.disabled = false; btn.textContent = "Subir factura"; return msg.replaceChildren(el("div", { class: "msg msg-error", text: "No se pudo subir el archivo." })); }
          const { data, error } = await sb.from("facturas").insert({
            partner_id: partner.id, archivo_path: path, numero: numero.value.trim() || null,
            fecha_emision: fEmision.value || null, importe: importe.value ? +importe.value : null,
          }).select().single();
          btn.disabled = false; btn.textContent = "Subir factura";
          if (error) return msg.replaceChildren(el("div", { class: "msg msg-error", text: "No se pudo registrar la factura." }));
          facturas.unshift(data); toast("Factura enviada ✔"); pintar();
        },
      }, msg, el("div", { class: "form-grid" },
        el("div", { class: "field full" }, el("label", { for: "f-arch", text: "Archivo (PDF, JPG o PNG, hasta 10 MB)" }), archivo),
        el("div", { class: "field" }, el("label", { for: "f-num", text: "Número" }), numero),
        el("div", { class: "field" }, el("label", { for: "f-fecha", text: "Fecha de emisión" }), fEmision),
        el("div", { class: "field" }, el("label", { for: "f-imp", text: "Importe" }), importe),
        el("div", { class: "field" }, btn)),
        el("p", { class: "help", text: "Facturá el total de las cuotas “A cobrar”. Fudo la revisa y te sube el comprobante de transferencia acá mismo." }));

      const filas = facturas.map((f) => el("tr", {},
        el("td", { class: "num", text: fecha(f.creado_en) }),
        el("td", { text: f.numero || "—" }),
        el("td", { class: "num", text: fecha(f.fecha_emision) }),
        el("td", { class: "r num", text: plata(f.importe) }),
        el("td", {}, badgePagoFactura(f), detallePago(f), f.nota_admin ? el("div", { class: "muted", text: f.nota_admin }) : null),
        el("td", {}, el("div", { class: "actions" },
          el("button", { class: "btn btn-sm", onclick: () => abrirArchivo(f.archivo_path) }, "Ver factura"),
          btnComprobante(f, "btn btn-sm")))));

      return el("div", {},
        el("section", { class: "panel" }, el("div", { class: "panel-head" }, el("h3", { text: "Subir una factura" })), el("div", { class: "panel-body" }, form)),
        el("section", { class: "panel" }, el("div", { class: "panel-head" }, el("h3", { text: "Tus facturas" })),
          tabla([{ t: "Subida" }, { t: "Número" }, { t: "Emisión" }, { t: "Importe", r: true }, { t: "Estado" }, { t: "" }], filas, "Todavía no subiste facturas.")));
    }

    app.replaceChildren(
      topbar(null, session.user.email),
      el("main", { class: "wrap" },
        el("div", { class: "hello" },
          el("h2", { text: `Hola, ${partner.nombre.split(" ")[0]}` }),
          el("p", {}, codigos.length > 1 ? "Tus códigos: " : "Tu código: ", codigos.map((c) => el("span", { class: "code-pill", text: c })))),
        el("div", { class: "kpis" },
          kpi("Cuentas con tu código", fmtNum.format(cuentas.length), `${fmtNum.format(cuentas.filter((c) => c.estado === "en_proceso").length)} en proceso`),
          kpi("Clientes activos", fmtNum.format(clientes.length), pl(cuentas.filter((c) => c.estado === "baja").length, "baja", "bajas")),
          kpi("Premios cobrados", plata(suma(pagados)), pl(pagados.length, "cuota", "cuotas")),
          kpi("A cobrar", plata(suma(aCobrar)), `${pl(aCobrar.length, "cuota", "cuotas")} · ${pl(proximos.length, "próxima", "próximas")}`)),
        contenido));
    pintar();
  }

  // ===================================================================
  // Vista ADMIN
  // ===================================================================
  async function vistaAdmin(session) {
    pantallaCarga();
    const st = { tab: "consolidado", filtroPartner: "", filtroFactura: "presentada", busqueda: "", abiertos: new Set(), soloConSaldo: true, excluidas: new Set(), excluInit: new Set() };
    let partners = [], pendientes = [], facturas = [], cuentas = [], sinPartner = [], logs = [], pagosInfo = { n: 0, ultima: null }, todosPremios = [], pedidos = [], pagosPartner = [];

    async function cargar() {
      [partners, pendientes, facturas, cuentas, sinPartner, logs, todosPremios, pedidos, pagosPartner] = await Promise.all([
        traerTodo(() => sb.from("partners").select("*").order("nombre")),
        traerTodo(() => sb.from("premios").select("*, cuentas(nombre,estado,fecha_alta,premio_saldado)").eq("estado", "pendiente").lte("periodo", mesActual()).order("periodo")),
        traerTodo(() => sb.from("facturas").select("*").order("creado_en", { ascending: false })),
        traerTodo(() => sb.from("cuentas").select("hubspot_deal_id,partner_id,nombre,estado,fecha_creacion,fecha_alta,pais,codigo,fudo_account_id,premio_saldado,premio_saldado_en,premio_saldado_nota").order("fecha_creacion", { ascending: false })),
        traerTodo(() => sb.from("codigos_sin_partner").select("*").order("cantidad", { ascending: false })),
        sb.from("sync_log").select("*").order("ejecutado_en", { ascending: false }).limit(20).then((r) => r.data || []),
        traerTodo(() => sb.from("premios").select("id,partner_id,cuenta_id,cuota,periodo,monto,estado,fecha_pago,comentario,cuentas(nombre,estado,fecha_alta,premio_saldado)").order("periodo")),
        traerTodo(() => sb.from("pedidos_factura").select("*").order("creado_en", { ascending: false })).catch(() => []),
        traerTodo(() => sb.from("pagos_partner").select("*").order("creado_en", { ascending: false })).catch(() => []),
      ]);
      const ult = await sb.from("pagos_clientes").select("cargado_en", { count: "exact" }).order("cargado_en", { ascending: false }).limit(1);
      pagosInfo = { n: ult.count || 0, ultima: ult.data?.[0]?.cargado_en || null };
    }
    try { await cargar(); } catch (e) { console.error(e); return toast("No se pudieron cargar los datos."); }

    const nombrePartner = (id) => partners.find((p) => p.id === id)?.nombre || "—";
    const contenido = el("div");

    function pintar() {
      contenido.replaceChildren(
        tabs([
          { id: "consolidado", t: "Consolidado" },
          { id: "premios", t: "Premios a pagar", n: pendientes.length },
          { id: "facturas", t: "Facturas", n: facturas.filter((f) => f.estado === "presentada").length + pagosPartner.filter((x) => x.estado === "sin_asociar").length },
          { id: "partners", t: "Partners", n: partners.length },
          { id: "cuentas", t: "Cuentas", n: cuentas.length },
          { id: "sync", t: "Sync" },
          { id: "administracion", t: "Administración" },
        ], st.tab, (t) => { st.tab = t; pintar(); }),
        { administracion: () => panelAdministracion({ esAdmin: true, email: session.user.email }), consolidado: panelConsolidado, premios: panelPremios, facturas: panelFacturas, partners: panelPartners, cuentas: panelCuentas, sync: panelSync }[st.tab]());
    }

    // ---- Consolidado por partner ----
    function resumenPartner(p) {
      const cs = cuentas.filter((c) => c.partner_id === p.id);
      const ps = todosPremios.filter((x) => x.partner_id === p.id);
      const suma = (arr) => arr.reduce((a, x) => a + (+x.monto || 0), 0);
      const pagadas = ps.filter((x) => x.estado === "pagado");
      const aCobrar = ps.filter((x) => x.estado === "pendiente" && x.periodo <= mesActual());
      const proximas = ps.filter((x) => x.estado === "pendiente" && x.periodo > mesActual());
      const ultFactura = facturas.filter((f) => f.partner_id === p.id)[0] || null;
      const N = cuotasDe(p);
      const pagPorCuenta = {};
      pagadas.forEach((x) => { pagPorCuenta[x.cuenta_id] = (pagPorCuenta[x.cuenta_id] || 0) + 1; });
      const completasIds = new Set(N ? Object.keys(pagPorCuenta).filter((k) => pagPorCuenta[k] >= N) : []);
      cs.filter((c) => c.premio_saldado).forEach((c) => completasIds.add(c.hubspot_deal_id));
      const completas = completasIds.size;
      return { cuentas: cs.length, completas, clientes: cs.filter((c) => c.estado === "cliente").length,
        pagadas, pagado: suma(pagadas), aCobrar, montoACobrar: suma(aCobrar), proximas,
        ultPago: pagadas.map((x) => x.fecha_pago).filter(Boolean).sort().pop() || null, ultFactura };
    }

    function pedirFactura(p, lista) {
      const r = resumenPartner(p);
      r.aCobrar = lista || r.aCobrar; r.montoACobrar = r.aCobrar.reduce((a, x) => a + (+x.monto || 0), 0);
      if (!r.aCobrar.length) return toast("No hay negocios seleccionados para cobrar");
      const N = cuotasDe(p);
      const porNegocio = new Map();
      r.aCobrar.forEach((x) => {
        const k = x.cuentas?.nombre || x.cuenta_id;
        const v = porNegocio.get(k) || { cuotas: 0, monto: 0, nums: [], cuenta: x.cuenta_id };
        v.cuotas += 1; v.monto += +x.monto || 0; v.nums.push(x.cuota); porNegocio.set(k, v);
      });
      const pagadasDe = (cid) => todosPremios.filter((x) => x.cuenta_id === cid && x.estado === "pagado").length;
      const mesTxt = MESES[new Date().getMonth()].toUpperCase();
      const asunto = `FUDO | Consolidado premios ${mesTxt} | Partner ${p.nombre.toUpperCase()}`;
      const lineas = [...porNegocio].map(([n, v]) => {
        const nums = v.nums.sort((a, b) => a - b);
        const rango = nums.length === 1 ? `mes ${nums[0]}` : `meses ${nums[0]} a ${nums[nums.length - 1]}`;
        const restan = Math.max(0, N - pagadasDe(v.cuenta) - v.cuotas);
        const resto = restan ? `restan ${restan} ${restan === 1 ? "mes" : "meses"} de premio` : "con este pago se completa el premio";
        return `• ${n}: ${rango} de ${N} — ${plata(v.monto)} (${resto})`;
      });
      const conPortal = p.activo && p.user_id;
      const cuerpo = [
        `Hola ${p.nombre.split(" ")[0]},`, "",
        "Te informamos que tenés premios pendientes de cobro. A continuación el detalle:", "",
        ...lineas, "",
        `Total a cobrar: ${plata(r.montoACobrar)}`, "",
        `Por favor, envianos la factura correspondiente por el monto total de ${plata(r.montoACobrar)} respondiendo este mail para proceder con el pago.`,
        conPortal ? `También podés ver el detalle y subir la factura en el Portal de Partners: ${location.origin + location.pathname}` : null,
        "", "Datos de facturación:", "Comandarina SRL", "CUIT: 30-71773923-6", "",
        "Saludos,", "Paula Justo", "Country Manager · Fudo",
      ].filter((x) => x !== null).join("\n");
      const url = "https://mail.google.com/mail/?authuser=" + encodeURIComponent(session.user.email) +
        "&view=cm&fs=1&to=" + encodeURIComponent(p.email) + "&su=" + encodeURIComponent(asunto) + "&body=" + encodeURIComponent(cuerpo);
      window.open(url, "_blank", "noopener");
      // Registro del pedido: el script de Gmail completa cuándo se envió, si respondió y la factura.
      sb.from("pedidos_factura").insert({ partner_id: p.id, asunto, estado: "abierto", monto: r.montoACobrar, premio_ids: r.aCobrar.map((x) => x.id) })
        .select().single().then(({ data, error }) => {
          if (error) { console.error(error); return toast("Se abrió el mail, pero no se pudo registrar el pedido"); }
          pedidos.unshift(data); pintar();
        });
    }

    async function marcarPagadas(ps) {
      const ids = ps.map((p) => p.id);
      const { error } = await sb.from("premios").update({ estado: "pagado", fecha_pago: hoyISO() }).in("id", ids);
      if (error) { console.error(error); return toast("No se pudo actualizar"); }
      const set = new Set(ids);
      todosPremios.forEach((p) => { if (set.has(p.id)) { p.estado = "pagado"; p.fecha_pago = hoyISO(); } });
      pendientes = pendientes.filter((p) => !set.has(p.id));
      toast(`${pl(ids.length, "pago marcado", "pagos marcados")} como pagado ✔`); pintar();
    }
    const accionesAdmin = {
      pagarCuota: (p) => { if (confirm(`¿Marcar el pago ${p.cuota} de “${p.cuentas?.nombre || ""}” (${plata(p.monto)}) como pagado hoy?`)) marcarPagadas([p]); },
      pagarCuenta: (ps) => { if (confirm(`¿Marcar ${pl(ps.length, "pago", "pagos")} de “${ps[0].cuentas?.nombre || ""}” como pagados hoy? Total ${plata(ps.reduce((a, x) => a + (+x.monto || 0), 0))}`)) marcarPagadas(ps); },
      saldar: (c, v) => dlgSaldar(c.hubspot_deal_id, c.nombre, v),
    };

    function panelConsolidado() {
      const q = norm(st.busqueda);
      const filas = partners
        .filter((p) => !q || norm(p.nombre + " " + p.email + " " + (p.codigos || []).join(" ")).includes(q))
        .map((p) => ({ p, r: resumenPartner(p) }))
        .filter(({ p, r }) => !st.soloConSaldo || r.aCobrar.length || st.abiertos.has(p.id))
        .sort((a, b) => b.r.montoACobrar - a.r.montoACobrar || b.r.cuentas - a.r.cuentas);
      const tot = partners.map(resumenPartner).reduce((a, r) => ({ pagado: a.pagado + r.pagado, nPag: a.nPag + r.pagadas.length,
        cobrar: a.cobrar + r.montoACobrar, nCob: a.nCob + r.aCobrar.length, conSaldo: a.conSaldo + (r.aCobrar.length ? 1 : 0) }),
        { pagado: 0, nPag: 0, cobrar: 0, nCob: 0, conSaldo: 0 });

      const tarjeta = ({ p, r }) => {
        const abierto = st.abiertos.has(p.id);
        const toggle = () => { abierto ? st.abiertos.delete(p.id) : st.abiertos.add(p.id); pintar(); };
        const N = cuotasDe(p);
        // Selección de qué negocios cobrar: los de baja arrancan desmarcados.
        if (!st.excluInit.has(p.id)) {
          r.aCobrar.forEach((x) => { if (x.cuentas?.estado === "baja") st.excluidas.add(x.cuenta_id); });
          st.excluInit.add(p.id);
        }
        const elegidas = r.aCobrar.filter((x) => !st.excluidas.has(x.cuenta_id));
        const montoElegido = elegidas.reduce((a, x) => a + (+x.monto || 0), 0);
        const hayExcluidas = elegidas.length < r.aCobrar.length;
        const porNegocio = new Map();
        r.aCobrar.forEach((x) => { const k = x.cuenta_id; const v = porNegocio.get(k) || { n: 0, m: 0, nombre: x.cuentas?.nombre || x.cuenta_id, estado: x.cuentas?.estado }; v.n++; v.m += +x.monto || 0; porNegocio.set(k, v); });
        const alternar = (cid, on) => { on ? st.excluidas.delete(cid) : st.excluidas.add(cid); pintar(); };
        return el("section", { class: "panel pcard" },
          el("div", { class: "pcard-head" },
            el("button", { class: "pcard-toggle", "aria-expanded": String(abierto), onclick: toggle },
              el("span", { class: "chev", text: abierto ? "▾" : "▸" }),
              el("span", {}, el("span", { class: "pcard-nombre", text: p.nombre }),
                el("span", { class: "pcard-tags" },
                  (p.codigos || []).slice(0, 2).map((k) => el("code", { text: k })),
                  el("span", { class: "badge " + (p.tipo === "afiliado" ? "b-azul" : p.tipo === "seguimiento" ? "b-gris" : "b-ambar"), text: TIPO_LBL[p.tipo || "partner"] }),
                  !p.activo ? el("span", { class: "muted", text: "Inactivo" }) : null))),
            el("div", { class: "pcard-stats" },
              stat("Cuentas", fmtNum.format(r.cuentas)),
              stat("Completadas", fmtNum.format(r.completas), "verde"),
              p.genera_premios === false ? stat("Premios", "No cobra") : stat(hayExcluidas ? "A cobrar (seleccionado)" : "A cobrar", plata(montoElegido), montoElegido ? "ambar" : ""),
              p.genera_premios === false ? null : stat("Pagado", plata(r.pagado))),
            el("div", { class: "actions" },
              r.aCobrar.length ? el("button", { class: "btn btn-sm btn-primary", disabled: !elegidas.length || null, title: "Abre un mail en Gmail con los negocios seleccionados, para revisar y enviar", onclick: () => pedirFactura(p, elegidas) }, "Pedir factura") : null,
              r.aCobrar.length ? el("button", { class: "btn btn-sm", disabled: !elegidas.length || null, onclick: () => accionesAdmin.pagarCuenta(elegidas) }, hayExcluidas ? "Marcar seleccionados pagados" : "Marcar todo pagado") : null,
              el("button", { class: "btn btn-sm", onclick: toggle }, abierto ? "Ocultar negocios" : "Ver negocios"))),
          lineaPedido(p),
          r.aCobrar.length ? lineaTransferencia(p) : null,
          (abierto || hayExcluidas) && r.aCobrar.length ? el("div", { class: "pendientes-box" },
            el("div", { class: "pb-tit" }, "Premios pendientes de pago",
              el("span", { class: "pb-sub", text: " · destildá los que no quieras incluir en el mail ni en el pago" }),
              el("span", { class: "pb-acc" },
                el("button", { class: "btn-link", onclick: () => { r.aCobrar.forEach((x) => st.excluidas.delete(x.cuenta_id)); pintar(); } }, "Todos"), " · ",
                el("button", { class: "btn-link", onclick: () => { r.aCobrar.forEach((x) => { if (x.cuentas?.estado === "baja") st.excluidas.add(x.cuenta_id); }); pintar(); } }, "Sacar bajas"))),
            el("div", { class: "pb-grid" }, [...porNegocio].map(([cid, v]) => {
              const on = !st.excluidas.has(cid);
              return el("label", { class: "pb-item" + (on ? "" : " off") },
                el("span", {}, el("input", { type: "checkbox", checked: on || null, onchange: (e) => alternar(cid, e.target.checked) }), " ", v.nombre,
                  el("span", { class: "muted", text: ` (${v.n})` }), v.estado === "baja" ? [" ", el("span", { class: "badge b-gris", text: "Baja" })] : null),
                el("b", { class: "num", text: plata(v.m) }));
            })),
            el("div", { class: "pb-total" }, "Seleccionado: ", el("b", { class: "num", text: plata(montoElegido) }),
              hayExcluidas ? el("span", { class: "muted", text: ` de ${plata(r.montoACobrar)}` }) : null)) : null,
          abierto ? grillaPremios(cuentas.filter((c) => c.partner_id === p.id), todosPremios.filter((x) => x.partner_id === p.id), N, accionesAdmin) : null,
          abierto ? leyenda() : null);
      };

      const busq = el("input", { class: "input", type: "search", placeholder: "Buscar partner…", value: st.busqueda, "aria-label": "Buscar",
        oninput: (e) => { st.busqueda = e.target.value; const pos = e.target.selectionStart; pintar(); const n = contenido.querySelector('input[type="search"]'); n.focus(); n.setSelectionRange(pos, pos); } });
      const filtro = el("select", { class: "input", "aria-label": "Mostrar", onchange: (e) => { st.soloConSaldo = e.target.value === "saldo"; pintar(); } },
        el("option", { value: "saldo", selected: st.soloConSaldo, text: `Con premios a cobrar (${tot.conSaldo})` }),
        el("option", { value: "todos", selected: !st.soloConSaldo, text: `Todos los partners (${partners.length})` }));
      return el("div", {},
        el("section", { class: "panel" },
          el("div", { class: "panel-head" }, el("h3", { text: "Premios por partner" }), el("div", { class: "spacer" }), filtro, busq),
          el("div", { class: "totales" },
            el("span", {}, "A cobrar: ", el("b", { text: `${plata(tot.cobrar)} (${pl(tot.nCob, "pago", "pagos")})` })),
            el("span", {}, "Pagado: ", el("b", { text: `${plata(tot.pagado)} (${pl(tot.nPag, "pago", "pagos")})` }))),
          el("div", { class: "panel-body", style: "padding-top:0" }, el("p", { class: "help", style: "margin:0",
            text: "Abrí un partner para ver cada negocio con sus pagos. Verde = ya le pagaste al partner; amarillo = el cliente ya pagó ese mes y está a cobrar. “Pedir factura” abre un mail armado en tu Gmail para que lo revises y envíes." }))),
        filas.length ? filas.map(tarjeta) : el("section", { class: "panel" }, el("div", { class: "empty", text: "No hay partners con ese filtro." })));
    }
    // ---- Seguimiento del pedido de factura (mail) ----
    const fechaHora = (d) => d ? new Date(d).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
    const hace = (d) => { const n = Math.floor((Date.now() - new Date(d)) / 86400000); return n <= 0 ? "hoy" : n === 1 ? "hace 1 día" : `hace ${n} días`; };
    function lineaPedido(p) {
      const ps = pedidos.filter((x) => x.partner_id === p.id && x.estado !== "descartado");
      const u = ps[0];
      if (!u) return null;
      const linkMail = u.gmail_thread_id ? el("a", { href: `https://mail.google.com/mail/?authuser=${encodeURIComponent(session.user.email)}#all/${u.gmail_thread_id}`, target: "_blank", rel: "noopener", text: "Ver mail" }) : null;
      const factura = u.factura_id ? facturas.find((f) => f.id === u.factura_id) : null;
      const pasos = [];
      if (u.estado === "abierto") pasos.push(el("span", {}, `Mail armado el ${fechaHora(u.creado_en)} · `, el("b", { text: "todavía no lo veo enviado" })));
      if (u.enviado_en) pasos.push(el("span", {}, "Pedido enviado el ", el("b", { text: fechaHora(u.enviado_en) })));
      if (u.estado === "enviado") pasos.push(el("span", { class: "pp-esperando", text: `sin respuesta (${hace(u.enviado_en)})` }));
      if (u.respondido_en) pasos.push(el("span", {}, "Respondió el ", el("b", { text: fechaHora(u.respondido_en) })));
      if (u.estado === "respondido") pasos.push(el("span", { class: "pp-esperando", text: "sin factura adjunta" }));
      if (u.factura_id) pasos.push(el("span", { class: "pp-ok" }, "Factura recibida ✔"));
      if (u.estado === "pagado") pasos.push(el("span", { class: "pp-ok" }, factura?.pago_numero ? `Pagado con la orden N° ${factura.pago_numero} (${fecha(factura.pago_fecha)}) ✔` : "Pedido pagado ✔"));
      if (factura?.pago_retenciones) pasos.push(el("span", { class: "muted", text: `Retenciones ${plata(factura.pago_retenciones)}` }));
      if (factura?.pago_diferencia) pasos.push(el("span", { class: "badge b-rojo", title: `Pagado ${plata(factura.pago_importe)} · premio ${plata(factura.pago_esperado)}`, text: "Diferencia " + difTxt(+factura.pago_diferencia) }));
      const icono = { abierto: "✉️", enviado: "📤", respondido: "💬", factura: "🧾", pagado: "✅" }[u.estado] || "✉️";
      const pendientesDelPedido = todosPremios.filter((x) => u.premio_ids.includes(x.id) && x.estado === "pendiente");
      return el("div", { class: "pedido-linea pp-" + u.estado },
        el("span", { class: "pp-ico", text: icono }),
        el("span", { class: "pp-pasos" }, pasos.flatMap((x, i) => i ? [el("span", { class: "pp-sep", text: "→" }), x] : [x])),
        el("span", { class: "pp-acc" },
          u.monto != null ? el("span", { class: "muted num", text: plata(u.monto) }) : null,
          linkMail,
          factura ? el("button", { class: "btn-link", onclick: () => abrirArchivo(factura.archivo_path) }, "Ver factura") : null,
          btnComprobante(factura),
          u.estado !== "pagado" && pendientesDelPedido.length && (u.factura_id || u.estado === "respondido") ? el("button", { class: "btn btn-sm btn-primary", onclick: async () => {
            if (!confirm(`¿Marcar como pagados los ${pendientesDelPedido.length} pagos de este pedido (${plata(pendientesDelPedido.reduce((a, x) => a + (+x.monto || 0), 0))})?`)) return;
            await marcarPagadas(pendientesDelPedido);
            const { error } = await sb.from("pedidos_factura").update({ estado: "pagado" }).eq("id", u.id);
            if (!error) { u.estado = "pagado"; pintar(); }
          } }, "Pagar este pedido") : null,
          u.estado === "abierto" ? el("button", { class: "btn-link", title: "Si al final no lo mandaste", onclick: async () => {
            const { error } = await sb.from("pedidos_factura").update({ estado: "descartado" }).eq("id", u.id);
            if (!error) { u.estado = "descartado"; pintar(); }
          } }, "Descartar") : null,
          ps.length > 1 ? el("span", { class: "muted", text: `· ${pl(ps.length, "pedido", "pedidos")} en total` }) : null));
    }
    function lineaTransferencia(p) {
      const copiar = (txt, que) => el("button", { class: "btn-link", onclick: async () => { try { await navigator.clipboard.writeText(txt); toast(que + " copiado"); } catch { toast(txt); } } }, "copiar");
      if (!p.pago_cbu && !p.pago_alias) return el("div", { class: "transf-linea falta" }, "🏦 Sin datos para transferir · ", el("button", { class: "btn-link", onclick: () => dlgPartner(p) }, "cargarlos"));
      return el("div", { class: "transf-linea" },
        el("span", { text: "🏦" }),
        p.pago_titular ? el("span", {}, el("b", { text: p.pago_titular })) : null,
        p.pago_banco ? el("span", { class: "muted", text: p.pago_banco }) : null,
        p.pago_cbu ? el("span", {}, "CBU/CVU ", el("code", { text: p.pago_cbu }), " ", copiar(p.pago_cbu, "CBU")) : null,
        p.pago_alias ? el("span", {}, "Alias ", el("code", { text: p.pago_alias }), " ", copiar(p.pago_alias, "Alias")) : null,
        p.pago_nota ? el("span", { class: "muted", text: p.pago_nota }) : null);
    }
    const stat = (lbl, val, color) => el("div", { class: "stat" }, el("div", { class: "s-lbl", text: lbl }), el("div", { class: "s-val num " + (color || ""), text: val }));

    function selectorPartner(valor, onchange, todosLbl = "Todos los partners") {
      return el("select", { class: "input", "aria-label": "Partner", onchange: (e) => onchange(e.target.value) },
        el("option", { value: "", text: todosLbl }),
        partners.map((p) => el("option", { value: p.id, selected: valor === p.id, text: p.nombre })));
    }

    // ---- Premios a pagar ----
    function panelPremios() {
      const sel = new Set();
      const lista = pendientes.filter((p) => !st.filtroPartner || p.partner_id === st.filtroPartner);
      const grupos = new Map();
      lista.forEach((p) => { if (!grupos.has(p.partner_id)) grupos.set(p.partner_id, []); grupos.get(p.partner_id).push(p); });
      const filas = [];
      for (const [pid, ps] of grupos) {
        const tot = ps.reduce((s, p) => s + (+p.monto || 0), 0);
        const chkGrupo = el("input", { type: "checkbox", "aria-label": "Seleccionar todas las cuotas de " + nombrePartner(pid),
          onchange: (e) => { ps.forEach((p) => { const c = document.getElementById("chk-" + p.id); c.checked = e.target.checked; c.dispatchEvent(new Event("change")); }); } });
        filas.push(el("tr", { class: "group-row" }, el("td", {}, chkGrupo),
          el("td", { colspan: "3", text: `${nombrePartner(pid)} · ${pl(ps.length, "cuota", "cuotas")}` }), el("td", { class: "r num", text: plata(tot) }), el("td")));
        ps.forEach((p) => {
          const monto = el("input", { class: "input num", type: "number", min: "0", step: "0.01", value: p.monto ?? "", style: "max-width:130px;text-align:right", "aria-label": "Monto",
            onchange: async (e) => {
              const v = e.target.value === "" ? null : +e.target.value;
              const { error } = await sb.from("premios").update({ monto: v }).eq("id", p.id);
              if (error) return toast("No se pudo guardar el monto");
              p.monto = v; toast("Monto actualizado");
            } });
          filas.push(el("tr", {},
            el("td", {}, el("input", { type: "checkbox", id: "chk-" + p.id, "aria-label": "Seleccionar cuota", onchange: (e) => e.target.checked ? sel.add(p.id) : sel.delete(p.id) })),
            el("td", {}, el("div", { text: p.cuentas?.nombre || p.cuenta_id }), el("div", { class: "sub" }, infoCuenta(p.cuentas)),
              el("button", { class: "btn-link", onclick: () => dlgSaldar(p.cuenta_id, p.cuentas?.nombre || p.cuenta_id, true) }, "Ya está pagado completo")),
            el("td", { class: "muted", text: `Cuota ${p.cuota}/${cuotasDe(partners.find((x) => x.id === p.partner_id))}` }),
            el("td", { text: mes(p.periodo) }),
            el("td", { class: "r" }, monto),
            el("td", {}, badgePremio(p), p.comentario ? el("div", { class: "muted", text: p.comentario }) : null)));
        });
      }
      const btnPagar = el("button", { class: "btn btn-primary btn-sm", onclick: async () => {
        if (!sel.size) return toast("Seleccioná al menos una cuota");
        if (!confirm(`¿Marcar ${sel.size} cuota(s) como pagadas con fecha de hoy?`)) return;
        const ids = [...sel];
        const { error } = await sb.from("premios").update({ estado: "pagado", fecha_pago: hoyISO() }).in("id", ids);
        if (error) return toast("No se pudo actualizar");
        pendientes = pendientes.filter((p) => !sel.has(p.id)); toast(`${ids.length} cuota(s) marcadas como pagadas ✔`); pintar();
      } }, "Marcar seleccionadas como pagadas");
      return el("div", {}, panelCargaPagos(), el("section", { class: "panel" },
        el("div", { class: "panel-head" }, el("h3", { text: "Cuotas devengadas sin pagar" }), el("div", { class: "spacer" }),
          selectorPartner(st.filtroPartner, (v) => { st.filtroPartner = v; pintar(); }), btnPagar),
        tabla([{ t: "" }, { t: "Cuenta" }, { t: "Cuota" }, { t: "Mes" }, { t: "Monto", r: true }, { t: "Estado" }], filas, "No hay cuotas pendientes de pago. 🎉")));
    }

    // ---- Carga del CSV de pagos (Metabase) ----
    function panelCargaPagos() {
      const msg = el("div");
      const ultimaCarga = el("span", { class: "muted", text: pagosInfo.ultima ? `Última carga: ${new Date(pagosInfo.ultima).toLocaleString("es-AR", FMT_FECHA_HORA)}` : "Todavía no se cargó ningún archivo" });
      const input = el("input", { type: "file", accept: ".csv,text/csv", id: "csv-pagos", style: "display:none",
        onchange: async (e) => {
          const f = e.target.files[0]; e.target.value = ""; if (!f) return;
          msg.replaceChildren(el("div", { class: "msg", text: "Leyendo " + f.name + "…" }));
          try {
            const filas = parsearCsvPagos(await f.text());
            if (!filas.length) throw new Error("El archivo no tiene filas.");
            // Se guardan todas las cuentas del archivo: así, cuando se carga un partner nuevo,
            // sus premios salen en el próximo sync sin tener que volver a subir el CSV.
            const nuestras = filas;
            // Tandas de ~1000 filas que nunca parten una cuenta (cada tanda reemplaza los meses de sus cuentas).
            nuestras.sort((a, b) => a.account_id - b.account_id || a.mes.localeCompare(b.mes));
            const tandas = []; let actual = [];
            for (let i = 0; i < nuestras.length; i++) {
              const cambiaCuenta = i > 0 && nuestras[i].account_id !== nuestras[i - 1].account_id;
              if (actual.length >= 1000 && cambiaCuenta) { tandas.push(actual); actual = []; }
              actual.push(nuestras[i]);
            }
            if (actual.length) tandas.push(actual);
            let total = 0;
            for (const [n, t] of tandas.entries()) {
              msg.replaceChildren(el("div", { class: "msg", text: `Subiendo… ${Math.round((n / tandas.length) * 100)}%` }));
              const { data, error } = await sb.rpc("cargar_pagos", { p_filas: t });
              if (error) throw error;
              total += data || 0;
            }
            pagosInfo = { n: pagosInfo.n + total, ultima: new Date().toISOString() };
            ultimaCarga.textContent = "Última carga: " + new Date(pagosInfo.ultima).toLocaleString("es-AR", FMT_FECHA_HORA);
            msg.replaceChildren(el("div", { class: "msg msg-ok",
              text: `Listo: ${pl(nuestras.length, "mes de pago", "meses de pago")} de ${pl(new Set(nuestras.map((r) => r.account_id)).size, "cuenta", "cuentas")}. ` +
                `Las cuotas de los partners se recalculan en el próximo sync (cada 2 h) o corrélo a mano en GitHub → Actions.` }));
          } catch (err) {
            console.error(err);
            msg.replaceChildren(el("div", { class: "msg msg-error", text: "No se pudo cargar: " + (err.message || err) }));
          }
        } });
      return el("section", { class: "panel" },
        el("div", { class: "panel-head" }, el("h3", { text: "Pagos de los clientes (Metabase)" }), el("div", { class: "spacer" }),
          ultimaCarga, input, el("button", { class: "btn btn-primary btn-sm", onclick: () => input.click() }, "Cargar CSV de pagos")),
        el("div", { class: "panel-body" }, msg, el("p", { class: "help", style: "margin:0",
          text: "Una vez por mes: subí el CSV de la question 5500 de Metabase (columnas account_id, mes, dia_inicio, monto). Con eso se calculan las cuotas de cada partner." })));
    }

    // ---- Facturas ----
    function panelFacturas() {
      const lista = facturas.filter((f) => (!st.filtroFactura || (st.filtroFactura === "diferencia" ? f.estado === "pagada" && !!f.pago_diferencia : f.estado === st.filtroFactura)) && (!st.filtroPartner || f.partner_id === st.filtroPartner));
      const filas = lista.map((f) => el("tr", {},
        el("td", { class: "num", text: fecha(f.creado_en) }),
        el("td", { text: nombrePartner(f.partner_id) }),
        el("td", { text: f.numero || "—" }),
        el("td", { class: "r num", text: plata(f.importe) }),
        el("td", {}, badgePagoFactura(f), f.origen === "mail" ? [" ", el("span", { class: "badge b-azul", title: "La cargó el script al leer la respuesta del partner. Revisá número e importe.", text: "Llegó por mail" })] : null,
          detallePago(f), f.nota_admin ? el("div", { class: "muted", text: f.nota_admin }) : null),
        el("td", {}, el("div", { class: "actions" },
          el("button", { class: "btn btn-sm", onclick: () => abrirArchivo(f.archivo_path) }, "Ver factura"),
          btnComprobante(f, "btn btn-sm"),
          f.estado !== "pagada" ? el("button", { class: "btn btn-sm btn-primary", onclick: () => dlgPagar(f) }, "Marcar pagada") : null,
          f.estado === "presentada" ? el("button", { class: "btn btn-sm", onclick: () => dlgRechazar(f) }, "Rechazar") : null))));
      const selEstado = el("select", { class: "input", "aria-label": "Estado", onchange: (e) => { st.filtroFactura = e.target.value; pintar(); } },
        [["", "Todos los estados"], ["presentada", "Presentadas"], ["pagada", "Pagadas"], ["diferencia", "Pagadas con diferencia"], ["rechazada", "Rechazadas"]]
          .map(([v, t]) => el("option", { value: v, selected: st.filtroFactura === v, text: t })));
      return el("div", {}, panelPagosSinAsociar(),
        el("section", { class: "panel" },
          el("div", { class: "panel-head" }, el("h3", { text: "Facturas de partners" }), el("div", { class: "spacer" }),
            selectorPartner(st.filtroPartner, (v) => { st.filtroPartner = v; pintar(); }), selEstado),
          tabla([{ t: "Subida" }, { t: "Partner" }, { t: "Número" }, { t: "Importe", r: true }, { t: "Estado" }, { t: "" }], filas, "No hay facturas con ese filtro.")));
    }

    // ---- Avisos de pago (órdenes de pago de Comandarina) que el script no pudo asociar solo ----
    function panelPagosSinAsociar() {
      const lista = pagosPartner.filter((x) => x.estado === "sin_asociar");
      if (!lista.length) return null;
      const filas = lista.map((x) => el("tr", {},
        el("td", { class: "num", text: "N° " + x.minuta }),
        el("td", { class: "num", text: fecha(x.fecha) }),
        el("td", {}, el("div", { text: x.proveedor || "—" }),
          el("div", { class: "muted", text: [x.cuit ? "CUIT " + x.cuit : null, x.partner_id ? "Partner: " + nombrePartner(x.partner_id) : null].filter(Boolean).join(" · ") })),
        el("td", { text: x.comprobante || "—" }),
        el("td", { class: "r num" }, el("div", { text: plata(x.total_pagado) }),
          x.retenciones ? el("div", { class: "muted small", text: "incluye retenciones " + plata(x.retenciones) }) : null),
        el("td", {}, el("div", { class: "muted small", text: x.motivo || "" })),
        el("td", {}, el("div", { class: "actions" },
          x.archivo_path ? el("button", { class: "btn btn-sm", onclick: () => abrirArchivo(x.archivo_path) }, "Ver comprobante") : null,
          el("button", { class: "btn btn-sm btn-primary", onclick: () => dlgAsociarPago(x) }, "Asociar")))));
      return el("section", { class: "panel" },
        el("div", { class: "panel-head" }, el("h3", { text: `Avisos de pago sin asociar (${lista.length})` }), el("div", { class: "spacer" }),
          el("span", { class: "muted", text: "Órdenes de pago que no se pudieron vincular solas a una factura" })),
        tabla([{ t: "Orden" }, { t: "Fecha" }, { t: "Proveedor" }, { t: "Comprobante imputado" }, { t: "Pagado", r: true }, { t: "Motivo" }, { t: "" }], filas, ""));
    }

    function dlgAsociarPago(x) {
      const cand = facturas
        .filter((f) => f.estado !== "rechazada" && !(f.estado === "pagada" && f.pago_numero && f.pago_numero !== x.minuta))
        .sort((a, b) => ((b.partner_id === x.partner_id) - (a.partner_id === x.partner_id)) || ((b.estado === "presentada") - (a.estado === "presentada")));
      const sel = el("select", { class: "input", id: "asoc-f" }, el("option", { value: "", text: "Elegí la factura…" }),
        cand.map((f) => el("option", { value: f.id, text: `${nombrePartner(f.partner_id)} · ${f.numero || "s/n"} · ${plata(f.importe)} · ${(ESTADO_FACTURA[f.estado] || [f.estado])[0]} · subida ${fecha(f.creado_en)}` })));
      const msg = el("div");
      const ok = el("button", { class: "btn btn-primary", onclick: async () => {
        const f = facturas.find((y) => String(y.id) === sel.value);
        if (!f) return msg.replaceChildren(el("div", { class: "msg msg-error", text: "Elegí una factura." }));
        ok.disabled = true;
        let path = x.archivo_path;
        if (path && !path.startsWith(f.partner_id + "/")) {   // para que el partner pueda ver el comprobante
          const destino = `${f.partner_id}/comprobantes/orden-de-pago-${x.minuta}.pdf`;
          const cp = await sb.storage.from("facturas").copy(path, destino);
          if (cp.error && !/exist/i.test(cp.error.message || "")) { ok.disabled = false; return msg.replaceChildren(el("div", { class: "msg msg-error", text: "No se pudo copiar el comprobante: " + cp.error.message })); }
          path = destino;
        }
        const { data, error } = await sb.rpc("aplicar_pago_partner", { p_pago: x.id, p_factura: f.id, p_archivo_path: path });
        if (error) { ok.disabled = false; return msg.replaceChildren(el("div", { class: "msg msg-error", text: "No se pudo asociar: " + error.message })); }
        d.close(); toast(data?.diferencia ? `Asociado. Ojo: diferencia de ${difTxt(+data.diferencia)} con el premio` : "Pago asociado ✔", 5000);
        await cargar(); pintar();
      } }, "Asociar y marcar pagada");
      const d = dialogo(`Asociar la orden de pago N° ${x.minuta}`,
        [msg, el("p", { class: "help", text: `${x.proveedor || "—"} · CUIT ${x.cuit || "—"} · pagado ${plata(x.total_pagado)} · imputa ${x.comprobante || "—"}` }),
          el("div", { class: "field" }, el("label", { for: "asoc-f", text: "Factura que paga" }), sel),
          el("p", { class: "help", text: "La factura queda pagada con este comprobante, y su pedido y cuotas también. Las retenciones no cuentan como diferencia; si lo pagado no coincide con el premio, queda marcada." })],
        [el("button", { class: "btn", onclick: () => d.close() }, "Cancelar"), ok]);
    }

    function dlgPagar(f) {
      const arch = el("input", { class: "input", type: "file", accept: "application/pdf,image/png,image/jpeg", id: "comp" });
      const msg = el("div");
      const ok = el("button", { class: "btn btn-primary", onclick: async () => {
        const file = arch.files[0]; let path = f.comprobante_path;
        if (file) {
          const err = validarArchivo(file); if (err) return msg.replaceChildren(el("div", { class: "msg msg-error", text: err }));
          ok.disabled = true;
          path = `${f.partner_id}/comprobantes/${Date.now()}-${slugArchivo(file.name)}`;
          const up = await sb.storage.from("facturas").upload(path, file, { contentType: file.type });
          if (up.error) { ok.disabled = false; return msg.replaceChildren(el("div", { class: "msg msg-error", text: "No se pudo subir el comprobante." })); }
        }
        const { error } = await sb.from("facturas").update({ estado: "pagada", comprobante_path: path, nota_admin: null }).eq("id", f.id);
        if (error) { ok.disabled = false; return msg.replaceChildren(el("div", { class: "msg msg-error", text: "No se pudo actualizar." })); }
        Object.assign(f, { estado: "pagada", comprobante_path: path, nota_admin: null }); d.close(); toast("Factura marcada como pagada ✔"); pintar();
      } }, "Confirmar");
      const d = dialogo(`Pagar factura de ${nombrePartner(f.partner_id)}`,
        [msg, el("div", { class: "field" }, el("label", { for: "comp", text: "Comprobante de transferencia (opcional, el partner lo va a ver)" }), arch),
          el("p", { class: "help", text: "Recordá marcar también las cuotas como pagadas en “Premios a pagar”." })],
        [el("button", { class: "btn", onclick: () => d.close() }, "Cancelar"), ok]);
    }

    function dlgRechazar(f) {
      const nota = el("textarea", { class: "input", rows: "3", id: "nota", placeholder: "Ej: falta el CAE / el importe no coincide" });
      const d = dialogo("Rechazar factura",
        el("div", { class: "field" }, el("label", { for: "nota", text: "Motivo (lo ve el partner)" }), nota),
        [el("button", { class: "btn", onclick: () => d.close() }, "Cancelar"),
          el("button", { class: "btn btn-primary", onclick: async () => {
            const { error } = await sb.from("facturas").update({ estado: "rechazada", nota_admin: nota.value.trim() || null }).eq("id", f.id);
            if (error) return toast("No se pudo actualizar");
            Object.assign(f, { estado: "rechazada", nota_admin: nota.value.trim() || null }); d.close(); toast("Factura rechazada"); pintar();
          } }, "Rechazar")]);
    }

    // ---- Premio pagado en su totalidad ----
    function dlgSaldar(cuentaId, nombre, saldar) {
      const nota = el("input", { class: "input", id: "nota-saldo", placeholder: "Ej: cliente viejo, pagado antes del portal" });
      const d = dialogo(saldar ? "Premio pagado en su totalidad" : "Deshacer premio pagado completo",
        saldar
          ? [el("p", { text: `“${nombre}” queda con el premio pagado completo: se borran sus cuotas pendientes y el sync no le genera nuevas. Las cuotas ya marcadas como pagadas se mantienen.` }),
             el("div", { class: "field" }, el("label", { for: "nota-saldo", text: "Nota (opcional, solo la ven los admins)" }), nota)]
          : el("p", { text: `“${nombre}” vuelve a generar cuotas con el próximo sync, según los pagos cargados.` }),
        [el("button", { class: "btn", onclick: () => d.close() }, "Cancelar"),
          el("button", { class: "btn btn-primary", onclick: async () => {
            const { error } = await sb.rpc("saldar_cuenta", { p_cuenta: cuentaId, p_saldado: saldar, p_nota: nota.value || null });
            if (error) { console.error(error); return toast("No se pudo guardar"); }
            d.close(); toast(saldar ? "Marcado como pagado completo ✔" : "Listo, se deshizo");
            try { await cargar(); } catch (e) { console.error(e); }
            pintar();
          } }, saldar ? "Marcar pagado completo" : "Deshacer")]);
      setTimeout(() => nota.focus(), 0);
    }

    // ---- Partners ----
    function panelPartners() {
      const nCuentas = {}; const nClientes = {};
      cuentas.forEach((c) => { nCuentas[c.partner_id] = (nCuentas[c.partner_id] || 0) + 1; if (c.estado === "cliente") nClientes[c.partner_id] = (nClientes[c.partner_id] || 0) + 1; });
      const acceso = (p) => !p.activo ? ["Inactivo", "b-gris"] : !p.user_id ? ["Invitación pendiente", "b-ambar"] : ["Con acceso", "b-verde"];
      const q = norm(st.busqueda);
      const filas = partners.filter((p) => !q || norm(p.nombre + " " + p.email + " " + (p.codigos || []).join(" ")).includes(q)).map((p) => {
        const [t, c] = acceso(p);
        return el("tr", {},
          el("td", {}, el("div", { text: p.nombre }), el("div", { class: "muted", text: `${p.email} · ${TIPO_LBL[p.tipo || "partner"]}` }),
            p.fact_cuit ? el("div", { class: "muted fact-line", text: `${p.fact_razon_social || ""} · CUIT ${p.fact_cuit}${p.fact_condicion_iva ? " · " + p.fact_condicion_iva : ""}` })
              : el("div", { class: "muted fact-line falta", text: "Sin datos de facturación" })),
          el("td", {}, (p.codigos || []).map((k) => el("span", { class: "code-pill", text: k }))),
          el("td", {}, el("div", { text: p.ciudad || "—" }), el("div", { class: "muted", text: p.pais || "" })),
          el("td", { class: "r num", text: fmtNum.format(nCuentas[p.id] || 0) }),
          el("td", { class: "r num", text: fmtNum.format(nClientes[p.id] || 0) }),
          el("td", {}, el("span", { class: "badge " + c, text: t })),
          el("td", {}, el("div", { class: "actions" },
            el("button", { class: "btn btn-sm" + (p.activo ? "" : " btn-primary"), onclick: async (e) => {
              const nuevo = !p.activo;
              if (nuevo && !p.user_id && !confirm(`¿Activar a ${p.nombre}? En el próximo sync le llega el mail de invitación a ${p.email}.`)) return;
              e.currentTarget.disabled = true;
              const { error } = await sb.from("partners").update({ activo: nuevo }).eq("id", p.id);
              if (error) { console.error(error); e.currentTarget.disabled = false; return toast("No se pudo cambiar: " + (error.message || error.code)); }
              p.activo = nuevo; toast(nuevo ? (p.user_id ? `${p.nombre} activado` : `${p.nombre} activado. La invitación sale en el próximo sync.`) : `${p.nombre} desactivado`); pintar();
            } }, p.activo ? "Desactivar" : "Activar"),
            el("button", { class: "btn btn-sm", onclick: () => dlgPartner(p) }, "Editar"))));
      });
      const busq = el("input", { class: "input", type: "search", placeholder: "Buscar partner o código…", value: st.busqueda, "aria-label": "Buscar",
        oninput: (e) => { st.busqueda = e.target.value; const pos = e.target.selectionStart; pintar(); const n = contenido.querySelector('input[type="search"]'); n.focus(); n.setSelectionRange(pos, pos); } });

      const filasSin = sinPartner.map((s) => {
        const selP = selectorPartner("", () => {}, "Asignar a…");
        return el("tr", {},
          el("td", {}, el("span", { class: "code-pill", text: s.codigo_key })),
          el("td", { class: "muted", text: s.ejemplo || "" }),
          el("td", { class: "r num", text: s.cantidad }),
          el("td", {}, el("div", { class: "actions" }, selP, el("button", { class: "btn btn-sm", onclick: async () => {
            const p = partners.find((x) => x.id === selP.value); if (!p) return toast("Elegí un partner");
            const cods = [...new Set([...(p.codigos || []), limpiarCodigo(s.ejemplo || "PARTNER." + s.codigo_key)])];
            const { error } = await sb.from("partners").update({ codigos: cods }).eq("id", p.id);
            if (error) return toast("No se pudo asignar");
            p.codigos = cods; sinPartner = sinPartner.filter((x) => x !== s); toast(`Código asignado a ${p.nombre}. Se refleja en el próximo sync.`); pintar();
          } }, "Asignar"))));
      });

      return el("div", {},
        el("section", { class: "panel" },
          el("div", { class: "panel-head" }, el("h3", { text: "Partners" }), el("div", { class: "spacer" }), busq,
            el("button", { class: "btn btn-primary btn-sm", onclick: () => dlgPartner(null) }, "+ Nuevo partner")),
          tabla([{ t: "Partner" }, { t: "Códigos" }, { t: "Ciudad" }, { t: "Cuentas", r: true }, { t: "Clientes", r: true }, { t: "Acceso" }, { t: "" }], filas, "Todavía no hay partners cargados."),
          el("div", { class: "panel-body" }, el("p", { class: "help", style: "margin:0", text: "Al crear un partner, el próximo sync le manda un mail para que elija su contraseña. Los cambios de códigos también se aplican en el próximo sync (cada 2 horas, o corrélo a mano desde GitHub → Actions)." }))),
        el("section", { class: "panel" },
          el("div", { class: "panel-head" }, el("h3", { text: "Códigos “partner” en HubSpot sin asignar" })),
          tabla([{ t: "Clave" }, { t: "Ejemplo en HubSpot" }, { t: "Deals", r: true }, { t: "" }], filasSin, "Todos los códigos están asignados.")));
    }

    function dlgPartner(p) {
      const esNuevo = !p; p = p || { nombre: "", email: "", pais: "Argentina", codigos: [], activo: true, tipo: "partner" };
      const nombre = el("input", { class: "input", id: "pn", value: p.nombre, required: true });
      const email = el("input", { class: "input", id: "pe", type: "email", value: p.email, required: true, disabled: !esNuevo && !!p.user_id });
      const pais = el("select", { class: "input", id: "pp" }, ["Argentina", "Chile", "México", "Colombia", "Uruguay", "Paraguay", "Perú", "Brasil", "España"].map((x) => el("option", { value: x, selected: p.pais === x, text: x })));
      const ciudad = el("input", { class: "input", id: "pci", value: p.ciudad || "", placeholder: "Ej: Balcarce, Buenos Aires" });
      const fRs = el("input", { class: "input", id: "pfr", value: p.fact_razon_social || "", placeholder: "Como figura en la factura" });
      const fCuit = el("input", { class: "input", id: "pfc", value: p.fact_cuit || "", placeholder: "20-12345678-9", inputmode: "numeric" });
      const fIva = el("select", { class: "input", id: "pfi" }, ["", "Monotributo", "Responsable Inscripto", "Exento"].map((x) => el("option", { value: x, selected: (p.fact_condicion_iva || "") === x, text: x || "—" })));
      const fDom = el("input", { class: "input", id: "pfd", value: p.fact_domicilio || "", placeholder: "Domicilio fiscal" });
      const pTit = el("input", { class: "input", id: "ptt", value: p.pago_titular || "", placeholder: "Titular de la cuenta" });
      const pBan = el("input", { class: "input", id: "ptb", value: p.pago_banco || "", placeholder: "Ej: Santander, Mercado Pago" });
      const pCbu = el("input", { class: "input", id: "ptc", value: p.pago_cbu || "", placeholder: "22 dígitos", inputmode: "numeric", maxlength: "26" });
      const pAli = el("input", { class: "input", id: "pta", value: p.pago_alias || "", placeholder: "alias.de.la.cuenta" });
      const pNot = el("input", { class: "input", id: "ptn", value: p.pago_nota || "", placeholder: "Opcional" });
      const cods = el("input", { class: "input", id: "pc", value: (p.codigos || []).join(", "), placeholder: "Ej: PARTNER.GIUPPONE, alejogiuppone" });
      const activo = el("input", { type: "checkbox", id: "pa", checked: p.activo });
      const tipo = el("select", { class: "input", id: "pt" }, Object.entries(TIPO_LBL).map(([v, t]) => el("option", { value: v, selected: (p.tipo || "partner") === v, text: t })));
      const msg = el("div");
      const ok = el("button", { class: "btn btn-primary", onclick: async () => {
        msg.replaceChildren();
        const fila = {
          nombre: nombre.value.trim(), pais: pais.value, activo: activo.checked, tipo: tipo.value,
          ciudad: ciudad.value.trim() || null, fact_razon_social: fRs.value.trim() || null, fact_cuit: fCuit.value.trim() || null,
          fact_condicion_iva: fIva.value || null, fact_domicilio: fDom.value.trim() || null,
          pago_titular: pTit.value.trim() || null, pago_banco: pBan.value.trim() || null, pago_cbu: pCbu.value.replace(/\D/g, "") || null,
          pago_alias: pAli.value.trim() || null, pago_nota: pNot.value.trim() || null,
          codigos: [...new Set(cods.value.split(/[,;]+/).map(limpiarCodigo).filter((c) => claveCodigo(c)))],
        };
        if (esNuevo || !p.user_id) fila.email = email.value.trim().toLowerCase();
        if (!fila.nombre || (fila.email !== undefined && !/^\S+@\S+\.\S+$/.test(fila.email))) return msg.replaceChildren(el("div", { class: "msg msg-error", text: "Completá nombre y un email válido." }));
        if (fila.pago_cbu && fila.pago_cbu.length !== 22) return msg.replaceChildren(el("div", { class: "msg msg-error", text: "El CBU/CVU tiene que tener 22 dígitos." }));
        if (!fila.codigos.length) return msg.replaceChildren(el("div", { class: "msg msg-error", text: "Cargá al menos un código." }));
        const claves = fila.codigos.map(claveCodigo);
        const otro = partners.find((x) => x.id !== p.id && (x.codigos || []).some((k) => claves.includes(claveCodigo(k))));
        if (otro) return msg.replaceChildren(el("div", { class: "msg msg-error", text: `Ese código ya es de ${otro.nombre}.` }));
        ok.disabled = true;
        const r = esNuevo ? await sb.from("partners").insert(fila).select().single() : await sb.from("partners").update(fila).eq("id", p.id).select().single();
        ok.disabled = false;
        if (r.error) { console.error(r.error); return msg.replaceChildren(el("div", { class: "msg msg-error", text: r.error.code === "23505" ? "Ya existe un partner con ese email." : `No se pudo guardar: ${r.error.message || r.error.code || "error desconocido"}. Probá recargar la página.` })); }
        if (esNuevo) partners.push(r.data); else Object.assign(p, r.data);
        partners.sort((a, b) => a.nombre.localeCompare(b.nombre));
        d.close(); toast(esNuevo ? "Partner creado. La invitación sale en el próximo sync." : "Partner actualizado"); pintar();
      } }, esNuevo ? "Crear partner" : "Guardar");
      const d = dialogo(esNuevo ? "Nuevo partner" : "Editar partner", [msg,
        el("div", { class: "field" }, el("label", { for: "pn", text: "Nombre o razón social" }), nombre),
        el("div", { class: "field" }, el("label", { for: "pe", text: "Email (con este entra al portal)" }), email),
        el("div", { class: "grid2" },
          el("div", { class: "field" }, el("label", { for: "pp", text: "País" }), pais),
          el("div", { class: "field" }, el("label", { for: "pci", text: "Ciudad" }), ciudad)),
        el("div", { class: "field" }, el("label", { for: "pc", text: "Códigos promo (separados por coma)" }), cods,
          el("p", { class: "help", text: "Escribilos como están en HubSpot. PARTNER.GIUPPONE, partner-giuppone y FUDO.PARTNER-GIUPPONE cuentan como el mismo código. También se aceptan códigos sin \"partner\" (ej. CASASCHETTINI)." })),
        el("div", { class: "field" }, el("label", { for: "pt", text: "Tipo (define cuántos meses de premio cobra por cliente)" }), tipo),
        el("fieldset", { class: "fs" }, el("legend", { text: "Datos de facturación" }),
          el("div", { class: "field" }, el("label", { for: "pfr", text: "Razón social" }), fRs),
          el("div", { class: "grid2" },
            el("div", { class: "field" }, el("label", { for: "pfc", text: "CUIT" }), fCuit),
            el("div", { class: "field" }, el("label", { for: "pfi", text: "Condición frente al IVA" }), fIva)),
          el("div", { class: "field" }, el("label", { for: "pfd", text: "Domicilio fiscal" }), fDom)),
        el("fieldset", { class: "fs" }, el("legend", { text: "Datos para transferir" }),
          el("div", { class: "grid2" },
            el("div", { class: "field" }, el("label", { for: "ptt", text: "Titular" }), pTit),
            el("div", { class: "field" }, el("label", { for: "ptb", text: "Banco / billetera" }), pBan)),
          el("div", { class: "grid2" },
            el("div", { class: "field" }, el("label", { for: "ptc", text: "CBU / CVU" }), pCbu),
            el("div", { class: "field" }, el("label", { for: "pta", text: "Alias" }), pAli)),
          el("div", { class: "field" }, el("label", { for: "ptn", text: "Nota" }), pNot)),
        el("label", { style: "display:flex;gap:8px;align-items:center" }, activo, "Activo (puede entrar al portal)")],
        [el("button", { class: "btn", onclick: () => d.close() }, "Cancelar"), ok]);
    }

    // ---- Cuentas ----
    function panelCuentas() {
      const q = norm(st.busqueda);
      const lista = cuentas.filter((c) => (!st.filtroPartner || c.partner_id === st.filtroPartner) && (!q || norm(c.nombre + " " + (c.codigo || "")).includes(q)));
      const filas = lista.slice(0, 500).map((c) => el("tr", {},
        el("td", {}, el("a", { href: `https://app.hubspot.com/contacts/5096255/record/0-3/${encodeURIComponent(c.hubspot_deal_id)}`, target: "_blank", rel: "noopener", text: c.nombre })),
        el("td", { text: nombrePartner(c.partner_id) }),
        el("td", {}, badgeCuenta(c.estado)),
        el("td", { class: "num", text: fecha(c.fecha_creacion) }),
        el("td", { class: "num", text: fecha(c.fecha_alta) }),
        el("td", {}, c.premio_saldado
          ? [badgeSaldado(), el("div", { class: "muted", text: [c.premio_saldado_en ? "Marcado el " + fecha(c.premio_saldado_en) : "", c.premio_saldado_nota || ""].filter(Boolean).join(" · ") }),
             el("button", { class: "btn-link", onclick: () => dlgSaldar(c.hubspot_deal_id, c.nombre, false) }, "Deshacer")]
          : el("button", { class: "btn btn-sm", onclick: () => dlgSaldar(c.hubspot_deal_id, c.nombre, true) }, "Marcar pagado completo")),
        el("td", { text: c.pais || "—" })));
      const busq = el("input", { class: "input", type: "search", placeholder: "Buscar cuenta o código…", value: st.busqueda, "aria-label": "Buscar",
        oninput: (e) => { st.busqueda = e.target.value; const pos = e.target.selectionStart; pintar(); const n = contenido.querySelector('input[type="search"]'); n.focus(); n.setSelectionRange(pos, pos); } });
      return el("section", { class: "panel" },
        el("div", { class: "panel-head" }, el("h3", { text: `Cuentas (${fmtNum.format(lista.length)})` }), el("div", { class: "spacer" }),
          selectorPartner(st.filtroPartner, (v) => { st.filtroPartner = v; pintar(); }), busq),
        tabla([{ t: "Cuenta" }, { t: "Partner" }, { t: "Estado" }, { t: "Creada" }, { t: "Cliente ganado" }, { t: "Premio" }, { t: "País" }], filas, "No hay cuentas con ese filtro."),
        lista.length > 500 ? el("div", { class: "panel-body muted", text: "Mostrando las primeras 500. Usá el buscador o el filtro de partner." }) : null);
    }

    // ---- Sync ----
    function panelSync() {
      const filas = logs.map((l) => el("tr", {},
        el("td", { class: "num", text: new Date(l.ejecutado_en).toLocaleString("es-AR", FMT_FECHA_HORA) }),
        el("td", {}, el("span", { class: "badge " + (l.ok ? "b-verde" : "b-rojo"), text: l.ok ? "OK" : "Error" })),
        el("td", { class: "r num", text: l.cuentas ?? "—" }),
        el("td", { class: "r num", text: l.invitaciones ?? "—" }),
        el("td", { class: "muted", text: l.detalle || "" })));
      return el("section", { class: "panel" },
        el("div", { class: "panel-head" }, el("h3", { text: "Últimas sincronizaciones con HubSpot" })),
        tabla([{ t: "Fecha" }, { t: "Resultado" }, { t: "Cuentas", r: true }, { t: "Invitaciones", r: true }, { t: "Detalle" }], filas, "Todavía no corrió ningún sync."));
    }

    const ultimoOk = logs.find((l) => l.ok);
    const totalPend = pendientes.reduce((s, p) => s + (+p.monto || 0), 0);
    app.replaceChildren(
      topbar("Admin", session.user.email),
      el("main", { class: "wrap" },
        el("div", { class: "hello" }, el("h2", { text: "Panel de administración" }),
          el("p", { text: ultimoOk ? "Último sync: " + new Date(ultimoOk.ejecutado_en).toLocaleString("es-AR", FMT_FECHA_HORA) : "Todavía no corrió el sync." })),
        el("div", { class: "kpis" },
          kpi("Partners activos", fmtNum.format(partners.filter((p) => p.activo).length), `${partners.filter((p) => p.activo && !p.user_id).length} con invitación pendiente`),
          kpi("Cuentas con código", fmtNum.format(cuentas.length), `${fmtNum.format(cuentas.filter((c) => c.estado === "cliente").length)} clientes`),
          kpi("Premios a pagar", plata(totalPend), pl(pendientes.length, "cuota devengada", "cuotas devengadas")),
          kpi("Facturas a revisar", fmtNum.format(facturas.filter((f) => f.estado === "presentada").length), pl(sinPartner.length, "código sin asignar", "códigos sin asignar"))),
        contenido));
    pintar();
  }

  // ===================================================================
  // Arranque
  // ===================================================================
  sb.auth.onAuthStateChange((evento) => {
    if (evento === "PASSWORD_RECOVERY") vistaNuevaPassword(false);
  });

  (async () => {
    const { data: { session } } = await sb.auth.getSession();
    if (FLUJO_PASSWORD && session) return vistaNuevaPassword(ES_INVITACION);
    if (!session && /error_code=|error=/.test(HASH_INICIAL)) {
      history.replaceState(null, "", location.pathname);
      return vistaLogin("El link venció o ya se usó. Pedí uno nuevo con “¿Olvidaste tu contraseña?”.");
    }
    if (!session) return vistaLogin();
    vistaInicio(session);
  })();
})();
