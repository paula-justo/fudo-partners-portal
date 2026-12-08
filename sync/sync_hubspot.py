"""
Sync del Portal de Partners.

Qué hace en cada corrida:
  1. Invita por mail a los partners nuevos (los que cargó un admin y todavía no tienen usuario).
  2. Trae de HubSpot todos los deals con un código promo "partner" de los países en PAISES.
  3. Asigna cada deal a su partner según el código y actualiza la tabla `cuentas`.
  4. Toma lo que pagó cada cuenta cliente y arma sus 5 cuotas de premio (regla en
     `cuotas_de_premio`). Los pagos salen de la tabla `pagos_clientes`, que un admin carga
     con el CSV de Metabase desde el portal (o de la API de Metabase si algún día se habilita).
     Las cuotas ya pagadas al partner no se tocan nunca.
  5. Deja registrados los códigos que no son de ningún partner (para asignarlos desde el admin).

Variables de entorno (en GitHub → Settings → Secrets and variables → Actions):
  HUBSPOT_TOKEN          token de la Private App de HubSpot (scope crm.objects.deals.read)
  SUPABASE_URL           https://xxxx.supabase.co
  SUPABASE_SERVICE_KEY   secret key de Supabase (sb_secret_... o la service_role vieja) — ¡secreta!
  PORTAL_URL             URL pública del portal (para el link de la invitación)
  SMTP_USER / SMTP_PASSWORD  (opcional) casilla y contraseña de aplicación para el aviso mensual
                         de premios pendientes (ej. pjusto@fu.do). Sin esto, no se manda ningún aviso.
  AVISO_DIA              (opcional) día del mes desde el que se manda el aviso (default 5)
  METABASE_URL           (opcional) URL de Metabase, solo si la API es accesible desde afuera
  METABASE_API_KEY       (opcional) API key de Metabase — ¡secreta!
"""
from __future__ import annotations

import os
import re
import smtplib
import sys
import time
from email.message import EmailMessage
from zoneinfo import ZoneInfo
from datetime import date, datetime, timezone

import requests

HUBSPOT = "https://api.hubapi.com"
CANT_CUOTAS = 5          # máximo de cuotas (tipo "partner")
CUOTAS_POR_TIPO = {"partner": 5, "afiliado": 3, "seguimiento": 0}
# Países incluidos en el portal (valor de "País/Región" en HubSpot). Por ahora solo Argentina.
PAISES = ["Argentina"]
DIA_CORTE = 15          # primer pago que arranca después de este día → se suma a la cuota 1
METABASE_DB = 4         # "Fudata Clickhouse"
CUENTAS_POR_CONSULTA = 250

DEAL_PROPS = [
    "dealname", "codigo_promocional", "pipeline", "dealstage", "createdate",
    "closedate", "pais_region", "account_id", "account_plan", "fecha_de_baja",
    "abono_mensual____",
]


# ---------------------------------------------------------------------------
# Lógica pura (testeable sin red)
# ---------------------------------------------------------------------------

def clave_codigo(codigo: str) -> str | None:
    """Normaliza un código promo de partner a una clave única.

    "PARTNER.GIUPPONE" / "partner-giuppone" / "FUDO.PARTNER-GIUPPONE" / "partner. giuppone"
    → "giuppone". Devuelve None si no es un código de partner o no tiene nombre.
    """
    if not codigo:
        return None
    c = codigo.strip().lower()
    m = re.search(r"partner(.*)$", c)
    if not m:
        return None
    resto = re.sub(r"[^a-z0-9]", "", m.group(1))
    return resto or None


def solo_alfanum(codigo: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (codigo or "").strip().lower())


def clave_de_partner(codigo: str) -> str | None:
    """Clave de un código cargado en un partner.
    Con "partner" adentro → la parte después de "partner" ("PARTNER.GIUPPONE" → "giuppone").
    Sin "partner" (ej. "CASASCHETTINI", "AFILIADO.AZZI") → el código completo sin signos."""
    if "partner" in (codigo or "").lower():
        return clave_codigo(codigo)
    return solo_alfanum(codigo) or None


def claves_candidatas(valor: str | None) -> list[str]:
    """Todas las claves con las que un deal puede matchear a un partner."""
    out = []
    for parte in re.split(r"[;,]", valor or ""):
        for k in (clave_codigo(parte), solo_alfanum(parte)):
            if k and k not in out:
                out.append(k)
    return out


