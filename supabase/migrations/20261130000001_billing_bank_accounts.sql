-- ============================================================================
-- CUENTAS BANCARIAS PARAMETRIZABLES PARA FACTURACIÓN (ZENDA - ZENDA MANAGER)
-- Archivo: 20261130000001_billing_bank_accounts.sql
-- ============================================================================

-- 1. Crear tabla de cuentas bancarias parametrizables
CREATE TABLE IF NOT EXISTS public.billing_bank_accounts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  banco          text NOT NULL,
  tipo_cuenta    text NOT NULL DEFAULT 'Ahorros',
  numero_cuenta  text NOT NULL,
  titular_cuenta text NOT NULL,
  nit_titular    text DEFAULT '',
  activo         boolean NOT NULL DEFAULT true,
  orden          integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.billing_bank_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "billing_bank_accounts_select_auth" ON public.billing_bank_accounts;
CREATE POLICY "billing_bank_accounts_select_auth" ON public.billing_bank_accounts
  FOR SELECT TO authenticated
  USING (activo = true OR public.is_soporte_user());

DROP POLICY IF EXISTS "billing_bank_accounts_modify_soporte" ON public.billing_bank_accounts;
CREATE POLICY "billing_bank_accounts_modify_soporte" ON public.billing_bank_accounts
  FOR ALL TO authenticated
  USING (public.is_soporte_superadmin())
  WITH CHECK (public.is_soporte_superadmin());

DROP POLICY IF EXISTS "billing_bank_accounts_all_service_role" ON public.billing_bank_accounts;
CREATE POLICY "billing_bank_accounts_all_service_role" ON public.billing_bank_accounts
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- 2. Migrar cuenta existente de billing_config_global si la tabla está vacía
INSERT INTO public.billing_bank_accounts (banco, tipo_cuenta, numero_cuenta, titular_cuenta, nit_titular, activo, orden)
SELECT
  g.banco,
  COALESCE(NULLIF(g.tipo_cuenta, ''), 'Ahorros'),
  g.numero_cuenta,
  COALESCE(NULLIF(g.titular_cuenta, ''), 'Titular'),
  COALESCE(g.nit_titular, ''),
  true,
  0
FROM public.billing_config_global g
WHERE g.id = 1
  AND NULLIF(trim(g.banco), '') IS NOT NULL
  AND NULLIF(trim(g.numero_cuenta), '') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.billing_bank_accounts);

-- 3. Agregar referencia de cuenta bancaria seleccionada en billing_invoices
ALTER TABLE public.billing_invoices
  ADD COLUMN IF NOT EXISTS cuenta_bancaria_id uuid REFERENCES public.billing_bank_accounts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cuenta_bancaria_resumen text;

