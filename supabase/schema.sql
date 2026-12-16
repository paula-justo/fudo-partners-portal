-- =====================================================================
-- Fudo Partners Portal — esquema de base de datos (Supabase / Postgres)
-- Correr UNA vez en Supabase → SQL Editor → New query → pegar todo → Run.
-- Se puede volver a correr sin romper nada (es idempotente).
-- =====================================================================

-- ---------- Tablas ----------------------------------------------------

-- Administradores del portal (gente de Fudo).
create table if not exists public.admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  creado_en  timestamptz not null default now()
);

-- Partners. Los carga un admin desde el portal; el sync les manda la invitación.
create table if not exists public.partners (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid unique references auth.users(id) on delete set null,
  nombre        text not null,
  email         text not null unique,
  pais          text,
  -- Claves de código promo (ver normalización en sync/sync_hubspot.py):
  -- "PARTNER.GIUPPONE", "partner-giuppone" y "FUDO.PARTNER-GIUPPONE" → "giuppone"
  codigos       text[] not null default '{}',
  activo        boolean not null default true,
  invitado_en   timestamptz,
  creado_en     timestamptz not null default now()
);

-- Datos de contacto y facturación (los carga el admin).
alter table public.partners add column if not exists ciudad             text;
alter table public.partners add column if not exists fact_razon_social  text;
alter table public.partners add column if not exists fact_cuit          text;
alter table public.partners add column if not exists fact_condicion_iva text;   -- Monotributo | Responsable Inscripto | Exento
alter table public.partners add column if not exists fact_domicilio     text;
-- Datos para transferirle el premio.
alter table public.partners add column if not exists pago_titular text;
alter table public.partners add column if not exists pago_banco   text;
alter table public.partners add column if not exists pago_cbu     text;   -- CBU o CVU (22 dígitos)
alter table public.partners add column if not exists pago_alias   text;
alter table public.partners add column if not exists pago_nota    text;

-- Tipo de partner: define cuántas cuotas de premio genera cada cliente.
--   partner = 5 meses · afiliado = 3 meses · seguimiento = 0 (solo se siguen sus cuentas, ej. alianzas)
alter table public.partners add column if not exists tipo text not null default 'partner';
alter table public.partners drop constraint if exists partners_tipo_check;
alter table public.partners add constraint partners_tipo_check check (tipo in ('partner','afiliado','seguimiento'));
alter table public.partners drop column if exists genera_premios;
alter table public.partners add column genera_premios boolean generated always as (tipo <> 'seguimiento') stored;

-- Cuentas (deals de HubSpot) vinculadas a un partner por su código promo.
create table if not exists public.cuentas (
  hubspot_deal_id  text primary key,
  partner_id       uuid not null references public.partners(id) on delete cascade,
  nombre           text not null,
  pais             text,
  codigo           text,
  pipeline         text,
  etapa            text,
  estado           text not null check (estado in ('en_proceso','cliente','baja','perdida')),
  fecha_creacion   date,
  fecha_alta       date,          -- cuando pasó a cliente (closedate)
  fecha_baja       date,
  plan             text,
  fudo_account_id  text,
  abono_mensual    numeric,
  actualizado_en   timestamptz not null default now()
);
-- Premio ya pagado en su totalidad (ej. cliente viejo, pagado antes del portal):
-- el sync no le genera más cuotas.
alter table public.cuentas add column if not exists premio_saldado boolean not null default false;
alter table public.cuentas add column if not exists premio_saldado_en date;
alter table public.cuentas add column if not exists premio_saldado_nota text;
create index if not exists cuentas_partner_idx on public.cuentas(partner_id);

-- Premios: 5 cuotas por cuenta que pasa a cliente. El sync las crea;
-- un admin las marca como pagadas (y puede corregir el monto).
create table if not exists public.premios (
  id          bigint generated always as identity primary key,
  cuenta_id   text not null references public.cuentas(hubspot_deal_id) on delete cascade,
  partner_id  uuid not null references public.partners(id) on delete cascade,
  cuota       smallint not null check (cuota between 1 and 5),
  periodo     date not null,      -- primer día del mes de la cuota
  monto       numeric,
  estado      text not null default 'pendiente' check (estado in ('pendiente','pagado','cancelado')),
  fecha_pago  date,
  comentario  text,
  unique (cuenta_id, cuota)
);
create index if not exists premios_partner_idx on public.premios(partner_id);

