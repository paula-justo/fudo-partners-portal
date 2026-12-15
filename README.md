# Fudo Partners Portal

Portal donde cada partner entra con su **email y contraseña** y ve (por ahora **solo Argentina**; se cambia en `PAISES` de `sync/sync_hubspot.py`):

- **Mis cuentas**: los negocios que se registraron con su código promo (estado, alta, plan, país).
- **Premios**: las 5 cuotas por cada cuenta que pasa a cliente (pagadas, a cobrar, próximas, canceladas).
- **Facturas**: sube sus facturas y ve el comprobante de transferencia cuando Fudo le paga.

Y un **panel de admin** (para el equipo de Fudo) para cargar partners, asignar códigos, marcar premios pagados y revisar facturas.

## Cómo funciona

```
HubSpot (deals con código PARTNER…) + Metabase (pagos de los clientes)
      │  cada 2 horas, GitHub Action  (sync/sync_hubspot.py)
      ▼
Supabase (base + login + archivos)  ◄──── web/ (portal, publicado en GitHub Pages)
```

- **Login y seguridad**: Supabase Auth. Cada partner ve **solo lo suyo**: lo controla la base (Row Level Security), no la página.
- **Vínculo cuenta → partner**: por el campo `codigo_promocional` del deal. Da igual cómo esté escrito:
  `PARTNER.GIUPPONE`, `partner-giuppone`, `FUDO.PARTNER-GIUPPONE` → clave `giuppone`.
  Si un partner usa dos códigos distintos (ej. `giuppone` y `alejogiuppone`), se le cargan los dos.