-- 4. Actualizar billing_get_organization_status para retornar cuentas_bancarias activas
DROP FUNCTION IF EXISTS public.billing_get_organization_status();
CREATE OR REPLACE FUNCTION public.billing_get_organization_status()
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $func$
DECLARE
  v_user_id           uuid := auth.uid();
  v_org_id            uuid;
  v_org_nombre        text;
  v_org_admin_id      uuid;
  v_config            RECORD;
  v_cfg_global        RECORD;
  v_factura           RECORD;
  v_hoy               date := CURRENT_DATE;
  v_dias_mora         integer := 0;
  v_dias_restantes    integer := 0;
  v_dias_bloqueo      integer := 18;
  v_billing_status    text := 'al_dia';
  v_is_read_only      boolean := false;
  v_is_suspended      boolean := false;
  v_vencimiento       date;
  v_mes_actual        integer := EXTRACT(MONTH FROM v_hoy)::integer;
  v_anio_actual       integer := EXTRACT(YEAR FROM v_hoy)::integer;
  v_dia_actual        integer := EXTRACT(DAY FROM v_hoy)::integer;
  v_precio_unitario   numeric := 40000;
  v_num_rutas_activas integer := 0;
  v_cuentas_json      json := '[]'::json;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN json_build_object('error', 'No autenticado');
  END IF;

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

  SELECT * INTO v_factura
  FROM public.billing_invoices
  WHERE organizacion_id = v_org_id
    AND estado IN ('pendiente', 'confirmado_cliente')
  ORDER BY fecha_vencimiento ASC
  LIMIT 1;

  IF v_factura.id IS NULL THEN
    SELECT * INTO v_factura
    FROM public.billing_invoices
    WHERE organizacion_id = v_org_id
    ORDER BY fecha_vencimiento DESC
    LIMIT 1;
  END IF;

  IF v_factura.id IS NOT NULL THEN
    v_vencimiento := v_factura.fecha_vencimiento;
    v_dias_restantes := (v_vencimiento - v_hoy)::integer;
    v_dias_mora := GREATEST(0, (v_hoy - v_vencimiento)::integer);

    IF v_factura.estado = 'pagado' THEN
      v_billing_status := 'al_dia';
      v_is_read_only := false;
      v_is_suspended := false;
    ELSIF v_factura.estado = 'confirmado_cliente' THEN
      v_billing_status := 'en_revision';
      v_is_read_only := (v_dias_mora > v_dias_bloqueo);
      v_is_suspended := (v_dias_mora > v_dias_bloqueo);
    ELSE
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
  ELSE
    v_billing_status := 'al_dia';
    v_is_read_only := false;
    v_is_suspended := false;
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
    'dias_para_pago', v_dias_restantes,
    'dias_mora', v_dias_mora,
    'dias_para_bloqueo', GREATEST(0, v_dias_bloqueo - v_dias_mora),
    'num_rutas_activas', COALESCE(v_num_rutas_activas, 0),
    'total_estimado', (COALESCE(v_num_rutas_activas, 0) * v_precio_unitario),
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

-- 5. Actualizar billing_confirmar_pago para registrar la cuenta bancaria elegida
DROP FUNCTION IF EXISTS public.billing_confirmar_pago(uuid, text, text);
DROP FUNCTION IF EXISTS public.billing_confirmar_pago(uuid, text, text, uuid);
CREATE OR REPLACE FUNCTION public.billing_confirmar_pago(
  p_invoice_id         uuid,
  p_referencia         text DEFAULT NULL,
  p_comprobante_url    text DEFAULT NULL,
  p_cuenta_bancaria_id uuid DEFAULT NULL
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $func$
DECLARE
  v_user_id         uuid := auth.uid();
  v_org_id          uuid;
  v_rol             text;
  v_inv_org         uuid;
  v_cuenta_resumen  text := NULL;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'No autenticado');
  END IF;

  SELECT rol, organizacion_id INTO v_rol, v_org_id
  FROM public.profiles WHERE id = v_user_id;

  IF v_rol NOT IN ('admin', 'superadmin') THEN
    RETURN json_build_object('success', false, 'error', 'Solo los administradores pueden confirmar pagos');
  END IF;

  SELECT organizacion_id INTO v_inv_org
  FROM public.billing_invoices
  WHERE id = p_invoice_id;

  IF v_inv_org IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Factura no encontrada');
  END IF;

  IF v_inv_org != v_org_id AND v_rol != 'superadmin' THEN
    RETURN json_build_object('success', false, 'error', 'Acceso no autorizado a esta factura');
  END IF;

  IF p_cuenta_bancaria_id IS NOT NULL THEN
    SELECT concat_ws(' · ', banco, tipo_cuenta, numero_cuenta) INTO v_cuenta_resumen
    FROM public.billing_bank_accounts
    WHERE id = p_cuenta_bancaria_id;
  END IF;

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
    'cuenta_bancaria_resumen', v_cuenta_resumen,
    'message', 'Pago confirmado exitosamente. En proceso de validación por Zenda Manager.'
  );
END;
$func$;

GRANT EXECUTE ON FUNCTION public.billing_confirmar_pago(uuid, text, text, uuid) TO authenticated, service_role;