def claves_de_campo(valor: str | None) -> list[str]:
    """Un deal puede tener varios códigos separados por ; o , ("planlitemx; partner.expertics")."""
    if not valor:
        return []
    claves = []
    for parte in re.split(r"[;,]", valor):
        k = clave_codigo(parte)
        if k and k not in claves:
            claves.append(k)
    return claves


def estado_por_etapa(etiqueta_etapa: str | None, etapa_id: str | None) -> str:
    e = (etiqueta_etapa or "").strip().lower()
    if etapa_id == "closedwon" or "client" in e or "cierre ganado" in e:
        return "cliente"
    if "baja" in e:
        return "baja"
    if "perdid" in e or "cierre perdido" in e or etapa_id == "closedlost":
        return "perdida"
    return "en_proceso"


def a_fecha(valor: str | None) -> str | None:
    """HubSpot devuelve fechas ISO ('2026-12-01T18:22:20.506Z') o epoch ms."""
    if not valor:
        return None
    try:
        if valor.isdigit():
            return datetime.fromtimestamp(int(valor) / 1000, tz=timezone.utc).date().isoformat()
        return valor[:10]
    except Exception:
        return None


def a_numero(valor: str | None) -> float | None:
    if valor in (None, ""):
        return None
    try:
        return float(str(valor).replace(",", "."))
    except ValueError:
        return None


def sumar_meses(d: date, n: int) -> date:
    m = d.month - 1 + n
    return date(d.year + m // 12, m % 12 + 1, 1)


def cuotas_de_premio(cuenta: dict, meses_pagados: list[dict], max_cuotas: int = CANT_CUOTAS) -> list[dict]:
    """Regla de premios (definida por Paula, dic-2026):

    - Cada cuota = un mes que el cliente efectivamente pagó (pagos aprobados, con IVA y
      con el descuento aplicado). Meses rechazados o reembolsados no cuentan.
    - Si el primer mes pagado arranca el día 15 o antes, es la cuota 1.
      Si arranca después del 15 (pago proporcional), ese monto se suma a la cuota 1,
      que pasa a ser el primer mes completo. Así el partner cobra 5 meses enteros + el proporcional.
    - Pagos trimestrales/semestrales/anuales vienen ya repartidos por mes desde la consulta.
    - Cantidad de cuotas según el tipo: partner 5, afiliado 3, seguimiento 0.

    meses_pagados: [{"mes": "2026-11-01", "dia_inicio": 19, "monto": 34770.0}, ...]
    """
    if cuenta["estado"] not in ("cliente", "baja") or not meses_pagados or max_cuotas <= 0:
        return []
    meses = sorted(meses_pagados, key=lambda m: m["mes"])
    extra, extra_mes = 0.0, None
    if int(meses[0]["dia_inicio"]) > DIA_CORTE:
        extra, extra_mes = float(meses[0]["monto"]), meses[0]["mes"]
        meses = meses[1:]
    cuotas = []
    for i, m in enumerate(meses[:max_cuotas]):
        monto = float(m["monto"]) + (extra if i == 0 else 0.0)
        cuotas.append({
            "cuenta_id": cuenta["hubspot_deal_id"],
            "cuota": i + 1,
            "periodo": str(m["mes"])[:10],
            "monto": round(monto, 2),
            "comentario": (f"Incluye el pago proporcional de {nombre_mes(extra_mes)}" if i == 0 and extra_mes else None),
        })
    return cuotas


MESES_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
            "agosto", "septiembre", "octubre", "noviembre", "diciembre"]


def nombre_mes(iso: str) -> str:
    y, m = str(iso)[:7].split("-")
    return f"{MESES_ES[int(m) - 1]} {y}"