-- Facturas que sube cada partner (PDF en Storage, bucket "facturas").
create table if not exists public.facturas (
  id                bigint generated always as identity primary key,
  partner_id        uuid not null references public.partners(id) on delete cascade,
  archivo_path      text not null,
  numero            text,
  fecha_emision     date,
  importe           numeric,
  estado            text not null default 'presentada' check (estado in ('presentada','pagada','rechazada')),
  comprobante_path  text,          -- comprobante de transferencia que sube el admin
  nota_admin        text,
  creado_en         timestamptz not null default now()
);
alter table public.facturas add column if not exists origen text not null default 'portal';  -- portal | mail

-- Pedidos de factura por mail: los crea el admin con "Pedir factura" y el
-- script de Gmail (apps-script/revisar_mails.gs) completa envío, respuesta y factura.
create table if not exists public.pedidos_factura (
  id              bigint generated always as identity primary key,
  partner_id      uuid not null references public.partners(id) on delete cascade,
  creado_en       timestamptz not null default now(),
  asunto          text not null,
  monto           numeric,
  premio_ids      bigint[] not null default '{}',
  estado          text not null default 'abierto'
                  check (estado in ('abierto','enviado','respondido','factura','pagado','descartado')),
  enviado_en      timestamptz,
  respondido_en   timestamptz,
  gmail_thread_id text unique,
  factura_id      bigint references public.facturas(id) on delete set null,
  revisado_en     timestamptz
);
create index if not exists pedidos_partner_idx on public.pedidos_factura(partner_id, creado_en desc);
create index if not exists facturas_partner_idx on public.facturas(partner_id);

-- Códigos "partner" encontrados en HubSpot que no están asignados a nadie.
create table if not exists public.codigos_sin_partner (
  codigo_key      text primary key,
  ejemplo         text,
  cantidad        int not null default 0,
  actualizado_en  timestamptz not null default now()
);

-- Pagos de los clientes (sale de Metabase; lo carga un admin con un CSV desde el portal).
-- Un registro por cuenta Fudo y mes pagado. Con esto el sync arma las cuotas de premio.
create table if not exists public.pagos_clientes (
  account_id  bigint not null,
  mes         date not null,
  dia_inicio  smallint not null,
  monto       numeric not null,
  cargado_en  timestamptz not null default now(),
  primary key (account_id, mes)
);

-- Avisos automáticos de premios pendientes (uno por partner y mes).
create table if not exists public.avisos_enviados (
  partner_id  uuid not null references public.partners(id) on delete cascade,
  mes         date not null,
  monto       numeric,
  enviado_en  timestamptz not null default now(),
  primary key (partner_id, mes)
);

-- Registro de cada corrida del sync.
create table if not exists public.sync_log (
  id            bigint generated always as identity primary key,
  ejecutado_en  timestamptz not null default now(),
  ok            boolean not null,
  cuentas       int,
  invitaciones  int,
  detalle       text
);

-- ---------- Helpers ---------------------------------------------------

create or replace function public.es_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

create or replace function public.mi_partner_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.partners where user_id = auth.uid() and activo;
$$;

-- El partner no puede tocar estado/comprobante/nota de su factura.
create or replace function public.facturas_defaults() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- auth.uid() nulo = proceso del servidor (sync / revisión de mails): se respeta lo que manda.
  if auth.uid() is not null and not public.es_admin() then
    new.partner_id := public.mi_partner_id();
    new.estado := 'presentada';
    new.comprobante_path := null;
    new.nota_admin := null;
    new.origen := 'portal';
  end if;
  return new;
end $$;
drop trigger if exists facturas_defaults_trg on public.facturas;
create trigger facturas_defaults_trg before insert on public.facturas
  for each row execute function public.facturas_defaults();

-- Si una cuenta cambia de partner, sus premios no pagados la siguen.
create or replace function public.cuentas_cambio_partner() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.premios set partner_id = new.partner_id
   where cuenta_id = new.hubspot_deal_id and estado <> 'pagado';
  return new;
