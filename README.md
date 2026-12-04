# Fudo Partners Portal

Portal donde cada partner entra con su **email y contraseña** y ve:

- **Mis cuentas**: los negocios que se registraron con su código promo (estado, alta, plan, país).
- **Premios**: las 5 cuotas por cada cuenta que pasa a cliente (pagadas, a cobrar, próximas, canceladas).
- **Facturas**: sube sus facturas y ve el comprobante de transferencia cuando Fudo le paga.

Y un **panel de admin** (para el equipo de Fudo) para cargar partners, asignar códigos, marcar premios pagados y revisar facturas.

## Cómo funciona

```
HubSpot (deals con código PARTNER…)
      │  cada 2 horas, GitHub Action  (sync/sync_hubspot.py)
      ▼
Supabase (base + login + archivos)  ◄──── web/ (portal, publicado en GitHub Pages)
```

- **Login y seguridad**: Supabase Auth. Cada partner ve **solo lo suyo**: lo controla la base (Row Level Security), no la página.
- **Vínculo cuenta → partner**: por el campo `codigo_promocional` del deal. Da igual cómo esté escrito:
  `PARTNER.GIUPPONE`, `partner-giuppone`, `FUDO.PARTNER-GIUPPONE` → clave `giuppone`.
  Si un partner usa dos códigos distintos (ej. `giuppone` y `alejogiuppone`), se le cargan los dos.
- **Premios**: cuando una cuenta pasa a cliente, se generan 5 cuotas mensuales desde el mes de alta, con monto = `Abono mensual ($)` del deal (editable por el admin). Si la cuenta se da de baja, las cuotas posteriores se cancelan.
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
| Pagar premios | **Premios a pagar** → tildar cuotas → *Marcar seleccionadas como pagadas*. El monto se puede corregir antes. |
| Revisar facturas | **Facturas** → *Ver* → *Marcar pagada* (subiendo el comprobante) o *Rechazar* con el motivo. |
| Nuevo partner / código | **Partners** → *+ Nuevo partner* o *Editar*. |
| Dar de baja un partner | **Partners** → *Editar* → destildar *Activo* (deja de poder entrar). |
| Ver si el sync anda | **Sync** (o GitHub → Actions). |
| Reenviar invitación / resetear acceso | El partner usa *¿Olvidaste tu contraseña?* en el login. |

## Supuestos para validar

- **Cuota 1 = mes en que la cuenta pasa a cliente** (`closedate`), y siguen 4 meses más.
- **Monto de cada cuota = `Abono mensual ($)` del deal**. Si viene vacío, queda en “—” y lo cargás a mano en *Premios a pagar*.
- **Estado de la cuenta** según la etapa del deal: “Cliente/Cierre ganado” → Cliente, “Baja” → Baja, “Perdido” → Perdida, el resto → En proceso.
- Una cuenta que vuelve a “en proceso” o “perdida” pierde sus cuotas no pagadas; las pagadas no se tocan nunca.

Si algo de esto no es como lo liquidan hoy, se ajusta en `sync/sync_hubspot.py` (funciones `estado_por_etapa` y `cuotas_de_premio`).

## Estructura

```
web/                    portal (HTML + JS + CSS, sin build)
  config.js             URL y anon key de Supabase  ← completar
supabase/schema.sql     tablas, seguridad y storage  ← correr una vez
sync/sync_hubspot.py    sync HubSpot → Supabase + invitaciones
.github/workflows/      sync cada 2 h + publicación del portal
```