SQL_MESES_PAGADOS = """
WITH pagos AS (
  SELECT a.account_id AS account_id,
         toDate(parseDateTimeBestEffort(extract(p.period, '^\\["([^"]+)"'))) AS desde,
         multiIf(p.frequency = 'quarterly', 3, p.frequency = 'biannually', 6, p.frequency = 'yearly', 12, 1) AS meses,
         toFloat64(p.amount_after_discount_local) AS monto
  FROM fudata_v2.account_payments_fact AS p FINAL
  JOIN fudata_v2.accounts AS a FINAL ON a.account_key = p.account_key
  WHERE a.account_id IN ({ids})
    AND a.country_normalized IN ({paises})
    AND p.status = 'APPROVED'
    AND p.account_payment_type IN ('regular', 'bank_transfer')
    AND toFloat64(p.amount_after_discount_local) > 0
),
por_mes AS (
  SELECT account_id, addMonths(toStartOfMonth(desde), i) AS mes,
         if(i = 0, toDayOfMonth(desde), 1) AS dia_inicio, monto / meses AS monto_mes
  FROM pagos ARRAY JOIN range(meses) AS i
),
agrupado AS (
  SELECT account_id, mes, min(dia_inicio) AS dia_inicio, round(sum(monto_mes), 2) AS monto
  FROM por_mes GROUP BY account_id, mes
)
SELECT account_id, toString(mes) AS mes, dia_inicio, monto
FROM (SELECT *, row_number() OVER (PARTITION BY account_id ORDER BY mes) AS rn FROM agrupado)
WHERE rn <= {max_meses}
ORDER BY account_id, mes
"""


def armar_cuentas(deals: list[dict], partners: list[dict], etapas: dict) -> tuple[list[dict], dict]:
    """Cruza deals con partners. Devuelve (cuentas, codigos_sin_partner)."""
    partner_por_clave = {}
    for p in partners:
        for k in p.get("codigos") or []:
            kk = clave_de_partner(k)
            if kk:
                partner_por_clave[kk] = p["id"]

    cuentas, sin_partner = [], {}
    for d in deals:
        props = d.get("properties", {})
        claves = claves_de_campo(props.get("codigo_promocional"))
        candidatas = claves_candidatas(props.get("codigo_promocional"))
        partner_id = next((partner_por_clave[k] for k in candidatas if k in partner_por_clave), None)
        if not partner_id:
            for k in claves:
                s = sin_partner.setdefault(k, {"codigo_key": k, "ejemplo": props.get("codigo_promocional"), "cantidad": 0})
                s["cantidad"] += 1
            continue
        etapa_id = props.get("dealstage")
        pipeline_id = props.get("pipeline")
        pipe_label, etapa_label = etapas.get((pipeline_id, etapa_id), (pipeline_id, etapa_id))
        estado = estado_por_etapa(etapa_label, etapa_id)
        cuentas.append({
            "hubspot_deal_id": str(d["id"]),
            "partner_id": partner_id,
            "nombre": (props.get("dealname") or "Sin nombre").strip(),
            "pais": props.get("pais_region"),
            "codigo": props.get("codigo_promocional"),
            "pipeline": pipe_label,
            "etapa": etapa_label,
            "estado": estado,
            "fecha_creacion": a_fecha(props.get("createdate")),
            "fecha_alta": a_fecha(props.get("closedate")) if estado in ("cliente", "baja") else None,
            "fecha_baja": a_fecha(props.get("fecha_de_baja")) if estado == "baja" else None,
            "plan": props.get("account_plan"),
            "fudo_account_id": props.get("account_id"),
            "abono_mensual": a_numero(props.get("abono_mensual____")),
        })
    return cuentas, sin_partner


# ---------------------------------------------------------------------------
# Clientes HTTP
# ---------------------------------------------------------------------------

