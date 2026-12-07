-- ============================================================================
-- FACTURACIÓN PARCIAL POR RUTAS (VENDEDORES) Y BLOQUEO SELECTIVO
-- Archivo: 20261207000001_billing_partial_routes_payment.sql
-- ============================================================================

-- 1. Permitir múltiples registros de pago/factura por periodo (pagos parciales por rutas)
ALTER TABLE public.billing_invoices
  DROP CONSTRAINT IF EXISTS uq_billing_invoice_periodo;

ALTER TABLE public.billing_invoices
  ADD COLUMN IF NOT EXISTS es_pago_parcial boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS parent_invoice_id uuid REFERENCES public.billing_invoices(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_billing_invoices_org_periodo
  ON public.billing_invoices (organizacion_id, periodo_anio, periodo_mes);

-- Garantizar a lo sumo una factura en estado 'pendiente' por organización y periodo
CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_invoice_pending_periodo
  ON public.billing_invoices (organizacion_id, periodo_anio, periodo_mes)
  WHERE estado = 'pendiente';

-- Registrar cuándo se inactiva un usuario para evitar evasión de facturación antes del corte
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS inactivado_en timestamptz;

-- Regularizar facturas existentes en $0 que hayan quedado pendientes por no tener usuarios
UPDATE public.billing_invoices
SET
  estado = 'pagado',
  fecha_validacion = COALESCE(fecha_validacion, now()),
  validado_por = COALESCE(validado_por, 'Sistema (0 rutas)'),
  updated_at = now()
WHERE estado = 'pendiente'
  AND (COALESCE(total, 0) <= 0 OR COALESCE(num_vendedores, 0) <= 0);


-- 1b. Actualizar billing_generar_factura_mensual para no dejar en mora cuentas sin rutas (0 usuarios)
CREATE OR REPLACE FUNCTION public.billing_generar_factura_mensual(
  p_org_id uuid,
  p_fecha_corte date DEFAULT CURRENT_DATE
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $func$
DECLARE
  v_fecha_corte      date := COALESCE(p_fecha_corte, CURRENT_DATE);
  v_mes              integer := EXTRACT(MONTH FROM v_fecha_corte)::integer;
  v_anio             integer := EXTRACT(YEAR FROM v_fecha_corte)::integer;
  v_dia_fact         integer := 28;
  v_fecha_venc       date;
  v_inicio_mes       date;
  v_precio_unitario  numeric := 40000;
  v_num_vendedores   integer := 0;
  v_vendedores_json  jsonb := '[]'::jsonb;
  v_total            numeric := 0;
  v_estado_inicial   text := 'pendiente';
  v_invoice_rec      RECORD;
  v_cfg_global       RECORD;
  v_cfg_org          RECORD;
BEGIN
  INSERT INTO public.billing_config_global (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
  SELECT * INTO v_cfg_global FROM public.billing_config_global WHERE id = 1;

  INSERT INTO public.billing_config (organizacion_id)
  VALUES (p_org_id)
  ON CONFLICT (organizacion_id) DO NOTHING;

  SELECT * INTO v_cfg_org
  FROM public.billing_config
  WHERE organizacion_id = p_org_id;

  IF v_cfg_org.tiene_precio_especial = true AND v_cfg_org.precio_por_ruta IS NOT NULL AND v_cfg_org.precio_por_ruta > 0 THEN
    v_precio_unitario := v_cfg_org.precio_por_ruta;
  ELSE
    v_precio_unitario := COALESCE(v_cfg_global.precio_por_ruta_defecto, 40000);
  END IF;

  v_dia_fact := COALESCE(v_cfg_org.dia_facturacion, v_cfg_global.dia_facturacion, 28);
  v_fecha_venc := make_date(v_anio, v_mes, LEAST(v_dia_fact, 28));
  v_inicio_mes := date_trunc('month', v_fecha_corte)::date;

  SELECT
    COUNT(*)::integer,
    COALESCE(jsonb_agg(p.id), '[]'::jsonb)
  INTO v_num_vendedores, v_vendedores_json
  FROM public.profiles p
  WHERE p.organizacion_id = p_org_id
    AND p.rol = 'vendedor'
    AND (COALESCE(p.activo, true) = true OR p.inactivado_en >= v_inicio_mes)
    AND p.created_at < v_inicio_mes;

  v_total := v_num_vendedores * v_precio_unitario;

  -- Si no tiene usuarios/rutas creadas (total = 0), no debe quedar pendiente ni bloquear al admin
  IF v_num_vendedores <= 0 OR v_total <= 0 THEN
    v_estado_inicial := 'pagado';

    SELECT * INTO v_invoice_rec
    FROM public.billing_invoices
    WHERE organizacion_id = p_org_id
      AND periodo_mes = v_mes
      AND periodo_anio = v_anio
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_invoice_rec.id IS NULL THEN
      INSERT INTO public.billing_invoices (
        organizacion_id, periodo_mes, periodo_anio, fecha_emision, fecha_vencimiento,
        num_vendedores, vendedores_ids, precio_unitario, total, estado, validado_por, fecha_validacion
      ) VALUES (
        p_org_id, v_mes, v_anio, v_fecha_corte, v_fecha_venc,
        0, '[]'::jsonb, v_precio_unitario, 0, 'pagado', 'Sistema (0 rutas)', now()
      )
      RETURNING * INTO v_invoice_rec;
    END IF;

    RETURN row_to_json(v_invoice_rec);
  END IF;

  INSERT INTO public.billing_invoices (
    organizacion_id, periodo_mes, periodo_anio, fecha_emision, fecha_vencimiento,
    num_vendedores, vendedores_ids, precio_unitario, total, estado
  ) VALUES (
    p_org_id, v_mes, v_anio, v_fecha_corte, v_fecha_venc,
    v_num_vendedores, v_vendedores_json, v_precio_unitario, v_total, v_estado_inicial
  )
  ON CONFLICT (organizacion_id, periodo_anio, periodo_mes) WHERE estado = 'pendiente' DO UPDATE
  SET
    num_vendedores = EXCLUDED.num_vendedores,
    vendedores_ids = EXCLUDED.vendedores_ids,
    precio_unitario = EXCLUDED.precio_unitario,
    total = EXCLUDED.total,
    updated_at = now()
  RETURNING * INTO v_invoice_rec;

  RETURN row_to_json(v_invoice_rec);
END;
$func$;

GRANT EXECUTE ON FUNCTION public.billing_generar_factura_mensual(uuid, date) TO authenticated, service_role;


-- 2. Actualizar billing_confirmar_pago para soportar selección de rutas (p_vendedores_ids)
DROP FUNCTION IF EXISTS public.billing_confirmar_pago(uuid, text, text);
DROP FUNCTION IF EXISTS public.billing_confirmar_pago(uuid, text, text, uuid);
DROP FUNCTION IF EXISTS public.billing_confirmar_pago(uuid, text, text, uuid, uuid[]);

CREATE OR REPLACE FUNCTION public.billing_confirmar_pago(
  p_invoice_id         uuid,
  p_referencia         text DEFAULT NULL,
  p_comprobante_url    text DEFAULT NULL,
  p_cuenta_bancaria_id uuid DEFAULT NULL,
  p_vendedores_ids     uuid[] DEFAULT NULL
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $func$
DECLARE
  v_user_id          uuid := auth.uid();
  v_org_id           uuid;
  v_org_admin_id     uuid;
  v_rol              text;
  v_invoice          RECORD;
  v_cuenta_resumen   text := NULL;
  v_all_pending_ids  uuid[];
  v_selected_ids     uuid[];
  v_remaining_ids    uuid[];
  v_selected_count   integer := 0;
  v_remaining_count  integer := 0;
  v_precio_unitario  numeric := 40000;
  v_result_inv_id    uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'No autenticado');
  END IF;

  SELECT rol, organizacion_id INTO v_rol, v_org_id
  FROM public.profiles WHERE id = v_user_id;

  IF v_rol NOT IN ('admin', 'superadmin') THEN
    RETURN json_build_object('success', false, 'error', 'Solo los administradores pueden confirmar pagos');
  END IF;

  SELECT * INTO v_invoice
  FROM public.billing_invoices
  WHERE id = p_invoice_id;

  IF v_invoice.id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Factura no encontrada');
  END IF;

  IF v_invoice.organizacion_id != v_org_id AND v_rol != 'superadmin' THEN
    RETURN json_build_object('success', false, 'error', 'Acceso no autorizado a esta factura');
  END IF;

  IF v_invoice.estado != 'pendiente' THEN
    RETURN json_build_object('success', false, 'error', 'Esta factura ya fue reportada o pagada');
  END IF;

  IF p_cuenta_bancaria_id IS NOT NULL THEN
    SELECT concat_ws(' · ', banco, tipo_cuenta, numero_cuenta) INTO v_cuenta_resumen
    FROM public.billing_bank_accounts
    WHERE id = p_cuenta_bancaria_id;
  END IF;

  v_precio_unitario := COALESCE(v_invoice.precio_unitario, 40000);

  SELECT admin_id INTO v_org_admin_id
  FROM public.organizaciones
  WHERE id = v_invoice.organizacion_id;

  -- Obtener todas las rutas pendientes actuales (excluyendo las ya pagadas o en revisión en este periodo)
  SELECT COALESCE(array_agg(DISTINCT p.id), ARRAY[]::uuid[])
  INTO v_all_pending_ids
  FROM public.profiles p
  WHERE (p.organizacion_id = v_invoice.organizacion_id OR p.superior_id = v_org_admin_id)
    AND p.rol = 'vendedor'
    AND COALESCE(p.activo, true) = true
    AND NOT EXISTS (
      SELECT 1
      FROM public.billing_invoices bi,
           jsonb_array_elements(COALESCE(bi.vendedores_ids, '[]'::jsonb)) AS elem
      WHERE bi.organizacion_id = v_invoice.organizacion_id
        AND bi.periodo_mes = v_invoice.periodo_mes
        AND bi.periodo_anio = v_invoice.periodo_anio
        AND bi.estado IN ('pagado', 'confirmado_cliente')
        AND (CASE WHEN jsonb_typeof(elem) = 'object' THEN elem->>'id' ELSE trim(both '"' from elem::text) END) = p.id::text
    );

  -- Si la factura tenía IDs explícitos y no se encontraron activos por alguna razón, usar los de la factura
  IF array_length(v_all_pending_ids, 1) IS NULL AND jsonb_array_length(COALESCE(v_invoice.vendedores_ids, '[]'::jsonb)) > 0 THEN
    SELECT COALESCE(array_agg((CASE WHEN jsonb_typeof(elem) = 'object' THEN elem->>'id' ELSE trim(both '"' from elem::text) END)::uuid), ARRAY[]::uuid[])
    INTO v_all_pending_ids
    FROM jsonb_array_elements(v_invoice.vendedores_ids) AS elem;
  END IF;

  -- Si no se enviaron rutas específicas, se pagan todas las pendientes
  IF p_vendedores_ids IS NULL OR array_length(p_vendedores_ids, 1) IS NULL THEN
    UPDATE public.billing_invoices
    SET
      estado = 'confirmado_cliente',
      referencia_pago = COALESCE(p_referencia, referencia_pago),
      comprobante_url = COALESCE(p_comprobante_url, comprobante_url),
      cuenta_bancaria_id = COALESCE(p_cuenta_bancaria_id, cuenta_bancaria_id),
      cuenta_bancaria_resumen = COALESCE(v_cuenta_resumen, cuenta_bancaria_resumen),
      fecha_confirmacion_cliente = now(),
      updated_at = now()
    WHERE id = p_invoice_id;

    RETURN json_build_object(
      'success', true,
      'invoice_id', p_invoice_id,
      'estado', 'confirmado_cliente',
      'es_pago_parcial', false,
      'cuenta_bancaria_resumen', v_cuenta_resumen,
      'message', 'Pago confirmado exitosamente. En proceso de validación por Zenda Manager.'
    );
  END IF;

  -- Filtrar los IDs seleccionados contra las rutas pendientes válidas
  SELECT COALESCE(array_agg(DISTINCT x), ARRAY[]::uuid[])
  INTO v_selected_ids
  FROM unnest(p_vendedores_ids) AS x
  WHERE x = ANY(v_all_pending_ids);

  v_selected_count := COALESCE(array_length(v_selected_ids, 1), 0);

  IF v_selected_count = 0 THEN
    RETURN json_build_object('success', false, 'error', 'Debes seleccionar al menos una ruta pendiente para pagar');
  END IF;

  SELECT COALESCE(array_agg(x), ARRAY[]::uuid[])
  INTO v_remaining_ids
  FROM unnest(v_all_pending_ids) AS x
  WHERE NOT (x = ANY(v_selected_ids));

  v_remaining_count := COALESCE(array_length(v_remaining_ids, 1), 0);

  IF v_remaining_count = 0 THEN
    -- Se están pagando todas las rutas pendientes restantes
    UPDATE public.billing_invoices
    SET
      num_vendedores = v_selected_count,
      vendedores_ids = to_jsonb(v_selected_ids),
      total = v_selected_count * v_precio_unitario,
      estado = 'confirmado_cliente',
      referencia_pago = COALESCE(p_referencia, referencia_pago),
      comprobante_url = COALESCE(p_comprobante_url, comprobante_url),
      cuenta_bancaria_id = COALESCE(p_cuenta_bancaria_id, cuenta_bancaria_id),
      cuenta_bancaria_resumen = COALESCE(v_cuenta_resumen, cuenta_bancaria_resumen),
      fecha_confirmacion_cliente = now(),
      updated_at = now()
    WHERE id = p_invoice_id;

    v_result_inv_id := p_invoice_id;
  ELSE
    -- Pago parcial: crear registro en revisión para las rutas seleccionadas y dejar el resto pendiente
    INSERT INTO public.billing_invoices (
      organizacion_id,
      periodo_mes,
      periodo_anio,
      fecha_emision,
      fecha_vencimiento,
      num_vendedores,
      vendedores_ids,
      precio_unitario,
      total,
      estado,
      referencia_pago,
      comprobante_url,
      cuenta_bancaria_id,
      cuenta_bancaria_resumen,
      fecha_confirmacion_cliente,
      es_pago_parcial,
      parent_invoice_id
    )
    VALUES (
      v_invoice.organizacion_id,
      v_invoice.periodo_mes,
      v_invoice.periodo_anio,
      v_invoice.fecha_emision,
      v_invoice.fecha_vencimiento,
      v_selected_count,
      to_jsonb(v_selected_ids),
      v_precio_unitario,
      v_selected_count * v_precio_unitario,
      'confirmado_cliente',
      p_referencia,
      p_comprobante_url,
      p_cuenta_bancaria_id,
      v_cuenta_resumen,
      now(),
      true,
      v_invoice.id
    )
    RETURNING id INTO v_result_inv_id;

    UPDATE public.billing_invoices
    SET
      num_vendedores = v_remaining_count,
      vendedores_ids = to_jsonb(v_remaining_ids),
      total = v_remaining_count * v_precio_unitario,
      updated_at = now()
    WHERE id = p_invoice_id;
  END IF;

  RETURN json_build_object(
    'success', true,
    'invoice_id', v_result_inv_id,
    'estado', 'confirmado_cliente',
    'es_pago_parcial', (v_remaining_count > 0),
    'num_vendedores', v_selected_count,
    'total', v_selected_count * v_precio_unitario,
    'cuenta_bancaria_resumen', v_cuenta_resumen,
    'message', 'Pago confirmado exitosamente. En proceso de validación por Zenda Manager.'
  );
END;
$func$;

GRANT EXECUTE ON FUNCTION public.billing_confirmar_pago(uuid, text, text, uuid, uuid[]) TO authenticated, service_role;


-- 3. Actualizar billing_validar_pago_manager para manejar rechazos de pagos parciales
DROP FUNCTION IF EXISTS public.billing_validar_pago_manager(uuid, boolean, text, text, boolean, text);
CREATE OR REPLACE FUNCTION public.billing_validar_pago_manager(
  p_invoice_id   uuid,
  p_aprobado     boolean DEFAULT NULL,
  p_notas        text DEFAULT NULL,
  p_validador    text DEFAULT 'Zenda Manager',
  p_es_valido    boolean DEFAULT NULL,
  p_validador_id text DEFAULT NULL
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $func$
DECLARE
  v_aprobado       boolean;
  v_validador      text;
  v_nuevo_estado   text;
  v_inv            RECORD;
  v_pending_inv    RECORD;
  v_merged_ids     uuid[];
  v_merged_count   integer;
BEGIN
  v_aprobado := COALESCE(p_aprobado, p_es_valido, false);
  v_validador := COALESCE(p_validador, p_validador_id, 'Zenda Manager');

  SELECT * INTO v_inv
  FROM public.billing_invoices
  WHERE id = p_invoice_id;

  IF v_inv.id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Factura no encontrada');
  END IF;

  IF v_aprobado THEN
    v_nuevo_estado := 'pagado';

    UPDATE public.billing_invoices
    SET
      estado = v_nuevo_estado,
      fecha_validacion = now(),
      validado_por = v_validador,
      notas_admin = COALESCE(p_notas, notas_admin),
      updated_at = now()
    WHERE id = p_invoice_id;
  ELSE
    -- Si se rechaza, verificar si ya existe otra factura pendiente para el mismo periodo
    SELECT * INTO v_pending_inv
    FROM public.billing_invoices
    WHERE organizacion_id = v_inv.organizacion_id
      AND periodo_mes = v_inv.periodo_mes
      AND periodo_anio = v_inv.periodo_anio
      AND estado = 'pendiente'
      AND id != p_invoice_id
    LIMIT 1;

    IF v_pending_inv.id IS NOT NULL THEN
      -- Reintegrar las rutas rechazadas a la factura pendiente existente
      SELECT COALESCE(array_agg(DISTINCT vid::uuid), ARRAY[]::uuid[])
      INTO v_merged_ids
      FROM (
        SELECT (CASE WHEN jsonb_typeof(elem) = 'object' THEN elem->>'id' ELSE trim(both '"' from elem::text) END) AS vid
        FROM jsonb_array_elements(COALESCE(v_pending_inv.vendedores_ids, '[]'::jsonb)) AS elem
        UNION ALL
        SELECT (CASE WHEN jsonb_typeof(elem) = 'object' THEN elem->>'id' ELSE trim(both '"' from elem::text) END) AS vid
        FROM jsonb_array_elements(COALESCE(v_inv.vendedores_ids, '[]'::jsonb)) AS elem
      ) t
      WHERE vid IS NOT NULL AND vid <> '';

      v_merged_count := COALESCE(array_length(v_merged_ids, 1), 0);

      UPDATE public.billing_invoices
      SET
        num_vendedores = v_merged_count,
        vendedores_ids = to_jsonb(v_merged_ids),
        total = v_merged_count * COALESCE(v_pending_inv.precio_unitario, v_inv.precio_unitario, 40000),
        updated_at = now()
      WHERE id = v_pending_inv.id;

      v_nuevo_estado := 'anulado';

      UPDATE public.billing_invoices
      SET
        estado = v_nuevo_estado,
        fecha_validacion = now(),
        validado_por = v_validador,
        notas_admin = COALESCE(p_notas, notas_admin),
        updated_at = now()
      WHERE id = p_invoice_id;
    ELSE
      v_nuevo_estado := 'pendiente';

      UPDATE public.billing_invoices
      SET
        estado = v_nuevo_estado,
        fecha_validacion = now(),
        validado_por = v_validador,
        notas_admin = COALESCE(p_notas, notas_admin),
        updated_at = now()
      WHERE id = p_invoice_id;
    END IF;
  END IF;

  RETURN json_build_object(
    'success', true,
    'invoice_id', p_invoice_id,
    'nuevo_estado', v_nuevo_estado
  );
END;
$func$;

GRANT EXECUTE ON FUNCTION public.billing_validar_pago_manager(uuid, boolean, text, text, boolean, text) TO authenticated, service_role;


-- 4. Actualizar billing_get_organization_status para retornar rutas y evaluar bloqueo selectivo
DROP FUNCTION IF EXISTS public.billing_get_organization_status();
CREATE OR REPLACE FUNCTION public.billing_get_organization_status()
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $func$
DECLARE
  v_user_id            uuid := auth.uid();
  v_user_rol           text := 'admin';
  v_org_id             uuid;
  v_org_nombre         text;
  v_org_admin_id       uuid;
  v_config             RECORD;
  v_cfg_global         RECORD;
  v_pending_inv        RECORD;
  v_review_inv         RECORD;
  v_paid_inv           RECORD;
  v_factura            RECORD;
  v_hoy                date := CURRENT_DATE;
  v_dias_mora          integer := 0;
  v_dias_restantes     integer := 0;
  v_dias_bloqueo       integer := 18;
  v_billing_status     text := 'al_dia';
  v_is_read_only       boolean := false;
  v_is_suspended       boolean := false;
  v_can_create_routes  boolean := true;
  v_todas_saldadas     boolean := true;
  v_vencimiento        date;
  v_mes_actual         integer := EXTRACT(MONTH FROM v_hoy)::integer;
  v_anio_actual        integer := EXTRACT(YEAR FROM v_hoy)::integer;
  v_dia_actual         integer := EXTRACT(DAY FROM v_hoy)::integer;
  v_periodo_mes        integer;
  v_periodo_anio       integer;
  v_precio_unitario    numeric := 40000;
  v_num_rutas_activas  integer := 0;
  v_cuentas_json       json := '[]'::json;
  v_rutas_json         json := '[]'::json;
  v_paid_ids           uuid[] := ARRAY[]::uuid[];
  v_review_ids         uuid[] := ARRAY[]::uuid[];
  v_billed_ids         uuid[] := ARRAY[]::uuid[];
  v_rutas_pagadas      integer := 0;
  v_rutas_en_revision  integer := 0;
  v_rutas_pendientes   integer := 0;
  v_user_is_paid       boolean := false;
  v_user_in_review     boolean := false;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN json_build_object('error', 'No autenticado');
  END IF;

  SELECT COALESCE(rol, 'vendedor') INTO v_user_rol
  FROM public.profiles
  WHERE id = v_user_id;

  v_org_id := public.billing_get_user_org_id(v_user_id);

  SELECT nombre, admin_id INTO v_org_nombre, v_org_admin_id
  FROM public.organizaciones
  WHERE id = v_org_id;

  INSERT INTO public.billing_config_global (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
  SELECT * INTO v_cfg_global FROM public.billing_config_global WHERE id = 1;

  INSERT INTO public.billing_config (organizacion_id)
  VALUES (v_org_id)
  ON CONFLICT (organizacion_id) DO NOTHING;

  SELECT * INTO v_config
  FROM public.billing_config
  WHERE organizacion_id = v_org_id;

  IF v_config.tiene_precio_especial = true AND v_config.precio_por_ruta IS NOT NULL AND v_config.precio_por_ruta > 0 THEN
    v_precio_unitario := v_config.precio_por_ruta;
  ELSE
    v_precio_unitario := COALESCE(v_cfg_global.precio_por_ruta_defecto, 40000);
  END IF;

  v_dias_bloqueo := COALESCE(v_config.dias_bloqueo_total, v_cfg_global.dias_bloqueo_total, 18);

  SELECT COUNT(*)::integer INTO v_num_rutas_activas
  FROM public.profiles p
  WHERE (p.organizacion_id = v_org_id OR p.superior_id = v_org_admin_id)
    AND p.rol = 'vendedor'
    AND COALESCE(p.activo, true) = true;

  IF v_dia_actual >= (COALESCE(v_config.dia_facturacion, v_cfg_global.dia_facturacion, 28) - COALESCE(v_config.dias_alerta_previo, v_cfg_global.dias_alerta_previo, 10)) THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.billing_invoices
      WHERE organizacion_id = v_org_id AND periodo_mes = v_mes_actual AND periodo_anio = v_anio_actual
    ) THEN
      PERFORM public.billing_generar_factura_mensual(v_org_id, v_hoy);
    END IF;
  END IF;

  -- Buscar la factura pendiente más antigua con saldo > 0 (prioridad para cobro)
  SELECT * INTO v_pending_inv
  FROM public.billing_invoices
  WHERE organizacion_id = v_org_id
    AND estado = 'pendiente'
    AND COALESCE(total, 0) > 0
    AND COALESCE(num_vendedores, 0) > 0
  ORDER BY fecha_vencimiento ASC
  LIMIT 1;

  -- Buscar factura en revisión más antigua con saldo > 0
  SELECT * INTO v_review_inv
  FROM public.billing_invoices
  WHERE organizacion_id = v_org_id
    AND estado = 'confirmado_cliente'
    AND COALESCE(total, 0) > 0
    AND COALESCE(num_vendedores, 0) > 0
  ORDER BY fecha_vencimiento ASC
  LIMIT 1;

  -- Buscar última factura pagada
  SELECT * INTO v_paid_inv
  FROM public.billing_invoices
  WHERE organizacion_id = v_org_id
    AND estado = 'pagado'
  ORDER BY fecha_vencimiento DESC
  LIMIT 1;

  IF v_pending_inv.id IS NOT NULL THEN
    v_factura := v_pending_inv;
  ELSIF v_review_inv.id IS NOT NULL THEN
    v_factura := v_review_inv;
  ELSE
    v_factura := v_paid_inv;
  END IF;

  IF v_factura.id IS NOT NULL THEN
    v_periodo_mes := v_factura.periodo_mes;
    v_periodo_anio := v_factura.periodo_anio;
    v_vencimiento := v_factura.fecha_vencimiento;
    v_dias_restantes := (v_vencimiento - v_hoy)::integer;
    v_dias_mora := GREATEST(0, (v_hoy - v_vencimiento)::integer);

    -- Rutas ya pagadas en el periodo activo
    SELECT COALESCE(array_agg(DISTINCT (CASE WHEN jsonb_typeof(elem) = 'object' THEN elem->>'id' ELSE trim(both '"' from elem::text) END)::uuid), ARRAY[]::uuid[])
    INTO v_paid_ids
    FROM public.billing_invoices bi,
         jsonb_array_elements(COALESCE(bi.vendedores_ids, '[]'::jsonb)) AS elem
    WHERE bi.organizacion_id = v_org_id
      AND bi.periodo_mes = v_periodo_mes
      AND bi.periodo_anio = v_periodo_anio
      AND bi.estado = 'pagado';

    -- Rutas en revisión en el periodo activo
    SELECT COALESCE(array_agg(DISTINCT (CASE WHEN jsonb_typeof(elem) = 'object' THEN elem->>'id' ELSE trim(both '"' from elem::text) END)::uuid), ARRAY[]::uuid[])
    INTO v_review_ids
    FROM public.billing_invoices bi,
         jsonb_array_elements(COALESCE(bi.vendedores_ids, '[]'::jsonb)) AS elem
    WHERE bi.organizacion_id = v_org_id
      AND bi.periodo_mes = v_periodo_mes
      AND bi.periodo_anio = v_periodo_anio
      AND bi.estado = 'confirmado_cliente';

    -- Todas las rutas incluidas en facturas del periodo (incluye inhabilitadas en el mes)
    SELECT COALESCE(array_agg(DISTINCT (CASE WHEN jsonb_typeof(elem) = 'object' THEN elem->>'id' ELSE trim(both '"' from elem::text) END)::uuid), ARRAY[]::uuid[])
    INTO v_billed_ids
    FROM public.billing_invoices bi,
         jsonb_array_elements(COALESCE(bi.vendedores_ids, '[]'::jsonb)) AS elem
    WHERE bi.organizacion_id = v_org_id
      AND bi.periodo_mes = v_periodo_mes
      AND bi.periodo_anio = v_periodo_anio
      AND bi.estado IN ('pendiente', 'confirmado_cliente', 'pagado');
  ELSE
    v_periodo_mes := v_mes_actual;
    v_periodo_anio := v_anio_actual;
  END IF;

  -- Construir lista de rutas (activas o facturadas en el periodo) con su estado de pago individual
  SELECT COALESCE(json_agg(row_to_json(r)), '[]'::json) INTO v_rutas_json
  FROM (
    SELECT
      p.id,
      COALESCE(p.nombre, '') AS nombre,
      COALESCE(p.apellido, '') AS apellido,
      COALESCE(NULLIF(TRIM(COALESCE(p.nombre, '') || ' ' || COALESCE(p.apellido, '')), ''), au.email, 'Vendedor') AS nombre_completo,
      COALESCE(au.email, '') AS email,
      CASE
        WHEN p.id = ANY(v_paid_ids) THEN 'pagado'
        WHEN p.id = ANY(v_review_ids) THEN 'en_revision'
        ELSE 'pendiente'
      END AS estado_pago
    FROM public.profiles p
    LEFT JOIN auth.users au ON au.id = p.id
    WHERE (p.organizacion_id = v_org_id OR p.superior_id = v_org_admin_id)
      AND p.rol = 'vendedor'
      AND (COALESCE(p.activo, true) = true OR p.id = ANY(v_billed_ids))
    ORDER BY p.nombre ASC, au.email ASC
  ) r;

  SELECT
    COUNT(*) FILTER (WHERE p.id = ANY(v_paid_ids))::integer,
    COUNT(*) FILTER (WHERE NOT (p.id = ANY(v_paid_ids)) AND p.id = ANY(v_review_ids))::integer,
    COUNT(*) FILTER (WHERE NOT (p.id = ANY(v_paid_ids)) AND NOT (p.id = ANY(v_review_ids)))::integer
  INTO v_rutas_pagadas, v_rutas_en_revision, v_rutas_pendientes
  FROM public.profiles p
  WHERE (p.organizacion_id = v_org_id OR p.superior_id = v_org_admin_id)
    AND p.rol = 'vendedor'
    AND (COALESCE(p.activo, true) = true OR p.id = ANY(v_billed_ids));

  v_todas_saldadas := ((v_num_rutas_activas = 0 AND v_pending_inv.id IS NULL AND v_review_inv.id IS NULL) OR (v_pending_inv.id IS NULL AND v_review_inv.id IS NULL));

  IF v_num_rutas_activas = 0 AND v_pending_inv.id IS NULL AND v_review_inv.id IS NULL THEN
    -- Si el admin no tiene usuarios/rutas creadas, nunca debe bloquearse ni limitarse
    v_billing_status := 'al_dia';
    v_is_read_only := false;
    v_is_suspended := false;
    v_can_create_routes := true;
    v_dias_mora := 0;
  ELSIF v_factura.id IS NULL THEN
    v_billing_status := 'al_dia';
    v_is_read_only := false;
    v_is_suspended := false;
    v_can_create_routes := true;
  ELSIF v_pending_inv.id IS NULL AND v_review_inv.id IS NULL THEN
    -- Todas las facturas del periodo están pagadas
    v_billing_status := 'al_dia';
    v_is_read_only := false;
    v_is_suspended := false;
    v_can_create_routes := true;
  ELSIF v_pending_inv.id IS NULL AND v_review_inv.id IS NOT NULL THEN
    -- Todas las rutas restantes están en revisión
    v_billing_status := 'en_revision';
    v_is_read_only := (v_dias_mora > v_dias_bloqueo);
    v_is_suspended := (v_dias_mora > v_dias_bloqueo);
    v_can_create_routes := false;
  ELSE
    -- Existe al menos una factura pendiente
    IF v_user_rol = 'vendedor' THEN
      v_user_is_paid := (v_user_id = ANY(v_paid_ids));
      v_user_in_review := (v_user_id = ANY(v_review_ids));

      IF v_user_is_paid THEN
        -- Las rutas pagas no se bloquean y pueden seguir trabajando
        v_billing_status := 'al_dia';
        v_is_read_only := false;
        v_is_suspended := false;
      ELSIF v_user_in_review THEN
        v_billing_status := 'en_revision';
        v_is_read_only := (v_dias_mora > v_dias_bloqueo);
        v_is_suspended := (v_dias_mora > v_dias_bloqueo);
      ELSE
        -- Ruta no paga: aplicar bloqueo según los días parametrizados
        IF v_hoy <= v_vencimiento THEN
          IF (v_vencimiento - v_hoy) <= COALESCE(v_config.dias_alerta_previo, v_cfg_global.dias_alerta_previo, 10) THEN
            v_billing_status := 'alerta_previa';
          ELSE
            v_billing_status := 'al_dia';
          END IF;
          v_is_read_only := false;
          v_is_suspended := false;
        ELSE
          IF v_dias_mora <= COALESCE(v_config.dias_gracia_lectura, v_cfg_global.dias_gracia_lectura, 10) THEN
            v_billing_status := 'gracia_lectura';
            v_is_read_only := true;
            v_is_suspended := false;
          ELSIF v_dias_mora <= v_dias_bloqueo THEN
            v_billing_status := 'mora_critica';
            v_is_read_only := true;
            v_is_suspended := false;
          ELSE
            v_billing_status := 'suspendido';
            v_is_read_only := true;
            v_is_suspended := true;
          END IF;
        END IF;
      END IF;
      v_can_create_routes := false;
    ELSE
      -- Admin / Superadmin
      IF v_hoy <= v_vencimiento THEN
        IF (v_vencimiento - v_hoy) <= COALESCE(v_config.dias_alerta_previo, v_cfg_global.dias_alerta_previo, 10) THEN
          v_billing_status := 'alerta_previa';
        ELSE
          v_billing_status := 'al_dia';
        END IF;
        v_is_read_only := false;
        v_is_suspended := false;
      ELSE
        IF v_dias_mora <= COALESCE(v_config.dias_gracia_lectura, v_cfg_global.dias_gracia_lectura, 10) THEN
          v_billing_status := 'gracia_lectura';
          v_is_read_only := (v_rutas_pagadas = 0);
          v_is_suspended := false;
        ELSIF v_dias_mora <= v_dias_bloqueo THEN
          v_billing_status := 'mora_critica';
          v_is_read_only := (v_rutas_pagadas = 0);
          v_is_suspended := false;
        ELSE
          v_billing_status := 'suspendido';
          -- Si hay rutas pagas, el admin puede seguir gestionando esas rutas sin pantalla de bloqueo total
          v_is_read_only := (v_rutas_pagadas = 0);
          v_is_suspended := (v_rutas_pagadas = 0);
        END IF;
      END IF;

      -- No se permite crear nuevas rutas hasta quedar todas saldadas si hay pago parcial o mora
      v_can_create_routes := (v_rutas_pagadas = 0 AND v_rutas_en_revision = 0 AND v_dias_mora = 0);
    END IF;
  END IF;

  SELECT COALESCE(json_agg(row_to_json(a)), '[]'::json) INTO v_cuentas_json
  FROM (
    SELECT id, banco, tipo_cuenta, numero_cuenta, titular_cuenta, nit_titular, activo, orden
    FROM public.billing_bank_accounts
    WHERE activo = true
    ORDER BY orden ASC, created_at ASC
  ) a;

  RETURN json_build_object(
    'organizacion_id', v_org_id,
    'org_nombre', COALESCE(v_org_nombre, 'ZENDA'),
    'billing_status', v_billing_status,
    'is_read_only', v_is_read_only,
    'is_suspended', v_is_suspended,
    'can_create_routes', v_can_create_routes,
    'todas_saldadas', v_todas_saldadas,
    'dias_para_pago', v_dias_restantes,
    'dias_mora', v_dias_mora,
    'dias_para_bloqueo', GREATEST(0, v_dias_bloqueo - v_dias_mora),
    'num_rutas_activas', COALESCE(v_num_rutas_activas, 0),
    'rutas_pagadas', COALESCE(v_rutas_pagadas, 0),
    'rutas_en_revision', COALESCE(v_rutas_en_revision, 0),
    'rutas_pendientes', COALESCE(v_rutas_pendientes, 0),
    'total_estimado', (COALESCE(v_num_rutas_activas, 0) * v_precio_unitario),
    'rutas', v_rutas_json,
    'cuentas_bancarias', v_cuentas_json,
    'config', json_build_object(
      'banco', COALESCE(NULLIF(v_config.banco, ''), v_cfg_global.banco, ''),
      'tipo_cuenta', COALESCE(NULLIF(v_config.tipo_cuenta, ''), v_cfg_global.tipo_cuenta, ''),
      'numero_cuenta', COALESCE(NULLIF(v_config.numero_cuenta, ''), v_cfg_global.numero_cuenta, ''),
      'titular_cuenta', COALESCE(NULLIF(v_config.titular_cuenta, ''), v_cfg_global.titular_cuenta, ''),
      'nit_titular', COALESCE(NULLIF(v_config.nit_titular, ''), v_cfg_global.nit_titular, ''),
      'precio_por_ruta', v_precio_unitario,
      'tiene_precio_especial', COALESCE(v_config.tiene_precio_especial, false),
      'dia_facturacion', COALESCE(v_config.dia_facturacion, v_cfg_global.dia_facturacion, 28),
      'dias_alerta_previo', COALESCE(v_config.dias_alerta_previo, v_cfg_global.dias_alerta_previo, 10),
      'dias_gracia_lectura', COALESCE(v_config.dias_gracia_lectura, v_cfg_global.dias_gracia_lectura, 10),
      'dias_bloqueo_total', v_dias_bloqueo
    ),
    'factura_actual', CASE
      WHEN v_factura.id IS NOT NULL THEN row_to_json(v_factura)
      ELSE NULL
    END
  );
END;
$func$;

GRANT EXECUTE ON FUNCTION public.billing_get_organization_status() TO authenticated, service_role;


-- 5. Bloquear creación de nuevas rutas (vendedor) en admin_create_user si existen rutas sin saldar
CREATE OR REPLACE FUNCTION public.billing_check_can_create_route(p_org_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $func$
DECLARE
  v_pending_inv    RECORD;
  v_has_review     boolean := false;
  v_has_partial    boolean := false;
  v_active_routes  integer := 0;
BEGIN
  IF p_org_id IS NULL THEN
    RETURN true;
  END IF;

  SELECT COUNT(*)::integer INTO v_active_routes
  FROM public.profiles
  WHERE organizacion_id = p_org_id
    AND rol = 'vendedor'
    AND COALESCE(activo, true) = true;

  -- Si no tiene usuarios/rutas activas creadas, siempre puede crear su primera ruta
  IF v_active_routes = 0 THEN
    RETURN true;
  END IF;

  SELECT * INTO v_pending_inv
  FROM public.billing_invoices
  WHERE organizacion_id = p_org_id
    AND estado = 'pendiente'
    AND COALESCE(total, 0) > 0
    AND COALESCE(num_vendedores, 0) > 0
  ORDER BY fecha_vencimiento ASC
  LIMIT 1;

  IF v_pending_inv.id IS NOT NULL THEN
    -- Si está vencida, o si ya hubo pago parcial / en revisión en ese periodo, bloquear creación
    IF CURRENT_DATE > v_pending_inv.fecha_vencimiento THEN
      RETURN false;
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.billing_invoices
      WHERE organizacion_id = p_org_id
        AND periodo_mes = v_pending_inv.periodo_mes
        AND periodo_anio = v_pending_inv.periodo_anio
        AND estado IN ('pagado', 'confirmado_cliente')
        AND COALESCE(total, 0) > 0
    ) INTO v_has_partial;

    IF v_has_partial THEN
      RETURN false;
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.billing_invoices
    WHERE organizacion_id = p_org_id
      AND estado = 'confirmado_cliente'
      AND COALESCE(total, 0) > 0
      AND COALESCE(num_vendedores, 0) > 0
  ) INTO v_has_review;

  IF v_has_review THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$func$;

GRANT EXECUTE ON FUNCTION public.billing_check_can_create_route(uuid) TO authenticated, service_role;


-- 6. Actualizar admin_create_user para validar que todas las rutas estén saldadas antes de crear nuevas rutas
CREATE OR REPLACE FUNCTION public.admin_create_user(
  p_email text,
  p_password text,
  p_nombre text,
  p_apellido text DEFAULT '',
  p_rol text DEFAULT 'vendedor',
  p_dinero_max_caja numeric DEFAULT 0,
  p_dinero_max_venta numeric DEFAULT 0,
  p_dinero_max_gasto numeric DEFAULT 0,
  p_max_cuotas integer DEFAULT 30,
  p_permite_borrar_venta boolean DEFAULT false,
  p_permite_modificar_pagos boolean DEFAULT false,
  p_saldo_inicial numeric DEFAULT 0,
  p_superior_id uuid DEFAULT NULL,
  p_country_id text DEFAULT 'CO',
  p_administrative_division_id text DEFAULT NULL,
  p_city_id text DEFAULT NULL,
  p_timezone text DEFAULT NULL
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_new_id uuid;
  v_encrypted_pw text;
  v_now timestamptz;
  v_admin_org_id uuid;
  v_target_superior_id uuid;
  v_country_rec RECORD;
  v_city_rec RECORD;
  v_currency_code text;
  v_locale text;
  v_timezone text;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'UNAUTHORIZED: solo administradores pueden crear usuarios';
  END IF;

  IF EXISTS (SELECT 1 FROM auth.users WHERE email = p_email) THEN
    RAISE EXCEPTION 'EMAIL_ALREADY_EXISTS: ya existe un usuario con este correo';
  END IF;

  v_target_superior_id := COALESCE(p_superior_id, auth.uid());

  IF v_target_superior_id <> auth.uid() AND NOT public._is_descendant_of(v_target_superior_id, auth.uid()) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: No tiene permiso para asignar este superior jerárquico';
  END IF;

  -- Obtener la organización del administrador creador para heredarla
  SELECT organizacion_id INTO v_admin_org_id 
  FROM public.profiles 
  WHERE id = auth.uid();

  -- Validar si hay rutas pendientes sin saldar antes de permitir crear nuevas rutas
  IF COALESCE(p_rol, 'vendedor') = 'vendedor' AND NOT public.billing_check_can_create_route(v_admin_org_id) THEN
    RAISE EXCEPTION 'BILLING_ROUTES_UNPAID: No se permite crear nuevas rutas hasta quedar todas las rutas actuales saldadas en Facturación.';
  END IF;

  -- Obtener configuración del país seleccionado
  SELECT * INTO v_country_rec
  FROM public.countries
  WHERE id = COALESCE(p_country_id, 'CO');

  IF v_country_rec.id IS NULL THEN
    RAISE EXCEPTION 'COUNTRY_NOT_FOUND: País % no encontrado en el catálogo', p_country_id;
  END IF;

  -- Moneda y Locale se derivan obligatoriamente del país (el usuario no puede alterarla a mano)
  v_currency_code := v_country_rec.currency_code;
  v_locale := v_country_rec.locale;

  -- Zona horaria: se deriva de la ciudad seleccionada si existe, o del timezone por defecto del país
  IF p_city_id IS NOT NULL THEN
    SELECT * INTO v_city_rec FROM public.cities WHERE id = p_city_id;
    IF v_city_rec.timezone IS NOT NULL AND v_city_rec.timezone <> '' THEN
      v_timezone := v_city_rec.timezone;
    END IF;
  END IF;

  IF v_timezone IS NULL THEN
    v_timezone := COALESCE(p_timezone, v_country_rec.timezone_default, 'America/Bogota');
  END IF;

  v_new_id := gen_random_uuid();
  v_encrypted_pw := crypt(trim(p_password), gen_salt('bf', 10));
  v_now := now();

  -- 1. Insertar en auth.users
  INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change, email_change_token_new,
    email_change_token_current, phone_change, phone_change_token,
    reauthentication_token, is_sso_user, is_anonymous
  ) VALUES (
    '00000000-0000-0000-0000-000000000000', v_new_id, 'authenticated', 'authenticated',
    p_email, v_encrypted_pw, v_now,
    '{"provider":"email","providers":["email"]}'::jsonb,
    json_build_object('sub', v_new_id::text, 'email', p_email, 'email_verified', true, 'phone_verified', false, 'nombre', p_nombre, 'apellido', COALESCE(p_apellido, ''))::jsonb,
    v_now, v_now, '', '', '', '', '', '', '', '', false, false
  );

  -- 2. Insertar en auth.identities
  INSERT INTO auth.identities (
    id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at
  ) VALUES (
    gen_random_uuid(), v_new_id::text, v_new_id,
    json_build_object('sub', v_new_id::text, 'email', p_email, 'email_verified', true, 'phone_verified', false)::jsonb,
    'email', v_now, v_now, v_now
  );

  -- 3. Insertar o actualizar en public.profiles con configuración territorial
  INSERT INTO public.profiles (
    id, nombre, apellido, rol, superior_id, activo, dinero_max_caja, dinero_max_venta,
    dinero_max_gasto, max_cuotas, permite_borrar_venta, permite_modificar_pagos,
    organizacion_id, updated_at, update_at,
    country_id, administrative_division_id, city_id, currency_code, locale, timezone
  ) VALUES (
    v_new_id, p_nombre, COALESCE(p_apellido, ''), COALESCE(p_rol, 'vendedor'), v_target_superior_id, true,
    COALESCE(p_dinero_max_caja, 0), COALESCE(p_dinero_max_venta, 0), COALESCE(p_dinero_max_gasto, 0),
    COALESCE(p_max_cuotas, 30), COALESCE(p_permite_borrar_venta, false), COALESCE(p_permite_modificar_pagos, false),
    v_admin_org_id, v_now, v_now,
    v_country_rec.id, p_administrative_division_id, p_city_id, v_currency_code, v_locale, v_timezone
  )
  ON CONFLICT (id) DO UPDATE SET
    nombre = EXCLUDED.nombre,
    apellido = EXCLUDED.apellido,
    rol = EXCLUDED.rol,
    superior_id = EXCLUDED.superior_id,
    activo = true,
    dinero_max_caja = EXCLUDED.dinero_max_caja,
    dinero_max_venta = EXCLUDED.dinero_max_venta,
    dinero_max_gasto = EXCLUDED.dinero_max_gasto,
    max_cuotas = EXCLUDED.max_cuotas,
    permite_borrar_venta = EXCLUDED.permite_borrar_venta,
    permite_modificar_pagos = EXCLUDED.permite_modificar_pagos,
    organizacion_id = EXCLUDED.organizacion_id,
    updated_at = v_now,
    update_at = v_now,
    country_id = EXCLUDED.country_id,
    administrative_division_id = EXCLUDED.administrative_division_id,
    city_id = EXCLUDED.city_id,
    currency_code = EXCLUDED.currency_code,
    locale = EXCLUDED.locale,
    timezone = EXCLUDED.timezone;

  -- 4. Crear caja inicial si es vendedor con la moneda correspondiente
  IF COALESCE(p_rol, 'vendedor') = 'vendedor' THEN
    INSERT INTO public.cajas (
      usuario_id, estado, saldo_inicial, saldo_final, fecha_apertura, currency_code
    ) VALUES (
      v_new_id, 'abierta', COALESCE(p_saldo_inicial, 0), COALESCE(p_saldo_inicial, 0), v_now, v_currency_code
    );
  END IF;

  RETURN json_build_object(
    'success', true,
    'user_id', v_new_id,
    'email', p_email,
    'rol', COALESCE(p_rol, 'vendedor'),
    'superior_id', v_target_superior_id,
    'country_id', v_country_rec.id,
    'currency_code', v_currency_code,
    'locale', v_locale,
    'timezone', v_timezone
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_create_user(text, text, text, text, text, numeric, numeric, numeric, integer, boolean, boolean, numeric, uuid, text, text, text, text) TO authenticated, service_role;


-- 7. Actualizar admin_toggle_user para evitar evasión de facturación al inhabilitar y rehabilitar rutas
CREATE OR REPLACE FUNCTION public.admin_toggle_user(p_user_id uuid)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_new_state          boolean;
  v_target_rol         text;
  v_target_org_id      uuid;
  v_target_created     timestamptz;
  v_prev_inactivado    timestamptz;
  v_recently_disabled  boolean := false;
  v_hoy             date := CURRENT_DATE;
  v_mes             integer := EXTRACT(MONTH FROM v_hoy)::integer;
  v_anio            integer := EXTRACT(YEAR FROM v_hoy)::integer;
  v_inicio_mes      date := date_trunc('month', v_hoy)::date;
  v_existing_inv    RECORD;
  v_pending_inv     RECORD;
  v_already_covered boolean := false;
  v_new_ids         uuid[];
  v_new_count       integer;
  v_precio_unitario numeric := 40000;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'UNAUTHORIZED: solo administradores';
  END IF;
  IF NOT public.is_same_hierarchy(p_user_id) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: usuario no pertenece a tu jerarquía';
  END IF;

  -- Capturar fecha previa de inactivación antes de limpiar inactivado_en
  SELECT COALESCE(inactivado_en, updated_at) INTO v_prev_inactivado
  FROM public.profiles
  WHERE id = p_user_id;

  UPDATE public.profiles
    SET
      activo = NOT activo,
      inactivado_en = CASE WHEN activo = true THEN now() ELSE NULL END,
      updated_at = now()
    WHERE id = p_user_id
    RETURNING activo, rol, organizacion_id, created_at
    INTO v_new_state, v_target_rol, v_target_org_id, v_target_created;

  -- Solo cobrar en el ciclo actual si fue inhabilitado recientemente (<= 30 días, posible evasión de corte).
  -- Si llevaba más de 30 días inhabilitado (p.ej. ~2 meses), entrará contablemente en la próxima factura.
  v_recently_disabled := (v_prev_inactivado IS NOT NULL AND v_prev_inactivado >= (now() - interval '30 days'));

  IF v_new_state = true AND v_recently_disabled AND v_target_rol = 'vendedor' AND v_target_org_id IS NOT NULL AND v_target_created < v_inicio_mes THEN
    SELECT * INTO v_existing_inv
    FROM public.billing_invoices
    WHERE organizacion_id = v_target_org_id
      AND periodo_mes = v_mes
      AND periodo_anio = v_anio
      AND estado IN ('pendiente', 'confirmado_cliente', 'pagado')
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_existing_inv.id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.billing_invoices bi,
             jsonb_array_elements(COALESCE(bi.vendedores_ids, '[]'::jsonb)) AS elem
        WHERE bi.organizacion_id = v_target_org_id
          AND bi.periodo_mes = v_mes
          AND bi.periodo_anio = v_anio
          AND bi.estado IN ('pagado', 'confirmado_cliente')
          AND (CASE WHEN jsonb_typeof(elem) = 'object' THEN elem->>'id' ELSE trim(both '"' from elem::text) END) = p_user_id::text
      ) INTO v_already_covered;

      IF NOT v_already_covered THEN
        SELECT * INTO v_pending_inv
        FROM public.billing_invoices
        WHERE organizacion_id = v_target_org_id
          AND periodo_mes = v_mes
          AND periodo_anio = v_anio
          AND estado = 'pendiente'
        LIMIT 1;

        v_precio_unitario := COALESCE(v_existing_inv.precio_unitario, 40000);

        IF v_pending_inv.id IS NOT NULL THEN
          SELECT COALESCE(array_agg(DISTINCT vid::uuid), ARRAY[]::uuid[])
          INTO v_new_ids
          FROM (
            SELECT (CASE WHEN jsonb_typeof(elem) = 'object' THEN elem->>'id' ELSE trim(both '"' from elem::text) END) AS vid
            FROM jsonb_array_elements(COALESCE(v_pending_inv.vendedores_ids, '[]'::jsonb)) AS elem
            UNION ALL
            SELECT p_user_id::text AS vid
          ) t
          WHERE vid IS NOT NULL AND vid <> '';

          v_new_count := COALESCE(array_length(v_new_ids, 1), 1);

          UPDATE public.billing_invoices
          SET
            num_vendedores = v_new_count,
            vendedores_ids = to_jsonb(v_new_ids),
            total = v_new_count * COALESCE(v_pending_inv.precio_unitario, v_precio_unitario),
            updated_at = now()
          WHERE id = v_pending_inv.id;
        ELSE
          INSERT INTO public.billing_invoices (
            organizacion_id,
            periodo_mes,
            periodo_anio,
            fecha_emision,
            fecha_vencimiento,
            num_vendedores,
            vendedores_ids,
            precio_unitario,
            total,
            estado
          ) VALUES (
            v_target_org_id,
            v_mes,
            v_anio,
            v_existing_inv.fecha_emision,
            v_existing_inv.fecha_vencimiento,
            1,
            to_jsonb(ARRAY[p_user_id]),
            v_precio_unitario,
            v_precio_unitario,
            'pendiente'
          );
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN json_build_object('success', true, 'user_id', p_user_id, 'activo', v_new_state);
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_toggle_user(uuid) TO authenticated, service_role;
