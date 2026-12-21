-- Prueba de carga sobre el esquema real. Correr en una base recién sembrada (NUNCA en producción):
--   psql -d <base> -f db/pruebas/carga/preparar.sql
--   pgbench -n -c 200 -j 2 -T 20 -f db/pruebas/carga/intento.pgbench <base>
--   psql -d <base> -f db/pruebas/carga/invariantes.sql
\set ON_ERROR_STOP on
\set QUIET on
create schema pruebas;

-- 20.000 compradores de prueba
insert into usuarios (id, usuario, email, nombre, password_hash)
select ('00000000-0000-4000-8000-' || lpad(to_hex(u), 12, '0'))::uuid,
       'carga' || u, 'carga' || u || '@prueba.test', 'Comprador ' || u, '!'
  from generate_series(1, 20000) u;

create table pruebas.resultados (resultado text not null);

-- Un intento completo: elegir 1 a 3 asientos seguidos de "Gradería 4" (2.403 asientos),
-- apartarlos, y luego pagar (65 %), cancelar (15 %) o dejarlo sin pagar (20 %).
create function pruebas.intento(p_u int, p_fila int, p_col int, p_cant int) returns text
language plpgsql as $$
declare
  v_nums text[];
  v_orden uuid;
  v_res text;
  v_r float := random();
begin
  perform set_config('app.user_id', '00000000-0000-4000-8000-' || lpad(to_hex(p_u), 12, '0'), true);
  select array_agg(chr(64 + p_fila) || '-' || case when c < 10 then '0' || c else c::text end)
    into v_nums from generate_series(p_col, least(p_col + p_cant - 1, 267)) c;
  begin
    v_orden := reservar_asientos('predio-4', 'carnaval', v_nums, gen_random_uuid()::text);
    if v_r < 0.65 then
      v_res := confirmar_pago(v_orden, 'banco-' || v_orden);
    elsif v_r < 0.80 then
      perform cancelar_orden(v_orden);
      v_res := 'CANCELADA';
    else
      v_res := 'APARTADO_SIN_PAGAR';
    end if;
  exception when others then
    v_res := sqlerrm;
  end;
  insert into pruebas.resultados values (v_res);
  return v_res;
end $$;