class HubSpot:
    def __init__(self, token: str):
        self.s = requests.Session()
        self.s.headers.update({"Authorization": f"Bearer {token}", "Content-Type": "application/json"})

    def _req(self, method, path, **kw):
        for intento in range(5):
            r = self.s.request(method, HUBSPOT + path, timeout=60, **kw)
            if r.status_code == 429 or r.status_code >= 500:
                time.sleep(2 * (intento + 1))
                continue
            r.raise_for_status()
            return r.json()
        r.raise_for_status()

    def etapas(self) -> dict:
        data = self._req("GET", "/crm/v3/pipelines/deals")
        out = {}
        for p in data.get("results", []):
            for st in p.get("stages", []):
                out[(p["id"], st["id"])] = (p["label"], st["label"])
        return out

    def deals_partner(self) -> list[dict]:
        """Todos los deals cuyo código promo contiene 'partner'.
        Pagina por hs_object_id para no chocar con el tope de 10.000 del search."""
        deals, ultimo_id = [], "0"
        while True:
            body = {
                "filterGroups": [{"filters": [
                    {"propertyName": "codigo_promocional", "operator": "CONTAINS_TOKEN", "value": "partner*"},
                    {"propertyName": "hs_object_id", "operator": "GT", "value": ultimo_id},
                    {"propertyName": "pais_region", "operator": "IN", "values": PAISES},
                ]}],
                "sorts": [{"propertyName": "hs_object_id", "direction": "ASCENDING"}],
                "properties": DEAL_PROPS,
                "limit": 200,
            }
            data = self._req("POST", "/crm/v3/objects/deals/search", json=body)
            res = data.get("results", [])
            deals.extend(res)
            if len(res) < 200:
                return deals
            ultimo_id = res[-1]["id"]
            time.sleep(0.3)  # el search de HubSpot admite ~5 req/s

    def deals_por_codigos(self, codigos: list[str]) -> list[dict]:
        """Deals con códigos que no dicen "partner" (ej. CASASCHETTINI, AFILIADO.AZZI).
        Busca por las palabras del código; el match exacto se hace después en armar_cuentas."""
        grupos = []
        for c in codigos:
            palabras = [w for w in re.split(r"[^a-z0-9]+", c.lower()) if w][:4]
            if palabras:
                grupos.append({"filters": [{"propertyName": "codigo_promocional", "operator": "CONTAINS_TOKEN", "value": w}
                                           for w in palabras] + [{"propertyName": "pais_region", "operator": "IN", "values": PAISES}]})
        deals = []
        for i in range(0, len(grupos), 5):  # HubSpot admite hasta 5 grupos por búsqueda
            despues = None
            while True:
                body = {"filterGroups": grupos[i:i + 5], "properties": DEAL_PROPS, "limit": 200}
                if despues:
                    body["after"] = despues
                data = self._req("POST", "/crm/v3/objects/deals/search", json=body)
                deals.extend(data.get("results", []))
                despues = (data.get("paging") or {}).get("next", {}).get("after")
                time.sleep(0.3)
                if not despues:
                    break
        return deals


class Metabase:
    def __init__(self, url: str, api_key: str):
        self.url = url.rstrip("/")
        self.s = requests.Session()
        self.s.headers.update({"x-api-key": api_key, "Content-Type": "application/json"})

    def sql(self, query: str) -> list[list]:
        r = self.s.post(f"{self.url}/api/dataset", timeout=180,
                        json={"database": METABASE_DB, "type": "native", "native": {"query": query}})
        if r.status_code >= 400:
            raise RuntimeError(f"Metabase {r.status_code}: {r.text[:500]}")
        j = r.json()
        if j.get("error") or j.get("status") == "failed":
            raise RuntimeError(f"Metabase: {str(j.get('error'))[:500]}")
        return j["data"]["rows"]

    def meses_pagados(self, account_ids: list[int]) -> dict[int, list[dict]]:
        """{account_id: [{"mes", "dia_inicio", "monto"}, ...]} — primeros 6 meses pagados."""
        out: dict[int, list[dict]] = {}
        ids = sorted({int(x) for x in account_ids})
        for i in range(0, len(ids), CUENTAS_POR_CONSULTA):
            lote = ",".join(str(x) for x in ids[i:i + CUENTAS_POR_CONSULTA])  # solo enteros: sin riesgo de inyección
            for acc, mes, dia, monto in self.sql(SQL_MESES_PAGADOS.format(ids=lote, max_meses=CANT_CUOTAS + 1,
                                                                paises=",".join("'" + p.replace("'", "") + "'" for p in PAISES))):
                out.setdefault(int(acc), []).append({"mes": str(mes)[:10], "dia_inicio": int(dia), "monto": float(monto)})
        return out


def id_fudo(valor) -> int | None:
    try:
        return int(str(valor).strip().split(".")[0])
    except (TypeError, ValueError):
        return None


class LimiteDeMails(Exception):
    pass