- **Premios**: salen de lo que **cada cliente pagó de verdad**, según Metabase. Como la API de Metabase no es accesible desde afuera de la red de Fudo, una vez por mes un admin descarga el CSV de la question [5500](https://metabase.fu.do/question/5500) y lo sube en el portal (*Premios a pagar → Cargar CSV de pagos*). Ver la regla en *Cómo se calculan los premios*.
- **Altas de partners**: el admin crea el partner en el portal → en el próximo sync le llega un mail para elegir su contraseña.

---

## Puesta en marcha (paso a paso, ~40 minutos)

### Paso 1 · Crear el proyecto en Supabase

1. Entrá a https://supabase.com → **Start your project** → logueate (podés usar tu cuenta de GitHub).
2. **New project**:
   - Name: `fudo-partners`
   - Database password: generá una y guardala en tu gestor de contraseñas.
   - Region: **South America (São Paulo)**.
3. Esperá 1–2 minutos a que termine de crearse.

### Paso 2 · Crear las tablas

1. En el menú de la izquierda: **SQL Editor** → **New query**.
2. Abrí el archivo `supabase/schema.sql`, copiá **todo** y pegalo.
3. Tocá **Run**. Tiene que decir *Success. No rows returned*.

### Paso 3 · Configurar el login

1. **Authentication → Sign In / Providers → Email**:
   - Dejá **Email** activado.
   - **Desactivá "Allow new users to sign up"** (así nadie se puede registrar solo; solo entran los partners que invitás).
2. **Authentication → URL Configuration**:
   - **Site URL**: la URL del portal (la vas a tener en el Paso 7, algo como `https://paula-justo.github.io/fudo-partners-portal/`). Volvé a completarlo cuando la tengas.
   - **Redirect URLs** → agregá la misma URL.
3. **Authentication → Emails → SMTP Settings** ⚠️ **Importante**: el mail que trae Supabase de fábrica manda muy pocos correos por hora y solo sirve para probar. Para producción configurá un SMTP propio (por ejemplo, una casilla `partners@fu.do` de Google Workspace con contraseña de aplicación, o SendGrid/Resend). Pedile los datos a quien maneje los mails en Fudo.
4. (Opcional) **Authentication → Emails → Templates**: traducí los mails al castellano. Sugerencia:
   - *Invite user* — Asunto: `Tu acceso al Portal de Partners de Fudo` · Cuerpo: `¡Hola! Ya podés ver tus cuentas y premios en el Portal de Partners. <a href="{{ .ConfirmationURL }}">Elegí tu contraseña acá</a>.`
   - *Reset password* — Asunto: `Recuperá tu contraseña` · Cuerpo: `<a href="{{ .ConfirmationURL }}">Elegí una contraseña nueva</a>. Si no lo pediste, ignorá este mail.`

### Paso 4 · Crear tu usuario de admin

1. **Authentication → Users → Add user → Create new user**: tu email de Fudo + una contraseña. Tildá **Auto Confirm User**.
2. **SQL Editor → New query**, pegá esto cambiando el mail y tocá **Run**:
   ```sql
   insert into public.admins (user_id)
   select id from auth.users where email = 'TU_EMAIL@fu.do';
   ```
   Repetí para cada persona de Fudo que tenga que administrar.

### Paso 5 · Anotar las claves de Supabase

En **Project Settings → API** (o **Data API**) vas a ver:
- **Project URL** → `https://xxxx.supabase.co`
- **anon public** key → es pública, va en la página.
- **service_role** key → **es secreta**, solo va en GitHub Secrets. Nunca la pegues en ningún archivo.

### Paso 6 · Subir el código a GitHub

1. En GitHub: **New repository** → nombre `fudo-partners-portal`.
   - Si tu cuenta de GitHub es gratuita, crealo **Public** (GitHub Pages en repos privados requiere plan pago). Es seguro: el código no tiene datos ni claves secretas.
2. **Add file → Upload files** → arrastrá el contenido de esta carpeta (incluida la carpeta `.github`; si el navegador no la muestra por ser oculta, creá los dos archivos a mano con **Add file → Create new file** escribiendo la ruta `.github/workflows/sync.yml` y `.github/workflows/pages.yml` y pegando su contenido).
3. Editá `web/config.js` (lápiz ✏️ en GitHub) y completá `SUPABASE_URL` y `SUPABASE_ANON_KEY` con lo del Paso 5. **Commit changes**.

### Paso 7 · Publicar el portal

1. En el repo: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. **Actions** → *Publicar portal (GitHub Pages)* → **Run workflow**.
3. Cuando termine (tilde verde), la URL aparece en **Settings → Pages**. Esa es la URL que les vas a pasar a los partners.
4. Volvé al Paso 3.2 y poné esa URL en Supabase (Site URL y Redirect URLs).

### Paso 8 · Configurar el sync con HubSpot

1. Token de HubSpot: podés reusar el de la Private App de `fudo-hubspot-automations` si tiene el permiso **crm.objects.deals.read**. Si no, en HubSpot: **Settings → Integrations → Private Apps → Create** con ese permiso (si el sync falla al leer pipelines, agregale también **crm.schemas.deals.read**).
2. En el repo: **Settings → Secrets and variables → Actions**:
   - Pestaña **Secrets** → **New repository secret**, cargá tres:
     - `HUBSPOT_TOKEN` → el token de HubSpot
     - `SUPABASE_URL` → la Project URL
     - `SUPABASE_SERVICE_KEY` → la **service_role** key
   - Pestaña **Variables** → **New repository variable**:
     - `PORTAL_URL` → la URL del Paso 7 (con la `/` final)
   - (`METABASE_URL` y `METABASE_API_KEY` son opcionales: solo sirven si algún día la API de Metabase se habilita desde afuera.)
3. **Actions** → *Sync HubSpot → Portal de Partners* → **Run workflow**. Tarda 1–2 minutos.
4. Desde ahí corre solo cada 2 horas.

### Paso 9 · Cargar los partners

1. Entrá al portal con tu usuario admin.
2. Pestaña **Partners** → abajo vas a ver **Códigos “partner” en HubSpot sin asignar**, con cuántos deals tiene cada uno.
3. **+ Nuevo partner**: nombre, email (con ese entra), país y su(s) código(s). O usá **Asignar a…** en la lista de códigos sin asignar.
4. En el próximo sync (o corrélo a mano, Paso 8.3) el partner recibe el mail para elegir su contraseña y ya ve sus cuentas.

---

## Día a día (admin)

| Tarea | Dónde |
|---|---|
| **Cargar pagos del mes** (1 vez por mes, antes de pagar premios) | En Metabase abrí la question [5500](https://metabase.fu.do/question/5500) → **Descargar → .csv**. En el portal: **Premios a pagar → Cargar CSV de pagos**. Las cuotas aparecen en el próximo sync (o corrélo en GitHub → Actions). |
| Ver cuánto debo a cada partner | **Consolidado**: cuentas, clientes, pagado, a cobrar y próximas por partner. |
| Pedir la factura | **Consolidado → Pedir factura**: abre un mail armado en tu Gmail con el detalle por negocio. Lo revisás y lo enviás. |
| Tipo de partner | **Partners → Editar → Tipo**: Partner (5 meses), Afiliado (3 meses) o Solo seguimiento (0). |
| Pagar premios | **Premios a pagar** → tildar cuotas → *Marcar seleccionadas como pagadas*. El monto se puede corregir antes. |
| Revisar facturas | **Facturas** → *Ver* → *Marcar pagada* (subiendo el comprobante) o *Rechazar* con el motivo. |
| Nuevo partner / código | **Partners** → *+ Nuevo partner* o *Editar*. |
| Dar de baja un partner | **Partners** → *Editar* → destildar *Activo* (deja de poder entrar). |
| Ver si el sync anda | **Sync** (o GitHub → Actions). |
| Reenviar invitación / resetear acceso | El partner usa *¿Olvidaste tu contraseña?* en el login. |

## Aviso automático mensual (opcional)

Una vez por mes (desde el día `AVISO_DIA`, por defecto el 5) el sync le manda a cada partner **activo** con premios a cobrar un mail desde tu casilla de Fudo, invitándolo a entrar al portal y subir la factura. Un solo aviso por partner y mes (queda registrado en `avisos_enviados`).

Para activarlo, en GitHub → Settings → Secrets and variables → Actions:
- Secret `SMTP_USER` = tu casilla de Fudo
- Secret `SMTP_PASSWORD` = una **contraseña de aplicación** de Google (myaccount.google.com → Seguridad → Contraseñas de aplicaciones; requiere verificación en 2 pasos y que Google Workspace lo permita).
- (Opcional) Variable `AVISO_DIA` = día del mes.

Sin esos secrets no se envía nada.

## Cómo se calculan los premios

- **Cuentas**: salen de HubSpot (deals con código partner). El estado sale de la etapa del deal: “Cliente/Cierre ganado” → Cliente, “Baja” → Baja, “Perdido” → Perdida, el resto → En proceso.
- **Cantidad de cuotas según el tipo de partner** (se elige en *Partners → Editar*): **Partner = 5 meses**, **Afiliado = 3 meses**, **Solo seguimiento = 0** (ej. Casa Schettini: se ven sus cuentas, no cobra premios). Cuando una cuenta cobró todas sus cuotas aparece como **Completo**.
- **Cuotas**: solo para cuentas Cliente o Baja con *ID de cuenta Fudo* cargado en HubSpot. Cada cuota es **un mes que el cliente efectivamente pagó** (pagos `APPROVED` en Metabase; rechazados y reembolsados no cuentan), por el **monto pagado con IVA y con el descuento aplicado**.
- **Primer mes**: si el primer pago arranca el **día 15 o antes**, es la cuota 1. Si arranca **después del 15**, ese pago proporcional **se suma a la cuota 1** (el primer mes completo). El partner cobra 5 meses enteros + el proporcional.
- **Pagos trimestrales, semestrales o anuales** se reparten en partes iguales entre los meses que cubren.
- Las cuotas aparecen a medida que el cliente paga; si un pago se reembolsa, la cuota pendiente se recalcula o desaparece. **Una cuota ya marcada como pagada al partner no se toca nunca.**

Si la regla cambia, se ajusta en `sync/sync_hubspot.py` (`cuotas_de_premio` y `SQL_MESES_PAGADOS`).

## Estructura

```
web/                    portal (HTML + JS + CSS, sin build)
  config.js             URL y anon key de Supabase  ← completar
supabase/schema.sql     tablas, seguridad y storage  ← correr una vez
sync/sync_hubspot.py    sync HubSpot → Supabase + invitaciones
.github/workflows/      sync cada 2 h + publicación del portal
```

## Revisión automática de mails (pedidos de factura)

Cuando tocás **Pedir factura**, el portal registra el pedido. Un script de Google Apps Script que corre con tu Gmail revisa cada hora:

- cuándo mandaste el mail (lo busca en Enviados);
- si el partner respondió en ese hilo;
- si en la respuesta vino la factura (PDF o imagen): la sube sola a **Facturas** con la etiqueta "Llegó por mail", para que revises número e importe.

En cada partner del Consolidado se ve el estado: *enviado → respondió → factura recibida*, con link al mail y a la factura, y el botón **Pagar este pedido**.

**Instalación (una vez):**

1. Entrá a [script.google.com](https://script.google.com) con tu cuenta de Fudo → **Nuevo proyecto**. Ponele de nombre "Portal Partners · mails".
2. Borrá lo que aparece y pegá el contenido de `apps-script/revisar_mails.gs`. Guardá.
3. Engranaje (**Configuración del proyecto**) → **Propiedades del script** → agregá:
   - `SUPABASE_URL` = `https://qqiquhavkkylolywmvlu.supabase.co`
   - `SUPABASE_SERVICE_KEY` = la *secret key* de Supabase (la misma que está en GitHub Secrets).
4. Volvé al editor, elegí la función **instalar** arriba y tocá **Ejecutar**. Google te pide permisos (Gmail y conexión externa): aceptalos.
5. Listo: queda programado cada hora. En **Ejecuciones** ves el registro de cada corrida.

## Avisos de pago → comprobante en el portal

El mismo script de Gmail lee, cada hora, los mails de `notifications@fu.do` con asunto **"COMANDARINA S. R. L. – Aviso de pago N° XXXX"** y su adjunto **"Orden de Pago XXXX.pdf"**. Del PDF saca proveedor, CUIT, *Total Pagado*, fecha y comprobante imputado (ej. `FA-C 00003-00000071`), y:

1. **Busca la factura** primero por el número imputado (`00003-00000071` = `3-71`, se compara sin ceros ni letras). Si no aparece, por **CUIT** (el de *Partners → datos de facturación* o el leído de sus facturas) y su factura pendiente; si el partner tiene varias pendientes, la que coincide en importe.
2. **Sube el PDF** como comprobante (`<partner>/comprobantes/orden-de-pago-XXXX.pdf`) y marca **factura, pedido y cuotas como pagados** (función `aplicar_pago_partner` en la base).
3. **Compara lo pagado con el premio** (las cuotas del pedido; si no hay pedido, el importe de la factura). El *Total Pagado* de la orden ya incluye las **retenciones** (líneas "Retención …"): se guardan y muestran aparte ("retenciones $X · transferido $Y") y **no** cuentan como diferencia. Si no coincide, la factura queda **"Pagada · diferencia ±$X"** en rojo en el portal y en Administración. Filtro *Facturas → Pagadas con diferencia*.
4. **No procesa dos veces**: cada orden queda en la tabla `pagos_partner` con su N° y su mail (los dos únicos), y el hilo se etiqueta *Portal/Pago procesado* en Gmail.
5. **Si tiene dudas no adivina**: la orden queda en *Facturas → Avisos de pago sin asociar* con el motivo, y la asociás con **Asociar**.

Las facturas que llegan por mail ahora se cargan con **número, CUIT e importe leídos del PDF**. Las que ya estaban cargadas sin número se leen la primera vez que hace falta.

**Puesta en marcha (una vez):** correr `supabase/schema.sql` en Supabase; en el proyecto de Apps Script reemplazar `revisar_mails.gs`, activar el servicio avanzado **Drive API (v3)** (o pegar `appsscript.json` con *Mostrar archivo de manifiesto*) y ejecutar `instalar` para aceptar los permisos nuevos (Drive y Documentos, para leer los PDF).
Para cargar avisos viejos: `cargarAvisosDesde('AAAA/MM/DD')` (`probarAvisos15Dic` muestra qué haría sin guardar nada).

## Sección Administración (equipo de Finanzas)

Pestaña **Administración** en el panel admin. Muestra, por mes, las facturas que tienen que llegar (un pedido de factura por partner), cuáles llegaron, cuáles se pagaron, y los datos de facturación y bancarios de cada partner. Se puede descargar en CSV.

- **Quién entra:** las personas de la tabla `equipo`. Desde la misma pestaña, el admin les da o quita acceso; al darlo, el próximo sync les manda la invitación para elegir contraseña. Ven solo esta sección y no pueden modificar nada.
- **Resumen por mail:** el botón **Enviar resumen a Administración** abre un mail armado en Gmail (para revisar antes de enviar) con las facturas recibidas a pagar, sus datos de pago, el total y las facturas que faltan.