end $$;
drop trigger if exists cuentas_cambio_partner_trg on public.cuentas;
create trigger cuentas_cambio_partner_trg after update of partner_id on public.cuentas
  for each row when (old.partner_id is distinct from new.partner_id)
  execute function public.cuentas_cambio_partner();

-- Guarda las cuotas que calculó el sync con los pagos reales (Metabase).
-- Nunca toca una cuota ya pagada al partner: solo crea, actualiza o borra pendientes.
create or replace function public.sync_premios(p_cuentas text[], p_cuotas jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.premios (cuenta_id, partner_id, cuota, periodo, monto, estado, comentario)
  select x.cuenta_id, c.partner_id, x.cuota, x.periodo, x.monto, 'pendiente', x.comentario
    from jsonb_to_recordset(p_cuotas) as x(cuenta_id text, cuota smallint, periodo date, monto numeric, comentario text)
    join public.cuentas c on c.hubspot_deal_id = x.cuenta_id
   where not c.premio_saldado
  on conflict (cuenta_id, cuota) do update
    set periodo = excluded.periodo, monto = excluded.monto, comentario = excluded.comentario, estado = 'pendiente'
    where public.premios.estado <> 'pagado';
  -- Cuotas no pagadas de estas cuentas que ya no corresponden (ej. pago reembolsado).
  delete from public.premios pr
   where pr.cuenta_id = any(p_cuentas) and pr.estado <> 'pagado'
     and not exists (select 1 from jsonb_to_recordset(p_cuotas) as x(cuenta_id text, cuota smallint)
                      where x.cuenta_id = pr.cuenta_id and x.cuota = pr.cuota);
end $$;
revoke all on function public.sync_premios(text[], jsonb) from public, anon, authenticated;

-- Carga del CSV de pagos (solo admins). Reemplaza los meses de las cuentas que vienen en el archivo.
create or replace function public.cargar_pagos(p_filas jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.es_admin() then raise exception 'Solo un admin puede cargar pagos'; end if;
  delete from public.pagos_clientes pc
   where pc.account_id in (select distinct (x->>'account_id')::bigint from jsonb_array_elements(p_filas) x);
  insert into public.pagos_clientes (account_id, mes, dia_inicio, monto)
  select (x->>'account_id')::bigint, (x->>'mes')::date, (x->>'dia_inicio')::smallint, (x->>'monto')::numeric
    from jsonb_array_elements(p_filas) x
  on conflict (account_id, mes) do update set dia_inicio = excluded.dia_inicio, monto = excluded.monto, cargado_en = now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.cargar_pagos(jsonb) from public, anon;
grant execute on function public.cargar_pagos(jsonb) to authenticated;
grant select on public.pagos_clientes to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.pagos_clientes to service_role;
  end if;
end $$;

-- Marcar / desmarcar "premio pagado en su totalidad" (solo admins).
create or replace function public.saldar_cuenta(p_cuenta text, p_saldado boolean, p_nota text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.es_admin() then raise exception 'Solo un admin puede hacer esto'; end if;
  update public.cuentas
     set premio_saldado = p_saldado,
         premio_saldado_en = case when p_saldado then current_date end,
         premio_saldado_nota = case when p_saldado then nullif(trim(p_nota), '') end
   where hubspot_deal_id = p_cuenta;
  if p_saldado then
    delete from public.premios where cuenta_id = p_cuenta and estado <> 'pagado';
  end if;
end $$;
revoke all on function public.saldar_cuenta(text, boolean, text) from public, anon;
grant execute on function public.saldar_cuenta(text, boolean, text) to authenticated;

-- Limpieza que corre el sync después de actualizar cuentas y premios.
create or replace function public.post_sync(p_corrida timestamptz) returns void
language plpgsql security definer set search_path = public as $$
begin
  -- Cuotas pendientes posteriores a la baja → canceladas.
  update public.premios pr set estado = 'cancelado', comentario = 'Cancelada por baja de la cuenta'
    from public.cuentas c
   where c.hubspot_deal_id = pr.cuenta_id and c.estado = 'baja'
     and c.fecha_baja is not null and pr.estado = 'pendiente'
     and pr.periodo > date_trunc('month', c.fecha_baja)::date;
  -- Cuentas que volvieron a "en proceso" o "perdida": se borran sus cuotas no pagadas.
  delete from public.premios pr using public.cuentas c
   where c.hubspot_deal_id = pr.cuenta_id and c.estado in ('en_proceso','perdida')
     and pr.estado <> 'pagado';
  -- Cuentas con el premio ya pagado completo: no llevan cuotas pendientes.
  delete from public.premios pr using public.cuentas c
   where c.hubspot_deal_id = pr.cuenta_id and c.premio_saldado and pr.estado <> 'pagado';
  -- Cuentas que ya no vinieron de HubSpot: se borran, salvo que tengan premios pagados.
  delete from public.cuentas c
   where c.actualizado_en < p_corrida and not c.premio_saldado
     and not exists (select 1 from public.premios pr
                      where pr.cuenta_id = c.hubspot_deal_id and pr.estado = 'pagado');
end $$;
revoke all on function public.post_sync(timestamptz) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.post_sync(timestamptz) to service_role;
    grant execute on function public.sync_premios(text[], jsonb) to service_role;
  end if;
end $$;

-- ---------- Permisos para usuarios logueados -------------------------
-- Los proyectos nuevos de Supabase no dan acceso automático a las tablas.
-- Lo damos solo a usuarios logueados; qué filas ve cada uno lo decide RLS (abajo).
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function public.es_admin() to authenticated;
grant execute on function public.mi_partner_id() to authenticated;
-- El sync (GitHub Action) entra como service_role: necesita acceso completo.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant usage on schema public to service_role;
    grant all on all tables in schema public to service_role;
    grant all on all sequences in schema public to service_role;
    grant execute on all functions in schema public to service_role;
  end if;
end $$;

-- ---------- Seguridad (Row Level Security) ----------------------------
-- Cada partner ve SOLO lo suyo. Los admins ven y editan todo.
-- El sync usa la service key y saltea RLS.

alter table public.admins              enable row level security;
alter table public.partners            enable row level security;
alter table public.cuentas             enable row level security;
alter table public.premios             enable row level security;
alter table public.facturas            enable row level security;
alter table public.codigos_sin_partner enable row level security;
alter table public.sync_log            enable row level security;
alter table public.pedidos_factura     enable row level security;
drop policy if exists pedidos_admin on public.pedidos_factura;
create policy pedidos_admin on public.pedidos_factura for all to authenticated
  using (public.es_admin()) with check (public.es_admin());

drop policy if exists admins_select on public.admins;
create policy admins_select on public.admins for select to authenticated
  using (user_id = auth.uid() or public.es_admin());

drop policy if exists partners_select on public.partners;
create policy partners_select on public.partners for select to authenticated
  using (id = public.mi_partner_id() or public.es_admin());
drop policy if exists partners_admin on public.partners;
create policy partners_admin on public.partners for all to authenticated
  using (public.es_admin()) with check (public.es_admin());

drop policy if exists cuentas_select on public.cuentas;
create policy cuentas_select on public.cuentas for select to authenticated
  using (partner_id = public.mi_partner_id() or public.es_admin());

drop policy if exists premios_select on public.premios;
create policy premios_select on public.premios for select to authenticated
  using (partner_id = public.mi_partner_id() or public.es_admin());
drop policy if exists premios_admin on public.premios;
create policy premios_admin on public.premios for update to authenticated
  using (public.es_admin()) with check (public.es_admin());

drop policy if exists facturas_select on public.facturas;
create policy facturas_select on public.facturas for select to authenticated
  using (partner_id = public.mi_partner_id() or public.es_admin());
drop policy if exists facturas_insert on public.facturas;
create policy facturas_insert on public.facturas for insert to authenticated
  with check (public.es_admin() or public.mi_partner_id() is not null);
drop policy if exists facturas_admin_upd on public.facturas;
create policy facturas_admin_upd on public.facturas for update to authenticated
  using (public.es_admin()) with check (public.es_admin());
drop policy if exists facturas_admin_del on public.facturas;
create policy facturas_admin_del on public.facturas for delete to authenticated
  using (public.es_admin());

drop policy if exists codigos_admin on public.codigos_sin_partner;
create policy codigos_admin on public.codigos_sin_partner for select to authenticated
  using (public.es_admin());

alter table public.pagos_clientes enable row level security;
drop policy if exists pagos_admin on public.pagos_clientes;
create policy pagos_admin on public.pagos_clientes for select to authenticated
  using (public.es_admin());

alter table public.avisos_enviados enable row level security;
drop policy if exists avisos_admin on public.avisos_enviados;
create policy avisos_admin on public.avisos_enviados for select to authenticated
  using (public.es_admin());

drop policy if exists sync_log_admin on public.sync_log;
create policy sync_log_admin on public.sync_log for select to authenticated
  using (public.es_admin());

-- ---------- Storage: bucket privado "facturas" ------------------------
-- Ruta de cada archivo: <partner_id>/<archivo>.pdf
-- Comprobantes del admin:  <partner_id>/comprobantes/<archivo>.pdf

insert into storage.buckets (id, name, public)
values ('facturas', 'facturas', false)
on conflict (id) do nothing;

drop policy if exists facturas_files_select on storage.objects;
create policy facturas_files_select on storage.objects for select to authenticated
  using (bucket_id = 'facturas' and (
    public.es_admin() or (storage.foldername(name))[1] = public.mi_partner_id()::text));

drop policy if exists facturas_files_insert on storage.objects;
create policy facturas_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'facturas' and (
    public.es_admin() or (
      (storage.foldername(name))[1] = public.mi_partner_id()::text
      and coalesce((storage.foldername(name))[2], '') <> 'comprobantes')));

drop policy if exists facturas_files_admin on storage.objects;
create policy facturas_files_admin on storage.objects for delete to authenticated
  using (bucket_id = 'facturas' and public.es_admin());

-- ===================== Equipo de Administración (solo lectura) =====================
create table if not exists public.equipo (
  email        text primary key,
  nombre       text not null,
  rol          text not null default 'finanzas' check (rol in ('finanzas')),
  activo       boolean not null default false,          -- al activarlo, el sync le manda la invitación
  user_id      uuid unique references auth.users(id) on delete set null,
  invitado_en  timestamptz,
  creado_en    timestamptz not null default now()
);
alter table public.equipo enable row level security;
grant select, insert, update, delete on public.equipo to authenticated;
grant all on public.equipo to service_role;

create or replace function public.es_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select public.es_admin() or exists (select 1 from public.equipo where user_id = auth.uid() and activo);
$$;
grant execute on function public.es_staff() to authenticated;

drop policy if exists equipo_admin on public.equipo;
create policy equipo_admin on public.equipo for all to authenticated
  using (public.es_admin()) with check (public.es_admin());
drop policy if exists equipo_staff_select on public.equipo;
create policy equipo_staff_select on public.equipo for select to authenticated using (public.es_staff());

drop policy if exists partners_staff_select on public.partners;
create policy partners_staff_select on public.partners for select to authenticated using (public.es_staff());
drop policy if exists facturas_staff_select on public.facturas;
create policy facturas_staff_select on public.facturas for select to authenticated using (public.es_staff());
drop policy if exists pedidos_staff_select on public.pedidos_factura;
create policy pedidos_staff_select on public.pedidos_factura for select to authenticated using (public.es_staff());
drop policy if exists facturas_files_staff on storage.objects;
create policy facturas_files_staff on storage.objects for select to authenticated
  using (bucket_id = 'facturas' and public.es_staff());

-- ===================== Pagos a partners (avisos de pago de Comandarina) =====================
-- El script de Gmail (apps-script/revisar_mails.gs) lee cada "Aviso de pago N° XXXX" de
-- notifications@fu.do, guarda la orden de pago acá y, si encuentra la factura, la marca pagada.

-- Datos leídos del PDF de la factura y del pago que la canceló.
alter table public.facturas add column if not exists cuit            text;     -- CUIT del emisor (leído del PDF)
alter table public.facturas add column if not exists pago_numero     text;     -- N° de orden de pago (minuta)
alter table public.facturas add column if not exists pago_fecha      date;
alter table public.facturas add column if not exists pago_importe    numeric;  -- "Total Pagado" de la orden
alter table public.facturas add column if not exists pago_esperado   numeric;  -- premio que cubría (cuotas del pedido)
alter table public.facturas add column if not exists pago_diferencia numeric;  -- pagado − esperado (null si coincide)
alter table public.facturas add column if not exists pago_retenciones numeric; -- retenciones aplicadas (incluidas en lo pagado)

create table if not exists public.pagos_partner (
  id               bigint generated always as identity primary key,
  gmail_message_id text not null unique,
  gmail_thread_id  text,
  minuta           text not null unique,          -- N° de la orden de pago
  fecha            date,
  proveedor        text,
  cuit             text,
  total_pagado     numeric,                       -- "Total Pagado": bruto, incluye las retenciones
  comprobante      text,                          -- comprobante imputado, ej. "FA-C 00003-00000071"
  archivo_path     text,                          -- PDF de la orden en el bucket "facturas"
  partner_id       uuid references public.partners(id) on delete set null,
  factura_id       bigint references public.facturas(id) on delete set null,
  pedido_id        bigint references public.pedidos_factura(id) on delete set null,
  esperado         numeric,
  diferencia       numeric,
  estado           text not null default 'sin_asociar' check (estado in ('asociado','sin_asociar')),
  motivo           text,                          -- por qué quedó sin asociar
  creado_en        timestamptz not null default now()
);
-- 'no_partner': aviso de pago a un proveedor que no es partner (se guarda para no reprocesarlo).
alter table public.pagos_partner drop constraint if exists pagos_partner_estado_check;
alter table public.pagos_partner add constraint pagos_partner_estado_check
  check (estado in ('asociado','sin_asociar','no_partner'));

-- Retenciones: el "Total Pagado" de la orden es bruto; las líneas "Retención ..." se descuentan
-- de lo transferido. Se guardan aparte y NO cuentan como diferencia.
alter table public.pagos_partner add column if not exists total_imputado numeric;
alter table public.pagos_partner add column if not exists retenciones    numeric;
-- Fuente: 'comandarina' (Aviso de pago, con factura imputada y retenciones) o 'bbva' (PDF del banco,
-- solo trae lo transferido neto; se usa si el aviso de Comandarina no llega).
alter table public.pagos_partner add column if not exists fuente text not null default 'comandarina';
create index if not exists pagos_partner_factura_idx on public.pagos_partner(factura_id);
alter table public.pagos_partner enable row level security;
grant select, insert, update, delete on public.pagos_partner to authenticated;
grant usage, select on all sequences in schema public to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.pagos_partner to service_role;
    grant all on all sequences in schema public to service_role;
  end if;
end $$;
drop policy if exists pagos_partner_admin on public.pagos_partner;
create policy pagos_partner_admin on public.pagos_partner for all to authenticated
  using (public.es_admin()) with check (public.es_admin());
drop policy if exists pagos_partner_staff on public.pagos_partner;
create policy pagos_partner_staff on public.pagos_partner for select to authenticated using (public.es_staff());

-- El partner tampoco puede cargar datos de pago en su factura.
create or replace function public.facturas_defaults() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- auth.uid() nulo = proceso del servidor (sync / revisión de mails): se respeta lo que manda.
  if auth.uid() is not null and not public.es_admin() then
    new.partner_id := public.mi_partner_id();
    new.estado := 'presentada';
    new.comprobante_path := null;
    new.nota_admin := null;
    new.origen := 'portal';
    new.pago_numero := null; new.pago_fecha := null; new.pago_importe := null;
    new.pago_esperado := null; new.pago_diferencia := null; new.pago_retenciones := null;
  end if;
  return new;
end $$;

-- Aplica una orden de pago a una factura: factura pagada (con el PDF como comprobante),
-- pedido pagado y sus cuotas pagadas. Compara lo pagado (bruto, con retenciones incluidas) con el
-- premio y guarda la diferencia; las retenciones se guardan aparte.
-- La usan el script de Gmail (service_role) y el admin desde el portal (asociar a mano).
create or replace function public.aplicar_pago_partner(p_pago bigint, p_factura bigint, p_archivo_path text default null)
returns public.pagos_partner
language plpgsql security definer set search_path = public as $$
declare
  v_pago     public.pagos_partner;
  v_fact     public.facturas;
  v_pedido   public.pedidos_factura;
  v_esperado numeric;
  v_dif      numeric;
  v_bruto    numeric;
  v_ret      numeric;
begin
  if not (public.es_admin()
          or coalesce(auth.role(), '') = 'service_role'
          or coalesce(current_setting('role', true), '') = 'service_role'
          or session_user = 'postgres') then
    raise exception 'Solo un admin puede asociar pagos';
  end if;

  select * into v_pago from public.pagos_partner where id = p_pago for update;
  if v_pago.id is null then raise exception 'No existe el pago %', p_pago; end if;
  select * into v_fact from public.facturas where id = p_factura for update;
  if v_fact.id is null then raise exception 'No existe la factura %', p_factura; end if;
  if v_fact.estado = 'pagada' and v_fact.pago_numero is not null and v_fact.pago_numero <> v_pago.minuta then
    raise exception 'La factura ya figura pagada con la orden %', v_fact.pago_numero;
  end if;

  select * into v_pedido from public.pedidos_factura
   where factura_id = v_fact.id and estado <> 'descartado' order by creado_en desc limit 1;

  -- Premio esperado: las cuotas del pedido; si no hay pedido, el importe de la factura.
  if v_pedido.id is not null then
    select sum(monto) into v_esperado from public.premios where id = any(v_pedido.premio_ids);
    v_esperado := coalesce(v_esperado, v_pedido.monto);
  end if;
  v_esperado := coalesce(v_esperado, v_fact.importe);
  v_bruto := v_pago.total_pagado;
  v_ret := nullif(round(coalesce(v_pago.retenciones, 0), 2), 0);
  -- BBVA informa lo transferido NETO de retenciones, sin detallarlas: si falta hasta un 10% del premio,
  -- se toma como retenciones (no como diferencia) y el pagado bruto es el premio.
  if v_pago.fuente = 'bbva' and v_ret is null and v_esperado is not null and v_bruto is not null
     and v_esperado - v_bruto >= 1 and v_esperado - v_bruto <= v_esperado * 0.10 then
    v_ret := round(v_esperado - v_bruto, 2);
    v_bruto := v_bruto + v_ret;
  end if;
  v_dif := case when v_esperado is null or v_bruto is null then null
                else round(v_bruto - v_esperado, 2) end;
  if v_dif is not null and abs(v_dif) < 1 then v_dif := 0; end if;

  update public.facturas set
    estado           = 'pagada',
    comprobante_path = coalesce(p_archivo_path, v_pago.archivo_path, comprobante_path),
    pago_numero      = v_pago.minuta,
    pago_fecha       = v_pago.fecha,
    pago_importe     = v_bruto,
    pago_esperado    = v_esperado,
    pago_diferencia  = nullif(v_dif, 0),
    pago_retenciones = v_ret,
    nota_admin       = null
  where id = v_fact.id;

  if v_pedido.id is not null then
    update public.pedidos_factura set estado = 'pagado' where id = v_pedido.id;
    update public.premios set estado = 'pagado', fecha_pago = coalesce(v_pago.fecha, current_date)
     where id = any(v_pedido.premio_ids) and estado = 'pendiente';
  end if;

  update public.pagos_partner set
    factura_id   = v_fact.id,
    partner_id   = v_fact.partner_id,
    pedido_id    = v_pedido.id,
    archivo_path = coalesce(p_archivo_path, archivo_path),
    esperado     = v_esperado,
    diferencia   = v_dif,
    total_pagado = v_bruto,
    retenciones  = v_ret,
    estado       = 'asociado',
    motivo       = case when v_pedido.id is null then 'Factura sin pedido: las cuotas se marcan a mano' end
  where id = v_pago.id
  returning * into v_pago;
  return v_pago;
end $$;
revoke all on function public.aplicar_pago_partner(bigint, bigint, text) from public, anon;
grant execute on function public.aplicar_pago_partner(bigint, bigint, text) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.aplicar_pago_partner(bigint, bigint, text) to service_role;
  end if;
end $$;