class Supabase:
    def __init__(self, url: str, service_key: str):
        self.url = url.rstrip("/")
        self.s = requests.Session()
        self.s.headers.update({"apikey": service_key, "Content-Type": "application/json"})
        # Las claves viejas (service_role, empiezan con "eyJ") son JWT y también van como Bearer.
        # Las nuevas (sb_secret_...) no son JWT: alcanza con el header apikey.
        if service_key.startswith("eyJ"):
            self.s.headers["Authorization"] = f"Bearer {service_key}"

    def _r(self, method, path, **kw):
        r = self.s.request(method, self.url + path, timeout=60, **kw)
        if r.status_code >= 400:
            raise RuntimeError(f"Supabase {method} {path} → {r.status_code}: {r.text[:500]}")
        return r.json() if r.text else None

    def select(self, tabla, query="select=*"):
        return self._r("GET", f"/rest/v1/{tabla}?{query}")

    def upsert(self, tabla, filas, on_conflict, ignorar_duplicados=False):
        pref = "resolution=ignore-duplicates" if ignorar_duplicados else "resolution=merge-duplicates"
        for i in range(0, len(filas), 500):
            self._r("POST", f"/rest/v1/{tabla}?on_conflict={on_conflict}",
                    json=filas[i:i + 500], headers={"Prefer": f"{pref},return=minimal"})

    def update(self, tabla, filtro, cambios):
        self._r("PATCH", f"/rest/v1/{tabla}?{filtro}", json=cambios, headers={"Prefer": "return=minimal"})

    def delete(self, tabla, filtro):
        self._r("DELETE", f"/rest/v1/{tabla}?{filtro}", headers={"Prefer": "return=minimal"})

    def meses_pagados(self, account_ids: list[int]) -> dict[int, list[dict]]:
        """Lee la tabla pagos_clientes (cargada por CSV) con el mismo formato que Metabase.meses_pagados."""
        pedidos = {int(x) for x in account_ids}
        out: dict[int, list[dict]] = {}
        desde = 0
        while True:
            filas = self._r("GET", f"/rest/v1/pagos_clientes?select=account_id,mes,dia_inicio,monto"
                                   f"&order=account_id,mes&limit=1000&offset={desde}")
            for f in filas:
                acc = int(f["account_id"])
                if acc in pedidos:
                    out.setdefault(acc, []).append({"mes": str(f["mes"])[:10], "dia_inicio": int(f["dia_inicio"]),
                                                    "monto": float(f["monto"])})
            if len(filas) < 1000:
                break
            desde += 1000
        # Igual que en Metabase: solo los primeros meses pagados de cada cuenta.
        return {k: sorted(v, key=lambda m: m["mes"])[:CANT_CUOTAS + 1] for k, v in out.items()}

    def rpc(self, funcion, args):
        return self._r("POST", f"/rest/v1/rpc/{funcion}", json=args)

    def insert(self, tabla, filas):
        self._r("POST", f"/rest/v1/{tabla}", json=filas, headers={"Prefer": "return=minimal"})

    # --- Auth admin ---
    def invitar(self, email, redirect_to, data=None):
        cuerpo = {"email": email}
        if data:
            cuerpo["data"] = data
        r = self.s.post(f"{self.url}/auth/v1/invite", params={"redirect_to": redirect_to},
                        json=cuerpo, timeout=60)
        if r.status_code < 300:
            return r.json()["id"]
        if r.status_code == 422:  # ya existe: lo buscamos
            return self.buscar_usuario(email)
        if r.status_code == 429:  # límite de mails por hora: se reintenta en la próxima corrida
            raise LimiteDeMails()
        raise RuntimeError(f"Invitación a {email} falló: {r.status_code} {r.text[:300]}")

    def buscar_usuario(self, email):
        pagina = 1
        while True:
            r = self._r("GET", f"/auth/v1/admin/users?page={pagina}&per_page=200")
            usuarios = r.get("users", []) if isinstance(r, dict) else r
            for u in usuarios:
                if (u.get("email") or "").lower() == email.lower():
                    return u["id"]
            if len(usuarios) < 200:
                return None
            pagina += 1


# ---------------------------------------------------------------------------
# Corrida
# ---------------------------------------------------------------------------

def fmt_plata(n: float) -> str:
    return "$ " + f"{n:,.0f}".replace(",", ".")


def enviar_avisos(sb: "Supabase", portal_url: str) -> int:
    """Una vez por mes (desde AVISO_DIA), avisa a cada partner activo con premios a cobrar
    que entre al portal. Sale desde SMTP_USER (ej. pjusto@fu.do). Sin SMTP configurado, no hace nada."""
    usuario, clave = os.environ.get("SMTP_USER"), os.environ.get("SMTP_PASSWORD")
    if not (usuario and clave):
        print("  avisos: SMTP no configurado, no se envía nada")
        return 0
    hoy = datetime.now(ZoneInfo("America/Argentina/Buenos_Aires")).date()
    if hoy.day < int(os.environ.get("AVISO_DIA") or 5):
        print(f"  avisos: todavía no es el día de aviso (hoy {hoy.day})")
        return 0
    mes = hoy.replace(day=1).isoformat()
    ya = {a["partner_id"] for a in sb.select("avisos_enviados", f"select=partner_id&mes=eq.{mes}")}
    partners = {p["id"]: p for p in sb.select(
        "partners", "select=id,nombre,email,activo,user_id,genera_premios&activo=is.true&genera_premios=is.true&user_id=not.is.null")}
    saldo: dict[str, float] = {}
    for pr in sb.select("premios", f"select=partner_id,monto&estado=eq.pendiente&periodo=lte.{mes}"):
        if pr["partner_id"] in partners:
            saldo[pr["partner_id"]] = saldo.get(pr["partner_id"], 0) + float(pr["monto"] or 0)
    enviados = 0
    with smtplib.SMTP_SSL(os.environ.get("SMTP_HOST") or "smtp.gmail.com", 465, timeout=60) as smtp:
        smtp.login(usuario, clave)
        for pid, total in saldo.items():
            if pid in ya or total <= 0:
                continue
            p = partners[pid]
            msg = EmailMessage()
            msg["From"] = f"Paula Justo - Fudo <{usuario}>"
            msg["To"] = p["email"]
            msg["Subject"] = "Fudo | Tenés premios para cobrar"
            msg.set_content(
                f"Hola {p['nombre'].split(' ')[0]},\n\n"
                f"Tenés {fmt_plata(total)} en premios para cobrar por tus clientes de Fudo.\n\n"
                f"Entrá al Portal de Partners para ver el detalle por negocio y subir tu factura:\n{portal_url}\n\n"
                "Datos de facturación: Comandarina SRL · CUIT 30-71773923-6\n\n"
                "¡Gracias!\nPaula Justo\nCountry Manager · Fudo")
            smtp.send_message(msg)
            sb.insert("avisos_enviados", [{"partner_id": pid, "mes": mes, "monto": round(total, 2)}])
            enviados += 1
            print(f"  aviso enviado a {p['email']} ({fmt_plata(total)})")
    return enviados


def invitar_pendientes(sb: Supabase, portal_url: str) -> int:
    pendientes = sb.select("partners", "select=id,email&user_id=is.null&activo=is.true")
    n = 0
    for p in pendientes:
        try:
            uid = sb.invitar(p["email"], portal_url)
        except LimiteDeMails:
            print(f"  límite de mails alcanzado: quedan {len(pendientes) - n} invitaciones para la próxima corrida")
            break
        if uid:
            sb.update("partners", f"id=eq.{p['id']}",
                      {"user_id": uid, "invitado_en": datetime.now(timezone.utc).isoformat()})
            n += 1
            print(f"  invitado: {p['email']}")
    # Equipo de Administración (ven solo la sección de facturas)
    try:
        equipo = sb.select("equipo", "select=email&user_id=is.null&activo=is.true")
    except Exception as e:  # tabla todavía no creada
        print(f"  equipo: {e}")
        equipo = []
    for x in equipo:
        try:
            uid = sb.invitar(x["email"], portal_url, data={"rol": "finanzas"})
        except LimiteDeMails:
            print("  límite de mails alcanzado: el equipo se invita en la próxima corrida")
            break
        if uid:
            sb.update("equipo", f"email=eq.{x['email']}",
                      {"user_id": uid, "invitado_en": datetime.now(timezone.utc).isoformat()})
            n += 1
            print(f"  invitado (equipo): {x['email']}")
    return n


def correr():
    for var in ("HUBSPOT_TOKEN", "SUPABASE_URL", "SUPABASE_SERVICE_KEY", "PORTAL_URL"):
        if not os.environ.get(var):
            sys.exit(f"Falta la variable {var}")

    hs = HubSpot(os.environ["HUBSPOT_TOKEN"])
    sb = Supabase(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_KEY"])
    mb = (Metabase(os.environ["METABASE_URL"], os.environ["METABASE_API_KEY"])
          if os.environ.get("METABASE_URL") and os.environ.get("METABASE_API_KEY") else None)
    invitaciones = 0
    try:
        print("1) Invitaciones")
        invitaciones = invitar_pendientes(sb, os.environ["PORTAL_URL"])

        print("2) HubSpot")
        etapas = hs.etapas()
        deals = hs.deals_partner()
        print(f"  deals con código partner: {len(deals)}")
        partners = sb.select("partners", "select=id,codigos,tipo")
        cuotas_partner = {p["id"]: CUOTAS_POR_TIPO.get(p.get("tipo") or "partner", CANT_CUOTAS) for p in partners}
        extra = sorted({k for p in partners for k in (p.get("codigos") or []) if "partner" not in k.lower()})
        if extra:
            vistos = {str(d["id"]) for d in deals}
            otros = [d for d in hs.deals_por_codigos(extra) if str(d["id"]) not in vistos]
            deals += otros
            print(f"  deals con otros códigos ({', '.join(extra)}): {len(otros)}")

        cuentas, sin_partner = armar_cuentas(deals, partners, etapas)
        print(f"  cuentas asignadas: {len(cuentas)} · códigos sin partner: {len(sin_partner)}")

        if not deals:
            raise RuntimeError("HubSpot no devolvió ningún deal: no toco nada por las dudas.")

        print("3) Supabase")
        corrida = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
        for c in cuentas:
            c["actualizado_en"] = corrida
        sb.upsert("cuentas", cuentas, "hubspot_deal_id")
        print("4) Premios (pagos de los clientes)")
        fuente = mb if mb is not None else sb
        print(f"  fuente de pagos: {'API de Metabase' if mb else 'tabla pagos_clientes (CSV cargado en el portal)'}")
        con_premio = [c for c in cuentas if c["estado"] in ("cliente", "baja") and id_fudo(c.get("fudo_account_id"))]
        pagos = fuente.meses_pagados([id_fudo(c["fudo_account_id"]) for c in con_premio])
        # Cuotas según el tipo (partner 5, afiliado 3, seguimiento 0); las que sobran y no están pagadas se borran.
        premios = [q for c in con_premio
                   for q in cuotas_de_premio(c, pagos.get(id_fudo(c["fudo_account_id"]), []),
                                             cuotas_partner.get(c["partner_id"], CANT_CUOTAS))]
        print(f"  cuentas cliente con ID Fudo: {len(con_premio)} · con pagos: {len(pagos)} · cuotas: {len(premios)}")
        sb.rpc("sync_premios", {"p_cuentas": [c["hubspot_deal_id"] for c in con_premio], "p_cuotas": premios})
        # Cancela cuotas post-baja, limpia cuentas que dejaron de ser cliente
        # y borra las que ya no vienen de HubSpot (si no tienen premios pagados).
        sb.rpc("post_sync", {"p_corrida": corrida})

        print("5) Avisos de premios pendientes")
        try:
            enviar_avisos(sb, os.environ["PORTAL_URL"])
        except Exception as e:  # un problema con el mail no frena el sync
            print(f"  avisos: error al enviar ({e})")

        sb.delete("codigos_sin_partner", "codigo_key=neq.__nada__")
        if sin_partner:
            filas = [dict(v, actualizado_en=corrida) for v in sin_partner.values()]
            sb.upsert("codigos_sin_partner", filas, "codigo_key")

        sb.insert("sync_log", [{"ok": True, "cuentas": len(cuentas), "invitaciones": invitaciones,
                                "detalle": f"{len(deals)} deals · {len(premios)} cuotas de premio · "
                                           f"{len(sin_partner)} códigos sin partner"}])
        print("Listo ✔")
    except Exception as e:  # dejamos registro del error y fallamos el job
        try:
            sb.insert("sync_log", [{"ok": False, "invitaciones": invitaciones, "detalle": str(e)[:1000]}])
        finally:
            raise


if __name__ == "__main__":
    correr()

